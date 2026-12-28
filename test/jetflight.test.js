import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROFILES } from '../src/bridge/xplane/aircraft.js';
import { JetFlight, offsetNm, onLeg, machToKts, arrivalPoints, clamp, wrap } from '../src/bridge/xplane/jetflight.js';
import { Fmc, lineKey, typeKeys, overlay } from '../src/bridge/xplane/fmc.js';
import { parseLocalizerRow, findIls } from '../src/bridge/xplane/navdat.js';
import { parseTaxi } from '../src/bridge/xplane/aptdat.js';
import { planTaxi, buildPath, TaxiPilot } from '../src/bridge/xplane/taxi.js';
import { TaxiOut } from '../src/bridge/xplane/taxiout.js';
import { Systems } from '../src/bridge/xplane/systems.js';
import { bearingDeg } from '../src/world/geo.js';

const profile = id => PROFILES.find(p => p.id === id);
const FT = 0.3048, KT = 0.514444, G = 9.81;

// A rough twin jet: lift, drag, thrust with spool-up, and an autopilot whose
// buttons toggle like X-Plane's. Enough physics to catch a copilot that stalls,
// overspeeds, misses the runway or slams it on. Not a model of either type.
class FakeJet {
  constructor({ p, dep, arr, elevFt, massKg, wind = null, broken = [] }) {
    Object.assign(this, { p, dep, arr, elevFt, m: massKg, wind: wind ?? { n: 0, e: 0 }, broken });
    this.scale = massKg / 65000;
    this.t = 0; this.lat = dep.lat; this.lon = dep.lon; this.alt = elevFt; this.v = 0; this.gamma = 0;
    this.pitch = 0; this.roll = 0; this.hdg = bearingDeg(dep, dep.far);
    this.q = 0; this.pr = 0; this.r = 0; this.n1 = [22, 22]; this.thr = 0; this.flapsLabel = p.takeoff.flaps; this.gear = true; this.sb = 0; this.rev = 0;
    this.ap = { servos: 0, hdg: 0, gpss: 0, alt: 0, vs: 0, flc: 0, apr: 0, loc: 0, gs: 0, at: 0 };
    this.d = { heading: 0, altitude: 0, speed: 200, vs: 0 };
    this.h = {}; this.log = []; this.presses = []; this.routeLeg = 1; this.maxIas = 0; this.minAir = 999; this.flapOver = null;
    this.locHdef = 9; this.gsDef = 9;
  }
  crew() {
    const lat = ['hdg', 'gpss'], ver = ['alt', 'vs', 'flc'];
    return {
      say: m => this.log.push(`${this.t.toFixed(0)}s ${m}`),
      press: k => {
        this.presses.push(k);
        if (this.broken.includes(k)) return;
        const on = this.ap[k] > 0;
        if (lat.includes(k)) { for (const x of lat) this.ap[x] = 0; this.ap.loc = 0; this.ap[k] = on ? 0 : 2; }
        else if (ver.includes(k)) { for (const x of ver) this.ap[x] = 0; if (this.ap.gs === 2) this.ap.gs = 0; this.ap[k] = on ? 0 : 2; if (k === 'vs') this.d.vs = this.vs(); if (k === 'alt') this.hold = this.d.altitude; }
        else if (k === 'apr') { this.ap.apr = on ? 0 : 1; if (!on) { this.ap.loc = 1; this.ap.gs = 1; } }
        else if (k === 'at') this.ap.at = on ? 0 : this.p.autothrottleClimbs ? 2 : 1;
        else if (k === 'servos') this.ap.servos = 1;
      },
      dial: (k, v) => { this.d[k] = v; },
      hands: h => { this.h = h; }, release: () => { this.h = {}; },
      throttle: v => { this.thr = v; }, thrustManual: () => { this.ap.at = 0; },
      flaps: l => { if (this.ias() > this.p.speeds.vfe[l]) return false; this.flapsLabel = l; return true; },
      gear: d => { this.gear = d; }, speedbrake: v => { this.sb = Math.max(0, v); },
      checklist: n => { if (n === 'after takeoff') this.gear = false; }, baro: () => {},
      tuneIls: i => { this.ils = i; }, disconnect: () => { this.ap.servos = 0; this.ap.at = 0; },
      goAround: () => { for (const k of [...lat, ...ver, 'apr', 'loc', 'gs', 'at']) this.ap[k] = 0; },
      reverse: r => { this.rev = r; }, stopped: () => { this.isStopped = true; }, parked: () => { this.isParked = true; },
    };
  }
  sigma() { return Math.exp(-this.alt * FT / 9500); }
  ias() { return this.v * Math.sqrt(this.sigma()) / KT; }
  vs() { return this.v * Math.sin(this.gamma) / FT * 60; }
  // Through the air it moves along chi; the nose may point elsewhere (a sideslip).
  gsVec() { const h = (this.chi ?? this.hdg) * Math.PI / 180, f = this.v * Math.cos(this.gamma); return { n: f * Math.cos(h) + this.wind.n, e: f * Math.sin(h) + this.wind.e }; }
  state() {
    const onGround = this.alt <= this.elevFt + 0.01, h = this.hdg * Math.PI / 180;
    const g = onGround ? { n: this.v * Math.cos(h), e: this.v * Math.sin(h) } : this.gsVec();
    return {
      t: this.t, lat: this.lat, lon: this.lon, alt: this.alt, ra: Math.max(0, this.alt - this.elevFt), ias: this.ias(), gs: Math.hypot(g.n, g.e) / KT, vs: this.vs(),
      hdg: this.hdg, trk: this.v > 5 ? (Math.atan2(g.e, g.n) * 180 / Math.PI + 360) % 360 : this.hdg, magvar: 0, pitch: this.pitch, roll: this.roll,
      p: this.pr, q: this.q, r: this.r, onGround, n1: [...this.n1], ap: { ...this.ap }, throttle: this.thr, gearDown: this.gear, locDots: this.locHdef, gsDots: this.gsDef,
    };
  }
  step(dt, flight) {
    const s = this.state(), a = this.ap; this.t += dt;
    const apOn = a.servos > 0; let pitchT, bankT;
    // ILS receiver: 2.5 dots = 2.5 degrees sideways, 0.7 degrees up and down
    if (this.ils) {
      const g = onLeg(this.arr, this.arr.far, s), toStation = 1.6 - g.along;
      const inRange = -g.along < 25 && g.along < 0.2;
      this.locHdef = inRange ? Math.atan2(g.right, toStation) * 180 / Math.PI : 9;
      this.gsDef = inRange ? ((this.slope ?? 3) - Math.atan2((this.alt - this.elevFt) / 6076, 0.16 - g.along) * 180 / Math.PI) / 0.28 : 9;
      const c = bearingDeg(this.arr, this.arr.far);
      if (a.apr && a.loc === 1 && Math.abs(this.locHdef) < 1.5) { a.loc = 2; a.hdg = a.gpss = 0; }
      if (!this.deadGs && a.apr && a.loc === 2 && a.gs === 1 && Math.abs(this.gsDef) < 0.3) { a.gs = 2; a.alt = a.vs = a.flc = 0; }
      this.course = c; this.locNm = g.right;
    }
    if (apOn) {
      let trk;
      if (a.loc === 2) trk = this.course + clamp(-this.locNm * 60, -30, 30);
      else if (a.gpss) {
        const L = this.fmsLegs;
        while (this.routeLeg < L.length - 1) { const g = onLeg(L[this.routeLeg - 1], L[this.routeLeg], s); if (g.along < g.len - 1.5) break; this.routeLeg++; }
        const g = onLeg(L[this.routeLeg - 1], L[this.routeLeg], s); trk = g.course + clamp(-g.right * 25, -45, 45) + (this.fmsError ?? 0);
      }
      bankT = trk !== undefined ? clamp(wrap(trk - s.trk) * 1.2, -25, 25) : a.hdg ? clamp(wrap(this.d.heading - this.hdg) * 1.2, -25, 25) : 0;
      if ((a.vs || a.flc) && Math.abs(this.alt - this.d.altitude) < Math.max(60, Math.abs(s.vs) / 8)) { a.vs = a.flc = 0; a.alt = 2; this.hold = this.d.altitude; }
      const vsT = a.gs === 2 ? -Math.tan((this.slope ?? 3) * Math.PI / 180) * s.gs * 101.27 - this.gsDef * -250 * 1 : a.alt ? clamp((this.hold - this.alt) * 5, -1200, 1200) : a.vs ? this.d.vs : null;
      this.pc ??= s.pitch;
      if (vsT !== null) this.pc += clamp((vsT - s.vs) * 0.0015, -1.5, 1.5) * dt;
      else if (a.flc) this.pc += clamp((s.ias - this.d.speed) * 0.08 + (s.ias - (this.li ?? s.ias)) / dt * 0.5, -1.5, 1.5) * dt;   // pulls as hard as it takes
      this.pc = clamp(this.pc, -8, a.flc ? 32 : 18); pitchT = this.pc; this.li = s.ias;
    } else this.pc = null;
    if (a.at === 2 && a.flc) this.thr = 0.92, this.ati = null;
    else if (a.at) this.thr = clamp((this.ati ??= this.thr) + ((this.stuckWindow ?? this.d.speed) - s.ias) * 0.05 , 0, 0.95), this.ati = clamp(this.ati + ((this.stuckWindow ?? this.d.speed) - s.ias) * 0.004 * dt, 0, 0.95); else this.ati = null;
    // attitude: the stick commands a rate that builds up over a third of a second
    const lag = 1 - Math.exp(-dt / (this.lagS ?? 0.35)), eff = clamp(s.ias / 110, 0, 1.2);
    const qT = apOn ? clamp((pitchT - this.pitch) * 1.2, -3, 3) : (this.h.pitch ?? 0) * 9 * eff * (this.elevator ?? 1);
    const pT = apOn ? clamp((bankT - this.roll) * 0.9, -7, 7) : (this.h.roll ?? 0) * 18 * eff * (this.aileron ?? 1);
    this.q += (qT - this.q) * lag; this.pr += (pT - this.pr) * lag;
    this.pitch += this.q * dt; this.roll += this.pr * dt;
    if (s.onGround) { this.roll *= 0.9; this.pitch = Math.max(0, this.pitch); if (this.ias() < 90) this.pitch = Math.max(0, this.pitch - 2 * dt); }
    // forces
    const fl = this.p.flaps[this.flapsLabel] ?? 0, V = Math.max(this.v, 1), rho = 1.225 * this.sigma(), S = 125 * this.scale;
    const alpha = clamp(this.pitch - this.gamma * 180 / Math.PI, -5, 15);
    // near the ground the wing carries more: the air cushion that makes a flare float
    const cushion = 1 + (this.cushion ?? 0) * Math.max(0, 1 - s.ra / 60) ** 2;
    const CL = (0.15 + 0.095 * alpha + fl * 1.15 * (fl < 0.7 ? 1.2 : 1)) * cushion, CD = 0.02 + 0.042 * CL * CL + fl * 0.045 + (this.gear ? 0.018 : 0) + this.sb * 0.035;
    const Q = 0.5 * rho * V * V * S, L = Q * CL, D = Q * CD;
    const tgt = 22 + 78 * this.thr;
    this.n1 = this.n1.map((n, i) => n + clamp(tgt - n, -9 * dt, 9 * dt) * (this.badEngine === i ? 0 : 1));
    const T = 200000 * this.scale * this.n1.reduce((x, n) => x + (Math.max(0, n - 20) / 80) ** 1.8 / 2, 0) * this.sigma() ** 0.75 * (1 - 0.25 * Math.min(1, V / 250));
    const W = this.m * G;
    if (s.onGround && L * Math.cos(this.gamma) < W) {
      this.gamma = 0; this.chi = null;
      const brake = (this.h.brake ?? 0) * 3.2 * (this.bite ?? 1) + this.rev * 1.2 + 0.15;
      const F = this.rev ? 0 : T * (s.gs < 60 ? 0.6 : 1); this.v = Math.max(0, this.v + ((F - D) / this.m - (this.thr > 0.35 && !this.rev ? 0.15 : brake)) * dt);
      // the tail turns the nose into a crosswind
      const h0 = this.hdg * Math.PI / 180, cross = this.wind.e * Math.cos(h0) - this.wind.n * Math.sin(h0), vane = this.v > 8 ? 0.045 * cross : 0;
      this.r += (((this.h.yaw ?? 0) - vane) * 14 * clamp(s.gs / 60, 0.3, 1) - this.r) * lag; this.hdg = (this.hdg + this.r * dt + 360) % 360;
      // slow enough, the nosewheel steers it like a bicycle; its reach shrinks with speed
      if (s.gs < 45) {
        const w = clamp((this.h.yaw ?? 0), -1, 1) * (this.fullReach ? 78 : clamp(78 - s.gs * 1.6, 7, 78)) * (this.tiller ?? 1);
        this.wheel = (this.wheel ?? 0) + clamp(w - (this.wheel ?? 0), -25 * dt, 25 * dt);
        this.r = this.v / 15.4 * Math.tan(this.wheel * Math.PI / 180) * 180 / Math.PI;
      }
      if (this.v > 1) { const c = this.gsVec(); this.track = Math.atan2(c.e, c.n); }
    } else {
      const roll = this.roll * Math.PI / 180;
      this.gamma += ((L * Math.cos(roll) + T * Math.sin(alpha * Math.PI / 180) - W * Math.cos(this.gamma)) / (this.m * V)) * dt;
      this.v += ((T - D) / this.m - G * Math.sin(this.gamma)) * dt;
      // Bank turns the path. In a sideslip the fuselage pushes it round slowly,
      // and the tail swings the nose back unless the rudder holds it.
      this.chi ??= this.hdg;
      const turn = L * Math.sin(roll) / (this.m * V) * 180 / Math.PI, slip = wrap(this.hdg - this.chi);
      this.chi = (this.chi + (turn + 0.12 * slip) * dt + 360) % 360;
      this.r = turn + (this.h.yaw ?? 0) * 8 - 0.7 * slip;
      this.hdg = (this.hdg + this.r * dt + 360) % 360;
      this.maxIas = Math.max(this.maxIas, s.ias); if (s.ra > 50) this.minAir = Math.min(this.minAir, s.ias);
      const lim = this.p.speeds.vfe[this.flapsLabel]; if (lim && s.ias > lim + 5) this.flapOver ??= `${this.flapsLabel} at ${Math.round(s.ias)}`;
    }
    const wasAir = !s.onGround;
    const g = s.onGround && this.alt <= this.elevFt ? { n: this.v * Math.cos(this.hdg * Math.PI / 180), e: this.v * Math.sin(this.hdg * Math.PI / 180) } : this.gsVec();
    this.lat += g.n * dt / 111195; this.lon += g.e * dt / (111195 * Math.cos(this.lat * Math.PI / 180));
    this.alt += this.v * Math.sin(this.gamma) * dt / FT;
    if (this.alt <= this.elevFt + 0.01) { if (wasAir) { this.tdVs = this.vs(); this.tdIas = s.ias; } this.alt = this.elevFt; this.gamma = Math.max(0, this.gamma); }
  }
}

