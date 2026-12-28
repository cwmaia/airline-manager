// The talking crew: joins X-Plane, the fixed callouts, hearing, Claude and the
// voice. It watches and talks; it has no way to move a control.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, openSync, readSync, closeSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { XPlaneClient } from '../../bridge/xplane/webapi.js';
import { Watch } from '../../bridge/xplane/watch.js';
import { decodeBytes } from '../../bridge/xplane/aircraft.js';
import { Fmc } from '../../bridge/xplane/fmc.js';
import { loadSettings } from '../settings.js';
import { fetchLatestOfp, ofpToPlan, briefing } from '../simbrief.js';
import { distanceKm } from '../../world/geo.js';
import { Callouts } from './callouts.js';
import { pushCheck, takeoffCheck, cabinCheck, stableCheck, summary } from './checks.js';
import { Brain, MODELS, DEFAULT_MODEL, plainError } from './brain.js';
import { describe } from './describe.js';
import { VOICES } from './speech.js';
import { Notebook, sessionId } from './notebook.js';
import { Memory } from './memory.js';
import { Initiative, LEVELS, calm } from './initiative.js';

export const HOME = process.env.CREW_HOME || join(homedir(), '.afk-crew');
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const TALK_DEFAULTS = { model: DEFAULT_MODEL, voice: 'michael', takeoffCallouts: true, sayCopilot: true, talkative: 'normal', project: '', talkCommand: 'afk/crew/talk' };
const FIXED = ['Eighty knots', 'V 1', 'Rotate', 'Positive rate', 'Ten thousand feet, climbing', 'One thousand. Stable', 'Five hundred'];

