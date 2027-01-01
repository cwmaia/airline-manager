// When the crew member starts talking without being asked. Fixed rules pick
// the moment, the facts and the tasks; Claude only finds the words.
// feed() is called about once a second and returns at most one thing to do:
//   { brief, fallback }  let Claude speak about this (fallback: without Claude)
//   { say }              say this as it is
import { pushCheck, takeoffCheck } from './checks.js';
import { distanceKm } from '../../world/geo.js';

export const LEVELS = { silent: -1, quiet: 0, normal: 1, chatty: 2 };
const CHECKIN_S = [Infinity, 20 * 60, 8 * 60];               // small talk in cruise
const REMIND_MS = 120_000, STALE_MS = 180_000;
const CHECKS = { push: pushCheck, takeoff: takeoffCheck };

// Without a flight plan there is nothing to compare these with, as on a practice circuit.
const NEEDS_PLAN = ['flight altitude', 'landing altitude', 'takeoff speeds', 'takeoff flaps'];
// Time to talk: not in the takeoff, the landing or close to the ground. A circuit is flown lower.
export const calm = (s, plan) => (s.onGround ? !(s.gsKt > 35) : !(s.aglFt < (plan ? 3000 : 1500)));

// No landing: gear and passengers give up far below this.
export const crashed = fpm => fpm !== undefined && fpm !== null && fpm < -1500;

export class Initiative {
  constructor({ level = 'normal' } = {}) { this.level = level; this.reset(); }
  reset() { this.said = new Set(); this.since = {}; this.pending = []; this.open = null; this.flown = false; this.prev = null; this.touchdown = null; this.wasHigh = false; this.dark = false; this.nextCheckin = undefined; }

  // Watch the things that still need doing, until they are done.
  track(check, items, now = Date.now()) {
    const wrong = items.filter(i => i.ok === false).map(i => i.id);
    this.open = wrong.length ? { check, wrong, at: now, reminded: 0 } : null;
  }

  // free: nobody is talking or being answered. copilot: the copilot program is at work and sets the switches
  feed(s, plan, { free = true, copilot = false, now = Date.now() } = {}) {
    if (!s || s.paused || s.simTime === undefined || s.onGround === undefined || !s.engines) return null;
    const p = this.prev;
    if (p && (s.simTime < p.simTime || Math.abs(s.altFt - p.altFt) > 5000)) this.reset();
    this.prev = s;
    this.#moments(s, p ?? s, plan, now);

    const done = this.#finished(s, plan);
    // never during the takeoff, the landing or close to the ground
    if (!calm(s, plan)) return null;
    if (done) return done;
    this.pending = this.pending.filter(m => now - m.at < STALE_MS);
    if (!free) return null;
    const m = this.pending.shift();
    if (m) {
      if (m.check) {
        const items = CHECKS[m.check](s, plan).filter(i => !m.skip?.includes(i.id)), wrong = items.filter(i => i.ok === false), unread = items.filter(i => i.ok === null && (plan || !NEEDS_PLAN.includes(i.id)));
        if (m.onlyWrong && !wrong.length) return null;
        this.track(m.check, items, now);
        const tasks = wrong.map(i => i.fix ?? i.say);
        return {
          check: m.check, items,
          brief: `${m.brief} The fixed check says ${wrong.length ? `these are not right: ${wrong.map(i => `${i.say}${i.fix ? ` (${i.fix})` : ''}`).join('; ')}. ${copilot ? 'You are setting up the aircraft yourself, so tell the captain, but do not ask them to move anything' : 'Ask the captain to do them'}` : 'nothing is wrong'}.${unread.length ? ` You could not read: ${unread.map(i => i.id).join(', ')}. Ask the captain to look at those.` : ''}`,
          fallback: wrong.length ? `Captain, before we go: ${tasks.join('. ')}.` : m.fallback,
        };
      }
      return { brief: m.brief, fallback: m.fallback };
    }
    return copilot ? null : this.#remind(s, plan, now);
  }

