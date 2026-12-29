import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';

const home = mkdtempSync(join(tmpdir(), 'talk-'));
process.env.COPILOT_PIPE = join(tmpdir(), 'no-such-pipe');
process.env.MSFS_COPILOT_PIPE = join(tmpdir(), 'no-such-msfs-pipe');
process.env.CREW_SETTINGS = join(home, 'settings.json');
const { pushCheck, takeoffCheck, cabinCheck, stableCheck, summary } = await import('../src/crew/voice/checks.js');
const { Callouts } = await import('../src/crew/voice/callouts.js');
const { Initiative } = await import('../src/crew/voice/initiative.js');
const { sentences, speakable } = await import('../src/crew/voice/words.js');
const { Brain, TOOLS } = await import('../src/crew/voice/brain.js');
const { describe } = await import('../src/crew/voice/describe.js');
const { Notebook, run, sessionId } = await import('../src/crew/voice/notebook.js');
const { Memory } = await import('../src/crew/voice/memory.js');
const { Crew, isStop } = await import('../src/crew/voice/crew.js');
const { hearOrder, hearOrders, makeOrder, yesOrNo } = await import('../src/crew/voice/orders.js');
const { pageWords, repair, vocabulary } = await import('../src/crew/voice/vocabulary.js');
const { Copilot } = await import('../src/crew/voice/copilot.js');
const { Hands } = await import('../src/bridge/xplane/hands.js');
const { serve } = await import('../src/bridge/xplane/desk.js');
const { profileFor } = await import('../src/bridge/xplane/aircraft.js');
const { openLine } = await import('../src/bridge/msfs/line.js');
const { joinMsfs, readings } = await import('../src/bridge/msfs/cockpit.js');
const { TalkKey } = await import('../src/crew/voice/key.js');
const { createTalkServer } = await import('../src/crew/voice/server.js');
const { fakeXPlane } = await import('./helpers/fake-xplane.js');

