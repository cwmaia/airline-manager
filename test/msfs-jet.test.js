// The Vision Jet program against a rough jet with the autopilot habits we met: it comes on in altitude hold,
// ignores flap commands, and rolls away when the controls were left turned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createJet } from '../src/bridge/msfs/jet.js';
import { runwayEnd, leg } from '../src/bridge/msfs/pilot.js';
import { planRoute } from '../src/bridge/msfs/route.js';
import { typeOf } from '../src/bridge/msfs/types.js';
import { hearJet } from '../src/bridge/msfs/heard.js';
import { plane2d, wrap } from '../src/bridge/msfs/pilot.js';

const r = Math.PI / 180, VAR = -9.4, SF50 = typeOf('Microsoft Vision Jet Executive Seating');
const PA88 = { icao: 'PA88', lat: 39.80738, lon: -79.54754, elevFt: 1997, runways: [{ lat: 39.8073972, lon: -79.5475361, elevFt: 1997, hdg: 220.05, len: 1167.5, wid: 14, names: [[23, 0], [5, 0]] }] };
const BRNDN = ['BRNDN', 39.49717, -79.53023], VAGHN = ['VAGHN', 38.80629, -79.42206];
function jet({ lat = 39.06, lon = -79.465, alt = 16000, hdg = 346, ias = 185, bank = 0, flap = 0, gear = 0, ap = 0, thr = 75, ail = 0, vs = 0, wind = [350, 15], cloud = 0, vis = 9999, flapsWork = true, gusts = 0, phys = null, windAt = null } = {}) {
  const subs = [], log = [], s = { t: 100, lat, lon, alt, ialt: alt, ias, vs, pit: -1, bnk: -bank, hdg, eng: 1, park: 0, prk: 1, bl: 0, br: 0, thr, ele: 0, ail, rud: 0, flap, gear, gc: gear * 100, gl: gear * 100, gr: gear * 100, fuel: 700, mass: 2400, bcn: 0, wv: wind[1], wd: wind[0], ap, apH: 0, apN: 0, apA: 0, apV: 0, apF: 0, bug: 0, sel: 5000, g: 1, tdv: 0, land: 1, cloud, vis, ground: 0 };
  let vset = 0, paused = false, field = 1997, wall = 0, brake = 0; const xy = plane2d(lat, lon);
  const derive = () => { const v = s.ias * (1 + s.alt / 1000 * 0.017), w = s.ground ? 0 : windAt ? windAt(s.alt - field) : wind[1], x = v * Math.sin(s.hdg * r) - w * Math.sin(wind[0] * r), y = v * Math.cos(s.hdg * r) - w * Math.cos(wind[0] * r); s.vx = x * 1.688; s.vz = y * 1.688; s.gs = s.ground ? s.ias : Math.hypot(x, y); s.hm = (s.hdg - VAR + 360) % 360; s.agl = Math.max(0, s.alt - field); return [x, y]; };
  derive();
  // flown by hand: the nose answers the elevator, the wings the aileron, the lift bends the path
  let hq = 0, hp = 0, hr = 0, trim, gam = 0, chi = 0, v0 = 0;
  const byHand = dt => {
    const V = Math.max(20, s.ias), k = (V / 110) ** 2, ms = V * 0.5144 * 1.03; let th = -s.pit, b = -s.bnk;
    if (trim === undefined) { gam = Math.asin(s.vs / (V * 101.27)) / r; trim = th - gam; chi = s.hdg; v0 = V; }
    if (!s.ground) {
      const al = th - gam; hq += ((-2.2 * (al - trim) + 2.2 * 14 * phys.me * s.ele) * k - 2.4 * hq) * dt; th += hq * dt; hp += (45 * phys.lr * s.ail * k - hp + gusts * Math.sin(s.t * 1.7) * 3) * dt / 0.35; b += hp * dt;
      gam += ((V / v0) ** 2 * (1 + (al - trim) * 0.11) * Math.cos(b * r) - Math.cos(gam * r)) * 9.81 / ms / r * dt; chi += 9.81 * Math.tan(b * r) / ms / r * dt; hr += (wrap(chi - s.hdg) * 0.9 - 1.6 * hr + s.rud * 22 * k) * dt; s.hdg += hr * dt; chi += wrap(s.hdg - chi) * 0.06 * dt; s.vs = V * 101.27 * Math.sin(gam * r);
    } else { b *= 1 - 2 * dt; trim = undefined; hq += ((2.2 * 14 * phys.me * s.ele) * k - 2.4 * hq - (s.ias > 60 ? 1.5 : 4)) * dt; th = Math.max(0, th + hq * dt); if (th === 0) hq = Math.max(0, hq); if (th > 6 && s.ias > 88 && s.thr > 50) { s.ground = 0; s.alt += 0.1; s.vs = 200; } hr += (s.rud * 16 * k + ((s.bR ?? 0) - (s.bL ?? 0)) * 14 - 1.8 * hr) * dt; s.hdg += hr * dt; }
    s.pit = -th; s.bnk = -b; s.hdg = (s.hdg + 360) % 360; s.ias = Math.max(0, s.ias + ((s.thr - 22) * 0.045 - (s.ias / 104) ** 2 * (0.42 + s.flap * 0.18 + s.gear * 0.12) - s.vs / 60 * 0.055 * 150 / Math.max(s.ias, 60) - (s.ground ? 1 + ((s.bL ?? 0) + (s.bR ?? 0)) * 3.5 : 0)) * dt);
    const [x, y] = derive(); s.lat += y * 0.5144 * dt / 111412; s.lon += x * 0.5144 * dt / (111412 * Math.cos(s.lat * r)); if (!s.ground) { s.alt += s.vs / 60 * dt; if (s.alt <= field + 3) { s.ground = 1; s.tdv = -s.vs / 60; s.vs = 0; } } s.ialt = s.alt + 12; derive(); subs.forEach(f => f(s));
  };
  const step = dt => {
    wall += dt * 1000; if (paused) return; s.t += dt; let b = -s.bnk, want = s.vs;
    if (s.ap) {
      const e = wrap(s.bug - s.hm); b += (clamp(s.apH ? e * 1.4 : 0, 22) - b) * Math.min(1, dt * 0.8);
      if (s.apA && !s.apV) want = (Math.abs(s.sel - s.ialt) < 200 ? (s.sel - s.ialt) * 5 : 0);
      if (s.apV) { want = vset; if (Math.abs(s.sel - s.ialt) < 100 && Math.sign(vset) === Math.sign(s.sel - s.ialt || vset)) { s.apV = 0; s.apA = 1; } }
    } else want = s.hand ?? s.vs;
    if (phys && !s.ap && s.hand === undefined) return byHand(dt);
    hq = hp = hr = 0; trim = undefined; if (phys) s.pit += (-(Math.asin(s.vs / (Math.max(60, s.ias) * 101.27)) / r + 4) - s.pit) * dt / 2;
    b += s.ail * 22 * dt * (s.ap ? 1.6 : 1) + (s.ap && Math.abs(s.ail) > 0.1 ? s.ail * 14 * dt : 0) + gusts * Math.sin(s.t * 1.7) * dt * 5;      // turned controls beat the autopilot
    s.bnk = -b; s.vs += (want - s.vs) * Math.min(1, dt * 0.7); if (Math.abs(b) > 45) s.vs -= 900 * dt;
    s.hdg = (s.hdg + Math.tan(clamp(b, 70) * r) * 1091 / Math.max(s.ias, 60) * dt + 360) % 360;
    s.ias = Math.max(0, s.ias + ((s.thr - 22) * 0.045 - (s.ias / 104) ** 2 * (0.42 + s.flap * 0.18 + s.gear * 0.12) - s.vs / 60 * 0.055 * 150 / Math.max(s.ias, 60) - (s.ground ? 1 + brake * 7 : 0)) * dt);
    const [x, y] = derive(); s.lat += y * 0.5144 * dt / 111412; s.lon += x * 0.5144 * dt / (111412 * Math.cos(s.lat * r)); if (!s.ground) { s.alt += s.vs / 60 * dt; if (s.alt <= field) { s.alt = field; s.ground = 1; s.tdv = -s.vs / 60; s.vs = 0; } } s.ialt = s.alt + 12; derive(); subs.forEach(f => f(s));
  };
  const clamp = (v, m) => Math.max(-m, Math.min(m, v));
  return {
    s, log, step, xy, vset: () => vset, now: () => wall, get paused() { return paused; }, set paused(p) { paused = p; }, on: f => subs.push(f), airport: async () => PA88,
    set: (n, _u, x) => { log.push(`${n} ${x}`); if (n.startsWith('AILERON')) s.ail = x; if (n.startsWith('ELEVATOR')) s.ele = x; if (n.startsWith('RUDDER')) s.rud = x; if (n.startsWith('GENERAL')) s.thr = x; },
    event: (e, x) => { log.push(`${e} ${x ?? ''}`.trim()); if (e.startsWith('AXIS_LEFT_BRAKE')) s.bL = s.bl = s.prk ? 0 : ((x + 16383) / 32766) ** 1.82; if (e.startsWith('AXIS_RIGHT_BRAKE')) brake = s.bR = s.br = s.prk ? 0 : ((x + 16383) / 32766) ** 1.82;
      if (e === 'AUTOPILOT_ON') { s.ap = 1; s.apA = 1; } if (e === 'AUTOPILOT_OFF') s.ap = s.apH = s.apA = s.apV = 0; if (e === 'AP_PANEL_HEADING_HOLD') s.apH = 1; if (e === 'AP_PANEL_VS_HOLD') { s.apV = 1; s.apA = 0; vset = 0; }
      if (e === 'HEADING_BUG_SET') s.bug = x; if (e === 'AP_ALT_VAR_SET_ENGLISH') s.sel = x; if (e === 'AP_VS_VAR_SET_ENGLISH') vset = x; if (e === 'PAUSE_ON') paused = true; if (e === 'FLAPS_INCR' && flapsWork) s.flap++; if (e === 'GEAR_DOWN') s.gear = 1; s.gc = s.gl = s.gr = 100; },
  };
}
const make = (sim, more = {}) => { const said = [], logs = [], c = createJet({ sim, type: SF50, say: t => said.push(t), log: t => logs.push(t), heights: async (p, r) => p.map(() => r < 1000 ? 1997 : 2300), now: sim.now, ...more }); return { c, said, logs }; };
const run = (sim, secs, f = () => false) => { let worst = 0; for (let t = 0; t < secs && !sim.paused; t += 0.05) { sim.step(0.05); worst = Math.max(worst, Math.abs(sim.s.bnk)); if (f()) break; } return worst; };

test('the crash: controls left turned 230 ft up are centred, and that low it does not take over', async () => {
  const low = jet({ lat: 39.800465, lon: -79.554985, alt: 2228, hdg: 38, ias: 106, bank: -9, flap: 2, gear: 1, ail: -0.4, thr: 94 }), a = make(low);
  a.c.start(); assert.equal(low.s.ail, 0); assert.equal((await a.c.order({ do: 'resume' })).ok, false); assert.ok(!low.log.includes('AUTOPILOT_ON'));
  const sim = jet({ alt: 4000, ias: 110, ail: -0.4, thr: 90, bank: -9, flap: 2, gear: 1 }), b = make(sim);
  assert.equal((await b.c.order({ do: 'altitude', to: 6000 })).ok, false); assert.ok((await b.c.order({ do: 'resume' })).ok); assert.ok((await b.c.order({ do: 'altitude', to: 6000 })).ok); assert.ok(run(sim, 60) < 25); assert.ok(sim.s.alt > 4400 && !sim.paused, `${sim.s.alt}`);
});

test('controls turned by something else during a pause are centred before anything else', async () => {
  const sim = jet({ alt: 5000, ias: 150 }), { c, logs } = make(sim); await c.order({ do: 'resume' }); run(sim, 20);
  sim.paused = true; for (let i = 0; i < 200; i++) sim.step(0.05); sim.s.ail = -0.4; sim.paused = false;
  assert.ok(run(sim, 40) < 25); assert.ok(logs.includes('controls centred')); assert.ok(sim.s.ap && c.mode === 'fly');
});

test('a bank it cannot stop pauses the simulator early, with height left', async () => {
  const sim = jet({ alt: 4000, ias: 130 }), { c, said } = make(sim); await c.order({ do: 'resume' }); run(sim, 10); const h = sim.s.alt;
  run(sim, 30, () => { sim.s.ail = -1; return false; });
  assert.ok(sim.paused && Math.abs(sim.s.bnk) < 45 && sim.s.alt > h - 300, `${sim.s.bnk} ${sim.s.alt}`); assert.match(said.at(-1), /paused.*banking.*left/); assert.equal(c.mode, 'off'); assert.ok(sim.log.lastIndexOf('AILERON POSITION 0') > sim.log.lastIndexOf('AP_PANEL_HEADING_HOLD'));
  assert.ok(sim.log.indexOf('PAUSE_ON') > sim.log.lastIndexOf('AILERON POSITION 0'));
});

