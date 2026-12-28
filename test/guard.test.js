import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CabinGuard, CentreTankGuard, TimeKeeper } from '../src/bridge/xplane/guard.js';

const good = { altFt: 13600, cabinAltFt: 6800, cabinDiffPsi: 2.7, cabinRateFpm: -200 }, bad = { altFt: 11500, cabinAltFt: 10300, cabinDiffPsi: 0.4 };
const run = (g, w, from, to) => { const acts = []; for (let t = from; t <= to; t++) { const a = g.step(t, w, 477); if (a) acts.push([t, a]); } return acts; };

test('a cabin that does not pressurize stops the climb, and only a steady recovery lets it go on', () => {
  const said = [], g = new CabinGuard({ say: m => said.push(m) });
  assert.deepEqual(run(g, good, 0, 60), []);
  assert.deepEqual(run(g, bad, 61, 64), [], 'not on one odd reading');
  assert.deepEqual(run(g, bad, 65, 90), [[66, 'hold']]);
  // back on automatic it looked fine and rose again: that must not release the climb
  assert.deepEqual(run(g, { altFt: 10000, cabinAltFt: 7300, cabinDiffPsi: 1.4, cabinRateFpm: 700 }, 91, 400), []);
  assert.deepEqual(run(g, { altFt: 10000, cabinAltFt: 7000, cabinDiffPsi: 1.5, cabinRateFpm: -100 }, 401, 600), [[521, 'release']]);
  assert.match(said.join('\n'), /Going down to 10,000 feet/);
});

test('an unreadable cabin is said once and never counts as healthy', () => {
  const said = [], g = new CabinGuard({ say: m => said.push(m) });
  assert.deepEqual(run(g, {}, 0, 100), []);
  assert.equal(g.ok, null); assert.equal(said.length, 1);
});

test('a full centre tank that does not empty is noticed', () => {
  const said = [], g = new CentreTankGuard({ say: m => said.push(m) });
  for (let t = 0; t <= 310; t += 10) g.step(t, 1136);
  assert.equal(said.length, 1); assert.equal(g.failing, true);
  for (let t = 320; t <= 640; t += 10) g.step(t, 1136 - (t - 310) * 0.6);
  assert.equal(said.length, 1); assert.equal(g.failing, false);
});

test('time runs faster only in a calm cruise, and is normal again before the descent', () => {
  let rate = 1; const log = [], k = new TimeKeeper({ say: () => {}, fast: 2, set: x => { rate = x; log.push(x); } });
  const go = (from, to, calm, left) => { for (let t = from; t < to; t++) k.step({ t, rate, calm, toDescentMin: left(t) }); };
  go(0, 100, false, () => 60); assert.equal(rate, 1);
  go(100, 200, true, () => 60); assert.equal(rate, 2);
  go(200, 210, false, () => 50); assert.equal(rate, 1, 'a warning ends it');
  go(210, 400, true, () => 40); assert.equal(rate, 2);
  go(400, 1000, true, t => 10 - (t - 400) / 60); assert.equal(rate, 1);
  assert.deepEqual(log, [2, 1, 2, 1], 'no flipping to and fro');
});
