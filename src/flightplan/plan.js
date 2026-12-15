// Flight planner: builds a real route between two airports from open data
// (OurAirports airports, runways and navaids). VFR aircraft hop between
// VORs/NDBs near the direct line; IFR types fly direct via navaids at an
// IFR altitude (airways come later, from the sim's own nav data).
// Output feeds the game (flight paths and timing), the hub, and .fms export.
import { distanceKm, bearingDeg, interpolate } from '../world/geo.js';

const KM_PER_NM = 1.852;
const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// Pick the runway end most aligned with `courseDeg` (no wind data yet, so we
// take off toward the route and land along the final course).
export function pickRunway(airport, courseDeg, minM = 0) {
  const ends = [];
  for (const r of airport.rwys || []) {
    if (r.m < minM) continue;
    for (const e of r.ends) {
      if (e.hdg === undefined && /^\d{2}/.test(e.id)) e.hdg = (+e.id.slice(0, 2) * 10) % 360;
      if (e.hdg !== undefined && !/^H/.test(e.id)) ends.push({ ...e, lengthM: r.m, surface: r.surf });
    }
  }
  if (!ends.length) return null;
  ends.sort((a, b) => angleDiff(a.hdg, courseDeg) - angleDiff(b.hdg, courseDeg) || b.lengthM - a.lengthM);
  return ends[0];
}

// Cruise altitude: VFR uses thousands + 500, IFR whole thousands; odd for
// eastbound (0-179), even for westbound. True course stands in for magnetic.
export function cruiseAltitude(type, depElev, arrElev, routeKm, courseDeg) {
  const ground = Math.max(depElev, arrElev);
  const east = courseDeg < 180;
  if (type.kind === 'helicopter') return Math.round((ground + Math.min(type.cruiseAltFt, 500 + routeKm * 30)) / 100) * 100;
  // Short legs can't use the full cruise height: ~20 ft per km for VFR pistons, ~25 for IFR types.
  const reach = type.rules === 'VFR' ? ground + 1000 + routeKm * 20 : 4000 + routeKm * 25;
  const target = Math.max(ground + 1500, Math.min(type.cruiseAltFt, reach));
  const maxTh = Math.ceil(type.cruiseAltFt / 1000);
  let th = Math.floor(target / 1000);
  if ((th % 2 === 1) !== east) th = th + 1 <= maxTh ? th + 1 : th - 1;
  while (th * 1000 < ground + 1000) th += 2;
  return type.rules === 'VFR' ? Math.min(th * 1000 + 500, 17500) : th * 1000;
}

// Navaid hopping: sample the direct line every `stepKm`, take the nearest VOR
// (or NDB) to each sample if it keeps the detour small.
function navaidWaypoints(navaids, dep, arr, directKm, type) {
  if (!navaids || directKm < 60) return [];
  const stepKm = type.rules === 'VFR' ? 90 : 220;
  const n = Math.floor(directKm / stepKm);
  const picks = [];
  for (let i = 1; i <= n; i++) {
    const f = i / (n + 1);
    const p = interpolate(dep, arr, f);
    const near = navaids.near(p, Math.min(40, stepKm * 0.35))
      .sort((a, b) => (a.navaid.type === 'VOR' ? 0 : 25) + a.km - ((b.navaid.type === 'VOR' ? 0 : 25) + b.km));
    const nv = near[0]?.navaid;
    if (nv && !picks.includes(nv)) picks.push(nv);
  }
  // Drop any pick that adds more than 8% to its neighbours' leg.
  const pts = [dep, ...picks, arr];
  const kept = [];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = kept.at(-1) || dep, cur = pts[i], next = pts[i + 1];
    const detour = distanceKm(prev, cur) + distanceKm(cur, next) - distanceKm(prev, next);
    if (detour <= 0.08 * distanceKm(prev, next) + 2) kept.push(cur);
  }
  return kept;
}

