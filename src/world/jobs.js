import { ECONOMY, JOB_TAGS } from './catalog.js';
import { T } from './clock.js';

const MAX_JOB_KM = 3600;
const SHORT_KM = 400, MIN_SHORT = 3;
const bandWeight = km => (km < 150 ? 3 : km < 500 ? 2.6 : km < 1200 ? 1.5 : km < 2400 ? 0.8 : 0.4);

export class JobBoard {
  constructor(airports, rng = Math.random) {
    this.airports = airports;
    this.rng = rng;
    this.jobs = new Map();     // id -> job
    this.byAirport = new Map(); // code -> Set(id)
    this.candidates = new Map(); // code -> [{airport, km, w}]
    this.seq = 0;
  }
  load(jobs) {
    for (const j of jobs) this.#add(j);
    this.seq = jobs.reduce((m, j) => Math.max(m, +j.id.slice(1) || 0), 0);
  }
  #add(job) {
    this.jobs.set(job.id, job);
    if (!this.byAirport.has(job.from)) this.byAirport.set(job.from, new Set());
    this.byAirport.get(job.from).add(job.id);
  }
  remove(id) {
    const j = this.jobs.get(id);
    if (!j) return;
    this.jobs.delete(id);
    this.byAirport.get(j.from)?.delete(id);
  }
  #cands(code) {
    if (!this.candidates.has(code)) {
      const from = this.airports.get(code);
      const list = this.airports.within(from, MAX_JOB_KM, 15).map(c => ({ ...c, w: c.airport.size ** 2.2 * bandWeight(c.km) }));
      let acc = 0;
      for (const c of list) c.cum = acc += c.w;
      this.candidates.set(code, list);
    }
    return this.candidates.get(code);
  }
  #pick(code, maxKm) {
    let list = this.#cands(code);
    if (maxKm) { // short-haul pick: re-weight just the nearby part of the list
      let acc = 0;
      list = list.filter(c => c.km <= maxKm).map(c => ({ ...c, cum: acc += c.w }));
    }
    if (!list.length) return null;
    const r = this.rng() * list[list.length - 1].cum;
    let lo = 0, hi = list.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].cum < r) lo = m + 1; else hi = m; }
    return list[lo];
  }

  generate(code, now, maxKm) {
    const from = this.airports.get(code);
    const dest = this.#pick(code, maxKm);
    if (!dest) return null;
    const r = this.rng;
    const km = Math.round(dest.km);
    const heliFlavor = km < 300 && r() < 0.2;
    const kind = r() < 0.6 ? 'pax' : 'cargo';
    const maxPax = from.size >= 2.5 ? 6 : 4;
    const amount = kind === 'pax' ? 1 + Math.floor(r() * maxPax) : 50 * (1 + Math.floor(r() * 18));
    let pay = kind === 'pax'
      ? amount * (ECONOMY.paxBase + ECONOMY.paxPerKm * km)
      : ECONOMY.cargoBase + ECONOMY.cargoPerKmPer100kg * km * (amount / 100);
    pay *= 0.85 + r() * 0.35;
    if (km < ECONOMY.shortHopKm) pay *= ECONOMY.shortHopBonus;
    if (heliFlavor) pay *= 1.2;
    if (dest.airport.size < 2) pay *= 1.1; // remote strips pay a little extra
    const tags = heliFlavor ? JOB_TAGS.heli : JOB_TAGS[kind];
    const job = {
      id: `j${++this.seq}`, from: code, to: dest.airport.code, kind, amount, km,
      pay: Math.round(pay), tag: tags[Math.floor(r() * tags.length)],
      createdAt: now, expiresAt: now + ECONOMY.jobExpireHours * T.HOUR * (0.6 + r() * 0.8),
    };
    this.#add(job);
    return job;
  }

  // Open jobs at an airport, topping the board up first.
  at(code, now) {
    const set = this.byAirport.get(code) || new Set();
    for (const id of [...set]) if (this.jobs.get(id).expiresAt <= now) this.remove(id);
    const a = this.airports.get(code);
    const target = Math.round(ECONOMY.jobsPerAirport * (a ? Math.max(0.6, a.size / 2) : 1));
    let have = (this.byAirport.get(code) || new Set()).size;
    while (have < target) { if (!this.generate(code, now)) break; have++; }
    // Every board keeps a few short hops, so small aircraft never get stranded.
    const ids = () => [...(this.byAirport.get(code) || [])].map(id => this.jobs.get(id));
    let short = ids().filter(j => j.km <= SHORT_KM).length;
    for (let i = 0; short < MIN_SHORT && i < MIN_SHORT; i++) if (this.generate(code, now, SHORT_KM)) short++;
    return [...(this.byAirport.get(code) || [])].map(id => this.jobs.get(id));
  }

  sweep(now) {
    const gone = [];
    for (const j of this.jobs.values()) if (j.expiresAt <= now) gone.push(j.id);
    gone.forEach(id => this.remove(id));
    return gone;
  }
}
