#!/usr/bin/env node
// X-Plane 12 AI pilot: flies a company flight in the real flight model.
// Unlike scripts/xplane-ride-along.mjs (which places the aircraft), this works the
// controls the way a pilot would: lights, mixture, flaps, throttle, brakes, yoke and
// rudder, through X-Plane's web API. Tuned for the default Cessna 172.
//
//   node scripts/xplane-ai-pilot.mjs [--flight fl_xxx] [--server http://localhost:8080]
//        [--xplane http://127.0.0.1:8086] [--no-place] [--now]
//
// --no-place  don't move the aircraft to the departure threshold first
// --now       take off at once instead of waiting for boarding to finish
import { XPlaneClient } from '../src/bridge/xplane/webapi.js';
import { buildRidePath, sampleAt } from '../src/bridge/xplane/ridepath.js';
import { distanceKm, bearingDeg } from '../src/world/geo.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]);
  return acc;
}, []));
const SERVER = (args.server || 'http://localhost:8080').replace(/\/$/, '');
const XP = args.xplane || 'http://127.0.0.1:8086';
const FT = 0.3048, KT = 0.514444;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wrap = d => ((d + 540) % 360) - 180;

// C172 numbers (knots, feet, ratios). Flap handle: 0, 10, 20, 30 degrees = 0, 1/3, 2/3, 1.
const C172 = { rotate: 55, vy: 74, cruisePower: 0.75, patternPower: 0.55, approach: 70, final: 65, flaps: [0, 1 / 3, 2 / 3, 1] };

const api = async (path, init) => {
  const r = await fetch(SERVER + path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `${r.status} ${path}`); e.status = r.status; throw e; }
  return j;
};

const P = 'sim/flightmodel/position/';
const R = {
  lat: `${P}latitude`, lon: `${P}longitude`, elev: `${P}elevation`, agl: `${P}y_agl`,
  x: `${P}local_x`, y: `${P}local_y`, z: `${P}local_z`,
  psi: `${P}true_psi`, mpsi: `${P}mag_psi`, theta: `${P}true_theta`, phi: `${P}true_phi`,
  p: `${P}P`, q: `${P}Q`, r: `${P}R`, ias: `${P}indicated_airspeed`, vs: `${P}vh_ind_fpm`, gs: `${P}groundspeed`,
  ground: 'sim/flightmodel/failures/onground_any', paused: 'sim/time/paused',
  rpm: 'sim/cockpit2/engine/indicators/engine_speed_rpm',
  vx: `${P}local_vx`, vz: `${P}local_vz`,
};
const W = {
  joy: 'sim/operation/override/override_joystick', path: 'sim/operation/override/override_planepath',
  pitch: 'sim/joystick/yoke_pitch_ratio', roll: 'sim/joystick/yoke_roll_ratio', yaw: 'sim/joystick/yoke_heading_ratio',
  throttle: 'sim/cockpit2/engine/actuators/throttle_ratio_all', mixture: 'sim/cockpit2/engine/actuators/mixture_ratio_all',
  flaps: 'sim/cockpit2/controls/flap_ratio', park: 'sim/cockpit2/controls/parking_brake_ratio',
  lbrake: 'sim/cockpit2/controls/left_brake_ratio', rbrake: 'sim/cockpit2/controls/right_brake_ratio',
  landing: 'sim/cockpit2/switches/landing_lights_on', strobe: 'sim/cockpit2/switches/strobe_lights_on',
  nav: 'sim/cockpit2/switches/navigation_lights_on', taxi: 'sim/cockpit2/switches/taxi_light_on',
  lx: `${P}local_x`, ly: `${P}local_y`, lz: `${P}local_z`, wpsi: `${P}psi`, wtheta: `${P}theta`, wphi: `${P}phi`, wq: `${P}q`,
  vx: `${P}local_vx`, vy: `${P}local_vy`, vz: `${P}local_vz`,
};

