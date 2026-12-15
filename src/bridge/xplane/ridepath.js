// Ride-along path: turns a server flight (plan + airports) into a path the sim
// aircraft can follow, from the departure runway threshold to a stop on the
// arrival runway. Pure functions, no simulator code, so it is easy to test.
//
// The server's own flight position runs airport-centre to airport-centre. Here we
// add the runway roll, climb-out, a straight-in final on the runway centreline,
// a flare and the rollout, and map the server's progress (0..1 of air time) onto it.
import { distanceKm, bearingDeg, interpolate } from '../../world/geo.js';

const FT_PER_KM_3DEG = Math.tan((3 * Math.PI) / 180) * 3280.84; // ~172 ft per km
const R_KM = 6371;
const rad = d => (d * Math.PI) / 180, deg = r => (r * 180) / Math.PI;

// Point `km` from `p` on bearing `brg` (degrees true).
export function destination(p, brg, km) {
  const d = km / R_KM, b = rad(brg), la = rad(p.lat), lo = rad(p.lon);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: deg(la2), lon: ((deg(lo2) + 540) % 360) - 180 };
}

// The far end of the runway whose threshold is `end`.
function runwayFor(airport, end) {
  for (const r of airport?.rwys || []) {
    const i = r.ends.findIndex(e => e.id === end.id);
    if (i >= 0 && r.ends[1 - i]?.lat !== undefined) return { start: end, far: r.ends[1 - i], lengthKm: r.m / 1000 };
  }
  return { start: end, far: destination(end, end.hdg, 1), lengthKm: 1 };
}

// Altitude above a touchdown point on a 3 degree glide, with a flare in the last
// `flareKm`: a cubic that meets the glide smoothly and touches down at a gentle slope.
export function glideFt(xKm, flareKm = 0.3, touchSlope = 0.12) {
  if (xKm <= 0) return 0;
  const t = FT_PER_KM_3DEG, c = t * touchSlope;
  if (xKm >= flareKm) return t * xKm;
  const a = -(t - c) / flareKm ** 2, b = (2 * (t - c)) / flareKm;
  return a * xKm ** 3 + b * xKm ** 2 + c * xKm;
}

// Radius of a coordinated turn at `kt` knots and `bankDeg` of bank.
export function turnRadiusKm(kt, bankDeg) {
  const v = kt * 0.514444;
  return (v * v) / (9.81 * Math.tan(rad(bankDeg))) / 1000;
}

// Replaces each airborne corner B (between A and C) with an arc of radius `r` km,
// sampled every few degrees. Works in a flat local frame around B (fine at these scales).
export function filletCorners(pts, r) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const A = out.at(-1), B = pts[i], C = pts[i + 1];
    if (B.ground) { out.push(B); continue; }
    const kx = 111.32 * Math.cos(rad(B.lat)), ky = 110.574;
    const toXY = p => ({ x: (p.lon - B.lon) * kx, y: (p.lat - B.lat) * ky });
    const toLL = q => ({ lat: B.lat + q.y / ky, lon: B.lon + q.x / kx });
    const a = toXY(A), c = toXY(C);
    const la = Math.hypot(a.x, a.y), lc = Math.hypot(c.x, c.y);
    if (la < 1e-6 || lc < 1e-6) { out.push(B); continue; }
    const ua = { x: a.x / la, y: a.y / la }, uc = { x: c.x / lc, y: c.y / lc };
    const turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, ua.x * uc.x + ua.y * uc.y))); // heading change
    if (turn < rad(2)) { out.push(B); continue; }
    let t = r * Math.tan(turn / 2);
    const tMax = Math.min(la, lc) * 0.45;
    const rr = t > tMax ? tMax / Math.tan(turn / 2) : r;
    t = Math.min(t, tMax);
    const p1 = { x: ua.x * t, y: ua.y * t }, p2 = { x: uc.x * t, y: uc.y * t };
    // Centre lies along the bisector of the corner.
    const bis = { x: ua.x + uc.x, y: ua.y + uc.y }, lb = Math.hypot(bis.x, bis.y);
    const dc = Math.hypot(t, rr);
    const ctr = { x: (bis.x / lb) * dc, y: (bis.y / lb) * dc };
    let a1 = Math.atan2(p1.y - ctr.y, p1.x - ctr.x), a2 = Math.atan2(p2.y - ctr.y, p2.x - ctr.x);
    let da = a2 - a1;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    const n = Math.max(2, Math.ceil(Math.abs(da) / rad(4)));
    for (let k = 0; k <= n; k++) {
      const ang = a1 + (da * k) / n;
      const q = toLL({ x: ctr.x + rr * Math.cos(ang), y: ctr.y + rr * Math.sin(ang) });
      out.push({ ...B, lat: q.lat, lon: q.lon, tag: k === 0 ? B.tag : `${B.tag} turn` });
    }
  }
  out.push(pts.at(-1));
  return out;
}

