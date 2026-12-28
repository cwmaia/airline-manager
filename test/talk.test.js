import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';

const home = mkdtempSync(join(tmpdir(), 'talk-'));
process.env.CREW_SETTINGS = join(home, 'settings.json');
const { pushCheck, takeoffCheck, cabinCheck, stableCheck, summary } = await import('../src/crew/voice/checks.js');
const { Callouts } = await import('../src/crew/voice/callouts.js');
const { Initiative } = await import('../src/crew/voice/initiative.js');
const { sentences, speakable } = await import('../src/crew/voice/words.js');
const { Brain, TOOLS } = await import('../src/crew/voice/brain.js');
const { describe } = await import('../src/crew/voice/describe.js');
const { run, sessionId } = await import('../src/crew/voice/notebook.js');
const { Memory } = await import('../src/crew/voice/memory.js');
const { Crew, isStop } = await import('../src/crew/voice/crew.js');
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
  { secs: 1, onGround: true, aglFt: 0 }, { secs: 40, gsKt: 15, vsFpm: 0 }, { secs: 60, gsKt: 0 }, { secs: 60, engines: [false, false] },
];
const AGAIN = [...FLIGHT, { secs: 30, beacon: false }, { secs: 30, beacon: true }];
test('it speaks up through a whole flight, but never in the takeoff or landing', () => {
  const out = talkative(new Initiative(), FLIGHT, {}, TRIP), briefs = out.map(m => m.brief);
  const order = [/at the gate/, /beacon is on/, /engines are running/, /through ten thousand/, /levelled off/, /descent starts soon.*CYYZ.*runway 05/, /below ten thousand/, /have landed.*2000 feet per minute/, /engines off/];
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
  assert.deepEqual(TOOLS.map(t => t.name), ['run_check', 'read_flight_computer', 'read_flight_plan', 'remember', 'tell_copilot', 'ask_project']);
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
  const start = () => { const c = new Crew({ home: dir, makeBrain: o => new Brain({ ...o, client }) }); c.options.talkative = c.initiative.level = 'quiet'; c.saveKey(`sk-ant-test-${'x'.repeat(30)}`); return c; };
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
  const client = fakeClient([use('ask_project', { question: 'Why did the cabin not pressurize?' }), { text: 'Let me ask, one moment.' }, { text: 'About the cabin: both cargo doors were open.' }]);
  const exec = async (cmd, args, o) => { if (cmd !== 'claude') return run(cmd, args, o); sent.push({ args, input: o.input }); return '{"ok":true}'; };
  const crew = new Crew({ home: dir, exec, makeBrain: o => new Brain({ ...o, client }), send: (type, d) => type === 'line' && lines.push(d.text) });
  t.after(() => { crew.close(); sim.close(); });
  crew.tick = 20; crew.initiative.level = 'quiet'; crew.saveKey(`sk-ant-test-${'x'.repeat(30)}`);
  assert.equal(sessionId('session_0123456789; rm'), null);
  crew.saveOptions({ project: 'https://claude.ai/code/session_0123456789abcdef' });
  crew.run(); await wait(() => crew.watch);
  crew.memory.add('note', 'Asked about pressurization');
  await crew.ask('Ask the project why the cabin did not pressurize');
  assert.deepEqual(sent[0].args, ['-p', '--cloud', 'session_0123456789abcdef', '--output-format', 'json']);
  const id = sent[0].input.match(/question (\w+)\]/)[1];
  assert.match(client.asked[0].system, /Carry on teaching pressurization/);
  await wait(() => { git(other, 'pull', '-q', 'origin', 'main'); return existsSync(join(other, 'logbook.jsonl')); }, 6000);
  mkdirSync(join(other, 'answers')); writeFileSync(join(other, 'answers', `${id}.md`), 'Both cargo doors were open.');
  git(other, 'add', '.'); git(other, 'commit', '-qm', 'b'); git(other, 'push', '-q', 'origin', 'HEAD:main');
  await wait(() => lines.includes('About the cabin: both cargo doors were open.'), 12000);
  assert.match(client.asked.at(-1).messages.at(-1).content, /\[MOMENT\] The project answered.*Both cargo doors were open/);
});