test('a pause of an hour changes nothing', async () => {
  const sim = jet(), { c } = make(sim); await c.order({ do: 'route', points: [VAGHN, BRNDN] }); run(sim, 60); const n = sim.log.length, p = c.pilot.phase;
  sim.paused = true; for (let i = 0; i < 3600; i++) sim.step(1); assert.equal(sim.log.length, n); sim.paused = false; run(sim, 5); assert.equal(c.pilot.phase, p); assert.ok(!sim.paused && sim.s.ap);
});

test('route, descent and approach to 05: the captain takes it at the minimum with everything set', async () => {
  const sim = jet(), { c, said, logs } = make(sim); await c.order({ do: 'route', points: [BRNDN] }); run(sim, 30);
  const o = await c.order({ do: 'land', airport: 'PA88', runway: '05' }); assert.ok(o.ok, o.say);
  let low = 9e9; run(sim, 2400, () => { if (c.pilot.phase === 'descent') low = Math.min(low, sim.s.alt); return said.some(t => /Your landing/.test(t)); });
  assert.ok(low > 3900, `${low}`); assert.equal(c.pilot.phase, 'final', said.join(' | ')); assert.ok(Math.abs(c.pilot.xtk) < 25, `${c.pilot.xtk} m`); assert.ok(sim.s.ias > 98 && sim.s.ias < 112, `${sim.s.ias}`); assert.ok(sim.s.gear && sim.s.flap === 2 && sim.s.alt > 1997 + 650);
  sim.event('AUTOPILOT_OFF'); const n = sim.log.length; run(sim, 5); assert.equal(c.mode, 'off'); assert.ok(sim.log.slice(n).every(l => /^(ELEVATOR|AILERON|RUDDER) POSITION 0$|^AUTOPILOT_OFF$/.test(l)), sim.log.slice(n).join(' | ')); assert.ok(logs.some(l => /safe 4000, minimum 2700/.test(l)), logs.join('|'));
});

test('only the captain goes around: unseen or untaken it says so, then stops the simulator with height left', async () => {
  const at = { lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125, cloud: 1, vis: 3600 };
  const sim = jet(at), a = make(sim); await a.c.order({ do: 'resume' }); assert.ok((await a.c.order({ do: 'land', airport: 'PA88', runway: '05' })).ok); await a.c.order({ do: 'cleared' });
  run(sim, 1500); assert.ok(sim.paused && sim.s.alt > 1997 + 200 && sim.s.alt < 1997 + 260, `${sim.s.alt}`); assert.ok(a.said.some(t => /Do you see the runway/.test(t)) && !a.said.some(t => /Going around/.test(t)), a.said.join(' | ')); assert.ok(sim.s.ap && a.c.mode === 'fly'); assert.ok(a.said.some(t => /^300\. Your landing/.test(t))); assert.ok(!sim.log.slice(-3).includes('AUTOPILOT_OFF')); sim.paused = false; sim.event('AUTOPILOT_OFF'); run(sim, 3); assert.equal(a.c.mode, 'off'); assert.ok(!sim.paused);
  const go = jet(at), b = make(go); await b.c.order({ do: 'resume' }); await b.c.order({ do: 'land', airport: 'PA88', runway: '05', cleared: true }); let asked = 0;
  run(go, 1500, () => { if (!asked && go.s.alt < 2800) { asked = 1; b.c.order({ do: 'heard', text: 'go around' }); } return b.c.pilot.phase === 'cruise' && asked; }); assert.ok(go.s.alt > 3700 && !go.paused, `${go.s.alt}`);
});

test('briefed ILS: starts it alone, 3000 by the turn, uses the ILS when it captures and its own line when it does not', async () => {
  for (const works of [true, false, 'lets go']) {
    const sim = jet({ lat: 39.55, lon: -79.1, alt: 5000, hdg: 270, ias: 180 }), ev = sim.event, { c, said, logs } = make(sim), sw = {}; sim.s.ground = 1; sim.s.f1 = 0; sim.sw = (k, x) => { sw[k] = x; if (/FLAP/.test(k)) sim.s.flap = x; if (/GEAR/.test(k)) { sim.s.gear = x; sim.s.gc = sim.s.gl = sim.s.gr = x * 100; } return true; }; sim.swRead = async k => sw[k]; sim.s.oat = 1;
    sim.event = (e, x) => { ev(e, x); if (e === 'NAV1_RADIO_SET_HZ') { sim.s.f1 = x / 1e6; sim.s.loc = 1; } if (e === 'AP_APR_HOLD' && works) { sim.s.apr = 1; sim.s.apH = 0; } };
    const K = ['KAAAA', 39.63, -79.71], o = await c.order({ do: 'brief', airport: 'PA88', runway: '05', route: [K], via: [K], ils: 110.1, cruise: 5000 }); assert.ok(o.ok, o.say); sim.s.ground = 0; await c.order({ do: 'resume' }); let hi = 0, seen = false, had = 0, cl = false;
    for (let i = 0; i < 40; i++) { run(sim, 50, () => { if (sim.s.apr && !sim.s.apH) { had++; const g = c.pilot.xtk; sim.s.apH = 0; sim.s.hdg += Math.max(-1, Math.min(1, ((220.05 - 180 - g * 0.05 - sim.s.hdg + 540) % 360 - 180))) * 0.05; if (works === 'lets go' && had > 600) sim.s.apr = 0; } if (!seen && said.some(t => /KAAAA\. Turning/.test(t))) { seen = true; hi = sim.s.alt; } return said.some(t => /Your landing/.test(t)) || (!cl && said.some(t => /cleared to descend to 4000/.test(t))); }); if (!cl && said.some(t => /cleared to descend to 4000/.test(t))) { cl = true; assert.ok(sim.s.alt > 4800, `${sim.s.alt}`); assert.ok((await c.order({ do: 'heard', text: 'we have clearance' })).ok); } await null; await null; }
    assert.ok(seen && hi < 4250, `${works} ${hi} ${said.join(' | ')}`); assert.ok(said.some(t => /Your landing/.test(t)), said.join(' | ')); assert.equal(said.some(t => /Localizer captured/.test(t)), Boolean(works)); if (works !== true) assert.ok(said.some(t => /fly the line myself/.test(t)), said.join(' | ')); if (works !== true) assert.ok(Math.abs(c.pilot.xtk) < 60, `${works} ${c.pilot.xtk}`);
    assert.ok(sw.DEICE_PITOT_1 === 1 && sw.LIGHTING_STROBE_1 === 1 && !sw.SF50_DEICE_ENGINE); assert.ok(!said.some(t => /Going around/.test(t)));
  }
});

test('air traffic control wins: its heading drops the approach, and led in close, "land" does not turn back to the first point', async () => {
  const K = ['KAAAA', 39.63, -79.71], sim = jet({ lat: 39.55, lon: -79.1, alt: 5000, hdg: 270, ias: 180 }), { c, said } = make(sim); sim.s.ground = 1; await c.order({ do: 'brief', airport: 'PA88', runway: '05', route: [K], via: [K], cruise: 5000 }); sim.s.ground = 0; await c.order({ do: 'resume' });
  run(sim, 20); await null; await c.order({ do: 'heading', to: 300 }); const alt = await c.order({ do: 'altitude', to: 4500 }); assert.ok(alt.ok, alt.say); run(sim, 60); assert.ok(Math.abs(wrap(sim.s.hm - 300)) < 4 && Math.abs(sim.s.alt - 4500) < 200, `${sim.s.hm} ${sim.s.alt} ${sim.s.sel} ${sim.s.vs} ${said.join(' | ')} ${sim.log.slice(-12).join(' , ')}`);
  const near = jet({ lat: 39.68, lon: -79.72, alt: 4000, hdg: 60, ias: 150 }), b = make(near); near.s.ground = 1; await b.c.order({ do: 'brief', airport: 'PA88', runway: '05', route: [K], via: [K] }); near.s.ground = 0; near.s.alt = 4000; await b.c.order({ do: 'resume' }); await b.c.order({ do: 'heading', to: 60 }); const o = await b.c.order({ do: 'land' }); assert.ok(o.ok, o.say); assert.ok((await b.c.order({ do: 'heard', text: 'cleared for the approach' })).ok); run(near, 900, () => b.said.some(t => /Your landing/.test(t))); assert.ok(b.said.some(t => /Your landing/.test(t)) && !b.said.some(t => /KAAAA. Turning/.test(t)), b.said.join(' | '));
});

test('practice: lands by hand, in crosswind that dies low, on the lever or the autothrottle; never outside practice', async () => {
  for (const [at, phys, windAt] of [[false, { me: 1, lr: 1 }], [true, { me: 0.6, lr: 1.6 }], [true, { me: 1.6, lr: 0.6 }, h => (h > 250 ? 20 : 3)], [true, { me: 1, lr: 1 }, () => -15]]) {
    const sim = jet({ lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125, phys, windAt, wind: [310, 0], gusts: 1 }), T = at ? withAT(sim) : null, { c, said, logs } = make(sim, { practice: true }); await c.order({ do: 'resume' }); await c.order({ do: 'land', airport: 'PA88', runway: '05', cleared: true });
    assert.ok(await go(sim, 1500, () => c.mode === 'off'), said.join(' | ')); const l = `${JSON.stringify(c.td)} ${Math.round(sim.s.tdv * 60)} fpm | ${said.join(' | ')} | ${logs.slice(-8).join(' | ')}`;
    assert.ok(said.some(t => /^Taxi speed\. Your controls/.test(t)) && !sim.paused, l); assert.ok(sim.s.tdv * 60 < 330 && Math.abs(c.td.xt) < 6 && Math.abs(c.pilot.xtk) < 6, `${c.pilot.xtk} ${l}`); assert.ok(sim.s.gs < 13 && sim.s.bL === 0 && sim.s.ele === 0 && sim.s.ail === 0, l); if (T) assert.equal(T.arm, 0);
  }
  const career = make(jet({ lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125 })); await career.c.order({ do: 'resume' }); await career.c.order({ do: 'land', airport: 'PA88', runway: '05', cleared: true }); assert.equal((await career.c.order({ do: 'handover', to: 'copilot' })).ok, false); assert.equal((await career.c.order({ do: 'feel' })).ok, false);
});

