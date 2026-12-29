#!/usr/bin/env node
// Flight Simulator copilot for the light aircraft in src/bridge/msfs/types.js.
//   node scripts/msfs-copilot.mjs [--joystick]          run it: waits for orders on its pipe
//   node scripts/msfs-copilot.mjs --practice            the jet: also what is not proven yet, for free flight only
//   node scripts/msfs-copilot.mjs --practice --lesson KRIC,34,110.7,4000     the jet: after the captain's takeoff it flies the whole circuit alone
//   node scripts/msfs-copilot.mjs --land                the jet: it also lands by hand, in any flight, only when the captain asked for that
//   node scripts/msfs-copilot.mjs --watch               only reads and records: it cannot move anything
//   node scripts/msfs-copilot.mjs --order '{"do":"heading","to":270,"turn":"left"}'      for the jet add "at": when the captain wrote it
import { connect } from 'node:net';
import { createWriteStream, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openSim } from '../src/bridge/msfs/sim.js';
import { createCopilot, VARS, CAN } from '../src/bridge/msfs/copilot.js';
import { createJet, JET_VARS, JET_CAN } from '../src/bridge/msfs/jet.js';
import { watchStick } from '../src/bridge/msfs/stick.js';
import { heights } from '../src/bridge/msfs/terrain.js';
import { typeOf, TYPES } from '../src/bridge/msfs/types.js';
import { openLine, MSFS_PIPE } from '../src/bridge/msfs/line.js';

