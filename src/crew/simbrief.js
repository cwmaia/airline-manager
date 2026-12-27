// SimBrief: fetch the pilot's latest flight plan (OFP) and turn it into what
// the crew needs: an X-Plane .fms route, fuel and payload for the sim, and a
// short briefing. The fetcher is public and needs only a username or pilot ID.
// https://developers.navigraph.com/docs/simbrief/fetching-ofp-data

export const FETCH_URL = 'https://www.simbrief.com/api/xml.fetcher.php';

const LB_TO_KG = 0.45359237;
const asList = v => (Array.isArray(v) ? v : v ? [v] : []);
const num = v => (v === undefined || v === null || v === '' ? null : Number(v));

export async function fetchLatestOfp({ username, pilotId }, fetchImpl = fetch) {
  const q = pilotId ? `userid=${encodeURIComponent(pilotId)}` : username ? `username=${encodeURIComponent(username)}` : null;
  if (!q) throw new Error('Add your SimBrief username or pilot ID in Settings first');
  const r = await fetchImpl(`${FETCH_URL}?${q}&json=v2`);
  const body = await r.text();
  let j;
  try { j = JSON.parse(body); } catch { j = null; }
  if (!r.ok || !j) {
    const msg = j?.fetch?.status || body.match(/<status>([^<]+)<\/status>/)?.[1] || `HTTP ${r.status}`;
    throw new Error(`SimBrief said: ${msg}`);
  }
  return j;
}

// v2 sends an ISO time; older layouts sent Unix seconds.
function generatedAt(v) {
  if (!v) return null;
  const d = /^\d+$/.test(String(v)) ? new Date(Number(v) * 1000) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const KIND = { apt: 'airport', vor: 'vor', ndb: 'ndb', wpt: 'fix' };

// OFP JSON → our plan shape (the one toFms writes) plus the numbers the crew uses.
export function ofpToPlan(ofp) {
  const o = ofp.origin ?? {}, d = ofp.destination ?? {};
  const units = ofp.params?.units === 'kgs' ? 'kgs' : 'lbs';
  const kg = v => (v === null ? null : Math.round(units === 'kgs' ? v : v * LB_TO_KG));
  const cruiseFt = num(ofp.general?.initial_altitude);
  const fixes = asList(Array.isArray(ofp.navlog) ? ofp.navlog : ofp.navlog?.fix).filter(f => !['TOC', 'TOD'].includes(f.ident) && f.type !== 'apt');
  const waypoints = [
    { kind: 'airport', ident: o.icao_code, lat: num(o.pos_lat), lon: num(o.pos_long), elev: num(o.elevation) ?? 0 },
    ...fixes.map(f => ({
      kind: KIND[f.type] ?? 'latlon',
      ident: KIND[f.type] ? f.ident : (f.ident || 'WPT').slice(0, 7),
      lat: num(f.pos_lat), lon: num(f.pos_long),
      altFt: num(f.altitude_feet) ?? cruiseFt,
      sidStar: f.is_sid_star === '1' || f.is_sid_star === 1,
    })),
    { kind: 'airport', ident: d.icao_code, lat: num(d.pos_lat), lon: num(d.pos_long), elev: num(d.elevation) ?? 0 },
  ];
  if (!o.icao_code || !d.icao_code || waypoints.some(w => !Number.isFinite(w.lat) || !Number.isFinite(w.lon))) {
    throw new Error('The SimBrief plan is missing airports or waypoint positions');
  }
  return {
    from: o.icao_code, to: d.icao_code,
    depRunway: o.plan_rwy ? { id: o.plan_rwy } : null,
    arrRunway: d.plan_rwy ? { id: d.plan_rwy } : null,
    cruiseFt,
    waypoints,
    route: ofp.general?.route ?? '',
    aircraft: ofp.aircraft?.icaocode ?? ofp.aircraft?.icao_code ?? null,
    callsign: ofp.atc?.callsign ?? null,
    fuelKg: { ramp: kg(num(ofp.fuel?.plan_ramp)), takeoff: kg(num(ofp.fuel?.plan_takeoff)), landing: kg(num(ofp.fuel?.plan_landing)) },
    payloadKg: kg(num(ofp.weights?.payload)),
    generatedAt: generatedAt(ofp.params?.time_generated),
    source: 'simbrief',
  };
}

// The same trip with other runways and without the plan's departure and arrival
// procedures, which belong to the runways SimBrief picked.
export function replan(plan, { dep, arr, direct } = {}) {
  const out = { ...plan };
  if (dep) out.depRunway = { id: String(dep) };
  if (arr) out.arrRunway = { id: String(arr) };
  if (direct) out.waypoints = plan.waypoints.filter((w, i, all) => i === 0 || i === all.length - 1 || !w.sidStar);
  return out;
}

export function briefing(plan) {
  const parts = [`${plan.callsign ? plan.callsign + ': ' : ''}${plan.from}${plan.depRunway ? ' runway ' + plan.depRunway.id : ''} to ${plan.to}${plan.arrRunway ? ' runway ' + plan.arrRunway.id : ''}`];
  if (plan.cruiseFt) parts.push(`cruise ${plan.cruiseFt} ft`);
  if (plan.fuelKg.ramp) parts.push(`fuel ${plan.fuelKg.ramp} kg`);
  if (plan.payloadKg !== null) parts.push(`payload ${plan.payloadKg} kg`);
  parts.push(`${plan.waypoints.length - 2} waypoints`);
  return parts.join(', ');
}

// Reads a downloaded SimBrief XML plan into the shape its JSON has: repeated
// elements become arrays, empty ones {}. SimBrief uses no attributes we need.
export function parseOfpXml(xml) {
  const entity = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const text = t => t.replace(/&(\w+);/g, (m, k) => entity[k] ?? m).trim();
  const root = {}, stack = [{ node: root, text: '' }];
  for (const [, cdata, close, name, empty, chars] of xml.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>|<(?:[?!][^>]*|(\/?)([\w.:-]+)[^>]*?(\/?))>|([^<]+)/g)) {
    const top = stack.at(-1);
    if (cdata !== undefined) top.text += cdata;
    else if (chars !== undefined) top.text += text(chars) ? chars : '';
    else if (name && !close) {
      stack.push({ name, node: {}, text: '' });
      if (empty) add(stack.pop());
    } else if (name) {
      if (top.name !== name) throw new Error(`The plan file is damaged near <${name}>`);
      add(stack.pop());
    }
  }
  function add({ name, node, text: t }) {
    const value = Object.keys(node).length ? node : t ? text(t) : {}, parent = stack.at(-1).node;
    if (name in parent) parent[name] = [parent[name]].flat().concat([value]); else parent[name] = value;
  }
  if (!root.OFP) throw new Error('This is not a SimBrief plan file');
  return root.OFP;
}