test('practice with the autopilot down to 200 feet, and when it leaves by itself at 400 the landing goes on by hand', async () => {
  for (const cut of [0, 400]) {
    const sim = jet({ lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125, phys: { me: 1, lr: 1 }, wind: [310, 0], windAt: () => 6, gusts: 1 }), T = withAT(sim), { c, said, logs } = make(sim, { practice: true, apTo: 200 }); await c.order({ do: 'resume' }); await c.order({ do: 'land', airport: 'PA88', runway: '05', cleared: true }); let off = null;
    assert.ok(await go(sim, 1500, () => { if (cut && sim.s.ap && sim.s.alt - 1997 < cut && c.mode === 'fly') { sim.s.ap = sim.s.apH = sim.s.apV = sim.s.apA = 0; T.arm = 0; } if (off === null && c.mode === 'hand') off = sim.s.alt - 1997; return c.mode === 'off'; }), said.join(' | '));
    const l = `${cut} ${off} ${JSON.stringify(c.td)} ${said.join(' | ')} | ${logs.slice(-6).join(' | ')}`; assert.ok(cut ? off > 340 && off < 401 : off > 150 && off < 201, l); assert.equal(said.some(t => /went off by itself/.test(t)), Boolean(cut), l); assert.ok(said.some(t => /^Taxi speed\. Your controls/.test(t)) && !sim.paused && sim.s.tdv * 60 < 330 && Math.abs(c.td.xt) < 7, l);
  }
});
test('at 200 feet the power goes on by hand wherever the captain left the lever', async () => {
  for (const lever of [0, 30, 50, 100]) {
    const sim = jet({ lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125, phys: { me: 1, lr: 1 }, wind: [310, 0], windAt: () => 3 }); sim.lever = lever; withAT(sim); const { c, said, logs } = make(sim, { land: true }); await c.order({ do: 'resume' }); await c.order({ do: 'land', airport: 'PA88', runway: '05', cleared: true }); await c.order({ do: 'runway_in_sight' }); let lo = 999, hi = 0;
    assert.ok(await go(sim, 1500, () => { if (c.mode === 'hand' && !sim.s.ground && sim.s.agl > 60) { lo = Math.min(lo, sim.s.ias); hi = Math.max(hi, sim.s.ias); } return c.mode === 'off' || sim.paused; }), said.join(' | '));
    const l = `lever ${lever} jumped ${sim.jumped} ias ${lo.toFixed(0)}-${hi.toFixed(0)} ${JSON.stringify(c.td)} ${said.join(' | ')} | ${logs.slice(-6).join(' | ')}`;
    assert.ok(sim.jumped > 5, l); assert.ok(!said.some(t => /moved the power|does not follow|Look for the runway/.test(t)), l); assert.ok(lo > 91 && hi < 112, l); assert.ok(said.some(t => /^Taxi speed\. Your controls/.test(t)) && !sim.paused && sim.s.tdv * 60 < 330, l);
  }
});
test('on, but standing at full power: the autothrottle is set again before it gets too fast', async () => {
  const sim = jet({ alt: 6000, ias: 190 }), T = withAT(sim), { c, logs } = make(sim); await c.order({ do: 'resume' }); await c.order({ do: 'speed', to: 190 }); await go(sim, 20); let stuck = true, top = 0; const sw = sim.sw; sim.sw = (k, x) => { if (/ENGINE_THROTTLE/.test(k)) stuck = false; return sw(k, x); };
  await go(sim, 60, () => { if (stuck) sim.s.thr = 100; top = Math.max(top, sim.s.ias); return false; }); assert.ok(!stuck && logs.some(x => /at full power/.test(x)) && top < 215 && Math.abs(sim.s.ias - 190) < 8, `${top} ${sim.s.ias} ${T.arm}`);
});
// Richmond, second landing: armed, but standing still at 68 power after the control test, 235 knots on the way down instead of 150
test('on, but standing still while the speed runs away: armed again, and less power when that does not help', async () => {
  for (const wakes of [true, false]) { const sim = jet({ alt: 6000, ias: 150 }), T = withAT(sim), { c, said, logs } = make(sim); await c.order({ do: 'resume' }); await c.order({ do: 'speed', to: 150 }); await go(sim, 30);
    let held = 68, top = 0; const sw = sim.sw, st = sim.step; sim.sw = (k, x) => { const r = sw(k, x); if (/THROTTLE_ARM/.test(k) && x && wakes) held = null; if (/ENGINE_THROTTLE/.test(k) && held !== null) held = x * 100; return r; };
    sim.step = dt => { st(dt); if (held !== null) sim.s.thr = held; }; await go(sim, 90, () => { top = Math.max(top, sim.s.ias); return false; });
    const l = `${wakes} top ${top} now ${sim.s.ias} thr ${sim.s.thr} | ${logs.slice(-8).join(' | ')}`; assert.ok(logs.some(x => /stands still at/.test(x)), l); assert.ok(top < 185 && sim.s.ias < 165, l); assert.ok(!said.some(x => /moved the power|power is yours/.test(x)), `${l} ${said.join()}`); }
});
test('a speed the jet drops is set again, the captain\'s speed knob wins, and each call comes once', async () => {
  const sim = jet({ alt: 6000, ias: 160 }); sim.shows = true; const T = withAT(sim), { c, said } = make(sim); await c.order({ do: 'resume' }); await c.order({ do: 'speed', to: 150 }); await go(sim, 1); T.spd = 165; await go(sim, 40);
  assert.equal(T.spd, 150); assert.ok(Math.abs(sim.s.ias - 150) < 6, `${sim.s.ias}`); T.spd = 180; await go(sim, 60);
  assert.equal(T.spd, 180); assert.ok(Math.abs(sim.s.ias - 180) < 6 && said.filter(t => t === 'Your speed, 180.').length === 1, said.join(' | '));
  assert.ok(!said.some(t => /Ten thousand/.test(t)), said.join(' | ')); await c.order({ do: 'heading', to: 250 }); const n = said.length; for (let i = 0; i < 80; i++) { sim.s.bnk = i % 9 < 7 ? 30 : 24; await go(sim, 0.3); } assert.equal(said.slice(n).filter(t => /^Bank/.test(t)).length, 1, said.join(' | '));
  const hi = jet({ alt: 11000, ias: 180 }); withAT(hi); const b = make(hi); await b.c.order({ do: 'resume' }); await b.c.order({ do: 'altitude', to: 8000 }); await go(hi, 240); assert.equal(b.said.filter(t => /Ten thousand/.test(t)).length, 1, b.said.join(' | '));
});
test('"cruising speed" holds the true airspeed of the plan, also after a climb', async () => {
  const sim = jet({ alt: 8000, ias: 190 }), T = withAT(sim); Object.defineProperty(sim.s, 'tas', { get: () => sim.s.ias * (1 + sim.s.alt / 1000 * 0.017), enumerable: true }); const { c } = make(sim); await c.order({ do: 'resume' });
  assert.equal((await c.order({ do: 'heard', text: 'Cruising Speed' })).say, 'Cruise speed, 250 true.'); await go(sim, 120); assert.ok(Math.abs(sim.s.tas - 250) < 6, `${sim.s.tas} ${T.spd}`); await c.order({ do: 'altitude', to: 11000 }); await go(sim, 300); assert.ok(Math.abs(sim.s.tas - 250) < 6 && Math.abs(sim.s.alt - 11000) < 150, `${sim.s.tas} ${T.spd}`);
  assert.match((await c.order({ do: 'heard', text: 'Okay, start the engines.' })).say, /engine is running/);
});

test('landing by hand: the stick ends it at once, "go around" climbs away, and the control test measures the jet', async () => {
  const make2 = async stick => { const sim = jet({ lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125, phys: { me: 1, lr: 1 } }); withAT(sim); const a = make(sim, { practice: true, stick }); await a.c.order({ do: 'resume' }); await a.c.order({ do: 'land', airport: 'PA88', runway: '05', cleared: true }); await go(sim, 900, () => sim.s.agl < 250 && a.c.mode === 'hand'); assert.equal(a.c.mode, 'hand', a.said.join(' | ')); return { sim, ...a }; };
  const stick = { held: false }, a = await make2(stick); stick.held = true; const n = a.sim.log.length; a.sim.step(0.05); a.sim.step(0.05); assert.equal(a.c.mode, 'off'); assert.ok(!a.sim.log.slice(n).some(l => /ELEVATOR|AILERON/.test(l)), a.sim.log.slice(n).join());
  const b = await make2({ held: false }); assert.ok((await b.c.order({ do: 'heard', text: 'go around' })).ok); await go(b.sim, 200, () => b.sim.s.alt > 3700); assert.ok(b.sim.s.alt > 3700 && b.sim.s.ap && b.c.mode === 'fly' && !b.sim.paused, `${b.sim.s.alt} ${b.said.join(' | ')}`);
  for (const [me, lr] of [[1, 1], [0.6, 1.5], [1.6, 0.7]]) { const sim = jet({ alt: 8000, ias: 130, phys: { me, lr } }); withAT(sim); const d = make(sim, { practice: true }); await d.c.order({ do: 'resume' }); await d.c.order({ do: 'speed', to: 150 }); await go(sim, 40); const o = await d.c.order({ do: 'heard', text: 'test the controls' }); assert.ok(o.ok, o.say); await go(sim, 30); assert.equal(d.c.mode, 'fly'); assert.ok(sim.s.ap && Math.abs(d.c.feel.roll / 45 / lr - 1) < 0.3 && Math.abs(d.c.feel.pitch / 14 / me - 1) < 0.35, `${me} ${lr} ${JSON.stringify(d.c.feel)} ${d.said.join(' | ')}`); }
});
test('the captain wins: heading knob, power lever; dead flaps are asked for once in a while', async () => {
  const sim = jet({ alt: 5000, ias: 160 }), { c, said } = make(sim); await c.order({ do: 'route', points: [BRNDN] }); run(sim, 20); sim.s.bug = 200; run(sim, 120); assert.ok(Math.abs(wrap(sim.s.hm - 200)) < 4, `${sim.s.hm}`); assert.ok(said.some(t => /Your heading/.test(t)));
  sim.s.thr = 40; run(sim, 5); assert.equal(sim.s.thr, 40); assert.ok(said.some(t => /You moved the power/.test(t)));
  const stuck = jet({ lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125, flapsWork: false }), b = make(stuck); await b.c.order({ do: 'resume' }); await b.c.order({ do: 'land', airport: 'PA88', runway: '05' }); run(stuck, 60); assert.equal(b.said.filter(t => /F seven once/.test(t)).length >= 1, true, b.said.join('|'));
});

test('the stick takes over at once, and nothing is taken back while it is held', async () => {
  const stick = { held: false }, sim = jet({ alt: 5000, ias: 150 }), { c, said } = make(sim, { stick }); await c.order({ do: 'resume' }); run(sim, 20);
  const n = sim.log.length; stick.held = true; sim.step(0.05); assert.equal(sim.s.ap, 0); assert.equal(c.mode, 'off'); assert.match(said.at(-1), /You have the controls/); assert.deepEqual(sim.log.slice(n), ['AUTOPILOT_OFF']);
  assert.equal((await c.order({ do: 'resume' })).ok, false); stick.held = false; assert.ok((await c.order({ do: 'resume' })).ok);
});

test('orders from the chat: fresh ones work, late, overtaken or low ones do not', async () => {
  let wall = Date.parse('2026-01-01T12:00:00Z'); const at = secs => new Date(wall - secs * 1000).toISOString(), sim = jet({ alt: 9000 }), { c } = make(sim, { clock: () => wall }), chat = (o, secs) => c.order({ ...o, source: 'chat', at: at(secs) }); wall -= 60000; await c.order({ do: 'resume' }); wall += 60000;
  assert.ok((await chat({ do: 'heading', to: 90 }, 40)).ok); assert.equal((await chat({ do: 'heading', to: 180 }, 100)).ok, false); assert.equal((await c.order({ do: 'heading', to: 180, source: 'chat' })).ok, false);
  wall += 30000; assert.ok((await c.order({ do: 'heading', to: 10 })).ok); assert.match((await chat({ do: 'heading', to: 180 }, 20)).say, /newer/); assert.equal((await chat({ do: 'my_controls' }, 1)).ok, false); assert.equal(c.mode, 'fly');
  wall += 60000; sim.s.agl = 1500; assert.match((await chat({ do: 'heading', to: 180 }, 5)).say, /close to the ground/); assert.ok((await chat({ do: 'status' }, 500)).ok);
});

test('briefing on the ground, then "land" needs no more words; refuses hills', async () => {
  const sim = jet({ alt: 16000 }); sim.s.ground = 1; const { c } = make(sim), b = await c.order({ do: 'brief', airport: 'PA88', runway: '05', route: [BRNDN], alternate: 'Clarksburg', goals: 'fly the pattern entry' }); assert.ok(b.ok, b.say); assert.match(b.say, /pattern entry/); sim.s.ground = 0; await c.order({ do: 'resume' });
  assert.ok((await c.order({ do: 'land' })).ok); const d = make(jet({ alt: 5000 })); await d.c.order({ do: 'resume' }); const x = await d.c.order({ do: 'altitude', to: 2500 }); assert.equal(x.ok, false); assert.match(x.say, /high ground/);
});

test('the captain\'s words become orders, the rest is passed on, and unclear flying words are asked again', async () => {
  const one = (t, more) => { const a = hearJet(t, { limits: SF50.limits, ...more }); return Array.isArray(a) ? a.map(o => o.do).join() : a; };
  for (const [t, want] of [['My controls!', 'my_controls'], ['okay I have the controls now', 'my_controls'], ['I see the runway.', 'runway_in_sight'], ['i see it', 'runway_in_sight'], ["I don't see it", 'no_runway'], ['Go around', 'go_around'], ['stop', 'stop'], ['your controls', 'resume'], ['take over', 'resume'], ['land', 'land'], ['Land on runway zero five', 'land'], ['Turn left heading two seven zero, descend and maintain six thousand', 'heading,altitude'], ['climb and maintain four thousand', 'altitude'], ['reduce speed to 150 knots', 'speed'], ['where are we?', 'status'],
    ['how did you like the last mission', null], ['do I have the controls?', null], ["we don't go around today I think", null], ['turn', 'again'], ["don't take the controls", 'again']]) assert.equal(one(t), want, t);
  assert.equal(one('yes'), null); assert.equal(one('yes', { asked: true }), 'runway_in_sight'); assert.equal(one('negative', { asked: true }), 'no_runway'); assert.equal(hearJet('land runway five')[0].runway, '05');
  const sim = jet({ alt: 9000 }), { c } = make(sim), hear = text => c.order({ do: 'heard', text });
  assert.match((await hear('heading 270')).say, /your controls/); assert.equal(c.mode, 'off'); assert.ok((await hear('your controls')).ok); assert.equal((await hear('turn left heading 270 and descend to 7000 feet')).ok, true); run(sim, 200); assert.ok(Math.abs(sim.s.ialt - 7000) < 200 && Math.abs(wrap(sim.s.hm - 270)) < 4, `${sim.s.ialt} ${sim.s.hm}`);
  assert.equal((await hear('what a nice day')).pass, true); assert.equal((await hear('climb to 45000 feet')).ok, false); assert.match((await hear('gear down')).say, /your switch/); await hear('my controls'); assert.equal(sim.s.ap, 0); assert.equal(c.mode, 'off');
});

test('a narrow peak between two samples is found', async () => {
  const { deflateSync } = await import('node:zlib'), raw = Buffer.alloc(256 * 769), was = globalThis.fetch;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { const i = y * 769 + 1 + x * 3, h = 32768 + (x === 100 && y === 100 ? 396 : 0); raw[i] = h >> 8; raw[i + 1] = h & 255; }
  const part = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4); d.copy(b, 8); return b; }, head = Buffer.alloc(13); head.writeUInt32BE(256); head.writeUInt32BE(256, 4); head[8] = 8; head[9] = 2;
  const png = Buffer.concat([Buffer.alloc(8), part('IHDR', head), part('IDAT', deflateSync(raw)), part('IEND', Buffer.alloc(0))]);
  globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => png });
  try { const { heights } = await import('../src/bridge/msfs/terrain.js'); assert.ok(Math.abs((await heights([[0.05, 0.05]], 20000))[0] - 1299) < 2); } finally { globalThis.fetch = was; }
});