const PLAN = { from: 'CYHZ', to: 'CYYZ', cruiseFt: 36000, route: 'DCT', fuelKg: {}, payloadKg: null, waypoints: [{ elev: 477 }, { elev: 569 }] };
const shut = { Fwd_Cargo: 0, aft_Cargo: 0, L1: 0, R1: 0, L2: 0, R2: 0 };
const GOOD = {
  known: true, aircraft: 'Zibo', doors: shut, windows: { capt: 0, fo: 0 }, fltAltFt: 36000, landAltFt: 550, pressMode: 'AUTO', beacon: true, windowHeat: { l_side: true, l_fwd: true, r_side: true, r_fwd: true },
  centreFuelKg: 3000, centrePumps: { 1: true, 2: true }, centreLowPressure: { 1: false, 2: false },
  fuelPumps: { lft1: true, lft2: true, rgt1: true, rgt2: true }, bleed1: true, bleed2: true, bleedApu: false, packL: 'AUTO', packR: 'AUTO', isolation: 'AUTO', probeHeat: { capt: true, fo: true }, positionLight: 'STROBE', flaps: 5, takeoffFlaps: 5, v1: 138, vr: 140,
};
const wait = async (f, ms = 4000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out: ${f}`); await new Promise(r => setTimeout(r, 15)); } };

test('checks pass a good aircraft and catch what went wrong on real flights', () => {
  assert.ok(pushCheck(GOOD, PLAN).every(i => i.ok === true));
  assert.ok(takeoffCheck(GOOD, PLAN).every(i => i.ok === true));
  const bad = pushCheck({ ...GOOD, doors: { ...shut, aft_Cargo: 1 }, fltAltFt: 0, landAltFt: 0 }, PLAN);
  assert.deepEqual(bad.filter(i => i.ok === false).map(i => i.id), ['doors', 'flight altitude', 'landing altitude']);
  assert.match(summary(bad), /^Not yet\. aft cargo door open/);
});

test('an unread value is unknown, never fine', () => {
  const { aft_Cargo, ...some } = shut;
  const c = pushCheck({ ...GOOD, doors: some, landAltFt: undefined }, PLAN);
  assert.equal(c.find(i => i.id === 'doors').ok, null);
  assert.equal(c.find(i => i.id === 'landing altitude').ok, null);
  assert.match(summary(c), /look yourself/);
  assert.equal(pushCheck(GOOD, null).find(i => i.id === 'flight altitude').ok, null);
  assert.ok(takeoffCheck({}, PLAN).every(i => i.ok === null));
  assert.equal(cabinCheck({ altFt: 9000 }).ok, null);
});

test('the cabin is judged by its result, with the numbers seen live', () => {
  assert.equal(cabinCheck({ altFt: 13600, cabinAltFt: 6800, cabinDiffPsi: 2.7 }, 477).ok, true);
  assert.equal(cabinCheck({ altFt: 36000, cabinAltFt: 7800, cabinDiffPsi: 7.5 }, 477).ok, true);
  assert.equal(cabinCheck({ altFt: 11500, cabinAltFt: 10300, cabinDiffPsi: 0.4 }, 477).ok, false);
  assert.equal(cabinCheck({ altFt: 6000, cabinAltFt: 5700, cabinDiffPsi: 0.1 }, 477).ok, false);
});

// Flies a simple profile through the callouts, 10 steps a second.
function fly(c, legs, start) {
  let s = { simTime: 0, known: true, gear: [1, 1, 1], v1: 138, vr: 140, n1: [90, 90], ...start };
  const said = [];
  for (const { secs, ...to } of legs) {
    const from = s;
    for (let i = 1; i <= secs * 10; i++) {
      const k = i / (secs * 10);
      s = { ...from, simTime: from.simTime + i / 10 };
      for (const [n, v] of Object.entries(to)) s[n] = typeof v === 'number' && typeof from[n] === 'number' ? from[n] + (v - from[n]) * k : v;
      said.push(...c.feed(s, PLAN).map(x => x.text));
    }
  }
  return said;
}
const GROUND = { onGround: true, iasKt: 0, altFt: 477, aglFt: 0, vsFpm: 0, cabinAltFt: 477, cabinDiffPsi: 0, flaps: 5, selSpeed: 145 };

test('a normal flight gets each callout once, in order, with no false cabin alarm', () => {
  const said = fly(new Callouts(), [
    { secs: 30, iasKt: 145 }, { secs: 1, onGround: false, vsFpm: 2000 }, { secs: 200, altFt: 12000, aglFt: 11500, cabinAltFt: 4000, cabinDiffPsi: 4 },
    { secs: 400, altFt: 36000, aglFt: 35500, cabinAltFt: 7800, cabinDiffPsi: 7.5 }, { secs: 60, vsFpm: 0 }, { secs: 5, vsFpm: -2000 },
    { secs: 600, altFt: 4000, aglFt: 3500, cabinAltFt: 800, cabinDiffPsi: 1, flaps: 30, iasKt: 148 }, { secs: 5, vsFpm: -700 }, { secs: 200, altFt: 500, aglFt: 0 },
  ], GROUND);
  const order = ['Eighty knots', 'V 1', 'Rotate', 'Positive rate', 'Ten thousand feet, climbing', 'Ten thousand feet, descending. Landing lights and speed two fifty', 'One thousand. Stable', 'Five hundred'];
  assert.deepEqual(said.filter(t => !/^Cabin altitude/.test(t)), order);
  assert.equal(said.filter(t => /^Cabin altitude.*normal/.test(t)).length, 3);
});

test('a cabin that does not pressurize is called early and again', () => {
  const said = fly(new Callouts(), [{ secs: 1, onGround: false, vsFpm: 2000 }, { secs: 240, altFt: 11500, aglFt: 11000, cabinAltFt: 10300, cabinDiffPsi: 0.4 }], { ...GROUND, iasKt: 200 });
  const cabin = said.filter(t => /not pressurizing|too high/.test(t));
  assert.ok(cabin.length >= 2 && cabin.length <= 4, String(cabin.length));
  assert.match(cabin[0], /not pressurizing.*Stop the climb/);
});

test('centre pumps that are on but not pumping are caught, on the ground and in the climb', () => {
  const look = x => takeoffCheck({ ...GOOD, ...x }, PLAN).find(i => i.id === 'centre fuel pumps');
  assert.equal(look({ centreLowPressure: { 1: true, 2: true } }).ok, false);
  assert.equal(look({ centrePumps: { 1: true, 2: false } }).ok, false);
  assert.equal(look({ centreLowPressure: { 1: false } }).ok, null);
  assert.equal(look({ centreFuelKg: undefined }).ok, null);
  assert.equal(look({ centreFuelKg: 0, centrePumps: {} }).ok, true);
  const climb = kg => fly(new Callouts(), [{ secs: 1, onGround: false, vsFpm: 2000 }, { secs: 320, altFt: 15000, aglFt: 14500, cabinAltFt: 4000, cabinDiffPsi: 5, centreFuelKg: kg }], { ...GROUND, centreFuelKg: 5000 }).filter(t => /centre tank/.test(t)).length;
  assert.equal(climb(5000), 1);
  assert.equal(climb(4500), 0);
});

test('an unstable approach says why, and a freeze or restored flight stays quiet', () => {
  const said = fly(new Callouts({ takeoff: false }), [{ secs: 60, aglFt: 400, altFt: 900 }], { ...GROUND, onGround: false, aglFt: 1500, altFt: 2000, vsFpm: -900, gear: [0, 0, 0], iasKt: 190, flaps: 15 });
  assert.match(said[0], /Not stable: gear not down, flaps not set for landing, too fast/);
  assert.match(said[1], /Go around/);
  const c = new Callouts(), a = { ...GROUND, simTime: 50, n1: [90, 90], v1: 138, vr: 140, iasKt: 70 };
  c.feed(a, PLAN); c.feed({ ...a, simTime: 50, iasKt: 70 }, PLAN);
  assert.deepEqual(c.feed({ ...a, simTime: 51, iasKt: 145 }, PLAN).map(x => x.text), ['Rotate']);        // late ones are dropped
  assert.deepEqual(c.feed({ ...a, simTime: 10, altFt: 24000, onGround: false }, PLAN), []);
  assert.equal(stableCheck({}).ok, null);
});

// Runs the rules once a second; returns what was started, with the time.
function talkative(ini, legs, start, plan) {
  let s = { ...GOOD, simTime: 0, gsKt: 0, vsFpm: 0, altFt: 477, aglFt: 0, onGround: true, engines: [false, false], beacon: false, lat: 44.88, lon: -63.51, ...start };
  const out = []; let now = 1e6;
  for (const { secs, ...to } of legs) {
    const from = s;
    for (let i = 1; i <= secs; i++) {
      s = { ...from, simTime: from.simTime + i };
      for (const [n, v] of Object.entries(to)) s[n] = typeof v === 'number' && typeof from[n] === 'number' ? from[n] + (v - from[n]) * i / secs : v;
      const m = ini.feed(s, plan, { now: now += 1000 });
      if (m) out.push({ ...m, s });
    }
  }
  return out;
}
const TRIP = { ...PLAN, arrRunway: { id: '05' }, waypoints: [{ elev: 477, lat: 44.88, lon: -63.51 }, { elev: 569, lat: 43.68, lon: -79.63 }] };

test('the crew hands over a task, reminds, and says thank you when it is done', () => {
  const open = { ...shut, aft_Cargo: 1 };
  const out = talkative(new Initiative(), [{ secs: 10 }, { secs: 200, beacon: true, doors: open }, { secs: 5, doors: shut }], {}, TRIP);
  assert.match(out[0].brief, /at the gate/);
  assert.match(out[1].brief, /aft cargo door open \(Close the aft cargo door\).*Ask the captain/);
  assert.match(out[1].fallback, /Captain.*Close the aft cargo door/);
  assert.match(out[2].brief, /still open: Close the aft cargo door/);
  assert.equal(out[3].say, 'Thank you. All doors closed. That was the last one.');
  assert.equal(out.length, 4);
});

const FLIGHT = [
  { secs: 10 }, { secs: 60, beacon: true }, { secs: 60, engines: [true, true] }, { secs: 90, gsKt: 15 }, { secs: 30, gsKt: 145 }, { secs: 1, onGround: false, vsFpm: 2000 },
  { secs: 900, altFt: 36000, aglFt: 35500, gsKt: 440, lon: -66 }, { secs: 5, vsFpm: 0 }, { secs: 4800, lon: -77 }, { secs: 5, vsFpm: -2000 }, { secs: 1500, altFt: 700, aglFt: 130, gsKt: 145, lon: -79.6 },
  { secs: 5, aglFt: 5, vsFpm: -200 }, { secs: 1, onGround: true, aglFt: 0 }, { secs: 40, gsKt: 15, vsFpm: 0 }, { secs: 60, gsKt: 0 }, { secs: 60, engines: [false, false] },
];
const AGAIN = [...FLIGHT, { secs: 30, beacon: false }, { secs: 30, beacon: true }];
test('it speaks up through a whole flight, but never in the takeoff or landing', () => {
  const out = talkative(new Initiative(), FLIGHT, {}, TRIP), briefs = out.map(m => m.brief);
  const order = [/at the gate/, /beacon is on/, /engines are running/, /through ten thousand/, /levelled off/, /descent starts soon.*CYYZ.*runway 05/, /below ten thousand/, /have landed.*200 feet per minute/, /engines off/];
  let i = 0;
  for (const b of briefs) if (order[i]?.test(b)) i++;
  assert.equal(i, order.length, briefs.join('\n'));
  assert.equal(briefs.filter(b => /quiet for a while/.test(b)).length, 3);
  for (const { s } of out) assert.ok(s.onGround ? s.gsKt <= 35 : s.aglFt >= 3000);
  assert.match(talkative(new Initiative(), AGAIN, {}, TRIP).at(-1).brief, /beacon is on/);
  const quiet = talkative(new Initiative({ level: 'quiet' }), FLIGHT, {}, TRIP).map(m => m.brief);
  assert.equal(quiet.length, 3);
  assert.ok(!quiet.some(b => /quiet for a while|at the gate/.test(b)));
});

test('on a practice circuit without a plan it talks, but does not nag about the plan or the switches', () => {
  const { v1, vr, takeoffFlaps, ...set } = GOOD;
  const ini = new Initiative();
  let now = 0, s = { ...set, bleedApu: true, simTime: 0, gsKt: 0, vsFpm: 0, altFt: 569, aglFt: 0, onGround: true, engines: [true, true] };
  const out = [], step = (n, x) => { for (let i = 0; i < n; i++) { s = { ...s, ...x, simTime: s.simTime + 1 }; const m = ini.feed(s, null, { copilot: true, now: now += 1000 }); if (m) out.push(m.brief); } };
  step(400, {}); step(20, { gsKt: 140 }); step(60, { onGround: false, vsFpm: 1500, aglFt: 800, altFt: 1400 }); step(60, { vsFpm: 0, aglFt: 2430, altFt: 3000 }); step(60, { vsFpm: -700, aglFt: 900, altFt: 1500 }); step(30, { onGround: true, gsKt: 15, vsFpm: 0, aglFt: 0 });
  assert.equal(out.length, 3, out.join('\n'));
  assert.match(out[0], /practice flight.*A P U bleed is still on.*do not ask them to move anything/);
  assert.doesNotMatch(out[0], /flight altitude|takeoff speeds/);
  assert.match(out[1], /level on a practice flight/);
  assert.match(out[2], /have landed/);
});

test('it waits until nobody is talking, and drops what is out of date', () => {
  const ini = new Initiative(), s = { ...GOOD, simTime: 0, gsKt: 0, vsFpm: 0, altFt: 477, aglFt: 0, onGround: true, engines: [false, false], beacon: false };
  for (let t = 0; t < 20; t++) assert.equal(ini.feed({ ...s, simTime: t }, TRIP, { free: false, now: t * 1000 }), null);
  assert.match(ini.feed({ ...s, simTime: 21 }, TRIP, { now: 21000 }).brief, /at the gate/);
  const late = new Initiative();
  for (let t = 0; t < 20; t++) late.feed({ ...s, simTime: t }, TRIP, { free: false, now: t * 1000 });
  assert.equal(late.feed({ ...s, simTime: 400 }, TRIP, { now: 400000 }), null);
});

test('answers are split into sentences and made easy to say', () => {
  assert.deepEqual(sentences('Not yet. The door is open. Clo'), [['Not yet.', 'The door is open.'], 'Clo']);
  assert.deepEqual(sentences('Trim 5.2 units'), [[], 'Trim 5.2 units']);
  assert.equal(speakable('**FL360** at 7.5 psi — V1 is 138 kt'), 'flight level 3 6 0 at 7.5 p s i, V 1 is 138 knots');
});

// A client that replays prepared answers and records what it was asked.
function fakeClient(answers) {
  const asked = [];
  return { asked, beta: { messages: { stream(params, { signal } = {}) {
    asked.push(structuredClone(params));
    const a = answers.shift(), content = a.content ?? [{ type: 'text', text: a.text }];
    return {
      async *[Symbol.asyncIterator]() {
        for (const w of (a.text ?? '').split(/(?<= )/)) { await new Promise(r => setTimeout(r, a.slow ?? 0)); if (signal?.aborted) throw new Error('aborted'); yield { type: 'content_block_delta', delta: { type: 'text_delta', text: w } }; }
      },
      finalMessage: async () => ({ content, stop_reason: a.stop ?? 'end_turn', usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000 } }),
    };
  } } } };
}
const use = (name, input = {}) => ({ content: [{ type: 'tool_use', id: 't1', name, input }], stop: 'tool_use' });

test('Claude has only looking tools and its own logbook, and bad tool input is refused', async () => {
  assert.deepEqual(TOOLS.map(t => t.name), ['run_check', 'read_flight_computer', 'read_flight_plan', 'remember', 'order', 'ask_project']);
  const client = fakeClient([use('run_check', { check: 'push' }), { text: 'Not yet. The door is open.' }, use('run_check', { check: 'gear up' }), { text: 'Sorry.' }]);
  const ran = [], b = new Brain({ client, tools: { run_check: i => { ran.push(i.check); return 'NOT OK doors'; } } }), heard = [];
  await b.ask('ready?', 'S', s => heard.push(s));
  assert.deepEqual(heard, ['Not yet.', 'The door is open.']);
  await b.ask('gear', 'S', () => {});
  assert.deepEqual(ran, ['push']);
  assert.equal(b.messages[6].content[0].is_error, true);
  assert.ok(Math.abs(b.cost - 4 * (100 * 2 + 1000 * 0.1 + 50 * 10) / 1e6) < 1e-9);
});

test('a moment is marked, so Claude does not take it for the captain', async () => {
  const client = fakeClient([{ text: 'Captain, could you close the aft cargo door?' }]);
  const heard = [];
  await new Brain({ client, tools: {} }).ask('The beacon is on.', 'S', t => heard.push(t), undefined, { moment: true });
  assert.match(client.asked[0].messages[0].content, /^\[MOMENT\] The beacon is on/);
  assert.deepEqual(heard, ['Captain, could you close the aft cargo door?']);
});

test('the crew reads its handbooks and logbook at every start', () => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), m = new Memory(dir);
  assert.match(m.text(), /Cargo doors: both were open[\s\S]*Notes\n- nothing yet/);
  writeFileSync(join(dir, 'handbook.md'), 'Coach in small steps.');
  const a = m.add('note', 'Prefers flaps 30\nlandings'); m.add('flight', 'CYHZ to CYYZ');
  appendFileSync(m.path, 'broken line\n');
  const text = new Memory(dir).text();
  assert.match(text, /Coach in small steps/);
  assert.match(text, /## Flights\n- [\d-]+: CYHZ to CYYZ[\s\S]*## Notes\n- [\d-]+: Prefers flaps 30 landings/);
  m.remove(a.t);
  assert.deepEqual(m.entries().map(e => e.text), ['CYHZ to CYYZ']);
});

test('what it is told to remember, and each flight, is there after a restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), sim = await fakeXPlane();
  writeFileSync(process.env.CREW_SETTINGS, JSON.stringify({ xplane: { host: '127.0.0.1', port: sim.port, folder: dir } }));
  const client = fakeClient([use('remember', { note: 'FLE651 scored 9.1' }), { text: 'Noted.' }, { text: 'Nine point one.' }]);
  const start = () => { const c = new Crew({ home: dir, makeBrain: o => new Brain({ ...o, client }) }); c.options.voiceOnly = false; c.options.talkative = c.initiative.level = 'quiet'; c.saveKey(`sk-ant-test-${'x'.repeat(30)}`); return c; };
  const one = start();
  t.after(() => { one.close(); sim.close(); });
  one.run(); one.plan = PLAN;
  await wait(() => one.seen);
  const T = 'sim/time/total_running_time_sec', G = 'sim/flightmodel/failures/onground_any', V = 'sim/flightmodel/position/vh_ind_fpm', S = 'sim/flightmodel/position/groundspeed', A = 'sim/cockpit2/gauges/indicators/altitude_ft_pilot';
  sim.set({ [G]: 0, [T]: 200, [S]: 80, [V]: 1500 }); await wait(() => one.seen.simTime === 200);
  sim.set({ [T]: 1000, [A]: 2400, [V]: -210 }); await wait(() => one.seen.simTime === 1000);
  sim.set({ [T]: 1001, [G]: 1, [V]: 0 }); await wait(() => one.seen.simTime === 1001);
  sim.set({ [T]: 1030, [S]: 8 }); await wait(() => one.memory.entries().length === 1);
  assert.match(one.memory.entries()[0].text, /^CYHZ to CYYZ, .*14 minutes, up to 2400 ft, touchdown 210 feet per minute/);
  await one.ask('We scored 9.1, remember that');
  const two = start();
  await two.ask('What did we score?');
  assert.match(client.asked.at(-1).system, /touchdown 210[\s\S]*FLE651 scored 9\.1/);
});

test('a question goes to the project and its answer is spoken when it arrives', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), book = join(dir, 'notebook'), far = join(dir, 'far.git'), other = join(dir, 'other');
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe' });
  git(dir, 'init', '-q', '--bare', '-b', 'main', far); git(dir, 'clone', '-q', far, other);
  writeFileSync(join(other, 'handbook.md'), 'Carry on teaching pressurization.');
  git(other, 'add', '.'); git(other, 'commit', '-qm', 'a'); git(other, 'push', '-q', 'origin', 'HEAD:main'); git(dir, 'clone', '-q', far, book);
  const sim = await fakeXPlane(), sent = [], lines = [];
  writeFileSync(process.env.CREW_SETTINGS, JSON.stringify({ xplane: { host: '127.0.0.1', port: sim.port, folder: dir } }));
  const client = fakeClient([use('ask_project', { question: 'Why did the cabin not pressurize?' }), { text: 'Let me ask, one moment.' }, { text: 'About the cabin: both cargo doors were open.' }, { text: 'By the way, the new landing code is ready.' }]);
  const exec = async (cmd, args, o) => { if (cmd !== 'claude') return run(cmd, args, o); sent.push({ args, input: o.input }); return '{"ok":true}'; };
  const crew = new Crew({ home: dir, exec, makeBrain: o => new Brain({ ...o, client }), send: (type, d) => type === 'line' && lines.push(d.text) });
  t.after(() => { crew.close(); sim.close(); });
  crew.options.voiceOnly = false; crew.tick = 20; crew.initiative.level = 'quiet'; crew.saveKey(`sk-ant-test-${'x'.repeat(30)}`);
  assert.equal(sessionId('session_0123456789; rm'), null);
  crew.saveOptions({ project: 'https://claude.ai/code/session_0123456789abcdef' });
  crew.run(); await wait(() => crew.watch);
  crew.memory.add('note', 'Asked about pressurization');
  await crew.ask('Ask the project why the cabin did not pressurize');
  assert.deepEqual(sent[0].args, ['-p', '--cloud', 'session_0123456789abcdef', '--output-format', 'json']);
  const id = sent[0].input.match(/question (\w+)\]/)[1];
  assert.match(client.asked[0].system, /Carry on teaching pressurization/);
  await wait(() => { git(other, 'pull', '-q', 'origin', 'main'); return existsSync(join(other, 'logbook.jsonl')); }, 6000);
  assert.match(readFileSync(join(other, 'conversation.jsonl'), 'utf8'), /"who":"captain","text":"Ask the project why/);
  mkdirSync(join(other, 'say')); writeFileSync(join(other, 'say', '1.md'), 'The new landing code is ready.');
  mkdirSync(join(other, 'answers')); writeFileSync(join(other, 'answers', `${id}.md`), 'Both cargo doors were open.');
  git(other, 'add', '.'); git(other, 'commit', '-qm', 'b'); git(other, 'push', '-q', 'origin', 'HEAD:main');
  await wait(() => lines.includes('About the cabin: both cargo doors were open.'), 12000);
  assert.match(client.asked.at(-1).messages.at(-1).content, /\[MOMENT\] The project answered.*Both cargo doors were open/);
  await wait(() => lines.includes('The new landing code is ready.'));                    // in the same words
  assert.equal(crew.notebook.messages().length, 0);
});

// Windows has pipe names, other systems a file.
const pipeName = () => (process.platform === 'win32' ? `\\\\.\\pipe\\afk-test-${Math.random()}` : join(mkdtempSync(join(tmpdir(), 'pipe-')), 's'));
// A stand-in for the flying program at the other end of the pipe.
function fakeFlyer(answer = o => ({ ok: true, say: `did ${o.do}` })) {
  const path = pipeName(), got = [];
  let socket, early = '';                                    // the caller can be connected before this side knows
  const server = createServer(s => { socket = s; if (early) s.write(early); early = ''; s.on('error', () => {}); s.on('data', d => { for (const l of String(d).trim().split('\n')) { const o = JSON.parse(l), r = answer(o); got.push(o); if (r) s.write(`${JSON.stringify({ id: o.id, ...r })}\n`); } }); });
  return new Promise(ok => server.listen(path, () => ok({ path, got, news: m => { const l = `${JSON.stringify(m)}\n`; if (socket) socket.write(l); else early += l; }, drop: () => socket.destroy(), close: () => { socket?.destroy(); server.close(); } })));
}
async function crewWith({ client, flyer, hands } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), said = [];
  const crew = new Crew({ home: dir, flyer, makeBrain: o => new Brain({ ...o, client }), send: (type, d) => type === 'line' && d.who !== 'you' && said.push(d.text) });
  crew.options.voiceOnly = false; crew.saveKey(`sk-ant-test-${'x'.repeat(30)}`);
  crew.watch = { state: () => ({ onGround: false, aglFt: 5000, altFt: 5200, iasKt: 200, vsFpm: 0 }), profile: { id: 'zibo738' }, missing: [] };
  crew.hands = hands ?? null;
  return { crew, said };
}

test('plain orders are understood without Claude, doubtful ones are not', () => {
  const is = (text, o) => assert.deepEqual(hearOrder(text), o, text);
  is('Please lower the cockpit lights.', { do: 'lights', light: 'cockpit', to: 'dim' });
  is('Can you turn off the landing lights?', { do: 'lights', light: 'landing', to: 'off' });
  is('Landing lights on.', { do: 'lights', light: 'landing', to: 'on' });
  is('Flaps five.', { do: 'flaps', to: '5' }); is('Flaps up, please', { do: 'flaps', to: '0' });
  is('Gear up', { do: 'gear', to: 'up' });
  is('Turn left heading two seven zero.', { do: 'heading', to: 270, turn: 'left' }); is('Fly heading 090', { do: 'heading', to: 90 }); is('heading zero niner zero', { do: 'heading', to: 90 });
  is('Climb to five thousand five hundred feet', { do: 'altitude', to: 5500 }); is('Descend and maintain 3,000 feet.', { do: 'altitude', to: 3000 }); is('Climb to flight level three five zero', { do: 'altitude', to: 35000 });
  is('Reduce speed to two hundred ten knots', { do: 'speed', to: 210 }); is('Speed one eight zero', { do: 'speed', to: 180 }); is('slow to 160 knots', { do: 'speed', to: 160 });
  is('You have control', { do: 'resume' });
  is('Clear for takeoff.', { do: 'takeoff' }); is('Go around!', { do: 'go_around' }); is('I have control', { do: 'my_controls' });
  for (const t of ['What does flaps five do?', "Don't turn the landing lights off", 'Why is the gear down', 'Are we cleared for takeoff', 'prepare the plane and fly us into Reykjavik', 'Heading two seven zero after the next waypoint', 'landing lights', 'What is our speed', '3000', 'I think the cockpit lights are too bright']) is(t, null);
  assert.throws(() => hearOrder('Heading 400'), /between 0 and 360/);
  assert.throws(() => hearOrder('Climb to 90000 feet'), /between 1000 and 41000/);
  assert.throws(() => makeOrder({ do: 'position' }), /no such order/); assert.throws(() => makeOrder({ do: 'constructor' }), /no such order/);
  assert.throws(() => makeOrder({ do: 'land', airport: 'BIKF' }), /which runway/i);
  assert.deepEqual(makeOrder({ do: 'takeoff', from: 'bikf', to: 'birk', dep: '19', arr: '1' }), { do: 'takeoff', from: 'BIKF', to: 'BIRK', dep: '19', arr: '01' });
  assert.deepEqual(makeOrder({ do: 'land', airport: 'bikf', runway: '1', name: 'Keflavik' }), { do: 'land', airport: 'BIKF', runway: '01', name: 'Keflavik' });
  assert.equal(yesOrNo('Yes, please.'), true); assert.equal(yesOrNo('No, wait'), false); assert.equal(yesOrNo('Yes but to Keflavik'), null);
});

test('small orders are done at once, big ones wait for a yes', async t => {
  const sim = await fakeFlyer(), flyer = new Copilot({ path: sim.path, start: () => {} });
  const { crew, said } = await crewWith({ flyer }); t.after(() => { crew.close(); sim.close(); });
  await flyer.join(); sim.news({ event: 'state', flying: true, phase: 'cruise' }); await wait(() => flyer.flying);
  await crew.ask('Heading two seven zero');
  assert.deepEqual({ ...sim.got.at(-1), id: 0 }, { do: 'heading', to: 270, id: 0 }); assert.equal(said.at(-1), 'Heading 2 7 0. did heading');
  await crew.ask('Cleared for takeoff'); assert.equal(said.at(-1), 'Take off now?'); assert.equal(sim.got.length, 1);
  await crew.ask('No'); await crew.ask('Yes'.replace('Yes', 'go around')); assert.equal(sim.got.at(-1).do, 'go_around'); assert.equal(sim.got.length, 2);
  await crew.ask('Cleared for takeoff'); await crew.ask('Affirmative'); assert.equal(sim.got.at(-1).do, 'takeoff');
  // when I have just reported ready, the words themselves are the yes
  sim.news({ event: 'done', job: 'check', ok: true }); await wait(() => crew.readyAt);
  await crew.ask('Cleared for takeoff'); assert.equal(sim.got.length, 4); assert.ok(said.some(x => /^We are ready/.test(x)));
  await crew.ask('Stop!'); assert.equal(sim.got.at(-1).do, 'stop');
  // the program may refuse, and the reason is spoken
  sim.news({ event: 'state', flying: true }); await wait(() => flyer.flying);
  sim.drop(); await wait(() => said.some(x => /lost touch/.test(x)));
});

test('Claude can order only what the captain asked, and never says yes itself', async t => {
  const sim = await fakeFlyer(() => ({ ok: false, say: 'The fuel is too low for that' })), flyer = new Copilot({ path: sim.path, start: () => {} });
  const land = { do: 'land', airport: 'BIKF', runway: '19', name: 'Keflavik' };
  const client = fakeClient([use('order', land), { text: 'Land at Keflavik, runway 1 9?' }, use('order', { do: 'takeoff' }), { text: 'Shall we go?' }]);
  const { crew, said } = await crewWith({ flyer, client }); t.after(() => { crew.close(); sim.close(); });
  await flyer.join();
  await crew.ask('take us to Gaplovic instead');
  assert.match(client.asked[1].messages.at(-1).content[0].content, /needs the captain's yes.*Land at Keflavik, runway 1 9\?/); assert.equal(sim.got.length, 0);
  await crew.ask('Yes'); assert.deepEqual({ ...sim.got[0], id: 0 }, { ...land, id: 0 }); assert.equal(said.at(-1), 'The fuel is too low for that');
  crew.captainSaid = null;
  await crew.brain.ask('You are lined up', '', () => {}, undefined, { moment: true });
  assert.match(client.asked.at(-1).messages.at(-1).content[0].content, /has not asked for this/); assert.equal(sim.got.length, 1);
});

test('nothing goes silent: no program, no answer, an old program', async t => {
  const none = new Copilot({ path: join(tmpdir(), 'nobody-here'), start: () => {} }); none.ready = async () => false;
  const { crew, said } = await crewWith({ flyer: none, client: fakeClient([{ text: '' }]) }); t.after(() => crew.close());
  await crew.ask('My controls'); assert.match(said.at(-1), /have the controls already/);
  await crew.ask('Go around'); assert.match(said.at(-1), /not flying/);
  await crew.ask('Cleared for takeoff'); await crew.ask('Yes'); assert.match(said.at(-1), /didn't start/);
  await crew.ask('hm'); assert.match(said.at(-1), /Say it another way/);
  crew.copilotAt = Date.now(); await crew.ask('Heading 270'); assert.match(said.at(-1), /doesn't take orders from me/);
  const sim = await fakeFlyer(() => null), mute = new Copilot({ path: sim.path, start: () => {}, patience: 50 }); t.after(() => { mute.close(); sim.close(); });
  assert.match((await mute.order({ do: 'status' })).say, /isn't answering/);
});

test('hands move only what is safe, and read it back', async () => {
  const wrote = [], pressed = [], Z = n => `laminar/B738/${n}`;
  const x = {
    ws: true, values: new Map([[Z('flt_ctrls/flap_lever'), 0], [Z('autopilot/cmd_a_status'), 1], [Z('autopilot/mcp_hdg_dial'), 10], [Z('autopilot/mcp_alt_dial'), 5000], [Z('autopilot/mcp_speed_dial_kts2'), 210]]),
    lookup: async () => {}, subscribe: async () => {}, command: async n => { pressed.push(n); }, get: async n => x.values.get(n),
    set(ws) { for (const [n, v, i] of ws) { wrote.push(n); if (i === undefined) x.values.set(n, v); else { const a = x.values.get(n) ?? []; a[i] = v; x.values.set(n, a); } if (n === Z('autopilot/mcp_speed_dial_kts_mach')) x.values.set(Z('autopilot/mcp_speed_dial_kts2'), v); } },
  };
  const hands = await new Hands(x, profileFor('Aircraft/B737-800X/b738.acf'), { pauseMs: 0 }).start();
  const s = { onGround: false, aglFt: 5000, altFt: 5200, iasKt: 200, vsFpm: 0 }, go = (o, state = s) => hands.do(makeOrder(o), state);
  assert.deepEqual(await go({ do: 'lights', light: 'cockpit', to: 'dim' }), { ok: true, say: 'Cockpit lights down' });
  await go({ do: 'lights', light: 'landing', to: 'off' }); assert.ok(pressed.includes(Z('switch/land_lights_left_off')));
  x.values.set('sim/cockpit2/gauges/indicators/airspeed_kts_pilot', 220);
  assert.match((await go({ do: 'flaps', to: '30' })).say, /Too fast for flaps 30, we need 175/);
  assert.equal((await go({ do: 'flaps', to: '5' })).ok, true);
  assert.match((await go({ do: 'flaps', to: '0' }, { ...s, aglFt: 400 })).say, /too low/i);
  assert.match((await go({ do: 'gear', to: 'up' }, { ...s, onGround: true })).say, /on the ground/); assert.equal((await go({ do: 'gear', to: 'up' }, { ...s, onGround: undefined })).ok, false);
  assert.equal((await go({ do: 'heading', to: 270 })).ok, true); assert.ok(pressed.includes(Z('autopilot/hdg_sel_press')));
  assert.match((await go({ do: 'altitude', to: 1000 })).say, /above the ground/); assert.equal((await go({ do: 'altitude', to: 8000 })).say, 'Climbing');
  assert.equal((await go({ do: 'speed', to: 300 })).ok, false); assert.equal((await go({ do: 'speed', to: 200 })).ok, true);
  assert.match((await go({ do: 'lights', light: 'taxi', to: 'on' }, { ...s, paused: true })).say, /paused/);
});

test('the crew and the real order desk understand each other', async t => {
  const path = pipeName(), jobs = [];
  const { server } = await serve(path, { other: () => null, start: args => { const c = Object.assign(new EventEmitter(), { args, connected: true, got: [], send(m) { c.got.push(m); if (m.do !== 'mine') c.emit('message', { id: m.id, ok: true, say: 'Turning.' }); } }); jobs.push(c); return c; } });
  const flyer = new Copilot({ path, start: () => {} }), { crew, said } = await crewWith({ flyer });
  t.after(() => { crew.close(); server.close(); });
  await flyer.join(); await wait(() => flyer.phase === 'idle'); assert.equal(flyer.busy, false);
  crew.readyAt = Date.now();
  await crew.ask('Cleared for takeoff'); assert.equal(jobs.length, 1); assert.match(said.at(-1), /we go in 20 seconds/);
  await wait(() => flyer.busy);
  await crew.ask('Flaps five'); assert.match(said.at(-1), /set the flaps myself/);
  jobs[0].emit('message', { event: 'state', flying: true, phase: 'cruise' }); await wait(() => flyer.flying);
  await crew.ask('Heading two seven zero'); assert.equal(jobs[0].got.at(-1).value, 270); assert.equal(said.at(-1), 'Heading 2 7 0. Turning.');
});

test('the speech recognition expects the airports around us', async () => {
  const w = vocabulary({ lat: 63.98, lon: -22.6, codes: ['CYYZ'] });
  for (const x of ['Keflavik', 'Reykjavik', 'Toronto', 'localizer']) assert.ok(w.includes(x), x);
  assert.ok(w.length < 110 && w.every(x => /^[A-Za-z ]+$/.test(x)), w.join());
  assert.ok(!vocabulary().includes('Keflavik'));
  const got = [], { crew } = await crewWith({ client: fakeClient([]) });
  crew.speech = { hear: async (pcm, words) => { got.push(words); return ''; }, speak: async () => null };
  crew.watch.state = () => ({ lat: 63.98, lon: -22.6 });
  await crew.heard(Buffer.alloc(16000 * 2)); await crew.heard(Buffer.alloc(16000 * 2 * 3));
  assert.equal(got[0].length, 0); assert.ok(got[1].includes('Keflavik'));
  const kept = join(crew.home, 'recordings');
  assert.ok(!existsSync(kept));                                // only when switched on
  crew.saveOptions({ keepSound: true }); await crew.heard(Buffer.alloc(16000 * 2)); assert.ok(existsSync(join(kept, 'heard.jsonl')));
  crew.close();
});

test('"stop" is an order, a question about stopping is not', () => {
  for (const [text, yes] of [['Stop!', true], ['Abort the takeoff.', true], ['Reject, reject', true], ['Can we stop in time?', false], ["Don't stop", false], ['Stop talking please', false], ['Tell me how long we need to stop on that runway', false]]) assert.equal(isStop(text), yes, text);
});

test('a plan for another airport is put aside', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), sim = await fakeXPlane();
  writeFileSync(process.env.CREW_SETTINGS, JSON.stringify({ xplane: { host: '127.0.0.1', port: sim.port, folder: dir } }));
  const crew = new Crew({ home: dir });
  t.after(() => { crew.close(); sim.close(); });
  crew.run(); crew.plan = { ...TRIP, waypoints: [...TRIP.waypoints].reverse(), from: 'CYYZ', to: 'CYHZ' };
  await wait(() => crew.planNote);
  assert.equal(crew.plan, null);
  assert.match(crew.status().plan, /CYYZ to CYHZ, doesn't start here/);
  crew.plan = TRIP; crew.planSeen = false; crew.planNote = null;
  await wait(() => crew.planSeen);
  assert.equal(crew.plan, TRIP);
});

test('without a key the crew still speaks up, from fixed words', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), sim = await fakeXPlane({ values: { '737u/doors/aft_Cargo': 1 } });
  writeFileSync(process.env.CREW_SETTINGS, JSON.stringify({ xplane: { host: '127.0.0.1', port: sim.port, folder: dir } }));
  const lines = [], crew = new Crew({ home: dir, send: (type, d) => type === 'line' && lines.push(d.text) });
  crew.options.voiceOnly = false; crew.options.talkative = crew.initiative.level = 'quiet';
  t.after(() => { crew.close(); sim.close(); });
  crew.run();
  await wait(() => crew.watch);
  // X-Plane's clock runs on while the beacon is on
  const from = Date.now(), clock = setInterval(() => sim.set({ 'sim/time/total_running_time_sec': 100 + (Date.now() - from) / 100 }), 200);
  t.after(() => clearInterval(clock));
  await wait(() => lines.some(l => /Captain, before we go: Close the aft cargo door/.test(l)), 20000);
  sim.set({ '737u/doors/aft_Cargo': 0 });
  await wait(() => lines.some(l => /^Thank you\. All doors closed/.test(l)), 12000);
  assert.deepEqual(sim.writes, []);
});

test('interrupting an answer keeps the conversation valid', async () => {
  const client = fakeClient([{ text: 'This is a long answer that goes on. And on.', slow: 20 }, { text: 'Yes.' }]);
  const b = new Brain({ client, tools: {} }), stop = new AbortController();
  const one = b.ask('explain', 'S', () => {}, stop.signal), two = (setTimeout(() => stop.abort(), 50), b.ask('stop. flaps?', 'S', () => {}));
  await one; await two;
  assert.deepEqual(b.messages.map(m => m.role), ['user', 'assistant']);
  assert.match(client.asked[1].messages[0].content, /cut off while answering "explain"[\s\S]*flaps\?/);
});

test('missing readings are described as unknown', () => {
  assert.match(describe(null), /No simulator is connected/);
  assert.match(describe({ known: true, aircraft: 'Zibo', doors: {}, windows: {} }), /unknown: forward cargo door/);
  assert.match(describe({ ...GOOD, doors: { ...shut, aft_Cargo: 1 } }), /OPEN: aft cargo door/);
});

test('the crew watches a simulated Zibo, answers, and never writes to it', async t => {
  const sim = await fakeXPlane({ values: { '737u/doors/aft_Cargo': 1 }, without: ['laminar/B738/cabin_vvi'] });
  writeFileSync(process.env.CREW_SETTINGS, JSON.stringify({ xplane: { host: '127.0.0.1', port: sim.port, folder: home } }));
  const said = [], client = fakeClient([use('run_check', { check: 'push' }), { text: 'Not yet. The aft cargo door is open.' }]);
  const speech = { hear: async () => 'Are we ready to push?', speak: async text => { said.push(text); return { rate: 24000, pcm: 'AAA=' }; } };
  const { server, crew } = createTalkServer({ home, speech, makeBrain: o => new Brain({ ...o, client }) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port, base = `http://127.0.0.1:${port}`;
  const events = await fetch(`${base}/api/talk/events`), seen = [];
  (async () => { try { for await (const c of events.body) seen.push(Buffer.from(c).toString()); } catch {} })();
  t.after(() => { server.close(); server.closeAllConnections(); crew.close(); sim.close(); });
  const post = (p, body, headers = { 'content-type': 'application/json' }) => fetch(`${base}/api/talk/${p}`, { method: 'POST', headers, body });

  crew.options.voiceOnly = false; crew.run(); crew.plan = PLAN;
  await wait(() => crew.watch?.state().doors.aft_Cargo === 1);
  assert.equal(crew.status().talkButton, true);
  assert.equal(crew.watch.state().cabinRateFpm, undefined);
  assert.deepEqual(crew.watch.missing, ['cabinRateFpm']);

  // on DIM a lit warning light reads only 0.05
  assert.equal(crew.watch.state().cabinWarning, false);
  sim.set({ 'laminar/B738/annunciator/cabin_alt': 0.05, 'laminar/B738/annunciator/low_fuel_press_c1': 0.05 });
  await wait(() => crew.watch.state().cabinWarning === true && crew.watch.state().centreLowPressure[1] === true);
  assert.equal(crew.watch.state().centreFuelKg, 1200);

  // the key is stored, checked for shape, and never sent back
  assert.equal((await post('key', JSON.stringify({ key: 'hello' }))).status, 400);
  const key = `sk-ant-test-${'x'.repeat(30)}`;
  assert.equal((await post('key', JSON.stringify({ key }))).status, 200);
  assert.ok(!JSON.stringify(await (await fetch(`${base}/api/talk/status`)).json()).includes(key));

  sim.talk(true); await wait(() => seen.join('').includes('event: talk\ndata: {"down":true}'));
  sim.talk(false); await wait(() => seen.join('').includes('{"down":false}'));
  const heard = await (await post('heard', Buffer.alloc(32000), { 'content-type': 'application/octet-stream' })).json();
  assert.equal(heard.text, 'Are we ready to push?');
  await wait(() => said.includes('The aft cargo door is open.'));
  assert.match(client.asked[0].messages[0].content, /OPEN: aft cargo door/);
  assert.match(client.asked[1].messages[2].content[0].content, /NOT OK doors: aft cargo door open/);

  const time = JSON.parse(readFileSync(join(home, 'talk-times.jsonl'), 'utf8').split('\n')[0]);
  assert.ok(time.heardMs <= time.thoughtMs && time.thoughtMs <= time.spokenMs && !JSON.stringify(time).includes('push'));

  // the copilot program's lines are spoken, half-written ones wait
  writeFileSync(join(home, 'copilot-feed.jsonl'), '{"t":1,"text":"Taxi to runway zero five"}\n{"t":2,"te');
  await wait(() => said.includes('Taxi to runway zero five'));
  appendFileSync(join(home, 'copilot-feed.jsonl'), 'xt":"Lined up"}\n');
  await wait(() => said.includes('Lined up'));

  // other sites and other machines are refused
  assert.equal((await post('ask', '{}', { 'content-type': 'application/json', origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('ask', '{}', { 'content-type': 'text/plain' })).status, 415);
  const status = await new Promise(r => request({ port, host: '127.0.0.1', path: '/api/talk/status', headers: { host: 'evil.example' } }, x => { x.resume(); r(x.statusCode); }).end());
  assert.equal(status, 403);
  assert.deepEqual(sim.writes, []);
  assert.ok(!seen.join('').includes(key));
  assert.equal(readFileSync(join(home, 'claude-key'), 'utf8'), key);
});

test('ATC instructions repeated by the captain become orders, all or none', () => {
  const is = (text, list) => assert.deepEqual(hearOrders(text), list, text);
  is('Tower says turn left heading two seven zero, descend and maintain 2,000 feet.', [{ do: 'heading', to: 270, turn: 'left' }, { do: 'altitude', to: 2000 }]);
  is('ATC wants us to climb to three thousand and turn right heading zero niner zero', [{ do: 'altitude', to: 3000 }, { do: 'heading', to: 90, turn: 'right' }]);
  is('approach says reduce speed to 160 knots', [{ do: 'speed', to: 160 }]);
  is('Tower says go around!', [{ do: 'go_around' }]);
  is('Climb to 2,500 feet', [{ do: 'altitude', to: 2500 }]);
  for (const t of ['Tower says turn left heading 270, contact departure on 119.1', 'Tower says cleared to land runway one nine', 'turn left heading 270, then heading 180', 'Turn left heading 270, cleared for takeoff', 'The tower is on the left', 'What did approach say, descend 2000?']) is(t, null);
  assert.throws(() => makeOrder({ do: 'speed', to: 90 })); assert.equal(makeOrder({ do: 'speed', to: 90 }, { speed: [60, 140] }).to, 90);
  assert.throws(() => hearOrders('Climb to 20000 feet', { altitude: [1000, 14000] }), /between 1000 and 14000/);
});

test('the same crew flies in Flight Simulator, through the program that flies there', async t => {
  const path = pipeName(), got = [];
  const NOW = { simTime: 10, lat: 64.13, lon: -21.94, altFt: 2000, aglFt: 1900, iasKt: 100, gsKt: 95, vsFpm: 0, headingMag: 300, onGround: false, paused: false, engines: [true], gear: [1, 1, 1], flaps: 0, fuelKg: 'lots', secret: 1 };
  const line = await openLine({ path, hello: { aircraft: 'Cessna 172', can: ['heading', 'altitude', 'land'], limits: { speed: [60, 140], altitude: [500, 14000] } }, onOrder: async o => { got.push(o); if (o.to === 13000) throw new Error('no power'); return { ok: true, say: 'Turning' }; } });
  const beat = setInterval(() => line.readings(NOW), 20);
  const { crew, said } = await crewWith({ client: fakeClient([{ text: 'Hello.' }]) });
  crew.watch = null; crew.sims = [async () => { throw new Error('X-Plane is not running'); }, () => joinMsfs({ path })];
  t.after(() => { clearInterval(beat); crew.close(); line.close(); });
  await crew.ask('Heading 270'); assert.equal(said.at(-1), 'No simulator is connected');
  crew.run(); await wait(() => crew.watch);
  assert.equal(crew.status().sim, 'Flight Simulator'); assert.equal(crew.status().aircraft, 'Cessna 172');
  assert.deepEqual([crew.watch.state().altFt, crew.watch.state().fuelKg, crew.watch.state().secret], [2000, undefined, undefined]);
  assert.match(describe(crew.watch.state(), { sim: crew.watch.name }), /Cessna 172 in Flight Simulator, airborne.*\n.*\nFuel unknown/);
  await crew.ask('Tower says turn right heading 010 and descend to 1500 feet');
  assert.deepEqual(got.map(({ id, ...o }) => o), [{ do: 'heading', to: 10, turn: 'right' }, { do: 'altitude', to: 1500 }]);
  assert.equal(said.at(-1), 'Right heading 0 1 0. Turning. 1500 feet. Turning.');
  await crew.ask('Gear up'); assert.match(said.at(-1), /can't do that in the Cessna 172 yet/); assert.equal(got.length, 2);
  await crew.ask('Climb to 13000 feet'); assert.match(said.at(-1), /did not work: no power/);
  await wait(() => crew.watch.state().paused === true);                                 // the simulator's clock stands still
  await crew.ask('You have the controls'); assert.match(said.at(-1), /can't do that/);        // only what this program can do
  line.hello({ aircraft: 'Cessna 172', can: ['heading', 'altitude', 'resume'] }); await wait(() => crew.watch.can.includes('resume'));   // a new list, without joining again
  clearInterval(beat); line.state(true, 'cruise'); await wait(() => crew.flyer.flying);
  await wait(() => crew.watch.state().altFt === undefined, 5000);                       // old readings are not shown as now
  line.close(); await wait(() => said.some(x => /lost touch/.test(x))); await wait(() => !crew.watch);
  assert.equal(crew.flyer, crew.usual);
  assert.deepEqual(readings({ altFt: NaN, engines: [1], gear: [], onGround: 1 }), {});
});

test('a turn the airliner would make the other way is refused', async t => {
  const sim = await fakeFlyer(), flyer = new Copilot({ path: sim.path, start: () => {} }), { crew, said } = await crewWith({ flyer });
  t.after(() => { crew.close(); sim.close(); });
  await flyer.join(); sim.news({ event: 'state', flying: true, phase: 'cruise' }); await wait(() => flyer.flying);
  const at = h => { crew.watch.state = () => ({ onGround: false, headingMag: h }); };
  at(300); await crew.ask('Turn left heading 010'); assert.match(said.at(-1), /would turn right to that heading, not left/); assert.equal(sim.got.length, 0);
  await crew.ask('Turn right heading 010'); assert.equal(sim.got.at(-1).to, 10);
  at(undefined); await crew.ask('Turn right heading 020'); assert.match(said.at(-1), /can't read our heading/);
});

test('in a small aircraft it speaks up without the 737 checks', () => {
  const small = { known: false, engines: [false], beacon: undefined, v1: undefined, vr: undefined };
  const got = talkative(new Initiative(), [{ secs: 20 }, { secs: 40, engines: [true] }, { secs: 5, onGround: false, aglFt: 2000, altFt: 2100 }, { secs: 40 }, { secs: 5, aglFt: 0, altFt: 100 }, { secs: 20, onGround: true, gsKt: 10 }], small, null);
  assert.ok(got.length >= 4, got.map(g => g.brief).join('\n')); assert.ok(got.every(g => !g.check && !/737|A P U|strobe/.test(`${g.brief}${g.fallback}`)));
  // hitting the ground isn't a landing to chat about
  const legs = down => [{ secs: 40, engines: [true] }, { secs: 5, onGround: false, aglFt: 2000, altFt: 2100 }, { secs: 5, aglFt: 0, altFt: 100 }, { secs: 20, onGround: true, gsKt: 10, touchdownFpm: down }];
  const landed = down => talkative(new Initiative(), legs(down), small, null).some(g => /You have landed/.test(g.brief + g.simple));
  assert.ok(landed(-200)); assert.ok(!landed(-5680));
  const said = fly(new Callouts(), [{ secs: 60, aglFt: 300, altFt: 400 }], { ...GROUND, known: false, onGround: false, aglFt: 1500, altFt: 1600, vsFpm: -600, flaps: 10, iasKt: 70 });
  assert.deepEqual(said, ['One thousand', 'Five hundred']);
});

test('the talk key reports down and up, and lets go when its helper ends', () => {
  const child = Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding() { return this; } }), kill() {} }), got = [];
  const key = new TalkKey(d => got.push(d), { platform: 'win32', run: (cmd, args) => { assert.match(args.at(-1), /GetAsyncKeyState\(163\)/); return child; } });
  key.set('right ctrl'); child.stdout.emit('data', 'do'); child.stdout.emit('data', 'wn\r\nup\r\ndown\r\n'); assert.deepEqual(got, [true, false, true]);
  const log = console.error; console.error = () => {}; child.emit('exit', 1); console.error = log;
  assert.deepEqual(got, [true, false, true, false]); assert.equal(key.ready, false);
  key.set('off'); assert.equal(key.ready, false);
});

