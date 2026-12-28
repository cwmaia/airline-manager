// Ground height from the public "terrarium" elevation tiles (AWS open data). heights(points, reach) -> feet, for planning only.
import { inflateSync } from 'node:zlib';
const Z = 11, N = 2 ** Z, rad = Math.PI / 180, tiles = new Map();
const spot = (lat, lon) => [(lon + 180) / 360 * N, (1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2 * N];

export function readPng(b) {
  let p = 8, w = 0, ch = 3; const parts = [];
  while (p < b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n); p += 12 + n; if (t === 'IHDR') { w = d.readUInt32BE(0); ch = d[9] === 6 ? 4 : 3; } if (t === 'IDAT') parts.push(d); }
  const raw = inflateSync(Buffer.concat(parts)), st = w * ch, rows = raw.length / (st + 1), out = Buffer.alloc(rows * st);
  for (let y = 0; y < rows; y++) {
    const f = raw[y * (st + 1)];
    for (let i = 0; i < st; i++) {
      const a = i >= ch ? out[y * st + i - ch] : 0, u = y ? out[(y - 1) * st + i] : 0, c = y && i >= ch ? out[(y - 1) * st + i - ch] : 0, e = a + u - c;
      const pa = Math.abs(e - a), pb = Math.abs(e - u), pc = Math.abs(e - c);
      out[y * st + i] = raw[y * (st + 1) + 1 + i] + [0, a, u, (a + u) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][f];
    }
  }
  return { w, ch, data: out };
}
async function tile(x, y) {
  const k = `${x}/${y}`;
  if (!tiles.has(k)) {
    const job = fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${k}.png`, { signal: AbortSignal.timeout(8000) }).then(async r => { if (!r.ok) throw new Error(`no elevation tile (${r.status})`); return readPng(Buffer.from(await r.arrayBuffer())); });
    tiles.set(k, job); job.catch(() => tiles.delete(k));
  }
  return tiles.get(k);
}
// With a reach in metres: the highest point around each one, every pixel counted, because a narrow peak hides between samples.
export const heights = (points, reach = 0) => Promise.all(points.map(async ([lat, lon]) => {
  const [x, y] = spot(lat, lon).map(v => v * 256), r = reach / (40075017 * Math.cos(lat * rad) / N / 256); let top = -Infinity;
  const x0 = Math.floor(x - r), x1 = Math.floor(x + r), y0 = Math.floor(y - r), y1 = Math.floor(y + r);
  for (let ty = y0 >> 8; ty <= y1 >> 8; ty++) for (let tx = x0 >> 8; tx <= x1 >> 8; tx++) {
    const t = await tile(tx, ty);
    for (let py = Math.max(y0, ty * 256); py <= Math.min(y1, ty * 256 + 255); py++) for (let px = Math.max(x0, tx * 256); px <= Math.min(x1, tx * 256 + 255); px++) {
      if (r > 1 && Math.hypot(px + 0.5 - x, py + 0.5 - y) > r + 1) continue;
      const i = ((py - ty * 256) * t.w + px - tx * 256) * t.ch, h = t.data[i] * 256 + t.data[i + 1] + t.data[i + 2] / 256 - 32768; if (h > top) top = h;
    }
  }
  return top * 3.28084;
}));