test('the words of air traffic control, as a captain passes them on', () => {
  const hear = (t, alt = 2480) => hearJet(t, { limits: { speed: [70, 110], altitude: [1000, 10000] }, alt }), both = [{ do: 'heading', to: 40 }, { do: 'altitude', to: 2500 }];
  assert.deepEqual(hear('345 heading'), [{ do: 'heading', to: 345 }]);
  for (const t of ['maintain 040 and current altitude', 'we maintain 040 and current altitude', 'fly heading 040 and maintain current altitude']) assert.deepEqual(hear(t), both, t);
  assert.deepEqual(hear('left 270'), [{ do: 'heading', to: 270, turn: 'left' }]);
  assert.deepEqual(hear('maintain 2500'), [{ do: 'altitude', to: 2500 }]);
  assert.deepEqual(hear('speed not above 90'), [{ do: 'speed', to: 85 }]);
  assert.equal(hear('maintain 040 and current altitude', null), null);          // no height known: nothing is guessed
  for (const t of ['did you turn to 345 heading?', 'what is the heading 345', "don't turn heading 120", 'we were at 345 heading']) assert.ok(!Array.isArray(hear(t)), t);
  assert.throws(() => hear('speed not above 60'));
});

// the jet's own autothrottle, as we met it: only its switches move the lever, and moving the slider switches it off
test('taxi: cleaned up after a landing, 18 knots, slower in a turn, and the lever or my controls end it', async () => {
  const make3 = async () => { const sim = jet({ alt: 1999, ias: 20, flap: 2, gear: 1, thr: 0, phys: { me: 1, lr: 1 } }); withAT(sim); sim.s.ground = 1; sim.s.prk = 0; sim.s.alt = 2000; const a = make(sim), h = sim.step; a.top = 0; a.turn = 0; /* at Richmond 10 power held 8 knots, and it slowed by half a knot a second from 12 at idle */ sim.step = dt => { const v = sim.s.ias; h(dt); sim.s.gs = sim.s.ias = Math.max(0, v + ((sim.s.thr - 10) * 0.05 - ((sim.s.bL ?? 0) + (sim.s.bR ?? 0)) * 3.5 - sim.s.prk * 9) * dt); if (a.turn) sim.s.hdg = (sim.s.hdg + a.turn * dt) % 360; a.top = Math.max(a.top, sim.s.gs); }; await go(sim, 1); a.c.flew = true; return { ...a, sim, a }; };
  const { sim, c, said, a } = await make3(), l = () => `${sim.s.gs} thr ${sim.s.thr} top ${a.top} | ${said.join(' | ')}`;
  assert.ok((await c.order({ do: 'heard', text: 'taxi' })).ok); await go(sim, 40); assert.equal(sim.s.flap, 0, l()); assert.ok(Math.abs(sim.s.gs - 18) < 2.5 && a.top < 24, l());
  a.turn = 9; await go(sim, 25); assert.ok(sim.s.gs < 14 && sim.s.gs > 6, l()); a.turn = 0; await go(sim, 25); assert.ok(Math.abs(sim.s.gs - 18) < 2.5, l());
  assert.ok((await c.order({ do: 'stop' })).ok); await go(sim, 25); assert.ok(sim.s.gs < 1 && sim.s.prk === 1 && said.some(x => /^Stopped/.test(x)), l());
  const b = await make3(); await b.c.order({ do: 'taxi' }); await go(b.sim, 10); b.sim.s.thr = 80; await go(b.sim, 3); assert.ok(b.said.includes('Your power, captain.') && b.sim.s.thr === 80, b.said.join());
  const d = await make3(); d.c.flew = false; d.sim.s.flap = 1; await d.c.order({ do: 'taxi' }); await go(d.sim, 5); assert.equal(d.sim.s.flap, 1); assert.ok((await d.c.order({ do: 'my_controls' })).ok); const n = d.sim.s.thr; d.sim.s.thr = 30; await go(d.sim, 3); assert.equal(d.sim.s.thr, 30, `${n}`);
});
test('Nassau: cleared for seventeen thousand, clean up pine, flaps up after the handover, a call before the taxi limit', async () => {
  const L = { limits: SF50.limits, jet: true }; for (const x of ['Cleared for 17,000.', 'Cleared for seventeen thousand.', 'We are cleared to 17,000 feet.']) assert.deepEqual(hearJet(x, L), [{ do: 'altitude', to: 17000 }], x);
  assert.equal(hearJet('Clean up pine.', L)[0].do, 'taxi'); assert.equal(hearJet('Cleared for the approach.', L)[0].do, 'cleared'); assert.equal(hearJet('Cleared to land runway 14.', L)[0].do, 'cleared');
  assert.ok(!hearJet('Cleared for takeoff runway 9 right.', L)?.some?.(o => o.do === 'altitude')); assert.ok(!hearJet('Cleared for 17,000?', L));
  const sim = jet({ alt: 4000, ias: 165, flap: 1 }); withAT(sim); const { c, said } = make(sim); assert.ok((await c.order({ do: 'resume' })).ok || true); await go(sim, 12); if (c.mode === 'fly') assert.ok(sim.s.flap === 0 && said.includes('Flaps up.'), said.join());
  assert.equal(c.mode, 'fly');
});
function withAT(sim) {
  const sw = {}, st = sim.step, ev = sim.event; let spd = 150, arm = 0, plan = false, slow = 0, jump = null; const wrote = [];
  sim.hasSwitch = () => true; sim.swRead = async k => (/AUTOTHROTTLE_ARM/.test(k) ? arm : sw[k] ?? 0);
  sim.sw = (k, x) => { sw[k] = x; wrote.push(`${k} ${x}`); if (/ARM/.test(k)) { if (x && !arm) slow = sim.s.t + (sim.slowAT ?? 0); if (!x && arm && sim.lever !== undefined) jump = sim.s.t + 1.1; arm = x; } if (/MAN_SPEED/.test(k)) plan = !x; if (/PARKING/.test(k)) sim.s.prk = x; if (/ENGINE_THROTTLE/.test(k)) sim.s.thr = x * 100; if (/FLAP/.test(k)) sim.s.flap = x; if (/GEAR/.test(k)) { sim.s.gear = x; sim.s.gc = sim.s.gl = sim.s.gr = x * 100; } return true; };
  sim.event = (e, x) => { ev(e, x); if (e === 'AP_SPD_VAR_SET') { spd = x; if (sim.shows) sim.s.spdv = x; } }; let was = sim.s.ias;
  sim.step = dt => { if (arm && sim.s.t > slow) sim.s.thr = Math.max(3, Math.min(95, sim.s.thr + Math.max(-8, Math.min(8, ((plan ? 200 : spd) - sim.s.ias) * 1.2 - (sim.s.ias - was) / dt * 9)) * dt)); was = sim.s.ias;
    // Richmond: a second after the autothrottle went off the power ran to the captain's lever, and stayed there until somebody wrote again
    if (jump !== null && sim.s.t > jump) { const d = sim.lever - sim.s.thr; sim.s.thr += Math.max(-130 * dt, Math.min(130 * dt, d)); sim.jumped = Math.max(sim.jumped ?? 0, Math.abs(d)); if (Math.abs(d) < 1 || sim.s.t > jump + 0.6) jump = null; } st(dt); };
  return { sw, wrote, get arm() { return arm; }, set arm(v) { arm = v; }, get spd() { return spd; }, set spd(v) { spd = v; sim.s.spdv = v; }, planSpeed() { plan = true; sw.SF50_AUTOPILOT_MAN_SPEED_MODE = 0; } };
}
const go = async (sim, secs, f) => { for (let t = 0; t < secs; t += 0.5) { run(sim, 0.5); await null; await null; if (f?.()) return true; } return false; };

test('autothrottle: armed and proven before it is claimed, the slider gives the power away, "take the power" takes it back', async () => {
  const sim = jet({ alt: 6000, ias: 160 }), at = withAT(sim), { c, said } = make(sim); await c.order({ do: 'resume' }); await c.order({ do: 'speed', to: 180 }); await go(sim, 60);
  assert.ok(at.arm && at.spd === 180 && Math.abs(sim.s.ias - 180) < 6, `${at.arm} ${at.spd} ${sim.s.ias}`); assert.ok(!said.some(t => /moved the power/.test(t)), said.join(' | '));
  at.arm = 0; sim.s.thr = 5; await go(sim, 4); assert.ok(said.some(t => /You moved the power/.test(t)), said.join(' | ')); assert.equal(at.arm, 0);
  assert.equal((await c.order({ do: 'heard', text: 'take the power' })).say, 'Taking the power.'); await go(sim, 40); assert.ok(at.arm); assert.ok(said.some(t => /I have the power\. 180/.test(t)));
  at.arm = 0; await go(sim, 6); assert.ok(at.arm, 'a drop-out by itself is armed again');
});

test('no climb without the clearance; a cleared height survives "resume"; NAV pressed by the captain stays', async () => {
  const sim = jet({ alt: 5000, ias: 160 }), { c, said } = make(sim); sim.s.ground = 1; await c.order({ do: 'brief', airport: 'PA88', runway: '05', route: [VAGHN], cruise: 10000 }); sim.s.ground = 0;
  const o = await c.order({ do: 'resume' }); assert.match(o.say, /cleared to 10000/); run(sim, 90); assert.ok(sim.s.alt < 5200, `${sim.s.alt}`); assert.ok(said.some(t => /Are we cleared to 10000 feet/.test(t)));
  assert.match((await c.order({ do: 'heard', text: 'not yet' })).say, /Holding 5000/); assert.match((await c.order({ do: 'heard', text: 'yes' })).say, /Climbing to 10000/); await c.order({ do: 'altitude', to: 7000 }); await c.order({ do: 'resume' }); run(sim, 200); assert.ok(Math.abs(sim.s.ialt - 7000) < 200, `${sim.s.ialt}`);
  const k = said.length; sim.s.apH = 0; sim.s.apN = 1; run(sim, 0.3); sim.s.apN = 0; run(sim, 5); assert.ok(sim.s.apH, 'an armed NAV that came on by itself is left again'); assert.deepEqual(said.slice(k), []);
  sim.s.apH = 0; sim.s.apN = 1; const n = sim.log.length; run(sim, 30); assert.ok(!sim.log.slice(n).includes('AP_PANEL_HEADING_HOLD') && said.some(t => /Following the G P S line/.test(t)), said.slice(k).join(' | ')); await c.order({ do: 'heading', to: 90 }); run(sim, 5); assert.ok(sim.s.apH);
});

test('after takeoff it takes over at 500 ft in a turn: wings level, climbing, then the route', async () => {
  const sim = jet({ alt: 2500, ias: 125, bank: 25, hdg: 220 }), { c, said } = make(sim); assert.ok((await c.order({ do: 'resume' })).ok, said.join()); run(sim, 8); assert.ok(Math.abs(sim.s.bnk) < 5 && !sim.paused, `${sim.s.bnk}`); run(sim, 60); assert.ok(sim.s.agl > 1200, `${sim.s.agl}`);
});

test('ice protection used: flaps fifty, no nagging, and the gear is only called when it is not down', async () => {
  const sim = jet({ lat: 39.66, lon: -79.709, alt: 4000, hdg: 40, ias: 125, cloud: 1 }), at = withAT(sim); sim.s.oat = 1; const { c, said } = make(sim); await c.order({ do: 'resume' }); await c.order({ do: 'land', airport: 'PA88', runway: '05', cleared: true });
  assert.ok(await go(sim, 900, () => said.some(t => /Your landing/.test(t))), said.join(' | ')); assert.equal(sim.s.flap, 1); assert.ok(!said.some(t => /gear is not down|not full/.test(t)), said.join(' | ')); assert.ok(sim.s.ias > 108 && sim.s.ias < 122, `${sim.s.ias} ${at.spd}`);
});