test('one voice: told lines are spoken as they are, and silent means only when asked', async t => {
  const { crew, said } = await crewWith({ client: fakeClient([{ text: 'Two thousand feet.' }, { text: 'The same.' }]) }); t.after(() => crew.close());
  crew.saveOptions({ talkative: 'silent' }); assert.equal(crew.silent, true);
  crew.flyer.onEvent({ event: 'say', say: 'Turning final' }); assert.equal(said.length, 0);
  crew.flyer.onEvent({ event: 'say', say: 'Terrain. Climbing.', important: true }); assert.equal(said.length, 1);
  crew.tell('Set the flaps to 50 percent. Then tell me when you are ready.');
  assert.deepEqual(said.slice(1), ['Set the flaps to 50 percent.', 'Then tell me when you are ready.']);
  mkdirSync(crew.notebook.dir, { recursive: true }); writeFileSync(join(crew.notebook.dir, 'now.md'), 'Cruise at 16,000 feet.');
  await crew.ask('How high are we?'); assert.equal(said.at(-1), 'Two thousand feet.');
  await crew.ask('And now?');
  assert.deepEqual(crew.brain.messages.filter(m => typeof m.content === 'string').map(m => /AGREED IN THE CHAT.*\nCruise at 16,000/.test(m.content)), [true, false]);   // once per version
  assert.match(crew.brain.messages[0].content, /you told the captain: Set the flaps/);
  // the engine-start greeting that started a second conversation stays away
  const ini = new Initiative({ level: 'silent' }); assert.equal(talkative(ini, [{ secs: 30 }, { secs: 60, engines: [true] }], { known: false, engines: [false] }, null).length, 0);
});

