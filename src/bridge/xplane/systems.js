// The systems layer: the copilot's hands on the panel. It reads switch and
// autopilot state from X-Plane and changes it the way a pilot would, one
// switch or button at a time, using the aircraft profile (aircraft.js).
import { AUTOPILOT_DIALS } from './aircraft.js';

const FLAP_HANDLE = 'sim/cockpit2/controls/flap_ratio';
const PEDALS = ['sim/cockpit2/controls/left_brake_ratio', 'sim/cockpit2/controls/right_brake_ratio'];
const IAS = 'sim/cockpit2/gauges/indicators/airspeed_kts_pilot';

export class Systems {
  // client: an XPlaneClient (or anything with lookup, subscribe, set, command, values)
  // opts.pause: ms between checklist items, so switches move one by one like a person's hand
  constructor(client, profile, opts = {}) {
    this.x = client;
    this.p = profile;
    this.dials = profile.dials ?? AUTOPILOT_DIALS;
    this.modeMemory = {};
    this.flapHandle = profile.flapHandle ?? FLAP_HANDLE;
    this.pauseMs = opts.pauseMs ?? 400;
    this.say = opts.say ?? (line => console.log(`  copilot: ${line}`));
  }

  datarefs() {
    const sw = Object.values(this.p.switches).map(s => s.dataref);
    const ap = Object.values(this.p.autopilot).map(a => a.status);
    return [...new Set([...sw, ...ap, ...Object.values(this.dials), ...Object.values(this.p.dialShows ?? {}), ...(this.p.modeDatarefs ?? []), ...(this.p.modeNumbers ?? []), ...(this.p.machFlag ? [this.p.machFlag] : []),
      ...(this.p.parkBrake?.read ? [this.p.parkBrake.read] : []), ...(this.p.parkBrake?.valve ? [this.p.parkBrake.valve, ...PEDALS] : []), this.flapHandle, IAS])];
  }

  async attach() {
    const names = this.datarefs();
    await this.x.lookup(names);
    await this.x.subscribe(names);
  }

  raw(name, index) {
    const v = this.x.values.get(name);
    return index === undefined || !Array.isArray(v) ? v : v[index];
  }

  // Current value of a panel item, e.g. switch('beacon') → 1
  switch(item) {
    const s = this.p.switches[item];
    if (!s) throw new Error(`${this.p.name} has no ${item} switch`);
    const v = this.raw(s.dataref, s.index);
    return s.from && v !== undefined ? s.from(v) : v;
  }

  // A switch with `press` moves by command; others take a value.
  setSwitch(item, value) {
    const s = this.p.switches[item];
    if (!s) throw new Error(`${this.p.name} has no ${item} switch`);
    if (s.press) return this.x.command(s.press[value]);
    this.x.set([[s.dataref, s.to ? s.to(value) : value, s.index]]);
  }

  // Moves the parking brake the way this aircraft's own lever does. Returns
  // whether the lever reads as asked.
  async parkingBrake(on) {
    const b = this.p.parkBrake, wait = () => new Promise(r => setTimeout(r, this.pauseMs));
    if (b?.toggle) {
      const is = () => (this.raw(b.read) > 0.5) === on;
      if (!is()) { await this.x.command(b.toggle); await wait(); await wait(); }
      return is();
    }
    if (b?.valve) {
      // pedals down, close the valve, pedals up: the pressure stays trapped
      if (on) { this.x.set(PEDALS.map(n => [n, 1])); await wait(); }
      this.x.set([[b.valve, on ? 1 : 0]]);
      await wait();
      this.x.set(PEDALS.map(n => [n, 0]));
    } else if (b) await this.x.command(on ? b.set : b.release);
    this.setSwitch('parkingBrake', on ? 1 : 0);
    await wait();
    return b?.valve ? this.raw(b.valve) === (on ? 1 : 0) : true;
  }

  async reads([name, value, index]) {
    const v = await this.x.get(name);
    return Math.abs((Array.isArray(v) ? v[index ?? 0] : v) - value) < 0.1;
  }

