// Parked test for an aircraft the copilot has not flown yet. It moves each
// control a little, reads back whether the aircraft answered, and puts it back.
// Several ways to move a lever are tried where add-ons are known to differ.
import { Systems } from './systems.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const C2 = 'sim/cockpit2/', M2 = 'sim/flightmodel2/', JOY = 'sim/operation/override/override_joystick';
const first = v => (Array.isArray(v) ? v[0] : v);
const show = v => (typeof v === 'number' ? Number(v.toFixed(3)) : v);

export async function selfTest(xp, profile, { say = console.log } = {}) {
  const get = async n => first(await xp.get(n).catch(() => undefined));
  const write = async w => { await xp.lookup(w.map(x => x[0])); xp.set(w); };
  const results = [];
  // Holds a value for a while, repeating it as the flight loop does.
  // Stops at once if the aircraft starts to roll.
  const hold = async (w, ms) => {
    for (let t = 0; t < ms; t += 50) {
      await write(w); await sleep(50);
      if (t % 500 === 0 && await get('sim/flightmodel/position/groundspeed') > 0.7) throw new Error('the aircraft started to roll, so I let go');
    }
  };
  let undo = [];
  const stop = () => { xp.set([...undo, ...(xp.ids.has(JOY) ? [[JOY, 0]] : [])]); say('Stopped. Controls let go, parking brake as it was.'); setTimeout(() => process.exit(1), 300); };
  process.once('SIGINT', stop);
  const move = async (name, w, back, reading, ms = 1200) => {
    undo = back;
    try {
      const before = await get(reading); await hold(w, ms); const after = await get(reading);
      const ok = typeof after === 'number' && Math.abs(after - before) > 0.01;
      results.push({ name, ok }); say(`${ok ? 'OK  ' : 'NO  '} ${name}: ${reading.split('/').at(-1)} ${show(before)} to ${show(after)}`);
      return ok;
    } catch (e) { results.push({ name, ok: false }); say(`NO   ${name}: ${e.message}`); return false; } finally { await write(back).catch(() => {}); await sleep(400); }
  };

  if (!await get('sim/flightmodel/failures/onground_any') || await get('sim/flightmodel/position/groundspeed') > 0.5) throw new Error('The self test needs the aircraft parked on the ground.');
  const sys = new Systems(xp, profile, { say: () => {} });
  await sys.attach(); await sleep(500);
  say(`${profile.name} self test.`);
  if (!await sys.parkingBrake(true)) { say('NO   parking brake: it does not read set. Stopping here, because the next tests use thrust.'); return results; }
  say('OK   parking brake set');

  const own = profile.yokeAxes, Y = 'sim/joystick/yoke_';
  const axis = { pitch: own?.pitch ?? `${Y}pitch_ratio`, roll: own?.roll ?? `${Y}roll_ratio`, yaw: own?.yaw ?? `${Y}heading_ratio` };
  if (!own) await write([[JOY, 1]]);
  await move('yoke pitch', [[axis.pitch, 0.5]], [[axis.pitch, 0]], `${C2}controls/total_pitch_ratio`);
  await move('yoke roll', [[axis.roll, 0.5]], [[axis.roll, 0]], `${C2}controls/total_roll_ratio`);
  const wheel = `${M2}gear/tire_steer_command_deg`;
  await move('nosewheel by pedals', [[axis.yaw, 0.4]], [[axis.yaw, 0]], wheel);
  if (profile.tiller) await move('nosewheel by tiller', [[profile.tiller, 0.4]], [[profile.tiller, 0]], wheel);
  if (!own) await write([[JOY, 0]]);

  const pedals = sys.groundDatarefs().slice(0, 2);
  await move('brake pedals (levers only, not the brakes themselves)', pedals.map(n => [n, 0.6]), pedals.map(n => [n, 0]), `${C2}controls/left_brake_ratio`, 600);
  const flap0 = await get(sys.flapHandle);
  await move('flap lever', [[sys.flapHandle, profile.flaps[Object.keys(profile.flaps)[1]]]], [[sys.flapHandle, flap0]], `${C2}controls/flap_handle_deploy_ratio`, 5000);
  const sb = profile.switches.speedbrake;
  sys.setSwitch('speedbrake', -0.5); await sleep(700);
  say(`${sys.switch('speedbrake') === -0.5 ? 'OK  ' : 'NO  '} speedbrake armed: lever ${show(sys.raw(sb.dataref))}`);
  sys.setSwitch('speedbrake', 0); await sleep(700);

  const n1 = await get(`${C2}engine/indicators/N1_percent`), N1 = `${C2}engine/indicators/N1_percent`;
  if (n1 > 15) {
    const T = `${C2}engine/actuators/throttle_ratio_all`, REV = `${C2}engine/actuators/throttle_jet_rev_ratio_all`;
    await move('thrust, X-Plane lever', [[T, 0.2]], [[T, 0]], N1, 4000);
    await sleep(3000);
    if (profile.thrustLever) { await move('thrust, its own lever', [[profile.thrustLever, 0.2]], [[profile.thrustLever, 0]], N1, 4000); await sleep(3000); }
    const open = `${M2}engines/thrust_reverser_deploy_ratio`;
    await move('reversers, X-Plane lever', [[REV, -0.2]], [[REV, 0]], open, 3000);
    await sleep(2000);
    if (profile.reverseLever) await move('reversers, its own lever', [[profile.reverseLever, 0.2]], [[profile.reverseLever, 0]], open, 3000);
  } else say(`--   thrust and reversers skipped: engines are not running (N1 ${show(n1)})`);

  for (const [k, value] of [['heading', 123], ['altitude', 7000], ['speed', 170], ['vs', -700]]) {
    const was = sys.dialShows(k);
    if (k === 'vs') { say('--   V/S dial skipped: it only works with V/S engaged'); continue; }
    sys.setDial(k, value); await sleep(700);
    const now = sys.dialShows(k);
    say(`${Math.abs(now - value) < 1 ? 'OK  ' : 'NO  '} ${k} dial: ${show(was)} to ${show(now)}`);
    if (was !== undefined) sys.setDial(k, was);
  }
  const modes = () => JSON.stringify(Object.fromEntries(Object.keys(profile.autopilot).map(k => [k, sys.apStatus(k)])));
  say(`     modes now ${modes()}`);
  const fdWas = sys.apStatus('fd') > 0;
  await sys.engage('fd'); await sleep(700);
  say(`${sys.apStatus('fd') > 0 ? 'OK  ' : 'NO  '} flight director`);
  await xp.command(profile.autopilot.hdg.command); await sleep(700);
  say(`${sys.apStatus('hdg') > 0 ? 'OK  ' : 'NO  '} heading mode button. Modes ${modes()}. Numbers ${(profile.modeNumbers ?? []).map(n => [sys.raw(n)].flat()[0]).join(', ')}`);
  if (sys.apStatus('hdg') > 0) await xp.command(profile.autopilot.hdg.command);
  if (!fdWas && sys.apStatus('fd') > 0) await xp.command(profile.autopilot.fd.command);
  process.off('SIGINT', stop);
  await sleep(300);
  say(`Self test done: ${results.filter(r => r.ok).length} of ${results.length} controls answered. Parking brake is set.`);
  return results;
}