test('radio phrases heard almost right are put right, and other talk is left alone', () => {
  assert.equal(repair('Continue to T Bart, heading 010. Resume on Navigation.'), 'Continue to T Bart, heading 010. resume own navigation.');
  assert.equal(repair('Climber maintains sixteen thousand.'), 'climb and maintain sixteen thousand.');
  assert.equal(repair('December maintained ten thousand.'), 'descend and maintain ten thousand.');
  assert.equal(repair('Then sent and maintained eight thousand.'), 'descend and maintain eight thousand.');
  assert.deepEqual(hearOrders(repair('Descent to 8,000 now.')), [{ do: 'altitude', to: 8000 }]);
  assert.deepEqual(hearOrders(repair('December maintained ten thousand.')), [{ do: 'altitude', to: 10000 }]);
  assert.equal(repair('Old short of runway one night.'), 'hold short of runway one niner.');
  assert.equal(repair('Squat 4621.'), 'squawk 4621.');
  for (const t of ['I had the runway lights last night.', 'We walk for 20 minutes.', 'What a climb.', 'Turn on navigation lights.']) assert.equal(repair(t), t);
  assert.deepEqual(pageWords('# Now\nWords to expect: Teems, T Bart, Vaughn\nMore'), ['Teems', 'T Bart', 'Vaughn']);
  assert.deepEqual(pageWords(''), []);
});

