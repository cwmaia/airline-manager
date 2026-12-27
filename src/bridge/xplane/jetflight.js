// Flies an airliner from the departure runway to a stop at the destination.
// The takeoff is flown by hand; from 500 ft the autopilot has it: LNAV follows
// the flight computer's route, level change climbs, vertical speed follows a
// 3 degree descent, then the ILS. At 100 ft the autopilot comes off and the
// landing is flown by hand.
//
// This file holds the decisions only. It reads a plain state object and acts
// through `crew` (see scripts/xplane-jet.mjs), so tests fly it without the sim.
import { distanceKm, bearingDeg } from '../../world/geo.js';

const NM = 1.852, G = 9.81, KT = 0.514444;
const FT_PER_NM = Math.tan(3 * Math.PI / 180) * 6076.12;   // 3 degree path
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

// Mach number → calibrated airspeed (kt) in the standard atmosphere.
export function machToKts(mach, altFt) {
  const h = altFt * 0.3048;
  const p = h < 11000 ? (1 - 2.25577e-5 * h) ** 5.25588 : 0.22336 * Math.exp(-(h - 11000) / 6341.6);
  const qc = p * ((1 + 0.2 * mach * mach) ** 3.5 - 1);
  return 661.47 * Math.sqrt(5 * ((qc + 1) ** (2 / 7) - 1));
}

