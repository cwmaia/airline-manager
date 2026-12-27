// Puts a plan into X-Plane before engine start: writes the .fms file the
// Garmin or FMS loads, and sets fuel and payload from the plan. Refuses to
// touch fuel unless the aircraft is parked, since career services (FSCharter)
// invalidate a flight whose fuel changes in the air.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { toFms } from '../flightplan/formats.js';

export function writeFms(plan, xplaneFolder, t = Date.now()) {
  const dir = join(xplaneFolder, 'Output', 'FMS plans');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${plan.from}${plan.to}.fms`);
  writeFileSync(file, toFms(plan, t));
  return file;
}

// Spreads fuel over the tanks by their share of capacity, never over capacity.
export function fuelPerTank(totalKg, capacityKg, ratios) {
  const fuel = Math.min(totalKg, capacityKg);
  const sum = ratios.reduce((a, b) => a + b, 0) || 1;
  return ratios.map(r => Math.round((fuel * r) / sum * 10) / 10);
}

const DR = {
  ground: 'sim/flightmodel/failures/onground_any',
  gs: 'sim/flightmodel/position/groundspeed',
  tankRatio: 'sim/aircraft/overflow/acf_tank_rat',
  fuelCap: 'sim/aircraft/weight/acf_m_fuel_tot',
  fuel: 'sim/flightmodel/weight/m_fuel',
  payload: 'sim/flightmodel/weight/m_fixed',
  maxWeight: 'sim/aircraft/weight/acf_m_max',
  empty: 'sim/aircraft/weight/acf_m_empty',
};

// x: a connected XPlaneClient. Returns what it set, or why it did not.
// opts.airborne allows it in flight, for landing practice only.
export async function loadFuelAndPayload(x, plan, opts = {}) {
  const v = {};
  for (const [k, n] of Object.entries(DR)) v[k] = await x.get(n);
  if (!opts.airborne && (!v.ground || v.gs > 1)) return { ok: false, reason: 'the aircraft is moving or airborne; fuel and payload are set only when parked' };
  const out = { ok: true };
  if (plan.fuelKg?.ramp) {
    const ratios = (v.tankRatio ?? []).filter(r => r > 0);
    const tanks = fuelPerTank(plan.fuelKg.ramp, v.fuelCap, ratios);
    const writes = tanks.map((kg, i) => [DR.fuel, kg, i]);
    await x.lookup([DR.fuel, DR.payload]);
    x.set(writes);
    out.fuelKg = tanks.reduce((a, b) => a + b, 0);
    if (plan.fuelKg.ramp > v.fuelCap) out.note = `plan wants ${plan.fuelKg.ramp} kg but the tanks hold ${Math.round(v.fuelCap)} kg`;
  }
  if (plan.payloadKg !== null && plan.payloadKg !== undefined) {
    const room = Math.max(0, v.maxWeight - v.empty - (out.fuelKg ?? 0));
    const payload = Math.min(plan.payloadKg, room);
    await x.lookup([DR.payload]);
    x.set([[DR.payload, payload]]);
    out.payloadKg = Math.round(payload);
    if (payload < plan.payloadKg) out.note = [out.note, `payload cut to ${Math.round(payload)} kg to stay under max weight`].filter(Boolean).join('; ');
  }
  return out;
}