const i = process.argv.indexOf('--order');
if (i > 0) {
  const c = connect(MSFS_PIPE, () => c.write(`${JSON.stringify({ ...JSON.parse(process.argv[i + 1]), id: 'cli', source: 'chat' })}\n`));
  let b = ''; c.on('data', d => { b += d; for (const l of b.split('\n').slice(0, -1)) { const m = JSON.parse(l); if (m.id === 'cli') { console.log(m.ok ? 'ok:' : 'refused:', m.say); process.exit(0); } } b = b.slice(b.lastIndexOf('\n') + 1); });
  c.on('error', e => { console.error('No copilot running:', e.message); process.exit(1); });
  setTimeout(() => { console.error('No answer'); process.exit(1); }, 8000);
} else {
  const log = t => console.log(new Date().toISOString().slice(11, 19), t);
  const sim = await openSim('Copilot', { ...VARS, ...JET_VARS }), asked = process.argv.includes('--watch');
  if (asked) { sim.set = () => {}; sim.event = () => {}; }
  // in the menus the simulator reports a position of 0, 0: wait there for a flight
  const inFlight = () => Boolean(sim.s.lat) && Math.abs(sim.s.lat) + Math.abs(sim.s.lon) > 0.1;
  if (!inFlight()) { log('No flight loaded yet, waiting for one.'); while (!inFlight()) await new Promise(r => setTimeout(r, 1000)); }
  const title = await sim.title(), type = typeOf(title), watch = asked || !type;
  // watching means there is no way to write at all, whatever is ordered
  if (watch) { sim.set = () => {}; sim.event = () => {}; }
  log(`${title}: ${type ? type.name : 'an aircraft I do not know'}${watch ? ', watching only' : type.flown ? '' : ', not flown by me before'}`);
  let line = null, c = null;
  const l = process.argv.indexOf('--lesson'), [airport, runway, ils, alt] = l > 0 ? process.argv[l + 1].split(',') : [], lesson = airport && process.argv.includes('--practice') ? { airport, runway, ils: Number(ils) || undefined, alt: Number(alt) || 4000 } : null;
  const jet = Boolean(type?.jet), tellCaptain = (t, urgent) => { log(t); line?.say(t, Boolean(urgent)); };
  const stick = !watch ? watchStick(w => { log(`stick ${w}`); if (c && !jet) c.joystick = w !== 'none'; if (w === 'none') tellCaptain('I can not see your stick. Say my controls to take over.', true); }, a => log(`levers ${a}, power ${Math.round(sim.s.thr ?? 0)}`)) : undefined;
  c = jet ? createJet({ sim, type, stick, log, say: tellCaptain, heights, practice: process.argv.includes('--practice'), land: process.argv.includes('--practice') || process.argv.includes('--land'), lesson, apTo: process.argv.includes('--practice') && Number(process.argv[process.argv.indexOf('--autopilot-to') + 1]) >= 150 && process.argv.includes('--autopilot-to') ? Number(process.argv[process.argv.indexOf('--autopilot-to') + 1]) : 420 })
    : createCopilot({ sim, stick, type: type ?? TYPES[0], joystick: process.argv.includes('--joystick'), log, say: tellCaptain });
  line = await openLine({ hello: { radio: true, aircraft: type?.name ?? title, can: watch ? ['status'] : jet ? JET_CAN : CAN, limits: type ? { ...type.limits, flaps: [0, ...type.flaps.map(f => Number(f.name))] } : {} }, onOrder: async o => { const r = watch && o.do !== 'status' ? { ok: false, say: 'I am only watching this flight.' } : await c.order(o); log(`${JSON.stringify(o)} -> ${r.pass ? 'not for me' : r.ok ? 'ok' : 'refused'}: ${r.say ?? ''}`); return r; } }).catch(e => { console.error(e.code === 'EADDRINUSE' ? 'Another flight program is already running. Only one may fly the aircraft, so I stop here.' : e); process.exit(1); });
  if (!watch) c.start?.();                                    // the pipe is ours, so nobody else is flying
  // also after letting go or parking, which are no phase of a flight
  let told = 'false idle';
  const tell = () => { const phase = c.mode === 'fly' ? c.pilot.phase : c.mode === 'taxi' ? 'taxi' : 'idle', now = `${c.flying()} ${phase}`; if (now !== told) { told = now; line.state(c.flying(), phase); } };
  c.onPhase = p => { log(`phase ${p}`); tell(); };
  const dir = join(homedir(), '.afk-crew'); mkdirSync(dir, { recursive: true });
  const csv = createWriteStream(join(dir, `msfs-flight-${Date.now()}.csv`)); csv.write('t,phase,lat,lon,alt,agl,ias,vs,pitch,bank,hdg,gs,xtk,thr,ap,flap,g,touchdownFpm,landingLight,strobe,navLight,beacon,parkingBrake,ground,brake,elevator,aileron,rudder,wind,windDir\n');
  setInterval(() => { line.readings(c.readings()); tell(); }, 250);
  // another aircraft needs other numbers, so never carry on with the old ones
  setInterval(async () => { const now = inFlight() ? await sim.title().catch(() => title) : title; if (now !== title) end(`the aircraft changed to ${now}`); }, 10000);
  // low down: who is near us, for the question afterwards what pushed the jet
  if (jet) setInterval(async () => { const s = sim.s; if (s.ground || s.agl > 3000 || !(s.agl > 0)) return; const l = await sim.traffic().catch(() => []); log(`traffic ${l.filter(a => a.alt > s.alt - s.agl + 30 || a.gs > 40).map(a => ({ ...a, nm: Math.hypot((a.lat - s.lat) * 60, (a.lon - s.lon) * 60 * Math.cos(s.lat * Math.PI / 180)) })).sort((a, b) => a.nm - b.nm).slice(0, 4).map(a => `${a.nm.toFixed(1)}nm ${a.lat.toFixed(4)},${a.lon.toFixed(4)} ${Math.round(a.alt)}ft ${Math.round(a.gs)}kt ${Math.round(a.lb / 1000)}klb`).join(' | ') || 'none'}`); }, 5000);
  let n = 0;
  sim.on(s => { if (((watch && inFlight()) || c.mode !== 'off' || c.flew || lesson) && n++ % 5 === 0) csv.write(`${[s.t.toFixed(2), c.mode === 'fly' ? c.pilot.phase : c.mode, s.lat.toFixed(6), s.lon.toFixed(6), s.alt.toFixed(1), s.agl.toFixed(1), s.ias.toFixed(1), s.vs.toFixed(0), (-s.pit).toFixed(2), (-s.bnk).toFixed(2), s.hdg.toFixed(1), s.gs.toFixed(1), (c.pilot?.xtk ?? 0).toFixed(1), s.thr.toFixed(0), s.ap, s.flap, s.g.toFixed(2), (s.tdv * 60).toFixed(0), s.land, s.strobe, s.nav, s.bcn, s.park, s.ground, s.brk?.toFixed(2), s.ele?.toFixed(3), s.ail?.toFixed(3), s.rud?.toFixed(3), s.wv?.toFixed(1), s.wd?.toFixed(0)].join()}\n`); });
  const end = why => { c.fail(why); log(`ending: ${why}`); setTimeout(() => process.exit(1), 600); };
  process.on('uncaughtException', e => { console.error(e); end('my program failed'); });
  process.on('SIGINT', () => end('my program was stopped')); process.on('SIGTERM', () => end('my program was stopped'));
  sim.onStop(why => { log(`Flight Simulator ${why}`); process.exit(0); });
  log('Ready. Not touching anything until an order comes.');
}