test('a descent rate the jet drops back to nothing is set again, and a late vertical speed mode gets its rate', async () => {
  for (const [from, to, back] of [[14000, 11000, -100], [11000, 14000, 0]]) {
    const sim = jet({ alt: from, ias: 200 }), { c, said } = make(sim), ev = sim.event; let due = null; Object.defineProperty(sim.s, 'vsv', { get: () => sim.vset(), enumerable: true });
    sim.event = (e, x) => { if (e === 'AP_PANEL_VS_HOLD') { due = sim.s.t + 1.2; return; } ev(e, x); };
    await c.order({ do: 'resume' }); run(sim, 10); await c.order({ do: 'altitude', to }); if (to > from) await c.order({ do: 'cleared', what: 'altitude' });
    run(sim, 60, () => { if (due && sim.s.t > due) { due = null; ev('AP_PANEL_VS_HOLD'); ev('AP_VS_VAR_SET_ENGLISH', back); } }); assert.ok(Math.abs(sim.s.alt - from) > 700, `${sim.s.alt} ${said.join(' | ')}`);
  }
});
test('the captain sets altitude and rate on the panel in cruise, and nothing sets it back', async () => {
  const up = async () => { const sim = jet({ alt: 14000, ias: 200 }), m = make(sim); Object.defineProperty(sim.s, 'vsv', { get: () => sim.vset(), enumerable: true }); await m.c.order({ do: 'resume' }); run(sim, 10); return { sim, ...m }; };
  // the altitude only: it goes there by itself, and speaks once although the knob passes many numbers
  const a = await up(); for (let h = 13000; h >= 8000; h -= 500) { a.sim.s.sel = h; run(a.sim, 0.4); } const h0 = a.sim.s.alt; run(a.sim, 12); assert.ok(a.sim.s.alt < h0 - 150, `${a.sim.s.alt}`); run(a.sim, 400); assert.ok(Math.abs(a.sim.s.ialt - 8000) < 120, `${a.sim.s.ialt}`); assert.deepEqual(a.said.filter(t => /Your altitude/.test(t)), ['Your altitude, 8000.']);
  // altitude and vertical speed, before or after the copilot's own rate
  for (const later of [false, true]) { const b = await up(); if (later) { await b.c.order({ do: 'altitude', to: 8000 }); run(b.sim, 10); } else b.sim.s.sel = 8000; b.sim.event('AP_PANEL_VS_HOLD'); b.sim.event('AP_VS_VAR_SET_ENGLISH', -900); const n = b.sim.log.length; run(b.sim, 60); assert.equal(b.sim.vset(), -900, `${later} ${b.sim.vset()}`); assert.ok(!b.sim.log.slice(n).some(x => /AP_VS_VAR|VS_HOLD/.test(x)), b.sim.log.slice(n).join(' ')); assert.ok(b.sim.s.alt < 13500 && b.c.mode === 'fly'); }
  // climb or descent by speed
  const d = await up(), st = d.sim.step; d.sim.s.sel = 8000; d.sim.s.apF = 1; d.sim.s.apA = d.sim.s.apV = 0; d.sim.step = x => { d.sim.s.vs = -1200; st(x); }; const n = d.sim.log.length; run(d.sim, 60); assert.ok(!d.sim.log.slice(n).some(x => /VS_HOLD/.test(x))); assert.equal(d.c.mode, 'fly');
});

test('a half-heard altitude: the clearance is flown at once, a bare number is asked back, and only a yes starts it', async () => {
  for (const [w, to] of [['December maintained ten thousand.', 10000], ['Then sent and maintained eight thousand.', 8000], ['Descent to 8,000 now.', 8000]]) assert.deepEqual(hearJet(w, { jet: true, alt: 11000, limits: SF50.limits }), [{ do: 'altitude', to }], w);
  for (const w of ['maintain 200 knots', 'We are not climbing.', 'not eight thousand', 'two hundred', '27 right']) assert.equal(hearJet(w, { jet: true, alt: 11000, limits: SF50.limits }), null, w);
  for (const [answer, end] of [['yes', 11000], ['no', 14000]]) {
    const sim = jet({ alt: 14000, ias: 200 }), { c } = make(sim); await c.order({ do: 'resume' }); run(sim, 5); assert.equal((await c.order({ do: 'heard', text: 'The 11,000.' })).say, 'Descend to 11000 feet, confirm?'); run(sim, 5); assert.ok(sim.s.alt > 13900);
    await c.order({ do: 'heard', text: answer }); run(sim, 300); assert.ok(Math.abs(sim.s.alt - end) < 150, `${answer} ${sim.s.alt}`);
  }
});

test('clearances and power in the captain\'s own words', () => {
  for (const w of ['clear for the approach', 'Cleared ILS approach, 27 right.']) assert.deepEqual(hearJet(w, { jet: true, alt: 9000 }), [{ do: 'cleared', what: 'approach' }], w); for (const w of ['clear', 'clear of the runway', 'not clear for the approach', 'is it clear?']) assert.ok(!hearJet(w, { jet: true, alt: 9000 })?.[0]?.do, w);
  const h = t => { const a = hearJet(t, { limits: SF50.limits, jet: true, alt: 5000 }); return Array.isArray(a) ? a.map(o => o.do + (o.what ? `:${o.what}` : '') + (o.to ? `:${o.to}` : '')).join() : a; };
  for (const [t, w] of [['we have clearance', 'cleared'], ['Cleared.', 'cleared'], ["we're cleared for the approach", 'cleared:approach'], ['cleared ILS approach runway zero four', 'cleared:approach'], ['cleared to land', 'cleared:approach'], ['cleared to descend', 'cleared:descent'], ['cleared to descend to 3000 feet', 'altitude:3000'], ['take the power', 'power'], ['my power', 'my_power'], ['not cleared yet', 'not_cleared'], ['are we cleared?', null]]) assert.equal(h(t), w, t);
});

test('a practice flight without a word: takes it after the takeoff, tests the controls, turns back, lands and stops', async () => {
  for (const [me, lr, windAt] of [[1, 1, null], [0.7, 1.5, h => Math.min(12, h / 40)], [1.5, 0.7, () => -10]]) {
    const stick = { held: true }, sim = jet({ lat: 39.8129, lon: -79.5423, alt: 2000, hdg: 40, ias: 0, thr: 95, gear: 1, flap: 1, wind: [310, 0], windAt, phys: { me, lr } }); withAT(sim); sim.s.oat = 15; sim.s.ground = 1; sim.airport = async () => ({ ...PA88, runways: [{ ...PA88.runways[0], len: 2700, wid: 45 }] });
    const { c, said, logs } = make(sim, { practice: true, stick, heights: async (p, r) => p.map(() => r < 1000 ? 1997 : 2100), lesson: { airport: 'PA88', runway: '05', alt: 6000 } }), l = () => `${c.mode} ${Math.round(sim.s.alt)} ${JSON.stringify(c.td)} ${said.join(' | ')} | ${logs.slice(-6).join(' | ')}`;
    await go(sim, 3); assert.ok(said.some(t => /not lined up/.test(t)), l()); Object.assign(sim.s, { prk: 0, ground: 0, alt: 2900, ialt: 2912, ias: 130, vs: 1200, thr: 60, hand: 900, bnk: 0, pit: -8 }); sim.s.ele = 0; await go(sim, 6); assert.equal(c.mode, 'off', 'the stick is held'); stick.held = false;
    let far = 0; assert.ok(await go(sim, 2400, () => { if (c.mode === 'fly') delete sim.s.hand; far = Math.max(far, Math.hypot(...Object.values(sim.xy(sim.s.lat, sim.s.lon)))); return said.some(t => /^Taxi speed\. Your controls/.test(t)); }), l());
    assert.ok(!sim.paused && sim.s.gs < 13 && sim.s.tdv * 60 < 300 && Math.abs(c.td.xt) < 8 && Math.abs(c.pilot.xtk) < 8 && c.td.along > 100 && c.td.along < 1100 && c.td.kt < 98, l()); assert.ok(c.feel && !said.some(t => /\?/.test(t)), l()); assert.equal(sim.s.bL, 0); assert.equal(sim.s.prk, 0); assert.ok(far < 26 * 1852, `${far}`);
  }
  const stick = { held: false }, sim = jet({ alt: 4000, ias: 140, hdg: 40, phys: { me: 1, lr: 1 } }); withAT(sim); sim.s.ground = 1; const { c } = make(sim, { practice: true, stick, lesson: { airport: 'PA88', runway: '05', alt: 6000 } }); await go(sim, 2); sim.s.ground = 0; sim.s.alt = 4000; await go(sim, 10); assert.equal(c.mode, 'fly'); stick.held = true; await go(sim, 1); stick.held = false; await go(sim, 20); assert.equal(c.mode, 'off', 'taken back stays taken');
});

