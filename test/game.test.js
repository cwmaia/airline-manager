import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Airports } from '../src/world/airports.js';
import { Decider } from '../src/pilots/decider.js';
import { Game } from '../src/game.js';
import { Store } from '../src/db.js';
import { T, Clock } from '../src/world/clock.js';
import { InfluenceLedger } from '../src/world/influence.js';
import { buildOptions } from '../src/pilots/planner.js';
import { parseDecision } from '../src/pilots/prompt.js';

const airports = Airports.load();
const rules = () => new Decider({ provider: 'rules', maxCallsPerHour: 0, maxConcurrent: 0 });

async function run(game, hours, stepMin = 5) {
  for (let t = 0; t < hours * 60; t += stepMin) {
    game.clock.skip(stepMin * T.MIN);
    await game.tick();
    await game.lastDecision; // let the async decision settle
    await new Promise(r => setImmediate(r));
  }
}

test('airport data loads and spatial search works', () => {
  const gru = airports.get('SBGR');
  assert.ok(gru, 'SBGR exists');
  const near = airports.within(gru, 500);
  assert.ok(near.some(n => n.airport.code === 'SBRJ'), 'Rio Santos Dumont is within 500 km of Guarulhos');
  assert.ok(near.every(n => n.km <= 500));
  // date line: Fiji to Samoa crosses 180
  const nan = airports.get('NFFN');
  assert.ok(airports.within(nan, 1300).some(n => n.airport.country === 'WS'));
});

test('a new airline flies, earns money and builds influence', async () => {
  const game = new Game({ store: null, airports, decider: rules(), timeScale: 0 });
  const me = game.setup({ airlineName: 'AFK Air', hub: 'SBGR' });
  assert.equal(game.airlines.size, 3, 'player plus two rivals');
  const start = me.funds;
  await run(game, 24);
  assert.ok(me.stats.flights > 3, `flew ${me.stats.flights} flights`);
  assert.ok(me.funds > start, `funds grew from ${start} to ${me.funds}`);
  const st = game.state();
  assert.ok(st.airports.some(a => a.standings.some(s => s.airlineId === me.id && s.score > 0)));
  const pilot = st.pilots[0];
  assert.ok(pilot.hours > 0);
});

test('pilots rest after a long duty day', async () => {
  const game = new Game({ store: null, airports, decider: rules(), timeScale: 0 });
  game.setup({ airlineName: 'AFK Air', hub: 'KSEA' });
  const p = [...game.pilots.values()].find(x => x.airlineId === game.player.id);
  let rested = false;
  for (let i = 0; i < 400 && !rested; i++) { game.clock.skip(5 * T.MIN); await game.tick(); await game.lastDecision; if (p.state === 'resting') rested = true; }
  assert.ok(rested, 'pilot went off duty');
});

test('influence: cap, rank rule, weekly rollover', () => {
  const L = new InfluenceLedger();
  L.credit('XXXX', 'a', 'p1', 200_000, 0);
  assert.equal(L.row('XXXX', 'a').thisWeek, 150_000, 'per-pilot weekly cap');
  assert.equal(L.holder('XXXX'), null, 'cadets alone cannot hold');
  L.credit('XXXX', 'b', 'p2', 10_000, 1);
  assert.equal(L.holder('XXXX'), 'b');
  L.rollover(1);
  assert.equal(L.row('XXXX', 'a').lastWeek, 150_000);
  assert.equal(L.row('XXXX', 'a').thisWeek, 0);
  assert.equal(L.holder('XXXX'), 'b', 'last week ranked landing still counts');
  L.rollover(1); L.rollover(1);
  assert.equal(L.holder('XXXX'), null);
});

test('week index starts on Monday UTC', () => {
  const mon = Date.UTC(2026, 11, 14); // Mon 14 Dec 2026
  assert.equal(Clock.weekIndex(mon), Clock.weekIndex(mon + 6 * T.DAY + 23 * T.HOUR));
  assert.equal(Clock.weekIndex(mon) + 1, Clock.weekIndex(mon + 7 * T.DAY));
  assert.equal(Clock.weekStart(Clock.weekIndex(mon)), mon);
});

