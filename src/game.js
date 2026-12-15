// The game world: airlines, pilots, aircraft, jobs, flights, influence and money.
// Sim-agnostic: nothing here knows about X-Plane or any other simulator.
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  AIRCRAFT_TYPES, ECONOMY, FIRST_NAMES, FOCUSES, INFLUENCE, LAST_NAMES, PERSONALITIES, RANKS, RIVALS, rankFor,
} from './world/catalog.js';
import { Clock, T } from './world/clock.js';
import { distanceKm, bearingDeg, interpolate } from './world/geo.js';
import { JobBoard } from './world/jobs.js';
import { InfluenceLedger } from './world/influence.js';
import { buildOptions } from './pilots/planner.js';
import { planFlight, planCircuit, positionOnPlan } from './flightplan/plan.js';

const pick = (arr, r = Math.random) => arr[Math.floor(r() * arr.length)];
const shortId = () => randomUUID().slice(0, 8);
const MAX_EVENTS = 400;

export class GameError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

export class Game extends EventEmitter {
  constructor({ store, airports, navaids = null, decider, timeScale = 1, rng = Math.random }) {
    super();
    this.store = store;
    this.airports = airports;
    this.navaids = navaids;
    this.decider = decider;
    this.rng = rng;
    this.airlines = new Map();
    this.pilots = new Map();
    this.aircraft = new Map();
    this.flights = new Map();
    this.events = [];
    this.jobs = new JobBoard(airports, rng);
    this.influence = new InfluenceLedger();
    this.pending = new Set(); // pilot ids waiting on a decision

    const meta = store?.loadAll('meta').find(m => m.id === 'world');
    this.meta = meta || { id: 'world', gameMs: Date.now(), week: Clock.weekIndex(Date.now()), playerAirlineId: null, candidates: [], candidatesAt: 0 };
    this.clock = new Clock({ gameMs: this.meta.gameMs, scale: timeScale });
    if (store) {
      for (const a of store.loadAll('airlines')) this.airlines.set(a.id, a);
      for (const p of store.loadAll('pilots')) { if (p.state === 'planning') p.state = 'idle'; this.pilots.set(p.id, p); }
      for (const a of store.loadAll('aircraft')) this.aircraft.set(a.id, a);
      for (const f of store.loadAll('flights')) this.flights.set(f.id, f);
      this.jobs.load(store.loadAll('jobs'));
      this.influence.load(store.loadAll('influence'));
      this.events = store.loadAll('events').sort((a, b) => a.seq - b.seq).slice(-MAX_EVENTS);
    }
    this.eventSeq = this.events.at(-1)?.seq || 0;
  }

  now() { return this.clock.now(); }
  get player() { return this.airlines.get(this.meta.playerAirlineId); }

