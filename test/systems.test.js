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
}

const quiet = { pauseMs: 0, say: () => {} };

test('profiles are found from the aircraft path', () => {
  assert.equal(profileFor('Aircraft/Laminar Research/Cessna 172 SP/Cessna_172SP.acf').id, 'c172');
  assert.equal(profileFor('Aircraft/Laminar Research/Cessna 172 SP/Cessna_172SP_G1000.acf').id, 'c172-g1000');
  assert.equal(profileFor('Aircraft/Laminar Research/Boeing 737-800/b738.acf').id, 'b738');
  assert.equal(profileFor('Aircraft/Laminar Research/Airbus A330-300/A330.acf').id, 'a333');
  assert.equal(profileFor('Aircraft/Zibo/B737-800X/b738.acf'), null);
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
