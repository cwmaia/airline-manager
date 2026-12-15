import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Airports } from '../src/world/airports.js';
import { Navaids } from '../src/world/navaids.js';
import { planFlight } from '../src/flightplan/plan.js';
import { AIRCRAFT_TYPES } from '../src/world/catalog.js';
import { distanceKm } from '../src/world/geo.js';
import { buildRidePath, kmAt, sampleAt, glideFt, progressAt } from '../src/bridge/xplane/ridepath.js';

const airports = Airports.load();
const navaids = Navaids.load();
const flightFor = (from, to, type = 'skylark') => {
  const a = airports.get(from), b = airports.get(to);
  return { id: 'fl_test', plan: planFlight({ from: a, to: b, type: AIRCRAFT_TYPES[type], navaids }), fromAirport: a, toAirport: b };
};

test('ride path starts on the departure threshold and stops on the arrival runway', () => {
  const f = flightFor('LOWS', 'EDPC');
  const p = buildRidePath(f);
  const start = sampleAt(p, kmAt(p, 0)), end = sampleAt(p, kmAt(p, 1));
  assert.ok(distanceKm(start, f.plan.depRunway) < 0.01);
  assert.equal(start.onGround, true);
  assert.equal(end.phase, 'stopped');
  assert.ok(distanceKm(end, f.plan.arrRunway) < 0.8, 'stops within the arrival runway');
  assert.ok(Math.abs(end.headingDeg - f.plan.arrRunway.hdg) < 5, 'rolls out on the runway heading');
});

test('climbs, cruises at the plan altitude and glides in', () => {
  const p = buildRidePath(flightFor('LOWS', 'EDPC'));
  const mid = sampleAt(p, p.totalKm / 2);
  assert.equal(mid.altFt, p.topFt);
  assert.equal(mid.aglWeight, 0);
  const fin = sampleAt(p, p.touchdownKm - 2);
  assert.ok(Math.abs(fin.aglFt - 2 * 172) < 15, '3 degree glide: ~172 ft per km');
  assert.equal(fin.aglWeight, 1);
  let prev = -1;
  for (let f = 0; f <= 1.0001; f += 0.01) { const km = kmAt(p, f); assert.ok(km >= prev); prev = km; }
});

test('flare meets the glide and touches down gently', () => {
  assert.equal(glideFt(0), 0);
  assert.ok(Math.abs(glideFt(0.3) - glideFt(0.30001)) < 0.01);
  assert.ok(glideFt(0.01) < 1);
});

test('progress follows the server air times', () => {
  assert.equal(progressAt({ airborneAt: 1000, touchdownAt: 3000 }, 2000), 0.5);
});

test('helicopters go airport to airport without runways', () => {
  const p = buildRidePath(flightFor('LOWS', 'LOWZ', 'wren'));
  assert.equal(p.depRunway, null);
  assert.equal(sampleAt(p, kmAt(p, 1)).phase, 'stopped');
});

test('turns are rounded: heading changes gradually in the air', () => {
  const p = buildRidePath(flightFor('LOWS', 'EDPC'));
  let prev = null, worst = 0;
  for (let km = p.liftoffKm + 0.1; km < p.touchdownKm - 0.1; km += 0.05) {
    const s = sampleAt(p, km);
    if (prev !== null) worst = Math.max(worst, Math.abs(((s.headingDeg - prev + 540) % 360) - 180));
    prev = s.headingDeg;
  }
  assert.ok(worst < 6, `largest heading step per 50 m was ${worst.toFixed(1)} deg`);
});

test('a circuit takes off and lands on the same runway', async () => {
  const { planCircuit } = await import('../src/flightplan/plan.js');
  const a = airports.get('LOWS');
  const plan = planCircuit({ airport: a, type: AIRCRAFT_TYPES.skylark, runwayId: '33' });
  assert.equal(plan.depRunway.id, '33');
  assert.equal(plan.topFt, 2400);
  const p = buildRidePath({ id: 'c', plan, fromAirport: a, toAirport: a });
  const end = sampleAt(p, kmAt(p, 1));
  assert.ok(Math.abs(end.headingDeg - 337) < 5);
  assert.ok(Math.max(...Array.from({ length: 50 }, (_, i) => sampleAt(p, (p.totalKm * i) / 50).altFt)) <= 2400);
});