export function planFlight({ from, to, type, navaids }) {
  const directKm = distanceKm(from, to);
  const course = bearingDeg(from, to);
  const finalCourse = bearingDeg(interpolate(from, to, 0.9), to);
  const depRwy = type.kind === 'helicopter' ? null : pickRunway(from, course, type.minRunwayM);
  const arrRwy = type.kind === 'helicopter' ? null : pickRunway(to, finalCourse, type.minRunwayM);
  const navs = navaidWaypoints(navaids, from, to, directKm, type);

  const points = [
    { kind: 'airport', ident: from.code, name: from.name, lat: from.lat, lon: from.lon, elev: from.elev },
    ...navs.map(n => ({ kind: n.type.toLowerCase(), ident: n.ident, name: n.name, lat: n.lat, lon: n.lon, freqKhz: n.freqKhz })),
    { kind: 'airport', ident: to.code, name: to.name, lat: to.lat, lon: to.lon, elev: to.elev },
  ];
  let cum = 0;
  for (let i = 0; i < points.length; i++) {
    if (i) {
      const legKm = distanceKm(points[i - 1], points[i]);
      cum += legKm;
      points[i].legKm = +legKm.toFixed(1);
      points[i].courseDeg = Math.round(bearingDeg(points[i - 1], points[i]));
    }
    points[i].cumKm = +cum.toFixed(1);
  }
  const routeKm = cum;
  const cruiseFt = cruiseAltitude(type, from.elev, to.elev, routeKm, course);

  // Vertical profile at 80% of cruise speed in the climb and descent.
  const climbKmh = type.cruiseKmh * 0.8;
  let tocKm = (((cruiseFt - from.elev) / type.climbFpm) / 60) * climbKmh;
  let todKm = (((cruiseFt - to.elev) / type.descentFpm) / 60) * climbKmh;
  let topFt = cruiseFt;
  if (tocKm + todKm > routeKm) { // short hop: never reaches cruise
    const k = routeKm / (tocKm + todKm);
    tocKm *= k; todKm *= k;
    topFt = Math.round(from.elev + (cruiseFt - from.elev) * k);
  }
  for (const p of points.slice(1, -1)) p.altFt = Math.round(altitudeAt({ cumKm: p.cumKm, routeKm, tocKm, todKm, topFt, depElev: from.elev, arrElev: to.elev }));

  const airMin = (routeKm / type.cruiseKmh) * 60 + 4; // + a few minutes for climb and approach
  const reserveMin = type.rules === 'VFR' ? 45 : 45 + 30; // VFR 45 min; IFR adds an alternate allowance
  const tripFuelKg = Math.round((airMin / 60) * type.fuelKgH);
  const reserveFuelKg = Math.round((reserveMin / 60) * type.fuelKgH);
  const routeString = [
    depRwy ? `${from.code}/${depRwy.id}` : from.code,
    ...navs.map(n => n.ident),
    arrRwy ? `${to.code}/${arrRwy.id}` : to.code,
  ].join(' DCT ');

  return {
    version: 1, rules: type.rules, aircraftType: type.id, icaoHint: type.icaoHint,
    from: from.code, to: to.code, depRunway: depRwy, arrRunway: arrRwy,
    directKm: +directKm.toFixed(1), routeKm: +routeKm.toFixed(1), routeNm: +(routeKm / KM_PER_NM).toFixed(1),
    cruiseFt, topFt, tocKm: +tocKm.toFixed(1), todKm: +todKm.toFixed(1),
    cruiseKt: Math.round(type.cruiseKmh / KM_PER_NM), eteMin: Math.round(airMin),
    fuel: { tripKg: tripFuelKg, reserveKg: reserveFuelKg, blockKg: tripFuelKg + reserveFuelKg + Math.round(type.fuelKgH / 12) },
    route: routeString, waypoints: points,
    notes: [
      depRwy || arrRwy ? 'Runways picked to line up with the route; there is no wind data yet.' : null,
      'Altitudes follow the hemispheric rule on true course; check terrain on the sim map before flying it yourself.',
    ].filter(Boolean),
  };
}

export function altitudeAt({ cumKm, routeKm, tocKm, todKm, topFt, depElev, arrElev }) {
  if (cumKm <= tocKm) return depElev + (topFt - depElev) * (tocKm ? cumKm / tocKm : 1);
  if (cumKm >= routeKm - todKm) return arrElev + (topFt - arrElev) * (todKm ? (routeKm - cumKm) / todKm : 1);
  return topFt;
}

// Position at fraction `f` (0..1) of the air time along the planned route.
export function positionOnPlan(plan, f) {
  const d = Math.min(1, Math.max(0, f)) * plan.routeKm;
  const wps = plan.waypoints;
  let i = 1;
  while (i < wps.length - 1 && wps[i].cumKm < d) i++;
  const a = wps[i - 1], b = wps[i];
  const leg = b.cumKm - a.cumKm;
  const p = leg > 0 ? interpolate(a, b, (d - a.cumKm) / leg) : { lat: b.lat, lon: b.lon };
  const altFt = altitudeAt({ cumKm: d, routeKm: plan.routeKm, tocKm: plan.tocKm, todKm: plan.todKm, topFt: plan.topFt, depElev: wps[0].elev, arrElev: wps.at(-1).elev });
  return { ...p, altFt, headingDeg: bearingDeg(p, b), phase: d < plan.tocKm ? 'climb' : d > plan.routeKm - plan.todKm ? 'descent' : 'cruise' };
}

