// What a careful first officer checks, from plain values (no simulator names).
// Every item answers ok: true, false, or null when the value could not be read.
// Null is never counted as fine.
import { DOOR_NAMES } from './words.js';

const item = (id, ok, say, fix) => ({ id, ok, say, ...(fix ? { fix } : {}) });
// test: a function of the value; an unread value gives null
const on = (v, test = x => x === true) => (v === undefined || v === null ? null : test(v));
const every = (group, keys, test) => {
  const r = keys.map(k => on(group?.[k], test));
  return r.includes(false) ? false : r.includes(null) ? null : true;
};
const ft = v => `${Math.round(v).toLocaleString('en-US')} feet`;
const SHUT = v => v < 0.02;

function doors(s) {
  const names = Object.keys(DOOR_NAMES), open = names.filter(k => on(s.doors?.[k], SHUT) === false), unread = names.filter(k => on(s.doors?.[k], SHUT) === null);
  const list = a => a.map(k => DOOR_NAMES[k]).join(' and ');
  const out = [item('doors', open.length ? false : unread.length ? null : true, open.length ? `${list(open)} open` : unread.length ? `I can't read the ${list(unread)}` : 'All doors closed', open.length ? `Close the ${list(open)}` : undefined)];
  const w = every(s.windows, ['capt', 'fo'], SHUT);
  out.push(item('windows', w, w ? 'Side windows closed' : w === false ? 'A side window is open' : "I can't read the side windows"));
  return out;
}

function pressurization(s, plan) {
  const cruise = plan?.cruiseFt, field = plan?.waypoints?.at(-1)?.elev;
  const flt = cruise ? on(s.fltAltFt, v => Math.abs(v - cruise) <= 500) : null;
  const land = Number.isFinite(field) ? on(s.landAltFt, v => Math.abs(v - field) <= 100) : null;
  return [
    item('flight altitude', flt, flt === null ? "I can't check the flight altitude window" : flt ? `Flight altitude ${ft(s.fltAltFt)}` : `Flight altitude is ${ft(s.fltAltFt)}, the plan says ${ft(cruise)}`, flt === false ? `Set FLT ALT to ${Math.round(cruise)}` : undefined),
    item('landing altitude', land, land === null ? "I can't check the landing altitude window" : land ? `Landing altitude ${ft(s.landAltFt)}` : `Landing altitude is ${ft(s.landAltFt)}, ${plan.to} is at ${ft(field)}`, land === false ? `Set LAND ALT to ${Math.round(field / 50) * 50}` : undefined),
    simple('pressurization selector', on(s.pressMode, v => v === 'AUTO'), 'Pressurization on auto', `Pressurization selector is on ${s.pressMode}`),
  ];
}
const simple = (id, ok, good, bad) => item(id, ok, ok ? good : ok === false ? bad : `I can't read the ${id}`);

// Seen live: both centre pump switches on, but no pump running and the tank
// still full an hour later. So the LOW PRESSURE lights count, not the switches.
export const CENTRE_FUEL_KG = 450;                           // about 1,000 lb: below this the tank doesn't matter
function centreFuel(s) {
  const id = 'centre fuel pumps', { centreFuelKg: kg } = s;
  if (kg === undefined) return item(id, null, "I can't read the centre tank");
  if (kg < CENTRE_FUEL_KG) return item(id, true, 'No centre tank fuel to use');
  const pumps = every(s.centrePumps, [1, 2], x => x), pressure = every(s.centreLowPressure, [1, 2], x => !x);
  if (pumps === false) return item(id, false, 'There is fuel in the centre tank, but its pumps are not both on', 'Switch both centre pumps on');
  if (pressure === false) return item(id, false, 'A centre pump is switched on but shows low pressure', 'Switch the centre pumps off and on again');
  return item(id, pumps && pressure, pumps && pressure ? 'Centre pumps on, with pressure' : "I can't read the centre pumps");
}

export function pushCheck(s, plan) {
  return [
    ...doors(s), ...pressurization(s, plan),
    simple('beacon', on(s.beacon), 'Beacon on', 'Beacon is off'),
    simple('window heat', every(s.windowHeat, ['l_side', 'l_fwd', 'r_side', 'r_fwd'], x => x), 'Window heat on', 'Window heat is not all on'),
    simple('fuel pumps', every(s.fuelPumps, ['lft1', 'lft2', 'rgt1', 'rgt2'], x => x), 'Wing tank pumps on', 'Wing tank pumps are not all on'),
  ];
}

