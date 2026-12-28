// Flies an airliner from the departure runway to a stop at the destination.
// The takeoff is flown by hand; from 500 ft the autopilot has it: LNAV follows
// the flight computer's route, level change climbs, vertical speed follows a
// 3 degree descent, then the ILS. At 100 ft the autopilot comes off and the
// landing is flown by hand, then it taxies to a stand and parks.
//
// This file holds the decisions only. It reads a plain state object and acts
// through `crew` (see scripts/xplane-jet.mjs), so tests fly it without the sim.
import { distanceKm, bearingDeg } from '../../world/geo.js';
import { planTaxi, buildPath, TaxiPilot, squeeze } from './taxi.js';

const NM = 1.852, G = 9.81, KT = 0.514444, FT_M = 0.3048;
const ftPerNm = deg => Math.tan(deg * Math.PI / 180) * 6076.12;
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const wrap = d => ((d % 360) + 540) % 360 - 180;
const norm = d => ((d % 360) + 360) % 360;
const nmBetween = (a, b) => distanceKm(a, b) / NM;

export function offsetNm(p, brg, nm) {
  const d = nm * NM / 6371, b = brg * Math.PI / 180, la = p.lat * Math.PI / 180, lo = p.lon * Math.PI / 180;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: la2 * 180 / Math.PI, lon: lo2 * 180 / Math.PI };
}

// Position relative to the leg a→b: nm along it, and nm right of it.
export function onLeg(a, b, p) {
  const len = nmBetween(a, b), course = bearingDeg(a, b);
  const d = nmBetween(a, p), ang = wrap(bearingDeg(a, p) - course) * Math.PI / 180;
  return { along: d * Math.cos(ang), right: d * Math.sin(ang), len, course };
}

// Calibrated airspeed (kt) → Mach number.
export function ktsToMach(kts, altFt) {
  let lo = 0, hi = 1.5;
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (machToKts(m, altFt) < kts) lo = m; else hi = m; }
  return lo;
}

// Mach number → calibrated airspeed (kt) in the standard atmosphere.
export function machToKts(mach, altFt) {
  const h = altFt * 0.3048;
  const p = h < 11000 ? (1 - 2.25577e-5 * h) ** 5.25588 : 0.22336 * Math.exp(-(h - 11000) / 6341.6);
  const qc = p * ((1 + 0.2 * mach * mach) ** 3.5 - 1);
  return 661.47 * Math.sqrt(5 * ((qc + 1) ** (2 / 7) - 1));
}

const FINAL_NM = 13;
const SHORT_M = 1900;

// Joins the route onto a 13 nm final. Drops route points too close to the
// runway, and adds a base and a downwind point when we arrive from the far side.
export function arrivalPoints(from, td, course) {
  const back = norm(course + 180);
  const gate = { ...offsetNm(td, back, FINAL_NM), ident: 'FINAL', arrival: true };
  const turn = wrap(course - bearingDeg(from, gate));
  if (Math.abs(turn) < 75) return [gate];
  const r = onLeg(offsetNm(td, back, 60), td, from);
  const side = norm(course + (r.right >= 0 ? 90 : -90));
  const base = { ...offsetNm(offsetNm(td, back, FINAL_NM + 4), side, 6), ident: 'BASE', arrival: true };
  const viaBase = [base, { ...offsetNm(td, back, FINAL_NM - 0.5), ident: 'FINAL', arrival: true }];
  const abeam = { ...offsetNm(td, side, 6), ident: 'DOWNWIND', arrival: true };
  // already well out on the approach side: straight to base
  if (Math.abs(wrap(bearingDeg(td, from) - back)) < 80) return viaBase;
  return [abeam, ...viaBase];
}

function pid(kp, ki, kd, lo = -1, hi = 1) {
  let i = 0;
  return {
    step(err, rate, dt) {
      const raw = kp * err + i - kd * rate;
      if ((raw > lo && raw < hi) || Math.sign(err) !== Math.sign(i)) i = clamp(i + ki * err * dt, lo, hi);
      return clamp(kp * err + i - kd * rate, lo, hi);
    },
    reset(v = 0) { i = v; },
  };
}

export class JetFlight {
  // plan: { from, to, cruiseFt, waypoints }, dep/arr: runway ends with `far`,
  // ils: from findIls or null, airport: taxi network and stands of the arrival
  // airport (findTaxi) or null, stand: a stand by name or null, noseM: how far the
  // nosewheel is ahead of the point X-Plane reports as our position, crew: the hands (see scripts/xplane-jet.mjs)
  constructor({ profile, plan, dep, arr, arrElevFt, ils, crew, massKg, landingMassKg, airport = null, stand = null, taxiKt, noseM = profile.taxi.noseM }) {
    Object.assign(this, { p: profile, plan, dep, arr, ils, crew, elev: arrElevFt, airport, standName: stand, taxiKt, noseM });
    this.ftPerNm = ftPerNm(ils?.glideDeg ?? 3);   // some glideslopes are steeper
    this.cruiseFt = this.planFt = plan.cruiseFt;
    this.depCourse = bearingDeg(dep, dep.far);
    this.arrCourse = bearingDeg(arr, arr.far);
    // where a 3 degree path crossing the threshold at 50 ft meets the runway
    // A short runway leaves no room for a gentle stop: brake hard at once, and only
    // then look for an exit. Too far in without touching means another try.
    this.runwayM = nmBetween(arr, arr.far) * 1852 - (arr.displacedM || 0);
    this.short = this.runwayM < SHORT_M;
    this.td = { ...offsetNm(arr, this.arrCourse, 0.16 + (arr.displacedM || 0) / 1852), ident: 'RUNWAY' };
    this.vr = profile.speeds.vr(massKg);
    this.v2 = profile.speeds.v2(massKg);
    this.v1 = this.vr - 5;
    // A light aircraft needs less than full thrust, like a real reduced-thrust takeoff.
    this.takeoffThrottle = profile.takeoff.throttle * clamp(massKg / (profile.takeoff.fullThrustKg ?? massKg), 0.8, 1);
    this.vapp = profile.speeds.vref(landingMassKg ?? massKg) + (this.short ? 0 : 5);
    // plan.circuit: take off, fly once around the airport and land on the same runway
    // plan.hop: a few miles to the next airport, just as low and slow
    this.circuit = !!(plan.circuit || plan.hop);
    this.missedSide = plan.missedSide === 'right' ? 90 : -90;
    if (plan.circuit) this.legs = this.circuitLegs(dep); else this.buildLegs(plan.waypoints.slice(1, -1));
    this.phase = 'takeoff';
    this.leg = 1;
    this.lnav = 'off';
    this.pitchPid = pid(0.09, 0.02, 0.06);
    this.rollPid = pid(0.03, 0.003, 0.03);
    this.said = new Set();
    this.pressed = new Map();
    this.attempts = new Map();
    this.goArounds = 0;
    this.pitchCmd = null;
    this.flaps = profile.takeoff.flaps;
  }