const runway = (id, lat, lon, course, nm = 1.6) => { const e = { id, lat, lon, displacedM: 0 }; return { ...e, far: offsetNm(e, course, nm) }; };

// Flies a whole trip and returns what happened.
function fly({ glideDeg, arrNm = 1.6, id = 'b738', depCourse = 119, arrCourse = 160, legsNm = 200, routeBrg = 180, massKg, cruiseFt = 33000, ils = true, wind, broken, setup, each, maxMin = 90 } = {}) {
  const p = profile(id); massKg ??= id === 'a333' ? 190000 : 64000;
  const dep = runway('12', -5.76, -35.38, depCourse, 1.9);
  const far = offsetNm(dep, routeBrg, legsNm);
  const arr = runway('16', far.lat, far.lon, arrCourse, arrNm);
  const mid = f => ({ ...offsetNm(offsetNm(dep, routeBrg, legsNm * f), routeBrg + 90, f === 0.5 ? 8 : 0), ident: `FIX${Math.round(f * 100)}`, kind: 'fix' });
  const plan = { from: 'SBSG', to: 'SBXX', cruiseFt, waypoints: [{ ident: 'SBSG', ...dep }, mid(0.2), mid(0.5), mid(0.75), { ident: 'SBXX', ...arr }] };
  const jet = new FakeJet({ p, dep, arr, elevFt: 200, massKg, wind, broken });
  jet.fmsLegs = plan.waypoints;
  const flight = new JetFlight({ profile: p, plan, dep, arr, arrElevFt: 200, crew: jet.crew(), massKg, ils: ils ? { ident: 'ITST', freq: 11030, hasGlideslope: true, glideDeg } : null });
  setup?.(jet, flight);
  const dt = 0.05; let maxAlt = 0, n = 0;
  while (flight.phase !== 'done' && jet.t < maxMin * 60) {
    // new readings ten times a second, like X-Plane's
    if (n++ % 2 === 0) flight.step(jet.state(), 2 * dt);
    jet.step(dt, flight); each?.(jet, flight);
    maxAlt = Math.max(maxAlt, jet.alt);
    if (process.env.TRACE && (flight.phase === 'landing' && Math.round(jet.t / dt) % 10 === 0 || Math.round(jet.t / dt) % (20 * Number(process.env.TRACE)) === 0)) { const s = jet.state(); jet.log.push(`   ${jet.t.toFixed(0)} ${flight.phase} alt ${s.alt | 0} ias ${s.ias | 0}/${jet.d.speed} vs ${s.vs | 0} pit ${s.pitch.toFixed(1)} rol ${s.roll | 0} trk ${s.trk | 0} thr ${jet.thr.toFixed(2)} nm ${flight.distanceToGo(s).toFixed(1)} f${jet.flapsLabel} ${Object.entries(jet.ap).filter(e => e[1]).join(' ')} path ${flight.pathFt(flight.distanceToGo(s)) | 0}`); }
  }
  if (process.env.TRACE) console.log(jet.log.join('\n'), jet.tdVs, jet.tdIas, flight.touchdownOffM, jet.maxIas, jet.minAir);
  return { jet, flight, arr, maxAlt, text: jet.log.join('\n') };
}