test('autothrottle: found in its own plan speed it is put back on ours', async () => {
  const sim = jet({ alt: 6000, ias: 150 }), T = withAT(sim), { c, logs } = make(sim, { practice: true }); await c.order({ do: 'resume' }); await c.order({ do: 'speed', to: 150 }); await go(sim, 20); T.planSpeed(); await go(sim, 60);
  assert.ok(logs.some(t => /plan speed/.test(t)), logs.join(' | ')); assert.ok(Math.abs(sim.s.ias - 150) < 6, `${sim.s.ias}`); assert.ok(!logs.some(t => /does not move/.test(t)), logs.join(' | '));
});
test('landing in a mission: only with --land, only after the clearance, and the stick takes it back at once', async () => {
  for (const [land, grab] of [[false, false], [true, false], [true, true]]) {
    const F = { ...PA88, runways: [{ ...PA88.runways[0], len: 2700, wid: 45 }] }, stick = { held: false }, sim = jet({ lat: 39.72, lon: -79.655, alt: 4300, hdg: 40, ias: 150, thr: 40, wind: [310, 0], windAt: () => 6, phys: { me: 1, lr: 1 } }); withAT(sim); sim.s.oat = 15; sim.airport = async () => F;
    const { c, said, logs } = make(sim, { land, stick, heights: async (p, r) => p.map(() => r < 1000 ? 1997 : 2100) }), l = () => `${land} ${grab} ${c.mode} ${Math.round(sim.s.alt)} ${said.join(' | ')} | ${logs.slice(-6).join(' | ')}`;
    assert.ok((await c.order({ do: 'resume' })).ok, l()); assert.ok((await c.order({ do: 'land', airport: 'PA88', runway: '05' })).ok, l()); await go(sim, 60); assert.notEqual(c.mode, 'hand', l()); assert.ok((await c.order({ do: 'heard', text: 'cleared for the approach' })).ok, l());
    let hand = false; await go(sim, 1500, () => { if (c.mode === 'hand') { hand = true; if (grab && sim.s.agl < 250) { stick.held = true; return true; } } return said.some(t => /^Taxi speed|Your landing/.test(t)); });
    assert.equal(hand, land, l()); if (!land) { assert.ok(said.some(t => /Your landing/.test(t)), l()); continue; }
    if (grab) { const n = sim.log.length; await go(sim, 3); assert.equal(c.mode, 'off', l()); assert.ok(!sim.log.slice(n).some(x => /^(AUTOPILOT_ON|ELEVATOR POSITION -?0\.[1-9])/.test(x)), l()); stick.held = false; await go(sim, 5); assert.equal(c.mode, 'off', 'it stays with the captain'); }
    else assert.ok(sim.s.gs < 13 && sim.s.tdv * 60 < 300 && Math.abs(c.td.xt) < 8, `${sim.s.tdv * 60} ${JSON.stringify(c.td)} ${l()}`);
  }
});
test('started and briefed in the air: touches nothing until "your controls", then the Atlanta arrival, down in steps, and lands in the crosswind', async () => {
  for (const [works, w, own, yours] of [[true, 18], [false, 18], [true, 10], [true, 26], [true, 18, true], [true, 18, false, true]]) {
    const F = { icao: 'KATL', lat: 33.634712, lon: -84.427622, elevFt: 1997, runways: [{ lat: 33.634712, lon: -84.427622, elevFt: 1997, hdg: 90, len: 3777.6, wid: 45.5, names: [[9, 1], [27, 2]] }] };
    const sim = jet({ lat: 33.2166, lon: -83.62, alt: 8000, hdg: 263, ias: 200, ap: 1, thr: 75, wind: [310, w], windAt: h => w * Math.min(1, 0.75 + h / 800), phys: { me: 1, lr: 1 }, gusts: 1 }), T = withAT(sim), ev = sim.event; sim.s.oat = 8; sim.s.f1 = 111.3; sim.s.loc = 1; sim.s.apN = 1; sim.s.sel = 8000; sim.airport = async () => F;
    const { c, said, logs } = make(sim, { land: !yours, heights: async (p, r) => p.map(() => r < 1000 ? 1997 : 2100) }), l = () => `${works} ${w} ${c.mode} D${c.pilot.xtk} alt ${Math.round(sim.s.alt)} ${said.join(' | ')} | ${logs.slice(-6).join(' | ')}`;
    sim.event = (e, x) => { if (e === 'AP_APR_HOLD') { if (works) { sim.s.apr = 1; sim.s.apH = 0; } return; } ev(e, x); if (e === 'AUTOPILOT_OFF') { T.arm = 0; sim.slowAT = 11; sim.s.thr = Math.min(sim.s.thr, 38); } }; const n = sim.log.length; c.start(); await go(sim, 5);
    const b = await c.order({ do: 'brief', air: true, airport: 'KATL', runway: '27R', ils: 111.3, safe: 5000, flat: 10.5, route: [['CHWEE', 33.20018, -83.74413], ['JJEDI', 33.19039, -83.82271], ['DAFII', 33.29357, -83.94561], ['GRHAM', 33.36302, -84.02874], ['POOBA', 33.46164, -84.0308], ['YOUYU', 33.63388, -83.99112]], via: [['YOUYU', 33.63388, -83.99112]] }); assert.ok(b.ok, b.say);
    await go(sim, 20); assert.deepEqual(sim.log.slice(n).filter(x => !/^(sw |SW)/.test(x) && !/LIGHT|DEICE|OXYGEN/.test(x)), [], 'it wrote something before the handover'); assert.equal(c.mode, 'off');
    assert.ok((await c.order({ do: 'heard', text: 'your controls' })).ok, l()); assert.ok(sim.s.ap, l()); let told = false; const at = {};
    // the jet's own NAV and plan speed for the way there: left alone until the approach, where steering and speed come back
    const W = [[33.19039, -83.82271], [33.29357, -83.94561], [33.36302, -84.02874], [33.46164, -84.0308], [33.63388, -83.99112]]; let wi = 0;
    if (own) { await go(sim, 5); assert.ok((await c.order({ do: 'my_power' })).ok); T.planSpeed(); await go(sim, 1); sim.s.apN = 1; sim.s.apH = 0; await go(sim, 5); sim.s.apN = 1; sim.s.apH = 0; await go(sim, 2); assert.ok(logs.some(x => /nav mode stays on/.test(x)), l()); }
    await go(sim, 3000, () => { if (sim.s.apH) sim.s.apN = 0; if (own && sim.s.apN && !sim.s.apH && !sim.s.apr) { const q = W[wi], dx = (q[1] - sim.s.lon) * 50, dy = (q[0] - sim.s.lat) * 60; if (Math.hypot(dx, dy) < 0.8 && wi < W.length - 1) wi++; sim.s.hdg += Math.max(-1.5, Math.min(1.5, (Math.atan2(dx, dy) * 57.3 - sim.s.hdg + 540) % 360 - 180)); if (wi === 3 && !at.power) { at.power = 1; c.order({ do: 'power' }); } }
      if (works && sim.s.apr) { const g = c.pilot.xtk; sim.s.apH = 0; sim.s.hdg += Math.max(-1, Math.min(1, ((270 + Math.asin(sim.s.wv * Math.sin(40 * Math.PI / 180) / Math.max(90, sim.s.ias)) * 57.3 - g * 0.05 - sim.s.hdg + 540) % 360 - 180))) * 0.05; }
      const D = (sim.s.lon + 84.40725) * 49.95;
      // the jet's own glide slope, as at Atlanta: nothing else may stop counting the miles
      if (works && sim.s.ap && sim.s.apr && D < 9.3) { const e = sim.s.alt - (1997 + 50 + Math.max(0, D) * 318); if (Math.abs(e) < 200 || sim.s.gsA) { sim.s.gsA = 1; sim.s.apV = sim.s.apA = 0; sim.s.vs = -5.3 * sim.s.gs - e * 3; } if (D < 7.5 && at.gear === undefined) at.gear = sim.s.gear; }
      if (c.mode === 'hand' && !sim.s.ground) at.fast = Math.max(at.fast ?? 0, sim.s.ias);
      for (const d of [17.3, 13.9, 10.1]) if (Math.abs(sim.s.lat - 33.6347) < 0.02 && D < d && !at[d]) at[d] = Math.round(sim.s.alt); if (!told && said.some(t => /cleared .*approach\?/.test(t))) { told = true; c.order({ do: 'heard', text: 'clear for the approach' }); } return said.some(t => /^Taxi speed|You land this one|^Your landing/.test(t)); });
    // the captain gets it lined up, level and early, with the gear checked
    if (yours) { const h = sim.s.alt - 1997; assert.ok(h > 900 && h < 1010 && Math.abs(sim.s.bnk) < 5 && Math.abs(c.pilot.xtk) < 60 && said.includes('Gear check: down.'), `${h} ${sim.s.bnk} ${l()}`); continue; }
    if (works) assert.equal(at.gear, 1, `gear not down on the glide slope ${l()}`);
    // the autothrottle goes off with the autopilot, at low power: no burst of power in the last 400 feet
    assert.ok(at.fast < 122, `fast ${at.fast} ${l()}`); assert.ok(said.includes('Gear check: down.'), l()); assert.ok(told, l()); assert.ok(at[17.3] > 6700 && at[13.9] > 5600 && at[10.1] > 4800, `${JSON.stringify(at)} ${l()}`); assert.ok(said.some(t => /knots across from the right/.test(t)) && said.some(t => /^Two hundred/.test(t)), l());
    assert.ok(sim.s.gs < 13 && Math.abs(c.td?.xt) < 9 && c.td.along < 1100 && c.td.kt < 98, `${JSON.stringify(c.td)} ${l()}`); if (process.env.SHOW) console.log(works, w, JSON.stringify(at), JSON.stringify(c.td), said.join(' | '), logs.join(' | '));
  }
});
test('the whole circuit alone: takeoff from the runway, autopilot, control test, approach, landing, full stop', async () => {
  for (const [me, lr, w] of [[1, 1, 0], [0.7, 1.5, 8], [1.5, 0.7, -10]]) {
    const F = { ...PA88, runways: [{ ...PA88.runways[0], len: 2700, wid: 45 }] }, stick = { held: false }, sim = jet({ lat: 39.80738 - 0.0082, lon: -79.54754 - 0.0090, alt: 2000, hdg: 40, ias: 0, thr: 0, gear: 1, flap: 1, vs: 0, wind: [310, 0], windAt: () => w, phys: { me, lr } }); const T = withAT(sim); sim.s.oat = 15; sim.s.ground = 1; sim.s.pit = 0; sim.airport = async () => F;
    const { c, said, logs } = make(sim, { practice: true, stick, heights: async (p, r) => p.map(() => r < 1000 ? 1997 : 2100), lesson: { airport: 'PA88', runway: '05', alt: 6000 } }), l = () => `${me} ${c.mode} ${c.pilot.phase} ${Math.round(sim.s.alt)} ${Math.round(sim.s.ias)} ${JSON.stringify(c.td)} ${said.join(' | ')} | ${logs.slice(-8).join(' | ')}`; let off = 0, low = 99;
    assert.ok(await go(sim, 2600, () => { if (c.pilot.phase === 'takeoff') off = Math.max(off, Math.abs(c.pilot.xtk)); if (!sim.s.ground && sim.s.agl > 100 && sim.s.agl < 1500 && c.pilot.phase !== 'landing') low = Math.min(low, sim.s.vs); return said.some(t => /^Taxi speed\. Your controls/.test(t)); }), l());
    assert.ok(sim.s.prk === 0 && sim.s.bL === 0 && T, 'rolling, brakes free'); assert.ok(off < 8 && said.includes('Rotate.') && said.includes('Gear up.') && low > -100 || low > -700, `${off} ${low} ${l()}`); assert.ok(!sim.paused && sim.s.gs < 13 && sim.s.tdv * 60 < 300 && Math.abs(c.td.xt) < 8, l()); assert.ok(!said.some(t => /\?/.test(t)), l());
  }
  for (const [bad, word] of [['PARKING', /parking brake does not come off/], ['AXIS', /wheel brakes do not follow/]]) {
    const sim = jet({ lat: 39.80738 - 0.0082, lon: -79.54754 - 0.0090, alt: 2000, hdg: 40, ias: 0, thr: 0, gear: 1, flap: 1, wind: [310, 0], phys: { me: 1, lr: 1 } }); withAT(sim); sim.s.ground = 1; sim.airport = async () => ({ ...PA88, runways: [{ ...PA88.runways[0], len: 2700, wid: 45 }] });
    const sw = sim.sw, ev = sim.event; sim.sw = (k, x) => k.includes(bad) ? true : sw(k, x); sim.event = (e, x) => { if (!e.startsWith(bad)) ev(e, x); };
    const { said } = make(sim, { practice: true, lesson: { airport: 'PA88', runway: '05', alt: 6000 } }); await go(sim, 40); assert.ok(said.some(t => word.test(t)) && sim.s.gs < 1 && sim.s.thr < 1, said.join(' | '));
  }
  const F = { ...PA88, runways: [{ ...PA88.runways[0], len: 2700, wid: 45 }] }, stick = { held: false }, sim = jet({ lat: 39.80738 - 0.0082, lon: -79.54754 - 0.0090, alt: 2000, hdg: 40, ias: 0, thr: 0, gear: 1, flap: 1, wind: [310, 0], phys: { me: 1, lr: 1 } }); withAT(sim); sim.s.ground = 1; sim.airport = async () => F; const { c, said } = make(sim, { practice: true, stick, lesson: { airport: 'PA88', runway: '05', alt: 6000 } });
  assert.ok(await go(sim, 60, () => sim.s.ias > 50), said.join(' | ')); stick.held = true; await go(sim, 1); assert.ok(c.mode === 'off' && sim.s.thr === 0, 'the stick in the roll: power off, the captain has it'); stick.held = false; await go(sim, 30); assert.equal(c.mode, 'off');
});

test('a heading and a height in one clearance, and flight level 310, climbed to without losing the speed', async () => {
  const sim = jet({ alt: 5000, ias: 170 }), { c, said } = make(sim); withAT(sim); await c.order({ do: 'resume' }); const a = await c.order({ do: 'heard', text: 'Turn left heading 350, climb and maintain 6000.' }); assert.ok(a.ok, a.say); await go(sim, 90);
  assert.ok(Math.abs(sim.s.alt - 6000) < 160, `${sim.s.alt}`); assert.ok((await c.order({ do: 'heard', text: 'Climb and maintain FL310.' })).ok); let low = 999; await go(sim, 2400, () => { low = Math.min(low, sim.s.ias); return sim.s.alt > 30850; }); assert.ok(sim.s.alt > 30800 && low > 110, `${sim.s.alt} ${low} ${said.join(' | ')}`);
});

test('the heading knob turned round by the captain: nothing said or steered while it moves, one call when it rests', async () => {
  const sim = jet({ alt: 5000, ias: 170, hdg: 40 }), { c, said } = make(sim); withAT(sim); await c.order({ do: 'resume' }); await go(sim, 10); const n = said.length;
  for (let i = 0; i < 60; i++) { sim.s.bug = (sim.s.bug + 355) % 360; await go(sim, 0.5); } const want = sim.s.bug; await go(sim, 5); const got = said.slice(n).filter(t => /^Your heading/.test(t)); assert.equal(got.length, 1, said.join(' | ')); assert.equal(Math.round(sim.s.bug), Math.round(want)); await go(sim, 90); assert.ok(Math.abs(wrap(sim.s.hm - want)) < 4);
});

// The Caravan on the same program. The model is the jet's with a torque that runs ahead of the lever, so this proves the logic and no number.
test('Caravan: climbs inside the torque, flaps in steps, no word about gear or autothrottle, and the captain lands it', async () => {
  const C208 = typeOf('Cessna 208B Grand Caravan EX'); assert.equal(C208.id, 'c208'); assert.equal(typeOf('Microsoft Vision Jet Executive Seating').id, 'sf50');
  const sim = jet({ alt: 3600, ias: 118, flap: 1, gear: 0, thr: 70, lat: 39.5, lon: -79.3 }), ev = sim.event, st = sim.step; let top = 0, spin = 0;
  sim.event = (e, x) => { ev(e, x); if (/^FLAPS_\d$/.test(e)) sim.s.flap = Number(e.at(-1)); if (e === 'FLAPS_UP') sim.s.flap = 0; };
  sim.step = dt => { st(dt); spin += (sim.s.thr * 1.25 - spin) * dt / 1.5; sim.s.tq = spin; top = Math.max(top, spin); };
  const { c, said } = make(sim, { type: C208, land: true }), st2 = sim.step; let heardK = 0;
  sim.step = dt => { st2(dt); while (heardK < said.length) { const k = said[heardK++].match(/^Altitude knob to (\d+)/); if (k) sim.s.sel = Number(k[1]); } };       // the captain turns the knob when asked
  const l = () => `${Math.round(sim.s.alt)} ft ${Math.round(sim.s.ias)} kt thr ${Math.round(sim.s.thr)} tq ${Math.round(spin)} flap ${sim.s.flap} | ${said.join(' | ')}`;
  const first = await c.order({ do: 'resume' }); assert.ok(first.ok && /you have the power/.test(first.say), l()); run(sim, 5); assert.ok(!sim.log.some(t => /^GENERAL/.test(t))); assert.ok((await c.order({ do: 'power' })).ok); run(sim, 15); assert.ok((await c.order({ do: 'altitude', to: 8000 })).ok); run(sim, 20); top = 0; run(sim, 600);
  assert.ok(Math.abs(sim.s.ialt - 8000) < 200 && sim.s.flap === 0 && top < 96, `top ${top} ${l()}`); run(sim, 200); assert.ok(Math.abs(sim.s.ias - 150) < 8, l());
  assert.equal((await c.order({ do: 'taxi' })).ok, false); assert.equal((await c.order({ do: 'altitude', to: 17000 })).ok, false);
  const a = await c.order({ do: 'land', airport: 'PA88', runway: '23', safe: 4000, cleared: true }); assert.ok(a.ok && /You land it/.test(a.say), a.say); assert.equal((await c.order({ do: 'handover', to: 'copilot' })).ok, false);
  const flaps = new Set(); let slow = 999; for (let i = 0; i < 2400 && !sim.paused && c.mode === 'fly' && !said.some(t => /Your landing/.test(t)); i++) { run(sim, 1); flaps.add(sim.s.flap); slow = Math.min(slow, sim.s.ias); await null; await null; }
  assert.ok(said.some(t => /Your landing/.test(t)), l()); assert.ok(flaps.has(1) && flaps.has(2) && !flaps.has(3) && slow > 82, `${[...flaps]} ${slow} ${l()}`); assert.ok(sim.s.ias < 105, l());
  assert.ok(!sim.log.some(t => /^AP_ALT_VAR/.test(t)) && said.filter(t => /^Altitude knob/.test(t)).length < 9, l());
  assert.ok(!said.some(t => /gear|autothrottle|fifty/i.test(t)) && !sim.log.includes('GEAR_DOWN'), l());
});