  buildLegs(route) {
    const pts = [...route];
    while (pts.length && nmBetween(pts.at(-1), this.td) < FINAL_NM + 3) pts.pop();
    const last = pts.at(-1) ?? this.dep;
    this.legs = [this.dep, ...pts, ...arrivalPoints(last, this.td, this.arrCourse), this.td];
  }

  // Straight ahead, then a circuit back to final: left, unless hills say otherwise.
  circuitLegs(from) {
    const ahead = { ...offsetNm(this.td, this.arrCourse, 6), ident: 'CLIMB OUT', arrival: true };
    const turn = { ...offsetNm(ahead, this.arrCourse + this.missedSide, 6), ident: 'CROSSWIND', arrival: true };
    return [from, ahead, turn, ...arrivalPoints(turn, this.td, this.arrCourse), this.td];
  }

  nearestLeg(s) {
    let best = Infinity;
    for (let i = 1; i < this.legs.length; i++) {
      const g = onLeg(this.legs[i - 1], this.legs[i], s);
      if (g.along > g.len) continue;
      const off = Math.hypot(g.right, Math.min(0, g.along));
      if (off < best) { best = off; this.leg = i; }
    }
  }

  // Takes over in the air, on the leg we are closest to.
  resumeAt(s) {
    this.nearestLeg(s);
    this.flaps = null;
    this.accelerated = true;
    this.thrustSet = true;
    this.pitchCmd = s.pitch;
    const nm = this.distanceToGo(s);
    this.phase = nm < 16 || this.pathFt(nm) < s.alt + 500 ? 'approach' : s.alt < this.cruiseFt - 300 ? 'climb' : 'cruise';
    if (this.phase === 'climb') { this.crew.dial('altitude', this.cruiseFt); this.pendingFlaps = '0'; }
    this.speed(this.circuit ? 210 : this.cruiseSpeed(s.alt, this.phase === 'approach'));
    this.crew.checklist('in flight');
    this.say(`I have it. ${Math.round(nm)} miles to go, next ${this.legs[this.leg].ident}, ${this.phase}.`);
  }

  once(key, fn) { if (!this.said.has(key)) { this.said.add(key); fn(); } }
  say(m) { this.crew.say(m); }

  // Presses a mode button if the mode is off. Buttons toggle, so after a press
  // it waits for the light before trying again. True once the mode is on.
  want(mode, s) {
    if (s.ap[mode] > 0) { this.attempts.delete(mode); return true; }
    if (s.t - (this.pressed.get(mode) ?? -99) > 3) {
      const n = (this.attempts.get(mode) ?? 0) + 1;
      this.attempts.set(mode, n); this.pressed.set(mode, s.t);
      this.crew.press(mode);
      if (n === 4) this.say(`The ${mode.toUpperCase()} button is not engaging.`);
    }
    return false;
  }
  stuck(mode) { return (this.attempts.get(mode) ?? 0) >= 4; }

  setFlaps(label) {
    if (this.flaps === label) return;
    if (this.crew.flaps(label)) { this.flaps = label; this.say(`Flaps ${label === '0' ? 'up' : label.toLowerCase()}.`); }
  }

  // Not above this altitude for now (cabin trouble); null: on to the cruise level.
  hold(ft, s, cabin = false) {
    this.cabinHold = cabin && ft !== null;
    if (ft !== null) ft = Math.min(ft, this.cruiseFt);
    if (['takeoff', 'initial'].includes(this.phase)) { this.holdFt = ft; return; }
    if (!['climb', 'cruise'].includes(this.phase)) return;
    // the cabin is well again, but the captain may have asked for an altitude too
    if (ft === null && cabin && this.wish?.altitude < this.cruiseFt) ft = this.wish.altitude;
    this.holdFt = ft;
    this.phase = 'climb';
    this.crew.dial('altitude', ft ?? this.cruiseFt);
    if (ft !== null && ft < 17500 && s.alt > 17500 && this.said.delete('std')) this.qnhBelow = 17500;
  }

  // What the captain asks for in flight. Returns { ok, say }; a refusal says why.
  order(what, value, s) {
    const no = say => ({ ok: false, say }), yes = say => ({ ok: true, say });
    const enroute = this.phase === 'climb' || this.phase === 'cruise', ft = n => `${Math.round(n).toLocaleString('en-US')} feet`;
    if (what === 'status') return yes(this.status(s));
    if (what === 'stop') {
      if (this.phase === 'taxi') { this.halt = true; return yes('Stopping here.'); }
      if (this.phase !== 'takeoff' || !s.onGround) return no('We are not on the takeoff roll. Say my controls to take over.');
      if (s.ias > 80) return no(`Too fast to stop, ${Math.round(s.ias)} knots. We continue.`);
      this.rejected = true; this.phase = 'rollout';
      return yes('Rejecting the takeoff.');
    }
    if (what === 'goaround') {
      if (!['approach', 'landing'].includes(this.phase) || s.onGround) return no('We are not on an approach.');
      if (this.phase === 'approach' && !this.navigate(s).final) return no('We are not on final yet. Ask me to hold an altitude or a heading instead.');
      if (this.phase === 'landing') { this.crew.speedbrake(0); this.escapeTrack = this.arrCourse; this.phase = 'escape'; } else this.goAround(s, 'as you asked');
      return yes('Going around.');
    }
    if (!['altitude', 'speed', 'heading', 'resume'].includes(what)) return no(`I don't know the order ${what}.`);
    if (!enroute) return no(`Not now, we are in the ${{ initial: 'first climb', approach: 'approach', landing: 'landing' }[this.phase] ?? this.phase}.`);
    if (what === 'resume') {
      const had = this.wish; this.wish = null; this.lnav = this.lnav === 'on' ? 'failed' : this.lnav;
      this.nearestLeg(s);
      if (this.holdFt && !this.cabinHold) this.hold(null, s);
      return yes(had || !this.holdFt ? `Back on the route, next ${this.legs[this.leg].ident}.` : 'Back on the route, but no higher until the cabin is healthy.');
    }
    if (!Number.isFinite(value)) return no(`Give me a number for the ${what}.`);
    if (what === 'altitude') {
      const top = this.p.speeds.ceilingFt ?? 41000, low = Math.min(this.cruiseFt, this.planFt, 10000);
      value = Math.round(value / 100) * 100;
      if (value > top) return no(`${ft(value)} is above our ceiling of ${ft(top)}.`);
      // The copilot has no map of the hills, so it goes no lower than the plan does.
      if (value < low) return no(`I don't go below ${ft(low)} here, I can't see the hills. Say my controls if you want lower.`);
      if (this.cabinHold && value > this.holdFt) return no('Not until the cabin holds pressure.');
      this.wish = { ...this.wish, altitude: value };
      if (value >= this.cruiseFt) { this.cruiseFt = value; this.hold(null, s); } else this.hold(value, s, this.cabinHold);
      return yes(`${value > s.alt ? 'Climbing' : 'Going down'} to ${ft(value)}.`);
    }
    if (what === 'speed') {
      const low = Math.max(210, this.vapp + 40), high = s.alt < 10500 ? 250 : this.p.speeds.climb;
      if (value < low || value > high) return no(`Between ${low} and ${high} knots here.`);
      this.wish = { ...this.wish, speed: value };
      return yes(`Speed ${Math.round(value)}.`);
    }
    if (s.ra < 2500) return no('Too low to leave the route.');
    this.wish = { ...this.wish, heading: norm(value) };
    return yes(`Heading ${String(Math.round(norm(value)) || 360).padStart(3, '0')}. Say resume to go back to the route.`);
  }

