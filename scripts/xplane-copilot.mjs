#!/usr/bin/env node
// The copilot flies a SimBrief plan in the G1000 Cessna 172, the way a crew would:
// checklists and callouts, a hand-flown takeoff, the autopilot (heading bug
// steering along the route, NAV on the Garmin once it has sequenced, VS and ALT)
// for the climb, cruise and descent, then the autopilot off for a hand-flown
// final, flare and rollout. Start it with the aircraft on the departure runway,
// engine running.
//
//   node scripts/xplane-copilot.mjs [--xplane http://127.0.0.1:8086] [--wait 10]
//
// Ctrl+C at any time hands the controls back: yoke released, autopilot left as is.
import { XPlaneClient } from '../src/bridge/xplane/webapi.js';
import { profileFor, decodeBytes } from '../src/bridge/xplane/aircraft.js';
import { Systems } from '../src/bridge/xplane/systems.js';
import { findRunway } from '../src/bridge/xplane/aptdat.js';
import { loadSettings } from '../src/crew/settings.js';
import { fetchLatestOfp, ofpToPlan, briefing } from '../src/crew/simbrief.js';
import { distanceKm, bearingDeg } from '../src/world/geo.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]);
  return acc;
}, []));
const settings = loadSettings();
const XP = args.xplane || `http://${settings.xplane.host}:${settings.xplane.port}`;
const FT = 0.3048, KT = 0.514444;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wrap = d => ((d + 540) % 360) - 180;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = m => console.log(`[${new Date().toLocaleTimeString()}] ${m}`);

// Point `km` from `p` on true bearing `brg`.
function offset(p, brg, km) {
  const R = 6371, d = km / R, b = brg * Math.PI / 180, la = p.lat * Math.PI / 180, lo = p.lon * Math.PI / 180;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: la2 * 180 / Math.PI, lon: lo2 * 180 / Math.PI };
}
// Cross-track (km, + right) and along-track (km) of p on the leg a->b.
function legGeometry(a, b, p) {
  const kx = 111.32 * Math.cos(a.lat * Math.PI / 180), ky = 110.574;
  const bx = (b.lon - a.lon) * kx, by = (b.lat - a.lat) * ky, px = (p.lon - a.lon) * kx, py = (p.lat - a.lat) * ky;
  const len = Math.hypot(bx, by) || 1e-9;
  return { along: (px * bx + py * by) / len, xtk: (px * by - py * bx) / len, len, course: bearingDeg(a, b) };
}
function pid(kp, ki, kd, lo = -1, hi = 1) {
  let i = 0;
  return {
    step(err, rate, dt) {
      const out = kp * err + i - kd * rate;
      if ((out > lo && out < hi) || Math.sign(err) !== Math.sign(i)) i = clamp(i + ki * err * dt, lo, hi);
      return clamp(kp * err + i - kd * rate, lo, hi);
    },
    reset(v = 0) { i = v; },
  };
}

const P = 'sim/flightmodel/position/';
const R = {
  lat: `${P}latitude`, lon: `${P}longitude`, elev: `${P}elevation`, agl: `${P}y_agl`,
  psi: `${P}true_psi`, mpsi: `${P}mag_psi`, theta: `${P}true_theta`, phi: `${P}true_phi`,
  p: `${P}P`, q: `${P}Q`, r: `${P}R`, ias: `${P}indicated_airspeed`, vs: `${P}vh_ind_fpm`, gs: `${P}groundspeed`,
  vx: `${P}local_vx`, vz: `${P}local_vz`,
  ground: 'sim/flightmodel/failures/onground_any', paused: 'sim/time/paused',
  rpm: 'sim/cockpit2/engine/indicators/engine_speed_rpm',
  gpsId: 'sim/cockpit2/radios/indicators/gps_nav_id',
};
const W = {
  joy: 'sim/operation/override/override_joystick',
  pitch: 'sim/joystick/yoke_pitch_ratio', roll: 'sim/joystick/yoke_roll_ratio', yaw: 'sim/joystick/yoke_heading_ratio',
  throttle: 'sim/cockpit2/engine/actuators/throttle_ratio_all',
  lbrake: 'sim/cockpit2/controls/left_brake_ratio', rbrake: 'sim/cockpit2/controls/right_brake_ratio',
  hsi: 'sim/cockpit2/radios/actuators/HSI_source_select_pilot',
};