// Lined up on an empty runway: a slow roll that proves steering and brakes.
export async function rollTest(xp, profile, { say = console.log } = {}) {
  const P = 'sim/flightmodel/position/', T = `${C2}engine/actuators/throttle_ratio_all`, KT = 0.514444;
  const READ = [`${P}groundspeed`, `${P}true_psi`, `${P}R`, 'sim/flightmodel/failures/onground_any', `${M2}gear/tire_steer_command_deg`, `${C2}controls/left_brake_ratio`];
  const sys = new Systems(xp, profile, { say: () => {} });
  await sys.attach();
  await xp.lookup([T, ...sys.groundDatarefs(), ...(profile.thrustLever ? [profile.thrustLever] : [])]);
  await xp.subscribe(READ); await sleep(500);
  const v = n => first(xp.values.get(n)), gs = () => v(READ[0]) / KT;
  if (!v(READ[3]) || gs() > 0.5) throw new Error('The roll test starts parked on the runway.');
  const thrust = t => xp.set([[T, t], ...(profile.thrustLever ? [[profile.thrustLever, t]] : [])]);
  let pedal = 0.02;
  const halt = async () => {
    thrust(0); sys.tiller(0);
    for (let i = 0; i < 600 && gs() > 0.2; i++) { pedal = Math.min(0.5, pedal + 0.004); sys.brakes(pedal); await sleep(50); }
    await sleep(1000);
    const held = await sys.parkingBrake(true); sys.brakes(0);
    return held;
  };
  let stopped = false;
  const stop = async () => { stopped = true; await halt(); say('Stopped, parking brake set.'); process.exit(1); };
  process.once('SIGINT', stop);
  // Repeats `each` every 50 ms until `until` is true; false when time ran out.
  const loop = async (seconds, each, until = () => false) => {
    for (let t = 0; t < seconds * 20 && !stopped; t++) {
      if (gs() > 15) throw new Error('faster than 15 knots');
      each(t / 20); if (until()) return true;
      await sleep(50);
    }
    return false;
  };
  try {
    if (!await sys.parkingBrake(false)) throw new Error('the parking brake did not release');
    const rolling = await loop(30, t => thrust(Math.min(0.35, 0.12 + t * 0.012)), () => gs() > 4.5);
    thrust(0);
    say(`${rolling ? 'OK  ' : 'NO  '} rolling: ${gs().toFixed(1)} kt`);
    if (!rolling) return;
    for (const r of [0.08, -0.08]) {
      const h0 = v(READ[1]);
      await loop(2, () => sys.tiller(r));
      const turned = ((v(READ[1]) - h0 + 540) % 360) - 180;
      say(`${turned * r > 0 && Math.abs(turned) > 0.5 ? 'OK  ' : 'NO  '} tiller ${r}: wheel ${show(v(READ[4]))} deg, turned ${turned.toFixed(1)} deg at ${gs().toFixed(1)} kt`);
    }
    sys.tiller(0);
    const from = gs(), t0 = Date.now();
    const done = await loop(15, () => { pedal = Math.min(0.3, pedal + 0.002); sys.brakes(pedal); }, () => gs() < 0.3);
    say(`${done ? 'OK  ' : 'NO  '} brakes squeezed to ${pedal.toFixed(2)} (pedal reads ${show(v(READ[5]))}): ${from.toFixed(1)} to ${gs().toFixed(1)} kt in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  } catch (e) { say(`NO   roll test stopped: ${e.message}`); } finally {
    process.off('SIGINT', stop);
    say(`${await halt() ? 'OK  ' : 'NO  '} parking brake set, ${gs().toFixed(1)} kt.`);
  }
}