  status(s) {
    const n = x => Math.round(x).toLocaleString('en-US');
    if (s.onGround) return `On the ground at ${Math.round(s.gs)} knots, ${this.phase}.`;
    return `${this.phase[0].toUpperCase()}${this.phase.slice(1)}, ${n(s.alt)} feet, ${Math.round(s.ias)} knots, ${this.wish?.heading !== undefined ? `heading ${Math.round(this.wish.heading)}` : `next ${this.legs[this.leg].ident}`}, ${Math.round(this.distanceToGo(s))} miles to ${this.plan.to}${this.holdFt ? `, holding ${n(this.holdFt)} feet${this.cabinHold ? ' for the cabin' : ''}` : ''}.`;
  }

  // Miles to fly before the descent begins.
  toDescent(s) { return this.distanceToGo(s) - 16 - (this.cruiseFt - this.elev - 3000) / 285; }

  distanceToGo(s) {
    let d = nmBetween(s, this.legs[this.leg]);
    for (let i = this.leg; i < this.legs.length - 1; i++) d += nmBetween(this.legs[i], this.legs[i + 1]);
    return d;
  }

  // Height of the descent path: level at 3,000 ft above the field for the last
  // 16 nm until the glideslope is met, and a little shallower further out to slow down.
  pathFt(nm) {
    const level = this.elev + 3000;
    return nm > 16 ? level + (nm - 16) * 285 : Math.min(level, this.elev + nm * this.ftPerNm);
  }

  // Our own idea of the track to fly. It sequences the legs with a lead for the
  // turn, checks the flight computer, and steers in heading mode when needed.
  navigate(s) {
    while (this.leg < this.legs.length - 1) {
      const a = this.legs[this.leg - 1], b = this.legs[this.leg];
      const g = onLeg(a, b, s);
      const turn = Math.abs(wrap(bearingDeg(b, this.legs[this.leg + 1]) - g.course));
      const radius = (s.gs * KT) ** 2 / (G * Math.tan(22 * Math.PI / 180)) / 1852;
      const lead = Math.min(g.len * 0.45, radius * Math.tan(Math.min(turn, 110) * Math.PI / 360) + s.gs / 3600 * 4);
      if (g.along < g.len - lead) break;
      this.leg++;
      const n = this.legs[this.leg];
      this.say(n === this.td ? `Turning final, runway ${this.arr.id}.` : `Next ${n.ident}.`);
    }
    const g = onLeg(this.legs[this.leg - 1], this.legs[this.leg], s);
    const final = this.legs[this.leg] === this.td;
    const cut = final ? clamp(-g.right * 45, -30, 30) : clamp(-g.right * 20, -35, 35);
    return { track: norm(g.course + cut), g, final };
  }

  steerHeading(s, track) {
    this.want('hdg', s);
    // the bug is a magnetic heading: add the drift and the variation
    const want = norm(track + wrap(s.hdg - s.trk) + s.magvar);
    // Whole degrees, and only when it matters: the knob clicks on every change.
    if (this.bug === undefined || Math.abs(wrap(want - this.bug)) > 0.7) this.bug = Math.round(want) % 360;
    this.crew.dial('heading', this.bug);
  }

  cruiseSpeed(alt, descending) {
    const sp = this.p.speeds;
    const kts = Math.min(descending ? sp.descent : sp.climb, machToKts(alt > this.cruiseFt - 1500 ? sp.cruiseMach : sp.climbMach, alt));
    // With idle thrust on the way down it loses barely half a knot a second.
    return alt < (descending ? 12500 : 10000) ? Math.min(descending ? 245 : 250, kts) : kts;
  }

  step(s, dt) {
    const c = this.crew;
    if (this.vs === undefined) this.vs = s.vs;
    this.vs += (s.vs - this.vs) * Math.min(1, dt / 0.4);
    // Yoke for a pitch attitude and a bank angle.
    this.attitude = (pitch, bank, base = {}) => c.hands({
      pitch: base.pitch ?? this.pitchPid.step(pitch - s.pitch, s.q, dt),
      roll: this.rollPid.step(clamp(bank, -25, 25) - s.roll, s.p, dt),
      yaw: 0, ...base,
    });
    this[this.phase](s, dt);
  }

  // ---- On the runway
  takeoff(s, dt) {
    const g = onLeg(this.dep, this.dep.far, s);
    this.t0 ??= s.t;
    const herr = wrap(this.depCourse - clamp(g.right * 1852 * 0.4, -5, 5) - s.hdg);
    const yaw = clamp(herr * 0.07 - s.r * 0.06, -1, 1);
    // half power until both engines are even, then takeoff thrust
    const spooled = s.t - this.t0 > 4 && Math.min(...s.n1) > 35;
    this.once('power', () => this.say(`Runway ${this.dep.id}, ${this.p.takeoff.flaps === '0' ? '' : `flaps ${this.p.takeoff.flaps}, `}power coming up.`));
    if (spooled) this.once('toga', () => { this.thrustSet = true; this.say('Engines stable, takeoff thrust.'); });
    this.crew.throttle(this.thrustSet ? this.takeoffThrottle : 0.45);
    if (s.ias > 80) this.once('80', () => this.say('80 knots.'));
    if (this.thrustSet && s.ias > 40 && s.ias < this.v1 && Math.max(...s.n1) - Math.min(...s.n1) > 25) {
      this.say('Engines uneven. Reject, reject.');
      this.rejected = true; this.phase = 'rollout'; return;
    }
    if (s.ias > this.v1) this.once('v1', () => this.say('V1.'));
    if (s.ias < this.vr && s.onGround && !this.rotating) {
      this.crew.hands({ pitch: -0.05, roll: clamp(-s.roll * 0.02, -0.2, 0.2), yaw });
      return;
    }
    if (!this.rotating) { this.rotating = true; this.pitchCmd = s.pitch; this.pitchPid.reset(0); this.say('Rotate.'); }
    // 2.5 degrees a second, held low until the tail is clear
    const top = s.ra > 15 ? this.p.takeoff.pitch : this.p.takeoff.liftoffPitch;
    const was = this.pitchCmd;
    this.pitchCmd = Math.min(top, this.pitchCmd + 2.5 * dt);
    this.attitude(this.pitchCmd, 0, { ...(s.onGround ? { yaw } : {}), pitch: this.flareYoke(s, dt, dt ? (this.pitchCmd - was) / dt : 0) });
    if (!s.onGround && s.ra > 40 && s.vs > 200) {
      this.say('Positive rate, gear up.');
      this.crew.checklist('after takeoff');
      this.phase = 'initial';
    }
  }