test('a pause before speaking goes out, and invented names are not believed', async () => {
  const { trim, sane } = (await import('../voice/sound.cjs')).default;
  const tone = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i / 5) * 0.3), clip = new Float32Array(16000 * 8);
  for (let i = 0; i < clip.length; i++) clip[i] = Math.sin(i * 1.7) * 0.003;
  clip.set(tone, 16000 * 5);
  const out = trim(clip);
  assert.ok(out.length >= 16000 && out.length < 16000 * 1.8, `${out.length / 16000} s left`);
  assert.equal(trim(tone).length, tone.length);   // nothing but speech stays whole
  const words = ['Quantico', 'T Bart', 'Keflavik'];
  assert.equal(sane('Quantico Quantico Quantico what altitude do you want', 'What altitude do you want?', words), false);
  assert.equal(sane('Take us back to Keflavik.', 'Take us back to Kepler.', words), true);
  assert.equal(sane('Continue to T Bart, heading one zero zero.', 'Continue to the bar, heading 100.', words), true);
});

test('voice only: a radio to the flying program and the project, with nothing of its own', async t => {
  const path = pipeName(), got = [], sent = [], spoken = [];
  const NOW = { simTime: 10, lat: 64.13, lon: -21.94, altFt: 2600, aglFt: 2500, iasKt: 60, gsKt: 95, vsFpm: -1500, headingMag: 300, onGround: false, engines: [true] };
  const line = await openLine({ path, hello: { aircraft: 'Vision Jet', can: ['heading'] }, onOrder: async o => { got.push(o); return o.text === 'My controls' ? { ok: true, say: 'You have it' } : /weather/.test(o.text) ? { ok: false, pass: true } : { ok: true }; } });
  const beat = setInterval(() => { NOW.simTime += 1; NOW.altFt -= 5; NOW.aglFt -= 5; line.readings(NOW); }, 20);
  const { crew, said } = await crewWith({ client: { messages: { stream: () => assert.fail('Claude was asked') } } });
  crew.options.voiceOnly = true; crew.watch = null; crew.sims = [() => joinMsfs({ path })];
  crew.notebook.ask = async (to, q) => { if (sent.length > 1) throw new Error(why); sent.push(q); }; let why = 'offline';
  t.after(() => { clearInterval(beat); crew.close(); line.close(); });
  crew.speech = { speak: async text => { spoken.push(text); return null; } };
  await crew.ask('Are you there?'); assert.equal(said.pop(), 'Sent to Claude.'); assert.deepEqual(spoken, []);         // no simulator: it still reaches the project
  for (const w of ['Heading 270', 'My controls', 'Stop']) { await crew.ask(w); assert.equal(said.pop(), 'No flying program is running.'); }
  crew.run(); await wait(() => crew.watch);
  await crew.ask('Heading 270'); assert.equal(said.pop(), 'The flying program does not take spoken words yet.'); assert.equal(got.length, 0);
  line.hello({ aircraft: 'Vision Jet', can: ['heading', 'heard'] }); await wait(() => crew.watch.can.includes('heard'));
  for (const w of ['Turn left heading 270', 'How are we doing?', 'My controls']) await crew.ask(w);
  assert.deepEqual(got.map(({ id, ...o }) => o), ['Turn left heading 270', 'How are we doing?', 'My controls'].map(text => ({ do: 'heard', text })));   // the program decides, all of it
  line.say('Runway in sight.'); await wait(() => said.length === 2);
  await new Promise(r => setTimeout(r, 1500));                                          // low, slow and sinking, and still no word of its own
  assert.deepEqual(said, ['You have it', 'Runway in sight.']);
  // one answer per message: whoever flies reads the conversation file, so nothing is sent or said here
  const link = on => Object.defineProperty(crew.notebook, 'linked', { get: () => on, configurable: true }), kept = []; crew.notebook.record = (who, text) => kept.push(text);
  link(true); await crew.ask('What is the weather there?'); assert.deepEqual(sent, ['Are you there?']); assert.equal(said.length, 2); assert.deepEqual(kept, ['What is the weather there?']);
  link(false); await crew.ask('And the weather at home?'); assert.equal(said.pop(), 'That did not get through to Claude.');
  line.state(true, 'final'); await wait(() => crew.flyer.flying); line.close(); await wait(() => said.length === 3);
  assert.equal(said[2], 'The flying program has stopped.');
  await wait(() => !crew.watch); sent.push('one more');
  await crew.ask('And the weather at home?'); assert.equal(said.pop(), 'That did not get through to Claude.'); await wait(() => spoken.at(-1) === 'That did not get through to Claude.'); assert.ok(!spoken.includes('Sent to Claude.'));
  why = 'Cloud sessions need a claude.ai sign-in. Run `claude auth login`'; await crew.ask('Any weather news?'); assert.match(said.pop(), /not signed in on this PC/);
});

test('a line written during a sync does not stop it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), far = join(dir, 'far.git'), book = join(dir, 'notebook'), git = (...a) => run('git', a, { cwd: book });
  await run('git', ['init', '-q', '--bare', '-b', 'main', far]); await run('git', ['clone', '-q', far, book]);
  writeFileSync(join(book, 'conversation.jsonl'), '1\n');
  await git('add', '.'); await git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'a'); await git('push', '-q', '-u', 'origin', 'HEAD:main');
  let late = 1;
  const notes = new Notebook(book, { exec: (cmd, args, o) => { if (args.includes('pull') && late-- > 0) writeFileSync(join(book, 'conversation.jsonl'), '1\n2\n'); return run(cmd, args, o); } });
  assert.equal(await notes.sync(), true);
  assert.equal(await run('git', ['show', 'main:conversation.jsonl'], { cwd: far }), '1\n2\n');
});
