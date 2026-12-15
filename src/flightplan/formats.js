// Flight plan file formats: X-Plane .fms (v1100, read by X-Plane 11 and 12)
// and import of Little Navmap .lnmpln, so plans can come from the open-source
// Little Navmap planner as well as from our own planner.

const DAY = 86_400_000;
const AIRAC_EPOCH = Date.UTC(2025, 0, 23); // cycle 2501 became effective on 23 Jan 2025

// AIRAC cycle id (YYNN) in force at `t`.
export function airacCycle(t = Date.now()) {
  const n = Math.floor((t - AIRAC_EPOCH) / (28 * DAY));
  const eff = AIRAC_EPOCH + n * 28 * DAY;
  const year = new Date(eff).getUTCFullYear();
  const firstOfYear = AIRAC_EPOCH + Math.ceil((Date.UTC(year, 0, 1) - AIRAC_EPOCH) / (28 * DAY)) * 28 * DAY;
  const idx = Math.round((eff - firstOfYear) / (28 * DAY)) + 1;
  return `${String(year).slice(2)}${String(idx).padStart(2, '0')}`;
}

const TYPE_CODE = { airport: 1, ndb: 2, vor: 3, fix: 11, latlon: 28 };
const f6 = n => Number(n).toFixed(6);

export function toFms(plan, t = Date.now()) {
  const wps = plan.waypoints;
  const lines = ['I', '1100 Version', `CYCLE ${airacCycle(t)}`, `ADEP ${plan.from}`];
  if (plan.depRunway) lines.push(`DEPRWY RW${plan.depRunway.id}`);
  lines.push(`ADES ${plan.to}`);
  if (plan.arrRunway) lines.push(`DESRWY RW${plan.arrRunway.id}`);
  lines.push(`NUMENR ${wps.length}`);
  wps.forEach((w, i) => {
    const via = i === 0 ? 'ADEP' : i === wps.length - 1 ? 'ADES' : 'DRCT';
    const alt = w.kind === 'airport' ? w.elev : w.altFt ?? plan.cruiseFt;
    lines.push(`${TYPE_CODE[w.kind] ?? 28} ${w.ident} ${via} ${f6(alt)} ${f6(w.lat)} ${f6(w.lon)}`);
  });
  return lines.join('\n') + '\n';
}

// Parses .fms v1100 (and the older v3 layout loosely) into a plain waypoint list.
export function parseFms(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!/^[IA]$/.test(lines[0] || '')) throw new Error('Not an X-Plane .fms file');
  const head = {};
  const wps = [];
  const KIND = { 1: 'airport', 2: 'ndb', 3: 'vor', 11: 'fix', 28: 'latlon' };
  for (const l of lines.slice(2)) {
    const m = l.match(/^(\d+)\s+(\S+)\s+(\S+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/);
    if (m && KIND[m[1]]) { wps.push({ kind: KIND[m[1]], ident: m[2], via: m[3], altFt: Math.round(+m[4]), lat: +m[5], lon: +m[6] }); continue; }
    const [k, ...v] = l.split(/\s+/);
    head[k] = v.join(' ');
  }
  if (wps.length < 2) throw new Error('The .fms file has fewer than two waypoints');
  return {
    from: head.ADEP || head.DEP || wps[0].ident, to: head.ADES || head.DES || wps.at(-1).ident,
    depRunway: head.DEPRWY?.replace(/^RW/, '') || null, arrRunway: head.DESRWY?.replace(/^RW/, '') || null,
    cycle: head.CYCLE || null, waypoints: wps, source: 'fms',
  };
}

// Little Navmap .lnmpln (XML). Reads the waypoint list only.
export function parseLnmpln(text) {
  if (!/<LittleNavmap/i.test(text)) throw new Error('Not a Little Navmap .lnmpln file');
  const wps = [];
  for (const m of text.matchAll(/<Waypoint>([\s\S]*?)<\/Waypoint>/g)) {
    const x = m[1];
    const tag = t => x.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1];
    const pos = x.match(/<Pos\s+Lon="(-?[\d.]+)"\s+Lat="(-?[\d.]+)"(?:\s+Alt="(-?[\d.]+)")?/);
    if (!pos) continue;
    const type = (tag('Type') || '').toUpperCase();
    wps.push({
      kind: type === 'AIRPORT' ? 'airport' : type === 'VOR' ? 'vor' : type === 'NDB' ? 'ndb' : type === 'WAYPOINT' ? 'fix' : 'latlon',
      ident: tag('Ident') || 'WPT', name: tag('Name'), lat: +pos[2], lon: +pos[1], altFt: pos[3] ? Math.round(+pos[3]) : undefined,
    });
  }
  if (wps.length < 2) throw new Error('The .lnmpln file has fewer than two waypoints');
  const cruise = text.match(/<CruisingAlt>([\d.]+)<\/CruisingAlt>/)?.[1];
  return { from: wps[0].ident, to: wps.at(-1).ident, cruiseFt: cruise ? Math.round(+cruise) : null, waypoints: wps, source: 'lnmpln' };
}

export function parsePlanFile(text) {
  return /<LittleNavmap/i.test(text) ? parseLnmpln(text) : parseFms(text);
}