  // Hand-flown to 500 ft: pitch for V2 + 15.
  initial(s, dt) {
    const pitch = clamp(this.p.takeoff.pitch + (s.ias - (this.v2 + 15)) * 0.35, 7, this.p.takeoff.pitch + 1);
    const step = clamp(pitch - this.pitchCmd, -2 * dt, 2 * dt);
    this.pitchCmd += step;
    this.attitude(this.pitchCmd, clamp(wrap(this.depCourse - s.trk) * 1.2, -15, 15), { pitch: this.flareYoke(s, dt, dt ? step / dt : 0) });
    if (s.ra < 500) return;
    this.crew.dial('altitude', this.holdFt ?? this.cruiseFt);
    // Climb at the speed we have. Asking for less makes the autopilot pull the
    // nose far up to lose it.
    this.climbSpeed = Math.round(clamp(s.ias, this.v2 + 20, Math.min(230, (this.p.speeds.vfe[this.flaps] ?? 230) - 15)));
    this.thr = this.takeoffThrottle;
    this.crew.dial('speed', this.climbSpeed);
    this.phase = 'climb';
    this.say('500 feet, autopilot on.');
  }

  // ---- On the autopilot
  // Hand-flies the current attitude until the autopilot light is on.
  autopilotOn(s, bankTrack) {
    if (this.want('servos', s)) {
      if (!this.apOn) { this.apOn = true; this.crew.release(); this.once('ap', () => this.say('Autopilot has it.')); }
      return true;
    }
    if (this.apOn) { this.apOn = false; this.pitchCmd = s.pitch; this.pitchPid.reset(0); this.rollPid.reset(0); this.say('Autopilot dropped out, I have it by hand.'); }
    const vs = this.phase === 'climb' ? null : clamp((this.targetFt ?? s.alt) - s.alt, -1500, 1000);
    const pitch = vs === null ? clamp(s.pitch + (s.ias - (this.spd ?? this.v2 + 15)) * 0.1, 3, 15) : clamp(s.pitch + (vs - this.vs) * 0.002, -4, 10);
    this.attitude(pitch, clamp(wrap(bankTrack - s.trk) * 1.2, -20, 20));
    return false;
  }

  lateral(s, nav) {
    if (this.wish?.heading !== undefined) {
      if (this.phase !== 'approach') { this.want('hdg', s); this.crew.dial('heading', Math.round(this.wish.heading) % 360); return; }
      this.wish = null; this.nearestLeg(s);
      if (this.lnav === 'on') this.lnav = 'failed';
      this.say('Time to go down: leaving your heading, back to the route.');
    }
    const next = this.legs[this.leg];
    const mayLnav = !this.goArounds && !next.arrival && !nav.final && this.lnav !== 'failed';
    if (mayLnav) {
      const on = this.want('gpss', s);
      if (on && this.lnav !== 'on') { this.lnav = 'on'; this.lnavSince = s.t; this.say(`LNAV: the flight computer is flying the route, next ${next.ident}.`); }
      // Trust, but verify: more than 4 nm off and still turned away from our own track
      const lost = on && s.t - this.lnavSince > 60 && Math.abs(nav.g.right) > 4 && Math.abs(wrap(nav.track - s.trk)) > 50;
      this.lostFor = lost ? (this.lostFor ?? s.t) : null;
      if (this.stuck('gpss') || (this.lostFor && s.t - this.lostFor > 20)) {
        this.lnav = 'failed';
        this.say('LNAV is not following our route. I am steering in heading mode.');
      }
      if (on || this.lnav !== 'failed') { if (!on) this.crew.dial('heading', norm(nav.track + s.magvar)); return; }
    }
    if (this.locOn(s)) return;
    if (this.lnav === 'on') { this.lnav = 'done'; this.say('Heading mode for the approach.'); }
    this.steerHeading(s, nav.track);
  }

  locOn(s) { return this.phase === 'approach' && this.ils && s.ap.loc === 2; }
  gsOn(s) { return this.phase === 'approach' && this.ils && s.ap.gs === 2; }

  speed(kts) {
    if (this.wish?.speed && this.accelerated && (this.phase === 'climb' || this.phase === 'cruise')) kts = Math.min(kts, this.wish.speed);
    this.spd = kts; this.crew.dial('speed', Math.round(kts));
  }

  // Our own climb thrust: less when the nose gets high, so that a light aircraft
  // climbs at a normal angle.
  climbThrust(s, dt) {
    const want = s.ias < (this.spd ?? 0) - 3 ? 0.92 : clamp((this.thr ?? 0.92) + (14 - s.pitch) * 0.03, 0.5, 0.92);
    this.thr = clamp((this.thr ?? 0.92) + clamp(want - (this.thr ?? 0.92), -0.12 * dt, 0.12 * dt), 0.5, 0.92);
    this.crew.throttle(this.thr);
  }

  climb(s, dt) {
    const nav = this.navigate(s);
    if (!this.autopilotOn(s, nav.track)) { this.climbThrust(s, dt); return; }
    this.lateral(s, nav);
    const agl = s.ra;
    // one step at a time, and never back out while climbing
    if (this.pendingFlaps) { if (agl > 1000) this.setFlaps(this.pendingFlaps); }
    else {
      const next = this.p.retract.find(r => this.p.flaps[r.flaps] < (this.p.flaps[this.flaps] ?? 0));
      if (next && agl > 1000 && s.ias > this.v2 + next.overV2 - 2 && s.t - (this.flapsAt ?? -9) > 5) { this.flapsAt = s.t; this.setFlaps(next.flaps); }
    }
    const clean = this.flaps === '0';
    const target = agl < 1500 && !this.accelerated ? this.climbSpeed ?? this.v2 + 20
      : (this.accelerated = true, this.circuit ? 210 : clean ? this.cruiseSpeed(s.alt, false) : this.v2 + this.p.retract.at(-1).overV2 + 5);
    this.speed(target);
    if (s.alt > 10200) this.once('10up', () => { this.say('10,000 feet.'); this.crew.checklist('ten thousand up'); });
    if (s.alt > 18000 && !this.qnhBelow) this.once('std', () => { this.crew.baro('std'); this.say('Altimeters standard.'); });
    if (this.holdFt && s.alt > this.holdFt - 1000) return this.levelHold(s);
    const levelling = (s.ap.alt === 2 && s.alt > this.cruiseFt - 2500) || s.alt > this.cruiseFt - 150;
    if (levelling) {
      this.phase = 'cruise';
      this.say(`Level ${this.cruiseFt.toLocaleString('en-US')} feet.`);
      return;
    }
    if (this.p.autothrottleClimbs && !this.stuck('at')) this.want('at', s);
    // Near the ground, and in a short climb to a low altitude: a steady vertical
    // speed with the autothrottle on the speed. A light jet in level change goes
    // up like a rocket, so if the nose gets high up there, back to this too.
    if (s.pitch > 20 && s.ap.flc > 0) this.once('steep', () => { this.steep = true; this.say(`Nose ${Math.round(s.pitch)} degrees up, too steep. Climbing in vertical speed instead.`); });
    const short = this.cruiseFt - this.elev < 6000 || s.ra < 3000 || (this.steep && s.alt < 25000);
    // Level change: pitch holds the speed, so the thrust is ours to set.
    if (short || this.stuck('flc')) { if (this.want('vs', s)) { this.crew.dial('vs', clamp((s.ias - target) * 60 + 1800, 300, 2500)); this.want('at', s); } return; }
    if (this.want('flc', s) && s.ap.at === 1 && !this.p.autothrottleClimbs) this.crew.thrustManual();
    if (s.ap.at !== 2) this.climbThrust(s, dt);
  }

