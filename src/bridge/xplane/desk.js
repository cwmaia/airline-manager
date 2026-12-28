// The order desk: one long-lived process that takes the captain's orders (from the
// talking crew) and starts, steers and ends the copilot program for them. Every
// order gets { id, ok, say } back; news comes as { event, ... }. It listens on a named
// pipe, one JSON object per line, so a restarted crew app finds a running flight again.
// The copilot is a process of its own, so it flies on if the desk goes away.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS_PATH } from '../../crew/settings.js';

export const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

const SCRIPT = fileURLToPath(new URL('../../../scripts/xplane-jet.mjs', import.meta.url));
const FOLDER = dirname(SETTINGS_PATH);
const FLIGHT = ['status', 'stop', 'goaround', 'altitude', 'speed', 'heading', 'resume', 'mine'];
const ICAO = /^[A-Z][A-Z0-9]{3}$/, RUNWAY = /^(0[1-9]|[12]\d|3[0-6])[LCR]?$/;

function startCopilot(args) {
  mkdirSync(FOLDER, { recursive: true });
  const out = openSync(join(FOLDER, 'copilot.log'), 'a');   // a file, not a pipe: a pipe would break with the desk
  return spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', out, out, 'ipc'], detached: true, windowsHide: true });
}
function otherCopilot() {
  const f = join(FOLDER, 'copilot.pid'), pid = Number(existsSync(f) && readFileSync(f, 'utf8'));
  return pid && alive(pid) ? pid : null;
}

export class Desk {
  // send: answers and news go here. start, other, kill: replaced in tests.
  constructor({ send, start = startCopilot, other = otherCopilot, kill = pid => process.kill(pid), handoverMs = 5000, answerMs = 2000 }) {
    Object.assign(this, { send, start, other, kill, handoverMs, answerMs }); this.child = null; this.job = null; this.place = {};
    this.state = { event: 'state', flying: false, phase: 'idle' };
  }

