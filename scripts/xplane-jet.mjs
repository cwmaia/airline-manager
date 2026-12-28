#!/usr/bin/env node
// The copilot flies a SimBrief plan in X-Plane's own Boeing 737-800 or Airbus
// A330-300, or the Zibo 737-800X: it programs the flight computer, takes off by hand, hands over to
// the autopilot at 500 ft, and takes it back at 100 ft to land.
//
//   npm run jet -- --check     look only: are all the buttons this needs there?
//   npm run jet -- --load      parked: fuel, payload and the route into the FMC
//   npm run jet -- --selftest  parked, engines running: moves each control a little and
//                              reports what answers. For an aircraft we have not flown yet.
//   npm run jet -- --rolltest  lined up on an empty runway: rolls slowly, steers, brakes
//   npm run jet -- --taxi-out  after the pushback, tug gone, engines running: taxies to the
//                              departure runway, lines up, sets the parking brake and ends
//                              (add --dry to print the route and move nothing)
//   npm run jet -- --taxi-in   standing on a taxiway at the arrival airport: taxies on to the
//                              stand and shuts down (--dry works too)
//   npm run jet -- --gate-check       before the pushback: doors, pressurization, heat, pumps
//   npm run jet -- --takeoff-check    before the takeoff; the flight runs it again by itself
//                              and stays on the ground if something is wrong or unreadable
//   npm run jet                lined up on the departure runway, engines running
//                              (or already in the air: it takes over from there)
//
// Use the same options for --load and for the flight:
//   --arr 18, --dep 12   use these runways instead of the plan's
//   --direct             leave out the plan's departure and arrival procedures
//   --ofp plan.xml       use this downloaded SimBrief XML instead of the latest plan online
//   --vspeeds 138/140/149  V1, VR and V2 from the flight computer's takeoff page
//   --no-lnav            steer the route with the heading knob, not the flight computer
//   --serve              wait for spoken orders from the crew app (docs/bridge.md, "Orders")
//   --your-brake         with --taxi-out or --taxi-in: get ready, and go when the captain
//                        releases the parking brake
//   --taxi-kt 15         taxi no faster than this
//   --looked "packs,cabin"  items the captain has checked by eye, when the check cannot read
//                        them or you know better (names as the check prints them)
//   --cruise-x 2         run time at 2x in a calm cruise; normal time otherwise
//   --stand "Gate 9"     park here; otherwise it picks the handiest stand
//   --practice 12        landing practice: starts a NEW flight 12 nm out on final
//   --at CYYZ            practise at this airport instead of the plan's (needs --arr)
//   --circuit            with --at and --arr, lined up on that runway: take off, fly once
//                        around at 3,000 ft and land on it again
//   --from BIKF          with --at, --dep and --arr, lined up at this airport: a short hop
//                        at 3,000 ft above the arrival airport, without a SimBrief plan
//   --here               in the air, with --at and --arr: land there from where we are
//   --missed right       fly circuits and second tries to the right, away from hills
//
// After landing it taxies to a stand and shuts the aircraft down (--no-taxi: it
// stops on the runway instead). It does not see other traffic: keep watch.
// The takeoff and climb, and from 4,000 ft to the stand, every step is recorded in ~/.afk-crew/landing-<time>.csv.
// Ctrl+C hands you the aircraft; the autopilot stays as it is.
import { XPlaneClient } from '../src/bridge/xplane/webapi.js';
import { profileFor, decodeBytes } from '../src/bridge/xplane/aircraft.js';
import { Systems } from '../src/bridge/xplane/systems.js';
import { findRunway, findTaxi, findElevation } from '../src/bridge/xplane/aptdat.js';
import { findIls } from '../src/bridge/xplane/navdat.js';
import { Fmc } from '../src/bridge/xplane/fmc.js';
import { JetFlight, offsetNm, onLeg, wrap, ktsToMach } from '../src/bridge/xplane/jetflight.js';
import { TaxiOut } from '../src/bridge/xplane/taxiout.js';
import { selfTest, rollTest } from '../src/bridge/xplane/selftest.js';
import { Watch } from '../src/bridge/xplane/watch.js';
import { CabinGuard, CentreTankGuard, TimeKeeper, HOLD_FT } from '../src/bridge/xplane/guard.js';
import { pushCheck, takeoffCheck } from '../src/crew/voice/checks.js';
import { alive, serve } from '../src/bridge/xplane/desk.js';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { loadSettings, SETTINGS_PATH } from '../src/crew/settings.js';
import { fetchLatestOfp, parseOfpXml, ofpToPlan, replan, briefing } from '../src/crew/simbrief.js';
import { writeFms, loadFuelAndPayload } from '../src/crew/simload.js';
import { distanceKm, bearingDeg } from '../src/world/geo.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]);
  return acc;
}, []));
const settings = loadSettings();
const FT = 0.3048, KT = 0.514444;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Started by the order desk (desk.js) it answers over the process channel. If that
// channel is lost, it flies on.
const tell = m => { if (process.connected) process.send(m, () => {}); };
// The talking crew reads this file aloud when no order desk is listening.
const FEED = join(dirname(SETTINGS_PATH), 'copilot-feed.jsonl');
const log = m => console.log(`[${new Date().toLocaleTimeString()}] ${m}`);   // for the screen only
const say = m => {
  log(m);
  if (process.connected) return tell({ event: 'say', say: m });   // the desk passes it on; twice would be spoken twice
  try { mkdirSync(dirname(FEED), { recursive: true }); appendFileSync(FEED, JSON.stringify({ t: Date.now(), text: m }) + '\n'); } catch { /* flying matters more */ }
};

