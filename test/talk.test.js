import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';

const home = mkdtempSync(join(tmpdir(), 'talk-'));
process.env.CREW_SETTINGS = join(home, 'settings.json');
const { pushCheck, takeoffCheck, cabinCheck, stableCheck, summary } = await import('../src/crew/voice/checks.js');
const { Callouts } = await import('../src/crew/voice/callouts.js');
const { sentences, speakable } = await import('../src/crew/voice/words.js');
const { Brain, TOOLS } = await import('../src/crew/voice/brain.js');
const { describe } = await import('../src/crew/voice/describe.js');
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

test('Claude has only looking tools, and bad tool input is refused', async () => {
  assert.deepEqual(TOOLS.map(t => t.name), ['run_check', 'read_flight_computer', 'read_flight_plan']);
  const client = fakeClient([use('run_check', { check: 'push' }), { text: 'Not yet. The door is open.' }, use('run_check', { check: 'gear up' }), { text: 'Sorry.' }]);
  const ran = [], b = new Brain({ client, tools: { run_check: i => { ran.push(i.check); return 'NOT OK doors'; } } }), heard = [];
  await b.ask('ready?', 'S', s => heard.push(s));
  assert.deepEqual(heard, ['Not yet.', 'The door is open.']);
  await b.ask('gear', 'S', () => {});
  assert.deepEqual(ran, ['push']);
  assert.equal(b.messages[6].content[0].is_error, true);
  assert.ok(Math.abs(b.cost - 4 * (100 * 2 + 1000 * 0.1 + 50 * 10) / 1e6) < 1e-9);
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
