// The first 600 and the last 400 feet of the Vision Jet by hand. Takeoff: straight, rotate, climb. Landing: centreline, glide, flare, idle, straight on the wheels, brakes.
// No simulator calls here, so landings can be tested offline. Numbers are for the simulator only.
//   step(state, dt) -> { ele, ail, rud, idle, left, right }      state: along xt(+right, m) h(ft above the runway, wheels) terrain(ft, optional) ias gs vs pitch(+up) bank(+right) hdg trk ground
import { clamp, wrap } from './pilot.js';
const rad = Math.PI / 180, FT = 3.28084;
// how hard the jet answers: degrees a second for full aileron, and how far the nose settles for full elevator. Measured by feel(), below.
export const JET_FEEL = { roll: 45, pitch: 14 };
// The flare, fitted to the recordings of Richmond and Miami: the sink dies away with the height, from the glide's to `end` ft/min at the wheels.
// k: ft/min of sink for each foot. ge, hg, L: the cushion of air near the ground and the lift for each degree, so the nose is led and not chased.
export const FLARE = { end: 140, k: 10.5, idle: 32, i: 0.5, p: 1.5, lead: 0.45, ge: 0.2, hg: 24, L: 0.105, low: 0.3, cap: 7.5 };
export const GLIDE = { i: 0.4, p: 0.9, d: 1 };
// The power by hand: what the lever does in dt seconds to bring the speed to `want`; rate is the speed's own change in knots a second.
// The jet's autothrottle lets go together with the autopilot, and at Atlanta and Miami the power then stood still.
export const lever = (cmd, want, ias, rate, dt, lo = 14, hi = 88) => clamp(cmd + clamp((want - ias) * 1.2 - rate * 9, -9, 9) * dt, lo, hi);
// degrees of nose above the path that carry the jet at this speed and height, apart from a constant
const carry = (ias, h, F) => 1 / ((ias / 100) ** 2 * (1 + F.ge * Math.max(0, 1 - h / F.hg))) / F.L;
export function createTouchdown({ rwy, feel = JET_FEEL, say = () => {}, takeoff = false }) {
  const F = FLARE, m = { phase: takeoff ? 'takeoff' : 'glide', t: 0, td: null }; let ei = 0, ai = 0, vi = null, was = null, q = 0, p = 0, r = 0, bi = 0, sink = 0, rise = 0, ter = null, vr = 0, base = null, rot = 0, told = {}, rest = null, peak = 0;
  const warn = (k, t, gapS = 4) => { if (m.t - (told[k] ?? -99) > gapS) { told[k] = m.t; say(t); } };
  m.climb = () => { m.phase = 'climb'; vi = null; };
  m.step = (s, dt) => {
    m.t += dt; const a = Math.min(1, dt / 0.15), soft = clamp((110 / Math.max(s.ias, 60)) ** 2, 0.5, 2.2), v = Math.max(s.gs, 30) * 0.5144;
    if (was) { q += ((s.pitch - was.pitch) / dt - q) * a; p += ((s.bank - was.bank) / dt - p) * a; vr += ((s.vs - was.vs) / dt - vr) * Math.min(1, dt / 0.25); r += (wrap(s.hdg - was.hdg) / dt - r) * a; } was = { pitch: s.pitch, bank: s.bank, hdg: s.hdg, vs: s.vs };
    const off = wrap(s.hdg - rwy.hdg), side = v * Math.sin(wrap(s.trk - rwy.hdg) * rad), o = { ele: 0, ail: 0, rud: 0, left: 0, right: 0, idle: false };
    // the bank asks for a roll rate, the roll rate for aileron; what is left over is learned slowly
    const roll = t => { const want = clamp((t - s.bank) * 1.1, -25, 25); ai = clamp(ai + (want - p) * 0.35 * dt / feel.roll, -0.25, 0.25); return clamp(((want + (want - p) * 0.35) / feel.roll) * soft + ai, -1, 1); };
    const nose = t => { const want = clamp((t - s.pitch) * 1.3, -4, 4), e = want - q; ei = clamp(ei + e * 1.1 * dt / feel.pitch, -0.6, 0.6); return clamp(e * 0.55 / feel.pitch * soft + ei, -0.8, 0.8); };
    // across: metres off the line ask for a speed towards it, that asks for bank. Wind that changes shows up in the speed at once.
    const line = lim => { const vy = clamp(-s.xt * 0.16, -7, 7), e = vy - side; if (Math.abs(e) < 1.5) bi = clamp(bi + e * 0.2 * dt, -3, 3); return clamp(e * 2.8 + bi, -lim, lim); };
    const hold = (want, lo, hi, G = F) => { const e = (want - s.vs) / (s.gs * 1.77); vi = clamp((vi ?? s.pitch) + e * G.i * dt, lo, hi); return clamp(vi + e * G.p - vr / (s.gs * 1.77) * G.d, lo, hi); };
    // a runway that slopes up comes to meet us: its climb, in feet a minute, is taken off the sink we ask for
    if (s.terrain !== undefined) { if (ter !== null && s.along > 0) rise += (clamp((s.terrain - ter) / dt * 60, -300, 300) - rise) * Math.min(1, dt / 1.5); ter = s.terrain; }
    if (!s.ground) sink = s.vs - rise;
    if (m.phase === 'takeoff') {
      const e = wrap(clamp(-s.xt * 0.45 - side * 0.8, -5, 5) - off), turn = clamp(e * 0.05 - r * 0.045, -0.7, 0.7); o.power = clamp(m.t / 4, 0, 1); o.rud = turn; o.ail = clamp(-s.bank * 0.03, -0.3, 0.3);
      if (s.gs < 45 && Math.abs(e) > 1.5) { const b = clamp(turn * 0.5, -0.25, 0.25); o.left = Math.max(0, -b); o.right = Math.max(0, b); }
      const no = vi !== null && s.ground && m.t - rot > 4 && s.pitch < base + 1.5 ? 'the nose does not come up' : s.ias < 92 && (m.t > 18 && s.gs < 25 ? 'the speed is not coming' : Math.abs(s.xt) > 14 ? 'we are off the centreline' : s.along > rwy.len * 0.6 ? 'the runway is running out' : null);
      if (no) { m.why = no; m.phase = 'roll'; m.td = { t: m.t }; vi = 0; o.idle = true; o.power = undefined; say(`Stopping, ${no}.`); return o; }
      if (s.ias >= 92) { if (vi === null) { vi = base = s.pitch; rot = m.t; say('Rotate.'); } vi = Math.min(8, vi + 2.5 * dt); o.ele = Math.min(nose(vi), 0.6); }
      if (!s.ground && s.h > 15) m.phase = 'up'; return o;
    }
    if (m.phase === 'up') { o.power = 1; vi = clamp(vi + clamp(clamp(8 + (s.ias - 115) * 0.25, 5, 12) - vi, -2 * dt, 2 * dt), 4, 12); o.ele = nose(vi); o.ail = roll(s.h > 40 ? line(10) : 0); return o; }
    if (m.phase === 'climb') { o.ele = nose(clamp(8 + (s.ias - 105) * 0.2, 4, 10)); o.ail = roll(s.h > 40 ? line(10) : 0); return o; }
    if (m.phase === 'glide') {
      base ??= s.pitch; const path = 50 + Math.max(0, -s.along) * FT * Math.tan(3 * rad), e = path - s.h;
      o.ele = nose(hold(clamp(-s.gs * 5.31 + clamp(e * 7, -350, 350), -1000, -150), base - 8, base + 8, GLIDE));
      o.ail = roll(line(s.h > 80 ? 18 : 12)); o.rud = 0;
      if (s.h < 300 && Math.abs(s.xt) > 12 + s.h * 0.06) warn('line', `${Math.round(Math.abs(s.xt))} metres ${s.xt > 0 ? 'right' : 'left'}.`);
      // a push from outside that full stick can not hold (Atlanta, 125 ft up): said while there is still height, the captain decides
      if (s.h < 250 && Math.abs(s.bank) > 14 && s.bank * p > 0) warn('push', `Something pushes us ${s.bank > 0 ? 'right' : 'left'}. Take it, or say go around.`);
      // what the nose needs above the path in this very air, learned down to the flare
      const slope = Math.asin(clamp(s.vs / 101.27 / Math.max(s.gs, 40), -0.3, 0.3)) / rad, now = s.pitch - slope - carry(s.ias, s.h, F); rest = rest === null || m.t < 1 ? now : rest + (now - rest) * Math.min(1, dt / 2.5);
      if (s.h < clamp((-sink - F.end) / F.k + 4, 30, 58)) { m.phase = 'flare'; peak = s.pitch; vi = 0; say('Flare.'); }
    } else if (m.phase === 'flare') {
      // the sink wanted a moment ahead, the nose that carries the jet on that path, and only the rest is corrected
      const ahead = s.vs + clamp(vr, -400, 400) * F.lead, hh = Math.max(0, s.h + (s.vs - rise) / 60 * F.lead), down = F.end + F.k * hh, e = (rise - down - ahead) / (s.gs * 1.77);
      vi = clamp(vi + (rise - down - s.vs) / (s.gs * 1.77) * F.i * dt, -2, 3); const bend = down * F.k / 3600 / 32.2 / F.L;
      const want = rest + carry(s.ias, hh, F) + (rise - down) / (s.gs * 1.77) + bend + vi + clamp(e * F.p, -1.5, 2.5);
      // the main wheels first: near the ground the nose never goes under the runway's own line
      peak += clamp(clamp(want, s.h < 10 ? F.low : -4, clamp((base ?? 0) + F.cap, 5, 8)) - peak, -2 * dt, 3 * dt); o.ele = nose(peak); o.idle = s.h < F.idle;
      const low = s.h < 12; o.ail = roll(line(low ? 6 : 8));                       // straightened late: it drifts as soon as the nose leaves the wind
      o.rud = low ? clamp(-(s.h < 5 ? off * 0.08 : 0) - r * 0.09, -0.6, 0.6) : 0;   // from 12 ft only against the swing: with a plus it fed it, at Miami
      if (s.along > rwy.len * 0.45 && s.h > 6) warn('long', 'Long landing.');
      if (s.ground) { m.phase = 'roll'; m.td = { t: m.t, fpm: Math.round(-sink), xt: +s.xt.toFixed(1), along: Math.round(s.along), kt: Math.round(s.ias), crab: +off.toFixed(1), bank: +s.bank.toFixed(1) }; say('Down. Braking.'); vi = s.pitch; }
    } else {
      o.idle = true; const want = clamp(-s.xt * 0.45 - side * 0.8, -5, 5), e = wrap(want - off), turn = clamp(e * 0.05 - r * 0.045, -0.7, 0.7), since = m.t - m.td.t;
      vi = Math.max(0, vi - 1.8 * dt); o.ele = s.gs > 45 ? nose(vi) : 0; o.ail = clamp(-s.bank * 0.03, -0.3, 0.3); o.rud = turn;
      // the nose wheel only follows, so below rudder speed the brakes steer
      const b = since < 1.2 ? 0 : s.gs > 80 ? 0.3 : 0.45, steer = clamp(turn * (s.gs < 60 ? 0.7 : 0.25), -0.35, 0.35); if (b) { o.left = clamp(b - steer, 0, 1); o.right = clamp(b + steer, 0, 1); }
      if (Math.abs(s.xt) > Math.max(4, rwy.wid / 2 - 6)) warn('edge', `${Math.round(Math.abs(s.xt))} metres ${s.xt > 0 ? 'right' : 'left'} of the middle.`);
      if (s.gs < (m.why ? 1.5 : 12)) { m.phase = 'done'; o.left = o.right = o.rud = o.ele = o.ail = 0; }
    }
    return o;
  };
  return m;
}
