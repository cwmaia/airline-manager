// The talking crew: joins whichever simulator is running, the fixed callouts, hearing, Claude and the
// voice. What it may move is the fixed list in orders.js: small things through
// hands.js, the flying through the copilot program.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, openSync, readSync, closeSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { joinXPlane } from '../../bridge/xplane/cockpit.js';
import { joinMsfs } from '../../bridge/msfs/cockpit.js';
import { Hands } from '../../bridge/xplane/hands.js';
import { loadSettings } from '../settings.js';
import { fetchLatestOfp, ofpToPlan, briefing } from '../simbrief.js';
import { distanceKm } from '../../world/geo.js';
import { Callouts } from './callouts.js';
import { pushCheck, takeoffCheck, cabinCheck, stableCheck, summary } from './checks.js';
import { ORDERS, makeOrder, hearOrders, yesOrNo, readBack, question } from './orders.js';
import { Copilot } from './copilot.js';
import { TalkKey, KEYS } from './key.js';
import { Brain, MODELS, DEFAULT_MODEL, plainError } from './brain.js';
import { describe } from './describe.js';
import { pageWords, repair, vocabulary } from './vocabulary.js';
import { VOICES } from './speech.js';
import { Notebook, sessionId } from './notebook.js';
import { Memory } from './memory.js';
import { sentences } from './words.js';
import { Initiative, LEVELS, calm, crashed } from './initiative.js';

export const HOME = process.env.CREW_HOME || join(homedir(), '.afk-crew');
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const TALK_DEFAULTS = { model: DEFAULT_MODEL, voice: 'michael', takeoffCallouts: true, sayCopilot: true, keepSound: false, talkative: 'normal', voiceOnly: true, project: '', talkCommand: 'afk/crew/talk', talkKey: 'right ctrl' };
const FIXED = ['Eighty knots', 'V 1', 'Rotate', 'Positive rate', 'Ten thousand feet, climbing', 'One thousand. Stable', 'Five hundred'];

