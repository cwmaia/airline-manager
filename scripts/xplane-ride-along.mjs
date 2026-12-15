#!/usr/bin/env node
// X-Plane 12 ride-along bridge.
// Takes over the player's aircraft (override_planepath) and moves it along an AI
// company flight from the game server, from the departure runway to a stop on the
// arrival runway, then reports the landing to the server and hands the plane back.
//
//   node scripts/xplane-ride-along.mjs [--flight fl_xxx] [--server http://localhost:8080]
//        [--xplane http://localhost:8086] [--xplane-dir "C:/X-Plane 12"] [--hz 30]
//
// Needs X-Plane 12.1.1+ with a flight loaded (the web API is on by default).
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { XPlaneClient } from '../src/bridge/xplane/webapi.js';
import { buildRidePath, kmAt, sampleAt, progressAt } from '../src/bridge/xplane/ridepath.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]);
  return acc;
}, []));
const SERVER = (args.server || 'http://localhost:8080').replace(/\/$/, '');
const XP = args.xplane || 'http://127.0.0.1:8086';
const XP_DIR = args['xplane-dir'] || 'C:/X-Plane 12';
const HZ = Number(args.hz || 60);
const FT = 0.3048;

const api = async (path, init) => {
  const r = await fetch(SERVER + path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `${r.status} ${path}`); e.status = r.status; throw e; }
  return j;
};

const P = 'sim/flightmodel/position/';
const READ = [`${P}latitude`, `${P}longitude`, `${P}elevation`, `${P}local_x`, `${P}local_y`, `${P}local_z`, `${P}y_agl`, `${P}lat_ref`, `${P}lon_ref`, 'sim/time/paused'];
const WRITE = [`${P}local_x`, `${P}local_y`, `${P}local_z`, `${P}psi`, `${P}theta`, `${P}phi`, `${P}q`, `${P}local_vx`, `${P}local_vy`, `${P}local_vz`, 'sim/operation/override/override_planepath'];

// Metres per degree at latitude `lat` (WGS84).
const mPerDegLat = lat => 111132.954 - 559.822 * Math.cos(2 * lat * Math.PI / 180) + 1.175 * Math.cos(4 * lat * Math.PI / 180);
const mPerDegLon = lat => 111412.84 * Math.cos(lat * Math.PI / 180) - 93.5 * Math.cos(3 * lat * Math.PI / 180);

// X-Plane's quaternion from heading/pitch/roll in degrees.
function quat(psi, theta, phi) {
  const h = psi * Math.PI / 360, t = theta * Math.PI / 360, r = phi * Math.PI / 360;
  return [
    Math.cos(h) * Math.cos(t) * Math.cos(r) + Math.sin(h) * Math.sin(t) * Math.sin(r),
    Math.cos(h) * Math.cos(t) * Math.sin(r) - Math.sin(h) * Math.sin(t) * Math.cos(r),
    Math.cos(h) * Math.sin(t) * Math.cos(r) + Math.sin(h) * Math.cos(t) * Math.sin(r),
    -Math.cos(h) * Math.sin(t) * Math.sin(r) + Math.sin(h) * Math.cos(t) * Math.cos(r),
  ];
}

async function pickFlight() {
  if (args.flight) return args.flight;
  const info = await api('/api/bridge/info');
  const me = info.airlines.find(a => a.isPlayer);
  const { flights } = await api(`/api/bridge/flights${me ? `?airline=${me.id}` : ''}`);
  const f = flights.find(x => x.icaoHint === 'C172' && x.phase !== 'taxi-in') || flights.find(x => x.phase !== 'taxi-in');
  if (!f) throw new Error('No company flight in progress. Dispatch one in the hub (or POST /api/dispatch) and run this again.');
  return f.id;
}