function goodLanding({ jet, flight, arr, text }) {
  assert.equal(flight.phase, 'done', text);
  assert.ok(jet.tdVs < 0 && jet.tdVs > -420, `touchdown ${jet.tdVs} fpm\n${text}`);
  const end = onLeg(arr, arr.far, jet);
  assert.ok(end.along > 0 && end.along < end.len, `stopped ${end.along} nm along`);
  assert.ok(Math.abs(end.right) * 1852 < 12, `stopped ${end.right * 1852} m off the centreline`);
  assert.ok(Math.abs(flight.touchdownOffM) < 15, `touched ${flight.touchdownOffM} m off`);
  assert.equal(jet.flapOver, null);
  assert.ok(jet.maxIas < 335, `max ${jet.maxIas} kt`);
  assert.ok(jet.minAir > flight.vapp - 12, `min ${jet.minAir} kt, vapp ${flight.vapp}`);
}

for (const id of ['b738', 'zibo738', 'a333']) {
  test(`${id}: takeoff, LNAV, cruise, ILS, autopilot off at 100 ft, landing`, () => {
    const r = fly({ id });
    goodLanding(r);
    assert.ok(Math.abs(r.maxAlt - 33000) < 300, `max ${r.maxAlt}`);
    for (const line of ['V1.', 'Rotate.', 'Positive rate, gear up.', 'Autopilot has it.', 'LNAV', 'Level 33,000', 'Top of descent', 'Localizer captured', 'Glideslope captured', '500, stable', '100. Autopilot off']) assert.ok(r.text.includes(line), `${line}\n${r.text}`);
  });
  test(`${id}: 20 kt crosswind`, () => goodLanding(fly({ id, wind: { n: -3, e: -10 } })));
  test(`${id}: arrives from the far side and flies a downwind and base`, () => {
    const r = fly({ id, arrCourse: 340 });
    goodLanding(r);
    assert.ok(r.text.includes('Next DOWNWIND'));
  });
}

test('the flare still works with a heavy, slow elevator', () => {
  for (const cushion of [0, 0.1, 0.2]) for (const [elevator, lagS] of [[0.5, 0.35], [1, 0.7], [0.4, 0.6], [1.6, 0.3], [2.5, 0.35], [2, 0.6]]) {
    let was, shake = 0, worst = 0;
    const r = fly({ each: (jet, f) => {
      if (f.phase !== 'landing') return;
      Object.assign(jet, { elevator, lagS, cushion });
      if (f.flaring && !jet.state().onGround) jet.balloon = Math.max(jet.balloon ?? 0, jet.vs());
      const y = jet.h.pitch;
      if (was !== undefined && y !== was) { shake += Math.abs(y - was); worst = Math.max(worst, Math.abs(y - was)); }
      was = y;
    } });
    if (process.env.FLARE) console.log({ elevator, lagS, fpm: r.jet.tdVs, shake, worst });
    assert.ok(worst < 0.15, `yoke jumped ${worst}`);
    assert.ok(r.jet.balloon < 120, `climbed again at ${r.jet.balloon} fpm`);
    assert.ok(jetVs(r) < (elevator < 0.5 ? 340 : 290), `elevator ${elevator}, lag ${lagS}: ${jetVs(r)} fpm`);
  }
});
const jetVs = r => Math.abs(r.jet.tdVs);

// A made-up airport: runway 16, a fast exit and a square one, an apron taxiway
// and stands on its far side.
function airport(rw) {
  const course = bearingDeg(rw, rw.far), at = (along, right) => offsetNm(offsetNm(rw, course, along / 1852), course + 90, right / 1852);
  const row = p => `${p.lat.toFixed(8)} ${p.lon.toFixed(8)}`, stand = (al, name, size, rest = 'jets') => `1300 ${row(at(al, 260))} ${((course + 90) % 360).toFixed(1)} gate ${rest} ${name}\n1301 ${size} airline`;
  return parseTaxi(`1201 ${row(at(0, 0))} both 0
1201 ${row(at(900, 0))} both 1
1201 ${row(at(1900, 0))} both 2
1201 ${row(at(2600, 0))} both 3
1201 ${row(at(2050, 90))} both 4
1201 ${row(at(2200, 160))} both 5
1201 ${row(at(2600, 160))} both 6
1201 ${row(at(900, 160))} both 7
1202 0 1 twoway runway 16/34
1202 1 2 twoway runway 16/34
1202 2 3 twoway runway 16/34
1202 1 7 twoway taxiway_C A
1202 2 4 twoway taxiway_E B
1202 4 5 twoway taxiway_E B
1202 3 6 twoway taxiway_E C
1202 7 5 twoway taxiway_E M
1202 5 6 twoway taxiway_E M
${stand(2300, 'Gate 1', 'E', 'heavy|jets')}
${stand(2380, 'Gate 2', 'C')}
${stand(2460, 'Gate 3', 'B')}`.split('\n'));
}