  // Level at the hold altitude, or on the way down to it.
  levelHold(s) {
    if (this.qnhBelow && s.alt < this.qnhBelow) { this.qnhBelow = null; this.crew.baro('qnh'); this.say('Altimeters on local pressure.'); }
    this.speed(Math.min(this.spd, s.alt < this.holdFt + 2500 ? 250 : 280));
    const off = this.holdFt - s.alt;
    if (Math.abs(off) < 200) this.want('alt', s);
    else if ((s.ap.alt !== 2 || Math.abs(off) > 1200) && this.want('vs', s)) this.crew.dial('vs', off > 0 ? clamp(off * 1.5, 300, 1500) : clamp(off * 0.8, -3000, -500));
    this.thrustForSpeed(s);
    // If the cabin never recovers, the way down starts from here.
    const nm = this.distanceToGo(s);
    if (this.pathFt(nm) < this.holdFt - 100 || nm < this.p.approach[0].nm + 2) {
      this.holdFt = null; this.phase = 'approach';
      this.crew.checklist('in flight');
      this.say(`Top of descent, ${Math.round(nm)} miles to go.`);
    }
  }

  cruise(s) {
    const nav = this.navigate(s);
    this.targetFt = this.cruiseFt;
    const nm = this.distanceToGo(s);
    if (!this.autopilotOn(s, nav.track)) { this.manualThrust(s); return; }
    this.lateral(s, nav);
    if (Math.abs(s.alt - this.cruiseFt) < 200) this.want('alt', s);
    this.speed(this.circuit ? 210 : this.cruiseSpeed(s.alt, false));
    this.thrustForSpeed(s);
    if (this.pathFt(nm) < this.cruiseFt - 100 || nm < this.p.approach[0].nm + 2) {
      this.crew.checklist('in flight');
      if (this.cruiseFt > this.elev + 3200) this.say(`Top of descent, ${Math.round(nm)} miles to go.`);
      this.phase = 'approach';
    }
  }

  // Autothrottle holds the speed; if it will not engage, our own hand does.
  // If it lets the speed sag well below what we asked for, it is not doing its job.
  thrustForSpeed(s) {
    if (!this.atFailed) {
      const sagging = s.vs < 500 && s.ias < this.spd - 12 && s.ias - (this.iasWas ?? s.ias) < 0.02;
      this.iasWas = s.ias;
      this.sagFor = sagging ? (this.sagFor ?? s.t) : null;
      if (this.sagFor !== null && s.t - this.sagFor > 5) {
        this.atFailed = true; this.thr = Math.max(0.5, s.throttle);
        this.crew.thrustManual();
        this.say(`Speed ${Math.round(s.ias)}, should be ${Math.round(this.spd)}. Autothrottle off, I have the thrust.`);
      }
    }
    if (this.atFailed || (!this.want('at', s) && this.stuck('at'))) this.manualThrust(s);
  }
  manualThrust(s) {
    this.thr = clamp((this.thr ?? 0.5) + ((this.spd - s.ias) * 0.0006 - (s.accel ?? 0) * 0.01), 0, 0.95);
    this.crew.throttle(this.thr);
  }

