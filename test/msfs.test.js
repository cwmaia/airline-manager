// Whole flights against a rough Cessna: finds mistakes in the logic, says nothing about the handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCopilot } from '../src/bridge/msfs/copilot.js';
import { TYPES, typeOf } from '../src/bridge/msfs/types.js';
import { planTaxi } from '../src/bridge/msfs/taxi.js';
import { readPlan, planRoute, ENTRIES, EXITS } from '../src/bridge/msfs/route.js';
import { runwayEnd, plane2d, wrap } from '../src/bridge/msfs/pilot.js';

const rad = Math.PI / 180, VARN = -10, FIELD = { icao: 'TEST', lat: 64, lon: -22, elevFt: 40, runways: [{ lat: 64, lon: -22, elevFt: 40, hdg: 180, len: 1600, wid: 40, names: [[19, 0], [1, 0]] }] };
const [C172, SR22] = TYPES;
function cessna({ k = 1, points, lat, lon, hdg, alt = 40, wind = [200, 14], ias = 0 }) {      // k: how much faster than a Cessna
  const w = [-Math.sin(wind[0] * rad) * wind[1] * 0.5144, -Math.cos(wind[0] * rad) * wind[1] * 0.5144], subs = [], xy = plane2d(64, -22), log = [];
  const s = { t: 100, lat, lon, eng: 1, park: 1, thr: 0, ele: 0, flap: ias ? 0 : 1, fuel: 80, mass: 900, bcn: 1, wv: wind[1], wd: wind[0], ap: 0, apH: 0, apN: 0, apA: 0, bug: 0, sel: 0 };
  let q = 0, pr = 0, tas = ias * 0.5144, pitch = 2, bank = 0, vh = 0, h = alt, on = alt <= 40, u = { ele: 0, ail: 0, rud: 0, thr: ias ? 0.6 : 0, brk: 0 }, paused = false;
  const out = () => Object.assign(s, { alt: h + 3.94, ialt: h, agl: h - 40 + 3.94, ias: tas / 0.5144, vs: vh * 196.85, pit: -pitch, bnk: -bank, hdg, hm: (hdg - VARN) % 360, ground: on ? 1 : 0, ele: u.ele, thr: u.thr * 100 });
  const step = dt => {
    if (paused) return; s.t += dt;
    if (s.ap) { const e = wrap(s.bug + VARN - hdg); u.ail = (Math.max(-20, Math.min(20, e * 1.2)) - bank) * 0.02 - pr * 0.01; u.ele = 0; }
    const v = Math.max(tas, 1), qn = (tas / 0.5144 / 80 / k) ** 2;
    q += (u.ele * 60 * qn - (pitch - (2 - s.flap * 0.5)) * 0.6 * qn - q * 3) * dt; pr += (u.ail * 120 * qn - pr * 4) * dt;
    tas = Math.max(0, tas + (u.thr * 3.6 * (1 - v / 95 / k) * k - (0.001 + s.flap * 0.00025) * v * v / k / k - 9.81 * Math.sin(Math.atan2(vh, v)) - (on ? 0.2 + u.brk * 5 + (s.park ? 5 : 0) : 0)) * dt);
    if (on && !(tas > 28 * k && pitch > 6)) { vh = 0; pitch = Math.max(0, pitch + q * dt); bank = 0; hdg += u.rud * Math.min(tas, 5) * 6 * dt; }
    else { on = false; pitch += q * dt; bank += pr * dt; hdg += (9.81 * Math.tan(bank * rad) / Math.max(v, 20) / rad + u.rud * 3) * dt; const aoa = 2400 / Math.max(tas / 0.5144 / k, 30) ** 1.7 - 2 - s.flap * 1.2; vh += (v * Math.sin((pitch - aoa - 1) * rad) - vh) * Math.min(1, dt * 1.5); if (s.ap) { vh = 0; pitch += (1 - pitch) * dt; } }
    hdg = (hdg + 360) % 360;
    const gx = tas * Math.sin(hdg * rad) + (on ? 0 : w[0]), gy = tas * Math.cos(hdg * rad) + (on ? 0 : w[1]);
    s.lat += gy * dt / 111412; s.lon += gx * dt / (111412.84 * Math.cos(64 * rad)); s.vx = gx * 3.28; s.vz = gy * 3.28; s.gs = Math.hypot(gx, gy) / 0.5144;
    h += vh * 3.28 * dt; if (h <= 40 && !on) { on = true; h = 40; out(); } h = Math.max(h, 40); out(); subs.forEach(f => f(s)); if (on) vh = 0;
  };
  const names = { ELEVATOR: 'ele', AILERON: 'ail', RUDDER: 'rud', BRAKE: 'brk', GENERAL: 'thr' };
  s.vx = 0; s.vz = 0; s.gs = tas / 0.5144; out();
  return {
    s, log, step, get paused() { return paused; }, on: f => subs.push(f), airport: async () => FIELD, resume: () => { paused = false; },
    set: (n, _u, x) => { if (n.startsWith('FLAPS')) s.flap = x; else u[names[n.split(' ')[0]]] = n.startsWith('GENERAL') ? x / 100 : x; },
    event: (e, x) => { log.push(e); if (e === 'PARKING_BRAKE_SET') s.park = x; if (e === 'PAUSE_ON') paused = true; if (e === 'AUTOPILOT_ON') s.ap = 1; if (e === 'AUTOPILOT_OFF') s.ap = s.apH = s.apN = s.apA = 0; if (e === 'HEADING_BUG_SET') s.bug = x; if (e === 'AP_PANEL_HEADING_ON') s.apH = 1; if (e === 'AP_PANEL_ALTITUDE_ON') s.apA = 1; },
    xy,
  };
}
const run = (sim, c, seconds, until = () => false) => { for (let t = 0; t < seconds && !until() && !sim.paused; t += 1 / 30) sim.step(1 / 30); };
const lined = () => { const xy = plane2d(64, -22), r = runwayEnd(FIELD, '19', xy); return { lat: 64 + (r.thr.y - 40) / 111412, lon: -22, hdg: 180 }; };
const air = (more = {}) => cessna({ lat: 64.05, lon: -22.2, hdg: 270, alt: 2000, ias: 95, ...more });

