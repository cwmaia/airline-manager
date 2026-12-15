#!/usr/bin/env node
// Builds data/airports.json and data/navaids.json from OurAirports (public domain):
// https://ourairports.com/data/
// Usage: node scripts/import-airports.mjs [folder-or-base-url holding airports.csv, runways.csv, navaids.csv]
// Keeps large and medium airports, small airports with scheduled service, and other
// small airports with an open runway of at least 700 m (for light aircraft hops).
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SRC = process.argv[2] || 'https://raw.githubusercontent.com/davidmegginson/ourairports-data/main';
const MIN_SMALL_RWY_M = 700;
const FT = 0.3048;

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.length === head.length).map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const load = async name => parseCsv(/^https?:/.test(SRC) ? await (await fetch(`${SRC}/${name}`)).text() : await readFile(join(SRC, name), 'utf8'));

const [airports, runways, navaids] = await Promise.all([load('airports.csv'), load('runways.csv'), load('navaids.csv')]);

const rwByAirport = new Map();
for (const r of runways) {
  if (r.closed === '1' || !r.length_ft) continue;
  const end = p => (r[`${p}_ident`] ? {
    id: r[`${p}_ident`],
    lat: r[`${p}_latitude_deg`] ? +(+r[`${p}_latitude_deg`]).toFixed(5) : undefined,
    lon: r[`${p}_longitude_deg`] ? +(+r[`${p}_longitude_deg`]).toFixed(5) : undefined,
    hdg: r[`${p}_heading_degT`] ? Math.round(+r[`${p}_heading_degT`]) : undefined,
  } : null);
  const list = rwByAirport.get(r.airport_ident) || [];
  list.push({ m: Math.round(+r.length_ft * FT), surf: (r.surface || '').toUpperCase().slice(0, 4), ends: [end('le'), end('he')].filter(Boolean) });
  rwByAirport.set(r.airport_ident, list);
}

const SIZE = { large_airport: 3, medium_airport: 2, small_airport: 1 };
const out = [];
for (const a of airports) {
  const size = SIZE[a.type];
  if (!size) continue;
  const scheduled = a.scheduled_service === 'yes';
  const rws = (rwByAirport.get(a.ident) || []).filter(r => r.ends.length).sort((x, y) => y.m - x.m);
  const longest = rws[0]?.m || 0;
  if (size === 1 && !scheduled && longest < MIN_SMALL_RWY_M) continue;
  const code = a.icao_code || a.gps_code || a.ident;
  if (!code || code.length > 4) continue;
  out.push({
    code, iata: a.iata_code || undefined, name: a.name, city: a.municipality || undefined, country: a.iso_country,
    lat: +(+a.latitude_deg).toFixed(4), lon: +(+a.longitude_deg).toFixed(4), elev: a.elevation_ft ? +a.elevation_ft : 0,
    size: scheduled && size < 3 ? size + 0.5 : size, rwyM: longest, rwys: rws.slice(0, 4),
  });
}
const seen = new Set();
const uniq = out.filter(a => !seen.has(a.code) && seen.add(a.code)).sort((a, b) => a.code.localeCompare(b.code));
await writeFile(new URL('../data/airports.json', import.meta.url), JSON.stringify(uniq));

const NAV_TYPES = { VOR: 'VOR', 'VOR-DME': 'VOR', VORTAC: 'VOR', NDB: 'NDB', 'NDB-DME': 'NDB' };
const navs = navaids.filter(n => NAV_TYPES[n.type] && n.latitude_deg).map(n => [
  n.ident, NAV_TYPES[n.type], +(+n.latitude_deg).toFixed(4), +(+n.longitude_deg).toFixed(4),
  +n.frequency_khz || 0, n.name, n.iso_country,
]);
await writeFile(new URL('../data/navaids.json', import.meta.url), JSON.stringify(navs));
console.log(`wrote ${uniq.length} airports and ${navs.length} navaids`);