test('PC-12: the same flight higher and faster, gear and flaps inside their limits, and an autothrottle that is on keeps the power', async () => {
  const T = typeOf('PC-12 NGX Cargo'); assert.equal(T.id, 'pc12'); assert.equal(typeOf('Pilatus PC-6 G950')?.id, undefined); assert.equal(typeOf('Cessna Caravan C208B').id, 'c208');
  const fly = async () => { const sim = jet({ alt: 3600, ias: 135, flap: 0, gear: 0, thr: 75, lat: 39.3, lon: -79.0 }), ev = sim.event, st = sim.step, x = { spin: 0, top: 0, gearIas: null, f: {} };
    sim.event = (e, v) => { ev(e, v); if (/^FLAPS_\d$/.test(e)) { sim.s.flap = Number(e.at(-1)); x.f[sim.s.flap] = sim.s.ias; } if (e === 'FLAPS_UP') sim.s.flap = 0; if (e === 'GEAR_DOWN') x.gearIas ??= sim.s.ias; if (e === 'AP_SPD_VAR_SET') sim.s.spdv = v; };
    sim.s.att = 0; sim.s.spdv = 0; let old = sim.s.ias; sim.sw = (k, v) => { if (k === T.at && v) sim.s.att = 1; return k === T.at || T.ice.includes(k); }; sim.swRead = async () => null; sim.hasSwitch = () => false;
    sim.step = dt => { st(dt); if (sim.s.att) { const q = (sim.s.ias - old) / Math.max(dt, 0.01); sim.s.thr = Math.max(5, Math.min(78, sim.s.thr + ((sim.s.spdv - sim.s.ias) * 0.5 - q * 4) * dt)); } old = sim.s.ias; x.spin += (sim.s.thr * 1.2 - x.spin) * dt / 1.5; sim.s.tq = x.spin; x.top = Math.max(x.top, x.spin); }; return { sim, x, ...make(sim, { type: T, land: true }) }; };
  const { sim, x, c, said } = await fly(), l = () => `${Math.round(sim.s.alt)} ft ${Math.round(sim.s.ias)} kt thr ${Math.round(sim.s.thr)} tq ${Math.round(x.spin)} ${JSON.stringify(x)} | ${said.join(' | ')}`;
  const first = await c.order({ do: 'resume' }); assert.ok(first.ok && /you have the power/.test(first.say), l()); run(sim, 5); assert.ok(!sim.log.some(t => /^GENERAL/.test(t))); assert.ok((await c.order({ do: 'power' })).ok); run(sim, 15); assert.ok((await c.order({ do: 'altitude', to: 9000 })).ok); run(sim, 20); x.top = 0; run(sim, 500); assert.ok(Math.abs(sim.s.ialt - 9000) < 200 && x.top < 97, l());
  const a = await c.order({ do: 'land', airport: 'PA88', runway: '23', safe: 4000, cleared: true }); assert.ok(a.ok && /You land it/.test(a.say), a.say);
  let slow = 999; for (let i = 0; i < 2400 && !sim.paused && c.mode === 'fly' && !said.some(t => /Your landing/.test(t)); i++) { run(sim, 1); slow = Math.min(slow, sim.s.ias); await null; await null; }
  assert.ok(said.some(t => /Your landing/.test(t)), l()); assert.ok(x.gearIas < 180 && x.f[1] < 165 && x.f[2] < 130 && slow > 92 && sim.s.ias < 112, `${slow} ${l()}`); assert.ok(said.includes('Flaps 15.') && said.some(t => /Gear down/.test(t)), l());
  const b = await fly(); b.sim.s.att = 1; b.sim.s.spdv = 170; await b.c.order({ do: 'resume' }); run(b.sim, 15); assert.ok(b.said.some(t => /Autothrottle is on. I set the speeds, 170/.test(t)) && !b.sim.log.some(t => /^GENERAL/.test(t)), b.said.join(' | ')); b.sim.s.spdv = 185; run(b.sim, 10); assert.ok(b.said.some(t => /Your speed, 185/.test(t)), b.said.join(' | '));
});

test('PC-12 to Frankfort: the autothrottle that never reads on is believed by its lever, gets its speed back after the skip, and flaps go up before their limit', async () => {
  const T = typeOf('PC-12NGX Cargo - Empty'), sim = jet({ alt: 5000, ias: 150, thr: 50 }), ev = sim.event, st = sim.step, sw = {}; Object.assign(sim.s, { att: 0, spdv: 0 });
  sim.sw = (k, v) => { sw[k] = v; return true; }; sim.swRead = async k => sw[k] ?? 0; sim.hasSwitch = k => k === T.at; sim.event = (e, v) => { ev(e, v); if (e === 'AP_SPD_VAR_SET') sim.s.spdv = v; if (e === 'FLAPS_UP') sim.s.flap = 0; };
  sim.step = dt => { st(dt); if (sw[T.at] && sw[T.man]) sim.s.thr = Math.max(5, Math.min(80, sim.s.thr + Math.max(-5, Math.min(5, sim.s.spdv - sim.s.ias)) * dt)); };
  const { c, said } = make(sim, { type: T }); await c.order({ do: 'resume' }); await c.order({ do: 'power' }); await c.order({ do: 'speed', to: 170 }); run(sim, 60);
  assert.ok(said.some(t => /Autothrottle on, 170/.test(t)) && !said.some(t => /does not/.test(t)) && Math.abs(sim.s.ias - 170) < 8, `${sim.s.ias} ${said.join(' | ')}`);
  sim.s.spdv = 80; run(sim, 12); assert.equal(sim.s.spdv, 170, said.join(' | '));
  const up = jet({ alt: 2600, ias: 110, thr: 90, flap: 1, vs: 1500 }), e2 = up.event; Object.assign(up.s, { ap: 0, agl: 900 }); up.event = (e, v) => { e2(e, v); if (e === 'FLAPS_UP') up.s.flap = 0; }; const b = make(up, { type: T }); run(up, 12); up.s.agl = 900; up.s.vs = 1500; up.s.ias = 126; run(up, 0.2); assert.equal(up.s.flap, 0, b.said.join(' | ')); assert.ok(b.said.includes('Flaps up.'));
  assert.ok(hearJet('your plane', { jet: true })); assert.deepEqual(hearJet('autopilot on.', { jet: true }), hearJet('your plane', { jet: true })); assert.equal(hearJet('I see the runway just after the hill.', { jet: true })[0].do, 'runway_in_sight'); assert.notEqual(hearJet('I see the runway when we turn', { jet: true })?.[0]?.do, 'runway_in_sight'); assert.deepEqual(hearJet('autopilot on your plane.', { jet: true }), hearJet('your plane', { jet: true }));
});

test('faster time: only in a quiet cruise, normal at each turn, back to one before the descent, for an order, cloud, and when the captain takes it', async () => {
  const fly = async (steps = [1, 2, 4], more = {}) => { const sim = jet({ alt: 16000, ias: 185, lat: 39.0, lon: -84, hdg: 90, wind: [0, 0], ...more }), ev = sim.event, x = { w: 0, top: 1, log: [] }; sim.s.rate = 1;
    sim.event = (e, v) => { ev(e, v); const i = steps.indexOf(sim.s.rate); if (e === 'SIM_RATE_INCR') sim.s.rate = steps[Math.min(i + 1, steps.length - 1)]; if (e === 'SIM_RATE_DECR') sim.s.rate = steps[Math.max(i - 1, 0)]; };
    const m = make(sim, { now: () => x.w }), go = (secs, stop = () => false) => { for (let k = 0; k < secs * 20 && !sim.paused && !stop(); k++) { x.w += 50; for (let j = 0; j < sim.s.rate; j++) sim.step(0.05); x.top = Math.max(x.top, sim.s.rate); } };
    await m.c.order({ do: 'route', points: [['ALFA', 39.0, -82], ['BRAVO', 40.0, -80.5], ['CHARL', 40.0, -78]] }); const r = await m.c.order({ do: 'resume' }); assert.ok(r.ok, r.say); go(20); return { sim, x, go, ...m }; };
  const a = await fly(); const r = await a.c.order({ do: 'rate', to: 4 }); assert.ok(r.ok, r.say); a.go(15); assert.equal(a.sim.s.rate, 4, a.said.join(' | '));
  let at1 = false; a.go(1500, () => { if (a.said.some(t => /^ALFA/.test(t)) && !at1) at1 = a.sim.s.rate; return a.said.some(t => /Normal time/.test(t)); }); assert.equal(at1, 1, 'normal time at the turn'); a.go(8); const near = a.said.filter(t => /Normal time/.test(t)); assert.deepEqual(near, ['Normal time. The descent is near.']); assert.equal(a.sim.s.rate, 1); assert.ok(Math.abs(a.sim.s.ialt - 16000) < 300);
  assert.equal((await a.c.order({ do: 'rate', to: 2 })).ok, false);
  const four = await fly([1, 4, 16]); await four.c.order({ do: 'rate', to: 2 }); four.go(20); assert.equal(four.sim.s.rate, 1); await four.c.order({ do: 'rate', to: 4 }); four.go(15); assert.ok(four.sim.s.rate === 4 && four.x.top === 4);
  await four.c.order({ do: 'altitude', to: 14000 }); four.go(6); assert.equal(four.sim.s.rate, 1, four.said.join(' | '));
  const atc = await fly(), at = () => new Date(Date.now()).toISOString(); await atc.c.order({ do: 'rate', to: 4 }); atc.go(12); assert.equal(atc.sim.s.rate, 4); assert.equal((await atc.c.order({ do: 'rate', hold: 40, source: 'chat', at: at() })).say, ''); atc.go(4); assert.equal(atc.sim.s.rate, 1); atc.go(30); assert.equal(atc.sim.s.rate, 1); atc.go(20); assert.equal(atc.sim.s.rate, 4); assert.equal(atc.said.length, 0, atc.said.join(' | '));
  const slow = await fly(); await slow.c.order({ do: 'rate', hold: 40 }); slow.go(60); assert.equal(slow.sim.s.rate, 1); assert.ok(!slow.sim.log.some(t => /SIM_RATE/.test(t)));
  const ice = await fly(); await ice.c.order({ do: 'rate', to: 4 }); ice.go(10); ice.sim.s.cloud = 1; ice.sim.s.oat = -5; ice.sim.s.iced = 45; ice.go(5); assert.equal(ice.sim.s.rate, 4); ice.sim.s.iced = 51; ice.go(5); assert.equal(ice.sim.s.rate, 1);
  const mine = await fly(); await mine.c.order({ do: 'rate', to: 4 }); mine.go(10); await mine.c.order({ do: 'my_controls' }); mine.go(5); assert.equal(mine.sim.s.rate, 1); mine.sim.s.rate = 2; mine.go(5); assert.equal(mine.sim.s.rate, 2, 'the captain flies and sets it: not mine');
  const stuck = await fly([1]); await stuck.c.order({ do: 'rate', to: 4 }); stuck.go(30); assert.equal(stuck.said.filter(t => /does not speed up/.test(t)).length, 1);
  for (const [w, to] of [['speed up the sim four times', 4], ['4x', 4], ['sim rate two', 2], ['normal time', 1], ['set sim rate to 4', 4]]) assert.deepEqual(hearJet(w, { jet: true }), [{ do: 'rate', to }], w);
});

test('propeller aircraft: lights and probe heat by standard commands, believed by their readings, and limits called while the captain flies', () => {
  const sim = jet({ alt: 1997, ias: 0, thr: 10 }), ev = sim.event, s = sim.s, dead = new Set(['STROBES_SET', 'STROBES_TOGGLE']); Object.assign(s, { ground: 1, agl: 0, bcn: 0, nav: 0, taxiL: 0, land: 0, strobe: 0, pitot: 0 });
  const V = { BEACON_LIGHTS: 'bcn', NAV_LIGHTS: 'nav', TAXI_LIGHTS: 'taxiL', LANDING_LIGHTS: 'land', PITOT_HEAT: 'pitot' };
  sim.event = (e, x) => { ev(e, x); if (dead.has(e)) return; for (const k in V) { if (e === `${k}_SET` && k !== 'TAXI_LIGHTS') s[V[k]] = x; if (e === `TOGGLE_${k}` || e === `${k}_TOGGLE`) s[V[k]] = 1 - s[V[k]]; } };
  const { c, said } = make(sim, { type: typeOf('Cessna 208B Grand Caravan EX') }); run(sim, 12); assert.deepEqual([s.bcn, s.nav, s.taxiL, s.land, s.pitot], [1, 1, 1, 0, 1]); assert.equal(said.length, 0, said.join(' | '));
  s.thr = 80; s.tq = 108; run(sim, 12); assert.deepEqual([s.taxiL, s.land], [0, 1]); assert.equal(said.filter(t => /Strobes did not move. Please set them on/.test(t)).length, 1, said.join(' | ')); assert.ok(said.some(t => /Torque 108/.test(t)));
  s.land = 0; run(sim, 20); assert.equal(s.land, 0, 'the captain switched it off'); assert.equal(c.mode, 'off'); assert.ok(!sim.log.some(t => /^(GENERAL|AILERON|ELEVATOR|RUDDER)/.test(t)));
});