  // ---------- persistence helpers ----------
  #save(coll, doc) { this.store?.put(coll, doc); }
  #saveMeta() { this.meta.gameMs = this.now(); this.#save('meta', this.meta); }
  flush() { this.#saveMeta(); for (const j of this.jobs.jobs.values()) this.#save('jobs', j); return this.store?.flush(); }

  log(kind, text, extra = {}) {
    const ev = { id: `e${++this.eventSeq}`, seq: this.eventSeq, t: this.now(), kind, text, ...extra };
    this.events.push(ev);
    this.#save('events', ev);
    if (this.events.length > MAX_EVENTS) {
      const old = this.events.shift();
      this.store?.del('events', old.id);
    }
    this.emit('event', ev);
    return ev;
  }

  // ---------- setup ----------
  setup({ airlineName, hub }) {
    if (this.player) throw new GameError('Airline already set up');
    const hubAp = this.airports.get(String(hub || '').toUpperCase());
    if (!hubAp) throw new GameError(`Unknown airport ${hub}`);
    const name = String(airlineName || 'AFK Air').slice(0, 40);
    const me = this.#newAirline({ name, hub: hubAp.code, color: '#ff6b35', isPlayer: true });
    this.meta.playerAirlineId = me.id;
    const ac = this.#newAircraft(me, 'wren', hubAp.code);
    const p = this.#newPilot(me, { rankId: 0 });
    this.#assign(p, ac);
    this.log('system', `${name} opens for business at ${hubAp.code} (${hubAp.name}) with one Wren R4 and ${p.name} on the roster.`, { airlineId: me.id });

    // Two rival airlines nearby so airports are contested from day one.
    const near = this.airports.within(hubAp, 1500, 250).filter(c => c.airport.size >= 2.5).sort((a, b) => b.airport.size - a.airport.size || a.km - b.km);
    const fallback = this.airports.within(hubAp, 3000, 100).sort((a, b) => b.airport.size - a.airport.size);
    RIVALS.forEach((r, i) => {
      const base = near[i]?.airport || fallback[i]?.airport || hubAp;
      const rival = this.#newAirline({ name: r.name, hub: base.code, color: r.color, isPlayer: false, rivalFocus: r.focus });
      for (const [type, rank] of [['wren', 1], ['kestrel', 1], ['kestrel', 0]]) {
        const a = this.#newAircraft(rival, type, base.code);
        const pl = this.#newPilot(rival, { rankId: rank, focus: r.focus });
        this.#assign(pl, a);
      }
      this.log('system', `${r.name} is based at ${base.code} and will compete for airports.`, { airlineId: rival.id });
    });
    this.refreshCandidates(true);
    this.flush();
    return me;
  }

  #newAirline({ name, hub, color, isPlayer, rivalFocus }) {
    const a = {
      id: `al_${shortId()}`, name, hub, color, isPlayer, rivalFocus: rivalFocus || null,
      funds: isPlayer ? ECONOMY.startingFunds : ECONOMY.startingFunds * 1.5,
      focusAirports: [hub], visited: { [hub]: true },
      stats: { revenue: 0, costs: 0, fees: 0, flights: 0, km: 0 }, week: { revenue: 0, costs: 0, flights: 0 },
      createdAt: this.now(),
    };
    this.airlines.set(a.id, a);
    this.#save('airlines', a);
    return a;
  }
  #newAircraft(airline, typeId, location) {
    const tail = `${airline.name.replace(/[^A-Z]/g, '').slice(0, 2) || 'XX'}-${String(Math.floor(this.rng() * 900) + 100)}`;
    const a = { id: `ac_${shortId()}`, airlineId: airline.id, type: typeId, tail, location, pilotId: null, flightId: null, boughtFor: AIRCRAFT_TYPES[typeId].price, km: 0 };
    this.aircraft.set(a.id, a);
    this.#save('aircraft', a);
    return a;
  }
  #genPilot({ rankId = 0, focus = 'money' } = {}) {
    const hours = RANKS[rankId].hours + Math.floor(this.rng() * 6);
    return {
      name: `${pick(FIRST_NAMES, this.rng)} ${pick(LAST_NAMES, this.rng)}`,
      personality: pick(PERSONALITIES, this.rng).id, hours, rankId: rankFor(hours).id, focus,
      wageMult: +(0.9 + this.rng() * 0.3).toFixed(2),
    };
  }
  #newPilot(airline, opts) {
    const base = opts.name ? opts : this.#genPilot(opts);
    const p = {
      id: `pl_${shortId()}`, airlineId: airline.id, ...base, location: airline.hub,
      aircraftId: null, state: 'idle', flightId: null, dutyHours: 0, restUntil: 0, nextCheck: 0,
      lastRadio: null, stats: { flights: 0, km: 0, revenue: 0, influence: 0 }, hiredAt: this.now(),
    };
    this.pilots.set(p.id, p);
    this.#save('pilots', p);
    return p;
  }
  #assign(pilot, aircraft) {
    if (pilot.aircraftId) { const old = this.aircraft.get(pilot.aircraftId); if (old) { old.pilotId = null; this.#save('aircraft', old); } }
    if (aircraft?.pilotId) { const other = this.pilots.get(aircraft.pilotId); if (other) { other.aircraftId = null; this.#save('pilots', other); } }
    pilot.aircraftId = aircraft?.id || null;
    if (aircraft) aircraft.pilotId = pilot.id;
    this.#save('pilots', pilot);
    if (aircraft) this.#save('aircraft', aircraft);
  }

  // ---------- player actions ----------
  #mine(map, id, what) {
    const x = map.get(id);
    if (!x || x.airlineId !== this.player?.id) throw new GameError(`${what} not found`, 404);
    return x;
  }
  refreshCandidates(force = false) {
    if (!force && this.now() - this.meta.candidatesAt < T.DAY && this.meta.candidates.length) return;
    this.meta.candidates = Array.from({ length: 4 }, (_, i) => {
      const c = this.#genPilot({ rankId: i === 3 ? 1 : 0 });
      return { id: `cand_${shortId()}`, ...c, hireFee: Math.round(RANKS[c.rankId].wage * c.wageMult * 20 * ECONOMY.hireFeeWeeks) };
    });
    this.meta.candidatesAt = this.now();
    this.#saveMeta();
  }
  hire(candidateId) {
    const me = this.player;
    const c = this.meta.candidates.find(x => x.id === candidateId);
    if (!c) throw new GameError('That candidate is gone', 404);
    if (me.funds < c.hireFee) throw new GameError('Not enough funds for the hire fee');
    me.funds -= c.hireFee; me.stats.costs += c.hireFee;
    const { id, hireFee, ...rest } = c;
    const p = this.#newPilot(me, rest);
    this.meta.candidates = this.meta.candidates.filter(x => x.id !== candidateId);
    this.#saveMeta(); this.#save('airlines', me);
    this.log('crew', `${p.name} joins ${me.name} as ${RANKS[p.rankId].name}. Hire fee $${hireFee.toLocaleString('en-US')}.`, { airlineId: me.id, pilotId: p.id });
    return p;
  }
  fire(pilotId) {
    const p = this.#mine(this.pilots, pilotId, 'Pilot');
    if (p.state === 'flying') throw new GameError('Wait until they land');
    if (p.aircraftId) this.#assign(p, null);
    this.pilots.delete(p.id); this.store?.del('pilots', p.id); this.pending.delete(p.id);
    this.log('crew', `${p.name} has left ${this.player.name}.`, { airlineId: p.airlineId });
  }
  setFocus(pilotId, focus) {
    if (!(focus in FOCUSES)) throw new GameError('Unknown focus');
    const p = this.#mine(this.pilots, pilotId, 'Pilot');
    p.focus = focus; this.#save('pilots', p);
    return p;
  }
  assign(pilotId, aircraftId) {
    const p = this.#mine(this.pilots, pilotId, 'Pilot');
    if (p.state === 'flying' || p.state === 'planning') throw new GameError(`${p.name} is busy`);
    if (!aircraftId) { this.#assign(p, null); return p; }
    const a = this.#mine(this.aircraft, aircraftId, 'Aircraft');
    if (a.flightId) throw new GameError('That aircraft is flying');
    if (a.location !== p.location) throw new GameError(`${p.name} is at ${p.location}, the aircraft is at ${a.location}`);
    const type = AIRCRAFT_TYPES[a.type];
    if (p.rankId < type.minRank) throw new GameError(`${type.name} needs a ${RANKS[type.minRank].name} or better`);
    if (a.pilotId && this.pilots.get(a.pilotId)?.state === 'flying') throw new GameError('That aircraft is flying');
    this.#assign(p, a);
    return p;
  }
  buyAircraft(typeId) {
    const me = this.player;
    const type = AIRCRAFT_TYPES[typeId];
    if (!type) throw new GameError('Unknown aircraft type');
    if (me.funds < type.price) throw new GameError(`Not enough funds (need $${type.price.toLocaleString('en-US')})`);
    me.funds -= type.price; me.stats.costs += type.price;
    this.#save('airlines', me);
    const a = this.#newAircraft(me, typeId, me.hub);
    this.log('money', `Bought ${type.name} ${a.tail} for $${type.price.toLocaleString('en-US')}. Delivered to ${me.hub}.`, { airlineId: me.id });
    return a;
  }
  sellAircraft(aircraftId) {
    const a = this.#mine(this.aircraft, aircraftId, 'Aircraft');
    if (a.flightId) throw new GameError('That aircraft is flying');
    const p = a.pilotId && this.pilots.get(a.pilotId);
    if (p?.state === 'planning') throw new GameError('Pilot is planning a flight, try again in a moment');
    if (p) this.#assign(p, null);
    const price = Math.round(AIRCRAFT_TYPES[a.type].price * ECONOMY.sellBackRate);
    const me = this.player;
    me.funds += price; this.#save('airlines', me);
    this.aircraft.delete(a.id); this.store?.del('aircraft', a.id);
    this.log('money', `Sold ${AIRCRAFT_TYPES[a.type].name} ${a.tail} for $${price.toLocaleString('en-US')}.`, { airlineId: me.id });
  }
  setTargets(codes) {
    const me = this.player;
    const list = [...new Set((codes || []).map(c => String(c).toUpperCase()))].slice(0, 8);
    for (const c of list) if (!this.airports.get(c)) throw new GameError(`Unknown airport ${c}`);
    me.focusAirports = list; this.#save('airlines', me);
    return list;
  }
  rename(name) {
    const me = this.player;
    me.name = String(name).slice(0, 40) || me.name; this.#save('airlines', me);
  }

  // ---------- simulation ----------
  async tick() {
    const now = this.now();
    this.#weekCheck(now);
    for (const f of [...this.flights.values()]) {
      // A flight a simulator is flying lands when the sim says so, not on the clock.
      if (this.#simActive(f, now) && !f.sim.landed) continue;
      if (f.arriveAt <= now) this.#land(f);
    }
    for (const p of this.pilots.values()) {
      if (p.state === 'resting' && p.restUntil <= now) { p.state = 'idle'; p.dutyHours = 0; this.#save('pilots', p); }
      if (p.state === 'idle' && p.aircraftId && p.nextCheck <= now && !this.pending.has(p.id)) this.#plan(p);
    }
    if (this.rng() < 0.02) this.jobs.sweep(now);
    this.#rivalGrowth();
    this.refreshCandidates();
  }

  #plan(pilot) {
    const airline = this.airlines.get(pilot.airlineId);
    const ac = this.aircraft.get(pilot.aircraftId);
    if (!ac || ac.location !== pilot.location || ac.flightId) return;
    const now = this.now();
    const jobs = this.jobs.at(pilot.location, now);
    const options = buildOptions({ pilot, aircraft: ac, airline, jobs, airports: this.airports });
    if (!options.length) { pilot.nextCheck = now + 30 * T.MIN; this.#save('pilots', pilot); return; }
    this.pending.add(pilot.id);
    pilot.state = 'planning';
    const ctx = { pilot, airline, aircraftName: AIRCRAFT_TYPES[ac.type].name, location: pilot.location, options };
    // Rival airlines always use the free rule-based brain.
    const p = this.decider.decide(ctx, { forceRules: !airline.isPlayer })
      .then(d => this.#depart(pilot.id, options, d))
      .catch(e => { this.log('system', `Decision error for ${pilot.name}: ${e.message}`); })
      .finally(() => {
        this.pending.delete(pilot.id);
        const pl = this.pilots.get(pilot.id);
        if (pl && pl.state === 'planning') { pl.state = 'idle'; pl.nextCheck = this.now() + 10 * T.MIN; this.#save('pilots', pl); }
      });
    this.lastDecision = p;
    return p;
  }

  #depart(pilotId, options, decision) {
    const pilot = this.pilots.get(pilotId);
    if (!pilot || pilot.state !== 'planning') return;
    const ac = this.aircraft.get(pilot.aircraftId);
    if (!ac || ac.location !== pilot.location) return;
    let opt = options.find(o => o.index === decision.choice) || options[0];
    // Jobs can be taken by someone else while the model was thinking.
    const stillThere = opt.jobIds.every(id => this.jobs.jobs.has(id));
    if (!stillThere) {
      const ok = options.filter(o => o.jobIds.every(id => this.jobs.jobs.has(id)));
      if (!ok.length) return;
      opt = ok[0];
      decision = { ...decision, radio: null };
    }
    if (opt.ferry && opt.revenue === 0 && pilot.location === this.airlines.get(pilot.airlineId).hub && !this.airlines.get(pilot.airlineId).focusAirports.includes(opt.to)) return;
    return this.#launch(pilot, ac, opt, decision);
  }

  // Player action: send an idle pilot on an empty positioning flight to any airport in range.
  // Handy for short sightseeing hops to ride along with in the sim.
  // Dispatching to the airport the pilot is at flies a traffic circuit (optionally on `runway`).
  dispatch(pilotId, to, runway) {
    const pilot = this.#mine(this.pilots, pilotId, 'Pilot');
    if (pilot.state !== 'idle') throw new GameError(`${pilot.name} is ${pilot.state}`);
    const ac = pilot.aircraftId && this.aircraft.get(pilot.aircraftId);
    if (!ac || ac.location !== pilot.location || ac.flightId) throw new GameError(`${pilot.name} has no aircraft here`);
    const type = AIRCRAFT_TYPES[ac.type];
    const dest = this.airports.get(String(to || '').toUpperCase());
    if (!dest) throw new GameError(`Unknown airport ${to}`);
    const circuit = dest.code === pilot.location;
    if (circuit && type.kind === 'helicopter') throw new GameError('Helicopters fly circuits later; pick another airport');
    const km = circuit ? 12 : distanceKm(this.airports.get(pilot.location), dest);
    if (km > type.rangeKm) throw new GameError(`${dest.code} is out of range for the ${type.name}`);
    if (type.minRunwayM && (dest.rwyM || 0) < type.minRunwayM) throw new GameError(`${dest.code} has no runway long enough for the ${type.name}`);
    const hours = km / type.cruiseKmh + type.turnaroundMin / 60;
    const cost = Math.round(km * type.costPerKm + hours * RANKS[pilot.rankId].wage * (pilot.wageMult || 1));
    const opt = { to: dest.code, km: Math.round(km), jobIds: [], pax: 0, kg: 0, revenue: 0, cost, ferry: true, circuit, runway: runway ? String(runway).toUpperCase() : null };
    return this.#launch(pilot, ac, opt, { provider: 'player', radio: null });
  }

  // A sim bridge is flying this flight for real (autopilot ride-along): the sim's position
  // replaces the planned one, and the flight stays in the air until the sim reports the landing.
  // If the bridge goes quiet for 3 real minutes the flight falls back to the clock.
  #simActive(f, now = this.now()) {
    return !!f.sim && now - f.sim.at < 3 * 60_000 * this.clock.scale;
  }
  simPosition(flightId, p = {}) {
    const f = this.flights.get(flightId);
    if (!f) throw new GameError('Flight not found (it may have landed)', 404);
    const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const lat = num(p.lat, NaN), lon = num(p.lon, NaN);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new GameError('lat/lon required');
    f.sim = {
      ...(f.sim || {}), at: this.now(), lat, lon, altFt: Math.round(num(p.altFt)), headingDeg: Math.round(num(p.headingDeg)),
      groundSpeedKt: Math.round(num(p.groundSpeedKt)), phase: String(p.phase || 'cruise').slice(0, 20), progress: Math.min(1, Math.max(0, num(p.progress))),
    };
    return { ok: true, flightId: f.id, arriveAt: f.arriveAt };
  }

  // A sim bridge rode along with an AI flight and saw it land. No pay changes hands
  // (it is the AI pilot's flight); the report is kept on the flight and logged.
  rideAlongReport({ flightId, arrival = {}, sim = {} }) {
    const f = this.flights.get(flightId);
    if (!f) throw new GameError('Flight not found (it may have finished taxiing in)', 404);
    const icao = String(arrival.icao || '').toUpperCase();
    if (icao && icao !== f.to) throw new GameError(`Landed at ${icao}, but the flight goes to ${f.to}`);
    const rate = Number(arrival.landingRateFpm);
    f.rideAlong = {
      at: this.now(), landingRateFpm: Number.isFinite(rate) ? Math.round(rate) : null,
      sim: String(sim.name || 'sim').slice(0, 40), aircraft: String(sim.aircraft || '').slice(0, 12),
    };
    if (f.sim) { // the sim flew it: taxi in from now
      f.sim.landed = true;
      f.arriveAt = this.now() + (AIRCRAFT_TYPES[f.type].turnaroundMin * T.MIN) / 2;
    }
    this.#save('flights', f);
    const pilot = this.pilots.get(f.pilotId), airline = this.airlines.get(f.airlineId);
    const how = f.rideAlong.landingRateFpm === null ? '' : ` at ${Math.abs(f.rideAlong.landingRateFpm)} fpm`;
    this.log('ride-along', `Ride-along: ${pilot?.name || 'the crew'} touched down at ${f.to}${how}, watched live in ${f.rideAlong.sim}${f.rideAlong.aircraft ? ` (${f.rideAlong.aircraft})` : ''}.`, { airlineId: airline?.id, pilotId: f.pilotId, flightId: f.id, important: !!airline?.isPlayer });
    return { ok: true, flightId: f.id, to: f.to, ...f.rideAlong };
  }

  #launch(pilot, ac, opt, decision) {
    const now = this.now();
    const type = AIRCRAFT_TYPES[ac.type];
    const jobs = opt.jobIds.map(id => this.jobs.jobs.get(id));
    opt.jobIds.forEach(id => this.jobs.remove(id));
    opt.jobIds.forEach(id => this.store?.del('jobs', id));
    const plan = opt.circuit
      ? planCircuit({ airport: this.airports.get(pilot.location), type, runwayId: opt.runway || null })
      : planFlight({ from: this.airports.get(pilot.location), to: this.airports.get(opt.to), type, navaids: this.navaids });
    const durMs = plan.eteMin * T.MIN + type.turnaroundMin * T.MIN;
    const f = {
      id: `fl_${shortId()}`, airlineId: pilot.airlineId, pilotId: pilot.id, aircraftId: ac.id, type: ac.type,
      from: pilot.location, to: opt.to, km: opt.km, departAt: now, arriveAt: now + durMs,
      plan, jobs, revenue: opt.revenue, cost: opt.cost, ferry: !!opt.ferry, provider: decision.provider, radio: decision.radio,
    };
    this.flights.set(f.id, f);
    this.#save('flights', f);
    pilot.state = 'flying'; pilot.flightId = f.id; pilot.lastRadio = decision.radio || pilot.lastRadio;
    ac.flightId = f.id;
    this.#save('pilots', pilot); this.#save('aircraft', ac);
    const airline = this.airlines.get(pilot.airlineId);
    if (airline.isPlayer) {
      const load = f.ferry ? 'empty' : `${opt.pax ? `${opt.pax} pax` : ''}${opt.pax && opt.kg ? ', ' : ''}${opt.kg ? `${opt.kg} kg` : ''}`;
      this.log('depart', `${pilot.name} departs ${f.from} → ${f.to} (${load}, ~${Math.round(durMs / T.MIN)} min). Route ${plan.route} at ${plan.rules === 'IFR' ? `FL${String(Math.round(plan.cruiseFt / 100)).padStart(3, '0')}` : `${plan.cruiseFt.toLocaleString('en-US')} ft`}.`, { airlineId: airline.id, pilotId: pilot.id, flightId: f.id });
      if (decision.radio) this.log('radio', decision.radio, { airlineId: airline.id, pilotId: pilot.id, who: pilot.name, provider: decision.provider });
    }
    return f;
  }

  #land(f) {
    this.flights.delete(f.id);
    this.store?.del('flights', f.id);
    const pilot = this.pilots.get(f.pilotId);
    const ac = this.aircraft.get(f.aircraftId);
    const airline = this.airlines.get(f.airlineId);
    if (ac) { ac.location = f.to; ac.flightId = null; ac.km += f.km; this.#save('aircraft', ac); }
    if (!airline) return;
    const hours = (f.arriveAt - f.departAt) / T.HOUR;
    // Holder fee: the airline holding the destination takes a cut of other airlines' pay.
    const holderId = this.influence.holder(f.to);
    const fee = holderId && holderId !== airline.id ? Math.round(f.revenue * INFLUENCE.holderFee) : 0;
    airline.funds += f.revenue - f.cost - fee;
    airline.stats.revenue += f.revenue; airline.stats.costs += f.cost + fee; airline.stats.flights++; airline.stats.km += f.km;
    airline.week.revenue += f.revenue; airline.week.costs += f.cost + fee; airline.week.flights++;
    airline.visited[f.to] = true;
    this.#save('airlines', airline);
    if (fee) {
      const holder = this.airlines.get(holderId);
      holder.funds += fee; holder.stats.fees += fee; this.#save('airlines', holder);
      if (holder.isPlayer) this.log('money', `Holder fee: $${fee} from ${airline.name} landing at ${f.to}.`, { airlineId: holder.id });
    }
    let added = 0;
    if (pilot) {
      const before = pilot.rankId;
      pilot.hours = +(pilot.hours + hours).toFixed(2);
      pilot.rankId = rankFor(pilot.hours).id;
      pilot.dutyHours += hours;
      pilot.location = f.to; pilot.flightId = null;
      pilot.stats.flights++; pilot.stats.km += f.km; pilot.stats.revenue += f.revenue;
      if (f.revenue > 0) {
        const prevHolder = holderId;
        ({ added } = this.influence.credit(f.to, airline.id, pilot.id, f.revenue, pilot.rankId));
        pilot.stats.influence += added;
        this.#save('influence', this.influence.row(f.to, airline.id));
        const newHolder = this.influence.holder(f.to);
        if (newHolder !== prevHolder && newHolder) {
          const h = this.airlines.get(newHolder);
          this.log('influence', `${h.name} now holds ${f.to}!`, { airlineId: h.id, airport: f.to, important: h.isPlayer || prevHolder === this.player?.id });
        }
      }
      if (pilot.dutyHours >= ECONOMY.dutyHoursBeforeRest) {
        pilot.state = 'resting'; pilot.restUntil = this.now() + ECONOMY.restHours * T.HOUR;
      } else pilot.state = 'idle';
      pilot.nextCheck = 0;
      if (pilot.rankId > before && airline.isPlayer) this.log('crew', `${pilot.name} is now ${RANKS[pilot.rankId].name}!`, { airlineId: airline.id, pilotId: pilot.id, important: true });
      this.#save('pilots', pilot);
    }
    if (airline.isPlayer) {
      const net = f.revenue - f.cost - fee;
      this.log('land', `${pilot?.name || 'A pilot'} landed at ${f.to}. ${f.ferry ? 'Repositioned' : `Earned $${f.revenue.toLocaleString('en-US')}`}, net ${net >= 0 ? '+' : '-'}$${Math.abs(net).toLocaleString('en-US')}${added ? `, +${Math.round(added).toLocaleString('en-US')} influence` : ''}.`, { airlineId: airline.id, pilotId: f.pilotId });
      if (pilot?.state === 'resting') this.log('crew', `${pilot.name} is off duty for ${ECONOMY.restHours} h of rest at ${f.to}.`, { airlineId: airline.id, pilotId: pilot.id });
    }
  }

  #weekCheck(now) {
    const w = Clock.weekIndex(now);
    if (w <= this.meta.week) return;
    const weeks = w - this.meta.week;
    const me = this.player;
    if (me) {
      const held = this.influence.airports().filter(a => this.influence.holder(a) === me.id);
      this.log('week', `Week closed. ${me.name}: ${me.week.flights} flights, revenue $${Math.round(me.week.revenue).toLocaleString('en-US')}, holding ${held.length} airport${held.length === 1 ? '' : 's'}${held.length ? ` (${held.join(', ')})` : ''}. Influence resets now.`, { airlineId: me.id, important: true });
    }
    const before = new Set(this.influence.rows.keys());
    this.influence.rollover(weeks);
    for (const id of before) {
      const r = this.influence.rows.get(id);
      if (r) this.#save('influence', r); else this.store?.del('influence', id);
    }
    for (const a of this.airlines.values()) { a.week = { revenue: 0, costs: 0, flights: 0 }; this.#save('airlines', a); }
    this.meta.week = w;
    this.#saveMeta();
  }

  #rivalGrowth() {
    for (const a of this.airlines.values()) {
      if (a.isPlayer) continue;
      const fleet = [...this.aircraft.values()].filter(x => x.airlineId === a.id);
      if (fleet.length >= 10) continue;
      const typeId = a.funds > 4_000_000 && [...this.pilots.values()].some(p => p.airlineId === a.id && p.rankId >= 2) ? 'albatross' : 'kestrel';
      const t = AIRCRAFT_TYPES[typeId];
      if (a.funds < t.price * 2) continue;
      a.funds -= t.price; this.#save('airlines', a);
      const ac = this.#newAircraft(a, typeId, a.hub);
      const pl = this.#newPilot(a, { rankId: t.minRank, focus: a.rivalFocus || 'money' });
      if (pl.rankId < t.minRank) { pl.rankId = t.minRank; pl.hours = RANKS[t.minRank].hours; }
      this.#assign(pl, ac);
      this.log('rival', `${a.name} adds a ${t.name} at ${a.hub}.`, { airlineId: a.id });
    }
  }

  // ---------- views ----------
  flightPosition(f, now = this.now()) {
    if (this.#simActive(f, now) && !f.sim.landed) {
      const s = f.sim;
      return { lat: s.lat, lon: s.lon, altFt: s.altFt, headingDeg: s.headingDeg, groundSpeedKt: s.groundSpeedKt, phase: s.phase, progress: s.progress, live: true };
    }
    const from = this.airports.get(f.from), to = this.airports.get(f.to);
    const type = AIRCRAFT_TYPES[f.type];
    const turnMs = type.turnaroundMin * T.MIN;
    const airMs = Math.max(1, f.arriveAt - f.departAt - turnMs);
    const tAir = now - f.departAt - turnMs / 2; // half the turnaround is boarding, half is taxi-in
    const frac = Math.min(1, Math.max(0, tAir / airMs));
    if (f.plan) {
      if (tAir < 0 || frac >= 1) {
        const ap = tAir < 0 ? from : to;
        return { lat: ap.lat, lon: ap.lon, altFt: ap.elev, headingDeg: Math.round(f.plan.waypoints[1]?.courseDeg ?? 0), groundSpeedKt: 0, phase: tAir < 0 ? 'boarding' : 'taxi-in', progress: +frac.toFixed(3) };
      }
      const p = positionOnPlan(f.plan, frac);
      return { lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5), altFt: Math.round(p.altFt), headingDeg: Math.round(p.headingDeg), groundSpeedKt: Math.round(type.cruiseKmh / 1.852), phase: p.phase, progress: +frac.toFixed(3) };
    }
    const pos = interpolate(from, to, frac);
    let phase = 'boarding', altFt = from.elev;
    const climb = 0.12, descent = 0.85;
    const ground = Math.max(from.elev, to.elev);
    // Helicopters cruise at a height above the terrain; short legs stay low.
    const cruise = Math.min(type.kind === 'helicopter' ? ground + type.cruiseAltFt : Math.max(type.cruiseAltFt, ground + 3000), ground + f.km * 100);
    if (tAir < 0) phase = 'boarding';
    else if (frac >= 1) { phase = 'taxi-in'; altFt = to.elev; }
    else if (frac < climb) { phase = 'climb'; altFt = from.elev + ((cruise - from.elev) * frac) / climb; }
    else if (frac > descent) { phase = 'descent'; altFt = to.elev + ((cruise - to.elev) * (1 - frac)) / (1 - descent); }
    else { phase = 'cruise'; altFt = cruise; }
    return {
      lat: +pos.lat.toFixed(5), lon: +pos.lon.toFixed(5), altFt: Math.round(altFt),
      headingDeg: Math.round(bearingDeg(pos, to)), groundSpeedKt: phase === 'boarding' || phase === 'taxi-in' ? 0 : Math.round(type.cruiseKmh / 1.852),
      phase, progress: +frac.toFixed(3),
    };
  }

  airportView(code) {
    const a = this.airports.get(code);
    if (!a) return null;
    const standings = this.influence.standings(code).map(s => ({ ...s, name: this.airlines.get(s.airlineId)?.name, color: this.airlines.get(s.airlineId)?.color }));
    return { ...a, holder: this.influence.holder(code), standings };
  }

  state() {
    const me = this.player;
    const now = this.now();
    if (!me) return { setup: false, now, timeScale: this.clock.scale };
    const typeView = Object.values(AIRCRAFT_TYPES);
    const pilots = [...this.pilots.values()].filter(p => p.airlineId === me.id).map(p => ({ ...p, rank: RANKS[p.rankId].name, nextRank: RANKS[p.rankId + 1] || null, wage: Math.round(RANKS[p.rankId].wage * (p.wageMult || 1)), planning: this.pending.has(p.id) }));
    const fleet = [...this.aircraft.values()].filter(a => a.airlineId === me.id).map(a => ({ ...a, typeName: AIRCRAFT_TYPES[a.type].name }));
    const flights = [...this.flights.values()].map(f => ({
      id: f.id, airlineId: f.airlineId, mine: f.airlineId === me.id, pilotId: f.pilotId, type: f.type, from: f.from, to: f.to, km: f.km,
      departAt: f.departAt, arriveAt: f.arriveAt, revenue: f.airlineId === me.id ? f.revenue : undefined, pos: this.flightPosition(f, now),
      path: f.plan ? f.plan.waypoints.map(w => [w.lat, w.lon]) : null, route: f.plan?.route,
    }));
    const contested = new Set([...this.influence.airports(), ...me.focusAirports, me.hub]);
    const airports = [...contested].map(c => this.airportView(c)).filter(Boolean)
      .sort((a, b) => (b.standings.find(s => s.airlineId === me.id)?.score || 0) - (a.standings.find(s => s.airlineId === me.id)?.score || 0));
    const weekEnd = Clock.weekStart(Clock.weekIndex(now) + 1);
    return {
      setup: true, now, timeScale: this.clock.scale, weekEndsAt: weekEnd,
      airline: me, pilots, fleet, flights,
      airlines: [...this.airlines.values()].map(a => ({ id: a.id, name: a.name, color: a.color, hub: a.hub, isPlayer: a.isPlayer, fleet: [...this.aircraft.values()].filter(x => x.airlineId === a.id).length })),
      airports, candidates: this.meta.candidates, aircraftTypes: typeView, focuses: FOCUSES, ranks: RANKS, influenceRules: INFLUENCE,
      events: this.events.filter(e => !e.airlineId || e.airlineId === me.id || e.kind === 'rival' || e.kind === 'influence').slice(-120),
    };
  }
}