const FINAL_NM = 13;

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
  // ils: from findIls or null, crew: the hands (see scripts/xplane-jet.mjs)
  constructor({ profile, plan, dep, arr, arrElevFt, ils, crew, massKg, landingMassKg }) {
    Object.assign(this, { p: profile, plan, dep, arr, ils, crew, elev: arrElevFt });
    this.cruiseFt = plan.cruiseFt;
    this.depCourse = bearingDeg(dep, dep.far);
    this.arrCourse = bearingDeg(arr, arr.far);
    // where a 3 degree path crossing the threshold at 50 ft meets the runway
    this.td = { ...offsetNm(arr, this.arrCourse, 0.16 + (arr.displacedM || 0) / 1852), ident: 'RUNWAY' };
    this.vr = profile.speeds.vr(massKg);
    this.v2 = profile.speeds.v2(massKg);
    this.v1 = this.vr - 5;
    this.vapp = profile.speeds.vref(landingMassKg ?? massKg) + 5;
    this.buildLegs(plan.waypoints.slice(1, -1));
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

  // Takes over in the air, on the leg we are closest to.
  resumeAt(s) {
    let best = Infinity;
    for (let i = 1; i < this.legs.length; i++) {
      const g = onLeg(this.legs[i - 1], this.legs[i], s);
      if (g.along > g.len) continue;
      const off = Math.hypot(g.right, Math.min(0, g.along));
      if (off < best) { best = off; this.leg = i; }
    }
    this.flaps = null;
    this.accelerated = true;
    this.thrustSet = true;
    this.pitchCmd = s.pitch;
    const nm = this.distanceToGo(s);
    this.phase = this.pathFt(nm) < s.alt + 500 ? 'approach' : s.alt < this.cruiseFt - 300 ? 'climb' : 'cruise';
    if (this.phase === 'climb') { this.crew.dial('altitude', this.cruiseFt); this.pendingFlaps = '0'; }
    this.speed(this.goArounds ? 210 : this.cruiseSpeed(s.alt, this.phase === 'approach'));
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

  distanceToGo(s) {
    let d = nmBetween(s, this.legs[this.leg]);
    for (let i = this.leg; i < this.legs.length - 1; i++) d += nmBetween(this.legs[i], this.legs[i + 1]);
    return d;
  }

  // Height of the descent path: level at 3,000 ft above the field for the last
  // 16 nm until the glideslope is met, and a little shallower further out to slow down.
  pathFt(nm) {
    const level = this.elev + 3000;
    return nm > 16 ? level + (nm - 16) * 285 : Math.min(level, this.elev + nm * FT_PER_NM);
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
    return alt < (descending ? 10800 : 10000) ? Math.min(250, kts) : kts;
  }

  step(s, dt) {
    const c = this.crew;
    if (this.vs === undefined) this.vs = s.vs;
    this.vs += (s.vs - this.vs) * Math.min(1, dt / 0.4);
    // Yoke for a pitch attitude and a bank angle.
    this.attitude = (pitch, bank, base = {}) => c.hands({
      pitch: this.pitchPid.step(pitch - s.pitch, s.q, dt),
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
    this.crew.throttle(this.thrustSet ? this.p.takeoff.throttle : 0.45);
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
    this.pitchCmd = Math.min(top, this.pitchCmd + 2.5 * dt);
    this.attitude(this.pitchCmd, 0, s.onGround ? { yaw } : {});
    if (!s.onGround && s.ra > 40 && s.vs > 200) {
      this.say('Positive rate, gear up.');
      this.crew.checklist('after takeoff');
      this.phase = 'initial';
    }
  }

  // Hand-flown to 500 ft: pitch for V2 + 15.
  initial(s, dt) {
    const pitch = clamp(this.p.takeoff.pitch + (s.ias - (this.v2 + 15)) * 0.35, 7, 18);
    this.pitchCmd += clamp(pitch - this.pitchCmd, -2 * dt, 2 * dt);
    this.attitude(this.pitchCmd, clamp(wrap(this.depCourse - s.trk) * 1.2, -15, 15));
    if (s.ra < 500) return;
    this.crew.dial('altitude', this.cruiseFt);
    this.crew.dial('speed', this.v2 + 20);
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

  speed(kts) { this.spd = kts; this.crew.dial('speed', Math.round(kts)); }

  climb(s) {
    const nav = this.navigate(s);
    if (!this.autopilotOn(s, nav.track)) { this.crew.throttle(0.95); return; }
    this.lateral(s, nav);
    const agl = s.ra;
    for (const r of this.p.retract) if (s.ias > this.v2 + r.overV2 - 2) this.pendingFlaps = r.flaps;
    if (this.pendingFlaps && agl > 1000) this.setFlaps(this.pendingFlaps);
    const clean = this.flaps === '0';
    const target = agl < 1500 && !this.accelerated ? this.v2 + 20
      : (this.accelerated = true, this.goArounds ? 210 : clean ? this.cruiseSpeed(s.alt, false) : this.v2 + this.p.retract.at(-1).overV2 + 5);
    this.speed(target);
    if (s.alt > 10200) this.once('10up', () => { this.say('10,000 feet.'); this.crew.checklist('ten thousand up'); });
    if (s.alt > 18000) this.once('std', () => { this.crew.baro('std'); this.say('Altimeters standard.'); });
    const levelling = s.ap.alt === 2 || s.alt > this.cruiseFt - 150;
    if (levelling) {
      this.phase = 'cruise';
      this.say(`Level ${this.cruiseFt.toLocaleString('en-US')} feet.`);
      return;
    }
    // Level change: pitch holds the speed, so the thrust is ours to set.
    if (this.stuck('flc')) { if (this.want('vs', s)) { this.crew.dial('vs', clamp((s.ias - target) * 60 + 1800, 300, 2500)); this.want('at', s); } return; }
    if (this.want('flc', s) && s.ap.at === 1) this.crew.thrustManual();
    if (s.ap.at !== 2) this.crew.throttle(0.92);
  }

  cruise(s) {
    const nav = this.navigate(s);
    this.targetFt = this.cruiseFt;
    const nm = this.distanceToGo(s);
    if (!this.autopilotOn(s, nav.track)) { this.manualThrust(s); return; }
    this.lateral(s, nav);
    if (Math.abs(s.alt - this.cruiseFt) < 200) this.want('alt', s);
    this.speed(this.goArounds ? 210 : this.cruiseSpeed(s.alt, false));
    this.thrustForSpeed(s);
    if (this.pathFt(nm) < this.cruiseFt - 100 || nm < this.p.approach[0].nm + 2) {
      if (this.cruiseFt > this.elev + 3200) this.say(`Top of descent, ${Math.round(nm)} miles to go.`);
      this.phase = 'approach';
    }
  }

  // Autothrottle holds the speed; if it will not engage, our own hand does.
  thrustForSpeed(s) { if (!this.want('at', s) && this.stuck('at')) this.manualThrust(s); }
  manualThrust(s) {
    this.thr = clamp((this.thr ?? 0.5) + ((this.spd - s.ias) * 0.0006 - (s.accel ?? 0) * 0.01), 0, 0.95);
    this.crew.throttle(this.thr);
  }

  approach(s) {
    const nav = this.navigate(s);
    const nm = this.distanceToGo(s);
    this.targetFt = this.pathFt(nm);
    if (s.ra < 100 && nav.final && this.flaps === this.p.approach.at(-1).flaps) return this.takeOver(s);
    if (nav.final && nav.g.along > nav.g.len + 0.15) return this.goAround(s, 'too high to land');
    if (!this.autopilotOn(s, nav.track)) { this.manualThrust(s); return; }

    // Speeds, flaps and gear by distance to the runway.
    let spd = this.goArounds ? 210 : this.cruiseSpeed(s.alt, true);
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
    if (armable && !this.gsOn(s)) this.want('apr', s);
    if (this.locOn(s)) this.once(`loc${this.goArounds}`, () => this.say('Localizer captured.'));
    else this.lateral(s, nav);

    if (this.gsOn(s)) {
      this.once(`gs${this.goArounds}`, () => { this.say('Glideslope captured.'); });
    } else {
      // The altitude window: 3,000 above the field until the glideslope has us.
      // Too high for it, or no glideslope at all: fly the same path in vertical speed.
      if (this.ils && !this.ownPath && nav.final && (!this.ils.hasGlideslope || s.alt > this.targetFt + 250)) {
        this.ownPath = true;
        this.say('No glideslope. I am flying the 3 degree path in vertical speed.');
      }
      const levelOff = !!this.ils && !this.ownPath;
      const floor = levelOff ? Math.round((this.elev + 3000) / 100) * 100 : Math.floor(this.elev / 100) * 100;
      this.crew.dial('altitude', floor);
      const err = this.targetFt - s.alt;
      const slope = nm > 16 ? 285 : nm * FT_PER_NM < 3000 ? FT_PER_NM : 0;
      const vs = clamp(-slope * s.gs / 60 + err * (nm < 16 ? 3 : 1.5), nm < 12 ? -1100 : -2800, 0);
      if (s.ap.alt === 2 && levelOff && Math.abs(s.alt - floor) < 250) { /* level at the platform, waiting for the glideslope */ }
      else if (vs < -100 || s.ap.vs > 0) { if (this.want('vs', s)) this.crew.dial('vs', Math.round(vs / 100) * 100); }
    }

    if (s.ra < 1000 && nav.final) this.once(`1000${this.goArounds}`, () => this.say('1,000.'));
    if (s.ra < 500 && nav.final) this.once(`500${this.goArounds}`, () => {
      const why = this.unstable(s, nav);
      if (!why) { this.say('500, stable.'); return; }
      if (this.goArounds) { this.say(`500, not stable: ${why}. Second try, so it is your decision, captain. I will keep flying unless you take over.`); return; }
      this.goAround(s, why);
    });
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
    // straight ahead, then a left circuit back to final
    const ahead = { ...offsetNm(this.td, this.arrCourse, 6), ident: 'CLIMB OUT', arrival: true };
    const turn = { ...offsetNm(ahead, this.arrCourse - 90, 6), ident: 'CROSSWIND', arrival: true };
    this.legs = [{ lat: s.lat, lon: s.lon }, ahead, turn, ...arrivalPoints(turn, this.td, this.arrCourse), this.td];
    this.leg = 1;
    this.phase = 'climb';
  }

  // ---- By hand again, from 100 ft
  takeOver(s) {
    this.say('100. Autopilot off, landing by hand.');
    this.apOn = false;
    this.crew.disconnect();
    this.pitchPid.reset(0); this.rollPid.reset(0);
    this.pitchCmd = s.pitch;
    this.approachVs = clamp(this.vs, -1000, -500);
    this.thr = s.throttle;
    this.phase = 'landing';
    this.landing(s, 0.05);
  }

  landing(s, dt) {
    const L = this.p.landing;
    const g = onLeg(this.arr, this.arr.far, s);
    const track = this.arrCourse + clamp(-g.right * 1852 * 0.12, -5, 5);
    const flare = s.ra < L.flareFt;
    // Hold the descent we came with, then ease it off to about 120 ft/min.
    const vs = flare ? -(120 + (-this.approachVs - 120) * clamp(s.ra / L.flareFt, 0, 1)) : this.approachVs;
    if (flare) this.once('flare', () => this.say('Flare.'));
    if (flare) {
      // Raise the nose about 3 degrees over the flare, more or less as the
      // descent rate asks, and a little more as the speed bleeds away.
      const x = 1 - clamp(s.ra / L.flareFt, 0, 1);
      const want = this.basePitch + 3 * x + clamp((vs - this.vs) * 0.006, -2.5, 2.5) + clamp((this.vapp - s.ias) * 0.15, 0, 3);
      this.pitchCmd += clamp(clamp(want, this.basePitch - 0.5, L.maxPitch) - this.pitchCmd, -1.5 * dt, 2.5 * dt);
    } else {
      this.pitchCmd = clamp(this.pitchCmd + clamp((vs - this.vs) * 0.003, -1, 1) * dt, -4, 6);
      this.basePitch = this.pitchCmd;
    }
    const bank = clamp(wrap(track - s.trk) * 1.5, -8, 8);
    // Straighten the nose along the runway just before the wheels touch.
    const yaw = s.ra < 10 ? clamp(wrap(this.arrCourse - s.hdg) * 0.05 - s.r * 0.04, -0.4, 0.4) : 0;
    this.attitude(this.pitchCmd, bank, { yaw });
    if (s.ra < L.retardFt) { this.once('idle', () => this.say('Idle.')); this.thr = Math.max(0, this.thr - 0.35 * dt); }
    else this.thr = clamp(this.thr + (this.vapp - s.ias) * 0.0006, 0.15, 0.8);
    this.crew.throttle(this.thr);
    if (!s.onGround) { this.lastVs = s.vs; return; }
    this.touchdownFpm = Math.round(Math.abs(this.lastVs ?? s.vs));
    this.touchdownOffM = Math.round(g.right * 1852);
    this.say(`Touchdown, ${this.touchdownFpm} feet per minute.`);
    this.phase = 'rollout';
  }

  rollout(s, dt) {
    const rw = this.rejected ? this.dep : this.arr;
    const course = this.rejected ? this.depCourse : this.arrCourse;
    const g = onLeg(rw, rw.far, s);
    const herr = wrap(course - clamp(g.right * 1852 * 0.4, -5, 5) - s.hdg);
    this.pitchCmd = Math.max(0, (this.pitchCmd ?? 0) - 1.5 * dt);
    this.once('cut', () => this.crew.throttle(0));
    const reverse = s.ias > 70;
    this.crew.reverse(reverse ? 0.7 : 0);
    if (!reverse) this.once('rev', () => this.say('70 knots, reversers in.'));
    this.crew.hands({
      pitch: s.ias > 60 && s.pitch > 0.5 ? this.pitchPid.step(this.pitchCmd - s.pitch, s.q, dt) : 0, roll: clamp(-s.roll * 0.02, -0.2, 0.2),
      yaw: clamp(herr * 0.07 - s.r * 0.06, -1, 1),
      brake: this.rejected ? 0.9 : s.pitch < 2.5 ? 0.4 : 0,
    });
    if (s.gs > 2) return;
    this.crew.stopped();
    this.say(this.rejected ? 'Stopped. Your aircraft, captain.' : `Stopped on runway ${rw.id} at ${this.plan.to}. Your aircraft for the taxi.`);
    if (!this.rejected) this.crew.checklist('after landing');
    this.phase = 'done';
  }

  done() {}
}

