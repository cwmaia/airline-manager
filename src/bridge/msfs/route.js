// Reads a Flight Simulator .PLN and works out the points of its magenta line. The file only names the runways, the kind of
// visual pattern, its distance and its height; the points follow the same geometry as the simulator's own flight planner.
import { runwayEnd, leg } from './pilot.js';
const NM = 1852, FT = 3.28084, rad = Math.PI / 180;
const off = (p, hdg, m) => ({ x: p.x + Math.sin(hdg * rad) * m, y: p.y + Math.cos(hdg * rad) * m });
const tag = (t, n) => new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`).exec(t ?? '')?.[1]?.trim();
const SIDE = { LEFT: 'L', RIGHT: 'R', CENTER: 'C' };
const runway = t => { const n = tag(t, 'RunwayNumberFP'); return n ? `${n}${SIDE[(tag(t, 'RunwayDesignatorFP') ?? '').toUpperCase()] ?? ''}` : null; };
const pattern = (t, name) => { const b = tag(t, `${name}VisualPattern`); return b ? { type: tag(b, `${name}VisualPatternType`), nm: Number(tag(b, 'VisualPatternDistance')), ft: Number(tag(b, 'VisualPatternAltitude')), side: tag(b, 'VisualPatternSide')?.toLowerCase() ?? null } : null; };
const degrees = t => { const m = /([NSEW])\s*(\d+)\D+(\d+)\D+([\d.]+)/i.exec(t); return m ? (/[SW]/i.test(m[1]) ? -1 : 1) * (Number(m[2]) + m[3] / 60 + m[4] / 3600) : NaN; };

export function readPlan(xml) {
  const d = tag(xml, 'DepartureDetails'), a = tag(xml, 'ArrivalDetails'), p = tag(xml, 'ApproachDetails'), cruise = Number(tag(xml, 'CruisingAlt'));
  if (!tag(xml, 'DepartureID') || !tag(xml, 'DestinationID')) throw new Error('That file has no departure or destination.');
  const points = [...xml.matchAll(/<ATCWaypoint(?:\s+id="([^"]*)")?[^>]*>([\s\S]*?)<\/ATCWaypoint>/g)].map(([, id, t]) => { const w = tag(t, 'WorldPosition')?.split(','); return { name: tag(t, 'ICAOIdent') ?? id ?? 'point', lat: w ? degrees(w[0]) : null, lon: w ? degrees(w[1]) : null }; });
  return { from: tag(xml, 'DepartureID'), to: tag(xml, 'DestinationID'), dep: runway(d), arr: runway(p) ?? runway(a), exit: pattern(d, 'Departure'), entry: pattern(p, 'Approach'), procedure: tag(p, 'ApproachTypeFP') ?? null, cruise: cruise > 0 && cruise < 45000 ? cruise : null, points };
}

// The corners of the visual pattern round one runway end, as the simulator draws them
export function corners(rwy, { nm, ft, side }) {
  const d = nm * NM, turn = side === 'right' ? 90 : -90, big = rwy.len * FT >= 3000 && (rwy.wid ?? 0) * FT >= 80, lift = big ? rwy.len - 1095 / FT : rwy.len * 0.75, land = big ? 1095 / FT : rwy.len * 0.25;
  const iclb = off(rwy.thr, rwy.hdg, lift + d), final = off(rwy.thr, rwy.hdg, -d), base = off(final, rwy.hdg + turn, d), len = lift - land + 2 * d, down = off(base, rwy.hdg, len);
  return { d, turn, len, iclb, final, base, down, top: rwy.elev + ft };
}

// the point of the line a-b nearest to p, or null when that lies outside a-b
const beside = (a, b, p) => { const g = leg(a, b, p); return g.along > 0 && g.along < g.len ? off(a, g.crs, g.along) : null; };
export const EXITS = ['Initial Climb', 'Straight', 'Pattern Turn', 'Pattern Turn Into Downwind', 'Downwind', 'Base', 'Base Into Pattern', 'Overhead'];
export const ENTRIES = ['Downwind Inside', 'Downwind', 'Downwind 45', 'Downwind Second 45', 'Base', 'Final', 'Long Final', 'Teardrop', 'Reverse Teardrop'];

// -> [{ name, x, y, alt }] in flight order, ending at the landing runway. Refuses what it does not know instead of flying something else.
export function planRoute(plan, from, to, xy) {
  const dep = runwayEnd(from, plan.dep, xy), arr = runwayEnd(to, plan.arr, xy), out = [];
  if (!dep) throw new Error(`I find no runway ${plan.dep} at ${plan.from}.`); if (!arr) throw new Error(`I find no runway ${plan.arr} at ${plan.to}.`);
  if (plan.exit?.type && !EXITS.includes(plan.exit.type)) throw new Error(`I do not know the departure "${plan.exit.type}" yet.`);
  if (plan.entry && !ENTRIES.includes(plan.entry.type)) throw new Error(plan.entry.type ? `I do not know the pattern entry "${plan.entry.type}" yet.` : 'The plan does not say which pattern entry it uses.');
  if (plan.procedure) throw new Error(`I cannot fly the ${plan.procedure} approach in this plan yet.`);
  if (plan.exit?.type || plan.exit?.nm > 0) {                                                  // no type but a distance: the map draws ICLB and STRHT
    const c = corners(dep, plan.exit); out.push({ name: 'ICLB', ...c.iclb });
    const w = plan.points[0], next = w && w.lat !== null ? xy(w.lat, w.lon) : xy(to.lat, to.lon);
    if (plan.exit.type?.startsWith('Pattern Turn')) { out.push({ name: 'PTRN1', ...off(c.iclb, dep.hdg + c.turn / 2, c.d), alt: c.top }); if (plan.exit.type !== 'Pattern Turn') out.push({ name: 'PTRN2', ...off(c.base, dep.hdg, c.len / 2), alt: c.top }); }
    else if (!plan.exit.type || plan.exit.type === 'Straight') out.push({ name: 'STRHT', ...off(c.iclb, dep.hdg, c.d) });
    else if (plan.exit.type !== 'Initial Climb') {
      out.push({ name: 'DDWND', ...c.down, alt: c.top });
      if (plan.exit.type.startsWith('Base')) out.push({ name: 'DBASE', ...c.base, alt: c.top });
      const q = plan.exit.type === 'Base Into Pattern' && beside(c.base, c.final, next); if (q) out.push({ name: 'BPROJ', ...q });
      if (plan.exit.type === 'Overhead') out.push({ name: 'HDWND', ...off(off(dep.thr, dep.hdg, dep.len / 2), dep.hdg + c.turn, c.d) });
    }
  }
  for (const p of plan.points) { if (p.lat === null) throw new Error(`I cannot place the point ${p.name} yet.`); out.push({ name: p.name, ...xy(p.lat, p.lon) }); }
  if (!plan.entry) throw new Error('This plan has no pattern at the end.');
  const c = corners(arr, plan.entry), half = arr.elev + Math.max(50, plan.entry.ft / 2), t = plan.entry.type, full = t === 'Downwind';
  const mid = off(arr.thr, arr.hdg, arr.len / 2), high = c.top + 500;
  // across the field 500 ft above the pattern, back round and down into the middle of the downwind
  if (t === 'Reverse Teardrop') out.push({ name: 'TRDP1', ...off(mid, arr.hdg + c.turn, c.d), alt: high }, { name: 'TRDP2', ...off(mid, arr.hdg - c.turn, c.d), alt: high, over: true },
    { name: 'TRDP3', ...off(mid, arr.hdg - c.turn / 2, c.d), alt: high, turn: c.turn < 0 ? 'left' : 'right' }, { name: 'TRDP4', ...off(mid, arr.hdg + c.turn, c.d), alt: c.top });
  else if (full) out.push({ name: 'EDWND', ...off(c.down, arr.hdg, c.d) }, { name: 'DWIND', ...c.down, alt: c.top });
  else if (t === 'Downwind 45' || t === 'Downwind Second 45') { const q = off(c.down, arr.hdg + 180, c.len * (t === 'Downwind 45' ? 0.25 : 0.75)); out.push({ name: 'EDW45', ...off(q, arr.hdg + c.turn / 2, c.d) }, { name: 'DW45', ...q }); }
  // over the field at the second point, twice as far out, and back in at 45 degrees; it turns the other way round
  else if (t === 'Teardrop') { const q = off(mid, arr.hdg + c.turn, c.d); out.push({ name: 'TRDP1', ...off(mid, arr.hdg - c.turn, c.d), alt: high }, { name: 'TRDP2', ...off(mid, arr.hdg + c.turn, 2 * c.d), alt: high, over: true }, { name: 'TRDP3', ...off(q, arr.hdg + c.turn / 2, c.d), turn: c.turn < 0 ? 'right' : 'left' }, { name: 'TRDP4', ...q, alt: c.top }); }
  // on a right hand pattern the planner has the test the wrong way round and draws the point outside the crosswind; so do we, it is its line
  else if (t === 'Downwind Inside') { const w = plan.points.at(-1), p = w && w.lat !== null ? xy(w.lat, w.lon) : xy(from.lat, from.lon), a = off(c.down, arr.hdg + c.turn, -c.d), g = leg(a, c.down, p), on = g.along > 0 && g.along < g.len, q = (c.turn < 0 ? on : !on) && off(a, g.crs, g.along); if (q) out.push({ name: 'DPROJ', ...q }); out.push({ name: 'DWIND', ...c.down, alt: c.top }); }
  if (t === 'Long Final') out.push({ name: 'LFINL', ...off(c.final, arr.hdg, -1.5 * c.d), alt: half + 1.5 * c.d * Math.tan(3 * rad) * FT });
  if (t.startsWith('Downwind') || t === 'Base' || t.endsWith('Teardrop')) out.push({ name: 'BASE', ...c.base, alt: c.top });
  out.push({ name: 'FINAL', ...c.final, alt: half }, { name: `RW${arr.name}`, ...arr.thr, alt: arr.elev + 50 });
  return { dep, arr, points: out, height: c.top, high: out.some(q => q.alt === high) ? high : c.top };
}

// every leg against the ground, `heights` from terrain.js: the highest ground within `reach` metres
export async function checkRoute(route, toLatLon, heights, { reach = 926, cruise = route.high } = {}) {
  const legs = []; let a = { name: `RW${route.dep.name}`, ...route.dep.far }, was = cruise;
  for (const b of route.points) {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 300)), end = b.alt ?? cruise, line = Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n }));
    const g = await heights(line.map(p => toLatLon(p)), reach), room = g.map((h, i) => was + (end - was) * i / n - h), k = room.indexOf(Math.min(...room));
    legs.push({ from: a.name, to: b.name, km: +(leg(a, b, a).len / 1000).toFixed(1), crs: Math.round(leg(a, b, a).crs), ground: Math.round(Math.max(...g)), least: Math.round(room[k]), at: toLatLon(line[k]) }); a = b; was = end;
  }
  return legs;
}
