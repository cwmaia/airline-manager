// Landings by hand in the Vision Jet against a rough model, with the wind of a real evening: 20 knots across that die in the last mile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTouchdown, JET_FEEL } from '../src/bridge/msfs/touchdown.js';
const R = Math.PI / 180, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), RWY = { hdg: 28, len: 2150, wid: 43 };
// across: knots of wind from the left at a height; me/lr: how strongly the nose and the wings answer; lag: engine
export function land({ xt = 0, h = 400, across = () => 0, gust = 0, me = 1, lr = 1, kt = 106, seed = 1, brake = 1, slope = 0, real = false, ge = 1, up2 = 1, every = 2, trace = null, push = 0, from = 125, yaw = null, wag = null } = {}) {
  let rnd = seed; const noise = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647 - 0.5; };
  // real: as measured at Richmond, with less damping, more cushion near the ground, and a nose that rises when the power goes
  const M = real ? { A: 1.485, B: 22.2, C: 1.36, L: 0.118, e0: 0.03, ge: 0.21, tq: 0.97 } : { A: 2.2, B: 2.2 * JET_FEEL.pitch, C: 2.4, L: 0.11, e0: 0, ge: 0, tq: 0 };
  const said = [], c = createTouchdown({ rwy: RWY, ...(real ? { feel: { roll: 17, pitch: 23 } } : {}), say: t => said.push(t) }), V0 = kt;
  let along = -(h - 50) / 3.28084 / Math.tan(3 * R), x = xt, V = kt, th = 2, gam = -3, al = 5, q = 0, bank = 0, p = 0, psi = 0, chi = 0, r = 0, gx = 0, gz = 0, ground = false, t = 0, worst = 0, off = 0, thrust = 1, ele = 0, ail = 0, rud = 0; if (real) { th = -2.5; al = th - gam; } const trim = al;
  const w0 = across(h) * 0.5144; psi = chi = -Math.asin(w0 / (V * 0.5144)) / R; const dt = 0.02; let o = {}, n = 0;
  // Atlanta: something outside the jet pushed its roll, 125 ft up, for a second and a half, then died away
  let tp = null; const pushed = () => { if (!push) return 0; if (tp === null && h < from) tp = t; const a = tp === null ? -1 : t - tp; return a < 0 ? 0 : push * clamp(1 - (a - 1.4) / 1.6, 0, 1); };
  while (t < 150 && c.phase !== 'done') {
    t += dt; gx += (-gx / 3 + noise() * gust * 6) * dt * 3; gz += (-gz / 2 + noise() * gust * 5) * dt * 3; const wind = (across(h) + gx) * 0.5144, v = V * 0.5144, up = gz * clamp(h / 80, 0.2, 1);              // gusts up and down die near the ground
    const gsx = v * Math.sin(chi * R) + (ground ? wind * 0.05 : wind), gsy = v * Math.cos(chi * R) * Math.cos(gam * R);
    if (n++ % every === 0) o = c.step({ along, xt: x, h: Math.max(0, h - Math.max(0, along) * slope * 3.28084), terrain: Math.max(0, along) * slope * 3.28084, ias: V, gs: Math.hypot(gsx, gsy) / 0.5144, vs: ground ? 0 : V * 101.27 * Math.sin(gam * R) + up * 60, pitch: th, bank, hdg: RWY.hdg + psi, trk: RWY.hdg + Math.atan2(gsx, gsy) / R, ground }, dt * every);
    ele += clamp((o.ele ?? 0) - ele, -3 * dt, 3 * dt); ail += clamp((o.ail ?? 0) - ail, -4 * dt, 4 * dt); rud += clamp((o.rud ?? 0) - rud, -3 * dt, 3 * dt); thrust += ((o.idle ? 0 : 1) - thrust) * dt / 1.5;
    if (!ground) {
      const k = (V / V0) ** 2; q += ((-M.A * (al - trim) - 0.6 * up + M.B * me * (ele - M.e0) + (o.idle ? M.tq : 0)) * k - M.C * q) * dt; th += q * dt;
      const lift = k * (1 + (al - trim) * M.L * up2 + ge * (M.ge ? M.ge * Math.max(0, 1 - h / 30) : h < 25 ? 0.03 : 0)); gam += (lift * Math.cos(bank * R) - Math.cos(gam * R)) * 9.81 / v / R * dt; al = th - gam;
      p += ((real ? 17 : JET_FEEL.roll) * lr * ail * k - p + gx * 0.4 + pushed()) * dt / 0.35; bank += p * dt; chi += 9.81 * Math.tan(bank * R) / v / R * dt; r += ((chi - psi) * (yaw?.k ?? 0.9) - (yaw?.c ?? 1.6) * r + rud * (yaw?.b ?? 22) * k) * dt; if (h < 9) wag?.push(psi); psi += r * dt; chi += (psi - chi) * 0.06 * dt;
      V += ((thrust - 1) * 2.6 - (gam + 3) * 0.34 + (V0 - V) * 0.12 * thrust) * dt; h += (V * 1.688 * Math.sin(gam * R) + up) * dt; along += gsy * dt; x += gsx * dt;
      worst = Math.max(worst, Math.abs(bank)); if (h < 18) c.low = (c.low ?? 0) + dt; if (h < 85) trace?.push([t, h, V, V * 101.27 * Math.sin(gam * R), th, ele]); if (h <= Math.max(0, along) * slope * 3.28084) { ground = true; c.sink = -(V * 101.27 * Math.sin(gam * R) + up * 60) + V * 101.27 * slope; c.x = x; c.at = along; c.nose = th - (real ? -2.5 : 2); }
    } else {
      const k = (V / 100) ** 2; bank *= 1 - 2 * dt; th = Math.max(0, th - (ele > 0.1 ? 0.5 : 2) * dt); r += (rud * 16 * k + (o.right - o.left || 0) * 14 - wind * 0.12 * k - 1.8 * r) * dt; psi += r * dt; chi += (psi - chi) * 2.2 * dt;
      V = Math.max(0, V - (1.2 + brake * 6 * ((o.left ?? 0) + (o.right ?? 0)) / 2) * dt); const vg = V * 0.5144; x += (vg * Math.sin(chi * R) + wind * 0.05) * dt; along += vg * Math.cos(chi * R) * dt; off = Math.max(off, Math.abs(x));
    }
  }
  return { sink: Math.round(c.sink), x: +c.x?.toFixed(1), at: Math.round(c.at), off: +off.toFixed(1), stop: Math.round(along), bank: Math.round(worst), t: Math.round(t), phase: c.phase, said: said.join(' '), td: c.td, low: +c.low?.toFixed(1), nose: +c.nose?.toFixed(1), kt: Math.round(c.td?.kt) };
}
const good = (r, name, sink = 330) => { const l = `${name} ${JSON.stringify(r)}`; assert.equal(r.phase, 'done', l); assert.ok(r.sink > 20 && r.sink < sink, l); assert.ok(Math.abs(r.x) < 9 && r.off < 14, l); assert.ok(r.at > 100 && r.at < 1000 && r.stop < 2000, l); assert.ok(r.bank < 22, l); };
test('calm, from 50 metres beside the runway, and with the jet answering half or twice as hard', () => { good(land(), 'calm'); for (const slope of [-0.012, 0.012]) good(land({ slope }), `slope ${slope}`); for (const xt of [-55, 55]) good(land({ xt }), `off ${xt}`); for (const me of [0.5, 1.8]) for (const lr of [0.5, 1.8]) good(land({ me, lr, xt: 20 }), `me ${me} lr ${lr}`); });
test('the jet as measured at Richmond: no float, the nose up, firm but not hard', () => {
  const S = []; for (let s = 1; s <= 80; s++) S.push(land({ real: true, kt: 102 + s % 4 * 2, h: 300, ge: 0.5 + (s % 5) * 0.25, up2: 0.85 + s % 3 * 0.15, every: 2 + s % 4, slope: (s % 3 - 1) * 0.008, across: () => (s % 4 - 1.5) * 5, gust: s % 3 * 1.5, seed: s * 104729, me: 0.75 + s % 7 * 0.1 }));
  const by = S.map(r => r.sink).sort((a, b) => a - b); assert.ok(by[40] < 215 && by[72] < 300 && by[79] < 350, `${by[40]} ${by[72]} ${by[79]}`);
  for (const r of S) assert.ok(r.phase === 'done' && r.nose > 1.5 && r.low < 8.5 && r.at < 700 && Math.abs(r.x) < 9 && r.off < 14, JSON.stringify(r));
});
test('a push from outside, as at Atlanta: held up to 15 degrees a second, and called out in time when it is stronger', () => {
  const at = (push, from) => [1, 2, 3, 4, 5, 6].map(s => land({ real: true, lr: 0.85, kt: 104 + s % 3 * 3, h: 300, push, from, across: h => 14 * Math.min(1, 0.7 + h / 600), gust: 2, seed: s * 104729 }));
  for (const from of [125, 60]) for (const push of [-15, -10, 10, 15]) for (const r of at(push, from)) assert.ok(r.phase === 'done' && r.sink < 330 && Math.abs(r.x) < 9 && r.bank < 14, `${push} ${from} ${JSON.stringify(r)}`);
  // the real one was stronger than full stick: the same 30 to 40 degrees of bank here, so it is the captain's call
  for (const push of [-30, 30]) for (const r of at(push, 125)) assert.ok(r.bank > 28 && /Something pushes us (right|left)\. Take it, or say go around\./.test(r.said) && r.said.includes(push > 0 ? 'us right' : 'us left'), JSON.stringify(r));
});
// Miami, 7 knots across: the nose swung 296, 308, 286 degrees in the last three seconds, because the rudder pushed along with the swing.
// The real jet springs back into the wind much harder than the rough model and hardly damps the swing itself: one swing takes 2.8 seconds.
test('the nose does not swing on the rudder just before the wheels touch', () => {
  for (const k of [3, 5, 7]) for (const c of [0.3, 0.8]) for (const b of [12, 25, 40]) for (const w of [-15, -7, 7, 15]) for (const every of [2, 5]) {
    const wag = [], x = land({ real: true, across: () => w, gust: 1.5, yaw: { k, c, b }, every, wag }), l = JSON.stringify({ k, c, b, w, every, wag: [Math.min(...wag), Math.max(...wag)], x });
    let turns = 0, last = wag[0], dir = 0; for (const y of wag) if (Math.abs(y - last) > 2) { const d = Math.sign(y - last); if (d !== dir) { turns++; dir = d; } last = y; }
    assert.ok(turns <= 2 && Math.max(...wag) - Math.min(...wag) < 6, l); assert.ok(x.phase === 'done' && x.off < 14, l);
  }
});
// Fitted to both recordings. The old flare came down here like it did for real: 99 ft/min and 571 metres at Miami, with 5 seconds in the last 12 feet.
test('Miami and Richmond again, and 300 other evenings: down firmly, near the start of the runway, on the line', async () => {
  const { fly } = await import('./jetmodel.mjs'), S = [];
  const mia = fly({ fit: 'mia', kt: 107, thr: 48, xt: -6, gust: 1, across: h => -(h < 160 ? 15 : 7), yaw: { k: 5, c: 0.4, b: 25 } }), ric = fly({ fit: 'ric', kt: 105 });
  for (const r of [mia, ric]) assert.ok(r.sink > 110 && r.sink < 220 && r.at < 480 && r.low < 4.4 && Math.abs(r.x) < 3 && r.wag < 4, JSON.stringify(r));
  for (let s = 1; s <= 300; s++) S.push(fly({ fit: s % 2 ? 'ric' : 'mia', seed: s * 104729, gust: s % 4 * 1.5, across: (w => h => w * Math.min(1, 0.6 + h / 500))((s % 7 - 3) * 5), head: () => (s % 5 - 1) * 4, kt: 98 + s % 6 * 3, xt: (s % 9 - 4) * 5, me: [0.8, 1, 1.25][s % 3], lr: [0.7, 1, 1.4][s % 3], geX: [0.6, 1, 1.4][s % 4 % 3], every: 2 + s % 4, trimX: (s % 5 - 2) * 6, thr: 20 + s % 5 * 12, slope: (s % 3 - 1) * 0.005 }));
  const at = (k, q) => S.map(r => Math.abs(r[k])).sort((a, b) => a - b)[Math.floor(q * 299)], l = ['sink', 'at', 'low', 'x', 'wag'].map(k => `${k} ${at(k, 0.05)} ${at(k, 0.5)} ${at(k, 0.95)} ${at(k, 1)}`).join(', ');
  assert.ok(at('sink', 0.5) > 120 && at('sink', 0.95) < 240 && at('sink', 1) < 340 && at('at', 1) < 580 && at('low', 1) < 6 && at('x', 1) < 7 && at('wag', 1) < 5, l);
});
test('the power by hand holds the speed from any lever the autopilot leaves behind', async () => {
  const { fly } = await import('./jetmodel.mjs'); for (const thr of [15, 48, 67, 85]) for (const fit of ['ric', 'mia']) { const r = fly({ fit, thr, h: 300, kt: 107 }); assert.ok(Math.abs(r.v50 - 98) < 5, `${thr} ${JSON.stringify(r)}`); }
});
test('takeoff: a nose that does not come up and a run off the centreline both end in a stop', () => {
  for (const bad of ['nose', 'line']) { const said = [], c = createTouchdown({ rwy: RWY, takeoff: true, say: t => said.push(t) }); let v = 0, o = {}; for (let t = 0; t < 40 && c.phase === 'takeoff'; t += 0.05) { v += 4 * 0.05; o = c.step({ along: v * t * 0.25, xt: bad === 'line' ? t : 0, h: 0, ias: v, gs: v, vs: 0, pitch: 0, bank: 0, hdg: 28, trk: 28, ground: true }, 0.05); } assert.equal(c.phase, 'roll'); assert.ok(o.idle); assert.match(said.at(-1), bad === 'nose' ? /nose does not come up/ : /off the centreline/); }
});
test('crosswind up to 20 knots, gusts, and the wind that dies in the last mile', () => {
  for (const w of [-20, -10, 10, 20]) good(land({ across: () => w }), `wind ${w}`);
  for (let seed = 1; seed <= 12; seed++) good(land({ across: h => 12 * Math.min(1, 0.5 + h / 200), gust: 5, seed }), `gusts ${seed}`, 400);
  for (const xt of [0, 55]) good(land({ xt, across: h => (h > 280 ? 20 : 3) }), `dies ${xt}`);
  good(land({ across: h => (h > 120 ? -18 : 2), gust: 3 }), 'dies low');
});
test('from the chat near the ground: only the clearance it waits for, and taking the jet', async () => {
  const { createRadio } = await import('../src/bridge/msfs/heard.js'), did = [], now = Date.parse('2026-01-01T12:00:00Z'); let st = {};
  const ok = () => ({ ok: true }), r = createRadio({ limits: {}, clock: () => now, state: () => st, orders: { cleared: o => { did.push(o.what); return ok(); }, resume: () => { did.push('resume'); return ok(); }, heading: ok } });
  const chat = o => r.order({ ...o, source: 'chat', at: new Date(now).toISOString() });
  st = { busy: true }; for (const o of [{ do: 'cleared', what: 'approach' }, { do: 'resume' }, { do: 'heading', to: 90 }]) assert.equal((await chat(o)).ok, false, o.do);
  st = { busy: true, clears: true }; assert.ok((await chat({ do: 'cleared', what: 'approach' })).ok); assert.equal((await chat({ do: 'cleared', what: 'descent' })).ok, false); assert.equal((await chat({ do: 'heading', to: 90 })).ok, false);
  st = { busy: true, takes: true }; assert.ok((await chat({ do: 'resume' })).ok); assert.deepEqual(did, ['approach', 'resume']);
});