test('runway ends: names, headings and sides', () => {
  const xy = plane2d(64, -22), a = runwayEnd(FIELD, '19', xy), b = runwayEnd(FIELD, '01', xy);
  assert.equal(a.hdg, 180); assert.equal(b.hdg, 0); assert.ok(a.thr.y > 790 && b.thr.y < -790); assert.equal(runwayEnd(FIELD, '27', xy), null);
});

test('takes off, flies round and lands on the same runway', async () => {
  const sim = cessna(lined()), said = [], c = createCopilot({ type: C172, sim, say: t => said.push(t) });
  const r = await c.order({ do: 'takeoff', from: 'TEST', to: 'TEST', dep: '19', arr: '19' });
  assert.ok(r.ok, r.say);
  let jerk = 0, was = null;
  sim.on(s => { if (c.pilot.phase === 'cruise' || c.pilot.phase === 'descent') { if (was !== null) jerk = Math.max(jerk, Math.abs(s.thr - was)); was = s.thr; } else was = null; });
  run(sim, c, 2400, () => c.mode === 'off');
  assert.equal(c.pilot.phase, 'parked', said.join(' | ')); assert.ok(!sim.paused);
  assert.ok(Math.abs(c.pilot.td.xtk) < 12 && c.pilot.td.fpm < 350, JSON.stringify(c.pilot.td));
  assert.ok(jerk < 0.6, `throttle moved ${jerk}% in one frame`); assert.ok(sim.log.includes('AUTOPILOT_ON'));
});

test('takeoff is refused when not lined up or in a strong crosswind', async () => {
  const off = createCopilot({ type: C172, sim: cessna({ ...lined(), hdg: 90 }) }); assert.equal((await off.order({ do: 'takeoff', from: 'TEST', dep: '19' })).ok, false);
  const windy = createCopilot({ type: C172, sim: cessna({ ...lined(), wind: [260, 22] }) }); assert.match((await windy.order({ do: 'takeoff', from: 'TEST', dep: '19' })).say, /wind/);
});