/**
 * Builds the path. `flight` is the /api/bridge/flight response.
 * Each segment has a speed factor (share of cruise speed) used to spread the
 * server's air time over the path, so the roll and the rollout are slower than cruise.
 */
export function buildRidePath(flight, opts = {}) {
  const { plan, fromAirport: dep, toAirport: arr } = flight;
  if (!plan?.waypoints?.length) throw new Error('Flight has no plan');
  const depElev = plan.waypoints[0].elev ?? dep.elev, arrElev = plan.waypoints.at(-1).elev ?? arr.elev;
  const enroute = plan.waypoints.slice(1, -1).map(w => ({ lat: w.lat, lon: w.lon, ident: w.ident }));
  const pts = []; // { lat, lon, ground, speed, tag }
  const push = (p, ground, speed, tag) => pts.push({ lat: p.lat, lon: p.lon, ground, speed, tag });

  let depRwy = null, arrRwy = null;
  if (plan.depRunway?.lat !== undefined) {
    depRwy = runwayFor(dep, plan.depRunway);
    const hdg = bearingDeg(depRwy.start, depRwy.far);
    const liftKm = Math.min(opts.liftoffKm ?? 0.45, depRwy.lengthKm * 0.6);
    push(depRwy.start, true, 0.35, 'takeoff roll');
    push(destination(depRwy.start, hdg, liftKm), false, 0.7, 'climb-out');
    push(destination(depRwy.start, hdg, liftKm + 2), false, 1, 'climb');
  } else {
    push(dep, true, 0.3, 'lift-off');
  }
  for (const w of enroute) push(w, false, 1, w.ident);
  if (plan.arrRunway?.lat !== undefined) {
    arrRwy = runwayFor(arr, plan.arrRunway);
    const hdg = bearingDeg(arrRwy.start, arrRwy.far);
    const tdKm = Math.min(0.15, arrRwy.lengthKm * 0.2);
    const stopKm = Math.min(tdKm + 0.45, arrRwy.lengthKm * 0.85);
    push(destination(arrRwy.start, hdg + 180, opts.finalKm ?? plan.finalKm ?? 6), false, 0.65, 'final');
    push(destination(arrRwy.start, hdg, tdKm), true, 0.3, 'rollout');
    push(destination(arrRwy.start, hdg, stopKm), true, 0, 'stopped');
  } else {
    push(arr, true, 0, 'landed');
  }

  // Round every airborne corner into a constant-bank turn, so the heading changes smoothly.
  const radiusKm = opts.turnRadiusKm ?? turnRadiusKm(plan.cruiseKt || 110, opts.bankDeg ?? 20);
  const smooth = filletCorners(pts, radiusKm);
  pts.length = 0; pts.push(...smooth);

  // Cumulative distance and "time units" (distance / speed factor of the segment).
  let cum = 0, units = 0;
  pts[0].km = 0; pts[0].units = 0;
  for (let i = 1; i < pts.length; i++) {
    const leg = distanceKm(pts[i - 1], pts[i]);
    cum += leg; units += leg / Math.max(0.05, pts[i - 1].speed);
    pts[i].km = cum; pts[i].units = units;
  }
  const liftIdx = pts.findIndex(p => !p.ground);
  const tdIdx = pts.findLastIndex(p => !p.ground) + 1;
  const path = {
    flightId: flight.id, from: plan.from, to: plan.to, points: pts, totalKm: cum, totalUnits: units,
    liftoffKm: pts[liftIdx]?.km ?? 0, touchdownKm: pts[tdIdx]?.km ?? cum,
    finalKm: opts.finalKm ?? plan.finalKm ?? 6, circuit: !!plan.circuit,
    depElev, arrElev, topFt: plan.topFt ?? plan.cruiseFt, tocKm: plan.tocKm,
    depRunway: depRwy && depRwy.start.id, arrRunway: arrRwy && arrRwy.start.id,
  };
  path.climbFtPerKm = path.tocKm > 0 ? Math.max(150, (path.topFt - depElev) / path.tocKm) : 250;
  return path;
}