test("the captain's request reaches the copilot program in the captain's own words", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), file = join(dir, 'captain-requests.jsonl'), said = [];
  const client = fakeClient([use('tell_copilot', { request: 'Prepare and fly to Reykjavik' }), { text: "I'm passing it on." }, use('tell_copilot', { request: 'Take off' }), { text: 'Captain, are you ready?' }]);
  const crew = new Crew({ home: dir, makeBrain: o => new Brain({ ...o, client }), send: (type, d) => type === 'line' && said.push(d.text) });
  crew.saveKey(`sk-ant-test-${'x'.repeat(30)}`);
  const lines = () => readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  await crew.ask('prepare the plane and fly us into rake ya vick');
  assert.equal(lines().length, 1);
  assert.equal(lines()[0].heard, 'prepare the plane and fly us into rake ya vick');
  assert.match(client.asked[1].messages.at(-1).content[0].content, /Delivered, not done/);
  // the crew can't ask for anything the captain didn't say
  crew.captainSaid = null;
  await crew.brain.ask('You are lined up', '', () => {}, undefined, { moment: true });
  assert.equal(lines().length, 1);
  assert.match(client.asked.at(-1).messages.at(-1).content[0].content, /has not asked for this/);
  crew.close();
});

test('a request never goes silent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), said = [];
  const client = fakeClient([use('tell_copilot', { request: 'Dim the cockpit lights' }), { text: '' }, { text: '' }]);
  const crew = new Crew({ home: dir, makeBrain: o => new Brain({ ...o, client }), send: (type, d) => type === 'line' && said.push(d.text) });
  crew.saveKey(`sk-ant-test-${'x'.repeat(30)}`);
  await crew.ask('lower the cockpit lights');
  assert.equal(said.at(-1), "I've passed that on.");
  await crew.ask('hm');
  assert.match(said.at(-1), /Say it another way/);
  assert.equal(crew.open.size, 1);
  crew.close();
});

test('the crew says when the copilot program does not answer', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), sim = await fakeXPlane(), said = [], feed = o => appendFileSync(join(dir, 'copilot-feed.jsonl'), `${JSON.stringify(o)}\n`);
  writeFileSync(process.env.CREW_SETTINGS, JSON.stringify({ xplane: { host: '127.0.0.1', port: sim.port, folder: dir } }));
  const crew = new Crew({ home: dir, send: (type, d) => type === 'line' && said.push(d.text) });
  t.after(() => { crew.close(); sim.close(); });
  crew.initiative.level = 'quiet'; crew.run(); await wait(() => crew.watch);
  crew.open.set('a', { t: Date.now() - 60_000, request: 'Dim the lights' });
  await wait(() => said.includes('No answer from the copilot yet about this: Dim the lights'), 12000);
  crew.open.set('b', { t: Date.now(), request: 'Dim the lights' }); crew.open.set('c', { t: Date.now(), request: 'Climb' });
  feed({ id: 'b', text: 'The lights are down' });
  await wait(() => said.includes('The lights are down'));
  assert.deepEqual([...crew.open.keys()], ['c']);
});

test('stop goes straight to the copilot program, without Claude', async () => {
  for (const [text, yes] of [['Stop!', true], ['Abort the takeoff.', true], ['Reject, reject', true], ['Can we stop in time?', false], ["Don't stop", false], ['Stop talking please', false], ['Tell me how long we need to stop on that runway', false]]) assert.equal(isStop(text), yes, text);
  const dir = mkdtempSync(join(tmpdir(), 'talk-')), crew = new Crew({ home: dir });
  crew.copilotAt = Date.now();
  await crew.ask('Stop!');
  const l = JSON.parse(readFileSync(join(dir, 'captain-requests.jsonl'), 'utf8'));
  assert.equal(l.heard, 'Stop!'); assert.ok(l.id && l.t);
  crew.close();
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
  crew.options.talkative = crew.initiative.level = 'quiet';
  t.after(() => { crew.close(); sim.close(); });
  crew.run();
  await wait(() => crew.watch);
  // X-Plane's clock runs on while the beacon is on
  const clock = setInterval(() => sim.set({ 'sim/time/total_running_time_sec': 100 + (Date.now() % 1e6) / 100 }), 200);
  t.after(() => clearInterval(clock));
  await wait(() => lines.some(l => /Captain, before we go: Close the aft cargo door/.test(l)), 8000);
  sim.set({ '737u/doors/aft_Cargo': 0 });
  await wait(() => lines.some(l => /^Thank you\. All doors closed/.test(l)), 4000);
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
  assert.match(describe(null), /not connected/);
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

  crew.run(); crew.plan = PLAN;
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