test('radar headings: turns the way it was told, even the long way round', async () => {
  const sim = air(), c = createCopilot({ type: C172, sim }); assert.ok((await c.order({ do: 'resume' })).ok);
  run(sim, c, 5); const seen = []; sim.on(s => seen.push(s.hdg));
  assert.ok((await c.order({ do: 'heading', to: 340, turn: 'left' })).ok);              // 330 true, from 270: the long way by the left
  run(sim, c, 240); assert.ok(Math.abs(wrap(sim.s.hdg - 330)) < 5, `heading ${sim.s.hdg}`); assert.ok(seen.some(h => h > 170 && h < 190), 'went left through south');
});

test('altitude and speed orders, and what is refused', async () => {
  const sim = air(), c = createCopilot({ type: C172, sim }); assert.equal((await c.order({ do: 'altitude', to: 3000 })).ok, false, 'nobody gave me the controls');
  await c.order({ do: 'resume' }); assert.ok((await c.order({ do: 'altitude', to: 3000 })).ok); run(sim, c, 240); assert.ok(Math.abs(sim.s.ialt - 3000) < 120, `alt ${sim.s.ialt}`);
  for (const o of [{ do: 'altitude', to: 500 }, { do: 'speed', to: 45 }, { do: 'speed', to: 160 }, { do: 'go_around' }, { do: 'gear', to: 'up' }, { do: 'constructor' }]) assert.equal((await c.order(o)).ok, false, JSON.stringify(o));
});

test('go around on final climbs away and lands the next time', async () => {
  const sim = air(), c = createCopilot({ type: C172, sim }); await c.order({ do: 'resume' }); assert.ok((await c.order({ do: 'land', airport: 'TEST', runway: '19' })).ok);
  run(sim, c, 1500, () => c.pilot.phase === 'descent' && sim.s.agl < 400); assert.equal(c.pilot.phase, 'descent'); assert.ok((await c.order({ do: 'go_around' })).ok);
  run(sim, c, 90); assert.ok(sim.s.agl > 700, `agl ${sim.s.agl}`); run(sim, c, 2000, () => c.mode === 'off'); assert.equal(c.pilot.phase, 'parked'); assert.ok(c.pilot.td);
});

test('my controls: never leaves the aircraft with nobody flying', async () => {
  const a = air(), c = createCopilot({ type: C172, sim: a }); await c.order({ do: 'resume' }); run(a, c, 1); await c.order({ do: 'my_controls' }); assert.ok(a.paused, 'no joystick: paused'); assert.equal(c.mode, 'off');
  const b = air(), d = createCopilot({ type: C172, sim: b, joystick: true }); await d.order({ do: 'resume' }); run(b, d, 1); await d.order({ do: 'my_controls' }); assert.ok(!b.paused); assert.equal(d.mode, 'off');
  let writes = 0; b.set = () => writes++; run(b, d, 2); assert.equal(writes, 0, 'hands off after letting go'); assert.ok((await d.order({ do: 'resume' })).ok, 'and takes it back when asked');
});

test('climbs when the ground comes close, pauses when the aircraft is out of control', async () => {
  const sim = air(), said = [], c = createCopilot({ type: C172, sim, say: t => said.push(t) }); await c.order({ do: 'resume' }); run(sim, c, 2);
  const real = sim.s; c.pilot.cruise = 1200; run(sim, c, 200, () => real.ialt < 1300); c.pilot.cruise = 500; run(sim, c, 200, () => said.length > 0); assert.match(said.join(), /Terrain/); run(sim, c, 120); assert.ok(sim.s.agl > 1000);
});

test('knows the aircraft by its name', () => { assert.equal(typeOf('C172SP G1000 Cargo'), C172); assert.equal(typeOf('Cirrus SR22T G6'), SR22); assert.equal(typeOf('Vision Jet SF50').id, 'sf50'); assert.equal(typeOf('Boeing 737'), null); });

test('a faster aircraft with two flap steps flies the same trip', async () => {
  const sim = cessna({ ...lined(), k: 1.25 }), said = [], c = createCopilot({ type: SR22, sim, say: t => said.push(t) }), over = [];
  sim.on(s => { const f = SR22.flaps[s.flap - 1]; if (f && s.ias > f.max + 12) over.push(`${s.flap} at ${s.ias.toFixed(0)}`); assert.ok(s.flap <= 2); });
  const r = await c.order({ do: 'takeoff', from: 'TEST', to: 'TEST', dep: '19', arr: '19' }); assert.ok(r.ok, r.say);
  run(sim, c, 2400, () => c.mode === 'off'); assert.equal(c.pilot.phase, 'parked', said.join(' | ')); assert.ok(Math.abs(c.pilot.td.xtk) < 12, JSON.stringify(c.pilot.td)); assert.deepEqual(over.slice(0, 3), []);
});