  approach(s) {
    const nav = this.navigate(s);
    const nm = this.distanceToGo(s);
    this.targetFt = this.pathFt(nm);
    // Already on final above the platform: stay level until the glideslope comes
    // down to us, then follow it, instead of diving to the platform.
    const glide = this.elev + nm * this.ftPerNm;
    const above = nav.final && s.alt > this.elev + 3150, onSlope = above && s.alt > glide - 100;
    if (above) this.targetFt = Math.min(s.alt, Math.max(glide, this.targetFt));
    if (s.ra < 100 && nav.final && this.flaps === this.p.approach.at(-1).flaps) return this.takeOver(s);
    if (nav.final && nav.g.along > nav.g.len + 0.15) return this.goAround(s, 'too high to land');
    // Falling towards the ground far from the runway: less than 40 seconds to go,
    // or simply low. On a normal path neither comes close.
    const sinking = this.vs < -1100 && s.ra < -this.vs / 60 * 40, low = s.ra < 600 && nm > 4 && this.vs < -200;
    this.fallFor = nm > 3.5 && (sinking || low) ? (this.fallFor ?? s.t) : null;
    if (this.fallFor !== null && s.t - this.fallFor >= 1) { this.fallFor = null; return this.pullUp(s, nav.track); }
    if (!this.autopilotOn(s, nav.track)) { this.manualThrust(s); return; }

    // Weigh the aircraft as it is now: some reload their own fuel and payload
    // after we set the plan's.
    if (nm < 10 && s.massKg) this.once(`weigh${this.goArounds}`, () => {
      this.vapp = this.p.speeds.vref(s.massKg) + (this.short ? 0 : 5);
      this.say(`Landing weight ${(s.massKg / 1000).toFixed(1)} t, approach speed ${this.vapp}.`);
    });

    // Speeds, flaps and gear by distance to the runway.
    let spd = this.circuit ? 210 : this.cruiseSpeed(s.alt, true);
    for (const a of this.p.approach) {
      if (nm > a.nm) break;
      spd = a.speed === 'vapp' ? this.vapp : Math.max(a.speed, this.vapp);
      if (a.gear) this.once(`gear${this.goArounds}`, () => { this.say('Gear down.'); this.crew.gear(true); this.crew.checklist('before landing'); });
      if (!(this.p.flaps[a.flaps] < this.p.flaps[this.wantFlaps])) this.wantFlaps = a.flaps;   // never back in on the way down
    }
    if (this.wantFlaps && nm < this.p.approach[0].nm) this.setFlaps(this.wantFlaps);
    this.speed(spd);
    this.thrustForSpeed(s);
    if (s.alt < 17500 && this.cruiseFt > 18000) this.once('qnh', () => { this.crew.baro('qnh'); this.say('Altimeters set to the field.'); });
    if (s.alt < 10500 && this.cruiseFt > 10500) this.once('10dn', () => { this.say('10,000 feet.'); this.crew.checklist('ten thousand down'); });
    // Speedbrake when we are fast on the way down.
    const fast = s.ias - spd;
    if (nm > 12 && fast > 20 && !this.brakeOut) { this.brakeOut = true; this.crew.speedbrake(0.5); this.say('Speedbrake.'); }
    if (this.brakeOut && (fast < 6 || nm < 12)) { this.brakeOut = false; this.crew.speedbrake(nm < 12 ? -0.5 : 0); }

    if (this.ils && nm < 45) this.once(`ils${this.goArounds}`, () => { this.crew.tuneIls(this.ils); this.say(`ILS ${this.ils.ident} ${(this.ils.freq / 100).toFixed(2)} tuned, runway ${this.arr.id}.`); });

    // Arm APP once we are cutting towards the localizer; X-Plane captures it.
    const armable = this.ils && nav.final && Math.abs(nav.g.right) < 2.5 && Math.abs(wrap(s.trk - this.arrCourse)) < 60;
    // Heading and a pitch mode come first, so their buttons do not cancel it.
    if (armable && !this.gsOn(s) && (s.ap.hdg > 0 || s.ap.gpss > 0 || s.ap.loc > 0) && (s.ap.vs > 0 || s.ap.alt > 0 || s.ap.flc > 0)) this.want('apr', s);
    if (this.locOn(s)) this.once(`loc${this.goArounds}`, () => this.say('Localizer captured.'));
    else this.lateral(s, nav);

    if (this.gsOn(s)) {
      this.once(`gs${this.goArounds}`, () => { this.say('Glideslope captured.'); });
    } else {
      // The altitude window: 3,000 above the field until the glideslope has us.
      // Too high for it, or no glideslope at all: fly the same path in vertical speed.
      if (this.ils && !this.ownPath && nav.final && (!this.ils.hasGlideslope || s.alt > this.targetFt + 250)) {
        this.ownPath = true;
        this.say('No glideslope. I am flying the path in vertical speed.');
      }
      const levelOff = !!this.ils && !this.ownPath;
      const floor = levelOff ? Math.round((this.elev + 3000) / 100) * 100 : Math.floor(this.elev / 100) * 100;
      this.crew.dial('altitude', floor);
      const err = this.targetFt - s.alt;
      const slope = onSlope ? this.ftPerNm : nm > 16 ? 285 : nm * this.ftPerNm < 3000 ? this.ftPerNm : 0;
      const vs = clamp(-slope * s.gs / 60 + err * (nm < 16 ? 3 : 1.5), nm < 12 ? -1100 : -2800, 0);
      if (s.ap.alt === 2 && levelOff && Math.abs(s.alt - floor) < 250) { /* level at the platform, waiting for the glideslope */ }
      else if (vs < -100 || s.ap.vs > 0 || !s.ap.alt) { if (this.want('vs', s)) this.crew.dial('vs', Math.round(vs / 100) * 100); }
    }

    if (s.ra < 1000 && nav.final) this.once(`1000${this.goArounds}`, () => this.say('1,000.'));
    if (s.ra < 500 && nav.final) this.once(`500${this.goArounds}`, () => {
      const why = this.unstable(s, nav);
      if (!why) { this.say('500, stable.'); return; }
      if (this.goArounds) { this.say(`500, not stable: ${why}. Second try, so it is your decision, captain. I will keep flying unless you take over.`); return; }
      this.goAround(s, why);
    });
  }

  // By hand and with full thrust away from the ground, then around for another try.
  pullUp(s, track) {
    this.say(`Sinking ${Math.round(-this.vs)} feet a minute, ${Math.round(s.ra)} feet above the ground. Pulling up.`);
    this.apOn = false;
    this.crew.disconnect();
    this.pitchPid.reset(0); this.rollPid.reset(0);
    this.pitchCmd = s.pitch; this.escapeTrack = track;
    this.phase = 'escape';
  }
  escape(s, dt) {
    this.thr = 0.95;
    this.crew.throttle(this.thr);
    // 3 degrees a second to 15, less when slow
    const top = clamp(15 - Math.max(0, this.vapp - s.ias) * 0.5, 4, 15);
    this.pitchCmd = Math.min(top, this.pitchCmd + 3 * dt);
    this.attitude(this.pitchCmd, clamp(wrap(this.escapeTrack - s.trk) * 1.2, -10, 10));
    if (s.ra > 1500 && s.vs > 500) this.goAround(s, 'too close to the ground');
  }

  unstable(s, nav) {
    if (!s.gearDown) return 'gear is not down';
    if (this.flaps !== this.p.approach.at(-1).flaps) return 'flaps are not set for landing';
    if (s.ias > this.vapp + 20) return `${Math.round(s.ias - this.vapp)} knots fast`;
    if (s.ias < this.vapp - 8) return `${Math.round(this.vapp - s.ias)} knots slow`;
    if (this.ils ? Math.abs(s.locDots) > 1 : Math.abs(nav.g.right) > 0.05) return 'off the centreline';
    if (this.ils?.hasGlideslope ? Math.abs(s.gsDots) > 1 : Math.abs(s.ra - 500) > 150) return 'off the glideslope';
    if (this.vs < -1200) return 'sinking too fast';
    return null;
  }

  goAround(s, why) {
    this.goArounds++;
    this.ownPath = false;
    this.say(`Going around: ${why}.`);
    this.cruiseFt = Math.round((this.elev + 3000) / 100) * 100;
    this.crew.goAround();
    this.crew.dial('altitude', this.cruiseFt);
    this.crew.speedbrake(0);
    this.crew.gear(false);
    this.flaps = null; this.setFlaps(this.p.goAroundFlaps);
    this.pendingFlaps = null; this.wantFlaps = null; this.accelerated = false;
    this.pressed.clear(); this.attempts.clear();
    this.circuit = true;
    this.legs = this.circuitLegs({ lat: s.lat, lon: s.lon });
    this.leg = 1;
    this.phase = 'climb';
  }

  // ---- By hand again, from 100 ft
  takeOver(s) {
    this.say('100. Autopilot off, landing by hand.');
    this.apOn = false;
    this.crew.disconnect();
    this.pitchPid.reset(0); this.rollPid.reset(0);
    this.yokeTrim = this.cmdRate = this.rollTrim = 0;   // left over from the takeoff
    this.pitchCmd = s.pitch;
    this.approachVs = clamp(this.vs, -1000, -500);
    this.thr = s.throttle;
    this.phase = 'landing';
    this.landing(s, 0.05);
  }

  // Yoke for a pitch attitude in the flare: attitude error asks for a pitch rate,
  // and the yoke moves until the nose really turns at that rate, however heavy
  // the elevator feels at this speed.
  flareYoke(s, dt, cmdRate) {
    // the commanded rate comes in steps: smooth it, or the yoke shakes
    this.cmdRate = (this.cmdRate ?? 0) + (cmdRate - (this.cmdRate ?? 0)) * Math.min(1, dt / 0.4);
    const rate = clamp(1.3 * (this.pitchCmd - s.pitch) + this.cmdRate, -2.5, 3.5);
    this.yokeTrim = clamp((this.yokeTrim ?? 0) + 0.12 * (rate - s.q) * dt, -0.6, 0.8);
    return clamp(this.yokeTrim + 0.09 * (rate - s.q), -0.6, 0.9);
  }