async function main() {
  // ---- Brief: the plan, both runways from X-Plane's own airport data.
  const plan = ofpToPlan(await fetchLatestOfp(settings.simbrief));
  if (!plan.depRunway || !plan.arrRunway) throw new Error('The SimBrief plan needs a departure and an arrival runway.');
  const folder = settings.xplane.folder;
  const dep = await findRunway(folder, plan.from, plan.depRunway.id);
  const arr = await findRunway(folder, plan.to, plan.arrRunway.id);
  const depCourse = bearingDeg(dep, dep.far), arrCourse = bearingDeg(arr, arr.far);
  const td = offset(arr, arrCourse, 0.3 + arr.displacedM / 1000);          // aim point, 300 m past the threshold
  const faf = offset(arr, arrCourse + 180, 8);                              // 8 km final
  const arrElev = plan.waypoints.at(-1).elev;
  const cruiseFt = plan.cruiseFt || 4000;
  const enroute = plan.waypoints.slice(1, -1);
  const legs = [dep, ...enroute, faf, td];
  say(`Copilot: ${briefing(plan)}.`);
  say(`Departure runway ${dep.id} course ${Math.round(depCourse)} true, arrival runway ${arr.id} course ${Math.round(arrCourse)} true, final from 8 km.`);

  // ---- Sim and aircraft.
  const xp = new XPlaneClient(XP);
  await xp.connect();
  const profile = profileFor(decodeBytes(await xp.get('sim/aircraft/view/acf_relative_path')));
  if (profile?.id !== 'c172-g1000') throw new Error(`Load the Cessna 172 SP G1000 first (found ${profile?.name ?? 'another aircraft'}).`);
  const sys = new Systems(xp, profile);
  await sys.attach();
  await xp.lookup(Object.values(W));
  await xp.subscribe(Object.values(R));
  const v = k => { const x = xp.values.get(R[k]); return Array.isArray(x) ? x[0] : x; };
  for (let i = 0; i < 50 && !Object.values(R).every(n => xp.values.has(n)); i++) await sleep(100);
  const set = obj => xp.set(Object.entries(obj).map(([k, val]) => [W[k], val]));

  const pos0 = { lat: v('lat'), lon: v('lon') };
  // Airborne at start = resuming a saved flight: take over on the autopilot where we are.
  const resume = !v('ground');
  if (resume && distanceKm(pos0, td) < 7) throw new Error('Too close to the runway to take over; please land this one by hand.');
  if (!resume && (distanceKm(pos0, dep) > 0.5 || Math.abs(wrap(v('psi') - depCourse)) > 20)) {
    throw new Error(`Line up on runway ${dep.id} at ${plan.from} first (you are ${Math.round(distanceKm(pos0, dep) * 1000)} m from its threshold, heading ${Math.round(v('psi'))} true).`);
  }
  if (!(v('rpm') > 300)) throw new Error('Start the engine first, then run me again.');

  let done = false;
  const finish = code => {
    if (done) return; done = true;
    set({ joy: 0, lbrake: 0, rbrake: 0 });
    setTimeout(() => { xp.close(); process.exit(code); }, 400);
  };
  process.on('SIGINT', () => { say('Your controls. Yoke released, autopilot left as it is.'); finish(0); });

  // ---- Before takeoff.
  const restAgl = !resume && v('agl') > 0.3 && v('agl') < 4 ? v('agl') : 1.0;
  if (!resume) {
  await sys.disconnect();
  await sys.runChecklist('before takeoff');
  set({ hsi: 2 });
  say('CDI on GPS.');
  const magvar = wrap(v('mpsi') - v('psi'));
  sys.setDial('altitude', cruiseFt);
  sys.setDial('heading', (depCourse + magvar + 360) % 360);
  sys.setDial('vs', 500);
  say(`Altitude preselect ${cruiseFt}, heading bug runway heading, vertical speed 500.`);
  const wait = Number(args.wait ?? 10);
  say(`Takeoff in ${wait} seconds. Ctrl+C or tell me to stop gives you the controls.`);
  await sleep(wait * 1000);

  set({ joy: 1, pitch: 0, roll: 0, yaw: 0, throttle: 0, lbrake: 0, rbrake: 0 });
  sys.setSwitch('parkingBrake', 0);
  say(`Runway ${dep.id}, full power. Airspeed alive.`);
  }

  // ---- Flying.
  const pitchPid = pid(0.05, 0.02, 0.015), rollPid = pid(0.035, 0.005, 0.01), powerPid = pid(0.04, 0.01, 0, 0, 1);
  const vsf = { v: 0, alt: 0, t: 0 };
  const called = new Set();
  const once = (k, msg, fn) => { if (!called.has(k)) { called.add(k); if (msg) say(msg); fn?.(); } };
  let phase = 'takeoff', leg = 1, lateralMode = 'hdg', last = Date.now(), lastLog = 0, lastAp = 0, tdVs = null, stoppedAt = 0, flaps = '0';
  let apOn = false, busy = false;
  const setFlaps = label => { if (flaps !== label && sys.setFlaps(label).ok) { flaps = label; say(`Flaps ${label}.`); } };

  // Desired ground track along the legs (60 deg intercept per km off track, max 30).
  function routeTrack(pos) {
    while (leg < legs.length - 1 && legGeometry(legs[leg - 1], legs[leg], pos).along > legGeometry(legs[leg - 1], legs[leg], pos).len - 0.5) {
      leg++;
      say(`Next waypoint ${legs[leg] === faf ? `8 km final runway ${arr.id}` : legs[leg] === td ? `runway ${arr.id}` : legs[leg].ident}.`);
    }
    const g = legGeometry(legs[leg - 1], legs[leg], pos);
    const onFinal = legs[leg] === td;
    return { track: (g.course + (onFinal ? clamp(-g.xtk * 400, -15, 15) : clamp(-g.xtk * 60, -30, 30)) + 360) % 360, g, onFinal };
  }
  // 3 degree path down to the aim point, never above cruise.
  const pathFt = pos => Math.min(cruiseFt, arrElev + 50 + distanceKm(pos, td) * 172);

  async function engageAutopilot() {
    busy = true;
    try {
      set({ joy: 0 });
      await sys.engage('servos'); await sleep(400);
      await sys.engage('hdg'); await sleep(300);
      await sys.engage('vs'); await sleep(300);
      sys.setDial('vs', 500);
      apOn = sys.apStatus('servos') > 0;
      if (apOn) say('Autopilot on: heading and vertical speed 500, altitude armed.');
      else { set({ joy: 1 }); say('Autopilot did not engage, I keep hand-flying.'); }
    } finally { busy = false; }
  }
  async function disconnectAutopilot(msg) {
    busy = true;
    try { set({ joy: 1 }); await sys.disconnect(); apOn = false; say(msg); } finally { busy = false; }
  }

  if (resume) {
    // Pick the leg we are on: the first one we have not passed yet.
    while (leg < legs.length - 1 && legGeometry(legs[leg - 1], legs[leg], pos0).along > legGeometry(legs[leg - 1], legs[leg], pos0).len - 0.5) leg++;
    const alt0 = v('elev') / FT;
    phase = pathFt(pos0) < cruiseFt - 50 ? 'approach' : alt0 < cruiseFt - 50 ? 'climb' : 'cruise';
    set({ hsi: 2 });
    sys.setDial('altitude', phase === 'approach' ? Math.round((arrElev + 400) / 100) * 100 : cruiseFt);
    sys.setDial('heading', (v('mpsi') + 360) % 360);
    say(`Resuming AFK at ${Math.round(alt0)} ft, ${(distanceKm(pos0, td) * 0.54).toFixed(1)} nm to go, next ${legs[leg] === faf ? 'final' : legs[leg].ident}. Phase: ${phase}.`);
    powerPid.reset(0.75);
    if (sys.apStatus('servos') > 0) { apOn = true; set({ joy: 0 }); await sys.engage('hdg'); await sys.engage('vs'); say('Autopilot already on, I have it: heading and vertical speed.'); }
    else await engageAutopilot();
    if (phase === 'cruise' && apOn) await sys.engage('alt');
  }

  const tick = setInterval(async () => {
    if (done || busy || v('paused')) return;
    const now = Date.now(), dt = Math.min(0.2, (now - last) / 1000); last = now;
    const pos = { lat: v('lat'), lon: v('lon') };
    const agl = (v('agl') - restAgl) / FT, ias = v('ias'), theta = v('theta'), phi = v('phi'), psi = v('psi');
    const altFt = v('elev') / FT, onGround = !!v('ground');
    const trk = v('gs') > 15 ? (Math.atan2(v('vx'), -v('vz')) * 180 / Math.PI + 360) % 360 : psi;
    if (vsf.t) { const raw = (altFt - vsf.alt) / Math.max(0.02, (now - vsf.t) / 1000) * 60; vsf.v += (raw - vsf.v) * Math.min(1, dt / 0.5); }
    vsf.alt = altFt; vsf.t = now;
    const vsS = vsf.v, toTd = distanceKm(pos, td);
    const out = {};

    // Hands: hold a track and a vertical speed with the yoke.
    const handFly = (track, vsTarget, pitchBase = 2) => {
      out.roll = rollPid.step(clamp(wrap(track - trk) * 1.5, -22, 22) - phi, v('p'), dt);
      out.yaw = clamp(phi * 0.004, -0.2, 0.2);
      out.pitch = pitchPid.step(clamp(pitchBase + (vsTarget - vsS) * 0.006, -5, 10) - theta, v('q'), dt);
    };
    // Autopilot: heading bug on the track (wind drift corrected), VS dial; two updates a second.
    const apFly = (track, vsTarget) => {
      if (now - lastAp < 500) return;
      lastAp = now;
      if (lateralMode === 'hdg') sys.setDial('heading', (track + wrap(psi - trk) + wrap(v('mpsi') - psi) + 720) % 360);
      if (vsTarget !== null && sys.apStatus('vs') > 0) sys.setDial('vs', Math.round(clamp(vsTarget, -900, 700) / 50) * 50);
    };

    if (phase === 'takeoff') {
      const g = legGeometry(dep, dep.far, pos);
      const herr = wrap(depCourse - clamp(g.xtk * 1000 * 0.6, -8, 8) - psi);
      out.throttle = 1;
      out.yaw = clamp(herr * 0.08 - v('r') * 0.05, -1, 1);
      out.roll = clamp(-phi * 0.03, -0.3, 0.3);
      if (ias < profile.speeds.rotate) out.pitch = -0.05;
      else { once('rotate', `Rotate, ${Math.round(ias)} knots.`); out.pitch = pitchPid.step(10 - theta, v('q'), dt); }
      if (!onGround && agl > 50) { phase = 'initial'; pitchPid.reset(out.pitch); say('Positive rate.'); }
    } else if (phase === 'initial') {
      out.throttle = 1;
      const track = agl < 400 ? depCourse : routeTrack(pos).track;
      out.roll = rollPid.step(clamp(wrap(track - trk) * 1.5, -15, 15) - phi, v('p'), dt);
      out.yaw = clamp(phi * 0.004, -0.2, 0.2);
      out.pitch = pitchPid.step(clamp(7 + (ias - profile.speeds.vy) * 0.5, 0, 12) - theta, v('q'), dt);
      if (agl > 800) {
        phase = 'climb';
        sys.runChecklist('after takeoff').catch(() => {});
        set({ throttle: 1 });
        engageAutopilot();
        return;
      }
    } else if (phase === 'climb' || phase === 'cruise' || phase === 'approach') {
      const rt = routeTrack(pos);
      // Hand the lateral steering to the Garmin once it shows the same next waypoint we fly to.
      const gpsId = decodeBytes(v('gpsId'));
      if (apOn && lateralMode === 'hdg' && phase !== 'approach' && gpsId && gpsId === legs[leg].ident && gpsId !== plan.from) {
        lateralMode = 'nav';
        sys.engage('nav').then(p => p !== false && say(`NAV: the G1000 has the route, next ${gpsId}.`));
      }
      if (apOn && lateralMode === 'nav' && (phase === 'approach' || Math.abs(wrap(rt.track - trk)) > 45)) {
        lateralMode = 'hdg';
        sys.engage('hdg').then(() => say(phase === 'approach' ? `Heading mode, I'll steer us onto final runway ${arr.id}.` : 'The GPS course looks wrong, back to heading mode.'));
      }
      let vsTarget;
      if (phase === 'climb') {
        out.throttle = 1;
        vsTarget = 500;
        if (altFt > cruiseFt - 50) {
          phase = 'cruise'; powerPid.reset(0.75);
          if (apOn && sys.apStatus('alt') <= 0) sys.engage('alt');
          say(`Level ${cruiseFt}. Cruise power.`);
          sys.runChecklist('cruise').catch(() => {});
        }
      }
      if (phase === 'cruise') {
        out.throttle = powerPid.step((profile.speeds.cruise - 5 - ias) / 10, 0, dt);
        vsTarget = clamp((cruiseFt - altFt) * 1.5, -500, 500);
        if (pathFt(pos) < cruiseFt - 50) {
          phase = 'approach';
          sys.setDial('altitude', Math.round((arrElev + 400) / 100) * 100);
          if (apOn) { sys.engage('vs'); }
          say(`Top of descent, ${Math.round(toTd * 0.54)} nm to go. Down on a 3 degree path.`);
          sys.runChecklist('descent').catch(() => {});
        }
      }
      if (phase === 'approach') {
        const altErr = pathFt(pos) - altFt;
        vsTarget = clamp(-(v('gs') / KT) * 101.27 * Math.tan(3 * Math.PI / 180) + altErr * 1.5, -800, 300);
        const speed = toTd < 6 ? profile.speeds.approach : toTd < 12 ? 80 : 95;
        out.throttle = powerPid.step((speed - ias) / 10 + (altErr > 100 ? 0.2 : 0), 0, dt);
        if (ias < 85 && toTd < 12) setFlaps('10');
        if (toTd < 12) once('before landing', null, () => sys.runChecklist('before landing').catch(() => {}));
        if (toTd < 6.5 && rt.onFinal) {
          phase = 'final';
          pitchPid.reset(0); rollPid.reset(0); powerPid.reset(out.throttle);
          disconnectAutopilot(`Autopilot off, I have the aircraft. Final runway ${arr.id}, ${Math.round(altFt - arrElev)} feet above the field.`);
          return;
        }
      }
      if (apOn) apFly(rt.track, vsTarget);
      else handFly(rt.track, vsTarget);
    } else if (phase === 'final') {
      const rt = routeTrack(pos);
      const altErr = pathFt(pos) - altFt;
      const vsTarget = clamp(-(v('gs') / KT) * 101.27 * Math.tan(3 * Math.PI / 180) + altErr * 1.5, -700, 200);
      out.roll = rollPid.step(clamp(wrap(rt.track - trk) * 1.5, -15, 15) - phi, v('p'), dt);
      out.yaw = clamp(phi * 0.004, -0.2, 0.2);
      out.pitch = pitchPid.step(clamp(0.5 + altErr * 0.01 + (vsTarget - vsS) * 0.004, -5, 6) - theta, v('q'), dt);
      const speed = toTd < 2.5 ? profile.speeds.final : profile.speeds.approach;
      out.throttle = powerPid.step((speed - ias) / 10 + (altErr > 80 ? 0.2 : 0), 0, dt);
      if (toTd < 4.5 && ias < 80) setFlaps('20');
      if (toTd < 2.5 && ias < 75) { if (flaps !== '30') say('Landing assured.'); setFlaps('30'); }
      if (agl < 15) { phase = 'flare'; say('Flare.'); }
    } else if (phase === 'flare') {
      out.throttle = 0;
      out.roll = rollPid.step(wrap(arrCourse - psi) * 0.5 - phi, v('p'), dt);
      out.yaw = clamp(wrap(arrCourse - psi) * 0.05, -0.5, 0.5);
      out.pitch = pitchPid.step(clamp(2 + ((agl > 6 ? -200 : -80) - vsS) * 0.02, 1, 8) - theta, v('q'), dt);
      if (v('vs') > -400) tdVs = v('vs');
      if (onGround) { phase = 'rollout'; say(`Touchdown, ${Math.abs(Math.round(v('vs') || tdVs || 0))} feet per minute.`); }
    } else if (phase === 'rollout') {
      const g = legGeometry(arr, arr.far, pos);
      const herr = wrap(arrCourse - clamp(g.xtk * 1000 * 0.6, -8, 8) - psi);
      out.throttle = 0; out.pitch = ias > 40 ? 0.05 : 0; out.roll = 0;
      out.yaw = clamp(herr * 0.08 - v('r') * 0.05, -1, 1);
      const brake = ias < 45 ? 0.5 : 0;
      out.lbrake = brake; out.rbrake = brake;
      if (v('gs') < 2 && !stoppedAt) {
        stoppedAt = now;
        set({ lbrake: 0, rbrake: 0 });
        sys.setSwitch('parkingBrake', 1);
        say(`Stopped on runway ${arr.id} at ${plan.to}.`);
        sys.runChecklist('after landing').catch(() => {});
      }
      if (stoppedAt && now - stoppedAt > 8000) { say('Welcome to ' + plan.to + '. Your controls for the taxi.'); clearInterval(tick); finish(0); return; }
    }

    if (!apOn || phase === 'takeoff' || phase === 'initial' || phase === 'final' || phase === 'flare' || phase === 'rollout') set(out);
    else if (out.throttle !== undefined) set({ throttle: out.throttle });
    if (now - lastLog > 5000) {
      lastLog = now;
      say(`${phase.padEnd(8)} ${apOn ? `AP ${lateralMode.toUpperCase()}` : 'hands '} next ${legs[leg] === td ? 'RWY' + arr.id : legs[leg] === faf ? 'FINAL' : legs[leg].ident}  alt ${Math.round(altFt)}  agl ${Math.round(agl)}  ias ${Math.round(ias)}  vs ${Math.round(vsS)}  trk ${Math.round(trk)}  to go ${(toTd * 0.54).toFixed(1)} nm`);
    }
  }, 50);
}

main().catch(e => { console.error(e.message); process.exit(1); });