// a runway down the middle, taxiway A beside it, B across it to stand 5
const GROUND = { ...FIELD, names: ['', 'A', 'B'], stands: [{ number: 5, x: -200, y: 0, hdg: 270, radius: 10 }], points: [[1, 150, -300], [1, 150, 0], [1, 150, 700], [1, 130, 760], [2, 60, 780], [1, 0, 780], [2, 60, 0], [1, 0, 0], [2, -60, 0], [1, -120, 0]].map(([type, x, y]) => ({ type, x, y })),
  paths: [[1, 0, 1, 1], [1, 1, 2, 1], [1, 2, 3, 1], [1, 3, 4, 1], [1, 4, 5, 1], [1, 1, 6, 2], [1, 6, 7, 2], [1, 7, 8, 2], [1, 8, 9, 2], [3, 9, 0, 2], [2, 5, 7, 0]].map(([type, a, b, name]) => ({ type, a, b, name })) };
const car = (x, y, hdg) => { const sim = cessna({ lat: 64 + y / 111412, lon: -22 + x / (111412.84 * Math.cos(64 * rad)), hdg, wind: [200, 0] }); sim.airport = async () => GROUND; return sim; };

test('taxi route: to the hold line, not along the runway, and refuses a U-turn', () => {
  const xy = plane2d(64, -22), up = planTaxi(GROUND, xy, { x: 150, y: -250, hdg: 0 }, 'runway 19'); assert.ok(up.ok, up.say); assert.deepEqual(up.names, ['A']); assert.equal(up.pts.at(-1).x, 60); assert.equal(up.holds, 1);
  assert.equal(planTaxi(GROUND, xy, { x: 150, y: -250, hdg: 180 }, 'runway 19').ok, false); assert.equal(planTaxi(GROUND, xy, { x: 150, y: -250, hdg: 0 }, 'stand 99').ok, false);
});
for (const type of TYPES) test(`taxi: ${type.name} stops at the hold line`, async () => {
  const sim = car(150, -250, 0), said = [], c = createCopilot({ type, sim, say: t => said.push(t) }), fast = []; sim.on(s => fast.push(s.gs));
  assert.ok((await c.order({ do: 'taxi', airport: 'TEST', to: 'runway 19' })).ok); run(sim, c, 900, () => c.mode === 'off');
  const p = plane2d(64, -22)(sim.s.lat, sim.s.lon); assert.match(said.join(), /Holding short/); assert.ok(p.x > 59 && p.x < 72 && Math.abs(p.y - 780) < 6, JSON.stringify(p)); assert.ok(Math.max(...fast) < 18, `${Math.max(...fast)}`); assert.equal(sim.s.park, 1);
});
test('taxi: waits before crossing a runway until told, then parks', async () => {
  const sim = car(150, -250, 0), said = [], c = createCopilot({ type: C172, sim, say: t => said.push(t) }); assert.ok((await c.order({ do: 'taxi', airport: 'TEST', to: 'stand 5' })).ok);
  run(sim, c, 300); let p = plane2d(64, -22)(sim.s.lat, sim.s.lon); assert.ok(p.x > 59, `held at ${p.x}`); assert.match(said.join(), /cleared to cross/); assert.ok((await c.order({ do: 'resume' })).ok);
  run(sim, c, 400, () => c.mode === 'off'); p = plane2d(64, -22)(sim.s.lat, sim.s.lon); assert.ok(p.x < -190, JSON.stringify([p, said]));
});

