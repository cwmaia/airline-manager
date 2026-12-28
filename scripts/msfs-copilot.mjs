#!/usr/bin/env node
// Flight Simulator copilot for the Cessna 172.
//   node scripts/msfs-copilot.mjs [--joystick]          run it: waits for orders on its pipe
//   node scripts/msfs-copilot.mjs --order '{"do":"heading","to":270,"turn":"left"}'
import { connect } from 'node:net';
import { createWriteStream, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openSim } from '../src/bridge/msfs/sim.js';
import { createCopilot, VARS, CAN } from '../src/bridge/msfs/copilot.js';
import { LIMITS } from '../src/bridge/msfs/pilot.js';
import { openLine, MSFS_PIPE } from '../src/bridge/msfs/line.js';

const i = process.argv.indexOf('--order');
if (i > 0) {
  const c = connect(MSFS_PIPE, () => c.write(`${JSON.stringify({ id: 'cli', ...JSON.parse(process.argv[i + 1]) })}\n`));
  let b = ''; c.on('data', d => { b += d; for (const l of b.split('\n').slice(0, -1)) { const m = JSON.parse(l); if (m.id === 'cli') { console.log(m.ok ? 'ok:' : 'refused:', m.say); process.exit(0); } } b = b.slice(b.lastIndexOf('\n') + 1); });
  c.on('error', e => { console.error('No copilot running:', e.message); process.exit(1); });
  setTimeout(() => { console.error('No answer'); process.exit(1); }, 8000);
} else {
  const log = t => console.log(new Date().toISOString().slice(11, 19), t);
  const sim = await openSim('Cessna copilot', VARS);
  let line = null, c = null;
  c = createCopilot({ sim, joystick: process.argv.includes('--joystick'), log, say: (t, urgent) => { log(t); line?.say(t, Boolean(urgent)); } });
  line = await openLine({ hello: { aircraft: 'Cessna 172', can: CAN, limits: { ...LIMITS, flaps: [0, 10, 20, 30] } }, onOrder: async o => { const r = await c.order(o); log(`${JSON.stringify(o)} -> ${r.ok ? 'ok' : 'refused'}: ${r.say}`); return r; } });
  // also after letting go or parking, which are no phase of a flight
  let told = 'false idle';
  const tell = () => { const phase = c.mode === 'fly' ? c.pilot.phase : 'idle', now = `${c.flying()} ${phase}`; if (now !== told) { told = now; line.state(c.flying(), phase); } };
  c.onPhase = p => { log(`phase ${p}`); tell(); };
  const dir = join(homedir(), '.afk-crew'); mkdirSync(dir, { recursive: true });
  const csv = createWriteStream(join(dir, `msfs-flight-${Date.now()}.csv`)); csv.write('t,phase,lat,lon,alt,agl,ias,vs,pitch,bank,hdg,gs,xtk,thr,ap\n');
  setInterval(() => { line.readings(c.readings()); tell(); }, 250);
  let n = 0;
  sim.on(s => { if (c.mode === 'fly' && n++ % 5 === 0) csv.write(`${[s.t.toFixed(2), c.pilot.phase, s.lat.toFixed(6), s.lon.toFixed(6), s.alt.toFixed(1), s.agl.toFixed(1), s.ias.toFixed(1), s.vs.toFixed(0), (-s.pit).toFixed(2), (-s.bnk).toFixed(2), s.hdg.toFixed(1), s.gs.toFixed(1), c.pilot.xtk.toFixed(1), s.thr.toFixed(0), s.ap].join()}\n`); });
  const end = why => { c.fail(why); log(`ending: ${why}`); setTimeout(() => process.exit(1), 600); };
  process.on('uncaughtException', e => { console.error(e); end('my program failed'); });
  process.on('SIGINT', () => end('my program was stopped')); process.on('SIGTERM', () => end('my program was stopped'));
  sim.onStop(why => { log(`Flight Simulator ${why}`); process.exit(0); });
  log('Ready. Not touching anything until an order comes.');
}