// Distance along the path for progress `frac` of the air time.
export function kmAt(path, frac) {
  const u = Math.min(1, Math.max(0, frac)) * path.totalUnits;
  const p = path.points;
  let i = 1;
  while (i < p.length - 1 && p[i].units < u) i++;
  const a = p[i - 1], b = p[i];
  const span = b.units - a.units;
  return span > 0 ? a.km + ((u - a.units) / span) * (b.km - a.km) : b.km;
}

function pointAtKm(path, km) {
  const p = path.points;
  const d = Math.min(path.totalKm, Math.max(0, km));
  let i = 1;
  while (i < p.length - 1 && p[i].km < d) i++;
  const a = p[i - 1], b = p[i];
  const leg = b.km - a.km;
  const pos = leg > 0 ? interpolate(a, b, (d - a.km) / leg) : { lat: b.lat, lon: b.lon };
  return { ...pos, seg: a };
}

/**
 * Where the aircraft should be at `km` along the path.
 * Returns lat/lon, the altitude as MSL feet and as feet above the runway, and
 * `aglWeight`: 1 near the runways (follow the real ground in the sim), 0 en route
 * (fly the planned MSL altitude). The sim driver blends the two.
 */
export function sampleAt(path, km) {
  const here = pointAtKm(path, km);
  const ahead = pointAtKm(path, Math.min(path.totalKm, km + 0.06));
  const behind = pointAtKm(path, Math.max(0, km - 0.06));
  const headingDeg = distanceKm(here, ahead) > 0.01 ? bearingDeg(here, ahead) : bearingDeg(behind, here);
  const onGround = km < path.liftoffKm || km >= path.touchdownKm - 1e-6;
  const sinceLift = km - path.liftoffKm, toTouch = path.touchdownKm - km;
  let altFt, aglFt, aglWeight;
  if (onGround) {
    altFt = km < path.liftoffKm ? path.depElev : path.arrElev;
    aglFt = 0; aglWeight = 1;
  } else {
    const climb = path.depElev + path.climbFtPerKm * sinceLift;
    const glide = path.arrElev + glideFt(toTouch);
    altFt = Math.min(path.topFt, climb, glide);
    const nearDep = sinceLift < toTouch;
    aglFt = altFt - (nearDep ? path.depElev : path.arrElev);
    const near = Math.min(sinceLift, toTouch);
    aglWeight = near <= 2.5 ? 1 : near >= 3.5 ? 0 : 3.5 - near;
  }
  const phase = km < path.liftoffKm ? (km <= 0 ? 'lined up' : 'takeoff roll')
    : km >= path.totalKm - 1e-6 ? 'stopped' : km >= path.touchdownKm ? 'rollout'
    : toTouch < (path.finalKm ?? 6) + 0.6 ? 'final' : sinceLift < (path.tocKm || 5) ? 'climb' : 'cruise';
  return { lat: here.lat, lon: here.lon, altFt, aglFt, aglWeight, headingDeg, onGround, phase, km };
}

// Progress (0..1 of air time) at game time `t`.
export function progressAt(flight, t) {
  const span = flight.touchdownAt - flight.airborneAt;
  return span > 0 ? (t - flight.airborneAt) / span : 1;
}