test('one briefing, then short spoken orders; the stick takes over at once and nothing stays turned', async () => {
  const stick = { held: false }, sim = cessna(lined()), said = [], c = createCopilot({ type: C172, sim, stick, joystick: true, say: t => said.push(t) }), hear = text => c.order({ do: 'heard', text });
  assert.ok((await c.order({ do: 'brief', from: 'TEST', dep: '19', airport: 'TEST', runway: '19', cruise: 1000, missed: { side: 'left', wide: 2600 } })).ok); assert.ok((await hear('take off')).ok);
  run(sim, c, 1500, () => c.pilot.phase === 'descent' && sim.s.agl < 400); assert.ok(sim.s.agl < 410); assert.ok((await hear('go around')).ok); let east = 0, west = 0;
  sim.on(s => { east = Math.max(east, s.lon + 22); west = Math.min(west, s.lon + 22); }); run(sim, c, 1500, () => c.pilot.phase === 'descent'); assert.ok(east > 0.03 && west > -0.02, `${east} ${west}`);       // southbound: left is east
  const writes = {}, was = sim.set; sim.set = (n, u, x) => { writes[n] = x; was(n, u, x); }; stick.held = true; run(sim, c, 1); assert.equal(c.mode, 'off'); assert.match(said.at(-1), /You have the controls/); assert.equal((await hear('your controls')).ok, false);
  stick.held = false; assert.ok((await hear('your controls')).ok); run(sim, c, 2); await hear('my controls'); for (const n of ['ELEVATOR', 'AILERON', 'RUDDER']) assert.equal(writes[`${n} POSITION`], 0, n);
});

test('cloud at the minimum: goes around, unless the captain sees the runway', async () => {
  for (const see of [false, true]) {
    const sim = air(), said = [], c = createCopilot({ type: C172, sim, joystick: true, say: t => said.push(t) }); await c.order({ do: 'resume' }); await c.order({ do: 'land', airport: 'TEST', runway: '19' }); sim.s.cloud = 1; sim.s.vis = 1000;
    run(sim, c, 1500, () => c.pilot.phase === 'descent' && sim.s.agl < 520); if (see) assert.ok((await c.order({ do: 'heard', text: 'I see it' })).ok); run(sim, c, 1500, () => said.some(t => /Going around/.test(t)) || c.mode === 'off');
    assert.equal(said.some(t => /no runway in sight/.test(t)), !see, said.join(' | ')); if (see) assert.ok(c.pilot.td);
  }
});

const PLN = (entry = 'Downwind', side = '', extra = '') => `<SimBase.Document><FlightPlan.FlightPlan><DepartureID>TEST</DepartureID><DestinationID>TEST</DestinationID><CruisingAlt>500000.000</CruisingAlt><DepartureDetails><RunwayNumberFP>19</RunwayNumberFP><DepartureVisualPattern><DepartureVisualPatternType>Initial Climb</DepartureVisualPatternType><VisualPatternDistance>0.950</VisualPatternDistance><VisualPatternAltitude>1000.000</VisualPatternAltitude></DepartureVisualPattern></DepartureDetails>${extra}<ArrivalDetails><RunwayNumberFP>19</RunwayNumberFP></ArrivalDetails><ApproachDetails><ApproachVisualPattern><ApproachVisualPatternType>${entry}</ApproachVisualPatternType><VisualPatternDistance>0.950</VisualPatternDistance><VisualPatternAltitude>1000.000</VisualPatternAltitude>${side}</ApproachVisualPattern></ApproachDetails></FlightPlan.FlightPlan></SimBase.Document>`;

test('a plan file becomes the points of the simulator\'s own pattern', () => {
  const xy = plane2d(64, -22), p = readPlan(PLN()); assert.equal(p.cruise, null); assert.equal(p.entry.side, null); p.entry.side = 'left'; p.exit.side = 'left';
  const r = planRoute(p, FIELD, FIELD, xy), at = Object.fromEntries(r.points.map(q => [q.name, q])); assert.deepEqual(r.points.map(q => q.name), ['ICLB', 'EDWND', 'DWIND', 'BASE', 'FINAL', 'RW19']);
  assert.ok(Math.abs(at.FINAL.y - (800 + 1759.4)) < 1 && Math.abs(at.BASE.x - 1759.4) < 1 && Math.abs(at.DWIND.y - (at.ICLB.y + 333.8)) < 1, JSON.stringify(at));      // southbound: left is east
  assert.equal(at.BASE.alt, 1040); assert.equal(at.FINAL.alt, 540); assert.throws(() => planRoute({ ...p, entry: { ...p.entry, type: 'Spiral' } }, FIELD, FIELD, xy), /Spiral/);
});