for (const [name, opts, change] of [
  ['parks at the handiest gate that fits', {}, {}], ['a named gate', { stand: 'Gate 1' }, {}],
  ['with weak nosewheel steering', {}, { tiller: 0.6 }], ['with sharp nosewheel steering', {}, { tiller: 1.3 }], ['at 15 kt at most', { taxiKt: 15 }, {}], ['with fierce brakes', {}, { bite: 5 }], ['with weak brakes', {}, { bite: 0.8 }], ['with a nosewheel that keeps its full reach at speed', { id: 'zibo738' }, { fullReach: true }], ['an A330', { id: 'a333' }, {}],
]) test(`taxi in: ${name}`, () => {
  let fastTaxi = 0, maxOff = 0, maxTurnKt = 0, hardest = 0, hardestTaxi = 0, joinedAt, last = [];
  const { id, stand } = opts;
  const r = fly({ id, legsNm: 85, cruiseFt: 12000, setup: (jet, f) => { f.airport = airport(f.arr); f.standName = stand ?? null; f.taxiKt = opts.taxiKt; Object.assign(jet, change); },
    each: (jet, f) => {
      // slowdown over half a second, m/s²
      last.push(jet.v); if (last.length > 10) last.shift();
      const slow = (last[0] - jet.v) / (last.length * 0.05);
      if (f.phase === 'rollout' && jet.state().gs < 110) hardest = Math.max(hardest, slow);
      if (f.phase === 'taxi') { if (f.pilot.last?.left < f.pilot.path.at(-1).s - 150) fastTaxi = Math.max(fastTaxi, jet.state().gs); if (f.pilot.last) joinedAt ??= jet.state().gs - f.pilot.last.limit; hardestTaxi = Math.max(hardestTaxi, slow); maxOff = Math.max(maxOff, Math.abs(f.pilot.last?.off ?? 0)); if (Math.abs(jet.r) > 4) maxTurnKt = Math.max(maxTurnKt, jet.state().gs); } } });
  assert.equal(r.flight.phase, 'done', r.text);
  assert.ok(r.jet.isParked, r.text);
  const s = r.flight.route.stand;
  assert.equal(s.name, stand ?? (id === 'a333' ? 'Gate 1' : 'Gate 2'));
  // the nosewheel belongs on the mark, not the middle of the aircraft
  const f = r.flight.route.frame, me = f.xy(r.jet), h = r.jet.hdg * Math.PI / 180, nose = r.flight.noseM;
  const miss = Math.hypot(me.x + Math.sin(h) * nose - s.x, me.y + Math.cos(h) * nose - s.y);
  assert.ok(nose > 10);
  if (process.env.TAXI) console.log(name, { joinedAt, along: (me.x - s.x) * Math.sin(h) + (me.y - s.y) * Math.cos(h) + nose, hardest, hardestTaxi, miss, maxOff, maxTurnKt, hdg: wrap(r.jet.hdg - s.heading), t: r.jet.t }, r.text.split('\n').slice(-12).join('\n'));
  assert.ok(hardest < 3, `braked at ${hardest} m/s² on the runway`);
  assert.ok(hardestTaxi < 1.5, `braked at ${hardestTaxi} m/s² while taxiing`);
  assert.ok(miss < 3, `${miss} m from the stand`);
  assert.ok(Math.abs(wrap(r.jet.hdg - s.heading)) < 6, `heading ${r.jet.hdg}, stand ${s.heading}`);
  assert.ok(joinedAt < 6, `started to taxi ${joinedAt} kt too fast`);
  assert.ok(maxOff < 6, `${maxOff} m off the line`);
  if (opts.taxiKt) assert.ok(fastTaxi < opts.taxiKt + 2, `taxied at ${fastTaxi} kt`);
  assert.ok(maxTurnKt < 16, `turned at ${maxTurnKt} kt`);
});

test('taxi in: another gate when one is taken, and waits for traffic on the line', () => {
  let gate, blocker, held = 0;
  const r = fly({ legsNm: 85, cruiseFt: 12000, setup: (jet, f) => {
    f.airport = airport(f.arr); gate = f.airport.stands.find(x => x.name === 'Gate 2');
    const state = jet.state.bind(jet); jet.state = () => ({ ...state(), traffic: [gate, ...(blocker ? [blocker] : [])] });
  }, each: (jet, f) => {
    if (f.phase !== 'taxi' || held > 30) { blocker = null; return; }
    const q = f.pilot.path.find(x => x.s > f.pilot.path.at(-1).s - 200);
    blocker ??= f.route.frame.ll(q); if (f.waiting) { held += 0.05; assert.ok(jet.state().gs < 20); }
  } });
  assert.ok(r.jet.isParked, r.text);
  assert.equal(r.flight.route.stand.name, 'Gate 1');
  assert.ok(r.text.includes('Traffic ahead, holding.') && r.text.includes('Traffic is clear'), r.text);
});

test('a crosswind does not carry it off the centreline, in the air or on the runway', () => {
  for (const wind of [{ n: -3, e: -10 }, { n: 2, e: 6 }]) {
    let max = 0;
    const r = fly({ id: 'zibo738', legsNm: 85, cruiseFt: 12000, wind, each: (jet, f) => { if (f.phase === 'rollout') max = Math.max(max, Math.abs(onLeg(jet.arr, jet.arr.far, jet).right * 1852)); } });
    goodLanding(r);
    assert.ok(Math.abs(r.flight.touchdownOffM) <= 5, `touched ${r.flight.touchdownOffM} m off`);
    assert.ok(max < 7, `${max} m off in the rollout`);
  }
});

test('taxi routes keep to wide enough taxiways and say why when there is none', () => {
  const rw = runway('16', -8, -35, 160), a = airport(rw), mid = offsetNm(rw, 160, 0.1);
  const noB = { ...a, edges: a.edges.filter(e => !(e.a === '2' && e.b === '4') && e.b !== '6') };
  assert.match(planTaxi(noB, { runway: rw, position: mid, speedKt: 60, size: 'E' }).reason, /no exit ahead/);
  assert.equal(planTaxi(noB, { runway: rw, position: mid, speedKt: 60, size: 'C' }).names[0], 'A');
  assert.match(planTaxi(a, { runway: rw, position: offsetNm(rw, 160, 1.5), speedKt: 60, size: 'C' }).reason, /no exit ahead/);
  assert.match(planTaxi({ nodes: [], edges: [], stands: [] }, { runway: rw, position: mid }).reason, /no taxi routes/);
});

test('without a taxi route it stops on the runway', () => {
  const r = fly({ setup: (jet, f) => { f.airport = { nodes: [], edges: [], stands: [] }; } });
  assert.ok(r.text.includes('Stopped on runway 16'), r.text);
  goodLanding(r);
});

test('the shutdown checklist skips switches already set and reports a stuck one', async () => {
  const p = profile('b738'), pos = { 'laminar/B738/toggle_switch/taxi_light_brightness_pos': 1, 'laminar/B738/engine/slider/condition_lever1_target': 1 }, sent = [];
  const x = { values: new Map(), set() {}, command: async c => { sent.push(c); if (c.endsWith('brightness_pos_up')) pos['laminar/B738/toggle_switch/taxi_light_brightness_pos']--; }, get: async n => pos[n] ?? (n.endsWith('battery_on') ? [0, 0] : n.endsWith('N1_percent') ? [3, 3] : 0) };
  const done = await new Systems(x, p, { pauseMs: 0, say: () => {} }).runChecklist('parking');
  assert.equal(sent.filter(c => c.endsWith('brightness_pos_up')).length, 1);
  assert.equal(done.find(d => d.say.startsWith('Engine 1')).result, 'unable');
  assert.equal(done.find(d => d.say.startsWith('Engine 2')).result, 'checked');
  assert.ok(!sent.includes('sim/electrical/battery_1_off'));
});

test('the heading knob is not turned all the time', () => {
  let turns = 0, last, hdgSeconds = 0;
  const r = fly({ wind: { n: -3, e: -10 }, each: jet => { if (jet.ap.hdg) { hdgSeconds += 0.05; if (jet.d.heading !== last) turns++; last = jet.d.heading; } } });
  goodLanding(r);
  assert.ok(turns / hdgSeconds < 0.2, `${turns} turns in ${Math.round(hdgSeconds)} s`);
});

test('a short hop at a low cruise works too', () => goodLanding(fly({ legsNm: 85, cruiseFt: 12000 })));
test('a runway without an ILS is flown on our own 3 degree path', () => goodLanding(fly({ ils: false })));

test('a glideslope that never captures is flown in vertical speed', () => {
  const r = fly({ setup: jet => { jet.deadGs = true; } });
  assert.ok(r.text.includes('No glideslope'), r.text);
  goodLanding(r);
});

test('an unstable approach goes around once and lands from the second try', () => {
  const r = fly({ each: (jet, f) => { if (!f.goArounds && f.phase === 'approach' && jet.alt < 900) jet.v += 0.07; } });
  assert.match(r.text, /Going around: \d+ knots fast/);
  goodLanding(r);
});

