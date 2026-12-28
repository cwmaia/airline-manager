// ILS lookup from X-Plane's own navaid file (earth_nav.dat), so the copilot
// tunes the same localizer the simulator transmits.
import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

export const NAV_DAT = folder => {
  const custom = join(folder, 'Custom Data', 'earth_nav.dat');
  return existsSync(custom) ? custom : join(folder, 'Resources', 'default data', 'earth_nav.dat');
};

// One localizer row (code 4 = part of an ILS, 5 = localizer only):
//   code lat lon elev freq range bearing ident airport region runway name...
// The bearing packs the magnetic front course: magnetic * 360 + true.
export function parseLocalizerRow(line) {
  const t = line.trim().split(/\s+/);
  if (t[0] !== '4' && t[0] !== '5') return null;
  const packed = Number(t[6]);
  const mag = Math.floor(packed / 360);
  return {
    hasGlideslope: t[0] === '4', lat: Number(t[1]), lon: Number(t[2]),
    freq: Number(t[4]),                      // 11030 = 110.30 MHz, the unit nav1_frequency_hz uses
    courseTrue: packed - mag * 360, courseMag: mag > 0 ? mag : null,
    ident: t[7], airport: t[8], runway: t[10], name: t.slice(11).join(' '),
  };
}

// One glideslope row (code 6): its bearing field packs angle * 100,000 + true course.
export function parseGlideslopeRow(line) {
  const t = line.trim().split(/\s+/);
  if (t[0] !== '6') return null;
  return { glideDeg: Math.floor(Number(t[6]) / 1000) / 100, airport: t[8], runway: t[10] };
}

// The ILS (preferred) or localizer for a runway, or null when it has none.
export async function findIls(folder, icao, runway) {
  const rl = createInterface({ input: createReadStream(NAV_DAT(folder), 'latin1'), crlfDelay: Infinity });
  let best = null, glideDeg;
  try {
    for await (const line of rl) {
      if (!/^\s*[456]\s/.test(line) || !line.includes(icao)) continue;
      const g = parseGlideslopeRow(line);
      if (g) { if (g.airport === icao && g.runway === runway) glideDeg = g.glideDeg; continue; }
      const r = parseLocalizerRow(line);
      if (r?.airport !== icao || r.runway !== runway) continue;
      if (!best?.hasGlideslope) best = r;
    }
  } finally { rl.close(); }
  return best && { ...best, ...(glideDeg > 2 && glideDeg < 6 ? { glideDeg } : {}) };
}
