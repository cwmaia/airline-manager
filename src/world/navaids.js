import { readFileSync } from 'node:fs';
import { SpatialGrid } from './spatial.js';

// VORs and NDBs from OurAirports (public domain).
export class Navaids {
  constructor(rows) {
    this.list = rows.map(([ident, type, lat, lon, freqKhz, name, country]) => ({ ident, type, lat, lon, freqKhz, name, country }));
    this.grid = new SpatialGrid(this.list);
  }
  static load(path = new URL('../../data/navaids.json', import.meta.url)) {
    return new Navaids(JSON.parse(readFileSync(path, 'utf8')));
  }
  near(point, km) { return this.grid.within(point, km).map(r => ({ navaid: r.item, km: r.km })); }
}
