// Flies a light aircraft (types.js) by hand in Flight Simulator: step(state, dt) -> controls. No simulator
// calls here, so whole flights can be tested offline. Numbers are for the simulator only.
//   state: lat lon alt(true ft) ialt(indicated ft) agl(ft, wheels) ias vs pitch(+up) bank(+right)
//          hdg(true) trk(true) var(magnetic = true + var) gs(kt) ground
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const wrap = d => ((d + 540) % 360 + 360) % 360 - 180;
import { TYPES } from './types.js';
const rad = Math.PI / 180, FT = 3.28084, FINAL = 7000;
export const GAINS = { pp: 0.03, pi: 0.015, pd: 0.015, rp: 0.024, ri: 0.006, rd: 0.011, yaw: 0.06, yawd: 0.04 };

export function plane2d(lat0, lon0) {
  const ky = 111412, kx = 111412.84 * Math.cos(lat0 * rad) - 93.5 * Math.cos(3 * lat0 * rad);
  return (lat, lon) => ({ x: (lon - lon0) * kx, y: (lat - lat0) * ky });
}
const off = (p, hdg, m) => ({ x: p.x + Math.sin(hdg * rad) * m, y: p.y + Math.cos(hdg * rad) * m });
const course = (a, b) => (Math.atan2(b.x - a.x, b.y - a.y) / rad + 360) % 360;
export function leg(a, b, p) {
  const bx = b.x - a.x, by = b.y - a.y, len = Math.hypot(bx, by) || 1e-6, px = p.x - a.x, py = p.y - a.y;
  return { along: (px * bx + py * by) / len, xtk: (px * by - py * bx) / len, len, crs: course(a, b) };
}
// "19", "01L" -> that end of the runway: { name, hdg, elev, len, thr, far } in metres on the flat map
export function runwayEnd(airport, name, xy) {
  const m = /^0?(\d{1,2})([LRC]?)$/i.exec(String(name).trim());
  for (const r of m ? airport.runways : []) for (const i of [0, 1]) {
    const [n, d] = r.names[i], side = ['', 'L', 'R', 'C'][d] ?? '';
    if (n !== Number(m[1]) || side !== m[2].toUpperCase()) continue;
    const hdg = (r.hdg + i * 180) % 360, c = xy(r.lat, r.lon);
    return { name: `${String(n).padStart(2, '0')}${side}`, hdg, elev: r.elevFt, len: r.len, wid: r.wid, thr: off(c, hdg, -r.len / 2), far: off(c, hdg, r.len / 2) };
  }
  return null;
}
// The way to a 7 km final, with a downwind when we come from the wrong side.
// go: { side: 'left', wide: metres } after going around, where only one side is free of hills
export function approachLegs(p, rwy, go = null) {
  const fix = off(rwy.thr, rwy.hdg, -FINAL), g = leg(rwy.thr, rwy.far, p), out = [p];
  const side = go ? (go.side === 'left' ? -90 : 90) : g.xtk >= 0 ? 90 : -90, wide = go?.wide ?? 4000;     // stay on the side we are on
  if (go) return [p, off(off(rwy.thr, rwy.hdg, g.along + 500), rwy.hdg + side, wide), off(fix, rwy.hdg + side, wide), fix, rwy.far];
  if (g.along > -FINAL + 2000) {
    if (Math.abs(g.xtk) < 2500) out.push(off(off(rwy.thr, rwy.hdg, clamp(g.along + 300, -FINAL, 1e5)), rwy.hdg + side, 4000));
    out.push(off(fix, rwy.hdg + side, Math.max(4000, Math.min(Math.abs(g.xtk), 9000))));
  } else if (Math.abs(wrap(course(p, fix) - rwy.hdg)) > 100) out.push(off(fix, rwy.hdg + side, 4000));
  return [...out, fix, rwy.far];
}

