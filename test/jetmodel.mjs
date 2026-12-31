// The Vision Jet near the ground, fitted to our own recordings: `ric` (Richmond, flaps full) and `mia` (Miami, flaps 50).
// Each one flies its recorded landing back to within 0.3 degrees of pitch and 31 ft/min of sink. The power and the yaw are rougher guesses.
import { createTouchdown, lever } from '../src/bridge/msfs/touchdown.js';
const R = Math.PI / 180, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const FIT = {
  ric: { A: 2.504, B: 80, C: 4.964, L: 0.089, e0: 0.031, ge: 0.351, hg: 31.8, tq: 2.193, al0: 1.177, trim: 62, idle: -2.0 },
  mia: { A: 0.843, B: 18.1, C: 1.422, L: 0.126, e0: 0.08, ge: 0.21, hg: 16.8, tq: 0.66, al0: 1.953, trim: 40, idle: -1.6 },
};
export function fly({ fit = 'mia', h = 200, xt = 0, kt = 104, want = 98, thr = null, across = () => 0, head = () => 0, gust = 0, seed = 1, roll = 17, me = 1, lr = 1, geX = 1, sink = null, yaw = { k: 5, c: 0.5, b: 25 }, every = 2, lag = 1.5, slope = 0, step = createTouchdown, power = true, trace = null, trimX = 0 } = {}) {
  const M = FIT[fit], hdg = 30, said = [], c = step({ rwy: { hdg, len: 2500, wid: 45 }, feel: { roll: 17, pitch: 23 }, say: t => said.push(t) }), V0 = kt; let rnd = seed; const noise = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647 - 0.5; };
  const need = (V, hh) => M.al0 + (1 / ((V / 100) ** 2 * (1 + M.ge * geX * Math.max(0, 1 - hh / M.hg))) - 1) / M.L, trim = M.trim + trimX;
  let t = 0, V = kt, x = xt, H = h, gam = -3, al = need(kt, h), th = al + gam, q = 0, bank = 0, p = 0, r = 0, w = across(h), psi = -Math.asin(w / kt) / R, chi = psi, cmd = thr ?? trim, eng = cmd, along = -(h - 45) / 3.28084 / Math.tan(3 * R), o = {}, n = 0, ele = 0, ail = 0, rud = 0, gx = 0, gz = 0, gy = 0, ground = false, rate = 0, was = V, low = 0, wagL = 1e9, wagH = -1e9, idle = false, worst = 0, off = 0, vmax = kt, vlow = 0;
  if (sink) gam = -Math.asin(sink / 101.27 / kt) / R, th = al + gam; ele = M.e0 + M.A * (al - M.al0) / M.B; const dt = 0.02; let td = null, xmax = 0, hops = 0, was0 = 0;
  while (t < 120 && c.phase !== 'done') {
    t += dt; gx += (-gx / 3 + noise() * gust * 6) * dt * 3; gz += (-gz / 2 + noise() * gust * 5) * dt * 3; gy += (-gy / 3 + noise() * gust * 6) * dt * 3; w = across(H) + gx; const up = gz * clamp(H / 80, 0.15, 1), va = V + gy * 0.6, v = V * 0.5144;
    const gsx = v * Math.sin(chi * R) + (ground ? w * 0.03 : w * 0.5144), gsy = v * Math.cos(chi * R) - head(H) * 0.5144, hr = H - Math.max(0, along) * slope * 3.28084;
    if (n++ % every === 0) { const vs = ground ? 0 : V * 101.27 * Math.sin(gam * R) + up * 60; o = c.step({ along, xt: x, h: Math.max(0, hr), terrain: Math.max(0, along) * slope * 3.28084, ias: va, gs: Math.hypot(gsx, gsy) / 0.5144, vs, pitch: th, bank, hdg: hdg + psi, trk: hdg + Math.atan2(gsx, gsy) / R, ground }, dt * every); idle ||= o.idle; const d = dt * every; rate += ((va - was) / d - rate) * Math.min(1, d / 1.2); was = va; if (idle) cmd = 0; else if (power) cmd = lever(cmd, want, va, rate, d); }
    eng += (cmd - eng) * dt / lag; ele += clamp((o.ele ?? 0) * me - ele, -3 * dt, 3 * dt); ail += clamp((o.ail ?? 0) - ail, -4 * dt, 4 * dt); rud += clamp((o.rud ?? 0) - rud, -3 * dt, 3 * dt); const k = (va / 100) ** 2, idl = clamp(1 - eng / trim, 0, 1);
    if (!ground) {
      al = th - gam; q += ((-M.A * (al - M.al0) - 0.4 * up + M.B * (ele - M.e0) + M.tq * idl) * k - M.C * q) * dt; th += q * dt; gam += ((k * (1 + (al - M.al0) * M.L) * (1 + M.ge * geX * Math.max(0, 1 - hr / M.hg)) * Math.cos(bank * R) - Math.cos(gam * R)) * 9.81 / v) / R * dt;
      V += ((eng - trim) * 0.036 * (eng < trim ? -M.idle / (0.036 * trim) : 1) - (gam + 3) * 0.33 - (V - 104) * 0.02) * dt; H += (V * 1.688 * Math.sin(gam * R) + up) * dt;
      p += (roll * lr * ail * k - p + gx * 0.4) * dt / 0.35; bank += p * dt; r += ((chi - psi) * yaw.k - yaw.c * r + rud * yaw.b * k) * dt; psi += r * dt; chi += 9.81 * Math.tan(bank * R) / v / R * dt + (psi - chi) * 0.06 * dt; along += gsy * dt; x += gsx * dt;
      if (hr < 120) { worst = Math.max(worst, Math.abs(bank)); xmax = Math.max(xmax, Math.abs(x)); } if (hr < 12) low += dt; if (hr < 9) { wagL = Math.min(wagL, psi); wagH = Math.max(wagH, psi); } if (hr < 50 && !vlow) vlow = va; vmax = Math.max(vmax, va);
      trace?.push([+t.toFixed(2), +hr.toFixed(1), +va.toFixed(1), Math.round(V * 101.27 * Math.sin(gam * R)), +th.toFixed(2), +ele.toFixed(3), +x.toFixed(1), +cmd.toFixed(0), +psi.toFixed(1)]);
      if (hr <= 0) { const f = Math.round(-(V * 101.27 * Math.sin(gam * R) + up * 60) + V * 101.27 * slope); ground = true; if (!td) td = { sink: f, x: +x.toFixed(1), at: Math.round(along), kt: Math.round(va), nose: +th.toFixed(1), crab: +wrap(psi).toFixed(1) }; }
    } else { break; }
  }
  return { ...td, bank: Math.round(worst), low: +low.toFixed(1), wag: +(wagH - wagL).toFixed(1), xmax: +xmax.toFixed(1), v50: Math.round(vlow), t: Math.round(t), said: said.join(' ') };
}
const wrap = a => ((a + 540) % 360) - 180;