test('reverse teardrop: the third point is 45 degrees back from the second, not from the first', () => {
  const xy = plane2d(64, -22);
  for (const side of ['left', 'right']) {
    const p = readPlan(PLN('Reverse Teardrop')); p.entry.side = side; p.exit.side = side; const r = planRoute(p, FIELD, FIELD, xy), at = Object.fromEntries(r.points.map(q => [q.name, q])), d = (a, b) => Math.hypot(at[a].x - at[b].x, at[a].y - at[b].y);
    assert.ok(Math.abs(d('TRDP3', 'TRDP2') - 1346.6) < 2 && Math.abs(d('TRDP3', 'TRDP1') - 3251) < 5, `${side} ${d('TRDP3', 'TRDP2')} ${d('TRDP3', 'TRDP1')}`);        // measured in the simulator's own code
    assert.ok(at.TRDP3.y < at.TRDP2.y - 1000, 'on the far side of the landing direction');
  }
});

test('flies the plan: every corner in turn, downwind level, then base and final; refuses a leg near a hill', async () => {
  const plan = hill => ({ type: C172, joystick: true, read: async () => PLN(), heights: async pts => pts.map(() => hill) });
  const high = createCopilot({ ...plan(900), sim: cessna(lined()) }); assert.match((await high.order({ do: 'brief', plan: 'x.PLN' })).say, /will not fly/);
  const sim = cessna({ ...lined(), wind: [200, 5] }), said = [], legs = [], c = createCopilot({ ...plan(40), sim, say: t => said.push(t) }); const b = await c.order({ do: 'brief', plan: 'x.PLN' }); assert.ok(b.ok, b.say); assert.match(b.say, /downwind, base, final/); assert.ok((await c.order({ do: 'heard', text: 'take off' })).ok);
  let brakes = 0, off = 0; const was = sim.set; sim.set = (n, u, x) => { if (n === 'BRAKE LEFT POSITION' && x > 0) brakes++; was(n, u, x); };
  sim.on(s => { const p = c.pilot, n = p.names?.[p.leg]; if (n && legs.at(-1) !== n) legs.push(n); if (p.phase === 'descent' && s.alt < 340) off = Math.max(off, Math.abs(p.xtk)); }); run(sim, c, 2400, () => c.mode === 'off');
  assert.equal(c.pilot.phase, 'parked', said.join(' | ')); assert.deepEqual(legs, ['ICLB', 'EDWND', 'DWIND', 'BASE', 'FINAL', 'RW19']); assert.ok(off < 30, `${off}`); assert.ok(brakes > 60, 'one lost command must not cost us the brakes');
});

test('brakes that do nothing: says so and falls back on the parking brake; the ground test tells it too', async () => {
  for (const dead of [false, true]) {
    const sim = cessna({ ...lined(), wind: [200, 5] }), said = [], c = createCopilot({ type: C172, sim, joystick: true, say: t => said.push(t) }), was = sim.set; if (dead) sim.set = (n, u, x) => { if (!n.startsWith('BRAKE')) was(n, u, x); };
    await c.order({ do: 'takeoff', from: 'TEST', to: 'TEST', dep: '19', arr: '19' }); run(sim, c, 2400, () => c.mode === 'off'); assert.equal(c.pilot.phase, 'parked'); assert.equal(said.some(t => /Mine are not working/.test(t)), dead, said.join(' | ')); assert.ok(plane2d(64, -22)(sim.s.lat, sim.s.lon).y > -800, 'still on the runway');
  }
});

test('brake test: the captain rolls, we stop, and it says what it measured', async () => {
  for (const dead of [false, true]) {
    const sim = cessna(lined()), said = [], c = createCopilot({ type: C172, sim, joystick: true, say: t => said.push(t) }), was = sim.set; if (dead) sim.set = (n, u, x) => { if (!n.startsWith('BRAKE')) was(n, u, x); };
    assert.equal((await c.order({ do: 'brake_test' })).ok, false); sim.s.park = 0; was('GENERAL ENG', '', 100); run(sim, c, 30, () => sim.s.gs > 15); assert.ok((await c.order({ do: 'heard', text: 'brake test' })).ok); run(sim, c, 10, () => c.mode === 'off');
    assert.equal(c.mode, 'off'); assert.match(said.at(-1), dead ? /too weak/ : /brakes work/);
  }
});

