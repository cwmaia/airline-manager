import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Desk, serve } from '../src/bridge/xplane/desk.js';

function setup({ other = null, stubborn = false } = {}) {
  const sent = [], started = [], killed = [];
  const start = args => {
    const c = new EventEmitter();
    Object.assign(c, { args, connected: true, got: [], send: m => { c.got.push(m); if (m.do === 'mine' && !stubborn) queueMicrotask(() => { c.connected = false; c.emit('message', { id: m.id, ok: true }); c.emit('exit', 0); }); } });
    started.push(c); return c;
  };
  return { sent, started, killed, desk: new Desk({ send: m => sent.push(m), start, other: () => other, kill: p => killed.push(p), handoverMs: 20 }) };
}

test('takeoff: garbled places are refused, a clear order starts one copilot only', async () => {
  const { desk, sent, started } = setup();
  await desk.take({ id: 1, do: 'takeoff', from: 'BIKF', to: 'Gaplovic', dep: '19', arr: '19' });
  assert.equal(sent.at(-1).ok, false); assert.equal(started.length, 0);
  await desk.take({ id: 2, do: 'takeoff', from: 'bikf', to: 'birk', dep: '19', arr: '1', missed: 'right' });
  assert.deepEqual([sent.at(-1).id, sent.at(-1).ok], [2, true]);
  assert.deepEqual(started[0].args.slice(0, 8), ['--from', 'BIKF', '--at', 'BIRK', '--dep', '19', '--arr', '01']);
  await desk.take({ id: 3, do: 'taxi' });
  assert.equal(sent.at(-1).ok, false); assert.equal(started.length, 1);
});

test('orders for the flight go to the copilot, and its answers come back', async () => {
  const { desk, sent, started } = setup();
  await desk.take({ id: 1, do: 'altitude', value: 4000 });
  assert.equal(sent.at(-1).ok, false);
  await desk.take({ id: 2, do: 'takeoff' });
  await desk.take({ id: 3, do: 'altitude', value: 4000 });
  assert.deepEqual(started[0].got, [{ id: 3, do: 'altitude', value: 4000 }]);
  started[0].emit('message', { id: 3, ok: true, say: 'Climbing to 4,000 feet.' });
  assert.equal(sent.at(-1).say, 'Climbing to 4,000 feet.');
  started[0].emit('exit', 0);
  assert.deepEqual(sent.slice(-2), [{ event: 'done', job: 'takeoff', ok: true }, { event: 'state', flying: false, phase: 'idle' }]);
});

test('landing elsewhere: the old copilot lets go first, or nothing changes', async () => {
  const a = setup();
  await a.desk.take({ id: 1, do: 'takeoff' });
  await a.desk.take({ id: 2, do: 'land', to: 'BIKF', arr: '19' });
  assert.equal(a.started.length, 2); assert.deepEqual(a.started[1].args.slice(0, 5), ['--here', '--at', 'BIKF', '--arr', '19']);
  assert.ok(!a.sent.some(m => m.event === 'done')); assert.equal(a.desk.child, a.started[1]);
  const b = setup({ stubborn: true });
  await b.desk.take({ id: 1, do: 'takeoff' });
  await b.desk.take({ id: 2, do: 'land', to: 'BIKF', arr: '19' });
  assert.equal(b.sent.at(-1).ok, false); assert.equal(b.started.length, 1);
});

test('a copilot left over from before blocks a second one, and my controls ends it', async () => {
  const { desk, sent, started, killed } = setup({ other: 4711 });
  await desk.take({ id: 1, do: 'takeoff' });
  assert.equal(sent.at(-1).ok, false); assert.equal(started.length, 0);
  await desk.take({ id: 2, do: 'mine' });
  assert.deepEqual(killed, [4711]);
});

test("the crew's own words: go_around, heading with to, taxi to a gate, land on another runway here", async () => {
  const { desk, sent, started } = setup();
  await desk.take({ id: 1, do: 'takeoff', from: 'BIKF', to: 'BIRK', dep: '19', arr: '19' });
  await desk.take({ id: 2, do: 'heading', to: 270 }); await desk.take({ id: 3, do: 'go_around' });
  assert.deepEqual(started[0].got.map(m => [m.do, m.value]), [['heading', 270], ['goaround', undefined]]);
  await desk.take({ id: 4, do: 'land' });
  assert.match(sent.at(-1).say, /Which runway at BIRK/); assert.equal(sent.at(-1).id, 4);
  await desk.take({ id: 5, do: 'land', runway: '01' });
  assert.deepEqual(started[1].args.slice(0, 5), ['--here', '--at', 'BIRK', '--arr', '01']);
  started[1].emit('exit', 0);
  await desk.take({ id: 6, do: 'taxi', to: 'Gate A2' });
  assert.ok(started[2].args.includes('--taxi-in') && started[2].args.includes('Gate A2'));
  await desk.take({ id: 7, do: 'gear', to: 'up' });
  assert.equal(sent.at(-1).ok, false); assert.equal(sent.at(-1).id, 7);
});

test('over the pipe: a restarted crew app finds the running flight; a second desk ends', async () => {
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\desk-test-${process.pid}` : join(tmpdir(), `desk-${process.pid}.sock`), started = [];
  const { server } = await serve(path, { other: () => null, start: () => { const c = Object.assign(new EventEmitter(), { connected: true, send() {} }); started.push(c); return c; } });
  const guest = () => new Promise(r => { const got = [], c = connect(path); let rest = ''; c.on('data', d => { rest += d; const l = rest.split('\n'); rest = l.pop(); got.push(...l.map(JSON.parse)); if (got.length === 1) r({ c, got }); }); });
  const a = await guest();
  assert.deepEqual(a.got[0], { event: 'state', flying: false, phase: 'idle' });
  a.c.write('not json\n{"id":1,"do":"takeoff"}\n');
  while (!started.length) await new Promise(r => setTimeout(r, 5));
  started[0].emit('message', { event: 'state', flying: true, phase: 'cruise' });
  a.c.destroy();
  const b = await guest();
  assert.deepEqual(b.got[0], { event: 'state', flying: true, phase: 'cruise' });
  await assert.rejects(serve(path), /already running/);
  b.c.destroy(); server.close();
});

test('no order stays without an answer when the copilot is just ending, or hangs', async () => {
  const { desk, sent, started } = setup({ stubborn: true });
  await desk.take({ id: 1, do: 'prepare' });
  await desk.take({ id: 2, do: 'my_controls' }); await desk.take({ id: 3, do: 'altitude', to: 12000 });
  started[0].emit('exit', 0);
  assert.deepEqual(sent.filter(m => m.id > 1).map(m => [m.id, m.ok]), [[2, true], [3, false]]);

  desk.answerMs = 10;
  await desk.take({ id: 4, do: 'takeoff' });
  let killed = 0; started[1].kill = () => { killed++; started[1].emit('exit', null); };
  await desk.take({ id: 5, do: 'my_controls' });
  await new Promise(r => setTimeout(r, 40));
  assert.equal(killed, 1);
  assert.deepEqual(sent.filter(m => m.id === 5).map(m => m.ok), [true]);
});