  // Datarefs the ground controls below write, to look up beforehand.
  groundDatarefs() { return [...(this.p.brakeAxis?.datarefs ?? PEDALS), ...(this.p.tiller ? [this.p.tiller] : [])]; }

  // Brakes both wheels, 0 to 1 of what they can do.
  brakes(ratio) {
    const a = this.p.brakeAxis;
    this.x.set((a?.datarefs ?? PEDALS).map(n => [n, a ? Math.max(0, ratio) ** (1 / a.curve) : ratio]));
  }

  // Holds the yoke and pedals where the aircraft has inputs of its own; false
  // where X-Plane's standard ones do.
  yoke({ pitch, roll, yaw }) {
    const a = this.p.yokeAxes;
    if (!a) return false;
    this.x.set([[a.pitch, pitch], [a.roll, roll], [a.yaw, yaw]]);
    return true;
  }

  // Turns off the autopilot disconnect warning, once it has had time to start.
  async silenceWarning() {
    const w = this.p.warning, wait = ms => new Promise(r => setTimeout(r, this.pauseMs && ms));
    if (!w) return;
    await wait(1200);
    for (let i = 0; i < 4 && await this.x.get(w.read) > 0; i++) { await this.x.command(w.command, 0.2); await wait(700); }
  }

  // Turns the nosewheel, -1 left to 1 right, where the aircraft has its own tiller.
  tiller(ratio) { if (this.p.tiller) this.x.set([[this.p.tiller, ratio]]); }

  flapsLabel() {
    const r = this.raw(this.flapHandle);
    if (r === undefined) return undefined;
    let best = null;
    for (const [label, ratio] of Object.entries(this.p.flaps)) {
      if (best === null || Math.abs(ratio - r) < Math.abs(this.p.flaps[best] - r)) best = label;
    }
    return best;
  }

  // Refuses to extend flaps above their limit speed, as a copilot would.
  setFlaps(label) {
    const ratio = this.p.flaps[label];
    if (ratio === undefined) throw new Error(`${this.p.name} has no flaps ${label}; it has ${Object.keys(this.p.flaps).join(', ')}`);
    const vfe = this.p.speeds.vfe?.[label];
    const ias = this.raw(IAS);
    if (vfe && ias !== undefined && ias > vfe) return { ok: false, reason: `speed ${Math.round(ias)} kt is above flaps ${label} limit ${vfe} kt` };
    this.x.set([[this.flapHandle, ratio]]);
    return { ok: true };
  }

  modes() { return this.p.readModes(n => this.raw(n), this.modeMemory); }

  apStatus(mode) {
    const a = this.p.autopilot[mode];
    if (a && this.p.readModes) return this.modes()[mode];
    return a ? (this.raw(a.status) ?? 0) : undefined;
  }

  // Engage an autopilot mode (or the servos / flight director) only if it is
  // not already armed or active, since the buttons toggle.
  async engage(mode) {
    const a = this.p.autopilot[mode];
    if (!a) throw new Error(`${this.p.name} autopilot has no ${mode.toUpperCase()} mode`);
    if (this.apStatus(mode) > 0) return false;
    await this.x.command(a.command);
    return true;
  }

  async disconnect() {
    const a = this.p.autopilot.servos;
    if (a?.off && this.apStatus('servos') > 0) for (const c of [a.off].flat()) await this.x.command(c);
  }

  setDial(dial, value) {
    const name = this.dials[dial];
    if (!name) throw new Error(`no autopilot dial ${dial}`);
    this.x.set([[name, value]]);
  }

  // Keeps a dial where we want it, called on every step. Some aircraft load their
  // own value when a mode engages, or drop ours, so compare and send it again.
  holdDial(dial, value, now = Date.now()) {
    const h = (this.held ??= {})[dial] ??= { at: -Infinity, tries: 0 };
    if (now - h.at < 400) return;
    const is = this.raw(this.dials[dial]);
    const off = typeof is !== 'number' ? 0 : Math.abs(dial === 'heading' ? ((is - value + 540) % 360) - 180 : is - value);
    const slack = { heading: 0.6, altitude: 50, vs: 50, speed: value < 10 ? 0.006 : 0.6 }[dial];
    if (h.value === value && off <= slack) { h.tries = 0; return; }
    if (h.value === value) {
      if (now - h.at < 600) return;   // give the reading time to come back
      if (++h.tries === 5) this.say(`The ${dial} dial stays at ${Math.round(is * 100) / 100}, I want ${value}.`);
      if (h.tries > 5 && now - h.at < 5000) return;
    } else h.tries = 0;
    h.value = value; h.at = now;
    this.setDial(dial, value);
  }