// Point `km` from `p` on bearing `brg` (degrees true).
function offset(p, brg, km) {
  const R = 6371, d = km / R, b = (brg * Math.PI) / 180, la = (p.lat * Math.PI) / 180, lo = (p.lon * Math.PI) / 180;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: +((la2 * 180) / Math.PI).toFixed(6), lon: +((((lo2 * 180) / Math.PI + 540) % 360) - 180).toFixed(6) };
}

// A VFR traffic circuit: take off, fly the pattern at 1,000 ft above the field and land on
// the same runway. Left-hand by default. For short local flights and ride-along tests.
export function planCircuit({ airport, type, runwayId = null, rightHand = null }) {
  const ends = [];
  for (const r of airport.rwys || []) for (const e of r.ends) if (e.hdg !== undefined && !/^H/.test(e.id) && r.m >= (type.minRunwayM || 0)) ends.push({ ...e, lengthM: r.m, surface: r.surf });
  const rwy = ends.find(e => e.id === runwayId) || ends.sort((a, b) => b.lengthM - a.lengthM)[0];
  if (!rwy) throw new Error(`${airport.code} has no runway for a circuit`);
  // Right-hand where the left side has higher ground would be better; for now LOWS 15 flies right-hand (Gaisberg is east).
  if (rightHand === null) rightHand = airport.code === 'LOWS' && rwy.id === '15';
  const hdg = rwy.hdg, side = rightHand ? 90 : -90, lenKm = rwy.lengthM / 1000, wideKm = 1.85; // about 1 nm out
  const patternFt = Math.round((airport.elev + 1000) / 100) * 100;
  const T = { lat: rwy.lat, lon: rwy.lon };
  const along = (km, out = 0) => { const p = offset(T, hdg, km); return out ? offset(p, hdg + side, out) : p; };
  const legs = [
    { ident: 'XWIND', ...along(lenKm + 1.0) },
    { ident: 'DNWND', ...along(lenKm + 1.0, wideKm) },
    { ident: 'ABEAM', ...along(-1.5, wideKm) },
    { ident: 'BASE', ...along(-2.5, wideKm) },
  ];
  const points = [
    { kind: 'airport', ident: airport.code, name: airport.name, lat: airport.lat, lon: airport.lon, elev: airport.elev },
    ...legs.map(l => ({ kind: 'latlon', ident: l.ident, lat: l.lat, lon: l.lon, altFt: patternFt })),
    { kind: 'airport', ident: airport.code, name: airport.name, lat: airport.lat, lon: airport.lon, elev: airport.elev },
  ];
  let cum = 0;
  points.forEach((p, i) => {
    if (i) { const leg = distanceKm(points[i - 1], p); cum += leg; p.legKm = +leg.toFixed(1); p.courseDeg = Math.round(bearingDeg(points[i - 1], p)); }
    p.cumKm = +cum.toFixed(1);
  });
  const climbKmh = type.cruiseKmh * 0.8;
  const tocKm = +((((patternFt - airport.elev) / type.climbFpm) / 60) * climbKmh).toFixed(1);
  const airMin = (cum / type.cruiseKmh) * 60 + 2;
  return {
    version: 1, rules: 'VFR', aircraftType: type.id, icaoHint: type.icaoHint, circuit: true,
    from: airport.code, to: airport.code, depRunway: rwy, arrRunway: rwy,
    directKm: 0, routeKm: +cum.toFixed(1), routeNm: +(cum / KM_PER_NM).toFixed(1),
    cruiseFt: patternFt, topFt: patternFt, tocKm, todKm: tocKm, finalKm: 2.5,
    cruiseKt: Math.round(type.cruiseKmh / KM_PER_NM), eteMin: Math.round(airMin),
    fuel: { tripKg: Math.round((airMin / 60) * type.fuelKgH), reserveKg: Math.round(0.75 * type.fuelKgH), blockKg: Math.round((airMin / 60 + 0.75) * type.fuelKgH) },
    route: `${airport.code}/${rwy.id} ${rightHand ? 'right' : 'left'}-hand circuit at ${patternFt.toLocaleString('en-US')} ft ${airport.code}/${rwy.id}`,
    waypoints: points,
    notes: [`Traffic circuit on runway ${rwy.id}, ${rightHand ? 'right' : 'left'}-hand, pattern altitude ${patternFt} ft.`],
  };
}