const isOrder = text => { try { return Boolean(hearOrders(text)); } catch { return true; } };   // one outside the limits is still an order
// "Stop", "abort the takeoff": a short order, not a question about stopping.
export const isStop = text => /\b(stop|abort|reject)\b/i.test(text) && !text.includes('?') && text.trim().split(/\s+/).length <= 5 && !/\b(don'?t|not|talking|speaking)\b/i.test(text);

export class Crew {
  constructor({ home = HOME, speech = null, send = () => {}, fetchImpl = fetch, makeBrain = o => new Brain(o), exec, flyer, sims = [joinXPlane, joinMsfs], keyOptions } = {}) {
    Object.assign(this, { home, speech, send, fetchImpl, makeBrain, sims });
    this.options = this.#load();
    this.callouts = new Callouts({ takeoff: this.options.takeoffCallouts });
    this.notebook = new Notebook(join(home, 'notebook'), { exec });
    // with a shared notebook, the handbook and logbook live there
    this.memory = new Memory(this.notebook.linked ? this.notebook.dir : home); this.news = []; this.caught = new Set();
    this.initiative = new Initiative({ level: this.options.talkative });
    this.thinking = 0; this.quietAt = 0; this.holding = false;
    this.queue = []; this.copilot = []; this.plan = null; this.watch = null; this.turn = 0; this.closed = false; this.spent = 0;
    this.feedPath = join(home, 'copilot-feed.jsonl'); this.captainSaid = null;
    this.usual = this.flyer = flyer ?? new Copilot(); this.flyer.onEvent = m => this.#news(m); this.hands = null;
    this.key = new TalkKey(down => this.talk(down), keyOptions); this.pending = null;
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
    for (const k of ['takeoffCallouts', 'sayCopilot', 'keepSound', 'voiceOnly']) if (typeof o[k] === 'boolean') next[k] = o[k];
    if (Object.hasOwn(KEYS, o.talkKey ?? '')) next.talkKey = o.talkKey;
    if (/^[\w/.-]{3,100}$/.test(o.talkCommand ?? '')) next.talkCommand = o.talkCommand;
    mkdirSync(this.home, { recursive: true });
    writeFileSync(join(this.home, 'talk.json'), JSON.stringify(next, null, 2));
    if (next.model !== this.options.model) this.#dropBrain();
    if (next.talkCommand !== this.options.talkCommand) this.watch?.close?.();
    if (next.talkKey !== this.options.talkKey) this.key.set(next.talkKey);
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
      sim: this.watch ? this.watch.name ?? 'X-Plane' : null, aircraft: this.watch?.aircraft ?? null, known: Boolean(this.watch?.known),
      unread: this.watch?.missing.length ?? 0, talkButton: Boolean(this.watch?.talkReady) || this.key.ready, keys: Object.keys(KEYS), speech: Boolean(this.speech), notebook: this.notebook.linked, key: this.hasKey(),
      plan: this.plan ? briefing(this.plan) : this.planNote ?? null, cost: this.spent + (this.brain?.cost ?? 0), options: this.options,
    };
  }

  // ---- the simulator
  async run() {
    this.prepareCallouts();
    this.key.set(this.options.talkKey);
    this.#share();
    this.loadPlan().catch(() => {});
    while (!this.closed) {
      try { await this.#fly(); } catch (e) { this.why = e.message; }
      this.watch = this.hands = null;
      this.send('status', this.status());
      // the flying program may only be starting again: look for it at once for a while
      await sleep(Date.now() - (this.lostAt ?? 0) < 30_000 ? 300 : 3000);
    }
  }
  async #fly() {
    let watch = null;
    for (const join of this.sims) if (!watch && !this.closed) watch = await join({ talkCommand: this.options.talkCommand, onTalk: down => this.talk(down) }).catch(e => { this.why = e.message; return null; });
    if (!watch) return;
    if (this.closed) return watch.close();
    this.watch = watch; this.holding = false; this.hands = watch.hands; this.pending = null;
    // a simulator with its own flying program
    if (watch.flyer) { this.flyer = watch.flyer; this.flyer.onEvent = m => this.#news(m); }
    // same aircraft after a lost connection: carry on, don't repeat callouts
    if (watch.path !== this.lastPath) { this.callouts.reset(); this.initiative.reset(); this.lastPath = watch.path; }
    this.send('status', this.status());
    try {
      for (let i = 0; !this.closed && watch.live; i++) {
        const s = watch.state();
        this.#checkPlan(s);
        this.#log(s);
        if (!this.voiceOnly) for (const c of this.callouts.feed(s, this.plan)) if (!this.silent || c.id === 'cabin') this.say(c.text, { urgent: c.priority > 1, who: 'callout' });
        if (i % 10 === 0 && !this.voiceOnly) { this.#readFeed(); this.#speakUp({ ...s, touchdownFpm: this.touchdownFpm }); }
        if (i % 50 === 0 && !this.flyer.linked) this.flyer.join();   // it may be flying since before I started
        if (i % 50 === 49 && await watch.changed()) return;
        // the talk command can appear later, when FlyWithLua's scripts are reloaded; look again while parked
        if (i % 300 === 299 && !watch.talkReady && !watch.flyer && s.onGround && s.gsKt < 1) return;
        await sleep(100);
      }
    } finally { this.lostAt = Date.now(); watch.close(); this.watch = null; this.hands = null; this.flyer = this.usual; }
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
    if (this.flyer.linked) { this.feedAt = size; return; }   // it tells me directly
    const buf = Buffer.alloc(Math.min(size - this.feedAt, 65536)), fd = openSync(this.feedPath, 'r');
    try { readSync(fd, buf, 0, buf.length, this.feedAt); } finally { closeSync(fd); }
    const end = buf.lastIndexOf(10) + 1;                    // keep a half-written line for next time
    this.feedAt += end || (buf.length === 65536 ? buf.length : 0);
    for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (typeof m.text !== 'string' || !m.text) continue;
      this.copilotAt = Date.now();
      this.#happened(m.text);
      // don't fall behind when it writes a lot
      if (this.options.sayCopilot && !this.silent && this.queue.length < 2) this.say(m.text.slice(0, 200));
    }
  }

  // ---- talking
  talk(down) {
    this.holding = down;
    if (down) this.hush();
    this.send('talk', { down });
  }
  hush() { this.turn++; this.abort?.abort(); this.queue = this.queue.filter(j => j.keep); this.quietAt = Date.now(); this.send('hush', {}); }

  // Airports near us and on the route, looked up again after 50 km or a new plan.
  #expected() {
    const s = this.watch?.state() ?? {}, was = this.words;
    if (was && was.plan === this.plan && (s.lat === undefined || (was.lat !== undefined && distanceKm(s, was) < 50))) return was.list;
    this.words = { lat: s.lat, lon: s.lon, plan: this.plan, list: vocabulary({ lat: s.lat, lon: s.lon, codes: this.plan ? [this.plan.from, this.plan.to] : [] }) };
    return this.words.list;
  }

  // For tuning, only when the captain switches it on, and only on this PC: 16 kHz mono sound next to what was understood.
  #keep(pcm, text, t) {
    const dir = join(this.home, 'recordings'), h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    try { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${t}.wav`), Buffer.concat([h, pcm])); appendFileSync(join(dir, 'heard.jsonl'), `${JSON.stringify({ t, text })}\n`); } catch (e) { console.error(e.message); }
  }

  async heard(pcm) {
    if (!this.speech) throw Object.assign(new Error('Speech is not installed yet: run npm run talk:setup'), { status: 409 });
    if (pcm.length < 16000 * 2 * 0.3) return { text: '' };
    const t = Date.now(), text = repair(await this.speech.hear(pcm, pcm.length > 16000 * 2 * 1.6 ? [...new Set([...pageWords(this.notebook.now()), ...this.#expected()])] : []));   // in a bare "yes" it would find words that aren't there
    if (this.options.keepSound) this.#keep(pcm, text, t);
    if (!/[a-z0-9]/i.test(text)) { this.say('Say again, captain?'); return { text: '' }; }
    this.ask(text, t).catch(e => console.error(e.message));
    return { text, ms: Date.now() - t };
  }

  // Keeps the shared notebook up to date: often while a question is out, every 15 seconds in flight, otherwise once a minute.
  async #share() {
    if (!this.notebook.linked) return;
    while (!this.closed) {
      try { await this.notebook.sync(); this.shareError = null; } catch (e) { if (this.shareError !== e.message) console.error(this.shareError = e.message); }
      if (this.voiceOnly) for (const a of this.notebook.answers()) { if (a.text !== '-') this.tell(a.text); }   // word for word; "-" means nothing to say
      else for (const a of this.notebook.answers()) this.news.push({ brief: `The project answered the question "${a.question}". Tell the captain, starting with what it is about. The answer: ${a.text}`, fallback: `The project answered: ${a.text}` });
      for (const text of this.notebook.messages()) this.tell(text);
      if (this.voiceOnly) { for (const q of this.notebook.overdue(3 * 60_000)) this.send('line', { who: 'crew', text: `No answer yet to: ${q.question.slice(0, 80)}` }); }
      else for (const q of this.notebook.overdue(10 * 60_000)) this.news.push({ brief: `The project has not answered "${q.question}" yet after ten minutes. Tell the captain in one sentence; the answer will come when it is ready.`, fallback: 'No answer from the project yet.' });
      for (let i = 0; i < (this.notebook.waiting.size ? 5 : this.watch ? 5 : 60) && !this.closed; i++) await sleep(this.tick ?? 1000);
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
      if (mins >= 3) this.#write('flight', `${trip}, ${s.aircraft}, ${mins} minutes, up to ${Math.round(this.air.top / 100) * 100} ft${this.touchdownFpm === undefined ? '' : crashed(this.touchdownFpm) ? `, ENDED IN A CRASH: reached the ground at about ${Math.round(-this.touchdownFpm)} feet per minute` : `, touchdown ${Math.round(-this.touchdownFpm)} feet per minute`}. ${this.caught.size ? `Put right or pointed out on the way: ${[...this.caught].join('; ')}` : crashed(this.touchdownFpm) ? 'The checks gave no warning before it' : 'The checks found nothing wrong'}.`);
      this.air = null; this.caught.clear();
    }
  }
  #write(kind, text) { const e = this.memory.add(kind, text); this.send('logbook', this.memory.entries()); return e; }
  forget(t) { this.memory.remove(t); this.#dropBrain(); return this.memory.entries(); }
  #note(items) { for (const i of items) if (i.ok === false) this.caught.add(i.say); }

  // The crew starts talking itself, once nobody else is and a pause has passed.
  #speakUp(s) {
    const free = !this.holding && !this.thinking && !this.speakingNow && Date.now() > this.quietAt + 6000;
    const copilot = this.flyer.busy || Date.now() - (this.copilotAt ?? 0) < 10 * 60_000;
    const own = this.initiative.feed(s, this.plan, { free, copilot });
    // one voice: while the chat is coaching, I don't start on something else
    const m = (this.silent || Date.now() - (this.toldAt ?? 0) < 10 * 60_000 ? null : own) ?? (free && calm(s, this.plan) ? this.news.shift() : null);
    if (!m) return;
    if (m.items) { this.#note(m.items); this.send('check', { check: m.check, items: m.items }); }
    if (m.say) return this.say(m.say);
    this.#think(m.brief, { moment: true, fallback: m.fallback }).catch(e => console.error(e.message));
  }

  // A radio, nothing more: no Claude here, no callouts, no questions, no advice.
  // The captain's words go to the flying program. What isn't for it stays in the
  // conversation file, where the Claude that flies reads it. Without a flying program it goes to
  // the project's Claude. What comes back is spoken word for word.
  get voiceOnly() { return this.options.voiceOnly; }
  async #passOn(text) {
    if (this.watch?.flyer) {
      if (this.watch.can.includes('heard')) {
        const r = await this.flyer.order({ do: 'heard', text });
        // words may have followed since, but an answer about the aircraft is always spoken
        if (r.pass !== true) return void (r.say && this.say(String(r.say).slice(0, 400), { keep: true }));
      } else if (isStop(text) || isOrder(text)) return this.say('The flying program does not take spoken words yet.');
      // One answer per message: whoever flies reads the conversation file on this PC and answers the rest.
      return void (this.notebook.linked || this.say('That did not get through to Claude.', { keep: true }));
    } else if (this.watch ? await this.#direct(text) : (isStop(text) || isOrder(text)) && (this.say('No flying program is running.'), true)) return;
    try {
      await this.notebook.ask(this.options.project, text, describe(this.watch?.state(), this.#now()));
      this.send('line', { who: 'crew', text: 'Sent to Claude.' });   // written in the window, not spoken
    } catch (e) { this.#time({ error: `to the project: ${e.message}`.slice(0, 400) }); console.error(e.message); this.say(/sign-in|auth login/i.test(e.message) ? 'That did not get through: Claude Code is not signed in on this PC.' : 'That did not get through to Claude.', { keep: true }); }
  }

  get silent() { return this.options.talkative === 'silent'; }
  // What Claude tells the captain in the project's chat, spoken here in the same words.
  tell(text) {
    this.toldAt = Date.now();
    this.#happened(`you told the captain: ${text}`);
    const [parts, rest] = sentences(String(text).trim());
    for (const t of [...parts, rest]) if (t.trim()) this.say(t.trim(), { keep: true });
  }

  async ask(text, startedAt = Date.now()) {
    this.hush();
    this.send('line', { who: 'you', text });
    this.notebook.record('captain', text);
    // asked in the gap while the line comes back: wait for it, rather than answer blind
    for (let i = 0; i < 30 && !this.watch && Date.now() - (this.lostAt ?? 0) < 5000; i++) await sleep(100);
    if (this.voiceOnly) return this.#passOn(text);
    if (await this.#direct(text)) return;
    return this.#think(text, { startedAt });
  }

  async #think(text, { startedAt = Date.now(), moment = false, fallback } = {}) {
    const turn = this.turn, abort = this.abort = new AbortController();
    const key = this.#key();
    if (!key && !this.brain) return moment ? fallback && this.say(fallback) : this.say('I need an A P I key before I can talk. Please add it in the crew window.');
    this.brain ??= this.makeBrain({ apiKey: key, model: this.options.model, tools: this.#tools(), knowledge: this.memory.text() });
    if (!moment) this.first = { turn, startedAt, heardMs: Date.now() - startedAt };
    this.captainSaid = moment ? null : text;
    // the page shared with the chat goes along when it is new to this conversation
    const page = this.notebook.now(), fresh = page && (this.brain.page !== page);
    this.thinking++;
    try {
      const said = await this.brain.ask(text, `${describe(this.watch?.state(), this.#now())}${fresh ? `\n\n[AGREED IN THE CHAT, replaces earlier versions]\n${page}` : ''}`, s => { if (this.first?.turn === turn) this.first.thoughtMs ??= Date.now() - this.first.startedAt; if (turn === this.turn) this.say(s, { turn }); }, abort.signal, { moment });
      if (fresh && said) this.brain.page = page;
      if (!said && !moment && turn === this.turn) this.say(this.pending ? question(this.pending.o) : "Sorry, I have no answer to that. Say it another way?", { turn });
    } catch (e) {
      console.error(e.message);
      const words = moment ? fallback : plainError(e);
      if (turn === this.turn && words) this.say(words, { turn });
    } finally { this.thinking--; }
    this.send('status', this.status());
  }

  // ---- orders: the captain's words become an action here, on this PC
  // Runs a checked order and returns what to say about it.
  async #carryOut(o) {
    const now = ORDERS[o.do].now, s = this.watch?.state();
    let r;
    // the airliner's autopilot always turns the short way
    if (o.turn && !this.watch?.can) {
      const short = s?.headingMag === undefined ? null : (o.to - s.headingMag + 540) % 360 - 180;
      if (short === null || (Math.abs(short) < 170 && (short < 0) !== (o.turn === 'left'))) return { ok: false, say: short === null ? "I can't read our heading, so I don't know which way it would turn" : `The autopilot would turn ${short < 0 ? 'left' : 'right'} to that heading, not ${o.turn}. Say it without ${o.turn} if that is fine` };
    }
    // a flying program that only writes the feed file can't be steered from here, and I must not fight it
    const deaf = !this.flyer.linked && Date.now() - (this.copilotAt ?? 0) < 2 * 60_000;
    try {
      if (!this.watch && !this.flyer.linked) r = { ok: false, say: 'No simulator is connected' };   // don't start a program for the wrong one
      else if (deaf && o.do === 'my_controls') r = await this.flyer.order(o);            // the desk can end it
      else if (deaf && o.do !== 'lights') r = { ok: false, say: "The flying program that's running now doesn't take orders from me. Say my controls to end it" };
      else if (this.watch?.can && !now && !this.watch.can.includes(o.do)) r = { ok: false, say: `I can't do that in the ${this.watch.aircraft} yet` };
      else if (now && !this.flyer.linked) r = { ok: false, say: o.do === 'my_controls' ? 'You have the controls already' : "I'm not flying, so that one is yours" };
      else if (!this.watch?.can && Hands.can.includes(o.do) && (o.do === 'lights' || !this.flyer.busy)) r = this.hands ? await this.hands.do(o, s) : { ok: false, say: this.watch ? 'I can only do that in the Zibo' : "No simulator is connected" };
      else r = await this.flyer.order(o);
    } catch (e) { console.error(e.message); r = { ok: false, say: "That didn't work, the simulator refused it" }; }
    this.#happened(`${o.do} ${Object.entries(o).filter(([k]) => k !== 'do').map(([, v]) => v).join(' ')}: ${r.ok ? 'done' : 'NOT done'}, ${r.say}`);
    // a program that reads the order back itself doesn't need me to say it too
    const back = this.watch?.can && (o.do === 'resume' || (o.to !== undefined && String(r.say).replace(/\D/g, '').includes(String(o.to)))) ? null : readBack(o);
    this.lastAnswer = r.say; setTimeout(() => { this.lastAnswer = null; }, 3000).unref();   // the program may say it once more
    return { ok: Boolean(r.ok), say: r.ok && back ? `${back}. ${r.say ?? ''}`.trim() : r.say ?? (r.ok ? 'Done' : "That didn't work") };
  }
  // An order that needs a yes waits here for the captain's next words.
  #propose(o) {
    this.pending = { o, at: Date.now() };
    return question(o);
  }
  #now() { return { copilot: this.copilot, flying: this.flyer.busy ? this.flyer.phase ?? true : false, sim: this.watch?.name }; }
  #happened(text) { this.copilot = [...this.copilot, text.slice(0, 200)].slice(-6); }

  // What the captain said, as an order. Returns false when Claude should read it.
  async #direct(text) {
    const waiting = this.pending && Date.now() - this.pending.at < 45_000 ? this.pending.o : null;
    this.pending = null;
    let all = isStop(text) && this.flyer.linked ? [{ do: 'stop' }] : null;
    const answer = !all && waiting ? yesOrNo(text) : null;
    if (answer === false) { this.#happened(`${waiting.do}: the captain said no`); this.say('All right, I leave it.'); return true; }
    if (answer) all = [waiting];
    try { all ??= hearOrders(text, this.watch?.limits); } catch (e) { this.say(`${e.message}.`); return true; }
    if (!all) return false;
    const [o] = all;
    // "cleared for takeoff", when I have just said that we are ready, is the yes itself
    if (question(o) && !answer && !(o.do === 'takeoff' && Date.now() - (this.readyAt ?? 0) < 5 * 60_000)) { this.say(this.#propose(o)); return true; }
    if (o.do === 'takeoff') this.readyAt = 0;
    const turn = this.turn, now = Boolean(ORDERS[o.do].now), said = [];
    for (const one of all) said.push((await this.#carryOut(one)).say);
    this.say(said.map(t => t.replace(/[.\s]+$/, '')).join('. ') + (said.length > 1 ? '.' : said[0].match(/[.\s]*$/)[0]), { urgent: now, turn: now ? undefined : turn, keep: true });
    return true;
  }
  // News from the flying program, told as my own.
  #news(m) {
    if (this.voiceOnly && this.watch?.flyer) {              // its words exactly, and the one thing it can't say itself
      if (m.event === 'lost') { if (m.flying) this.say('The flying program has stopped.', { urgent: true }); }
      else if (typeof m.say === 'string' && m.say) this.say(m.say.slice(0, 400), { keep: true, urgent: Boolean(m.important) });
      return void this.send('status', this.status());
    }
    if (m.event === 'lost') {
      // a restart takes a second or two: only a line that stays away is news
      if (m.flying) setTimeout(() => { if (!this.closed && !this.flyer.linked) this.say("I've lost touch with the flying program. Watch the autopilot, and take the controls if something looks wrong.", { urgent: true }); }, 2500).unref();
    } else if (m.event === 'done') {
      if (m.job === 'check' && m.ok) { this.readyAt = Date.now(); this.say('We are ready. Say cleared for takeoff when you are.', { keep: true }); }
    } else if (typeof m.say === 'string' && m.say && !this.lastAnswer?.startsWith(m.say.replace(/\.$/, ''))) {
      this.#happened(m.say);
      if ((this.options.sayCopilot && !this.silent) || m.important) this.say(m.say.slice(0, 200), { keep: true });
    }
    this.send('status', this.status());
  }

  #tools() {
    const live = () => { if (!this.watch) throw new Error('No simulator is connected'); return this.watch.state(); };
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
        return (await this.watch.screen())?.join('\n') ?? 'This aircraft has no flight computer I can read.';
      },
      remember: ({ note }) => { this.#write('note', note); return 'Written down.'; },
      order: async input => {
        if (!this.captainSaid) throw new Error('The captain has not asked for this. Ask them first.');
        const o = makeOrder(input, this.watch?.limits);
        if (question(o)) return `Not done yet, it needs the captain's yes. Ask exactly this and nothing more: "${this.#propose(o)}"`;
        const r = await this.#carryOut(o);
        return `${r.ok ? 'Done' : 'NOT done'}: ${r.say}`;
      },
      ask_project: async ({ question }) => {
        await this.notebook.ask(this.options.project, question, describe(this.watch?.state(), this.#now()));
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
    if (who === 'crew') this.notebook.record('claude', text);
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

  close() { this.closed = true; this.key.close(); this.watch?.close?.(); this.abort?.abort(); this.flyer.close(); this.usual.close(); }
}
