// The live readings as short text for Claude. Anything unread says "unknown".
import { DOOR_NAMES } from './words.js';
const LB = 2.20462;
const n = (v, unit = '', round = 1) => (v === undefined ? 'unknown' : `${Math.round(v / round) * round}${unit}`);
const yn = (v, a = 'on', b = 'off') => (v === undefined ? 'unknown' : v ? a : b);

export function describe(s, { copilot = [], flying = null, sim } = {}) {
  if (!s) return 'No simulator is connected: no readings at all.';
  const shut = Object.keys(DOOR_NAMES).map(k => [DOOR_NAMES[k], s.doors?.[k]]);
  const open = shut.filter(([, v]) => v >= 0.02).map(([k]) => k), unread = shut.filter(([, v]) => v === undefined).map(([k]) => k);
  const lines = [
    `Aircraft ${s.aircraft}${sim ? ` in ${sim}` : ''}${s.paused ? ', simulator PAUSED' : ''}, ${yn(s.onGround, 'on the ground', 'airborne')}, position ${s.lat?.toFixed(3) ?? 'unknown'} ${s.lon?.toFixed(3) ?? ''}`,
    `Altitude ${n(s.altFt, ' ft', 10)}, above ground ${n(s.aglFt, ' ft', 10)}, airspeed ${n(s.iasKt, ' kt')}, ground speed ${n(s.gsKt, ' kt')}, vertical speed ${n(s.vsFpm, ' fpm', 50)}, heading ${n(s.headingMag)}, wind ${n(s.windDir)} at ${n(s.windKt, ' kt')}`,
    `Fuel ${n(s.fuelKg === undefined ? undefined : s.fuelKg * LB, ' lb', 100)}, weight ${n(s.massKg === undefined ? undefined : s.massKg * LB, ' lb', 100)}, engines ${s.engines ? s.engines.map(e => (e ? 'running' : 'off')).join('/') : 'unknown'}, N1 ${s.n1 ? s.n1.map(x => Math.round(x)).join('/') : 'unknown'}`,
  ];
  if (s.known) lines.push(
    `Doors: ${open.length ? `OPEN: ${open.join(', ')}` : unread.length ? '' : 'all closed'}${unread.length ? ` unknown: ${unread.join(', ')}` : ''}`,
    `Cabin altitude ${n(s.cabinAltFt, ' ft', 50)}, rate ${n(s.cabinRateFpm, ' fpm', 50)}, difference ${s.cabinDiffPsi?.toFixed(1) ?? 'unknown'} psi, warning light ${yn(s.cabinWarning)}, selector ${s.pressMode ?? 'unknown'}, FLT ALT ${n(s.fltAltFt)}, LAND ALT ${n(s.landAltFt)}`,
    `Bleeds ${yn(s.bleed1)}/${yn(s.bleed2)}, APU bleed ${yn(s.bleedApu)}, packs ${s.packL ?? 'unknown'}/${s.packR ?? 'unknown'}, isolation valve ${s.isolation ?? 'unknown'}`,
    `Centre tank ${n(s.centreFuelKg === undefined ? undefined : s.centreFuelKg * LB, ' lb', 100)}, centre pump switches ${yn(s.centrePumps?.[1])}/${yn(s.centrePumps?.[2])}, their LOW PRESSURE lights ${yn(s.centreLowPressure?.[1], 'LIT', 'out')}/${yn(s.centreLowPressure?.[2], 'LIT', 'out')}`,
    `Flaps ${s.flaps ?? 'unknown'}, gear ${s.gear ? (s.gear.every(g => g > 0.98) ? 'down' : s.gear.every(g => g < 0.02) ? 'up' : 'moving') : 'unknown'}, parking brake ${yn(s.parkingBrake, 'set', 'released')}, beacon ${yn(s.beacon)}, position lights ${s.positionLight ?? 'unknown'}, autopilot A ${yn(s.autopilot)}`,
    `Selected altitude ${n(s.selAltFt)}, speed ${n(s.selSpeed)}, heading ${n(s.selHeading)}; takeoff flaps ${s.takeoffFlaps ?? 'not entered'}, V1 ${s.v1 ?? 'not entered'}, VR ${s.vr ?? 'not entered'}`,
  );
  else lines.push(
    `Flaps ${s.flaps ?? 'unknown'}, parking brake ${yn(s.parkingBrake, 'set', 'released')}, autopilot ${yn(s.autopilot)}, selected altitude ${n(s.selAltFt)}, heading ${n(s.selHeading)}, speed ${n(s.selSpeed)}`,
    'This is not the Zibo 737: no readings for doors, cabin and other switches, and no checklist.',
  );
  if (flying !== null) lines.push(flying ? `YOU are flying the aircraft now${flying === true ? '' : ` (${flying})`}.` : 'You are not flying: the captain or the autopilot is.');
  if (copilot.length) lines.push(`What you did and reported lately, oldest first: ${copilot.join(' | ')}`);
  return lines.join('\n');
}