test('a flight computer that flies the wrong way is caught and replaced by heading mode', () => {
  const r = fly({ setup: jet => { jet.fmsError = 70; } });
  assert.ok(r.text.includes('LNAV is not following our route'), r.text);
  goodLanding(r);
});

test('takes over a flight that is already in the air', () => {
  const r = fly({ setup: (jet, f) => {
    const [a, b] = [jet.fmsLegs[1], jet.fmsLegs[2]];
    Object.assign(jet, offsetNm(a, bearingDeg(a, b), 10), { alt: 20000, v: 190, hdg: bearingDeg(a, b), pitch: 3, gear: false, flapsLabel: '0', routeLeg: 2, n1: [80, 80], thr: 0.8 });
    f.resumeAt(jet.state());
  } });
  assert.ok(r.text.includes('next FIX50, climb'), r.text);
  goodLanding(r);
});

for (const [name, below] of [['on the glideslope', 0], ['below it', 500], ['above it', -250], ['far below it, slow, engines at idle', 1550]]) test(`landing practice: starts 12 miles out ${name}`, () => {
  const r = fly({ id: 'zibo738', setup: (jet, f) => {
    const c = bearingDeg(jet.arr, jet.arr.far);
    Object.assign(jet, offsetNm(jet.arr, c + 180, 12), { alt: 200 + 12 * 318 - below, v: 88, hdg: c, pitch: 3, gear: false, flapsLabel: '0', n1: below > 1000 ? [22, 22] : [55, 55], thr: 0.45 }, below > 1000 ? { v: 76 } : {});
    f.resumeAt(jet.state());
  } });
  goodLanding(r);
  assert.ok(r.text.includes('Glideslope captured'), r.text);
  assert.ok(r.text.includes('500, stable'), r.text);
});

test('a descent dial that runs away far from the runway ends in a pull-up, not in the ground', () => {
  let lowest = 9999;
  const r = fly({ id: 'zibo738', setup: (jet, f) => {
    const c = bearingDeg(jet.arr, jet.arr.far);
    Object.assign(jet, offsetNm(jet.arr, c + 180, 12), { alt: 2500, v: 88, hdg: c, pitch: 3, gear: false, flapsLabel: '0', n1: [55, 55], thr: 0.45 });
    f.resumeAt(jet.state());
  }, each: (jet, f) => {
    if (!f.goArounds && f.phase === 'approach') jet.d.vs = -2000;
    if (f.distanceToGo(jet.state()) > 4) lowest = Math.min(lowest, jet.alt - 200);
  } });
  assert.match(r.text, /Pulling up/);
  assert.ok(lowest > 500, `came down to ${lowest} ft\n${r.text}`);
  assert.equal(r.flight.goArounds, 1);
  goodLanding(r);
});

test('the approach speed follows the real weight, not the planned one', () => {
  const r = fly({ id: 'zibo738', legsNm: 85, cruiseFt: 12000, massKg: 64000, setup: (jet, f) => {
    f.vapp += 12; const state = jet.state.bind(jet); jet.state = () => ({ ...state(), massKg: 64000 });
  } });
  assert.equal(r.flight.vapp, profile('zibo738').speeds.vref(64000) + 5);
  goodLanding(r);
});

test('practice at an airport without a plan: straight in, set up and on speed by 1,000 feet', () => {
  let at1000;
  const r = fly({ id: 'zibo738', setup: (jet, f) => {
    const c = bearingDeg(jet.arr, jet.arr.far), start = { ...offsetNm(jet.arr, c + 180, 40) };
    Object.assign(f, new JetFlight({ profile: f.p, plan: { ...f.plan, cruiseFt: 10000, waypoints: [start, { ident: 'X', ...jet.arr }] }, dep: { ...start, id: '16', far: jet.arr }, arr: jet.arr, arrElevFt: 200, crew: jet.crew(), massKg: 64000, ils: f.ils }));
    Object.assign(jet, offsetNm(jet.arr, c + 180, 12), { alt: 200 + 12 * 318 - 1500, v: 76, hdg: c, pitch: 3, gear: false, flapsLabel: '0', n1: [22, 22], thr: 0.45 });
    f.resumeAt(jet.state());
  }, each: (jet, f) => { const s = jet.state(); if (f.phase === 'approach' && s.ra < 1000) at1000 ??= { over: s.ias - f.vapp, gear: jet.gear, flaps: jet.flapsLabel }; } });
  goodLanding(r);
  assert.ok(at1000.over < 8 && at1000.gear && at1000.flaps === '30', JSON.stringify(at1000));
});

for (const massKg of [50000, 64000]) test(`a circuit at ${massKg / 1000} t: takes off, flies around at 3,000 feet and lands on the same runway`, () => {
  let steepest = 0, lost = 0, fastest = 0;
  const at = (jet, f) => { const same = { ...jet.dep, id: '12' }; jet.arr = same; Object.assign(f, new JetFlight({ profile: f.p, plan: { ...f.plan, circuit: true, cruiseFt: 3200, waypoints: [{ ident: 'X', ...same }, { ident: 'X', ...same }] }, dep: same, arr: same, arrElevFt: 200, crew: jet.crew(), massKg, ils: f.ils })); jet.scale = 1; };
  const r = fly({ id: 'zibo738', massKg, setup: at, each: (jet, f) => {
    if (!['takeoff', 'initial', 'climb'].includes(f.phase)) return;
    const ias = jet.ias(); steepest = Math.max(steepest, jet.pitch); fastest = Math.max(fastest, ias); if (jet.alt > 300) lost = Math.max(lost, fastest - ias);
  } });
  if (process.env.CLIMB) console.log({ massKg, steepest, lost, fastest });
  assert.ok(steepest < 20, `nose ${steepest} degrees up`);
  assert.ok(lost < 10, `lost ${lost} kt in the climb`);
  goodLanding({ ...r, arr: r.jet.dep });
  assert.ok(r.maxAlt < 3600, `climbed to ${r.maxAlt} ft`);
  assert.equal(r.flight.goArounds, 0);
  assert.ok(r.text.includes('Next CROSSWIND.') && r.text.includes('500, stable'), r.text);
});

test('an autothrottle that holds the wrong speed is switched off', () => {
  const r = fly({ id: 'zibo738', legsNm: 85, cruiseFt: 12000, each: (jet, f) => { if (f.phase === 'approach') jet.stuckWindow = 122; } });
  assert.match(r.text, /Autothrottle off, I have the thrust/);
  goodLanding(r);
});

test('a dead LNAV or level change button does not end the flight', () => goodLanding(fly({ broken: ['gpss', 'flc'] })));

test('uneven engines before V1 stop the takeoff', () => {
  const r = fly({ maxMin: 5, each: jet => { if (jet.ias() > 70) jet.badEngine = 0, jet.n1[0] = Math.max(0, jet.n1[0] - 2); } });
  assert.ok(r.text.includes('Reject'), r.text);
  assert.equal(r.flight.phase, 'done');
  assert.equal(r.jet.alt, 200);
});

test('Mach converts to the airspeed a pilot sees', () => {
  assert.ok(Math.abs(machToKts(0.78, 35000) - 266) < 4, machToKts(0.78, 35000));
  assert.ok(Math.abs(machToKts(1, 0) - 661) < 2);
});

test('localizer rows give frequency and both courses', async () => {
  const row = ' 4 -7.15583300 -34.95055600 217 11030 18 ' + (182 * 360 + 160.5) + ' IJPA SBJP SB 16 ILS-cat-I';
  const r = parseLocalizerRow(row);
  assert.deepEqual([r.freq, r.courseMag, r.ident, r.airport, r.runway, r.hasGlideslope], [11030, 182, 'IJPA', 'SBJP', '16', true]);
  assert.ok(Math.abs(r.courseTrue - 160.5) < 1e-6);
  const dir = mkdtempSync(join(tmpdir(), 'xp-'));
  mkdirSync(join(dir, 'Custom Data'));
  writeFileSync(join(dir, 'Custom Data', 'earth_nav.dat'), `I\n1200 Version\n${row}\n99\n`);
  assert.equal((await findIls(dir, 'SBJP', '16')).ident, 'IJPA');
  writeFileSync(join(dir, 'Custom Data', 'earth_nav.dat'), `I\n1200 Version\n${row}\n 6 -7.14 -34.95 217 11030 10 350160.500 IJPA SBJP SB 16 GS\n99\n`);
  assert.equal((await findIls(dir, 'SBJP', '16')).glideDeg, 3.5);
  assert.equal(await findIls(dir, 'SBJP', '34'), null);
});

