import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, profileFor, decodeBytes } from '../src/bridge/xplane/aircraft.js';
import { Systems } from '../src/bridge/xplane/systems.js';

// A stand-in for XPlaneClient that keeps values in memory.
class FakeClient {
  constructor(values = {}) {
    this.values = new Map(Object.entries(values));
    this.commands = [];
  }
  async lookup() {}
  async subscribe() {}
  set(writes) {
    for (const [n, v, i] of writes) {
      if (i === undefined) this.values.set(n, v);
      else { const a = [...(this.values.get(n) ?? [])]; a[i] = v; this.values.set(n, a); }
    }
    return true;
  }
  async command(name) { this.commands.push(name); }
  async get(name) { return this.values.get(name) ?? 1; }
}

const quiet = { pauseMs: 0, say: () => {} };

test('profiles are found from the aircraft path', () => {
  assert.equal(profileFor('Aircraft/Laminar Research/Cessna 172 SP/Cessna_172SP.acf').id, 'c172');
  assert.equal(profileFor('Aircraft/Laminar Research/Cessna 172 SP/Cessna_172SP_G1000.acf').id, 'c172-g1000');
  assert.equal(profileFor('Aircraft/Laminar Research/Boeing 737-800/b738.acf').id, 'b738');
  assert.equal(profileFor('Aircraft/Laminar Research/Airbus A330-300/A330.acf').id, 'a333');
  assert.equal(profileFor('Aircraft/B737-800X/b738.acf').id, 'zibo738');
  assert.equal(profileFor('Aircraft/B737-800X/b738_4k.acf').id, 'zibo738');
  assert.equal(profileFor('Aircraft/LevelUp/737-700.acf'), null);
  assert.equal(decodeBytes('QzE3MgAAAA=='), 'C172');
});

test('every checklist item names a switch, flap setting or mode the aircraft has', () => {
  for (const p of PROFILES) {
    for (const [name, items] of Object.entries(p.checklists)) {
      for (const it of items) {
        for (const [k] of it.set ? [it.set, ...(it.also ?? [])] : []) assert.ok(p.switches[k], `${p.id} ${name}: ${k}`);
        if (it.flaps !== undefined) assert.ok(it.flaps in p.flaps, `${p.id} ${name}: flaps ${it.flaps}`);
        if (it.ap) assert.ok(p.autopilot[it.ap], `${p.id} ${name}: ${it.ap}`);
      }
    }
  }
});

test('a checklist flips only the switches that need it', async () => {
  const p = profileFor('Cessna_172SP.acf');
  const x = new FakeClient({
    'sim/cockpit2/electrical/battery_on': [1, 0],
    'sim/cockpit2/switches/beacon_on': 0,
    'sim/cockpit2/controls/parking_brake_ratio': 1,
  });
  const s = new Systems(x, p, quiet);
  const done = await s.runChecklist('before start');
  assert.equal(s.switch('beacon'), 1);
  assert.equal(s.switch('magnetos'), 3);
  assert.deepEqual(x.values.get('sim/cockpit2/electrical/battery_on'), [1, 0]);
  assert.equal(done.find(d => d.say === 'Battery on').result, 'checked');
  assert.equal(done.find(d => d.say === 'Beacon on').result, 'done');
});

test('the parking brake moves the lever each jet really has', async () => {
  const VALVE = 'sim/cockpit2/controls/park_brake_valve', x = new FakeClient({ [VALVE]: 1 });
  const s = new Systems(x, PROFILES.find(p => p.id === 'b738'), quiet);
  assert.equal(await s.parkingBrake(false), true);
  assert.equal(x.values.get(VALVE), 0);
  await s.parkingBrake(true);
  assert.equal(x.values.get(VALVE), 1);
  assert.equal(x.values.get('sim/cockpit2/controls/left_brake_ratio'), 0);
  const a = new FakeClient();
  await new Systems(a, PROFILES.find(p => p.id === 'a333'), quiet).parkingBrake(false);
  assert.deepEqual(a.commands, ['laminar/A333/switch/parking_brake_left']);
});

