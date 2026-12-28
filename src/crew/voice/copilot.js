// The line to the copilot program that flies: one JSON message per line over a
// pipe on this PC. The program keeps flying when the crew app closes, and the
// app finds it again when it comes back. Only one can own the pipe.
//   app -> program  {id, do, ...}        program -> app  {id, ok, say} | {event, say?, flying?, phase?}
import { connect } from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PIPE = process.env.COPILOT_PIPE || (process.platform === 'win32' ? '\\\\.\\pipe\\afk-copilot' : join(tmpdir(), 'afk-copilot.sock'));
const SCRIPT = fileURLToPath(new URL('../../../scripts/xplane-jet.mjs', import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const launch = () => { spawn(process.execPath, [SCRIPT, '--serve'], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref(); };

export class Copilot {
  constructor({ path = PIPE, start = launch, onEvent = () => {}, onReadings = () => {}, onHello = () => {}, patience = 3000 } = {}) { Object.assign(this, { path, start, onEvent, onReadings, onHello, patience }); this.jobs = new Map(); this.next = 1; this.flying = false; this.phase = null; this.socket = null; }
  // at work from getting ready until it lets go: nothing else may move flaps, gear or dials then
  get busy() { return this.flying || !['idle', null].includes(this.phase); }
  get linked() { return Boolean(this.socket); }

  #open() {
    return new Promise((resolve, reject) => {
      const s = connect(this.path);
      let rest = '';
      s.setEncoding('utf8');
      s.on('connect', () => { this.socket = s; resolve(); });
      s.on('error', reject);
      s.on('data', d => { const lines = (rest + d).split('\n'); rest = lines.pop(); for (const l of lines) this.#read(l); });
      s.on('close', () => {
        if (this.socket !== s) return;
        const was = this.busy;
        this.socket = null; this.flying = false; this.phase = null;
        for (const j of this.jobs.values()) j({ ok: false, say: 'I lost the flying program before it answered' });
        this.jobs.clear();
        this.onEvent({ event: 'lost', flying: was });
      });
    });
  }
  #read(line) {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined) { const j = this.jobs.get(m.id); this.jobs.delete(m.id); return j?.(m); }
    if (m.event === 'readings') return this.onReadings(m.state);
    if (m.event === 'hello') return this.onHello(m);
    if (typeof m.flying === 'boolean') this.flying = m.flying;
    if (m.phase !== undefined) this.phase = m.phase;
    this.onEvent(m);
  }

  // Finds the running program, or starts one and waits for it.
  async join() { try { await this.#open(); return true; } catch { return false; } }
  ready() { return this.linked ? Promise.resolve(true) : this.joining ??= this.#ready().finally(() => { this.joining = null; }); }
  async #ready() {
    if (await this.join()) return true;
    this.start();
    for (let i = 0; i < 20; i++) { await sleep(250); if (await this.join()) return true; }
    return false;
  }

  async order(o) {
    if (!await this.ready()) return { ok: false, say: "The flying program didn't start, so I can't do that" };
    const id = this.next++;
    return new Promise(resolve => {
      const t = setTimeout(() => { this.jobs.delete(id); resolve({ ok: false, say: "The flying program isn't answering. I don't know if it did that" }); }, this.patience);
      this.jobs.set(id, m => { clearTimeout(t); resolve(m); });
      this.socket.write(`${JSON.stringify({ ...o, id })}\n`);
    });
  }
  close() { const s = this.socket; this.socket = null; s?.destroy(); }
}