const P = 'sim/flightmodel/position/', C2 = 'sim/cockpit2/';
const R = {
  lat: `${P}latitude`, lon: `${P}longitude`, elev: `${P}elevation`, agl: `${P}y_agl`,
  psi: `${P}true_psi`, mpsi: `${P}mag_psi`, theta: `${P}true_theta`, phi: `${P}true_phi`,
  p: `${P}P`, q: `${P}Q`, r: `${P}R`, vs: `${P}vh_ind_fpm`, gs: `${P}groundspeed`, vx: `${P}local_vx`, vz: `${P}local_vz`,
  ias: `${C2}gauges/indicators/airspeed_kts_pilot`, alt: `${C2}gauges/indicators/altitude_ft_pilot`,
  n1: `${C2}engine/indicators/N1_percent`, thr: `${C2}engine/actuators/throttle_ratio_all`,
  loc: `${C2}radios/indicators/nav1_hdef_dots_pilot`, gsd: `${C2}radios/indicators/nav1_vdef_dots_pilot`,
  g: 'sim/flightmodel/forces/g_nrml', trim: `${C2}controls/elevator_trim`, wind: `${C2}gauges/indicators/wind_speed_kts`, windDir: `${C2}gauges/indicators/wind_heading_deg_mag`,
  steer: 'sim/flightmodel2/gear/tire_steer_command_deg', tlat: `${C2}tcas/targets/position/lat`, tlon: `${C2}tcas/targets/position/lon`, twow: `${C2}tcas/targets/position/weight_on_wheels`,
  ground: 'sim/flightmodel/failures/onground_any', paused: 'sim/time/paused', running: 'sim/time/total_running_time_sec', mass: 'sim/flightmodel/weight/m_total',
};
const W = {
  joy: 'sim/operation/override/override_joystick',
  pitch: 'sim/joystick/yoke_pitch_ratio', roll: 'sim/joystick/yoke_roll_ratio', yaw: 'sim/joystick/yoke_heading_ratio',
  throttle: `${C2}engine/actuators/throttle_ratio_all`, reverse: `${C2}engine/actuators/throttle_jet_rev_ratio_all`,
  hsi: `${C2}radios/actuators/HSI_source_select_pilot`,
  nav1: `${C2}radios/actuators/nav1_frequency_hz`, nav2: `${C2}radios/actuators/nav2_frequency_hz`,
  crs: `${C2}radios/actuators/nav_course_deg_mag_pilot`,
  baro: `${C2}gauges/actuators/barometer_setting_in_hg_pilot`, baro2: `${C2}gauges/actuators/barometer_setting_in_hg_copilot`,
};
const QNH = 'sim/weather/barometer_sealevel_inhg';
const EXTRA_COMMANDS = ['sim/flight_controls/pitch_trim_takeoff', 'sim/autopilot/fdir_command_bars_on', 'sim/autopilot/take_off_go_around', 'sim/autopilot/autothrottle_off', 'sim/FMS/index', 'sim/FMS/fpln', 'sim/FMS/exec', 'sim/FMS/ls_1l'];

// Looks at the loaded aircraft without touching anything.
async function check(xp, profile) {
  const sys = new Systems(xp, profile);
  const missing = [];
  for (const n of [...Object.values(R), ...Object.values(W), QNH, ...sys.datarefs(), ...Object.values(profile.checklists).flat().flatMap(i => [i.read?.[0], ...(i.write ?? []).map(w => w[0])].filter(Boolean)), ...(profile.courses ?? []), ...sys.groundDatarefs(), ...Object.values(profile.yokeAxes ?? {}), ...[profile.thrustLever, profile.reverseLever].filter(Boolean)]) await xp.lookup([n]).catch(() => missing.push(n));
  const commands = [...Object.values(profile.autopilot).flatMap(a => [a.commands ?? a.command, a.off, a.arm].flat()).filter(Boolean), ...Object.values(profile.switches).flatMap(s => Object.values(s.press ?? {})), profile.parkBrake.toggle, profile.toga,
    ...Object.values(profile.checklists).flat().flatMap(i => i.press ?? []).filter((c, i, all) => all.indexOf(c) === i), profile.parkBrake.set, profile.parkBrake.release, ...EXTRA_COMMANDS].filter(Boolean);
  for (const n of commands) {
    const d = await xp.rest(`/commands?filter[name]=${encodeURIComponent(n)}`).catch(() => null);
    if (!d?.[0]) missing.push(n);
  }
  const detents = await xp.get('sim/aircraft/controls/acf_flap_detents').catch(() => null);
  console.log(`${profile.name}: ${missing.length ? `missing ${missing.length}:\n  ${missing.join('\n  ')}` : 'every button and reading is there.'}`);
  console.log(`Flap detents: sim ${detents}, profile ${Object.keys(profile.flaps).length - 1}`);
  for (const [k, a] of Object.entries(profile.autopilot)) console.log(`  ${k.padEnd(7)} ${await xp.get(a.status).catch(() => '?')}`);
  console.log(`Weight ${Math.round(await xp.get(R.mass))} kg`);
  console.log('Flight computer screen:\n' + (await new Fmc(xp, profile.fmc).screen()).map(l => `  |${l}`).join('\n'));
}

