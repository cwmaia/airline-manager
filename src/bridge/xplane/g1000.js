// Loads a stored .fms flight plan into the G1000 by pressing the MFD's keys,
// the way the X-Plane G1000 manual describes ("[MFD] Loading a Flight Plan"):
// FPL, FMS inner knob right (FLIGHT PLAN CATALOG), push the inner knob (cursor),
// outer knob to the plan, ENT. The web API cannot read the screen, so the plan's
// place in the catalog comes from the folder listing, and the result is checked
// through the GPS's active waypoint afterwards.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const MFD = k => `sim/GPS/g1000n3_${k}`;
const NEXT_WPT = 'sim/cockpit2/radios/indicators/gps_nav_id';

// Catalog order: the .fms files of Output/FMS plans, sorted by name.
export function catalogIndex(xplaneFolder, fileName) {
  const files = readdirSync(join(xplaneFolder, 'Output', 'FMS plans'))
    .filter(f => /\.fms$/i.test(f))
    .sort((a, b) => a.toUpperCase().localeCompare(b.toUpperCase()));
  const i = files.findIndex(f => f.toUpperCase() === fileName.toUpperCase());
  if (i < 0) throw new Error(`${fileName} is not in Output/FMS plans`);
  return { index: i, files };
}

// The key presses, in order. `index` = place of the plan in the catalog.
export function loadKeys(index) {
  return ['fpl', 'fms_inner_up', 'cursor', ...Array(index).fill('fms_outer_up'), 'ent'].map(MFD);
}

const decode = v => (typeof v === 'string' ? Buffer.from(v, 'base64').toString('latin1').replace(/\0.*$/s, '').trim() : '');

// x: an XPlaneClient. plan: { from, to, waypoints }. Presses one key every
// `gapMs` (the G1000 needs a moment to redraw) and reports what the GPS shows.
export async function loadPlanIntoG1000(x, xplaneFolder, plan, { gapMs = 350 } = {}) {
  const file = `${plan.from}${plan.to}.fms`;
  const { index, files } = catalogIndex(xplaneFolder, file);
  const before = decode(await x.get(NEXT_WPT).catch(() => ''));
  const keys = loadKeys(index);
  for (const k of keys) {
    await x.command(k);
    await new Promise(r => setTimeout(r, gapMs));
  }
  await new Promise(r => setTimeout(r, 800));
  const after = decode(await x.get(NEXT_WPT).catch(() => ''));
  const idents = plan.waypoints.map(w => w.ident);
  return { file, catalogPosition: index + 1, catalogSize: files.length, keys, gpsWaypointBefore: before, gpsWaypoint: after, looksLoaded: idents.includes(after) };
}