export function takeoffCheck(s, plan) {
  const flaps = s.takeoffFlaps === undefined ? null : on(s.flaps, v => v === s.takeoffFlaps);
  return [
    ...doors(s), ...pressurization(s, plan),
    centreFuel(s),
    simple('engine bleeds', every(s, ['bleed1', 'bleed2'], x => x), 'Engine bleeds on', 'An engine bleed is off'),
    simple('packs', every(s, ['packL', 'packR'], v => v !== 'OFF'), 'Packs on', 'A pack is off'),
    simple('isolation valve', on(s.isolation, v => v === 'AUTO'), 'Isolation valve auto', `Isolation valve is on ${s.isolation}`),
    simple('A P U bleed', on(s.bleedApu, v => !v), 'A P U bleed off', 'A P U bleed is still on'),
    simple('probe heat', every(s.probeHeat, ['capt', 'fo'], x => x), 'Probe heat on', 'Probe heat is off'),
    simple('position lights', on(s.positionLight, v => v === 'STROBE'), 'Position lights and strobes on', 'Position lights are not on strobe and steady'),
    simple('beacon', on(s.beacon), 'Beacon on', 'Beacon is off'),
    item('takeoff flaps', flaps, flaps === null ? "I can't compare the flaps with the flight computer" : flaps ? `Flaps ${s.flaps}` : `Flaps are at ${s.flaps}, the flight computer says ${s.takeoffFlaps}`),
    item('takeoff speeds', s.v1 && s.vr ? true : null, s.v1 && s.vr ? `V 1 ${Math.round(s.v1)}, rotate ${Math.round(s.vr)}` : "I don't see takeoff speeds in the flight computer"),
  ];
}

// Correct switches do not prove that the cabin pressurizes, so this judges the
// result. Seen live: healthy at 13,600 ft with the cabin at 6,800 and 2.7 psi;
// failing at 11,500 ft with the cabin at 10,300 and 0.4 psi.
export function cabinCheck(s, fieldFt = 0) {
  if (s.cabinAltFt === undefined || s.altFt === undefined) return item('cabin', null, "I can't read the cabin altitude");
  const climbed = s.altFt - fieldFt, held = s.altFt - s.cabinAltFt;
  const say = `Cabin altitude ${ft(Math.round(s.cabinAltFt / 100) * 100)}${s.cabinDiffPsi === undefined ? '' : `, ${s.cabinDiffPsi.toFixed(1)} p s i`}`;
  if (s.cabinWarning) return item('cabin', false, `Cabin altitude warning. ${say}`);
  if (s.cabinAltFt > Math.max(8500, fieldFt + 500)) return item('cabin', false, `The cabin is too high. ${say}`);
  if (climbed > 4000 && held < climbed * 0.25) return item('cabin', false, `The cabin is not pressurizing. ${say}`);
  return item('cabin', true, `${say}, normal`);
}

export function stableCheck(s) {
  const gear = on(s.gear, g => g.every(x => x > 0.98)), flaps = on(s.flaps, f => f >= 30), sink = on(s.vsFpm, v => v > -1000);
  const speed = s.selSpeed === undefined || s.selSpeed < 100 ? null : on(s.iasKt, v => v - s.selSpeed <= 15 && v - s.selSpeed >= -5);
  const bad = [[gear, 'gear not down'], [flaps, 'flaps not set for landing'], [sink, 'sinking too fast'], [speed, s.iasKt > s.selSpeed ? 'too fast' : 'too slow']];
  const wrong = bad.filter(([ok]) => ok === false).map(([, w]) => w);
  if (wrong.length) return item('approach', false, `Not stable: ${wrong.join(', ')}`);
  return bad.some(([ok]) => ok === null) ? item('approach', null, "I can't confirm we're stable") : item('approach', true, 'Stable');
}

export function summary(items, ready = 'Ready.') {
  const bad = items.filter(i => i.ok === false), unknown = items.filter(i => i.ok === null);
  if (!bad.length && !unknown.length) return ready;
  return [bad.length ? `Not yet. ${bad.map(i => i.say).join('. ')}.` : '', unknown.length ? `${unknown.map(i => i.say).join('. ')}. Please look yourself.` : ''].filter(Boolean).join(' ');
}
