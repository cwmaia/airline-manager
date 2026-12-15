import { readFileSync } from 'node:fs';
import { SpatialGrid } from './spatial.js';

export class Airports {
  constructor(list) {
    this.list = list;
    this.byCode = new Map(list.map(a => [a.code, a]));
    this.grid = new SpatialGrid(list);
  }
  static load(path = new URL('../../data/airports.json', import.meta.url)) {
    return new Airports(JSON.parse(readFileSync(path, 'utf8')));
  }
  get(code) { return this.byCode.get(code); }

  // Airports between minKm and maxKm of `from`, each with its distance.
  within(from, maxKm, minKm = 0) {
    return this.grid.within(from, maxKm, minKm).filter(r => r.item.code !== from.code).map(r => ({ airport: r.item, km: r.km }));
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