  #moments(s, p, plan, now) {
    const level = LEVELS[this.level] ?? 1;
    const add = (id, min, m) => { if (!this.said.has(id)) { this.said.add(id); if (level >= min) this.pending.push({ at: now, ...(s.known ? m : { brief: m.simple ?? m.brief, fallback: m.simpleFallback ?? m.fallback }) }); } };
    // true once something has held for so many seconds of flight time
    const held = (id, yes, secs) => { if (!yes) { delete this.since[id]; return false; } this.since[id] ??= s.simTime; return s.simTime - this.since[id] >= secs; };
    const running = s.engines.every(Boolean), stopped = s.engines.every(e => !e);
    if (s.onGround && !p.onGround) { this.flown = true; this.touchdown = s.touchdownFpm ?? p.vsFpm; this.open = null; this.pending = []; }
    if (!s.onGround && p.onGround) { this.said.clear(); this.open = null; this.pending = []; }

    // parked with the beacon off, and now on again: the next flight
    if (this.said.has('shutdown') && !s.beacon) this.dark = true;
    if (this.dark && s.beacon) this.reset();

    if (s.onGround && !this.flown) {
      if (held('gate', stopped && s.gsKt < 1, 5)) add('gate', 1, { brief: 'You have just joined the captain at the gate. Greet them in a few words, name today\'s flight if there is a plan, and ask what they would like you to help with first.', fallback: 'Hello captain. I am ready when you are.' });
      if (s.known && held('push', stopped && s.gsKt < 1 && s.beacon, 5)) add('push', 0, { check: 'push', brief: 'The beacon is on, so pushback or engine start is next.', fallback: 'Captain, the check is complete. Ready to push.' });
      if (held('started', running, 20)) add('started', 0, { simple: 'The engine is running. Say in a few words that you are with the captain, and ask whether they want you to fly this one and where to.', simpleFallback: 'The engine is running. Shall I fly this one, captain?', check: 'takeoff', skip: ['position lights'], brief: plan ? 'Both engines are running. Next are the after start items and the taxi. Say what to do first.' : 'Both engines are running on a practice flight without a flight plan. Say in a few words that you are with the captain and whether everything you can see is set.', fallback: 'Both engines are running, and everything I can see is set.' });
      if (s.known && this.said.has('started') && held('taxi', s.gsKt > 8, 45)) add('taxi', 0, { check: 'takeoff', onlyWrong: true, brief: 'You are taxiing to the runway. Everything must be right before takeoff. The strobes go on when you enter the runway.' });
    }
    if (!s.onGround) {
      const field = plan?.waypoints?.at(-1), level_ = Math.abs(s.vsFpm) < 300;
      if (s.altFt > 11000 && s.altFt < 20000 && s.vsFpm > 300) add('climb', 1, { brief: 'You are through ten thousand feet in the climb, so there is time to talk. Say how the climb is going, mention one thing the captain should do or check now, such as the landing lights, and ask whether they are happy with it.', fallback: 'Captain, landing lights off if you agree.' });
      if (held('cruise', level_ && s.altFt > (plan?.cruiseFt ? plan.cruiseFt - 1000 : s.known ? 24000 : 9000), 60)) {
        add('cruise', 1, { brief: 'You have just levelled off in cruise. Tell the captain how the aircraft is doing, fuel and cabin included, and ask one question: something you want to agree on for this flight, or whether they would like to go over a system or the arrival.', fallback: 'Captain, we are level in cruise. Would you check the fuel against the plan?' });
        this.nextCheckin ??= s.simTime + CHECKIN_S[level];
        if (s.simTime > this.nextCheckin) {
          this.nextCheckin = s.simTime + CHECKIN_S[level];
          this.pending.push({ at: now, brief: 'It has been quiet for a while in cruise. Start a short conversation. Pick what fits best and what you have not done yet: something the readings show, a small task the captain could take, a question that lets them practise flying this aircraft, or something about the area below. If you are not sure about a place, say so.' });
        }
      } else if (!level_) this.nextCheckin = undefined;
      if (field && Number.isFinite(field.lat) && s.lat !== undefined && s.altFt > 12000 && s.vsFpm > -500) {
        const nm = distanceKm(s, field) / 1.852;
        if (nm < (s.altFt - field.elev) / 1000 * 3 + 40) add('descent', 0, { brief: `The descent starts soon: ${Math.round(nm)} nautical miles to ${plan.to}, landing altitude ${Math.round(field.elev)} feet${plan.arrRunway ? `, planned runway ${plan.arrRunway.id}` : ''}. Ask the captain for the approach briefing, or offer to do it. Name what they need to set: arrival and approach in the flight computer, landing altitude, minimums, altimeters and autobrake.`, fallback: 'Captain, the descent is coming up. Are you ready to brief the approach?' });
      }
      if (!plan && held('circuit', level_ && s.aglFt > 1500 && s.altFt < 10000, 15)) add('circuit', 1, { brief: 'You are level on a practice flight. Say in one or two sentences how it is going, from the readings, and ask the captain one short question about what they see or what comes next.', fallback: 'Captain, we are level. What comes next?' });
      if (s.vsFpm < -300 && s.altFt < 10500 && s.altFt > 5000 && this.wasHigh) add('approach', 1, { brief: 'You are below ten thousand feet and descending. In one or two sentences ask for what comes next, such as landing lights, approach checks and altimeters, and whether the captain wants anything from you.', fallback: 'Captain, landing lights and approach checks please.' });
      this.wasHigh = this.wasHigh || s.altFt > 11000;
    }
    if (s.onGround && this.flown) {
      if (!crashed(this.touchdown) && held('landed', s.gsKt < 30, 8)) add('landed', 1, { simple: `You have landed and slowed down.${this.touchdown === null ? '' : ` Touchdown was about ${Math.round(-this.touchdown / 10) * 10} feet per minute.`} Say one honest thing about the landing, and ask where to taxi.`, simpleFallback: 'We are down, captain. Where would you like to park?', brief: `You have landed and slowed down.${this.touchdown === null ? '' : ` Touchdown was about ${Math.round(-this.touchdown / 10) * 10} feet per minute; for a 737, 100 to 250 is good.`} Say one honest thing about the landing, then ask for the after landing items once clear of the runway: flaps up, landing lights and strobes off, A P U on.`, fallback: 'Captain, once we are clear of the runway: flaps up, strobes off and A P U on.' });
      if (held('shutdown', stopped && s.gsKt < 1, 10)) add('shutdown', 1, { brief: 'You are parked with the engines off. Name one thing that went well and one to practise next time, only from what you really saw. Then ask the captain how it felt.', fallback: 'Parked and shut down. Nice work, captain. How did that feel?' });
    }
  }

  #items(s, plan) { return CHECKS[this.open.check](s, plan).filter(i => this.open.wrong.includes(i.id)); }

  // A task that was handed over is now done.
  #finished(s, plan) {
    if (!this.open) return null;
    const { check } = this.open, good = this.#items(s, plan).filter(i => i.ok === true);
    if (!good.length) return null;
    this.open.wrong = this.open.wrong.filter(id => !good.some(g => g.id === id));
    const last = !this.open.wrong.length;
    if (last) this.open = null;
    return { check, items: CHECKS[check](s, plan), say: `Thank you. ${good.map(i => i.say).join('. ')}.${last ? ' That was the last one.' : ''}` };
  }

  #remind(s, plan, now) {
    const o = this.open;
    if (!o || o.reminded >= 2 || now - o.at < REMIND_MS * (o.reminded + 1)) return null;
    o.reminded++;
    const left = this.#items(s, plan).filter(i => i.ok === false);
    if (!left.length) return null;
    const list = left.map(i => i.fix ?? i.say).join('; ');
    return { brief: `You asked the captain for this about ${Math.round((now - o.at) / 60000)} minutes ago and it is still open: ${list}. Remind them kindly, and ask whether they need help finding it.`, fallback: `Captain, still to do: ${list}.` };
  }
}
