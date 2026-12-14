#!/usr/bin/env node
// Builds data/airports.json from OurAirports (public domain): https://ourairports.com/data/
// Usage: node scripts/import-airports.mjs [path-or-url-to-airports.csv]
// Keeps large and medium airports plus small airports with scheduled service.
import { readFile, writeFile } from 'node:fs/promises';

const SRC = process.argv[2] || 'https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv';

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
  return rows;
}

const text = /^https?:/.test(SRC) ? await (await fetch(SRC)).text() : await readFile(SRC, 'utf8');
const [head, ...rows] = parseCsv(text);
const ix = Object.fromEntries(head.map((h, i) => [h, i]));
const SIZE = { large_airport: 3, medium_airport: 2, small_airport: 1 };
const out = [];
for (const r of rows) {
  const size = SIZE[r[ix.type]];
  if (!size) continue;
  const scheduled = r[ix.scheduled_service] === 'yes';
  if (size === 1 && !scheduled) continue;
  const code = r[ix.icao_code] || r[ix.gps_code] || r[ix.ident];
  if (!code || code.length > 4) continue;
  out.push({
    code,
    iata: r[ix.iata_code] || undefined,
    name: r[ix.name],
    city: r[ix.municipality] || undefined,
    country: r[ix.iso_country],
    lat: +(+r[ix.latitude_deg]).toFixed(4),
    lon: +(+r[ix.longitude_deg]).toFixed(4),
    elev: r[ix.elevation_ft] ? +r[ix.elevation_ft] : 0,
    size: scheduled && size < 3 ? size + 0.5 : size,
  });
}
const seen = new Set();
const uniq = out.filter(a => !seen.has(a.code) && seen.add(a.code));
uniq.sort((a, b) => a.code.localeCompare(b.code));
await writeFile(new URL('../data/airports.json', import.meta.url), JSON.stringify(uniq));
console.log(`wrote ${uniq.length} airports to data/airports.json`);
