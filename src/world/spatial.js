import { distanceKm } from './geo.js';

const CELL = 5; // degrees per grid cell
const N = 360 / CELL;

// Points on a lat/lon grid for fast "what is within X km" lookups.
export class SpatialGrid {
  constructor(items) {
    this.grid = new Map();
    for (const it of items) {
      const k = `${Math.floor(it.lat / CELL)}:${Math.floor(it.lon / CELL)}`;
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(it);
    }
  }
  within(from, maxKm, minKm = 0) {
    const out = [];
    const dLat = Math.ceil(maxKm / 111 / CELL) + 1;
    const cosLat = Math.max(0.05, Math.cos((from.lat * Math.PI) / 180));
    const dLon = Math.min(Math.ceil(maxKm / (111 * cosLat) / CELL) + 1, N / 2);
    const cy = Math.floor(from.lat / CELL), cx = Math.floor(from.lon / CELL);
    const seen = new Set();
    for (let y = cy - dLat; y <= cy + dLat; y++) {
      for (let x = cx - dLon; x <= cx + dLon; x++) {
        const k = `${y}:${(((x + N / 2) % N) + N) % N - N / 2}`; // wrap longitude
        if (seen.has(k)) continue;
        seen.add(k);
        for (const it of this.grid.get(k) || []) {
          if (it === from) continue;
          const km = distanceKm(from, it);
          if (km >= minKm && km <= maxKm) out.push({ item: it, km });
        }
      }
    }
    return out;
  }
}