  #setState(flying, phase) {
    if (this.state.flying === flying && this.state.phase === phase) return;
    this.state = { event: 'state', flying, phase }; this.send(this.state);
  }

  async take(m) {
    if (!m || typeof m.do !== 'string') return;
    const { id } = m, say = (ok, text) => this.send({ id, ok, say: text });
    try {
      m = this.#translate(m);
      if (typeof m === 'string') return say(false, m);
      if (FLIGHT.includes(m.do)) return this.#live(m, say);
      const args = this.#argsFor(m);
      if (typeof args === 'string') return say(false, args);
      if (m.do === 'land') { if (!await this.#handOver()) return say(false, 'The copilot did not let go, so nothing changed.'); }
      else if (this.child) return say(false, `Not now, I'm busy: ${this.job}.`);
      const pid = this.child ? null : this.other();
      if (pid) return say(false, 'Another copilot is still flying. Say my controls to end it first.');
      this.#remember(m);
      this.#run(m.do, args);
      say(true, { takeoff: 'Checking everything. If it is right, we go in 20 seconds.', land: `Going to ${m.to}, runway ${m.arr}.`, taxi: 'Working out the taxi route.', park: 'Working out the way to the stand.', check: 'Checking.' }[m.do]);
    } catch (e) { say(false, `That did not work: ${e.message}`); }
  }

  // The crew's words for orders, turned into ours. A string is the reason why not.
  #translate(m) {
    const name = { go_around: 'goaround', my_controls: 'mine' }[m.do] ?? m.do, value = m.value ?? m.to;
    switch (name) {
      case 'flaps': case 'gear': return `I set the ${name} myself, at the right speed. Say my controls if you want to do it.`;
      case 'engines': return "I can't start or shut down the engines by voice yet.";
      case 'altitude': case 'speed': case 'heading': return { ...m, do: name, value };
      case 'taxi': {
        const to = String(m.to ?? 'runway').trim(), p = this.place;
        if (/^runway\b/i.test(to)) return { from: p.from, dep: p.dep, arr: p.arr, missed: p.missed, ...m, do: 'taxi', to: p.to };
        return { id: m.id, do: 'park', stand: to, from: p.from, to: p.to, dep: p.dep, arr: p.arr };
      }
      case 'land': {
        const to = m.airport ?? (m.to || this.place.to), arr = m.runway ?? m.arr;
        if (!to) return 'Which airport?';
        return arr ? { ...m, do: 'land', to, arr } : `Which runway at ${to}?`;
      }
      case 'prepare': return { ...m, do: 'check', which: m.which ?? 'takeoff' };
      case 'takeoff': return m.to || m.from ? m : { ...this.place, ...m };
      default: return { ...m, do: name };
    }
  }
  #remember(m) { if (m.to) { const { from, to, dep, arr, missed } = m; this.place = m.do === 'land' ? { from: to, to, dep: arr, arr, missed } : { from: from ?? to, to, dep, arr, missed }; } }

  #live(m, say) {
    const child = this.child;
    if (child?.connected) {
      child.open.set(m.id, m.do);
      child.send({ id: m.id, do: m.do, value: m.value }, () => {});   // when it fails, the exit answers
      // The captain gets the controls even from a copilot that hangs or is still starting.
      if (m.do === 'mine') setTimeout(() => {
        if (!child.open.delete(m.id)) return;
        child.kill();
        say(true, 'Your controls. My program did not answer, so I ended it. Check the brakes and the throttle.');
      }, this.answerMs).unref();
      return;
    }
    const pid = this.other();
    if (m.do === 'mine' && pid) { this.kill(pid); return say(true, 'Your controls. The autopilot stays as it is.'); }
    if (m.do === 'mine') return say(true, 'You already have the controls.');
    say(m.do === 'status', pid ? 'A copilot is flying, but I cannot reach it.' : 'The copilot is not flying right now.');
  }

  // Command line for an order, or a sentence that says what is missing.
  #argsFor(m) {
    const up = x => String(x ?? '').trim().toUpperCase(), rw = x => { const r = up(x); return /^\d[LCR]?$/.test(r) ? `0${r}` : r; };
    const from = up(m.from), to = up(m.to), dep = rw(m.dep), arr = rw(m.arr);
    if (!['takeoff', 'land', 'taxi', 'park', 'check'].includes(m.do)) return `I don't know the order ${m.do}.`;
    for (const [name, v, re] of [['departure airport', from, ICAO], ['destination', to, ICAO], ['departure runway', dep, RUNWAY], ['landing runway', arr, RUNWAY]]) if (v && !re.test(v)) return `I don't understand the ${name} "${v}".`;
    // Without an airport it flies the SimBrief plan.
    const route = [];
    if (m.do === 'land') { if (!to || !arr) return 'Tell me the airport and the runway to land on.'; route.push('--here', '--at', to, '--arr', arr); }
    else if (to || from) {
      if (!to || !arr || !dep) return 'Tell me the airports and both runways.';
      if (from && from !== to) route.push('--from', from, '--at', to, '--dep', dep, '--arr', arr);
      else if (dep !== arr) return 'A circuit lands on the runway it left from.';
      else route.push('--at', to, '--circuit', '--arr', arr);
    } else { if (dep) route.push('--dep', dep); if (arr) route.push('--arr', arr); }
    if (['left', 'right'].includes(m.missed)) route.push('--missed', m.missed);
    if (m.taxiIn === false) route.push('--no-taxi');
    // Without a plan the flight computer has no takeoff data to compare with.
    if (to && m.do === 'takeoff') route.push('--looked', 'takeoff speeds,takeoff flaps');
    if (m.do === 'taxi') route.push('--taxi-out');
    if (m.do === 'park') { route.push('--taxi-in'); if (m.stand) route.push('--stand', String(m.stand)); }
    if (m.do === 'check') route.push(m.which === 'gate' ? '--gate-check' : '--takeoff-check');
    if (m.do !== 'check') route.push('--taxi-kt', '20');
    return route;
  }

  // The autopilot holds the aircraft for the few seconds between two copilots.
  async #handOver() {
    if (!this.child) return true;
    const old = this.child, gone = new Promise(r => old.once('exit', () => r(true)));
    old.quiet = true;
    old.send({ id: 'handover', do: 'mine' });
    return Promise.race([gone, new Promise(r => setTimeout(() => { old.quiet = false; r(false); }, this.handoverMs))]);
  }

  #run(job, args) {
    const child = this.child = this.start(args);
    this.job = job;
    child.open = new Map();   // orders it has not answered yet
    if (job !== 'check') this.#setState(job === 'land', job === 'land' ? 'handover' : 'preparing');
    child.on('message', m => {
      child.open.delete(m.id);
      if (child.quiet || m.id === 'handover') return;
      if (m.event === 'state') this.#setState(m.flying, m.phase); else this.send(m);
    });
    child.on('error', e => this.send({ event: 'say', say: `The copilot did not start: ${e.message}` }));
    child.on('exit', code => {
      if (this.child === child) { this.child = null; this.job = null; }
      for (const [id, what] of child.open) this.send(what === 'mine' ? { id, ok: true, say: 'Your controls.' } : { id, ok: false, say: 'My program had just ended, so I did nothing.' });
      child.open.clear();
      if (!child.quiet) { this.send({ event: 'done', job, ok: code === 0 }); this.#setState(false, 'idle'); }
    });
  }
}

export const PIPE = () => process.env.COPILOT_PIPE || (process.platform === 'win32' ? '\\\\.\\pipe\\afk-copilot' : join(tmpdir(), 'afk-copilot.sock'));

// Listens until it is ended. Rejects when another desk already has the pipe.
export async function serve(path = PIPE(), options = {}) {
  const guests = new Set(), send = m => { for (const g of guests) g.write(JSON.stringify(m) + '\n'); };
  const desk = new Desk({ ...options, send });
  const server = createServer(guest => {
    guests.add(guest);
    guest.on('close', () => guests.delete(guest));
    guest.on('error', () => guests.delete(guest));   // the crew app went away; the flight goes on
    guest.write(JSON.stringify(desk.state) + '\n');
    createInterface({ input: guest }).on('line', line => {
      let m; try { m = JSON.parse(line); } catch { return; }
      desk.take(m);
    }).on('error', () => {});
  });
  const listen = () => new Promise((ok, no) => { server.once('error', no); server.listen(path, () => { server.off('error', no); ok(); }); });
  try { await listen(); } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    if (process.platform === 'win32' || await answers(path)) throw new Error('A copilot desk is already running.');
    rmSync(path); await listen();   // a socket file left behind by a desk that is gone
  }
  return { desk, server };
}
async function answers(path) {
  const { connect } = await import('node:net');
  return new Promise(r => { const c = connect(path, () => { c.destroy(); r(true); }); c.on('error', () => r(false)); });
}