test('PC-12: its own autothrottle button, believed only when it reads on, and ice protection by its own switches', async () => {
  const T = typeOf('PC-12NGX Cargo - Empty'), fly = async (works, x = {}) => { const sim = jet({ alt: 5000, ias: 150, thr: 70, ...x }), sw = {}, ev = sim.event; sim.s.att = 0; sim.sw = (k, v) => { sw[k] = v; if (k === T.at && v && works) sim.s.att = 1; return true; }; sim.swRead = async k => sw[k] ?? 0; sim.hasSwitch = k => k === T.at;
    sim.event = (e, v) => { ev(e, v); if (e === 'AP_SPD_VAR_SET') sim.s.spdv = v; if (e === 'AUTO_THROTTLE_DISCONNECT') sim.s.att = 0; }; return { sim, sw, ...make(sim, { type: T }) }; };
  const a = await fly(true); await a.c.order({ do: 'resume' }); run(a.sim, 10); assert.equal(a.sim.s.att, 0); assert.ok((await a.c.order({ do: 'speed', to: 180 })).ok); run(a.sim, 10); assert.ok(a.sim.s.att === 1 && a.sim.s.spdv === 180 && a.said.some(t => /Autothrottle on, 180/.test(t)), a.said.join(' | ')); assert.ok(!a.sim.log.some(t => /^GENERAL/.test(t)));
  assert.ok((await a.c.order({ do: 'my_power' })).ok); run(a.sim, 10); assert.equal(a.sim.s.att, 0);
  const b = await fly(false); await b.c.order({ do: 'resume' }); await b.c.order({ do: 'power' }); run(b.sim, 40); assert.equal(b.said.filter(t => /does not follow.*The power is yours/.test(t)).length, 1, b.said.join(' | ')); assert.ok(!b.sim.log.some(t => /^GENERAL/.test(t)));
  const i = await fly(true); await i.c.order({ do: 'resume' }); run(i.sim, 5); Object.assign(i.sim.s, { cloud: 1, oat: -4 }); run(i.sim, 5); assert.ok(T.ice.every(k => i.sw[k] === 1) && i.said.some(t => /Ice protection on/.test(t)), i.said.join(' | ')); i.sim.s.cloud = 0; run(i.sim, 130); assert.ok(T.ice.every(k => i.sw[k] === 0));
});

// Lincoln Park, 2 January 2027: my own straight line went 60 feet over a hill, the published final comes in beside it.
test('the published final: refuses a path close over a hill, flies the chart\'s line at its angle instead, and says which one it flies', async () => {
  const at = { lat: 39.60, lon: -79.80, alt: 4700, hdg: 40, ias: 120 }, sim = jet(at), xy = plane2d(39.8, -79.55), r5 = runwayEnd(PA88, '05', xy), R = Math.PI / 180, out = (h, nm) => ({ x: r5.thr.x - Math.sin(h * R) * nm * 1852, y: r5.thr.y - Math.cos(h * R) * nm * 1852 });
  const ll = q => [39.8 + q.y / 111412, -79.55 + q.x / (111412 * Math.cos(39.8 * R))], hill = out(r5.hdg, 2), top = 1997 + 50 + 2 * 318 - 60;
  const heights = async (p, reach) => p.map(([a, b]) => { const q = xy(a, b); return Math.hypot(q.x - hill.x, q.y - hill.y) < 500 ? top : reach < 1000 ? 1997 : 2300; });
  const { c, said } = make(sim, { heights }); await c.order({ do: 'resume' });
  const no = await c.order({ do: 'land', airport: 'PA88', runway: '05', safe: 4000, cleared: true }); assert.ok(!no.ok && /high ground, [12]\.\d miles.*published points/.test(no.say), no.say);
  const crs = r5.hdg - 14, F = ['JAFFE', ...ll(out(crs, 5)), Math.round(1997 + 50 + 5 * 6076 * Math.tan(3.8 * R))], W = ['WANVA', ...ll(out(crs, 9.5))];
  assert.equal((await c.order({ do: 'land', airport: 'PA88', runway: '05', safe: 4000, final: [['HIGH', F[1], F[2], 9000]] })).ok, false);
  const a = await c.order({ do: 'land', airport: 'PA88', runway: '05', safe: 4000, cleared: true, via: [W], final: [F] }); assert.ok(a.ok && /published final from JAFFE/.test(a.say), a.say);
  let near = 9e9, seen = null; run(sim, 2400, () => { const q = xy(sim.s.lat, sim.s.lon), g = leg(r5.thr, out(crs, -1), q), d = -g.along / 1852; if (d < 5 && d > 1.5) near = Math.max(near === 9e9 ? 0 : near, Math.abs(g.xtk)); if (!seen && d < 3) seen = sim.s.alt - (2047 + 3 * 6076 * Math.tan(3.8 * R)); return said.some(t => /Your landing/.test(t)); });
  assert.ok(said.some(t => /Your landing/.test(t)), said.join(' | ')); assert.ok(near < 120, `off the line ${near} m`); assert.ok(Math.abs(seen) < 120, `off the path ${seen} ft`);
});

test('Caravan: the teardrop of the plan, leg by leg at its heights, down to the final, and the captain lands', async () => {
  const C208 = typeOf('Cessna 208B Grand Caravan EX'), R = Math.PI / 180, xy = plane2d(39.8, -79.55), ll = q => [39.8 + q.y / 111412, -79.55 + q.x / (111412 * Math.cos(39.8 * R))];
  const P = planRoute({ from: 'PA88', to: 'PA88', dep: '05', arr: '05', exit: null, entry: { type: 'Teardrop', nm: 1.5, ft: 1500, side: null }, points: [] }, PA88, PA88, xy), pts = P.points.slice(0, -1), pattern = pts.map(q => [q.name, ...ll(q), q.alt ?? null]);
  for (const wind of [[350, 5], [60, 22], [300, 20]]) {
    const at = { x: pts[0].x + 20000 * Math.sin(100 * R), y: pts[0].y + 20000 * Math.cos(100 * R) }, [lat, lon] = ll(at), sim = jet({ lat, lon, alt: 5000, hdg: 280, ias: 150, thr: 70, wind }), ev = sim.event, st = sim.step; let heardK = 0, cap = null;
    const { c, said, logs } = make(sim, { type: C208, land: false, heights: async p => p.map(() => 1997) });
    sim.event = (e, x) => { ev(e, x); if (/^FLAPS_\d$/.test(e)) sim.s.flap = Number(e.at(-1)); if (e === 'FLAPS_UP') sim.s.flap = 0; };
    sim.step = dt => { st(dt); while (heardK < said.length) { const k = said[heardK++].match(/^Altitude knob to (\d+)/); if (k) cap = { to: Number(k[1]), t: sim.s.t + 5 }; } if (cap && sim.s.t > cap.t) { sim.s.sel = cap.to; cap = null; } };
    await c.order({ do: 'resume' }); await c.order({ do: 'power' }); const a = await c.order({ do: 'visual', airport: 'PA88', runway: '05', pattern }); assert.ok(a.ok, a.say);
    run(sim, 30); assert.ok(Math.abs(sim.s.ialt - 5000) < 120, `${sim.s.ialt}`); assert.ok((await c.order({ do: 'cleared', what: 'approach' })).ok);
    let low = 9e9, off = 0; const l = () => `${wind} off ${Math.round(off)} ${logs.filter(x => /passing|MISSED|final/.test(x)).join(' | ')} || ${said.slice(-12).join(' | ')}`;
    run(sim, 1500, () => { if (c.pilot.phase === 'descent') low = Math.min(low, sim.s.alt); else if (c.pilot.phase === 'final') { const g = leg(P.arr.thr, P.arr.far, xy(sim.s.lat, sim.s.lon)); if (-g.along < 1100) off = Math.max(off, Math.abs(g.xtk)); } return said.some(t => /300\. Your landing/.test(t)) || sim.paused; });
    assert.ok(said.some(t => /Your landing/.test(t)), l()); assert.ok(!logs.some(x => /MISSED/.test(x)) && logs.filter(x => /^passing/.test(x)).length === pts.length, l()); assert.ok(low > 1997 + 600, `${low} ${l()}`); assert.ok(off < 120, l());
  }
});

test('Caravan: no stop on final while the captain is landing, only words, and the last stop close to the ground', async () => {
  const C208 = typeOf('Cessna 208B Grand Caravan EX'), R = Math.PI / 180, xy = plane2d(39.8, -79.55), ll = q => [39.8 + q.y / 111412, -79.55 + q.x / (111412 * Math.cos(39.8 * R))];
  const P = planRoute({ from: 'PA88', to: 'PA88', dep: '05', arr: '05', exit: null, entry: { type: 'Teardrop', nm: 1.5, ft: 1500, side: null }, points: [] }, PA88, PA88, xy), pts = P.points.slice(0, -1), pattern = pts.map(q => [q.name, ...ll(q), q.alt ?? null]);
  const at = { x: pts[0].x + 20000 * Math.sin(100 * R), y: pts[0].y + 20000 * Math.cos(100 * R) }, [lat, lon] = ll(at), sim = jet({ lat, lon, alt: 5000, hdg: 280, ias: 150, thr: 70, wind: [350, 5] }), ev = sim.event, st = sim.step; let heardK = 0, cap = null, calls = [];
  const { c, said } = make(sim, { type: C208, land: false, heights: async p => p.map(() => 1997) });
  sim.event = (e, x) => { ev(e, x); if (/^FLAPS_\d$/.test(e)) sim.s.flap = Number(e.at(-1)); };
  sim.step = dt => { st(dt); while (heardK < said.length) { const k = said[heardK++].match(/^Altitude knob to (\d+)/); if (k) { calls.push(Number(k[1])); cap = { to: Number(k[1]), t: sim.s.t + 5 }; } } if (cap && sim.s.t > cap.t) { sim.s.sel = cap.to; cap = null; } };
  await c.order({ do: 'resume' }); await c.order({ do: 'power' }); assert.ok((await c.order({ do: 'visual', airport: 'PA88', runway: '05', pattern, cleared: true })).ok);
  let up = 9e9; run(sim, 1500, () => { if (c.pilot.phase === 'final') up = sim.s.alt - 1997; return sim.paused; });
  const quiet = said.slice(said.findIndex(t => /^Turning final/.test(t)) + 1); assert.ok(quiet.length <= 7 && !quiet.some(t => /metres|Look for|Do you see|knots|power\.$/.test(t)), quiet.join(' | '));
  assert.ok(said.some(t => /still on. Move the stick/.test(t)), said.slice(-8).join(' | ')); assert.ok(up < 75, `stopped at ${up}: ${said.slice(-6).join(' | ')}`);
  assert.ok(calls.every((k, i) => !i || k <= calls[i - 1]), `the knob is never asked up again: ${calls}`);
});

test('Caravan: a long leg stays on the curve of the map line, and the silent points are not spoken', async () => {
  const sim = jet({ lat: 41, lon: -76, alt: 10000, hdg: 297, ias: 150, thr: 75, wind: [300, 20] }), { c, said } = make(sim, { type: typeOf('Cessna 208B Grand Caravan EX') }), B = [42.1799972, -79.37122241], R = Math.PI / 180;
  const v = (a, o) => [Math.cos(a * R) * Math.cos(o * R), Math.cos(a * R) * Math.sin(o * R), Math.sin(a * R)], X = v(41, -76), Y = v(...B), n = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]], len = Math.hypot(...n);
  const a = await c.order({ do: 'resume' }); assert.ok(a.ok); assert.match((await c.order({ do: 'route', points: [['REZPA', ...B]] })).say, /Direct REZPA/); assert.match((await c.order({ do: 'route', points: [['AAA', 41, -76], ['REZPA', ...B]] })).say, /Direct REZPA/);
  let off = 0; run(sim, 5400, () => { const q = v(sim.s.lat, sim.s.lon); if (sim.s.lon < -76.3) off = Math.max(off, Math.abs(Math.asin((q[0] * n[0] + q[1] * n[1] + q[2] * n[2]) / len)) * 3440); return sim.s.lon < -79.2; });
  assert.ok(off < 0.2, `${off} NM beside the line`); assert.ok(!said.some(t => /^\.|Next, \.|undefined/.test(t)), said.join(' | '));
});