test('the A330 uses its own strobe switch and asks for the transponder', async () => {
  const said = [], x = new FakeClient({ 'sim/cockpit2/controls/flap_handle_request_ratio': 0 });
  const s = new Systems(x, PROFILES.find(p => p.id === 'a333'), { pauseMs: 0, say: m => said.push(m) });
  await s.runChecklist('before takeoff');
  assert.deepEqual(x.commands, Array(2).fill('laminar/A333/toggle_switch/strobe_pos_up'));
  assert.ok(said.some(m => /Transponder: please/.test(m)));
  assert.equal(s.setFlaps('1').ok, true);
  assert.equal(x.values.get('sim/cockpit2/controls/flap_handle_request_ratio'), 0.25);
});

test('flaps are refused above their limit speed', () => {
  const p = profileFor('Cessna_172SP.acf');
  const x = new FakeClient({ 'sim/cockpit2/gauges/indicators/airspeed_kts_pilot': 100, 'sim/cockpit2/controls/flap_ratio': 0 });
  const s = new Systems(x, p, quiet);
  assert.equal(s.setFlaps('20').ok, false);
  assert.equal(s.flapsLabel(), '0');
  assert.equal(s.setFlaps('10').ok, true);
  assert.equal(s.flapsLabel(), '10');
  assert.throws(() => s.setFlaps('40'));
});

test('autopilot modes are pressed only when off', async () => {
  const p = profileFor('Cessna_172SP_G1000.acf');
  const x = new FakeClient({ 'sim/cockpit2/autopilot/heading_status': 2, 'sim/cockpit2/autopilot/nav_status': 0 });
  const s = new Systems(x, p, quiet);
  assert.equal(await s.engage('hdg'), false);
  assert.equal(await s.engage('nav'), true);
  assert.deepEqual(x.commands, ['sim/autopilot/NAV']);
  await assert.rejects(() => new Systems(x, profileFor('Cessna_172SP.acf'), quiet).engage('vnav'));
});

test('the G1000 plan load presses the manual\'s keys and finds the plan in the catalog', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { catalogIndex, loadKeys } = await import('../src/bridge/xplane/g1000.js');
  const dir = mkdtempSync(join(tmpdir(), 'xp-'));
  mkdirSync(join(dir, 'Output', 'FMS plans'), { recursive: true });
  for (const f of ['LOWSLOWS.fms', 'SBSGSBJP.fms', 'KLAXKSFO.fms', 'notes.txt']) writeFileSync(join(dir, 'Output', 'FMS plans', f), '');
  assert.equal(catalogIndex(dir, 'SBSGSBJP.fms').index, 2);
  assert.throws(() => catalogIndex(dir, 'XXXXYYYY.fms'));
  assert.deepEqual(loadKeys(2).map(k => k.split('_').slice(1).join('_')), ['fpl', 'fms_inner_up', 'cursor', 'fms_outer_up', 'fms_outer_up', 'ent']);
});

