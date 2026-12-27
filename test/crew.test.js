import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request } from 'node:http';
import { loadSettings, saveSettings, DEFAULTS } from '../src/crew/settings.js';
import { ofpToPlan, briefing, fetchLatestOfp } from '../src/crew/simbrief.js';
import { fuelPerTank, writeFms } from '../src/crew/simload.js';
import { createCrewApp } from '../src/crew/server.js';
import { parseFms } from '../src/flightplan/formats.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'crew-'));

// Trimmed shape of a SimBrief json=v2 OFP.
const OFP = {
  params: { units: 'lbs', time_generated: '1765760000' },
  general: { initial_altitude: '6500', route: 'DCT SBG DCT' },
  atc: { callsign: 'AFK12' },
  aircraft: { icaocode: 'C172' },
  origin: { icao_code: 'LOWS', plan_rwy: '15', elevation: '1411', pos_lat: '47.793', pos_long: '13.004' },
  destination: { icao_code: 'LOWL', plan_rwy: '26', elevation: '980', pos_lat: '48.233', pos_long: '14.188' },
  navlog: { fix: [
    { ident: 'SBG', type: 'vor', pos_lat: '47.97', pos_long: '12.89', altitude_feet: '5000', is_sid_star: '0' },
    { ident: 'TOC', type: 'ltlg', pos_lat: '48.0', pos_long: '13.1', altitude_feet: '6500' },
    { ident: 'TOD', type: 'ltlg', pos_lat: '48.1', pos_long: '13.8', altitude_feet: '6500' },
    { ident: 'LOWL', type: 'apt', pos_lat: '48.233', pos_long: '14.188', altitude_feet: '980' },
  ] },
  fuel: { plan_ramp: '200', plan_takeoff: '195', plan_landing: '150' },
  weights: { payload: '400' },
};

test('settings start from defaults and save only valid values, no passwords', () => {
  const p = join(tmp(), 'settings.json');
  assert.deepEqual(loadSettings(p), DEFAULTS);
  const s = saveSettings({ simbrief: { username: 'carlos', password: 'nope' }, aircraft: 'c172' }, p);
  assert.equal(s.simbrief.username, 'carlos');
  assert.ok(!('password' in s.simbrief));
  assert.ok(!readFileSync(p, 'utf8').includes('nope'));
  assert.throws(() => saveSettings({ simbrief: { pilotId: 'abc' } }, p), /pilot ID/);
  assert.throws(() => saveSettings({ aircraft: 'b747' }, p), /Aircraft/);
  assert.equal(loadSettings(p).aircraft, 'c172');
});

test('a SimBrief OFP becomes a plan with fuel and payload in kg', () => {
  const plan = ofpToPlan(OFP);
  assert.equal(plan.from, 'LOWS');
  assert.equal(plan.to, 'LOWL');
  assert.deepEqual(plan.waypoints.map(w => w.ident), ['LOWS', 'SBG', 'LOWL']);
  assert.equal(plan.waypoints[1].kind, 'vor');
  assert.equal(plan.fuelKg.ramp, 91);
  assert.equal(plan.payloadKg, 181);
  assert.match(briefing(plan), /AFK12: LOWS runway 15 to LOWL runway 26, cruise 6500 ft, fuel 91 kg/);
});

test('json=v2 sends the navlog as a plain list and an ISO time', () => {
  const v2 = { ...OFP, params: { units: 'kgs', time_generated: '2026-12-15T01:43:40Z' }, navlog: OFP.navlog.fix };
  const plan = ofpToPlan(v2);
  assert.deepEqual(plan.waypoints.map(w => w.ident), ['LOWS', 'SBG', 'LOWL']);
  assert.equal(plan.generatedAt, '2026-12-15T01:43:40.000Z');
  assert.equal(plan.fuelKg.ramp, 200);
});

test('the .fms written from a SimBrief plan reads back', () => {
  const dir = tmp();
  const file = writeFms(ofpToPlan(OFP), dir);
  assert.ok(file.endsWith(join('Output', 'FMS plans', 'LOWSLOWL.fms')));
  const back = parseFms(readFileSync(file, 'utf8'));
  assert.equal(back.from, 'LOWS');
  assert.equal(back.depRunway, '15');
  assert.equal(back.waypoints.length, 3);
});

test('fuel is spread by tank share and capped at capacity', () => {
  assert.deepEqual(fuelPerTank(100, 145, [0.5, 0.5]), [50, 50]);
  assert.deepEqual(fuelPerTank(500, 145, [0.5, 0.5]), [72.5, 72.5]);
});

test('SimBrief fetch needs a username or ID and reports its errors', async () => {
  await assert.rejects(() => fetchLatestOfp({}), /Settings/);
  let asked;
  const ok = await fetchLatestOfp({ username: 'carlos' }, async url => { asked = url; return new Response(JSON.stringify(OFP)); });
  assert.match(asked, /username=carlos&json=v2/);
  assert.equal(ok.origin.icao_code, 'LOWS');
  await assert.rejects(
    () => fetchLatestOfp({ pilotId: '1' }, async () => new Response('<OFP><fetch><status>Error: Unknown UserID</status></fetch></OFP>', { status: 400 })),
    /Unknown UserID/,
  );
});

test('the crew server answers only local requests and JSON posts', async () => {
  const dir = tmp();
  const server = createServer(createCrewApp({ settingsPath: join(dir, 's.json'), fetchImpl: async () => new Response(JSON.stringify(OFP)) }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const foreign = await new Promise(r => request(`${base}/api/crew/settings`, { headers: { host: 'evil.example' } }, res => { res.resume(); r(res.statusCode); }).end());
    assert.equal(foreign, 403);
    assert.equal((await fetch(`${base}/api/crew/settings`, { method: 'POST', body: 'x=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
    const saved = await (await fetch(`${base}/api/crew/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ simbrief: { username: 'carlos' }, xplane: { folder: dir } }) })).json();
    assert.equal(saved.settings.simbrief.username, 'carlos');
    const got = await (await fetch(`${base}/api/crew/simbrief/fetch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
    assert.match(got.briefing, /LOWS/);
    const sent = await (await fetch(`${base}/api/crew/simbrief/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fuelAndPayload: false }) })).json();
    assert.ok(existsSync(sent.fms));
    assert.equal((await fetch(`${base}/`)).status, 200);
  } finally { server.close(); }
});

test('a plan can change runway and drop its procedures', async () => {
  const { replan } = await import('../src/crew/simbrief.js');
  const plan = { from: 'SBSG', to: 'SBRF', depRunway: { id: '12' }, arrRunway: { id: '36' }, waypoints: [{ ident: 'SBSG' }, { ident: 'SG017', sidStar: true }, { ident: 'EDVEG', sidStar: false }, { ident: 'LOLUK', sidStar: true }, { ident: 'SBRF' }] };
  const r = replan(plan, { arr: 18, direct: true });
  assert.deepEqual([r.depRunway.id, r.arrRunway.id, r.waypoints.map(w => w.ident).join(' ')], ['12', '18', 'SBSG EDVEG SBRF']);
  assert.equal(plan.waypoints.length, 5);
});
