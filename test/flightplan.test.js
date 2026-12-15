import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Airports } from '../src/world/airports.js';
import { Navaids } from '../src/world/navaids.js';
import { AIRCRAFT_TYPES as T } from '../src/world/catalog.js';
import { planFlight, cruiseAltitude, positionOnPlan } from '../src/flightplan/plan.js';
import { toFms, parseFms, parseLnmpln, airacCycle } from '../src/flightplan/formats.js';

const airports = Airports.load();
const navaids = Navaids.load();

test('VFR Skylark (C172 class) plan between two Sao Paulo area fields', () => {
  const p = planFlight({ from: airports.get('SBGR'), to: airports.get('SBRJ'), type: T.skylark, navaids });
  assert.equal(p.rules, 'VFR');
  assert.ok(p.waypoints.length >= 3, 'hops via at least one navaid');
  assert.ok(p.routeKm < p.directKm * 1.1, 'detour stays small');
  assert.equal(p.cruiseFt % 1000, 500, 'VFR altitudes end in 500');
  assert.ok(p.depRunway && p.arrRunway);
  assert.ok(p.fuel.blockKg > p.fuel.tripKg);
});

test('hemispheric rule: odd thousands eastbound, even westbound', () => {
  assert.equal(Math.floor(cruiseAltitude(T.skylark, 0, 0, 300, 90) / 1000) % 2, 1);
  assert.equal(Math.floor(cruiseAltitude(T.skylark, 0, 0, 300, 270) / 1000) % 2, 0);
  assert.equal((cruiseAltitude(T.albatross, 0, 0, 1500, 90) / 1000) % 2, 1);
  assert.equal((cruiseAltitude(T.albatross, 0, 0, 1500, 270) / 1000) % 2, 0);
});

test('positions follow the route and the vertical profile', () => {
  const p = planFlight({ from: airports.get('SBGR'), to: airports.get('SBRJ'), type: T.skylark, navaids });
  const start = positionOnPlan(p, 0), mid = positionOnPlan(p, 0.5), end = positionOnPlan(p, 1);
  assert.ok(Math.abs(start.lat - p.waypoints[0].lat) < 1e-6);
  assert.equal(mid.phase, 'cruise');
  assert.equal(Math.round(mid.altFt), p.topFt);
  assert.ok(Math.abs(end.lat - p.waypoints.at(-1).lat) < 1e-6);
});

test('X-Plane .fms export round-trips', () => {
  const p = planFlight({ from: airports.get('KSEA'), to: airports.get('KPDX'), type: T.skylark, navaids });
  const fms = toFms(p, Date.UTC(2026, 11, 15));
  assert.match(fms, /^I\n1100 Version\nCYCLE 2612\nADEP KSEA\n/);
  assert.match(fms, /NUMENR \d+/);
  const back = parseFms(fms);
  assert.equal(back.from, 'KSEA');
  assert.equal(back.to, 'KPDX');
  assert.equal(back.waypoints.length, p.waypoints.length);
  assert.equal(back.depRunway, p.depRunway.id);
});

test('AIRAC cycles', () => {
  assert.equal(airacCycle(Date.UTC(2025, 0, 23)), '2501');
  assert.equal(airacCycle(Date.UTC(2025, 0, 22)), '2413');
  assert.equal(airacCycle(Date.UTC(2026, 0, 1)), '2513');
});

test('Little Navmap .lnmpln import', () => {
  const xml = `<?xml version="1.0"?><LittleNavmap><Flightplan><Header><CruisingAlt>4500</CruisingAlt></Header><Waypoints>
    <Waypoint><Ident>SBMT</Ident><Type>AIRPORT</Type><Pos Lon="-46.637800" Lat="-23.509100" Alt="2371.00"/></Waypoint>
    <Waypoint><Ident>SCP</Ident><Type>VOR</Type><Pos Lon="-46.0" Lat="-23.2" Alt="4500.00"/></Waypoint>
    <Waypoint><Ident>SBJD</Ident><Type>AIRPORT</Type><Pos Lon="-46.943900" Lat="-23.180900" Alt="2470.00"/></Waypoint>
  </Waypoints></Flightplan></LittleNavmap>`;
  const p = parseLnmpln(xml);
  assert.equal(p.from, 'SBMT'); assert.equal(p.to, 'SBJD'); assert.equal(p.cruiseFt, 4500);
  assert.deepEqual(p.waypoints.map(w => w.kind), ['airport', 'vor', 'airport']);
});