// A CDU with just enough pages to load a route, both ways.
class FakeCdu {
  constructor(list) { this.list = list; this.page = 'FPLN'; this.pad = ''; this.route = ''; this.crz = ''; this.messages = []; }
  lines() {
    const L = Array(16).fill(''), two = (a, b) => a.padEnd(24 - b.length) + b;
    if (this.page === 'INDEX') L[4] = '<ROUTE MENU'.padEnd(24);
    if (this.page === 'MENU') L[2] = two('', 'CO ROUTE LIST>');
    if (this.page === 'LIST') this.list.slice(0, 5).forEach((n, i) => { L[2 + i * 2] = n; });
    if (this.page === 'FPLN') { L[1] = two(' ORIGIN', 'DEST'); L[2] = two(this.route.slice(0, 4), this.route.slice(4)); L[3] = ' CO ROUTE'; }
    if (this.page === 'CRZ') { L[1] = ' CRZ ALT'; L[2] = this.crz; }
    L[13] = `[${(this.messages[0] ?? this.pad).padEnd(22)}]`;
    return L;
  }
  async get(name) { return Buffer.from(this.lines()[Number(name.match(/line(\d+)$/)[1])] + '\0').toString('base64'); }
  async command(c) {
    const k = c.replace('sim/FMS/', '');
    if (k === 'index') this.page = 'INDEX';
    else if (k === 'fpln') this.page = 'FPLN';
    else if (k === 'crz') this.page = 'CRZ';
    else if (k === 'key_clear') { if (this.messages.length) this.messages.shift(); else this.pad = this.pad.slice(0, -1); }
    else if (/^key_[A-Z0-9]$/.test(k)) { if (!this.messages.length) this.pad += k.at(-1); }
    else if (this.page === 'INDEX' && k === 'ls_2l') this.page = 'MENU';
    else if (this.page === 'MENU' && k === 'ls_1r') this.page = 'LIST';
    else if (this.page === 'LIST' && /^ls_\dl$/.test(k)) this.route = this.list[Number(k[3]) - 1] ?? '';
    else if (this.page === 'FPLN' && k === 'ls_2l') { this.route = this.pad; this.pad = ''; }
    else if (this.page === 'CRZ' && k === 'ls_1l') { this.crz = `FL${this.pad}`; this.pad = ''; }
  }
}

test('the flight computer loads the route from its list, or by name, and the cruise level', async () => {
  const plan = { from: 'SBSG', to: 'SBGR' };
  const cdu = new FakeCdu(['KSEAKPDX', 'SBSGSBGR']), f = new Fmc(cdu, 'boeing', { gapMs: 0 });
  const r = await f.loadRoute(plan);
  assert.equal(r.ok, true, JSON.stringify(r));
  cdu.messages = ['NAV DATA OUT OF DATE', 'INVALID ENTRY'];
  assert.equal(await f.setCruise(35000), true);
  const typed = await new Fmc(new FakeCdu([]), 'boeing', { gapMs: 0 }).loadRoute(plan);
  assert.equal(typed.ok, true, JSON.stringify(typed));
  assert.match(typed.steps.join(), /typed/);
  const bad = await new Fmc(new FakeCdu([]), 'airbus', { gapMs: 0 }).loadRoute(plan);
  assert.equal(bad.ok, false);
  assert.ok(bad.screen);
  // the Zibo's: other key names, and a screen in layers
  const names = { init_ref: 'index', rte: 'fpln', clr: 'key_clear', next_page: 'next' };
  const inner = new FakeCdu([]);
  const zibo = {
    command: async c => { const k = c.replace('laminar/B738/button/fmc1_', ''); await inner.command('sim/FMS/' + (names[k] ?? (/^\d[LR]$/.test(k) ? `ls_${k.toLowerCase()}` : k.length === 1 ? `key_${k}` : k))); },
    get: async n => {
      const L = inner.lines(), k = n.replace('laminar/B738/fmc1/Line', ''), m = k.match(/^0(\d)_(X|L)$/);
      return Buffer.from(k === '_entry' ? L[13].slice(1, -1) : m ? (m[1] === '0' ? L[0] : L[m[1] * 2 - (m[2] === 'X' ? 1 : 0)]) : '').toString('base64');
    },
  };
  const z = await new Fmc(zibo, 'zibo', { gapMs: 0 }).loadRoute(plan);
  assert.equal(z.ok, true, JSON.stringify(z));
  assert.equal(overlay(['AB  ', '  CD']).trim(), 'ABCD');
  assert.equal(lineKey(['', '', '', '', '               CO ROUTE>'], /CO ROUTE/), 'ls_2r');
  assert.deepEqual(typeKeys('A/1'), ['key_A', 'key_slash', 'key_1']);
});

test('arrival points turn a head-on arrival into a short final', () => {
  const td = { lat: 0, lon: 0 };
  assert.deepEqual(arrivalPoints({ lat: 1, lon: 0 }, td, 180).map(p => p.ident), ['FINAL']);
  assert.deepEqual(arrivalPoints({ lat: -1, lon: 0 }, td, 180).map(p => p.ident), ['DOWNWIND', 'BASE', 'FINAL']);
});

test('a downloaded SimBrief XML gives the same plan as its JSON', async () => {
  const { parseOfpXml, ofpToPlan } = await import('../src/crew/simbrief.js');
  const fix = (i, la, lo, sid) => `<fix><ident>${i}</ident><type>wpt</type><pos_lat>${la}</pos_lat><pos_long>${lo}</pos_long><altitude_feet>35000</altitude_feet><is_sid_star>${sid}</is_sid_star></fix>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<OFP><params><units>kgs</units><time_generated>1767000000</time_generated></params>
    <general><initial_altitude>35000</initial_altitude><route>AAA &amp; BBB</route><stepclimb_string/></general>
    <origin><icao_code>CYYZ</icao_code><pos_lat>43.67</pos_lat><pos_long>-79.63</pos_long><elevation>569</elevation><plan_rwy>05</plan_rwy></origin>
    <destination><icao_code>CYHZ</icao_code><pos_lat>44.88</pos_lat><pos_long>-63.5</pos_long><elevation>477</elevation><plan_rwy>23</plan_rwy></destination>
    <navlog>${fix('AAA', 44, -78, 1)}${fix('BBB', 45, -70, 0)}</navlog><fuel><plan_ramp>7492</plan_ramp></fuel><weights><payload>19300</payload></weights><atc><callsign>FLE654</callsign></atc><text><plan_html><![CDATA[<div>x</div>]]></plan_html></text></OFP>`;
  const plan = ofpToPlan(parseOfpXml(xml));
  assert.deepEqual([plan.from, plan.to, plan.depRunway.id, plan.arrRunway.id, plan.cruiseFt, plan.fuelKg.ramp, plan.payloadKg, plan.route, plan.callsign], ['CYYZ', 'CYHZ', '05', '23', 35000, 7492, 19300, 'AAA & BBB', 'FLE654']);
  assert.deepEqual(plan.waypoints.map(w => [w.ident, !!w.sidStar]), [['CYYZ', false], ['AAA', true], ['BBB', false], ['CYHZ', false]]);
  assert.throws(() => parseOfpXml('<html><p>no</p></html>'), /not a SimBrief/);
});