test('planner never overloads the aircraft and the AI can only pick listed options', () => {
  const game = new Game({ store: null, airports, decider: rules(), timeScale: 0 });
  game.setup({ airlineName: 'AFK Air', hub: 'EGLL' });
  const p = [...game.pilots.values()].find(x => x.airlineId === game.player.id);
  const ac = game.aircraft.get(p.aircraftId);
  const opts = buildOptions({ pilot: p, aircraft: ac, airline: game.player, jobs: game.jobs.at('EGLL', game.now()), airports });
  assert.ok(opts.length > 0);
  for (const o of opts) { assert.ok(o.pax <= 4 && o.kg <= 350); assert.ok(o.km <= 520); }
  assert.throws(() => parseDecision('{"choice": 99, "radio": "hi"}', opts));
  assert.equal(parseDecision(`ok {"choice": ${opts[0].index}, "radio": "hi"}`, opts).choice, opts[0].index);
});

test('player actions: hire, buy, assign, focus, sell', () => {
  const game = new Game({ store: null, airports, decider: rules(), timeScale: 0 });
  const me = game.setup({ airlineName: 'AFK Air', hub: 'SBGR' });
  const c = game.meta.candidates[0];
  const p = game.hire(c.id);
  const ac = game.buyAircraft('kestrel');
  game.assign(p.id, ac.id);
  assert.equal(game.aircraft.get(ac.id).pilotId, p.id);
  game.setFocus(p.id, 'cargo');
  assert.throws(() => game.buyAircraft('albatross'), /Not enough funds/);
  const jet = (me.funds += 3_000_000, game.buyAircraft('albatross'));
  assert.throws(() => game.assign(p.id, jet.id), /Captain/);
  game.sellAircraft(jet.id);
  assert.ok(!game.aircraft.has(jet.id));
});

test('state persists through the SQLite store', async () => {
  const store = new Store(':memory:');
  const g1 = new Game({ store, airports, decider: rules(), timeScale: 0 });
  g1.setup({ airlineName: 'AFK Air', hub: 'SBGR' });
  await run(g1, 3);
  g1.flush();
  const g2 = new Game({ store, airports, decider: rules(), timeScale: 0 });
  assert.equal(g2.player.name, 'AFK Air');
  assert.equal(g2.player.funds, g1.player.funds);
  assert.equal(g2.pilots.size, g1.pilots.size);
  assert.equal(g2.flights.size, g1.flights.size);
});

test('LLM failures fall back to rules', async () => {
  const d = new Decider({ provider: 'ollama', ollamaUrl: 'http://127.0.0.1:1', ollamaModel: 'x', timeoutMs: 500, maxCallsPerHour: 10, maxConcurrent: 1 });
  const game = new Game({ store: null, airports, decider: d, timeScale: 0 });
  game.setup({ airlineName: 'AFK Air', hub: 'SBGR' });
  await run(game, 2);
  assert.ok(game.events.some(e => e.kind === 'depart'), 'player pilot still departed');
  assert.ok(d.stats.fallback >= 1 && d.stats.lastError);
});

test('claude-code provider: parses CLI output, hides API keys, falls back on errors', async () => {
  const { claudeCodeProvider } = await import('../src/pilots/providers/claude-code.js');
  const fake = process.env.FAKE_CLAUDE;
  if (!fake) return; // set FAKE_CLAUDE to a stub script to run this check
  const cfg = { claudeCodeBin: fake, claudeCodeEffort: 'low', timeoutMs: 5000 };
  const p = claudeCodeProvider(cfg);
  assert.equal((await p.available()).ok, true);
  const opts = [{ index: 0, to: 'SBRJ', destName: 'x', km: 300, hours: 1, jobs: [], ferry: true, revenue: 0, cost: 1, profit: -1, profitPerHour: -1, kmFromHubAfter: 0, pax: 0, kg: 0 }];
  const ctx = { pilot: { name: 'A', rankId: 0, personality: 'steady', focus: 'money', dutyHours: 0 }, airline: { name: 'X', hub: 'SBGR', focusAirports: [] }, aircraftName: 'Wren', location: 'SBGR', options: opts };
  process.env.ANTHROPIC_API_KEY = 'sk-should-not-leak';
  assert.deepEqual(await p.decide(ctx), { choice: 0, radio: 'Fake Claude says hi' });
  delete process.env.ANTHROPIC_API_KEY;
  process.env.FAKE_FAIL = '1';
  await assert.rejects(p.decide(ctx), /Not logged in/);
  delete process.env.FAKE_FAIL;
});
