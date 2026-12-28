// Microsoft Flight Simulator as the talking crew sees it. The copilot program
// that flies there also reads the aircraft, and sends everything over one pipe
// (line.js). So this app needs no simulator library of its own, and only one
// program ever moves the controls.
import { Copilot } from '../../crew/voice/copilot.js';
import { MSFS_PIPE } from './line.js';

const QUIET_MS = 3000;                                       // older readings than this are not shown as now
const NUMBERS = ['simTime', 'lat', 'lon', 'altFt', 'aglFt', 'iasKt', 'gsKt', 'vsFpm', 'headingMag', 'windKt', 'windDir', 'fuelKg', 'massKg', 'flaps', 'selAltFt', 'selHeading', 'selSpeed'];
const FLAGS = ['paused', 'onGround', 'parkingBrake', 'beacon', 'autopilot'];
const LISTS = { engines: 'boolean', gear: 'number' };

// Keeps only values of the right kind. The rest is left out, so it counts as unknown.
export function readings(r) {
  const s = {};
  if (!r || typeof r !== 'object') return s;
  for (const k of NUMBERS) if (Number.isFinite(r[k])) s[k] = r[k];
  for (const k of FLAGS) if (typeof r[k] === 'boolean') s[k] = r[k];
  for (const [k, kind] of Object.entries(LISTS)) if (Array.isArray(r[k]) && r[k].length && r[k].every(v => typeof v === kind)) s[k] = r[k];
  return s;
}

export async function joinMsfs({ path = MSFS_PIPE, wait = 3000 } = {}) {
  let hello = null, latest = {}, at = 0, moved = 0, other = false;
  const flyer = new Copilot({ path, start: () => {}, patience: 7000,           // it looks up airports in the simulator first
    onReadings: m => { const was = latest.simTime; latest = readings(m); at = Date.now(); if (latest.simTime !== was) moved = at; }, onHello: m => { if (hello && m.aircraft !== hello.aircraft) other = true; else hello = m; } });
  if (!await flyer.join()) throw new Error('No copilot program for Flight Simulator');
  for (let t = 0; !(hello && at) && flyer.linked && t < wait; t += 50) await new Promise(r => setTimeout(r, 50));
  if (!hello || !at) { flyer.close(); throw new Error('The copilot program for Flight Simulator sends no readings'); }
  const aircraft = String(hello.aircraft ?? 'unknown aircraft').slice(0, 80);
  return {
    name: 'Flight Simulator', aircraft, path: `msfs:${aircraft}`, known: false, missing: [], talkReady: false, hands: null,
    flyer,
    // the program may take on more while it runs
    get can() { return Array.isArray(hello.can) ? hello.can : []; },
    get limits() { return hello.limits ?? {}; },
    get live() { return flyer.linked; },
    state: () => ({ aircraft, known: false, ...(Date.now() - at < QUIET_MS ? { ...latest, ...(Date.now() - moved > 1500 ? { paused: true } : {}) } : {}) }),   // its clock stands still: paused
    changed: async () => other,
    screen: () => null,
    close: () => flyer.close(),
  };
}