// Parallel taxiway M beside runway 16, a runway across it, and an entry at the start.
test('taxi out: to the start of the runway, lined up, crossing another runway', () => {
  const rw = runway('16', -8, -35, 160), at = (along, right) => offsetNm(offsetNm(rw, 160, along / 1852), 250, right / 1852);
  const row = p => `${p.lat.toFixed(8)} ${p.lon.toFixed(8)}`;
  const nodes = { 0: [30, 0], 1: [900, 0], 2: [40, 100], 3: [30, 180], 4: [900, 180], 5: [1500, 180], 6: [1500, 320], 7: [1900, 320] };
  const net = parseTaxi([...Object.entries(nodes).map(([id, p]) => `1201 ${row(at(...p))} both ${id}`),
    '1202 0 1 twoway runway 16/34', '1202 1 4 twoway taxiway_C B', '1202 0 2 twoway taxiway_E A', '1202 2 3 twoway taxiway_E A', '1202 3 4 twoway taxiway_E M', '1202 4 5 twoway taxiway_E M', '1202 5 6 twoway taxiway_E N', '1202 6 7 twoway taxiway_E N']);
  net.runways = [{ a: { id: '16', ...rw }, b: { id: '34', ...rw.far } }, { a: { id: '07', ...at(600, -500) }, b: { id: '25', ...at(600, 900) } }];
  for (const [hdg, side, tiller, bite] of [[340, 320, 1, 1], [330, 332, 0.6, 5], [352, 308, 1.3, 0.8]]) {
    const p = profile('zibo738'), jet = new FakeJet({ p, dep: rw, arr: rw, elevFt: 200, massKg: 69000 });
    Object.assign(jet, at(1850, side), { hdg, tiller, bite });
    const f = new TaxiOut({ profile: p, airport: net, dep: rw, crew: jet.crew(), state: jet.state() });
    assert.equal(f.reason, undefined);
    assert.match(f.brief(), /via N, M, A, .* crossing 07\/25 at/);
    let off = 0, fast = 0;
    for (let i = 0; f.phase !== 'done' && jet.t < 1200; i++) { if (i % 2 === 0) f.step(jet.state(), 0.1); jet.step(0.05, f); off = Math.max(off, Math.abs(f.pilot.last.off)); fast = Math.max(fast, jet.state().gs); }
    if (process.env.TAXI) console.log({ off, fast, t: jet.t });
    const g = onLeg(rw, rw.far, jet), log = jet.log.join('\n');
    assert.ok(jet.isStopped && log.includes('Lined up on runway 16') && log.includes('Crossing runway 07/25'), log);
    assert.ok(Math.abs(g.right * 1852) < 3 && Math.abs(wrap(jet.hdg - 160)) < 3, `${g.right * 1852} m off, heading ${jet.hdg}`);
    assert.ok(g.along * 1852 < 200 && off < 7 && fast > 24 && fast < 29.5, `${g.along * 1852} m down, ${off} m off the line, ${fast} kt`);
  }
  const away = new TaxiOut({ profile: profile('zibo738'), airport: net, dep: rw, crew: {}, state: { ...at(3000, 900), hdg: 0 } });
  assert.match(away.reason, /no taxiway leads on/);
});

test('taxi in again from a taxiway, after it was broken off', () => {
  const rw = runway('16', -8, -35, 160), net = airport(rw), at = (along, right) => offsetNm(offsetNm(rw, 160, along / 1852), 250, right / 1852);
  for (const [side, hdg] of [[160, 160], [175, 180], [148, 135]]) {
    const p = profile('zibo738'), jet = new FakeJet({ p, dep: rw, arr: rw, elevFt: 200, massKg: 64000 });
    Object.assign(jet, at(1300, side), { hdg });
    const f = new TaxiOut({ profile: p, airport: net, dep: rw, crew: jet.crew(), state: jet.state(), toStand: true, maxKt: 15 });
    assert.equal(f.reason, undefined);
    let fast = 0, off = 0;
    for (let i = 0; f.phase !== 'done' && jet.t < 900; i++) { if (i % 2 === 0) f.step(jet.state(), 0.1); jet.step(0.05, f); fast = Math.max(fast, jet.state().gs); off = Math.max(off, Math.abs(f.pilot.last.off)); }
    const s = f.route.stand, me = f.route.frame.xy(jet), h = jet.hdg * Math.PI / 180, n = p.taxi.noseM;
    assert.ok(jet.isParked && /^Gate/.test(s.name), jet.log.join('\n'));
    assert.ok(Math.hypot(me.x + Math.sin(h) * n - s.x, me.y + Math.cos(h) * n - s.y) < 3 && Math.abs(wrap(jet.hdg - s.heading)) < 6);
    assert.ok(fast < 17 && off < 7, `${fast} kt, ${off} m off`);
  }
});

// A nosewheel that keeps its full reach at speed and answers late.
test('taxi steering does not swing from side to side at 28 kt', () => {
  const frame = { xy: p => ({ x: p.lon, y: p.lat }) };
  for (const lag of [1, 4]) {
    const path = buildPath([{ x: 0, y: 0 }, { x: 0, y: 1200 }, { x: 300, y: 1500 }, { x: 300, y: 2500 }], { radius: 30 });
    const pilot = new TaxiPilot(path, frame, { wheelbaseM: 15.4, steerDeg: 78 });
    let x = 1, y = 0, hdg = 0, v = 0, wheel = 0, r = 0, swings = 0, side = 0, off = 0, fast = 0;
    const late = [];
    for (let t = 0; t < 400; t += 0.1) {
      const o = pilot.step({ lat: y, lon: x, hdg, gs: v / KT, r, steerDeg: wheel }, 0.1);
      if (o.stopped) break;
      late.push(o.yaw);
      const yaw = late.length > lag ? late.shift() : 0;
      v += clamp(o.limit * KT - v, -0.8, 0.4) * 0.1;
      wheel += clamp(yaw * 78 - wheel, -6, 6);
      r = v / 15.4 * Math.tan(wheel * Math.PI / 180) * 180 / Math.PI; hdg += r * 0.1;
      x += v * Math.sin(hdg * Math.PI / 180) * 0.1; y += v * Math.cos(hdg * Math.PI / 180) * 0.1;
      if (Math.abs(r) > 1.5 && Math.sign(r) !== side) { swings++; side = Math.sign(r); }
      off = Math.max(off, Math.abs(o.off)); fast = Math.max(fast, v / KT);
    }
    assert.ok(swings <= 4 && off < 3 && fast > 26, `${swings} swings, ${off} m off, ${fast} kt`);
  }
});

test('below 10,000 feet it is at 250 knots or less, and off to one side at 100 feet it lands on the centreline', () => {
  let fastest = 0, moved = false;
  const r = fly({ id: 'zibo738', legsNm: 200, cruiseFt: 33000, setup: jet => Object.assign(jet, { aileron: 0.28, cushion: 0.25, lagS: 0.8 }), each: (jet, f) => {
    if (f.phase === 'approach' && jet.alt < 10000) fastest = Math.max(fastest, jet.ias());
    if (f.phase === 'landing' && !moved) { moved = true; Object.assign(jet, offsetNm(jet, bearingDeg(jet.arr, jet.arr.far) + 90, 3 / 1852)); }
  } });
  goodLanding(r);
  assert.ok(fastest < 253, `${fastest} kt below 10,000 ft`);
  assert.ok(Math.abs(r.flight.touchdownOffM) <= 1, `touched ${r.flight.touchdownOffM} m off`);
});

test('every airliner has the lights list for taking over in the air, and it is run then', () => {
  for (const id of ['b738', 'zibo738', 'a333']) assert.ok(profile(id).checklists['in flight'].some(i => /trobes on/.test(i.say)), id);
  const lists = [];
  fly({ legsNm: 85, cruiseFt: 12000, setup: (jet, f) => { const c = f.crew.checklist; f.crew.checklist = n => { lists.push(n); c(n); }; } });
  assert.ok(lists.includes('in flight'));
});

test('a climb held at 10,000 feet goes down there, waits, and climbs on when released', () => {
  for (const id of ['b738', 'zibo738']) {
    let at = null, low = 1e9, high = 0;
    const r = fly({ id, legsNm: 300, each: (jet, flight) => {
      if (at === null && jet.alt > 13000 && flight.phase === 'climb') { at = jet.t; flight.hold(10000, jet.state()); }
      if (at !== null && jet.t > at + 300 && jet.t < at + 900) { low = Math.min(low, jet.alt); high = Math.max(high, jet.alt); }
      if (at !== null && !flight.released && jet.t > at + 900) { flight.released = true; flight.hold(null, jet.state()); }
    } });
    assert.ok(low > 9700 && high < 10300, `${id}: held between ${low | 0} and ${high | 0}`);
    assert.ok(r.maxAlt > 32500, `${id}: climbed on to ${r.maxAlt | 0}`);
    goodLanding(r);
  }
});

