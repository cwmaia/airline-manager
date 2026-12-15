// Sim bridge API. A simulator plugin (X-Plane first, in step 2) talks only to
// these routes, so the game server never depends on any one simulator.
// See docs/bridge.md for the contract.
import { AIRCRAFT_TYPES } from '../world/catalog.js';
import { GameError } from '../game.js';

export const BRIDGE_VERSION = 1;

export function bridgeRoutes(game, airports) {
  return {
    'GET /api/bridge/info': () => ({
      bridgeVersion: BRIDGE_VERSION,
      gameTime: game.now(),
      timeScale: game.clock.scale,
      aircraftTypes: Object.values(AIRCRAFT_TYPES).map(t => ({ id: t.id, name: t.name, kind: t.kind, simClass: t.simClass, icaoHint: t.icaoHint, cruiseKmh: t.cruiseKmh, cruiseAltFt: t.cruiseAltFt })),
      airlines: [...game.airlines.values()].map(a => ({ id: a.id, name: a.name, color: a.color, hub: a.hub, isPlayer: a.isPlayer })),
    }),
    // Every flight in the air, with a position the sim can draw as traffic or ride along with.
    // Optional filters: ?airline=<id>, ?near=<ICAO>&radiusKm=<n>
    'GET /api/bridge/flights': (_, q) => {
      const now = game.now();
      let list = [...game.flights.values()];
      if (q.get('airline')) list = list.filter(f => f.airlineId === q.get('airline'));
      const near = q.get('near') && airports.get(q.get('near').toUpperCase());
      const radius = Number(q.get('radiusKm') || 300);
      const out = list.map(f => {
        const a = game.aircraft.get(f.aircraftId), p = game.pilots.get(f.pilotId);
        return {
          id: f.id, airlineId: f.airlineId, callsign: a?.tail, pilot: p?.name, type: f.type,
          icaoHint: AIRCRAFT_TYPES[f.type].icaoHint, from: f.from, to: f.to, departAt: f.departAt, arriveAt: f.arriveAt,
          ...game.flightPosition(f, now),
        };
      });
      if (!near) return { gameTime: now, flights: out };
      const R = 6371, rad = d => (d * Math.PI) / 180;
      return {
        gameTime: now,
        flights: out.filter(f => {
          const dLat = rad(f.lat - near.lat), dLon = rad(f.lon - near.lon);
          const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(near.lat)) * Math.cos(rad(f.lat)) * Math.sin(dLon / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h)) <= radius;
        }),
      };
    },
    'GET /api/bridge/flight': (_, q) => {
      const f = game.flights.get(q.get('id'));
      if (!f) throw new GameError('Flight not found (it may have landed)', 404);
      const turnMs = AIRCRAFT_TYPES[f.type].turnaroundMin * 60_000;
      const a = game.aircraft.get(f.aircraftId), p = game.pilots.get(f.pilotId);
      return {
        id: f.id, from: f.from, to: f.to, type: f.type, callsign: a?.tail, pilot: p?.name,
        gameTime: game.now(), timeScale: game.clock.scale, departAt: f.departAt, arriveAt: f.arriveAt,
        // Game times the wheels leave and touch the ground: progress 0 and 1 of the plan.
        airborneAt: f.departAt + turnMs / 2, touchdownAt: f.arriveAt - turnMs / 2,
        ...game.flightPosition(f), plan: f.plan || null, fromAirport: airports.get(f.from), toAirport: airports.get(f.to) };
    },
    // Ride-along reports (the sim watched an AI flight land) are logged now.
    // Human-flown jobs (assisted, manual) arrive in step 4; their shape is fixed in docs/bridge.md.
    // Live position from a sim that is flying the flight for real (autopilot ride-along).
    'POST /api/bridge/position': b => game.simPosition(b?.flightId, b),
    'POST /api/bridge/report': b => {
      if (b?.mode !== 'ride-along') throw new GameError('Human flight reports arrive in step 4 (see docs/bridge.md)', 501);
      return game.rideAlongReport(b);
    },
  };
}
