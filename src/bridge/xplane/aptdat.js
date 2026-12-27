// Runway thresholds from X-Plane's own airport database (apt.dat), so the
// copilot lines up on the same runway the scenery draws.
import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

export const APT_DAT = folder => {
  const custom = join(folder, 'Custom Scenery', 'Global Airports', 'Earth nav data', 'apt.dat');
  const global = join(folder, 'Global Scenery', 'Global Airports', 'Earth nav data', 'apt.dat');
  return existsSync(custom) ? custom : global;
};

// Parses one apt.dat "100" (land runway) row into its two ends.
export function parseRunwayRow(line) {
  const t = line.trim().split(/\s+/);
  if (t[0] !== '100') return null;
  const width = Number(t[1]);
  const end = o => ({ id: t[o], lat: Number(t[o + 1]), lon: Number(t[o + 2]), displacedM: Number(t[o + 3]) });
  return { widthM: width, ends: [end(8), end(17)] };
}

// Taxi network and stands from the rows of one airport:
// { nodes: [{id, lat, lon}], edges: [{a, b, oneway, runway, size, name}],
//   stands: [{name, lat, lon, heading, kind, aircraft, size, operation}] }
export function parseTaxi(lines) {
  const nodes = [], edges = [], stands = [];
  let last = null;
  for (const line of lines) {
    const t = line.trim().split(/\s+/);
    if (t[0] === '1201') nodes.push({ id: t[4], lat: Number(t[1]), lon: Number(t[2]) });
    else if (t[0] === '1202') edges.push({ a: t[1], b: t[2], oneway: t[3] === 'oneway', runway: t[4] === 'runway', size: t[4]?.match(/^taxiway_([A-F])$/)?.[1] ?? null, name: t.slice(5).join(' ') });
    else if (t[0] === '1300') {
      last = { name: t.slice(6).join(' '), lat: Number(t[1]), lon: Number(t[2]), heading: Number(t[3]), kind: t[4], aircraft: (t[5] ?? '').split('|').filter(Boolean), size: null, operation: null };
      stands.push(last);
    } else if (t[0] === '1301' && last) { last.size = t[1]; last.operation = t[2]; }
    if (t[0] !== '1300') last = null;
  }
  return { nodes, edges, stands };
}

// All rows of one airport.
async function airportRows(folder, icao) {
  const rl = createInterface({ input: createReadStream(APT_DAT(folder), 'latin1'), crlfDelay: Infinity });
  const rows = [];
  let inside = false;
  try {
    for await (const line of rl) {
      if (/^(1|16|17)\s/.test(line)) {
        if (inside) break;
        inside = line.trim().split(/\s+/)[4] === icao;
        if (inside) rows.push(line);
      } else if (inside) rows.push(line);
    }
  } finally { rl.close(); }
  return rows;
}

// With `runways`, each as { a, b } ends.
export const findTaxi = async (folder, icao) => {
  const rows = await airportRows(folder, icao);
  return { ...parseTaxi(rows), runways: rows.map(parseRunwayRow).filter(Boolean).map(r => ({ a: r.ends[0], b: r.ends[1] })) };
};

// Finds the runway end `id` at airport `icao`: { id, lat, lon, displacedM, far: {lat, lon} }.
export async function findRunway(folder, icao, id) {
  for (const line of await airportRows(folder, icao)) {
    if (!line.startsWith('100 ')) continue;
    const r = parseRunwayRow(line);
    const i = r.ends.findIndex(e => e.id === id);
    if (i >= 0) return { ...r.ends[i], far: r.ends[1 - i], widthM: r.widthM };
  }
  throw new Error(`Runway ${id} at ${icao} not found in apt.dat`);
}

// Field elevation in feet, from the airport's header row.
export async function findElevation(folder, icao) {
  const head = (await airportRows(folder, icao)).find(l => /^1\s/.test(l));
  return Number(head?.trim().split(/\s+/)[1]) || 0;
}