  // The same for the bank: near the centre some yokes hardly move the ailerons, so
  // turn it until the wings really roll at the rate we want.
  bankYoke(s, dt, bank) {
    const rate = clamp(1.0 * (bank - s.roll), -5, 5);
    this.rollTrim = clamp((this.rollTrim ?? 0) + 0.06 * (rate - s.p) * dt, -0.3, 0.3);
    return clamp(this.rollTrim + 0.05 * (rate - s.p), -0.5, 0.5);
  }

  landing(s, dt) {
    const L = this.short ? { ...this.p.landing, ...this.p.landing.short } : this.p.landing;
    const g = onLeg(this.arr, this.arr.far, s);
    const track = this.arrCourse + clamp(-g.right * 1852 * 0.12, -5, 5);
    const v = Math.max(40, s.gs * KT), fps = this.vs / 60;
    // The flare lets the sink rate shrink with height: 190 ft/min at the wheels,
    // plus a share of the height left. Half a second of lead covers the lag of
    // the aircraft. It begins once that curve asks for less than we have.
    const sink = (L.sink ?? 3.2) + L.flareRate * Math.max(0, s.ra + fps * 0.5);
    if (!this.flaring && s.ra < 90 && sink < -fps) { this.flaring = true; this.flareAlpha = s.pitch - Math.asin(clamp(fps * FT_M / v, -0.2, 0.2)) * 180 / Math.PI; this.say('Flare.'); }
    const before = this.pitchCmd;
    // where the sink rate will be in half a second
    this.vsTrend = (this.vsTrend ?? 0) + ((dt ? (this.vs - (this.vsWas ?? this.vs)) / dt : 0) - (this.vsTrend ?? 0)) * Math.min(1, dt / 0.3);
    this.vsWas = this.vs;
    const ahead = this.vs + this.vsTrend * 0.5;
    if (this.flaring) {
      // nose for that sink rate, for bending the path, and for the speed bleeding off
      const path = -Math.asin(clamp(sink * FT_M / v, 0, 0.2)) * 180 / Math.PI;
      const bend = 15 * L.flareRate * sink * FT_M / G;
      const want = this.flareAlpha + path + bend + clamp((-sink * 60 - ahead) * 0.007, -1.5, 3) + (L.settle && ahead > -sink * 60 * 0.85 ? 0 : clamp((this.vapp - s.ias) * 0.17, 0, 3));
      // Once raised, the nose stays up: lowering it near the ground only makes
      // the sink grow again. If the cushion of air holds us up, ease it down a
      // little and early, and in the last few feet only while we hardly sink.
      this.flarePeak = Math.max(this.flarePeak ?? -9, this.pitchCmd);
      const floating = ahead > -sink * 60 * 0.85;
      // On a short runway it must not hover: the nose comes down until it settles.
      const low = L.settle ? (floating ? Math.min(L.settle, this.flarePeak) : this.flarePeak - 1) : s.ra < 5 && this.vs < -110 ? this.pitchCmd : this.flarePeak - (floating ? 1.8 : 0.4);
      // Close to the runway and sinking gently is good enough: pulling more only
      // makes us hover along the runway.
      const close = s.ra < 6, top = close && this.vs > -180 ? Math.max(low, Math.min(this.pitchCmd, L.maxPitch)) : L.maxPitch;
      this.pitchCmd += clamp(clamp(want, low, top) - this.pitchCmd, (L.settle ? -1.2 : close ? -0.8 : -0.5) * dt, 3 * dt);
    } else this.pitchCmd = clamp(this.pitchCmd + clamp((this.approachVs - this.vs) * 0.003, -1, 1) * dt, -4, 6);
    // In a crosswind the nose points into the wind until just before the wheels
    // touch. Pushing it straight makes the wind carry us sideways, so lower the
    // wing on that side at the same time.
    const crab = wrap(s.hdg - s.trk);
    if (s.ra >= 10) this.crab = (this.crab ?? crab) + (crab - (this.crab ?? crab)) * Math.min(1, dt / 1.5);
    const slip = s.ra < 10 ? crab - (this.crab ?? crab) : 0;
    const bank = clamp(wrap(track - s.trk) * 2.5 - slip * 0.8, s.ra < 15 ? -5 : -8, s.ra < 15 ? 5 : 8);
    // Straighten the nose along the runway just before the wheels touch.
    const yaw = s.ra < 10 ? clamp(wrap(this.arrCourse - s.hdg) * 0.05 - s.r * 0.04, -0.4, 0.4) : 0;
    this.attitude(this.pitchCmd, bank, { yaw, roll: this.bankYoke(s, dt, bank), pitch: this.flareYoke(s, dt, dt ? (this.pitchCmd - before) / dt : 0) });
    if (s.ra < L.retardFt) { this.once('idle', () => this.say('Idle.')); this.thr = Math.max(0, this.thr - 0.35 * dt); }
    else this.thr = clamp(this.thr + (this.vapp - s.ias) * 0.0006, 0.15, 0.8);
    this.crew.throttle(this.thr);
    if (!s.onGround) {
      this.lastVs = s.vs;
      const pastM = g.along * 1852 - (this.arr.displacedM || 0);
      if (this.short && pastM > this.runwayM * 0.5) {
        this.say(`${Math.round(pastM)} metres down a short runway and still flying. Full thrust, going around.`);
        this.crew.speedbrake(0);
        this.escapeTrack = this.arrCourse; this.phase = 'escape';
      }
      return;
    }
    this.touchdownFpm = Math.round(Math.abs(this.lastVs ?? s.vs));
    this.touchdownOffM = Math.round(g.right * 1852);
    this.say(`Touchdown, ${this.touchdownFpm} feet per minute.`);
    this.phase = 'rollout';
    if (this.short) this.say(`Short runway, ${Math.round(this.runwayM)} metres. Braking hard.`); else this.pickExit(s);
  }

  // Chooses the exit and stand from where we are now. Without a route we stop
  // on the runway and say so.
  pickExit(s) {
    this.route = null;
    if (!this.airport) return;
    const r = planTaxi(this.airport, { runway: this.arr, position: s, speedKt: s.gs, size: this.p.taxi.size, standName: this.standName, traffic: s.traffic, decel: 1.6 });
    if (r.reason) { this.say(`I will stop on the runway: ${r.reason}.`); return; }
    const along = r.onRunway(r.frame.xy(s)).along;
    const path = buildPath(r.points, { radius: this.p.taxi.radiusM, stopShort: this.noseM, straightKt: this.taxiKt, runwayKt: this.taxiKt, runwayM: Math.max(0, r.exitAlong - along) });
    // the speed the turn off the runway allows
    const exitV = Math.min(...path.filter(q => Math.abs(q.s - (r.exitAlong - along)) < 25).map(q => q.v));
    // where the line starts to bend: by then we must be down to that speed
    const bend = path.find(q => q.k && q.s > r.exitAlong - along - 120)?.s ?? r.exitAlong - along;
    this.route = { ...r, path, exitV, bendAlong: along + Math.min(bend, r.exitAlong - along) };
    this.say(`Exit ${Math.round(r.exitAlong)} metres down the runway, then ${r.stand.name}.`);
  }

