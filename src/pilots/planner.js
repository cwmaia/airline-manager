// Builds the menu of legal flight plans for a pilot. The AI only ever picks
// from this menu, so a model can't invent jobs, overload a plane or overspend.
import { AIRCRAFT_TYPES, RANKS } from '../world/catalog.js';
import { distanceKm } from '../world/geo.js';

const MAX_OPTIONS = 6;

function load(jobs, type) {
  let seats = type.seats, kg = type.cargoKg;
  const picked = [];
  for (const j of [...jobs].sort((a, b) => b.pay / (b.kind === 'pax' ? b.amount * 100 : b.amount) - a.pay / (a.kind === 'pax' ? a.amount * 100 : a.amount))) {
    if (j.kind === 'pax' && j.amount <= seats) { seats -= j.amount; picked.push(j); }
    else if (j.kind === 'cargo' && j.amount <= kg) { kg -= j.amount; picked.push(j); }
  }
  return { picked, pax: type.seats - seats, kg: type.cargoKg - kg };
}

export function buildOptions({ pilot, aircraft, airline, jobs, airports }) {
  const type = AIRCRAFT_TYPES[aircraft.type];
  const here = airports.get(aircraft.location);
  const wage = RANKS[pilot.rankId].wage * (pilot.wageMult || 1);
  const byDest = new Map();
  for (const j of jobs) {
    if (j.km > type.rangeKm) continue;
    if (type.minRunwayM && (airports.get(j.to)?.rwyM || 0) < type.minRunwayM) continue;
    if (!byDest.has(j.to)) byDest.set(j.to, []);
    byDest.get(j.to).push(j);
  }
  const hub = airports.get(airline.hub);
  const plans = [];
  const mk = (to, km, loaded) => {
    const hours = km / type.cruiseKmh + type.turnaroundMin / 60;
    const revenue = loaded.picked.reduce((s, j) => s + j.pay, 0);
    const cost = Math.round(km * type.costPerKm + hours * wage);
    const dest = airports.get(to);
    return {
      to, km: Math.round(km), hours: +hours.toFixed(2), jobIds: loaded.picked.map(j => j.id),
      jobs: loaded.picked.map(j => ({ kind: j.kind, amount: j.amount, tag: j.tag, pay: j.pay })),
      pax: loaded.pax, kg: loaded.kg, revenue, cost, profit: revenue - cost,
      profitPerHour: Math.round((revenue - cost) / hours),
      destName: dest.name, destSize: dest.size,
      target: (airline.focusAirports || []).includes(to),
      newAirport: !airline.visited?.[to],
      kmFromHubAfter: Math.round(distanceKm(dest, hub)),
    };
  };
  for (const [to, list] of byDest) plans.push(mk(to, list[0].km, load(list, type)));

  // Repositioning legs: home to the hub, or toward a target airport.
  const ferries = [];
  if (aircraft.location !== airline.hub) ferries.push(airline.hub);
  for (const t of airline.focusAirports || []) if (t !== aircraft.location) ferries.push(t);
  for (const to of new Set(ferries)) {
    const km = distanceKm(here, airports.get(to));
    if (km <= type.rangeKm && !plans.some(p => p.to === to)) plans.push({ ...mk(to, km, { picked: [], pax: 0, kg: 0 }), ferry: true });
  }

  // Stranded (no paying work, hub out of range): reposition toward the hub.
  if (!plans.some(p => p.revenue > 0) && !plans.some(p => p.ferry && p.to === airline.hub)) {
    const step = airports.within(here, type.rangeKm, 30)
      .filter(c => c.airport.size >= 2 && (!type.minRunwayM || c.airport.rwyM >= type.minRunwayM))
      .sort((a, b) => distanceKm(a.airport, hub) - distanceKm(b.airport, hub))[0];
    if (step && distanceKm(step.airport, hub) < distanceKm(here, hub)) plans.push({ ...mk(step.airport.code, step.km, { picked: [], pax: 0, kg: 0 }), ferry: true });
  }

  // Shortlist: a few of the best by different measures, so every focus has a fair pick.
  const paying = plans.filter(p => p.revenue > 0);
  const best = (arr, f) => [...arr].sort((a, b) => f(b) - f(a));
  const short = new Set([
    ...best(paying, p => p.profitPerHour).slice(0, 3),
    ...best(paying, p => p.pax * 100).slice(0, 1),
    ...best(paying, p => p.kg).slice(0, 1),
    ...best(paying.filter(p => p.target), p => p.revenue).slice(0, 1),
    ...best(paying.filter(p => p.newAirport), p => p.profitPerHour).slice(0, 1),
    ...best(paying, p => -p.hours).slice(0, 1),
    ...plans.filter(p => p.ferry),
  ]);
  return [...short].slice(0, MAX_OPTIONS + 2).map((p, i) => ({ ...p, index: i }));
}