test('reverse teardrop: over the field, round, down into the downwind, and lands', async () => {
  const sim = cessna({ ...lined(), wind: [200, 5] }), said = [], legs = [], c = createCopilot({ type: C172, sim, joystick: true, say: t => said.push(t), read: async () => PLN('Reverse Teardrop'), heights: async pts => pts.map(() => 40) });
  const b = await c.order({ do: 'brief', plan: 'x.PLN' }); assert.ok(b.ok, b.say); assert.match(b.say, /across the field at 1540/); assert.ok((await c.order({ do: 'takeoff' })).ok); let left = 0;
  sim.on(s => { const p = c.pilot, n = p.names?.[p.leg]; if (n && legs.at(-1) !== n) { legs.push(n); if (n === 'TRDP3') assert.ok(s.alt > 1440, `${s.alt}`); } if (p.df) left = Math.max(left, s.bnk); }); run(sim, c, 2400, () => c.mode === 'off');
  assert.equal(c.pilot.phase, 'parked', said.join(' | ')); assert.deepEqual(legs, ['ICLB', 'TRDP1', 'TRDP2', 'TRDP3', 'TRDP4', 'BASE', 'FINAL', 'RW19']); assert.ok(left > 10, 'turned back to the left');
});

test('never waits for a point: skips on the word, and by itself when a point only gets further away', async () => {
  for (const how of ['word', 'behind']) {
    const sim = cessna({ ...lined(), wind: [200, 5] }), said = [], logs = [], c = createCopilot({ type: C172, sim, joystick: true, say: t => said.push(t), log: t => logs.push(t), read: async () => PLN('Reverse Teardrop'), heights: async pts => pts.map(() => 40) });
    assert.ok((await c.order({ do: 'brief', plan: 'x.PLN' })).ok); assert.ok((await c.order({ do: 'heard', text: 'take off' })).ok);
    const on = n => c.pilot.names?.[c.pilot.leg] === n; run(sim, c, 2400, () => on('TRDP1')); run(sim, c, 5); assert.ok(on('TRDP1'));
    if (how === 'word') { const o = await c.order({ do: 'heard', text: 'next point' }); assert.ok(o.ok, o.say); assert.ok(on('TRDP2')); }
    else { const p = c.pilot, i = p.leg, q = plane2d(64, -22)(sim.s.lat, sim.s.lon), h = sim.s.hdg * Math.PI / 180; p.legs = p.legs.with(i - 1, { x: q.x, y: q.y }).with(i, { x: q.x + Math.sin(h) * 40000, y: q.y + Math.cos(h) * 40000 }); run(sim, c, 60); p.legs = p.legs.with(i, { x: q.x - Math.sin(h) * 3000, y: q.y - Math.cos(h) * 3000 }); run(sim, c, 20); assert.ok(!on('TRDP1'), 'still waiting for it'); }
    run(sim, c, 2400, () => c.mode === 'off'); assert.equal(c.pilot.phase, 'parked', said.join(' | '));
  }
});

test('every pattern type the simulator offers has its points, and an unknown one is refused by name', () => {
  const xy = plane2d(64, -22), names = (exit, entry) => { const p = readPlan(PLN()); Object.assign(p.exit, { type: exit, side: 'left' }); Object.assign(p.entry, { type: entry, side: 'left' }); return planRoute(p, FIELD, FIELD, xy).points; };
  for (const t of ENTRIES) assert.ok(names('Initial Climb', t).some(q => q.name === 'FINAL'), t);
  for (const t of EXITS) assert.equal(names(t, 'Downwind')[0].name, 'ICLB', t);
  const p = Object.fromEntries(names('Initial Climb', 'Teardrop').map(q => [q.name, q])); assert.deepEqual(Object.keys(p).filter(n => n.startsWith('TRDP')), ['TRDP1', 'TRDP2', 'TRDP3', 'TRDP4']);
  assert.ok(Math.abs(p.TRDP2.x + p.TRDP1.x * 2) < 2 || Math.abs(p.TRDP2.x - p.TRDP1.x) > 3 * Math.abs(p.TRDP1.x) - 5, 'twice as far out on the other side'); assert.ok(p.TRDP1.alt > p.TRDP4.alt);
  assert.throws(() => names('Spiral', 'Downwind'), /departure "Spiral"/); assert.throws(() => names('Initial Climb', 'Loop'), /entry "Loop"/);
});