test('the Zibo reads its modes from the pilot display and turns on what is missing', async () => {
  const p = PROFILES.find(x => x.id === 'zibo738'), ap = n => `laminar/B738/autopilot/${n}`;
  const x = new FakeClient({ [ap('cmd_a_status')]: 1, [ap('pfd_hdg_mode')]: [1, 1], [ap('pfd_hdg_mode_arm')]: [1, 1], [ap('pfd_alt_mode')]: [4, 4], [ap('pfd_alt_mode_arm')]: [1, 1], [ap('app_status')]: 1, [ap('pfd_spd_mode')]: [3, 3] });
  const s = new Systems(x, p, quiet);
  assert.deepEqual(s.modes(), { servos: 2, fd: 0, hdg: 2, loc: 1, gs: 1, apr: 1, gpss: 0, vs: 0, alt: 2, flc: 0, at: 2 });
  x.set([[ap('pfd_hdg_mode'), [2, 2]], [ap('pfd_hdg_mode_arm'), [0, 0]], [ap('pfd_alt_mode'), [5, 5]], [ap('pfd_alt_mode_arm'), [0, 0]], [ap('app_status'), 0]]);
  assert.deepEqual([s.apStatus('loc'), s.apStatus('gs'), s.apStatus('apr'), s.apStatus('hdg')], [2, 2, 1, 0]);
  s.setSwitch('speedbrake', -0.5);
  assert.equal(x.values.get('laminar/B738/flt_ctrls/speedbrake_lever'), 0.0889);
  assert.equal(s.switch('speedbrake'), -0.5);
  const raw = n => x.values.get(n);
  assert.match(p.autopilot.at.command(raw), /arm_toggle/);
  x.set([[ap('autothrottle_arm_pos'), 1]]);
  assert.match(p.autopilot.at.command(raw), /speed_press/);
  x.set([['sim/cockpit2/engine/indicators/N1_percent', [3, 3]]]);
  await s.runChecklist('parking');
  assert.ok(x.commands.includes('laminar/B738/engine/mixture1_cutoff') && x.commands.at(-1) === 'laminar/B738/switch/battery_up');
});

test('a dial that the aircraft changes by itself is set again, but not hammered', () => {
  const x = new FakeClient(), sys = new Systems(x, PROFILES.find(p => p.id === 'zibo738'), quiet), said = [];
  sys.say = m => said.push(m);
  const name = sys.dials.vs; let writes = 0;
  const set = x.set.bind(x); x.set = w => { writes++; return set(w); };
  for (let t = 0; t < 3000; t += 100) sys.holdDial('vs', 0, t);
  assert.equal(writes, 1);
  x.values.set(name, -2000);
  sys.holdDial('vs', 0, 3000);
  assert.equal(x.values.get(name), 0);
  x.set = () => { writes++; };
  x.values.set(name, -2000); writes = 0;
  for (let t = 4000; t < 24000; t += 100) sys.holdDial('vs', 0, t);
  assert.ok(writes < 12, `${writes} writes`);
  assert.equal(said.length, 1);
  x.values.set(sys.dials.heading, 359.8); writes = 0; sys.holdDial('heading', 0, 0); sys.holdDial('heading', 0, 1000);
  assert.equal(writes, 1);
});

test('brakes and tiller use the aircraft own axes where it has them', () => {
  const x = new FakeClient(), own = new Systems(x, PROFILES.find(p => p.id === 'zibo738'), quiet), std = new Systems(x, PROFILES.find(p => p.id === 'b738'), quiet);
  own.brakes(0.158); own.tiller(0.4); std.brakes(0.3); std.tiller(0.4);
  assert.ok(Math.abs(x.values.get('laminar/B738/axis/left_toe_brake') - 0.5) < 0.01);
  assert.equal(x.values.get('laminar/B738/axis/nosewheel'), 0.4);
  assert.equal(x.values.get('sim/cockpit2/controls/right_brake_ratio'), 0.3);
  own.brakes(0);
  assert.equal(x.values.get('laminar/B738/axis/right_toe_brake'), 0);
});

test('cockpit lights: a dark cockpit is lit, lights the captain dimmed stay dimmed', async () => {
  const panel = 'laminar/B738/electric/panel_brightness', generic = 'laminar/B738/electric/generic_brightness';
  const x = new FakeClient({ [panel]: [0, 0.2, 0, 0], [generic]: [0, 0, 0, 0, 0, 0, 0.1, 0, 0] });
  const sys = new Systems(x, PROFILES.find(p => p.id === 'zibo738'), quiet);
  assert.equal(await sys.cockpitLights(), true);
  assert.deepEqual(x.values.get(panel), [0.75, 0.2, 0.75, 0.75]);
  assert.equal(x.values.get(generic)[6], 0.1);
  assert.equal(await sys.cockpitLights(), false);
});