const mPerDegLat = lat => 111132.954 - 559.822 * Math.cos(2 * lat * Math.PI / 180);
const mPerDegLon = lat => 111412.84 * Math.cos(lat * Math.PI / 180) - 93.5 * Math.cos(3 * lat * Math.PI / 180);
function quat(psi, theta, phi) {
  const h = psi * Math.PI / 360, t = theta * Math.PI / 360, r = phi * Math.PI / 360;
  return [
    Math.cos(h) * Math.cos(t) * Math.cos(r) + Math.sin(h) * Math.sin(t) * Math.sin(r),
    Math.cos(h) * Math.cos(t) * Math.sin(r) - Math.sin(h) * Math.sin(t) * Math.cos(r),
    Math.cos(h) * Math.sin(t) * Math.cos(r) + Math.sin(h) * Math.cos(t) * Math.sin(r),
    -Math.cos(h) * Math.sin(t) * Math.sin(r) + Math.sin(h) * Math.cos(t) * Math.cos(r),
  ];
}

// Signed cross-track (km, + = right of track) and along-track (km) of `p` on the leg a->b.
function legGeometry(a, b, p) {
  const kx = 111.32 * Math.cos(a.lat * Math.PI / 180), ky = 110.574;
  const bx = (b.lon - a.lon) * kx, by = (b.lat - a.lat) * ky, px = (p.lon - a.lon) * kx, py = (p.lat - a.lat) * ky;
  const len = Math.hypot(bx, by) || 1e-9;
  const along = (px * bx + py * by) / len;
  const xtk = (px * by - py * bx) / len; // + when p is right of a->b
  return { along, xtk, len, course: bearingDeg(a, b) };
}

async function pickFlight() {
  if (args.flight) return args.flight;
  const info = await api('/api/bridge/info');
  const me = info.airlines.find(a => a.isPlayer);
  const { flights } = await api(`/api/bridge/flights${me ? `?airline=${me.id}` : ''}`);
  const f = flights.find(x => x.icaoHint === 'C172' && x.phase === 'boarding') || flights.find(x => x.icaoHint === 'C172');
  if (!f) throw new Error('No company C172 flight to fly. Dispatch one (POST /api/dispatch) and run this again.');
  return f.id;
}

// A PID with output clamp and anti-windup.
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