  rollout(s, dt) {
    const rw = this.rejected ? this.dep : this.arr;
    const course = this.rejected ? this.depCourse : this.arrCourse;
    const g = onLeg(rw, rw.far, s);
    const herr = wrap(course - clamp(g.right * 1852 * 0.4, -5, 5) - s.hdg);
    // Rudder early and firmly, and a part that builds up: a crosswind keeps
    // turning the nose into the wind.
    this.rudderTrim = clamp((this.rudderTrim ?? 0) + herr * 0.05 * dt, -0.5, 0.5);
    const yaw = clamp(herr * 0.12 + this.rudderTrim - s.r * 0.06, -1, 1);
    const nose = Math.max(0, (this.pitchCmd ?? 0) - 1.5 * dt), noseRate = dt ? (nose - (this.pitchCmd ?? 0)) / dt : 0;
    this.pitchCmd = nose;
    this.once('cut', () => this.crew.throttle(0));
    // Full reverse down to 60 knots, eased to idle and stowed by 40.
    const rev = s.gs < 40 || this.stowed ? 0 : s.gs > 60 ? 1 : 0.12 + 0.88 * clamp((s.gs - 40) / 20, 0, 1);
    this.once('revOn', () => this.say(this.rejected ? 'Full reverse.' : 'Speedbrake, full reverse.'));
    if (s.gs < 60) this.once('60', () => this.say('60 knots, easing the reversers.'));
    if (!rev) { this.stowed = true; this.once('rev', () => this.say('Reversers stowed.')); }
    this.crew.reverse(rev);
    // Brake only as much as the exit (or the runway end) needs, on top of the reversers.
    const v = s.gs * KT;
    this.slowing = (this.slowing ?? 0) + (((this.v0 ?? v) - v) / Math.max(dt, 0.01) - (this.slowing ?? 0)) * Math.min(1, dt / 0.5);
    this.v0 = v;
    let brake = 0, turnoff = true;
    if (this.rejected) brake = 0.9;
    else if (this.short && !this.route && s.gs > 25) {
      // the pedals go down within a second and stay there until we are slow
      if (s.pitch < 4) this.brk = squeeze(Math.max(this.brk ?? 0, 0.15), 3.8 - this.slowing, dt, 0.9);
      brake = this.brk ?? 0; turnoff = false;
    } else if (s.pitch < 2.5) {
      if (this.short && !this.route) this.once('shortExit', () => this.pickExit(s));
      const toExit = this.route ? this.route.bendAlong - g.along * 1852 - 10 : (g.len - g.along) * 1852 - 150;
      const need = (v * v - (this.route?.exitV ?? 0) ** 2) / (2 * Math.max(5, toExit));
      if (this.route && need > 3 && s.gs > 25) { this.say('Too fast for that exit, taking a later one.'); this.pickExit(s); }
      // Still too fast for the exit: slow down here, straight ahead.
      turnoff = (s.gs < 30 && v < (this.route?.exitV ?? 0) + 1.5) || toExit < 0;
      const goal = this.route ? need : Math.max(need, s.gs < 60 ? 1.2 : 0.8);
      // squeezed on slowly, and never harder than a firm normal stop
      this.brk = squeeze(this.brk, Math.min(goal * 1.08, 2.4) - this.slowing, dt);
      brake = goal < 0.4 ? 0 : this.brk;
    }
    this.crew.hands({
      // let the nose down gently, with the same hand as in the flare
      pitch: !this.rejected && s.ias > 60 && s.pitch > 0.5 ? this.flareYoke(s, dt, noseRate) : 0, roll: clamp(-s.roll * 0.02, -0.2, 0.2),
      yaw, brake,
    });
    if (this.route && this.stowed && turnoff) {
      const r = this.route;
      this.pilot = new TaxiPilot(r.path, r.frame, this.p.taxi).join(s);
      // the brakes carry on as they are, or we would roll into the turn too fast
      if (brake > 0) Object.assign(this.pilot, { braking: true, pedal: this.brk, slowing: this.slowing, v0: v });
      this.phase = 'taxi';
      this.say(`Taxi to ${r.stand.name}${r.names.length ? ` via ${r.names.join(', ')}` : ''}.${r.crossesRunway ? ' This route uses a runway, watch for traffic.' : ''}`);
      return;
    }
    if (s.gs > 2) return;
    this.crew.stopped();
    this.say(this.rejected ? 'Stopped. Your aircraft, captain.' : `Stopped on runway ${rw.id} at ${this.plan.to}. Your aircraft for the taxi.`);
    if (!this.rejected) this.crew.checklist('after landing');
    this.phase = 'done';
  }

  // Follows the taxi line to the stand, cleans up once clear of the runway, and parks.
  taxi(s, dt) {
    if (this.halt) {
      this.crew.throttle(0);
      this.crew.hands({ pitch: 0, roll: 0, yaw: 0, brake: 0.25 });
      if (s.gs < 0.5) { this.crew.stopped(); this.phase = 'done'; }
      return;
    }
    const c = this.pilot.last = this.pilot.step(s, dt), r = this.route;
    if (Math.abs(r.onRunway(r.frame.xy(s)).right) > (this.arr.widthM ?? 45) / 2 + 35) this.once('clear', () => { this.say(`Clear of runway ${this.arr.id}.`); this.crew.checklist('after landing'); });
    if (c.blocked !== !!this.waiting) { this.waiting = c.blocked; this.say(c.blocked ? 'Traffic ahead, holding.' : 'Traffic is clear, moving on.'); }
    if (c.left < 80) this.once('turnin', () => this.say(`${r.stand.name} ahead, slowly in.`));
    if (c.lost || c.stuck) {
      this.crew.throttle(0);
      this.crew.hands({ pitch: 0, roll: 0, yaw: 0, brake: 0.25 });
      this.once('giveup', () => this.say(c.lost ? 'I am off the taxi line, stopping. Your aircraft, captain.' : 'We are not moving. Your aircraft, captain.'));
      if (s.gs > 0.5) { this.pilot.path = [this.pilot.path[this.pilot.i]]; this.pilot.i = 0; return; }
      this.crew.stopped(); this.phase = 'done'; return;
    }
    this.crew.throttle(c.throttle);
    this.crew.hands({ pitch: 0, roll: 0, yaw: c.yaw, tiller: c.yaw, brake: c.brake });
    if (!c.stopped) return;
    this.say(`Parked at ${r.stand.name}. Welcome to ${this.plan.to}.`);
    this.crew.parked();
    this.phase = 'done';
  }

  done() {}
}