export function createPilot({ xy, dep = null, arr = null, cruise = 2000, type: Y = TYPES[0], say = () => {}, K = { ...GAINS } }) {
  const m = { phase: 'idle', legs: null, leg: 1, flaps: 0, t: 0, cruise, hold: null, speed: null, arr, dep, xtk: 0, td: null };
  let ei = 0, ai = 0, ti = 0.6, st, pts, thr = null, pp, pb, ph, qf = 0, pf = 0, rf = 0, r = {};
  const at = s => xy(s.lat, s.lon);
  m.takeoff = () => { m.phase = 'takeoff'; m.t = 0; r = {}; thr = 0; };
  // take over in flight; ele is where the elevator is now, thrNow the lever (0..1)
  m.takeOver = (s, ele = 0, thrNow = 0.65) => { ei = clamp(ele, -0.5, 0.5); ai = 0; ti = thrNow; thr = thrNow; st = s.ias; pts = s.pitch; pp = undefined; if (!['climb', 'cruise', 'descent'].includes(m.phase)) m.phase = 'cruise'; if (!m.legs && !m.hold) m.hold = { hdg: s.hdg }; };
  m.land = (rwy, s) => { m.names = m.slope = null; m.arr = rwy; m.legs = approachLegs(at(s), rwy); m.leg = 1; m.hold = null; m.speed = null; if (m.phase === 'descent') m.phase = 'cruise'; r = {}; };
  // the captain decides about going around: the pilot says what it sees, at most every 5 seconds per thing, and goes on landing
  m.warn = (key, text) => { const w = r.warned ??= {}; if (m.t - (w[key] ?? -99) > 5) { w[key] = m.t; say(text, true); } };
  m.goAround = why => { m.sight = false; m.phase = 'climb'; m.up = m.arr; m.legs = null; m.hold = { hdg: m.arr.hdg }; m.names = null; m.again = true; r = {}; st = undefined; say(`Going around, ${why}.`); };
  // the plan's own points, in order; the last one is the runway. Down one steady slope from BASE through FINAL to the runway.
  m.fly = (points, slope, from) => { m.names = [null, ...points.map(q => q.name)]; m.legs = [from, ...points.slice(0, -1), m.arr.far]; m.leg = 1; m.hold = null; m.slope = slope; m.df = null; };
  // straight to the next point, from where we are: on the captain's word, or when we have gone by one
  m.skip = s => { if (!m.legs || m.leg >= m.legs.length - 1) return false; m.leg++; const p = at(s), to = m.legs[m.leg]; m.legs = m.legs.with(m.leg - 1, p); m.df = to.turn ?? null; m.dfTurned = 0; m.away = 0; m.legT = m.t; if (to.down) m.cruise = to.down; return true; };
  m.see = yes => { m.sight = yes; m.blind = !yes; };
  m.heading = (hdg, turn) => { m.hold = { hdg: (hdg + 360) % 360, turn }; m.legs = null; if (m.phase === 'descent') m.phase = 'cruise'; };

  m.step = (s, dt) => {
    m.t += dt;
    const F = Y.flaps, full = F.length, soft = clamp((Y.ref / Math.max(s.ias, 40)) ** 2, 0.4, 1.3);        // the controls bite harder when faster
    const o = {}, p = at(s), a = Math.min(1, dt / 0.12);
    if (pp !== undefined) { qf += ((s.pitch - pp) / dt - qf) * a; pf += ((s.bank - pb) / dt - pf) * a; rf += (wrap(s.hdg - ph) / dt - rf) * a; }
    pp = s.pitch; pb = s.bank; ph = s.hdg;
    const pitch = (t, lim = 0.7) => { const e = t - s.pitch, u = (K.pp * e - K.pd * qf) * soft + ei; if (Math.abs(u) < lim || Math.sign(e) !== Math.sign(ei)) ei = clamp(ei + K.pi * soft * e * dt, -0.5, 0.5); return clamp((K.pp * e - K.pd * qf) * soft + ei, -lim, lim); };
    const roll = (t, ri = K.ri, lim = 0.15) => { const e = t - s.bank; ai = clamp(ai + ri * e * dt, -lim, lim); return clamp((K.rp * e - K.rd * pf) * soft + ai, -0.6, 0.6); };
    const steer = h => clamp(wrap(h - s.hdg) * K.yaw - rf * K.yawd, -0.8, 0.8);
    const flaps = n => { if (m.flaps !== n) { m.flaps = n; o.flaps = n; } };
    // the wanted speed creeps to its new value and the lever moves slowly: no jerks on the throttle
    const speed = t => { st = st === undefined ? s.ias : st + clamp(t - st, -0.6 * dt, 1.5 * dt); const e = st - s.ias; ti = clamp(ti + 0.006 * e * dt, 0.05, 1); return clamp(0.02 * e + ti, 0.1, 1); };
    const lever = (t, rate) => { thr = thr === null ? t : thr + clamp(t - thr, -rate * dt, rate * dt); o.thr = thr; };
    const toBank = err => clamp(err * 1.2, m.names ? -25 : -20, m.names ? 25 : 20);
    const lateral = () => {
      if (!m.legs) {
        let e = wrap(m.hold.hdg - s.hdg);
        if (m.hold.turn && Math.abs(e) < 25) m.hold.turn = null;
        if (m.hold.turn) e = m.hold.turn === 'left' ? -90 : 90;
        m.xtk = 0; m.want = m.hold.hdg; return toBank(e);
      }
      // never fly on waiting for a point: after a full turn, or when it only gets further away, go to the next
      if (m.names) {
        const far = Math.hypot(p.x - m.legs[m.leg].x, p.y - m.legs[m.leg].y); if (m.leg !== m.legWas) { m.legWas = m.leg; m.legT = m.t; m.away = 0; m.dfTurned = 0; m.farWas = far; }
        m.dfTurned += Math.abs(wrap(s.trk - (m.trkWas ?? s.trk))); m.trkWas = s.trk; m.away = far > m.farWas ? m.away + dt : 0; m.farWas = far;
        if (m.leg < m.legs.length - 1 && ((m.df && m.dfTurned > 330) || (!m.df && m.t - m.legT > 45 && m.away > 4))) { m.lost = true; m.skip(s); }
      }
      if (m.df) {                                                                          // turning the told way until the next point is ahead
        const e = wrap(course(p, m.legs[m.leg]) - s.trk);
        if (Math.abs(e) < 15) { m.legs = m.legs.with(m.leg - 1, p); m.df = null; } else { m.xtk = 0; const t = m.df === 'left' ? -1 : 1; m.want = (s.hdg + t * 80 + 360) % 360; return t * 20; }
      }
      let g = leg(m.legs[m.leg - 1], m.legs[m.leg], p);
      while (m.leg < m.legs.length - 1) {
        const nx = leg(m.legs[m.leg], m.legs[m.leg + 1], p), turn = Math.min(120, Math.abs(wrap(nx.crs - g.crs))), v = s.gs * 0.5144;
        if (m.legs[m.leg].over ? g.len - g.along >= v * 2 : g.len - g.along >= v * v / (9.81 * Math.tan((m.names ? 22 : 18) * rad)) * Math.tan(turn / 2 * rad) + v * (m.names ? 1.5 : 3)) break;
        m.leg++; g = nx; const to = m.legs[m.leg]; if (to.turn) { m.df = to.turn; m.xtk = 0; return to.turn === 'left' ? -20 : 20; }
        if (to.down) m.cruise = to.down;
      }
      m.xtk = g.xtk;
      const last = m.leg === m.legs.length - 1;
      const want = g.crs + (last ? clamp(-g.xtk * (m.names ? 0.2 : 0.08), -30, 30) : clamp(-g.xtk * 0.03, -35, 35));
      // close to the runway a steady push to one side must not keep us beside the line
      if (last && m.names && Math.abs(g.xtk) < 40 && g.len - g.along < A.len + 2500) m.ix = clamp((m.ix ?? 0) + g.xtk * 0.012 * dt, -4, 4); else m.ix = 0;
      m.want = (want - m.ix + wrap(s.hdg - s.trk) + 360) % 360;                                    // as a heading, for the autopilot's bug
      return toBank(wrap(want - m.ix - s.trk));
    };
    const A = m.arr, last = Boolean(m.legs) && m.leg === m.legs.length - 1, base = Boolean(m.legs) && m.leg === m.legs.length - 2;
    const aim = A && off(A.thr, A.hdg, Math.min(220, A.len * 0.12)), dist = last ? -leg(aim, A.far, p).along : Infinity;
    m.dist = last ? dist : null;
    const angle = m.slope ?? 3, name = m.names?.[m.leg] ?? null, down = ['BASE', 'TRDP3', 'TRDP4', 'DWIND', 'DW45', 'DPROJ'].includes(name);                    // down: on the downwind, time to slow down
    // on the base leg of a plan the way down has begun: what is left of it, less the corner we cut, plus the final
    const togo = last ? dist : base && m.names ? (g => Math.max(0, g.len - g.along) - 100 + leg(aim, A.far, m.legs[m.leg]).along * -1)(leg(m.legs[m.leg - 1], m.legs[m.leg], p)) : Infinity;

    if (m.phase === 'takeoff') {
      const D = m.dep, g = leg(D.thr, D.far, p); m.xtk = g.xtk;
      lever(1, 0.25); o.ail = clamp(-s.bank * 0.02, -0.3, 0.3); o.rud = steer(D.hdg - clamp(g.xtk * 0.6, -6, 6)); o.ele = 0;
      let no = null;
      if (s.ias < Y.rotate) { if (m.t > 25) no = 'the speed is not coming'; }
      else {
        if (!r.rot) { r.rot = m.t; r.p0 = s.pitch; pts = s.pitch; say('Rotate.'); }
        pts += clamp(Y.liftPitch - pts, -4 * dt, 4 * dt); o.ele = pitch(pts, 0.5);
        if (s.ground && m.t - r.rot > 3 && s.pitch < r.p0 + 1) no = 'the nose does not come up';
      }
      if (s.ground && Math.abs(g.xtk) > 12) no = 'we are off the centreline';
      if (s.ground && g.along > g.len * 0.65) no = 'the runway is running out';
      if (no) { m.phase = 'abort'; say(`Stopping, ${no}.`); }
      else if (!s.ground && s.agl > 25) { m.phase = 'climb'; m.up = D; m.again = false; }
    } else if (m.phase === 'abort' || m.phase === 'rollout') {
      const R = m.phase === 'abort' ? m.dep : A, g = leg(R.thr, R.far, p); m.xtk = g.xtk; thr = 0; o.thr = 0;
      o.ele = 0.05; o.ail = clamp(-s.bank * 0.03, -0.3, 0.3); o.rud = steer(R.hdg - clamp(g.xtk * 0.5, -5, 5));
      if (m.phase === 'abort' || m.t - r.down > 1) {
        o.brake = m.phase === 'abort' ? 0.7 : s.gs > 50 ? 0.25 : 0.4;
        // are we really slowing down? If not, the captain has to know at once, and the parking brake is the last resort
        if (!r.bt || m.t - r.bt > 2) { const lost = r.bt ? (r.bg - s.gs) / (m.t - r.bt) : 9; r.bt = m.t; r.bg = s.gs; r.weak = lost < 1.5 && s.gs > 8; if (r.weak && !r.told) { r.told = 1; say('Brakes, captain! Mine are not working.', true); } }
        if (r.weak && s.gs < 35 && g.len - g.along < 350) o.park = 1;
      }
      if (s.gs < 1) { m.phase = 'parked'; o.brake = 0; o.park = 1; o.ele = 0; o.ail = 0; o.rud = 0; }
    } else if (['climb', 'cruise', 'descent'].includes(m.phase)) {
      let bank, pt;
      if (m.phase === 'climb' && m.up && s.agl < (m.again && m.missed ? 350 : 500)) bank = clamp(wrap(m.up.hdg - s.trk) * 1.2, -10, 10);
      else {
        if (m.phase === 'climb' && m.up) { m.up = null; if (A && m.again && m.round) { m.fly(m.round, m.roundSlope, A.thr); m.again = false; } else if (A && !m.names && (m.again || !m.hold)) { m.legs = approachLegs(p, A, m.again ? m.missed : null); m.leg = 1; m.hold = null; m.again = false; } else if (!m.hold && !m.legs) m.hold = { hdg: s.hdg }; }
        bank = lateral();
      }
      const low = m.low = Boolean((last || (base && (!m.names || togo < 7000))) && A), target = low && !m.names && !(m.cruise < A.elev + 1170 && m.cruise > A.elev + 900) ? A.elev + 1170 : m.cruise, height = low ? s.alt : s.ialt;
      const gp = A ? A.elev + Math.max(0, togo) * Math.tan(angle * rad) * FT : Infinity;
      if (m.phase === 'climb') {
        lever(1, 0.5); pt = clamp(Y.climbPitch + (s.ias - (m.flaps ? Math.min(Y.climb, Y.flaps[0].max - 15) : Y.climb)) * 0.4, 2, Y.climbMax);
        if (m.again && s.agl < 30) { if (s.ias > Y.rotate) pt = Math.max(pt, Y.liftPitch); if (s.ground) flaps(1); }     // the wheels touched while going around: off again
        if (s.agl > 400 && s.ias > Y.clean) flaps(0); else if (m.flaps > 1 && s.vs > 200) flaps(1);
        if (height > target - 120) { m.phase = 'cruise'; ti = 0.75; st = s.ias; }
      }
      if (m.phase === 'cruise') {
        const e = target - height, vt = clamp(e * 4, m.names ? -700 : -500, 500);
        pt = clamp(1 + (vt - s.vs) * 0.006 + clamp(e * 0.01, -2, 2), -6, 9);
        lever(speed(low || down ? Y.base : m.speed ?? Y.cruise), 0.05);
        if ((low || down) && s.ias < F[0].max - 5) flaps(Math.max(m.flaps, 1)); else if (!low && !down) flaps(0);
        if ((last || (base && m.names)) && Math.abs(m.xtk) < 400 && gp < s.alt + 60) { m.phase = 'descent'; r.pi = m.names ? 2 - angle : 0; }
      }
      if (m.phase === 'descent') {
        const e = gp - s.alt, vt = clamp(-s.gs * 101.27 * Math.tan(angle * rad) + clamp(e * 5, -300, 350), -900, 200);
        r.pi = clamp((r.pi ?? 0) + (vt - s.vs) * (m.names ? 0.0015 : 0.0006) * dt, m.names ? -9 : -5, 5); pt = clamp(r.pi + (vt - s.vs) * 0.006, m.names ? -11 : -7, 7);
        lever(speed(dist < 6000 ? Y.final : m.names ? Y.final + 6 : Y.base - 2), m.names ? 0.15 : 0.08);
        if (s.ias < F[0].max) flaps(Math.max(m.flaps, 1));
        if (full > 2 && togo < 6500 && s.ias < F[1].max) flaps(Math.max(m.flaps, 2));
        if (dist < 4000 && s.ias < F[full - 1].max) flaps(full);
        const above = s.alt - A.elev;
        // the captain's eyes come first, the simulator's visibility only stands in for them (its in-cloud flag reads 1 on a clear runway)
        if (above < 500 && !m.sight) { if (m.blind || s.vis < dist) { m.wait = (m.wait ?? 0) + dt; if (!r.asked) { r.asked = 1; say('Minimum. Do you see it?', true); } if (m.wait > 5) { m.wait = 0; m.warn('sight', 'I have no runway in sight. Your decision, captain.'); } } else m.sight = true; } else m.wait = 0;
        if (m.phase === 'descent' && above < 300 && above > 60) {                       // turning onto final this low counts as off the line
          const bad = Math.abs(m.xtk) > 20 + (above - 60) * 0.08 ? `${Math.round(Math.abs(m.xtk))} metres ${m.xtk > 0 ? 'right' : 'left'} of the line.` : Math.abs(s.alt - gp) > 90 ? `Too ${s.alt > gp ? 'high' : 'low'}.` : s.ias < Y.gate[0] ? 'Too slow.' : s.ias > Y.gate[1] ? 'Too fast.' : Math.abs(s.bank) > 15 ? 'Too much bank.' : null;
          r.bad = bad ? (r.bad ?? 0) + dt : 0; if (r.bad > 1.5) m.warn('line', bad);
        }
        // height above the field as well: roofs under the approach also count as ground
        if (m.phase === 'descent' && s.agl < 22 && above < 60) { m.phase = 'flare'; r.thr = thr; }
      }
      if (s.ias < Y.slow + 8 && m.phase !== 'descent') pt = Math.min(pt, 1 + (s.ias - Y.slow) * 0.5);        // never pull into a stall
      pts = pts === undefined ? s.pitch : pts + clamp(pt - pts, -3 * dt, 3 * dt);
      o.ele = pitch(m.phase === 'descent' ? pt : pts); if (m.phase === 'descent') pts = pt;
      o.ail = m.phase === 'descent' && last && m.names ? roll(bank, K.ri * 2.5, 0.25) : roll(bank); o.rud = s.ground && A ? steer(A.hdg) : clamp(s.bank * 0.003, -0.1, 0.1);
    } else if (m.phase === 'flare') {
      const g = leg(A.thr, A.far, p), vt = -clamp(50 + s.agl * 14, 50, 330), low = s.agl < 10; m.xtk = g.xtk;
      r.fp = clamp((r.fp ?? s.pitch) + (vt - s.vs) * 0.012 * dt, s.agl < 4 ? 1 : -4, 9);
      o.ele = pitch(clamp(r.fp + (vt - s.vs) * 0.01, -4, 10)); thr = r.thr * clamp((s.agl - 2) / 14, 0, 1); o.thr = thr;
      o.ail = roll(low ? clamp(-g.xtk * 0.7 - wrap(s.trk - A.hdg) * 2.5, -8, 8) : clamp(wrap(A.hdg - clamp(g.xtk * 0.3, -6, 6) - (m.ix ?? 0) - s.trk) * 1.2, -10, 10), m.names ? K.ri * 2.5 : K.ri, m.names ? 0.25 : 0.15);
      o.rud = low ? steer(A.hdg) : 0;
      if (s.ground) { m.phase = 'rollout'; r.down = m.t; m.td = { fpm: Math.round(-s.vs), xtk: +g.xtk.toFixed(1), past: Math.round(g.along) }; }
      else if (s.agl > 5 && Math.abs(g.xtk) > Math.max(Math.min(9, (A.wid ?? 40) / 2 - 2), (A.wid ?? 40) / 2 - 5)) m.warn('middle', `${Math.round(Math.abs(g.xtk))} metres ${g.xtk > 0 ? 'right' : 'left'}.`);
      else if (g.along > Math.max(g.len * 0.45, g.len - 600)) m.warn('long', 'Long landing.');
    }
    return o;
  };
  return m;
}