  // What the window shows, where that is not the value we write.
  dialShows(dial) { return this.raw(this.p.dialShows?.[dial] ?? this.dials[dial]); }

  // Panel lights on, so the captain can read the instruments at night.
  // Lights somebody has already set, however dim, stay as they are.
  async cockpitLights() {
    if (!this.p.cockpitLights) return false;
    const names = [...new Set(this.p.cockpitLights.map(w => w[0]))];
    await this.x.lookup(names);
    const now = Object.fromEntries(await Promise.all(names.map(async n => [n, await this.x.get(n)])));
    const off = this.p.cockpitLights.filter(([n, , i]) => !((Array.isArray(now[n]) ? now[n][i ?? 0] : now[n]) > 0.01));
    if (!off.length) return false;
    this.x.set(off);
    return true;
  }

  // One line per panel area, for a status report.
  snapshot() {
    const sw = {};
    for (const k of Object.keys(this.p.switches)) sw[k] = this.switch(k);
    const ap = {};
    for (const k of Object.keys(this.p.autopilot)) ap[k] = this.apStatus(k);
    const dials = {};
    for (const [k, n] of Object.entries(this.dials)) dials[k] = this.raw(n);
    return { aircraft: this.p.name, flaps: this.flapsLabel(), ias: this.raw(IAS), switches: sw, autopilot: ap, dials };
  }

  // Runs a named checklist: skips items already in the right state, calls out
  // each one, and pauses between switches. Returns what it did.
  async runChecklist(name) {
    const list = this.p.checklists[name];
    if (!list) throw new Error(`${this.p.name} has no "${name}" checklist`);
    this.say(`${name} checklist`);
    const done = [];
    for (const item of list) {
      let changed = false;
      if (item.ask) { this.say(item.say); done.push({ say: item.say, result: 'asked' }); continue; }
      if (item.until) {
        // waits, at most a minute and a half, for readings to fall to a value
        const [name, limit, idx] = item.until;
        for (let i = 0; i < 90; i++) {
          const v = [await this.x.get(name)].flat();
          if (idx.every(k => v[k] <= limit)) break;
          await new Promise(r => setTimeout(r, this.pauseMs && 1000));
        }
      } else if (item.press) {
        // one press at a time, and no more than it takes
        for (const c of item.press) {
          if (item.read && await this.reads(item.read)) break;
          await this.x.command(c, this.p.holdS ?? 0);
          changed = true;
          if (item.read || this.p.holdS) await new Promise(r => setTimeout(r, this.pauseMs));
        }
        if (changed && item.read && !await this.reads(item.read)) { this.say(`${item.say}: the switch did not move, please check it`); done.push({ say: item.say, result: 'unable' }); continue; }
      } else if (item.write) {
        await this.x.lookup(item.write.map(w => w[0]));
        this.x.set(item.write);
        changed = true;
      } else if (item.set) {
        for (const [k, v] of [item.set, ...(item.also ?? [])]) {
          if (this.switch(k) !== v) { await this.setSwitch(k, v); changed = true; }
        }
      } else if (item.flaps !== undefined) {
        if (this.flapsLabel() !== item.flaps) {
          const r = this.setFlaps(item.flaps);
          if (!r.ok) { this.say(`${item.say}: unable, ${r.reason}`); done.push({ ...item, result: 'unable' }); continue; }
          changed = true;
        }
      } else if (item.ap) {
        changed = await this.engage(item.ap);
      }
      this.say(`${item.say}${changed ? '' : ', checked'}`);
      done.push({ say: item.say, result: changed ? 'done' : 'checked' });
      if (changed && this.pauseMs) await new Promise(r => setTimeout(r, this.pauseMs));
    }
    this.say(`${name} checklist complete`);
    return done;
  }
}