// Practice at any airport, without a SimBrief plan: straight in from 40 nm out.
const practicePlan = async () => {
  if (!args.arr || !(args.practice || args.circuit || (args.from && args.dep) || args.here)) throw new Error('--at needs --arr and --practice, --circuit, or --from and --dep, for example --practice 12 --at CYYZ --arr 23.');
  const icao = String(args.at ?? '').toUpperCase(), folder = settings.xplane.folder;
  const arr = await findRunway(folder, icao, String(args.arr)), elev = await findElevation(folder, icao);
  const out = offsetNm(arr, bearingDeg(arr.far, arr), 40);
  if (args.here) return {
    from: 'here', to: icao, depRunway: { id: 'HERE' }, arrRunway: { id: arr.id }, cruiseFt: Math.round((elev + 3000) / 100) * 100, route: '', aircraft: null, callsign: null, missedSide: args.missed,
    waypoints: [{ kind: 'fix', ident: 'HERE', lat: arr.lat, lon: arr.lon, elev }, { kind: 'airport', ident: icao, lat: arr.lat, lon: arr.lon, elev }], fuelKg: {}, payloadKg: null,
  };
  if (args.from) {
    const from = String(args.from).toUpperCase(), dep = await findRunway(folder, from, String(args.dep)), depElev = await findElevation(folder, from);
    return {
      from, to: icao, depRunway: { id: dep.id }, arrRunway: { id: arr.id }, cruiseFt: Math.round((elev + 3000) / 100) * 100, route: '', aircraft: null, callsign: null, hop: true, missedSide: args.missed,
      waypoints: [{ kind: 'airport', ident: from, lat: dep.lat, lon: dep.lon, elev: depElev }, { kind: 'airport', ident: icao, lat: arr.lat, lon: arr.lon, elev }], fuelKg: {}, payloadKg: null,
    };
  }
  if (args.circuit) return {
    from: icao, to: icao, depRunway: { id: arr.id }, arrRunway: { id: arr.id }, cruiseFt: Math.round((elev + 3000) / 100) * 100, route: '', aircraft: null, callsign: null, circuit: true, missedSide: args.missed,
    waypoints: [0, 1].map(() => ({ kind: 'airport', ident: icao, lat: arr.lat, lon: arr.lon, elev })), fuelKg: {}, payloadKg: null,
  };
  return {
    from: 'practice', to: icao, depRunway: { id: arr.id }, arrRunway: { id: arr.id }, cruiseFt: 10000, route: '', aircraft: null, callsign: null,
    waypoints: [{ kind: 'fix', ident: 'START', ...out, elev }, { kind: 'airport', ident: icao, lat: arr.lat, lon: arr.lon, elev }],
    fuelKg: { ramp: 5000, takeoff: 5000, landing: 5000 }, payloadKg: 13000, start: { id: arr.id, ...out, far: arr },
  };
};
const flightPlan = async () => args.at || args.circuit ? practicePlan() : replan(ofpToPlan(args.ofp ? parseOfpXml(readFileSync(String(args.ofp), 'utf8')) : await fetchLatestOfp(settings.simbrief)), { dep: args.dep, arr: args.arr, direct: !!args.direct });

const lateWrites = [];   // set once the connection is open

// Puts the loaded aircraft on final for the plan's arrival runway and waits for the sim.
async function practiceStart(xp) {
  const nm = Number(args.practice) || 12, plan = await flightPlan();
  if (!plan.arrRunway) throw new Error('Practice needs an arrival runway: add --arr 18.');
  const path = decodeBytes(await xp.get('sim/aircraft/view/acf_relative_path'));
  if (profileFor(path)?.kind !== 'jet') throw new Error(`Load X-Plane's own Boeing 737-800 or Airbus A330-300, or the Zibo 737, first (found ${path}).`);
  const runway = await findRunway(settings.xplane.folder, plan.to, plan.arrRunway.id);
  say(`Landing practice: ${nm} nm final, ${plan.to} runway ${runway.id}. X-Plane is loading it.`);
  // The old flight may sit paused in the very same place, and a pause survives
  // into the new flight. So watch for the flight clock to restart, or for the
  // silence while X-Plane loads.
  const CLOCK = 'sim/time/total_flight_time_sec', was = await xp.get(CLOCK).catch(() => 0), asked = Date.now();
  await xp.startFlight({
    aircraft: { path: path.replaceAll('\\', '/') },
    runway_start: { airport_id: plan.to, runway: runway.id, final_distance_in_nautical_miles: nm },
    engine_status: { all_engines: { running: true } }, use_system_time: true, weather: 'use_real_weather',
  });
  let fresh = Date.now() - asked > 4000;
  for (let i = 0; i < 480; i++) {
    await sleep(1000);
    const t0 = Date.now();
    const [lat, lon, agl, clock, paused] = await Promise.all([R.lat, R.lon, R.agl, CLOCK, R.paused].map(n => xp.get(n).catch(() => null)));
    fresh ||= clock === null || clock < was || Date.now() - t0 > 3000 || Date.now() - asked > 90000;
    if (i % 15 === 14) say(`Still loading: ${fresh ? 'new flight' : 'old flight'}, ${agl === null ? 'no answer' : `${Math.round(agl / FT)} ft above the ground`}${paused ? ', paused' : ''}.`);
    if (!fresh || clock === null || lat === null || agl < 200 || distanceKm({ lat, lon }, runway) > (nm + 3) * 1.852) continue;
    // Hold still while the hands get ready; the flight continues at takeover.
    // Engines and instruments read zero until some flight time has passed.
    if (paused) await xp.command('sim/operation/pause_toggle');
    let turning = false;
    for (let j = 0; j < 30 && !turning; j++) { await sleep(500); turning = Math.min(...(await xp.get(R.n1).catch(() => [0])).slice(0, 2)) > 15 && await xp.get(R.ias).catch(() => 0) > 60; }
    await xp.command('sim/operation/pause_toggle');
    if (!turning) throw new Error('The engines did not come up within 15 seconds of the practice start. X-Plane is paused.');
    // Midday at the runway, so the landing can be seen (--night leaves the clock alone).
    if (!args.night) { await xp.lookup(['sim/time/use_system_time', 'sim/time/zulu_time_sec']); lateWrites.push(['sim/time/use_system_time', 0], ['sim/time/zulu_time_sec', ((12 - runway.lon / 15 + 24) % 24) * 3600]); }
    say('In position and paused while I get ready.');
    await loadFuelAndPayload(xp, { ...plan, fuelKg: { ramp: plan.fuelKg.landing } }, { airborne: true });
    return;
  }
  throw new Error('X-Plane did not reach the practice position within 8 minutes.');
}

