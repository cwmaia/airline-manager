import { readFileSync } from 'node:fs';
import { distanceKm } from './geo.js';

const CELL = 5; // degrees per spatial-grid cell

export class Airports {
  constructor(list) {
    this.list = list;
    this.byCode = new Map(list.map(a => [a.code, a]));
    this.grid = new Map();
    for (const a of list) {
      const k = this.#key(a.lat, a.lon);
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(a);
    }
  }
  static load(path = new URL('../../data/airports.json', import.meta.url)) {
    return new Airports(JSON.parse(readFileSync(path, 'utf8')));
  }
  #key(lat, lon) { return `${Math.floor(lat / CELL)}:${Math.floor(lon / CELL)}`; }
  get(code) { return this.byCode.get(code); }

  // Airports between minKm and maxKm of `from`, each with its distance.
  within(from, maxKm, minKm = 0) {
    const out = [];
    const dLat = Math.ceil(maxKm / 111 / CELL) + 1;
    const cosLat = Math.max(0.05, Math.cos((from.lat * Math.PI) / 180));
    const dLon = Math.min(Math.ceil(maxKm / (111 * cosLat) / CELL) + 1, Math.ceil(360 / CELL));
    const cy = Math.floor(from.lat / CELL), cx = Math.floor(from.lon / CELL);
    const seen = new Set();
    for (let y = cy - dLat; y <= cy + dLat; y++) {
      for (let x = cx - dLon; x <= cx + dLon; x++) {
        const N = 360 / CELL, wx = (((x + N / 2) % N) + N) % N - N / 2; // wrap longitude
        const k = `${y}:${wx}`;
        if (seen.has(k)) continue;
        seen.add(k);
        for (const a of this.grid.get(k) || []) {
          if (a.code === from.code) continue;
          const km = distanceKm(from, a);
          if (km >= minKm && km <= maxKm) out.push({ airport: a, km });
        }
      }
    }
    return out;
  }

  search(q, limit = 20) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const exact = this.byCode.get(q.toUpperCase());
    const hits = this.list.filter(a =>
      a.code.toLowerCase() === q || (a.iata || '').toLowerCase() === q ||
      a.name.toLowerCase().includes(q) || (a.city || '').toLowerCase().includes(q));
    hits.sort((a, b) => b.size - a.size);
    const res = exact ? [exact, ...hits.filter(a => a !== exact)] : hits;
    return res.slice(0, limit);
  }
}