async function main() {
  const xp = new XPlaneClient(XP);
  const caps = await xp.capabilities().catch(() => null);
  if (!caps) throw new Error(`X-Plane web API not reachable at ${XP}. Is X-Plane 12.1.1+ running with a flight loaded?`);
  const simName = `X-Plane ${caps['x-plane']?.version || '12'}`;
  // Open the WebSocket before other REST reads: after a pooled keep-alive request the upgrade fails.
  await xp.connect();

  const flightId = await pickFlight();
  let flight = await api(`/api/bridge/flight?id=${flightId}`);
  let syncedAt = Date.now();
  const path = buildRidePath(flight);
  console.log(`Ride-along: ${flight.callsign} (${flight.pilot}) ${flight.from} -> ${flight.to}, ${path.totalKm.toFixed(1)} km path, runway ${path.depRunway || '-'} to ${path.arrRunway || '-'}, game clock x${flight.timeScale}`);

  // The same plan as an .fms file, for the GPS/FMS in the cockpit.
  try {
    const fms = await (await fetch(`${SERVER}/api/flightplan.fms?flight=${flightId}`)).text();
    const dir = join(XP_DIR, 'Output', 'FMS plans');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${flight.from}${flight.to}.fms`), fms);
    console.log(`Saved ${flight.from}${flight.to}.fms to ${dir}`);
  } catch (e) { console.warn('Could not save the .fms plan:', e.message); }

  const icao = Buffer.from(String(await xp.get('sim/aircraft/view/acf_ICAO') || ''), 'base64').toString('latin1').replace(/\0.*$/s, '').trim();
  await xp.lookup(WRITE);
  await xp.subscribe(READ);
  const v = n => xp.values.get(n);
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('No data from X-Plane')), 5000);
    const l = () => { if (READ.every(n => xp.values.has(n))) { clearTimeout(t); xp.listeners.delete(l); res(); } };
    xp.listeners.add(l);
  });

  // The aircraft's resting height (CG above ground) so it sits on its wheels on the runway.
  const startAgl = v(`${P}y_agl`);
  const groundAgl = startAgl > 0.3 && startAgl < 4 ? startAgl : 1.2;
  console.log(`Aircraft ${icao || '?'}, resting height ${groundAgl.toFixed(2)} m. Taking over (override_planepath).`);

  const history = []; // [realMs, elevation m] from the sim, for the landing rate
  // X-Plane moves its local origin (lat_ref/lon_ref) when it loads new scenery, and pauses while it
  // loads. Local coordinates read before the move are then wrong, so writes wait for a fresh sample.
  let refKey = `${v(`${P}lat_ref`)},${v(`${P}lon_ref`)}`, holdUntilUpdate = false, skipped = 0;
  xp.listeners.add(e => {
    if (!e.update) return;
    const k = `${v(`${P}lat_ref`)},${v(`${P}lon_ref`)}`;
    if (k !== refKey) { refKey = k; holdUntilUpdate = true; console.log('X-Plane moved its scenery origin; re-syncing position.'); }
    else holdUntilUpdate = false;
    history.push([Date.now(), v(`${P}elevation`), v(`${P}y_agl`)]);
    while (history.length > 60) history.shift();
  });

  const release = () => { xp.set([['sim/operation/override/override_planepath', 0, 0]]); };
  let done = false;
  const finish = code => {
    if (done) return; done = true;
    release();
    setTimeout(() => { xp.close(); process.exit(code); }, 300);
  };
  process.on('SIGINT', () => { console.log('\nStopping, handing the aircraft back.'); finish(0); });

  xp.set([['sim/operation/override/override_planepath', 1, 0]]);
  const startedAt = Date.now();

  const gameNow = (dtMs = 0) => flight.gameTime + (Date.now() + dtMs - syncedAt) * flight.timeScale;
  const at = dtMs => sampleAt(path, kmAt(path, progressAt(flight, gameNow(dtMs))));

  const att = { bank: 0, pitch: 0 };
  let wasAirborne = false, reported = false, landedAt = 0, lastLog = 0;

  // Keep the game clock in sync and notice when the flight has finished taxiing in.
  const sync = setInterval(async () => {
    try {
      const f = await api(`/api/bridge/flight?id=${flightId}`);
      flight = { ...flight, ...f }; syncedAt = Date.now();
    } catch (e) {
      if (e.status === 404) { console.log(`The flight has finished at ${flight.to}. Handing the aircraft back.`); clearInterval(sync); finish(0); }
    }
  }, 3000);

  const report = async () => {
    // Vertical speed from the sim's own elevation over the last ~0.6 s in the air.
    const now = Date.now();
    const air = history.filter(([t]) => t >= now - 1500);
    let fpm = null;
    if (air.length >= 2) {
      const a = air[0], b = air.at(-1);
      if (b[0] > a[0]) fpm = ((b[1] - a[1]) / ((b[0] - a[0]) / 1000)) * 196.85;
    }
    try {
      const r = await api('/api/bridge/report', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'ride-along', flightId, arrival: { icao: flight.to, landingRateFpm: fpm === null ? null : Math.round(fpm) }, sim: { name: simName, aircraft: icao } }),
      });
      console.log(`Landing reported to the server: ${r.to}, ${r.landingRateFpm ?? '?'} fpm.`);
    } catch (e) { console.error('Landing report failed:', e.message); }
  };

  setInterval(() => {
    if (done) return;
    if (v('sim/time/paused') || holdUntilUpdate) return; // paused or loading scenery: write nothing
    const lat = v(`${P}latitude`), lon = v(`${P}longitude`), elev = v(`${P}elevation`);
    const x = v(`${P}local_x`), y = v(`${P}local_y`), z = v(`${P}local_z`), agl = v(`${P}y_agl`);
    const s = at(0), s2 = at(500), s0 = at(-500), s3 = at(500);
    const mLat = mPerDegLat(lat), mLon = mPerDegLon(lat);

    // Position: correct the current local x/z by the lat/lon error (east = +x, north = -z).
    const tx = x + (s.lon - lon) * mLon, tz = z - (s.lat - lat) * mLat;
    const yMsl = y + (s.altFt * FT - elev);
    const yAgl = y + (s.aglFt * FT + groundAgl - agl);
    let ty = s.aglWeight * yAgl + (1 - s.aglWeight) * yMsl;
    if (!s.onGround && s.aglWeight < 1) ty = Math.max(ty, y + (150 - agl)); // never closer than ~500 ft to terrain en route
    // A correction far bigger than one tick of travel means the sample is out of step with the sim
    // (or the sim jumped): skip it rather than throw the aircraft somewhere. Allowed in the first seconds,
    // when the aircraft is moved to the departure runway.
    const jump = Math.hypot(tx - x, tz - z), climb = Math.abs(ty - y);
    if (Date.now() - startedAt > 4000 && (jump > 1500 || climb > 400)) {
      if (++skipped % 30 === 1) console.log(`Skipping a ${Math.round(jump)} m / ${Math.round(climb)} m correction (sim out of step)`);
      return;
    }

    // Velocity over the next half second (scaled game speed), heading rate for the bank angle.
    const ve = (s2.lon - s.lon) * mLon / 0.5, vn = (s2.lat - s.lat) * mLat / 0.5;
    const vu = (s.onGround ? 0 : ((s2.altFt - s.altFt) * FT) / 0.5);
    const gs = Math.hypot(ve, vn);
    // Heading rate over a one-second window centred on now gives the bank a coordinated turn needs.
    const dpsi = ((((s3.headingDeg - s0.headingDeg) + 540) % 360) - 180) / 1.0;
    const bankTarget = s.onGround ? 0 : Math.max(-25, Math.min(25, (Math.atan((gs * dpsi * Math.PI / 180) / 9.81) * 180) / Math.PI));
    const pitchTarget = s.onGround ? 0 : (Math.atan2(vu, Math.max(gs, 1)) * 180) / Math.PI + 2.5;
    // Ease bank and pitch toward their targets (time constant ~0.6 s) so the attitude never snaps.
    const k = 1 - Math.exp(-(1 / HZ) / 0.6);
    att.bank += (bankTarget - att.bank) * k;
    att.pitch += (pitchTarget - att.pitch) * k;
    const bank = att.bank, pitch = att.pitch;
    const psi = s.headingDeg;

    xp.set([
      ['sim/operation/override/override_planepath', 1, 0],
      [`${P}local_x`, tx], [`${P}local_y`, ty], [`${P}local_z`, tz],
      [`${P}psi`, psi], [`${P}theta`, pitch], [`${P}phi`, bank], [`${P}q`, quat(psi, pitch, bank)],
      [`${P}local_vx`, ve], [`${P}local_vy`, vu], [`${P}local_vz`, -vn],
    ]);

    if (!s.onGround) wasAirborne = true;
    if (wasAirborne && s.onGround && !reported && s.km >= path.touchdownKm - 1e-6) { reported = true; landedAt = Date.now(); report(); }

    if (Date.now() - lastLog > 2000) {
      lastLog = Date.now();
      console.log(`${s.phase.padEnd(12)} ${s.km.toFixed(1).padStart(5)}/${path.totalKm.toFixed(1)} km  alt ${Math.round(elev / FT)} ft  agl ${Math.round((agl - groundAgl) / FT)} ft  gs ${Math.round(gs * 1.944)} kt  hdg ${Math.round(psi)}`);
    }
    // Leave the plane on the runway a little after the stop, then hand it back even if the server is still in taxi-in.
    if (reported && s.phase === 'stopped' && Date.now() - landedAt > 20000 && args.hold !== 'true') {
      console.log('Stopped on the runway. Handing the aircraft back to you.');
      finish(0);
    }
  }, 1000 / HZ);
}

main().catch(e => { console.error(e.message); process.exit(1); });