async function main() {
  const xp = new XPlaneClient(args.xplane || `http://${settings.xplane.host}:${settings.xplane.port}`);
  if (args.practice) await practiceStart(xp);
  await (args.practice ? xp.connectSoon() : xp.connect());
  const path = decodeBytes(await xp.get('sim/aircraft/view/acf_relative_path'));
  const profile = profileFor(path);
  if (profile?.kind !== 'jet') throw new Error(`Load X-Plane's own Boeing 737-800 or Airbus A330-300, or the Zibo 737, first (found ${profile?.name ?? path}).`);
  if (args.check) { await check(xp, profile); xp.close(); return; }

  if (args.rolltest) { await rollTest(xp, profile, { say }); xp.close(); process.exit(0); }
  if (args.selftest) { await selfTest(xp, profile, { say }); xp.close(); process.exit(0); }

  // ---- Brief
  const plan = await flightPlan();
  if (!plan.depRunway || !plan.arrRunway) throw new Error('The SimBrief plan needs a departure and an arrival runway.');
  if (!plan.cruiseFt) throw new Error('The SimBrief plan has no cruise altitude.');
  const folder = settings.xplane.folder;
  if (args.here) {
    const [lat, lon, psi, alt, ground] = await Promise.all([R.lat, R.lon, R.psi, R.alt, R.ground].map(n => xp.get(n)));
    if (ground) throw new Error('We are on the ground; --here is for landing somewhere else from the air.');
    plan.start = { id: 'HERE', lat, lon, far: offsetNm({ lat, lon }, psi, 5) };
    Object.assign(plan.waypoints[0], { lat, lon });
    const low = plan.cruiseFt;
    plan.cruiseFt = Math.max(low, Math.round(alt / 100) * 100);
    plan.hop = plan.cruiseFt < 12000 && distanceKm({ lat, lon }, plan.waypoints[1]) < 110;
  }
  say(`${briefing(plan)}.`);
  if (plan.aircraft && plan.aircraft !== profile.type) say(`Note: the plan is for a ${plan.aircraft}, you are in a ${profile.type}. Fuel and times will be off.`);
  const [dep, arr] = [plan.start ?? await findRunway(folder, plan.from, plan.depRunway.id), await findRunway(folder, plan.to, plan.arrRunway.id)];
  const ils = await findIls(folder, plan.to, plan.arrRunway.id);
  say(ils ? `Landing: ILS ${ils.ident} ${(ils.freq / 100).toFixed(2)}${ils.hasGlideslope ? '' : ', localizer only'}.` : `Runway ${arr.id} has no ILS. I will fly a 3 degree path by position.`);

  // ---- Look at the panel. Only the Zibo's own values are known; elsewhere there is no check.
  const looked = new Set(String(args.looked ?? '').split(',').map(x => x.trim()).filter(Boolean));
  const watch = profile.id === 'zibo738' ? await new Watch(xp).start() : null;
  const checkPlan = args.circuit || args.at ? null : { cruiseFt: plan.cruiseFt, to: plan.to, waypoints: plan.waypoints };
  if (!checkPlan) for (const id of ['flight altitude', 'landing altitude']) looked.add(id);   // a circuit has no cruise level to set
  const runCheck = async list => {
    await sleep(1500);   // first readings
    const bad = list(watch.state(), checkPlan).filter(i => { const pass = i.ok === true || looked.has(i.id); console.log(`  ${pass ? 'ok   ' : i.ok === false ? 'WRONG' : '?    '} ${i.id}: ${i.say}${i.fix && !pass ? `. ${i.fix}` : ''}`); return !pass; });
    if (bad.length) say(`Check not passed: ${bad.map(i => i.fix ?? i.say).join('; ')}.`);
    else (process.connected ? log : say)('Check passed.');   // the desk's "done" already says so
    return !bad.length;
  };
  if (args['gate-check'] || args['takeoff-check']) {
    if (!watch) throw new Error(`I have no such check for the ${profile.name}.`);
    const passed = await runCheck(args['gate-check'] ? pushCheck : takeoffCheck);
    xp.close(); setTimeout(() => process.exit(passed ? 0 : 1), 200); return;   // lets the last words out
  }

  // ---- Parked: put the plan into the aircraft.
  if (args.load) {
    say(`Route file ${writeFms(plan, folder)}`);
    const f = await loadFuelAndPayload(xp, plan);
    if (!f.ok) throw new Error(f.reason);
    say(`Fuel ${Math.round(f.fuelKg ?? 0)} kg, payload ${f.payloadKg ?? 'unchanged'} kg.${f.note ? ` ${f.note}.` : ''}`);
    const fmc = new Fmc(xp, profile.fmc);
    const r = await fmc.loadRoute(plan);
    r.steps.forEach(x => say(`FMC: ${x}.`));
    if (!r.ok) throw new Error(`The flight computer did not take the route: ${r.reason}. It shows:\n${r.screen.map(l => `  |${l}`).join('\n')}`);
    say(await fmc.setCruise(plan.cruiseFt) ? `FMC: cruise FL${Math.round(plan.cruiseFt / 100)}.` : 'FMC: I could not find the cruise level field; the copilot sets the altitude window itself.');
    say('Loaded. Compare the route on the map screen with the plan before we go.');
    xp.close(); return;
  }

  // ---- Hands on the aircraft, and only one pair of them
  const LOCK = join(dirname(SETTINGS_PATH), 'copilot.pid');
  if (!args.dry) {
    const other = Number(existsSync(LOCK) && readFileSync(LOCK, 'utf8'));
    if (other && other !== process.pid && alive(other)) throw new Error(`Another copilot is already flying (process ${other}).`);
    mkdirSync(dirname(LOCK), { recursive: true });
    writeFileSync(LOCK, String(process.pid));
    process.on('exit', () => { try { if (Number(readFileSync(LOCK, 'utf8')) === process.pid) rmSync(LOCK); } catch { /* gone already */ } });
  }
  const sys = new Systems(xp, profile, { say: m => log(`  ${m}`) });
  await sys.attach();
  await xp.lookup([...Object.values(W), QNH, ...(profile.courses ?? []), ...sys.groundDatarefs(), ...Object.values(profile.yokeAxes ?? {}), ...[profile.thrustLever, profile.reverseLever].filter(Boolean)]);
  await xp.subscribe([...Object.values(R), QNH]);
  for (let i = 0; i < 50 && !Object.values(R).every(n => xp.values.has(n)); i++) await sleep(100);
  const v = k => xp.values.get(R[k]);
  const set = o => xp.set(Object.entries(o).map(([k, x]) => [W[k], x]));
  const airborne = !v('ground');
  const restAgl = airborne ? Number(args.rest ?? 0.04) : v('agl');

  let queue = Promise.resolve();
  const press = cmd => { queue = queue.then(() => xp.command(cmd)).catch(e => say(e.message)); };
  const pressAll = list => { for (const c of [list].flat()) press(c); };
  let neutralUntil = 0, sent = {}, holding = false, flows = Promise.resolve();   // checklists run one after the other
  const crew = {
    say,
    press: mode => {
      const c = profile.autopilot[mode].command;
      if (mode === 'servos' && profile.engageNeutralMs) { neutralUntil = Date.now() + profile.engageNeutralMs; crew.hands(sent); queue = queue.then(() => sleep(profile.engageNeutralMs / 2)); }
      press(typeof c === 'function' ? c(n => sys.raw(n)) : c);
    },
    dial: (k, value) => {
      // the speed window may show Mach
      if (k === 'speed' && profile.machFlag && sys.raw(profile.machFlag) > 0) value = Math.round(ktsToMach(value, v('alt')) * 100) / 100;
      sys.holdDial(k, value);
    },
    hands: h => {
      sent = h;
      const still = Date.now() < neutralUntil;
      const w = { pitch: still ? 0 : h.pitch ?? 0, roll: still ? 0 : h.roll ?? 0, yaw: h.yaw ?? 0 };
      if (h.brake !== undefined) sys.brakes(h.brake);
      if (h.tiller !== undefined) sys.tiller(h.tiller);
      const first = !holding;
      holding = true;
      if (sys.yoke(w)) return;
      if (first) w.joy = 1;
      set(w);
    },
    release: () => { holding = false; sent = {}; if (!sys.yoke({ pitch: 0, roll: 0, yaw: 0 })) set({ pitch: 0, roll: 0, yaw: 0, joy: 0 }); },
    throttle: t => { set({ throttle: t }); if (profile.thrustLever) xp.set([[profile.thrustLever, t]]); },
    thrustManual: () => pressAll(profile.autopilot.at.off),
    flaps: label => sys.setFlaps(label).ok,
    gear: down => { sys.setSwitch('gear', down ? 1 : 0)?.catch(e => say(e.message)); },
    speedbrake: r => sys.setSwitch('speedbrake', r),
    checklist: name => { flows = flows.then(() => sys.runChecklist(name)).catch(e => say(e.message)); },
    baro: which => { const q = which === 'std' ? 29.92 : xp.values.get(QNH); set({ baro: q, baro2: q }); },
    tuneIls: i => {
      const variation = wrap(v('mpsi') - v('psi'));
      const course = i.courseMag ?? (bearingDeg(arr, arr.far) + variation + 360) % 360;
      set({ hsi: 0, nav1: i.freq, nav2: i.freq });
      xp.set(profile.courses ? profile.courses.map(n => [n, Math.round(course)]) : [[W.crs, course, 0], [W.crs, course, 1]]);
    },
    disconnect: () => { pressAll(profile.autopilot.servos.off); pressAll(profile.autopilot.at.off); sys.silenceWarning().catch(e => say(e.message)); },
    goAround: () => { press(profile.toga ?? 'sim/autopilot/take_off_go_around'); pressAll(profile.autopilot.at.off); },
    reverse: r => { set({ reverse: -r }); if (profile.reverseLever) xp.set([[profile.reverseLever, r]]); },
    stopped: () => { crew.reverse(0); flows = flows.then(() => sys.parkingBrake(true)).then(ok => say(ok ? 'Parking brake set.' : 'Please set the parking brake.')).catch(e => say(e.message)); },
    parked: () => { crew.throttle(0); crew.stopped(); if (profile.checklists.parking) crew.checklist('parking'); },
  };

  // Black box: one row per step in the takeoff, climb, approach, landing and taxi.
  let box = null;
  const record = (s, flight) => {
    if (!box) {
      const file = join(dirname(SETTINGS_PATH), `landing-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`);
      mkdirSync(dirname(file), { recursive: true });
      box = createWriteStream(file);
      box.write('t,phase,ra,ias,gs,vs,vsSmooth,pitch,pitchCmd,q,yokePitch,roll,yokeRoll,yaw,hdg,trk,throttle,n1,onGround,brake,wheelDeg,taxiOffM,taxiLeftM,taxiLimitKt,centreM,locDots,g,windKt,windDirMag,trim\n');
      log(`Recording the flight in ${file}`);
    }
    const f = (x, d = 2) => (typeof x === 'number' ? x.toFixed(d) : '');
    box.write([f(s.t), flight.phase, f(s.ra, 1), f(s.ias, 1), f(s.gs, 1), f(s.vs, 0), f(flight.vs, 0), f(s.pitch), f(flight.pitchCmd), f(s.q), f(sent.pitch, 3), f(s.roll), f(sent.roll, 3), f(sent.yaw, 3), f(s.hdg), f(s.trk), f(s.throttle), f(s.n1[0], 1), s.onGround ? 1 : 0, f(sent.brake), f(s.steerDeg, 1), f(flight.pilot?.last?.off, 1), f(flight.pilot?.last?.left, 0), f(flight.pilot?.last?.limit, 1), f(onLeg(arr, arr.far, s).right * 1852, 1), f(s.locDots), f(v('g')), f(v('wind'), 1), f(v('windDir'), 0), f(v('trim'), 4)].join(',') + '\n');
  };

  // Other aircraft on the ground that X-Plane knows about; the first one is us.
  // Aircraft the scenery only draws at the gates are not among them.
  const traffic = () => (v('tlat') ?? []).map((lat, i) => ({ lat, lon: v('tlon')?.[i], ground: v('twow')?.[i] })).filter((t, i) => i > 0 && t.lat && t.lon && t.ground);

  // Time flown under our control: it stands still while X-Plane is paused or frozen.
  let clock = 0, lastGs = null;
  const state = dt => {
    clock += dt;
    const gs = v('gs') / KT, psi = v('psi');
    const accel = lastGs === null || !dt ? 0 : (gs - lastGs) / dt; lastGs = gs;
    return {
      t: clock, lat: v('lat'), lon: v('lon'), alt: v('alt'), ra: Math.max(0, (v('agl') - restAgl) / FT),
      ias: v('ias'), gs, vs: v('vs'), accel, hdg: psi, trk: v('gs') > 5 ? (Math.atan2(v('vx'), -v('vz')) * 180 / Math.PI + 360) % 360 : psi,
      magvar: wrap(v('mpsi') - psi), pitch: v('theta'), roll: v('phi'), p: v('p'), q: v('q'), r: v('r'),
      onGround: !!v('ground'), massKg: v('mass'), traffic: traffic(), steerDeg: v('steer')?.[0], n1: v('n1').slice(0, profile.engines), throttle: v('thr'), gearDown: sys.switch('gear') === 1,
      locDots: v('loc'), gsDots: v('gsd'),
      ap: Object.fromEntries(Object.keys(profile.autopilot).map(k => [k, sys.apStatus(k)])),
    };
  };

  const nose = -(await xp.get('sim/aircraft/parts/acf_gear_znodef').catch(() => []))[0];   // metres ahead of our position
  const noseM = nose > 2 && nose < 40 ? nose : undefined;
  const taxiOnly = args['taxi-out'] || args['taxi-in'];
  const taxi = async () => new TaxiOut({ profile, airport: await findTaxi(folder, args['taxi-in'] ? plan.to : plan.from), dep: args['taxi-in'] ? arr : dep, crew, state: state(0),
    toStand: !!args['taxi-in'], stand: args.stand, noseM, maxKt: Number(args['taxi-kt']) || undefined });
  if (args.dry) {
    const t = await taxi();
    say(t.reason ? `No route: ${t.reason}.` : t.brief());
    if (!t.reason) for (const q of t.route.points) { const p = t.route.frame.ll(q); console.log(`  ${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`); }
    xp.close(); return;
  }

  let done = false, tick, resetTime = () => {};
  const finish = code => {
    if (done) return; done = true;
    clearInterval(tick);
    crew.release(); sys.brakes(0); sys.tiller(0); resetTime();
    setTimeout(() => { xp.close(); process.exit(code); }, 400);
  };
  let flying = null;   // set once the flight can take orders
  process.on('message', m => {
    if (!m?.do) return;
    const answer = r => tell({ id: m.id, ...r });
    if (m.do === 'mine') { answer({ ok: true, say: airborne || v('ias') > 60 ? 'Your controls. The autopilot stays as it is.' : 'Your controls.' }); log('Your controls.'); finish(0); return; }
    if (!flying) {
      if (m.do === 'stop') { answer({ ok: true, say: 'Stopped, we stay here.' }); sys.brakes(0.3); sys.parkingBrake(true).catch(() => {}).finally(() => finish(0)); return; }
      answer({ ok: false, say: 'I am still getting ready.' }); return;
    }
    if (!flying.order) {   // taxiing
      const taxiing = m.do === 'status' || m.do === 'stop';
      if (m.do === 'stop') { crew.throttle(0); flying.failed ??= 'Stopping here, as you asked.'; }
      answer({ ok: taxiing, say: m.do === 'stop' ? 'Stopping.' : m.do === 'status' ? `Taxiing at ${Math.round(v('gs') / KT)} knots.` : 'Not while we taxi.' }); return;
    }
    try { answer(flying.order(m.do, m.value === undefined ? undefined : Number(m.value), state(0))); } catch (e) { answer({ ok: false, say: `That did not work: ${e.message}` }); }
  });
  process.on('SIGINT', () => { say('Your controls. Autopilot left as it is.'); finish(0); });
  xp.listeners.add(e => { if (e.closed && !done) { console.error('X-Plane closed the connection.'); process.exit(1); } });

  const airport = args['no-taxi'] ? null : await findTaxi(folder, plan.to);
  const massKg = v('mass');
  const burn = plan.fuelKg.takeoff && plan.fuelKg.landing ? plan.fuelKg.takeoff - plan.fuelKg.landing : 0;
  const flight = taxiOnly ? await taxi() : new JetFlight({ profile, plan, dep, arr, arrElevFt: plan.waypoints.at(-1).elev, ils, crew, massKg, airport, stand: args.stand, taxiKt: Number(args['taxi-kt']) || undefined, noseM, landingMassKg: airborne ? massKg : massKg - burn });

  if (taxiOnly) {
    if (airborne || v('gs') > 0.3) throw new Error('This taxi starts standing still on the ground.');
    if (flight.reason) throw new Error(`I cannot taxi: ${flight.reason}.`);
    if (Math.min(...v('n1').slice(0, profile.engines)) < 15) throw new Error('Start both engines first, then run me again.');
    say(flight.brief());
    if (args['your-brake']) {
      const b = profile.parkBrake, set = () => sys.raw(b.read ?? b.valve) > 0.5;
      if (!b?.read && !b?.valve) throw new Error('I cannot read the parking brake of this aircraft.');
      if (!set()) throw new Error('Set the parking brake first; I go when you release it.');
      say('Ready. I start to taxi when you release the parking brake.');
      while (set() || v('paused')) await sleep(100);
    } else if (!await sys.parkingBrake(false)) throw new Error('The parking brake lever did not release.');
    say('Parking brake released. Ctrl+C gives you the controls.');
  }

  // the takeoff speeds the captain has in the flight computer
  const v3 = String(args.vspeeds ?? '').split('/').map(Number);
  if (args.vspeeds && !taxiOnly) {
    if (v3.length !== 3 || !v3.every(n => n > 90 && n < 200) || v3[0] > v3[1] || v3[1] > v3[2]) throw new Error('Give the takeoff speeds like this: --vspeeds 138/140/149');
    [flight.v1, flight.vr, flight.v2] = v3;
  }
  if (args['no-lnav']) { flight.lnav = 'failed'; say('I steer the route myself in heading mode.'); }
  if (!taxiOnly) set({ hsi: 0 });
  // A switched-off autothrottle ignores the speed button.
  if (lateWrites.length) xp.set(lateWrites);
  if (!airborne && await sys.cockpitLights()) say('Cockpit lights on.');
  if (!taxiOnly && profile.autopilot.at.arm && sys.apStatus('at') < 0) { await xp.command(profile.autopilot.at.arm); say('Autothrottle armed.'); }
  if (airborne) {
    if (args.practice && v('paused')) {
      if (Math.min(...v('n1').slice(0, profile.engines)) < 15) throw new Error('The engines are not running in the practice start. X-Plane is paused.');
      crew.throttle(0.5);   // the engines start at idle, and need seconds to spin up
      await xp.command('sim/operation/pause_toggle');
    }
    flight.resumeAt(state(0));
  }
  else if (!taxiOnly) {
    const off = distanceKm({ lat: v('lat'), lon: v('lon') }, dep);
    if (off > 0.6 || Math.abs(wrap(v('psi') - bearingDeg(dep, dep.far))) > 15) throw new Error(`Line up on runway ${dep.id} at ${plan.from} first (you are ${Math.round(off * 1000)} m from its threshold).`);
    if (Math.min(...v('n1').slice(0, profile.engines)) < 15) throw new Error('Start both engines first, then run me again.');
    await sys.disconnect();
    crew.baro('qnh');
    await sys.runChecklist('before takeoff');
    if (!sys.setFlaps(profile.takeoff.flaps).ok) throw new Error('Flaps did not set.');
    await xp.command('sim/flight_controls/pitch_trim_takeoff');
    await sys.engage('fd');
    await xp.command('sim/autopilot/fdir_command_bars_on');
    await sleep(3000);
    say(`Trim set for takeoff (${(await xp.get('sim/cockpit2/controls/elevator_trim')).toFixed(2)}), flight director showing.`);
    crew.dial('altitude', plan.cruiseFt); crew.dial('speed', flight.v2); crew.dial('heading', Math.round(v('mpsi')) % 360);
    say(`Weight ${Math.round(massKg / 100) / 10} t: V1 ${flight.v1}, rotate ${flight.vr}, V2 ${flight.v2}, approach ${flight.vapp}. Flaps ${profile.takeoff.flaps}.`);
    if (watch && !await runCheck(takeoffCheck)) throw new Error('I am not taking off like this. Put it right, or name what you have looked at with --looked, then run me again.');
    const wait = Number(args.wait ?? 20);
    say(`Takeoff in ${wait} seconds. Ctrl+C gives you the controls.`);
    await sleep(wait * 1000);
    if (done) return;
    sys.brakes(0);
    if (!await sys.parkingBrake(false)) throw new Error('The parking brake lever did not release, so I am not taking off.');
    say('Parking brake released.');
  }

  // X-Plane sends new readings about ten times a second. Think once per reading,
  // and between readings just keep holding the controls.
  // X-Plane can freeze for half a minute while it loads scenery. Its own running
  // clock changes in every reading, so silence means that it stands still: then
  // change nothing, or the controls would wind up on old readings.
  const SPEED = 'sim/time/sim_speed', fast = Math.min(4, Number(args['cruise-x']) || 1);
  if (fast > 1) await xp.subscribe([SPEED]);
  const cabin = watch && !taxiOnly ? new CabinGuard({ say }) : null, tank = watch && !taxiOnly ? new CentreTankGuard({ say }) : null;
  const time = new TimeKeeper({ say, fast: taxiOnly ? 1 : fast, set: x => xp.set([[SPEED, x]]) });
  resetTime = () => { if (time.ours) xp.set([[SPEED, 1]]); };
  let quietSince = 0;
  const guard = s => {
    const w = watch?.state();
    if (cabin && ['climb', 'cruise', 'approach'].includes(flight.phase) && !s.onGround) {
      const act = cabin.step(s.t, w, plan.waypoints[flight.phase === 'climb' ? 0 : plan.waypoints.length - 1].elev);
      if (act) flight.hold(act === 'hold' ? HOLD_FT : null, s, true);
      tank.step(s.t, w.centreFuelKg);
    }
    if (fast === 1 || !flight.distanceToGo) return;
    const calm = flight.phase === 'cruise' && s.ap.servos > 0 && Math.abs(s.alt - flight.cruiseFt) < 200 && Math.abs(s.roll) < 28
      && (!cabin || (cabin.ok === true && !cabin.holding)) && !tank?.failing && s.t - quietSince > 120;
    time.step({ t: s.t, rate: xp.values.get(SPEED) ?? 1, calm, toDescentMin: flight.toDescent(s) / Math.max(s.gs, 100) * 60 });
  };
  flying = flight;
  let told = null;
  let last = Date.now(), lastLog = 0, fresh = true, heard = Date.now(), frozen = false;
  xp.listeners.add(e => { if (e.update) { fresh = true; heard = Date.now(); } });
  tick = setInterval(() => {
    const now = Date.now();
    if (done) return;
    if (v('paused')) { last = now; return; }
    if (now - heard > 700) {
      if (!frozen && now - heard > 3000) { frozen = true; say('X-Plane stands still. I hold everything as it is.'); }
      last = now; return;
    }
    if (frozen) { frozen = false; quietSince = clock; say('X-Plane runs again.'); }
    if (now - last < 30 || (!fresh && now - last < 250)) { if (holding) crew.hands(sent); return; }
    // at 2x, twice as much flight goes by between two readings
    const dt = Math.min(0.25, (now - last) / 1000) * (fast > 1 ? Math.max(1, xp.values.get(SPEED) ?? 1) : 1);
    last = now; fresh = false;
    const s = state(dt);
    if (told !== flight.phase) { told = flight.phase; tell({ event: 'state', flying: !s.onGround, phase: told }); }
    try { flight.step(s, dt); if (!taxiOnly) guard(s); } catch (e) { console.error(e); say('Something went wrong on my side. Your controls.'); finish(1); return; }
    if (['takeoff', 'initial', 'climb', 'landing', 'rollout', 'taxi'].includes(flight.phase) && s.ra < 6000 || flight.phase === 'approach' && s.ra < 4000) record(s, flight);
    if (now - lastLog > 10000) {
      lastLog = now;
      const on = Object.entries(s.ap).filter(([, x]) => x > 0).map(([k, x]) => k.toUpperCase() + (x === 1 && k !== 'at' ? '*' : '')).join(' ');
      log(`${flight.phase.padEnd(8)} ${on || 'hands'} | alt ${Math.round(s.alt)} ${(profile.modeNumbers ?? []).map(n => [sys.raw(n)].flat()[0]).join(',')} ias ${Math.round(s.ias)}/${Math.round(flight.spd ?? 0)}${profile.dialShows ? ` (window ${Math.round(sys.dialShows('speed'))})` : ''} vs ${Math.round(s.vs)}${s.ap.vs > 0 ? `/${Math.round(sys.dialShows('vs'))}` : ''} thr ${s.throttle.toFixed(2)} | ${flight.phase === 'taxi' ? `gs ${s.gs.toFixed(0)}, ${Math.round(flight.pilot.path.at(-1).s - flight.pilot.path[flight.pilot.i].s)} m to ${flight.route.stand.name}` : `${flight.legs[flight.leg].ident} ${flight.distanceToGo(s).toFixed(1)} nm`}`);
    }
    if (flight.phase === 'done') { clearInterval(tick); setTimeout(() => flows.then(() => finish(0)), 6000); }
  }, 50);
}

if (args.serve) serve().then(() => console.log('Waiting for orders.'), e => { console.error(e.message); process.exit(1); });
else main().catch(e => { say(e.message); setTimeout(() => process.exit(1), 200); });