// "Stop", "abort the takeoff": a short order, not a question about stopping.
export const isStop = text => /\b(stop|abort|reject)\b/i.test(text) && !text.includes('?') && text.trim().split(/\s+/).length <= 5 && !/\b(don'?t|not|talking|speaking)\b/i.test(text);

const PATIENCE = 30_000;                                      // how long a request to the copilot may stay unanswered

export class Crew {
  constructor({ home = HOME, speech = null, send = () => {}, fetchImpl = fetch, makeBrain = o => new Brain(o), exec } = {}) {
    Object.assign(this, { home, speech, send, fetchImpl, makeBrain });
    this.options = this.#load();
    this.callouts = new Callouts({ takeoff: this.options.takeoffCallouts });
    this.notebook = new Notebook(join(home, 'notebook'), { exec });
    // with a shared notebook, the handbook and logbook live there
    this.memory = new Memory(this.notebook.linked ? this.notebook.dir : home); this.news = []; this.caught = new Set();
    this.initiative = new Initiative({ level: this.options.talkative });
    this.thinking = 0; this.quietAt = 0; this.holding = false;
    this.queue = []; this.copilot = []; this.plan = null; this.watch = null; this.turn = 0; this.closed = false; this.spent = 0;
    this.feedPath = join(home, 'copilot-feed.jsonl'); this.requestPath = join(home, 'captain-requests.jsonl'); this.captainSaid = null; this.open = new Map();
    this.feedAt = existsSync(this.feedPath) ? statSync(this.feedPath).size : 0;
  }

  // ---- settings and key
  #load() { try { return { ...TALK_DEFAULTS, ...JSON.parse(readFileSync(join(this.home, 'talk.json'), 'utf8')) }; } catch { return { ...TALK_DEFAULTS }; } }
  saveOptions(o) {
    const next = { ...this.options };
    if (MODELS[o.model]) next.model = o.model;
    if (o.voice in VOICES) next.voice = o.voice;
    if (o.project === '' || sessionId(o.project)) next.project = o.project && sessionId(o.project);
    if (o.talkative in LEVELS) next.talkative = o.talkative;
    for (const k of ['takeoffCallouts', 'sayCopilot']) if (typeof o[k] === 'boolean') next[k] = o[k];
    if (/^[\w/.-]{3,100}$/.test(o.talkCommand ?? '')) next.talkCommand = o.talkCommand;
    mkdirSync(this.home, { recursive: true });
    writeFileSync(join(this.home, 'talk.json'), JSON.stringify(next, null, 2));
    if (next.model !== this.options.model) this.#dropBrain();
    if (next.talkCommand !== this.options.talkCommand) this.client?.close();
    const newVoice = next.voice !== this.options.voice;
    this.options = next; this.callouts.takeoff = next.takeoffCallouts; this.initiative.level = next.talkative;
    if (newVoice) this.prepareCallouts();
    return next;
  }
  get keyPath() { return join(this.home, 'claude-key'); }
  #key() { try { return readFileSync(this.keyPath, 'utf8').trim(); } catch { return ''; } }
  hasKey() { return Boolean(this.#key()); }
  saveKey(key) {
    const k = String(key ?? '').trim();
    if (!/^sk-ant-[\w-]{20,}$/.test(k)) throw Object.assign(new Error('That does not look like an Anthropic API key (it starts with sk-ant-)'), { status: 400 });
    mkdirSync(this.home, { recursive: true });
    writeFileSync(this.keyPath, k, { mode: 0o600 });
    this.#dropBrain();
  }
  forgetKey() { if (existsSync(this.keyPath)) unlinkSync(this.keyPath); this.#dropBrain(); }
  #dropBrain() { this.spent += this.brain?.cost ?? 0; this.brain = null; }

  status() {
    return {
      xplane: Boolean(this.watch), aircraft: this.watch?.aircraft ?? null, known: this.watch?.profile?.id === 'zibo738',
      unread: this.watch?.missing.length ?? 0, talkButton: Boolean(this.watch?.talkReady), speech: Boolean(this.speech), notebook: this.notebook.linked, key: this.hasKey(),
      plan: this.plan ? briefing(this.plan) : this.planNote ?? null, cost: this.spent + (this.brain?.cost ?? 0), options: this.options,
    };
  }

  // ---- X-Plane
  async run() {
    this.prepareCallouts();
    this.#share();
    this.loadPlan().catch(() => {});
    while (!this.closed) {
      try { await this.#fly(); } catch (e) { this.why = e.message; }
      this.watch = null;
      this.send('status', this.status());
      await sleep(3000);
    }
  }
  async #fly() {
    const { host, port } = loadSettings().xplane;
    const client = this.client = new XPlaneClient(`http://${host}:${port}`);
    await client.connect();
    const watch = await new Watch(client, { ptt: this.options.talkCommand, onTalk: down => this.talk(down) }).start();
    this.watch = watch; this.holding = false;
    // same aircraft after a lost connection: carry on, don't repeat callouts
    if (watch.path !== this.lastPath) { this.callouts.reset(); this.initiative.reset(); this.lastPath = watch.path; this.retries = 3; }
    this.send('status', this.status());
    try {
      for (let i = 0; !this.closed && client.ws; i++) {
        const s = watch.state();
        this.#checkPlan(s);
        this.#log(s);
        for (const c of this.callouts.feed(s, this.plan)) this.say(c.text, { urgent: c.priority > 1, who: 'callout' });
        if (i % 10 === 0) { this.#readFeed(); this.#speakUp({ ...s, touchdownFpm: this.touchdownFpm }); }
        // another aircraft was loaded, or its plugins were still starting: look again
        if (i % 50 === 49) {
          const path = decodeBytes(await client.get('sim/aircraft/view/acf_relative_path'));
          if (path !== watch.path || ((!watch.talkReady || (watch.profile && watch.missing.length)) && this.retries-- > 0)) return;
        }
        // the talk command can appear later, when FlyWithLua's scripts are reloaded; look again while parked
        if (i % 300 === 299 && !watch.talkReady && s.onGround && s.gsKt < 1) return;
        await sleep(100);
      }
    } finally { client.close(); }
  }
  async loadPlan() {
    const plan = ofpToPlan(await fetchLatestOfp(loadSettings().simbrief, this.fetchImpl));
    this.plan = plan; this.planSeen = false; this.planNote = null;
    this.send('status', this.status());
    return plan;
  }
  // SimBrief hands out the latest plan, which may be yesterday's flight. A plan
  // that doesn't start where the aircraft is parked is worse than none.
  #checkPlan(s) {
    if (!this.plan || this.planSeen || s.lat === undefined || s.lon === undefined || s.onGround === undefined) return;
    this.planSeen = true;
    const from = this.plan.waypoints[0];
    if (!s.onGround || !Number.isFinite(from.lat) || distanceKm(s, from) < 10) return;
    this.planNote = `The latest SimBrief plan, ${this.plan.from} to ${this.plan.to}, doesn't start here, so I'm not using it`;
    this.plan = null;
    this.send('status', this.status());
  }

  // Lines the copilot program writes about what it is doing.
  #readFeed() {
    if (!existsSync(this.feedPath)) return;
    const size = statSync(this.feedPath).size;
    if (size < this.feedAt) this.feedAt = 0;
    if (size === this.feedAt) return;
    const buf = Buffer.alloc(Math.min(size - this.feedAt, 65536)), fd = openSync(this.feedPath, 'r');
    try { readSync(fd, buf, 0, buf.length, this.feedAt); } finally { closeSync(fd); }
    const end = buf.lastIndexOf(10) + 1;                    // keep a half-written line for next time
    this.feedAt += end || (buf.length === 65536 ? buf.length : 0);
    for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (typeof m.text !== 'string' || !m.text) continue;
      this.copilotAt = Date.now();
      this.copilot = [...this.copilot, m.text.slice(0, 200)].slice(-4);
      // don't fall behind when it writes a lot
      const answer = this.open.size > 0;                      // the captain waits for this one, so it is never dropped
      if (m.id && this.open.has(m.id)) this.open.delete(m.id); else if (!m.id) this.open.clear();
      if (answer || (this.options.sayCopilot && this.queue.length < 2)) this.say(m.text.slice(0, 200), { who: 'copilot program', keep: answer });
    }
  }

  // ---- talking
  talk(down) {
    this.holding = down;
    if (down) this.hush();
    this.send('talk', { down });
  }
  hush() { this.turn++; this.abort?.abort(); this.queue = this.queue.filter(j => j.keep); this.quietAt = Date.now(); this.send('hush', {}); }

  async heard(pcm) {
    if (!this.speech) throw Object.assign(new Error('Speech is not installed yet: run npm run talk:setup'), { status: 409 });
    if (pcm.length < 16000 * 2 * 0.3) return { text: '' };
    const t = Date.now(), text = await this.speech.hear(pcm);
    if (!/[a-z0-9]/i.test(text)) { this.say('Say again, captain?'); return { text: '' }; }
    this.ask(text, t).catch(e => console.error(e.message));
    return { text, ms: Date.now() - t };
  }

  // Keeps the shared notebook up to date: often while a question is out, otherwise once a minute.
  async #share() {
    if (!this.notebook.linked) return;
    while (!this.closed) {
      try { await this.notebook.sync(); this.shareError = null; } catch (e) { if (this.shareError !== e.message) console.error(this.shareError = e.message); }
      for (const a of this.notebook.answers()) this.news.push({ brief: `The project answered the question "${a.question}". Tell the captain, starting with what it is about. The answer: ${a.text}`, fallback: `The project answered: ${a.text}` });
      for (const q of this.notebook.overdue(10 * 60_000)) this.news.push({ brief: `The project has not answered "${q.question}" yet after ten minutes. Tell the captain in one sentence; the answer will come when it is ready.`, fallback: 'No answer from the project yet.' });
      for (let i = 0; i < (this.notebook.waiting.size ? 5 : 60) && !this.closed; i++) await sleep(this.tick ?? 1000);
    }
  }

  // How long answers take, without what was said: to compare the models.
  #time(entry) { try { appendFileSync(join(this.home, 'talk-times.jsonl'), `${JSON.stringify({ t: Date.now(), ...entry })}\n`); } catch (e) { console.error(e.message); } }

  // One logbook line per flight, written as soon as the aircraft has slowed down.
  #log(s) {
    const p = this.seen;
    if (s.paused || s.onGround === undefined || s.simTime === undefined) return;
    this.seen = s;
    if (!p) return;
    if (s.simTime < p.simTime || Math.abs(s.altFt - p.altFt) > 3000) { this.air = null; return; }
    if (p.onGround && !s.onGround) { this.air ??= { from: s.simTime, top: 0 }; this.touchdownFpm = undefined; }
    if (!this.air) return;
    if (!s.onGround) { this.air.top = Math.max(this.air.top, s.altFt); return; }
    if (!p.onGround) this.touchdownFpm = p.vsFpm;                               // the last reading before the wheels touched
    if (s.gsKt < 30) {
      const mins = Math.round((s.simTime - this.air.from) / 60), trip = this.plan ? `${this.plan.from} to ${this.plan.to}` : 'Flight without a plan';
      if (mins >= 3) this.#write('flight', `${trip}, ${s.aircraft}, ${mins} minutes, up to ${Math.round(this.air.top / 100) * 100} ft${this.touchdownFpm === undefined ? '' : `, touchdown ${Math.round(-this.touchdownFpm)} feet per minute`}. ${this.caught.size ? `Put right or pointed out on the way: ${[...this.caught].join('; ')}` : 'The checks found nothing wrong'}.`);
      this.air = null; this.caught.clear();
    }
  }
  #write(kind, text) { const e = this.memory.add(kind, text); this.send('logbook', this.memory.entries()); return e; }
  forget(t) { this.memory.remove(t); this.#dropBrain(); return this.memory.entries(); }
  #note(items) { for (const i of items) if (i.ok === false) this.caught.add(i.say); }

  // The crew starts talking itself, once nobody else is and a pause has passed.
  #speakUp(s) {
    const free = !this.holding && !this.thinking && !this.speakingNow && Date.now() > this.quietAt + 6000;
    if (free && !(s.onGround && s.gsKt > 35)) for (const [id, r] of this.open) if (Date.now() - r.t > PATIENCE) {
      this.open.delete(id);
      return this.say(`No answer from the copilot yet about this: ${r.request}`);
    }
    const copilot = Date.now() - (this.copilotAt ?? 0) < 10 * 60_000;
    const m = this.initiative.feed(s, this.plan, { free, copilot }) ?? (free && calm(s, this.plan) ? this.news.shift() : null);
    if (!m) return;
    if (m.items) { this.#note(m.items); this.send('check', { check: m.check, items: m.items }); }
    if (m.say) return this.say(m.say);
    this.#think(m.brief, { moment: true, fallback: m.fallback }).catch(e => console.error(e.message));
  }

  ask(text, startedAt = Date.now()) {
    this.hush();
    this.send('line', { who: 'you', text });
    if (isStop(text) && Date.now() - (this.copilotAt ?? 0) < 30 * 60_000) {     // no time to think about this one
      this.#request(text, 'stop');
      this.say('Stop, passed on. Take over if it does not react.', { urgent: true });
      return Promise.resolve();
    }
    return this.#think(text, { startedAt });
  }

  async #think(text, { startedAt = Date.now(), moment = false, fallback } = {}) {
    const turn = this.turn, abort = this.abort = new AbortController();
    const key = this.#key();
    if (!key && !this.brain) return moment ? fallback && this.say(fallback) : this.say('I need an A P I key before I can talk. Please add it in the crew window.');
    this.brain ??= this.makeBrain({ apiKey: key, model: this.options.model, tools: this.#tools(), knowledge: this.memory.text() });
    if (!moment) this.first = { turn, startedAt, heardMs: Date.now() - startedAt };
    this.captainSaid = moment ? null : text;
    this.thinking++;
    try {
      const said = await this.brain.ask(text, describe(this.watch?.state(), { copilot: this.copilot }), s => { if (this.first?.turn === turn) this.first.thoughtMs ??= Date.now() - this.first.startedAt; if (turn === this.turn) this.say(s, { turn }); }, abort.signal, { moment });
      if (!said && !moment && turn === this.turn) this.say([...this.open.values()].some(r => r.t >= startedAt) ? "I've passed that on." : "Sorry, I have no answer to that. Say it another way?", { turn });
    } catch (e) {
      console.error(e.message);
      const words = moment ? fallback : plainError(e);
      if (turn === this.turn && words) this.say(words, { turn });
    } finally { this.thinking--; }
    this.send('status', this.status());
  }

  // What the captain asked of the copilot program. `heard` is always the captain's
  // own words, so whoever acts on it doesn't depend on Claude's reading of them.
  #request(heard, request) {
    const t = Date.now(), id = randomUUID().slice(0, 8);
    mkdirSync(this.home, { recursive: true });
    appendFileSync(this.requestPath, `${JSON.stringify({ t, id, heard, request })}\n`);
    this.open.set(id, { t, request });
  }

  #tools() {
    const live = () => { if (!this.watch) throw new Error('X-Plane is not connected'); return this.watch.state(); };
    return {
      run_check: ({ check }) => {
        const s = live();
        if (!s.known) return 'No checklist for this aircraft yet, only for the Zibo 737.';
        if (check === 'cabin') return cabinCheck(s, this.plan?.waypoints[0].elev).say;
        if (check === 'approach') return stableCheck(s).say;
        const items = (check === 'push' ? pushCheck : takeoffCheck)(s, this.plan);
        this.send('check', { check, items });
        this.initiative.track(check, items);
        this.#note(items);
        return `${this.plan ? '' : 'No flight plan loaded, so the altitudes could not be compared.\n'}${summary(items, 'Everything passes.')}\n${items.map(i => `${i.ok === null ? 'UNKNOWN' : i.ok ? 'OK' : 'NOT OK'} ${i.id}: ${i.say}${i.fix ? ` -> ${i.fix}` : ''}`).join('\n')}`;
      },
      read_flight_computer: async () => {
        live();
        const style = this.watch.profile?.fmc;
        if (!style) return 'This aircraft has no flight computer I can read.';
        return (await new Fmc(this.watch.x, style).screen()).join('\n');
      },
      remember: ({ note }) => { this.#write('note', note); return 'Written down.'; },
      tell_copilot: ({ request }) => {
        if (!this.captainSaid) throw new Error('The captain has not asked for this. Ask them first.');
        this.#request(this.captainSaid, request);
        return 'Delivered, not done. The copilot program decides and answers later. Tell the captain only that you passed it on.';
      },
      ask_project: async ({ question }) => {
        await this.notebook.ask(this.options.project, question, describe(this.watch?.state(), { copilot: this.copilot }));
        return 'Sent. The answer comes later and you will be told when it is there.';
      },
      read_flight_plan: () => (this.plan ? `${briefing(this.plan)}\nRoute: ${this.plan.route}\nElevations: ${this.plan.from} ${this.plan.waypoints[0].elev} ft, ${this.plan.to} ${this.plan.waypoints.at(-1).elev} ft` : this.planNote ?? 'No SimBrief plan is loaded.'),
    };
  }

  // Sentences wait their turn. An urgent callout doesn't: its sound is ready
  // from the start, and the window plays it over anything else.
  say(text, { urgent = false, who = 'crew', turn, keep = false } = {}) {
    const job = { text, urgent, who, turn, keep };
    this.send('line', { who, text });
    if (urgent) return void this.#voice(job);
    this.queue.push(job);
    this.#speakQueue();
  }
  async #speakQueue() {
    if (this.speakingNow) return;
    this.speakingNow = true;
    try { while (this.queue.length) await this.#voice(this.queue.shift()); } finally { this.speakingNow = false; }
  }
  async #voice(job) {
    const sound = this.speech && await this.speech.speak(job.text, { voice: this.options.voice, keep: FIXED.includes(job.text) }).catch(e => (console.error(e.message), null));
    if (job.turn !== undefined && job.turn !== this.turn) return;                // cut off meanwhile
    const ms = this.first && job.turn === this.first.turn ? Date.now() - this.first.startedAt : undefined;
    if (ms !== undefined) { this.#time({ model: this.options.model, heardMs: this.first.heardMs, thoughtMs: this.first.thoughtMs, spokenMs: ms }); this.first = null; }
    // the window plays one after another, so count how long it will be talking
    const secs = sound ? Buffer.byteLength(sound.pcm, 'base64') / 2 / sound.rate : job.text.length / 14;
    this.quietAt = Math.max(this.quietAt, Date.now()) + secs * 1000;
    this.send('sound', { text: job.text, urgent: job.urgent, ms, ...(sound ?? {}) });
  }
  async prepareCallouts() { if (this.speech) for (const t of FIXED) await this.speech.speak(t, { voice: this.options.voice, keep: true }).catch(() => {}); }

  close() { this.closed = true; this.client?.close(); this.abort?.abort(); }
}