async function main() {
  const xp = new XPlaneClient(XP);
  const caps = await xp.capabilities().catch(() => null);
  if (!caps) throw new Error(`X-Plane web API not reachable at ${XP}.`);
  await xp.connect(); // before other REST reads (see webapi.js)
  const simName = `X-Plane ${caps['x-plane']?.version || '12'}`;

  const flightId = await pickFlight();
  let flight = await api(`/api/bridge/flight?id=${flightId}`);
  let syncedAt = Date.now();
  const path = buildRidePath(flight);
  const pts = path.points;
  const rwyHdg = bearingDeg(pts[0], pts[1]);
  const finalStart = pts.findLastIndex(p => /^final/.test(p.tag));
  const tdPoint = pts[finalStart + 1]; // touchdown aim point
  const arrHdg = bearingDeg(pts[finalStart], tdPoint);
  const patternFt = path.topFt;
  console.log(`AI pilot: ${flight.callsign} (${flight.pilot}) ${flight.from} -> ${flight.to}, runway ${path.depRunway} to ${path.arrRunway}, ${path.totalKm.toFixed(1)} km at ${patternFt} ft`);

  const icao = Buffer.from(String(await xp.get('sim/aircraft/view/acf_ICAO') || ''), 'base64').toString('latin1').replace(/\0.*$/s, '').trim();
  if (icao && icao !== 'C172') console.warn(`Warning: tuned for the C172, the loaded aircraft is ${icao}.`);
  await xp.lookup(Object.values(W));
  await xp.subscribe(Object.values(R));
  const v = k => { const x = xp.values.get(R[k]); return Array.isArray(x) ? x[0] : x; };
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('No data from X-Plane')), 5000);
    const l = () => { if (Object.values(R).every(n => xp.values.has(n))) { clearTimeout(t); xp.listeners.delete(l); res(); } };
    xp.listeners.add(l); l();
  });

  const set = obj => xp.set(Object.entries(obj).map(([k, val]) => [W[k], val]));
  let done = false;
  const say = m => console.log(`[${new Date().toLocaleTimeString()}] ${m}`);
  const finish = code => {
    if (done) return; done = true;
    set({ joy: 0, lbrake: 0, rbrake: 0 });
    xp.set([[W.path, 0, 0]]);
    setTimeout(() => { xp.close(); process.exit(code); }, 400);
  };
  process.on('SIGINT', () => { say('Stopping, you have the controls.'); finish(0); });

  // ---- Line up: put the aircraft on the departure threshold, stopped, engine at idle.
  let restAgl = v('agl') > 0.3 && v('agl') < 4 && v('ground') ? v('agl') : 1.2;
  // Only move the aircraft if it isn't already lined up (within 60 m of the threshold, on the runway heading).
  const lined = distanceKm({ lat: v('lat'), lon: v('lon') }, pts[0]) < 0.06 && Math.abs(wrap(v('psi') - rwyHdg)) < 10;
  const startAgl = v('agl');
  if (args['no-place'] !== true && !lined) {
    say(`Lining up on runway ${path.depRunway}.`);
    xp.set([[W.path, 1, 0]]);
    for (let i = 0; i < 40; i++) { // ~2 s of placement
      const lat = v('lat'), lon = v('lon');
      set({
        lx: v('x') + (pts[0].lon - lon) * mPerDegLon(lat), lz: v('z') - (pts[0].lat - lat) * mPerDegLat(lat),
        ly: v('y') + ((v('ground') || startAgl < 4 ? startAgl : restAgl) - v('agl')), // keep the wheels at the height they rest at wpsi: rwyHdg, wtheta: 0, wphi: 0, wq: quat(rwyHdg, 0, 0), vx: 0, vy: 0, vz: 0,
      });
      await new Promise(r => setTimeout(r, 50));
    }
    xp.set([[W.path, 0, 0]]);
    await new Promise(r => setTimeout(r, 1500)); // let it settle on its wheels
    if (v('ground') && v('agl') > 0.3 && v('agl') < 4) restAgl = v('agl');
  }
  set({ joy: 1, pitch: 0, roll: 0, yaw: 0, throttle: 0, mixture: 1, flaps: 0, park: 1, lbrake: 0, rbrake: 0, nav: 1, strobe: 1, taxi: 1, landing: 0 });
  say('Before takeoff: mixture rich, flaps up, nav and strobe lights on, parking brake set.');

  // ---- Keep the server informed.
  const gameNow = () => flight.gameTime + (Date.now() - syncedAt) * flight.timeScale;
  let phase = 'boarding', along = 0, report = null;
  const sync = setInterval(async () => {
    try {
      const f = await api(`/api/bridge/flight?id=${flightId}`);
      flight = { ...flight, ...f }; syncedAt = Date.now();
      if (phase !== 'boarding' && !report) {
        await api('/api/bridge/position', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ flightId, lat: v('lat'), lon: v('lon'), altFt: v('elev') / FT, headingDeg: v('psi'), groundSpeedKt: v('gs') / KT, phase, progress: along / path.totalKm }),
        });
      }
    } catch (e) {
      if (e.status === 404) { say(`Flight finished at ${flight.to}. You have the controls.`); clearInterval(sync); finish(0); }
    }
  }, 2000);

  // ---- Controllers. Yoke: +pitch = pull, +roll = right, +yaw = right rudder.
  const pitchPid = pid(0.05, 0.02, 0.015);
  const rollPid = pid(0.035, 0.005, 0.01);
  const powerPid = pid(0.04, 0.01, 0, 0, 1);
  const vsf = { v: 0, alt: 0, t: 0 };
  let leg = 1, flapsSet = 0, lastLog = 0, last = Date.now(), tdVs = null, stoppedAt = 0;
  const callouts = new Set();
  const once = (key, msg, fn) => { if (!callouts.has(key)) { callouts.add(key); if (fn) fn(); if (msg) say(msg); } };
  const setFlaps = (notch, msg) => { if (flapsSet !== notch) { flapsSet = notch; set({ flaps: C172.flaps[notch] }); say(msg || `Flaps ${notch * 10}.`); } };

  // Lateral: follow the path legs, return the bank angle to hold.
  function lateral(pos, trk) {
    while (leg < pts.length - 1) {
      const g = legGeometry(pts[leg - 1], pts[leg], pos);
      if (g.along < g.len - 0.15) break; // switch legs a little early, the path is already rounded
      leg++;
    }
    const g = legGeometry(pts[leg - 1], pts[leg], pos);
    along = pts[leg - 1].km + clamp(g.along, 0, g.len);
    // Intercept angle: 60 deg per km off track (max 30); on final, 0.4 deg per metre (max 15) to hold the centreline.
    const intercept = leg > finalStart ? clamp(-g.xtk * 400, -15, 15) : clamp(-g.xtk * 60, -30, 30);
    const err = wrap(g.course + intercept - trk);
    return { bank: clamp(err * 1.5, -22, 22), g };
  }

  const tick = setInterval(() => {
    if (done || v('paused')) return;
    const now = Date.now(), dt = Math.min(0.2, (now - last) / 1000); last = now;
    const pos = { lat: v('lat'), lon: v('lon') };
    const agl = (v('agl') - restAgl) / FT, ias = v('ias'), vs = v('vs'), theta = v('theta'), phi = v('phi');
    const psi = v('psi'), onGround = !!v('ground');
    // Ground track from the velocity (east = +x, north = -z), so wind drift is flown out.
    const trk = v('gs') > 15 ? (Math.atan2(v('vx'), -v('vz')) * 180 / Math.PI + 360) % 360 : psi;
    // Vertical speed from the sim's own height, smoothed: the VSI needle lags and makes pitch loops porpoise.
    const elevFt = v('elev') / FT;
    if (vsf.t) { const raw = (elevFt - vsf.alt) / Math.max(0.02, (now - vsf.t) / 1000) * 60; vsf.v += (raw - vsf.v) * Math.min(1, dt / 0.5); }
    vsf.alt = elevFt; vsf.t = now;
    const vsS = vsf.v;
    const out = {};

    if (phase === 'boarding') {
      const wait = (flight.airborneAt - gameNow()) / flight.timeScale / 1000;
      if (args.now === true || wait <= 0) {
        phase = 'takeoff';
        set({ park: 0, landing: 1, taxi: 0 });
        setFlaps(0);
        say(`Cleared for takeoff runway ${path.depRunway}. Landing light on, parking brake off, full power.`);
      } else if (now - lastLog > 10000) { lastLog = now; say(`Boarding, takeoff in ${Math.round(wait)} s.`); }
      return;
    }

    if (phase === 'takeoff') {
      // Full power, keep the centreline with rudder, rotate at 55 kt.
      const g = legGeometry(pts[0], pts[1], pos);
      const hdgTarget = rwyHdg - clamp(g.xtk * 1000 * 0.6, -8, 8); // 0.6 deg per metre off the centreline
      const herr = wrap(hdgTarget - psi);
      out.throttle = 1;
      out.yaw = clamp(herr * 0.08 - v('r') * 0.05, -1, 1);
      out.roll = clamp(-phi * 0.03, -0.3, 0.3);
      if (ias < C172.rotate) out.pitch = -0.05;
      else {
        once('rotate', `Rotate at ${Math.round(ias)} kt.`);
        out.pitch = pitchPid.step(10 - theta, v('q'), dt);
      }
      if (!onGround && agl > 20) { phase = 'climb'; pitchPid.reset(out.pitch); say('Positive climb.'); }
    } else if (phase === 'climb' || phase === 'pattern' || phase === 'descent' || phase === 'final') {
      const lat = lateral(pos, trk);
      let bank = lat.bank;
      if (agl < 400 && phase === 'climb') bank = clamp(wrap(rwyHdg - psi) * 1.5, -10, 10); // straight ahead until 400 ft
      out.roll = rollPid.step(bank - phi, v('p'), dt);
      out.yaw = clamp(phi * 0.004, -0.2, 0.2);
      const distToTd = distanceKm(pos, tdPoint) * (leg > finalStart ? 1 : 0) || Infinity;
      const onFinal = leg > finalStart;
      const altFt = v('elev') / FT;

      let pitchTarget;
      if (phase === 'climb') {
        out.throttle = 1;
        pitchTarget = clamp(7 + (ias - C172.vy) * 0.5, 0, 12); // pitch for Vy
        if (altFt > patternFt - 100) { phase = 'pattern'; powerPid.reset(C172.patternPower); say(`Level at ${patternFt} ft, power back.`); }
      }
      if (phase === 'pattern') {
        // Hold the pattern altitude with pitch, speed with power.
        const altErr = patternFt - altFt;
        pitchTarget = clamp(2 + altErr * 0.015 - (vsS / 100) * 0.5, -5, 8);
        out.throttle = powerPid.step((90 - ias) / 10, 0, dt);
        // Abeam the threshold on the downwind (or ~5 km out on a route): start down.
        const toTdKm = path.touchdownKm - along;
        if (toTdKm < (patternFt - path.arrElev) / 172 + 2.5) { phase = 'descent'; say('Starting down, carb heat would go on here.'); }
      }
      if (phase === 'descent' || phase === 'final') {
        const toTdKm = Math.max(0, path.touchdownKm - along);
        const pathFt = Math.min(patternFt, path.arrElev + toTdKm * 172);
        const altErr = pathFt - altFt;
        const vsTarget = clamp(-(ias * KT * Math.tan(3 * Math.PI / 180)) * 196.85 + altErr * 1.5, -700, 200);
        // Absolute pitch around the approach attitude: altitude error and smoothed vertical speed, gentle gains.
        pitchTarget = clamp(0.5 + altErr * 0.01 + (vsTarget - vsS) * 0.004, -5, 6);
        const speed = toTdKm < 3 ? C172.final : toTdKm < 6 ? C172.approach : 80;
        out.throttle = powerPid.step((speed - ias) / 10 + (altErr > 80 ? 0.2 : 0), 0, dt);
        if (ias < 85) setFlaps(Math.max(flapsSet, 1), 'Flaps 10.');
        if (toTdKm < 4.5 && ias < 80) setFlaps(Math.max(flapsSet, 2), 'Flaps 20.');
        if (onFinal && phase !== 'final') { phase = 'final'; say(`Final runway ${path.arrRunway}.`); }
        if (phase === 'final' && toTdKm < 2.5 && ias < 75) setFlaps(3, 'Flaps 30, landing assured.');
        if (agl < 15 && onFinal) { phase = 'flare'; say('Flare.'); }
      }
      if (pitchTarget !== undefined) out.pitch = pitchPid.step(pitchTarget - theta, v('q'), dt);
    } else if (phase === 'flare') {
      out.throttle = 0;
      out.roll = rollPid.step(wrap(arrHdg - psi) * 0.5 - phi, v('p'), dt);
      out.yaw = clamp(wrap(arrHdg - psi) * 0.05, -0.5, 0.5);
      const vsTarget = agl > 6 ? -200 : -80;
      out.pitch = pitchPid.step(clamp(2 + (vsTarget - vsS) * 0.02, 1, 8) - theta, v('q'), dt);
      if (tdVs === null && vs < 0) tdVs = vs;
      if (onGround) {
        phase = 'rollout'; tdVs = Math.round(vs || tdVs || 0);
        say(`Touchdown, ${Math.abs(tdVs)} fpm.`);
        report = api('/api/bridge/report', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'ride-along', flightId, arrival: { icao: flight.to, landingRateFpm: tdVs }, sim: { name: simName, aircraft: icao } }),
        }).then(r => say(`Landing reported to the server: ${r.to}, ${r.landingRateFpm} fpm.`)).catch(e => say(`Landing report failed: ${e.message}`));
      }
      if (vs > -400) tdVs = vs;
    } else if (phase === 'rollout') {
      const g = legGeometry(pts[finalStart], tdPoint, pos);
      const herr = wrap(arrHdg - clamp(g.xtk * 1000 * 0.6, -8, 8) - psi);
      out.throttle = 0; out.pitch = ias > 40 ? 0.05 : 0; out.roll = 0;
      out.yaw = clamp(herr * 0.08 - v('r') * 0.05, -1, 1);
      const brake = ias < 45 ? 0.5 : 0;
      out.lbrake = brake; out.rbrake = brake;
      if (v('gs') < 2 && !stoppedAt) {
        stoppedAt = now;
        set({ park: 1, lbrake: 0, rbrake: 0, landing: 0, strobe: 0, taxi: 1 });
        setFlaps(0, 'Stopped. Flaps up, strobes off, parking brake set.');
      }
      if (stoppedAt && now - stoppedAt > 5000) { say('You have the controls.'); clearInterval(tick); clearInterval(sync); finish(0); }
    }

    set(out);
    if (now - lastLog > 3000) {
      lastLog = now;
      say(`${phase.padEnd(8)} leg ${leg}/${pts.length - 1}  alt ${Math.round(v('elev') / FT)} ft  agl ${Math.round(agl)}  ias ${Math.round(ias)} kt  vs ${Math.round(vs)}  hdg ${Math.round(psi)}  pitch ${theta.toFixed(1)}  bank ${phi.toFixed(0)}  thr ${(out.throttle ?? 0).toFixed(2)}`);
    }
  }, 50);
}

main().catch(e => { console.error(e.message); process.exit(1); });