test('a hold before 10,000 feet stops the climb there, and without a release it lands from there', () => {
  let held = false;
  const r = fly({ id: 'zibo738', each: (jet, flight) => { if (!held && jet.alt > 5000) { held = true; flight.hold(10000, jet.state()); } } });
  assert.ok(r.maxAlt < 10400 && r.maxAlt > 9700, `${r.maxAlt | 0}`);
  goodLanding(r);
});

test('cabin trouble in the cruise brings it down to 10,000 feet', () => {
  let at = null, alt = 0;
  const r = fly({ id: 'zibo738', legsNm: 400, each: (jet, flight) => {
    if (at === null && flight.phase === 'cruise') { at = jet.t; flight.hold(10000, jet.state()); }
    if (at !== null && jet.t < at + 660) alt = jet.alt;
  } });
  assert.ok(alt < 10500, `after 11 minutes at ${alt | 0}`);
  goodLanding(r);
});

test('a 1,560 m runway: down early, hard on the brakes, stopped with room left', () => {
  for (const wind of [null, { n: 0, e: 0 }, { n: -4, e: 3 }]) {
    const r = fly({ id: 'zibo738', arrNm: 1560 / 1852, massKg: 51000, ils: false, wind, legsNm: 120, cruiseFt: 9000, setup: jet => { jet.cushion = 0.2; } });
    const { along, len } = onLeg(r.arr, r.arr.far, r.jet);
    assert.match(r.text, /Short runway/);
    assert.ok(along > 0 && along < len - 0.08, `stopped ${Math.round((len - along) * 1852)} m before the end`);
    assert.ok(Math.abs(r.jet.tdVs) < 420);
    assert.equal(r.flight.goArounds, 0);
  }
});

test('floating too far over a short runway ends in another try', () => {
  const r = fly({ id: 'zibo738', arrNm: 1560 / 1852, massKg: 51000, ils: false, legsNm: 120, cruiseFt: 9000,
    each: (jet, flight) => { jet.cushion = flight.goArounds ? 0.2 : 2.5; } });
  assert.match(r.text, /still flying/); assert.equal(r.flight.goArounds, 1);
  assert.equal(r.flight.phase, 'done');
});

test('a hop to the next airport, 20 miles away: low, slow and on the runway', () => {
  const p = profile('zibo738');
  for (const [dc, ac] of [[90, 355], [360, 175], [180, 355], [270, 175]]) {
    const dep = runway('10', 63.985, -22.655, dc, 1.65), arr = runway('01', ac > 180 ? 64.122 : 64.136, ac > 180 ? -21.9362 : -21.9389, ac, 1566 / 1852);
    const plan = { from: 'BIKF', to: 'BIRK', cruiseFt: 3000, hop: true, waypoints: [{ ident: 'BIKF', ...dep }, { ident: 'BIRK', ...arr }] };
    const jet = new FakeJet({ p, dep, arr, elevFt: 48, massKg: 50000 });
    jet.cushion = 0.2;
    jet.fmsLegs = plan.waypoints;
    const flight = new JetFlight({ profile: p, plan, dep, arr, arrElevFt: 48, crew: jet.crew(), massKg: 50000, ils: null });
    let n = 0, top = 0, east = -99;
    while (flight.phase !== 'done' && jet.t < 3000) { if (n++ % 2 === 0) flight.step(jet.state(), 0.1); jet.step(0.05, flight); top = Math.max(top, jet.alt); east = Math.max(east, jet.lon); }
    const text = jet.log.join('\n');
    assert.ok(top < 3500, `up to ${top | 0} ft`);
    assert.ok(east < -21.7, `as far east as ${east}, the hills are there\n${text}`);
    goodLanding({ jet, flight, arr, text });
    if (process.env.HOP) console.log(dc, ac, (jet.t / 60).toFixed(1), 'min', flight.touchdownFpm, text);
  }
});

test('a steep 3.5 degree glideslope onto a short runway', () => {
  const r = fly({ id: 'zibo738', arrNm: 1561 / 1852, massKg: 50000, legsNm: 120, cruiseFt: 9000, setup: jet => { jet.slope = 3.5; jet.cushion = 0.2; }, glideDeg: 3.5 });
  assert.match(r.text, /Glideslope captured/); assert.match(r.text, /500, stable/); assert.equal(r.flight.goArounds, 0);
  goodLanding(r);
});

test('a short runway: down within 600 m, also when the air cushion holds it up', () => {
  // Seen live at Reykjavik: hovering at 3 ft for 300 m until the go-around.
  for (const cushion of [0.15, 0.3, 0.5]) {
    let m;
    fly({ id: 'zibo738', arrNm: 1561 / 1852, massKg: 47000, legsNm: 120, cruiseFt: 9000, glideDeg: 3.5, setup: jet => { jet.slope = 3.5; jet.cushion = cushion; },
      each: (jet, f) => { if (f.phase === 'rollout') m ??= onLeg(f.arr, f.arr.far, jet).along * 1852; } });
    assert.ok(m < 600, `cushion ${cushion}: ${Math.round(m)} m`);
  }
});

test('orders in flight: altitude, heading, speed, back on the route, and a landing after it all', () => {
  const done = {}, said = {};
  const at = (key, ok, jet, flight, what, value) => { if (!done[key] && ok) { done[key] = jet.t; said[key] = flight.order(what, value, jet.state()); } };
  let held, hdg, slow;
  const r = fly({ id: 'zibo738', legsNm: 320, each: (jet, flight) => {
    const cr = flight.phase === 'cruise';
    at('low', jet.alt > 8000, jet, flight, 'altitude', 3000);
    at('hold', jet.alt > 14000, jet, flight, 'altitude', 20000);
    if (done.hold && jet.t > done.hold + 420) held ??= jet.alt;
    at('up', done.hold && jet.t > done.hold + 440, jet, flight, 'altitude', 33000);
    at('hdg', cr, jet, flight, 'heading', 200);
    if (done.hdg && jet.t > done.hdg + 90) hdg ??= jet.hdg;
    at('speed', done.hdg, jet, flight, 'speed', 240);
    if (done.hdg && jet.t > done.hdg + 200) slow ??= jet.ias();
    at('back', done.hdg && jet.t > done.hdg + 210, jet, flight, 'resume');
    at('late', flight.phase === 'approach', jet, flight, 'altitude', 20000);
  } });
  assert.equal(said.low.ok, false); assert.match(said.low.say, /hills/);
  assert.ok(said.hold.ok && Math.abs(held - 20000) < 300, `held ${held}`);
  assert.ok(said.hdg.ok && Math.abs(wrap(hdg - 200)) < 5, `heading ${hdg}`);
  assert.ok(said.speed.ok && slow < 255, `speed ${slow}`);
  assert.match(said.back.say, /Back on the route/);
  assert.equal(said.late.ok, false);
  goodLanding(r);
});

test('stop and go around do what they say, and only when they make sense', () => {
  const s0 = [];
  const roll = fly({ id: 'zibo738', maxMin: 5, each: (jet, flight) => { if (!s0.length && jet.ias() > 60) s0.push(flight.order('stop', undefined, jet.state())); } });
  assert.ok(s0[0].ok); assert.match(roll.text, /Stopped/);
  const late = [], around = [];
  const r = fly({ id: 'zibo738', each: (jet, flight) => {
    if (!late.length && jet.ias() > 100) late.push(flight.order('stop', undefined, jet.state()), flight.order('goaround', undefined, jet.state()));
    if (!around.length && flight.phase === 'approach' && jet.alt < 900) around.push(flight.order('goaround', undefined, jet.state()));
  } });
  assert.deepEqual(late.map(x => x.ok), [false, false]);
  assert.ok(around[0].ok); assert.equal(r.flight.goArounds, 1);
  goodLanding(r);
});
