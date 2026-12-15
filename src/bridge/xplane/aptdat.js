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

// Finds the runway end `id` at airport `icao`: { id, lat, lon, displacedM, far: {lat, lon} }.
export async function findRunway(folder, icao, id) {
  const rl = createInterface({ input: createReadStream(APT_DAT(folder), 'latin1'), crlfDelay: Infinity });
  let inside = false;
  try {
    for await (const line of rl) {
      if (/^(1|16|17)\s/.test(line)) {
        if (inside) break;
        inside = line.trim().split(/\s+/)[4] === icao;
        continue;
      }
      if (!inside || !line.startsWith('100 ')) continue;
      const r = parseRunwayRow(line);
      const i = r.ends.findIndex(e => e.id === id);
      if (i >= 0) return { ...r.ends[i], far: r.ends[1 - i], widthM: r.widthM };
    }
  } finally { rl.close(); }
  throw new Error(`Runway ${id} at ${icao} not found in apt.dat`);
}
