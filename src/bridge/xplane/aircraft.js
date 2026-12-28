// Aircraft profiles: what a crew needs to know about one type. Speeds, flap
// detents, the switches on its panel, which autopilot modes it has, and its
// checklists. The systems layer (systems.js) turns these into dataref writes
// and command presses, so the copilot flips the same switches a pilot would.

import { ZIBO } from './zibo.js';

const DR = {
  battery: { dataref: 'sim/cockpit2/electrical/battery_on', index: 0 },
  alternator: { dataref: 'sim/cockpit2/electrical/generator_on', index: 0 },
  avionics: { dataref: 'sim/cockpit2/switches/avionics_power_on' },
  beacon: { dataref: 'sim/cockpit2/switches/beacon_on' },
  nav: { dataref: 'sim/cockpit2/switches/navigation_lights_on' },
  strobe: { dataref: 'sim/cockpit2/switches/strobe_lights_on' },
  taxi: { dataref: 'sim/cockpit2/switches/taxi_light_on' },
  landing: { dataref: 'sim/cockpit2/switches/landing_lights_on' },
  fuelPump: { dataref: 'sim/cockpit2/engine/actuators/fuel_pump_on', index: 0 },
  pitotHeat: { dataref: 'sim/cockpit2/ice/ice_pitot_heat_on_pilot' },
  // 0 off, 1 right, 2 left, 3 both, 4 start
  magnetos: { dataref: 'sim/cockpit2/engine/actuators/ignition_key', index: 0, kind: 'level' },
  // 0 none, 1 left, 2 centre, 3 right, 4 all
  fuelSelector: { dataref: 'sim/cockpit2/fuel/fuel_tank_selector', kind: 'level' },
  mixture: { dataref: 'sim/cockpit2/engine/actuators/mixture_ratio_all', kind: 'ratio' },
  throttle: { dataref: 'sim/cockpit2/engine/actuators/throttle_ratio_all', kind: 'ratio' },
  carbHeat: { dataref: 'sim/cockpit2/engine/actuators/carb_heat_ratio', index: 0, kind: 'ratio' },
  parkingBrake: { dataref: 'sim/cockpit2/controls/parking_brake_ratio', kind: 'ratio' },
  // 0 off, 1 standby, 2 on, 3 alt
  transponder: { dataref: 'sim/cockpit2/radios/actuators/transponder_mode', kind: 'level' },
  squawk: { dataref: 'sim/cockpit2/radios/actuators/transponder_code', kind: 'level' },
  gear: { dataref: 'sim/cockpit2/controls/gear_handle_down' },
  // -0.5 armed, 0 stowed, 1 full
  speedbrake: { dataref: 'sim/cockpit2/controls/speedbrake_ratio', kind: 'ratio' },
  // 0 RTO, 1 off, 2 and up increasing levels
  autobrake: { dataref: 'sim/cockpit2/switches/auto_brake_level', kind: 'level' },
};

// Autopilot buttons. Mode buttons toggle, so the systems layer reads the
// status dataref first (0 off, 1 armed, 2 active) and presses only if needed.
const AUTOPILOT = {
  servos: { command: 'sim/autopilot/servos_on', off: 'sim/autopilot/servos_off_any', status: 'sim/cockpit2/autopilot/servos_on' },
  fd: { command: 'sim/autopilot/fdir_on', status: 'sim/cockpit2/autopilot/flight_director_mode' },
  hdg: { command: 'sim/autopilot/heading', status: 'sim/cockpit2/autopilot/heading_status' },
  nav: { command: 'sim/autopilot/NAV', status: 'sim/cockpit2/autopilot/nav_status' },
  gpss: { command: 'sim/autopilot/gpss', status: 'sim/cockpit2/autopilot/gpss_status' },
  alt: { command: 'sim/autopilot/altitude_hold', status: 'sim/cockpit2/autopilot/altitude_hold_status' },
  vs: { command: 'sim/autopilot/vertical_speed', status: 'sim/cockpit2/autopilot/vvi_status' },
  vnav: { command: 'sim/autopilot/vnav', status: 'sim/cockpit2/autopilot/vnav_status' },
  apr: { command: 'sim/autopilot/approach', status: 'sim/cockpit2/autopilot/approach_status' },
  flc: { command: 'sim/autopilot/level_change', status: 'sim/cockpit2/autopilot/speed_status' },
  // airliners only: the localizer and glideslope halves of APP, and the autothrottle
  loc: { command: 'sim/autopilot/NAV', status: 'sim/cockpit2/autopilot/nav_status' },
  gs: { command: 'sim/autopilot/glide_slope', status: 'sim/cockpit2/autopilot/glideslope_status' },
  // -1 hard off, 0 armed, 1 holding airspeed, 2 holding N1, 3 retard
  at: { arm: 'sim/autopilot/autothrottle_arm', command: 'sim/autopilot/autothrottle_on', off: 'sim/autopilot/autothrottle_off', status: 'sim/cockpit2/autopilot/autothrottle_enabled' },
};

export const AUTOPILOT_DIALS = {
  heading: 'sim/cockpit2/autopilot/heading_dial_deg_mag_pilot',
  altitude: 'sim/cockpit2/autopilot/altitude_dial_ft',
  vs: 'sim/cockpit2/autopilot/vvi_dial_fpm',
  speed: 'sim/cockpit2/autopilot/airspeed_dial_kts',
};

const pick = (names, table) => Object.fromEntries(names.map(n => [n, table[n]]));

// Checklist items: { say, set: [item, value] } flips a switch,
// { say, flaps: '10' } sets the flaps, { say, ap: 'fd' } presses an autopilot button,
// { say, check: fn(state) } only verifies and calls out.
const C172_CHECKLISTS = {
  'before start': [
    { say: 'Parking brake set', set: ['parkingBrake', 1] },
    { say: 'Fuel selector both', set: ['fuelSelector', 4] },
    { say: 'Mixture rich', set: ['mixture', 1] },
    { say: 'Battery on', set: ['battery', 1] },
    { say: 'Alternator on', set: ['alternator', 1] },
    { say: 'Beacon on', set: ['beacon', 1] },
    { say: 'Fuel pump on', set: ['fuelPump', 1] },
    { say: 'Magnetos both', set: ['magnetos', 3] },
  ],
  'after start': [
    { say: 'Fuel pump off', set: ['fuelPump', 0] },
    { say: 'Avionics on', set: ['avionics', 1] },
    { say: 'Nav lights on', set: ['nav', 1] },
    { say: 'Taxi light on', set: ['taxi', 1] },
    { say: 'Transponder standby', set: ['transponder', 1] },
  ],
  'before takeoff': [
    { say: 'Flaps up', flaps: '0' },
    { say: 'Mixture rich', set: ['mixture', 1] },
    { say: 'Carb heat off', set: ['carbHeat', 0] },
    { say: 'Strobes on', set: ['strobe', 1] },
    { say: 'Landing light on', set: ['landing', 1] },
    { say: 'Transponder alt', set: ['transponder', 3] },
  ],
  'after takeoff': [
    { say: 'Flaps up', flaps: '0' },
    { say: 'Taxi light off', set: ['taxi', 0] },
  ],
  'cruise': [
    { say: 'Landing light off', set: ['landing', 0] },
  ],
  'descent': [
    { say: 'Mixture rich', set: ['mixture', 1] },
    { say: 'Landing light on', set: ['landing', 1] },
  ],
  'before landing': [
    { say: 'Mixture rich', set: ['mixture', 1] },
    { say: 'Fuel selector both', set: ['fuelSelector', 4] },
    { say: 'Landing light on', set: ['landing', 1] },
  ],
  'after landing': [
    { say: 'Flaps up', flaps: '0' },
    { say: 'Strobes off', set: ['strobe', 0] },
    { say: 'Landing light off', set: ['landing', 0] },
    { say: 'Taxi light on', set: ['taxi', 1] },
    { say: 'Transponder standby', set: ['transponder', 1] },
  ],
  'shutdown': [
    { say: 'Parking brake set', set: ['parkingBrake', 1] },
    { say: 'Throttle idle', set: ['throttle', 0] },
    { say: 'Avionics off', set: ['avionics', 0] },
    { say: 'Mixture cut-off', set: ['mixture', 0] },
    { say: 'Magnetos off', set: ['magnetos', 0] },
    { say: 'Lights off', set: ['nav', 0], also: [['taxi', 0], ['beacon', 0]] },
    { say: 'Alternator and battery off', set: ['alternator', 0], also: [['battery', 0]] },
  ],
};

const C172_BASE = {
  type: 'C172',
  engines: 1,
  // knots, indicated
  speeds: { rotate: 55, vx: 62, vy: 74, climb: 80, cruise: 110, descent: 105, pattern: 90, approach: 70, final: 65, vfe: { 10: 110, 20: 85, 30: 85 } },
  flaps: { '0': 0, '10': 1 / 3, '20': 2 / 3, '30': 1 },
  patternAglFt: 1000,
  cruiseClimbFpm: 500,
  descentFpm: -500,
  switches: pick(['battery', 'alternator', 'avionics', 'beacon', 'nav', 'strobe', 'taxi', 'landing', 'fuelPump', 'pitotHeat', 'magnetos', 'fuelSelector', 'mixture', 'throttle', 'carbHeat', 'parkingBrake', 'transponder', 'squawk'], DR),
  checklists: C172_CHECKLISTS,
};

// ---- Airliners. Speeds scale with the square root of weight from one reference
// weight; they are close to typical figures for the type and meant for the
// simulator only.
const JET_CHECKLISTS = {
  'before takeoff': [
    { say: 'Strobes on', set: ['strobe', 1] },
    { say: 'Landing lights on', set: ['landing', 1] },
    { say: 'Transponder on', set: ['transponder', 3] },
    { say: 'Speedbrake down', set: ['speedbrake', 0] },
    { say: 'Autobrake RTO', set: ['autobrake', 0] },
  ],
  'after takeoff': [
    { say: 'Gear up', set: ['gear', 0] },
    { say: 'Autobrake off', set: ['autobrake', 1] },
  ],
  // when we take over in the air, and again at the top of descent
  'in flight': [{ say: 'Navigation lights on', set: ['nav', 1] }, { say: 'Strobes on', set: ['strobe', 1] }, { say: 'Beacon on', set: ['beacon', 1] }],
  'ten thousand up': [{ say: 'Landing lights off', set: ['landing', 0] }],
  'ten thousand down': [{ say: 'Landing lights on', set: ['landing', 1] }],
  'before landing': [
    { say: 'Speedbrake armed', set: ['speedbrake', -0.5] },
    { say: 'Autobrake off, I brake by hand', set: ['autobrake', 1] },
    { say: 'Landing lights on', set: ['landing', 1] },
  ],
  'after landing': [
    { say: 'Speedbrake down', set: ['speedbrake', 0] },
    { say: 'Autobrake off', set: ['autobrake', 1] },
    { say: 'Flaps up', flaps: '0' },
    { say: 'Strobes off', set: ['strobe', 0] },
    { say: 'Landing lights off', set: ['landing', 0] },
  ],
};

const JET_BASE = {
  kind: 'jet',
  engines: 2,
  flightDirector: true,
  autopilot: pick(['servos', 'fd', 'hdg', 'gpss', 'alt', 'vs', 'flc', 'apr', 'loc', 'gs', 'at'], AUTOPILOT),
  switches: pick(['beacon', 'nav', 'strobe', 'taxi', 'landing', 'throttle', 'parkingBrake', 'transponder', 'squawk', 'gear', 'speedbrake', 'autobrake'], DR),
  checklists: JET_CHECKLISTS,
};

// The 737's own switches. `read` is [dataref, value once done, index]: the item
// is skipped when it already reads so, and checked again after the presses.
const b738 = n => `laminar/B738/${n}`;
const B738_CHECKLISTS = {
  ...JET_CHECKLISTS,
  'after landing': [
    ...JET_CHECKLISTS['after landing'],
    { say: 'Taxi light on', press: [b738('toggle_switch/taxi_light_brightness_pos_dn'), b738('toggle_switch/taxi_light_brightness_pos_dn')], read: [b738('toggle_switch/taxi_light_brightness_pos'), 2] },
    { say: 'Transponder standby', set: ['transponder', 1] },
    { say: 'Probe heat off', press: [b738('toggle_switch/capt_probes_pos_off'), b738('toggle_switch/fo_probes_pos_off')], read: [b738('toggle_switch/capt_probes_pos'), 0] },
  ],
  parking: [
    { say: 'Taxi light off', press: [b738('toggle_switch/taxi_light_brightness_pos_up'), b738('toggle_switch/taxi_light_brightness_pos_up')], read: [b738('toggle_switch/taxi_light_brightness_pos'), 0] },
    { say: 'Engine 1 fuel cut off', press: [b738('engines/condition_lever_1_cutoff')], read: [b738('engine/slider/condition_lever1_target'), 0] },
    { say: 'Engine 2 fuel cut off', press: [b738('engines/condition_lever_2_cutoff')], read: [b738('engine/slider/condition_lever2_target'), 0] },
    { say: 'Seat belt sign off', press: [b738('toggle_switch/seatbelt_sign_up'), b738('toggle_switch/seatbelt_sign_up')], read: [b738('toggle_switch/seatbelt_sign_pos'), 0] },
    { say: 'Engines winding down', until: ['sim/cockpit2/engine/indicators/N1_percent', 8, [0, 1]] },
    { say: 'Beacon off', set: ['beacon', 0] },
    { say: 'Generators off', press: [b738('switch/gen1_up'), b738('switch/gen2_up')] },
    { say: 'Fuel pumps off', set: ['fuelPumpLeft', 0], also: [['fuelPumpCentre', 0], ['fuelPumpRight', 0]] },
    { say: 'Window heat off', press: ['sim/ice/window_heat_off', 'sim/ice/window2_heat_off', 'sim/ice/window3_heat_off', 'sim/ice/window4_heat_off'] },
    { say: 'Hydraulic pumps off', press: ['hydraulic_acmp_off', 'hydraulic_acmp2_off', 'hydraulic_eng1A_off', 'hydraulic_eng2B_off'].map(c => `sim/flight_controls/${c}`) },
    { say: 'Left pack off', press: [b738('switch/Lpack_up'), b738('switch/Lpack_up')], read: [b738('pressurization/l_pack_pos'), -1] },
    { say: 'Right pack off', press: [b738('switch/Rpack_up'), b738('switch/Rpack_up')], read: [b738('pressurization/r_pack_pos'), -1] },
    { say: 'Engine bleeds off', press: ['sim/bleed_air/engine_1_off', 'sim/bleed_air/engine_2_off'] },
    { say: 'Navigation lights off', set: ['nav', 0] },
    { say: 'Standby power off', press: ['sim/electrical/battery_2_off'], read: ['sim/cockpit2/electrical/battery_on', 0, 1] },
    { say: 'Battery off', press: ['sim/electrical/battery_1_off'], read: ['sim/cockpit2/electrical/battery_on', 0, 0] },
  ],
};

// The A330's own scripts drive the strobe switch (OFF, AUTO, ON) and the
// transponder, and overwrite the standard settings, so it needs its own items.
const strobeCmd = dir => `laminar/A333/toggle_switch/strobe_pos_${dir}`;
const A333_CHECKLISTS = {
  ...JET_CHECKLISTS,
  'before takeoff': [
    { say: 'Strobes on', press: [strobeCmd('up'), strobeCmd('up')] },
    { say: 'Transponder: please set it to AUTO, altitude reporting on and TA/RA', ask: true },
    ...JET_CHECKLISTS['before takeoff'].filter(i => !['strobe', 'transponder'].includes(i.set?.[0])),
  ],
  'after landing': [
    ...JET_CHECKLISTS['after landing'].filter(i => i.set?.[0] !== 'strobe'),
    { say: 'Strobes auto', press: [strobeCmd('dn')] },
  ],
  'in flight': [
    ...JET_CHECKLISTS['in flight'].filter(i => i.set?.[0] !== 'strobe'),
    { say: 'Strobes on', press: [strobeCmd('up'), strobeCmd('up')] },
  ],
};
const without = (obj, ...keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

const evenDetents = labels => Object.fromEntries(labels.map((l, i) => [l, i / (labels.length - 1)]));
const byWeight = (refKg, kts) => massKg => Math.round(kts * Math.sqrt(massKg / refKg));

// Flying numbers shared by both 737s: X-Plane's own and the Zibo.
const B737_FLYING = {
  flaps: evenDetents(['0', '1', '2', '5', '10', '15', '25', '30', '40']),
  speeds: {
    vr: byWeight(70000, 154), v2: byWeight(70000, 160), vref: byWeight(65000, 148),
    climb: 290, climbMach: 0.77, cruiseMach: 0.78, descent: 280,
    vfe: { 1: 250, 2: 250, 5: 250, 10: 210, 15: 200, 25: 190, 30: 175, 40: 162 },
  },
  takeoff: { flaps: '5', throttle: 1, fullThrustKg: 68000, pitch: 15, liftoffPitch: 9 },
  // flaps come in as speed passes V2 plus these knots
  retract: [{ flaps: '1', overV2: 25 }, { flaps: '0', overV2: 48 }],
  // nm to touchdown at which each step of the approach begins
  approach: [
    { nm: 24, speed: 210, flaps: '1' },
    { nm: 18, speed: 180, flaps: '5' },
    // 160 knots until about 5 miles, then set up and on speed by 1,000 ft
    { nm: 7, speed: 160, flaps: '15', gear: true },
    { nm: 5.2, speed: 'vapp', flaps: '30' },
  ],
  goAroundFlaps: '15',
  // sink: ft/s left at the wheels; short: a firmer, shorter flare for short runways, nose no lower than settle
  landing: { flareRate: 0.23, retardFt: 36, maxPitch: 7, sink: 3.2, short: { flareRate: 0.28, retardFt: 36, sink: 5, settle: 2 } },
  // ICAO size letter, wheelbase, nosewheel ahead of the reference point, nosewheel angle at full pedal, corner radius
  taxi: { size: 'C', wheelbaseM: 15.4, noseM: 14.3, steerDeg: 78, radiusM: 30, maxThrottle: 0.3 },
};

export const PROFILES = [
  {
    ...C172_BASE,
    id: 'c172-g1000',
    name: 'Cessna 172 SP (G1000)',
    match: /Cessna_172SP_G1000\.acf$/i,
    avionics: 'G1000',
    // GFC 700 autopilot
    autopilot: pick(['servos', 'fd', 'hdg', 'nav', 'gpss', 'alt', 'vs', 'vnav', 'apr', 'flc'], AUTOPILOT),
    flightDirector: true,
  },
  {
    ...C172_BASE,
    id: 'c172',
    name: 'Cessna 172 SP',
    match: /Cessna_172SP\.acf$/i,
    avionics: 'GNS 530 / 430',
    // the steam-gauge cockpit's simple two-axis autopilot: no flight director, no VNAV
    autopilot: pick(['servos', 'hdg', 'nav', 'gpss', 'alt', 'vs', 'apr'], AUTOPILOT),
    flightDirector: false,
  },
  {
    ...JET_BASE,
    ...B737_FLYING,
    id: 'b738',
    type: 'B738',
    name: 'Boeing 737-800',
    // Laminar's own 737 only: the Zibo and LevelUp mods have their own commands
    match: /Laminar Research[\\/]Boeing 737-800[\\/][^\\/]+\.acf$/i,
    avionics: 'Boeing FMC',
    fmc: 'boeing',
    switches: { ...JET_BASE.switches, ...Object.fromEntries(['Left', 'Centre', 'Right'].map((n, index) => [`fuelPump${n}`, { dataref: 'sim/cockpit2/fuel/fuel_tank_pump_on', index }])) },
    // the lever is a valve that traps pedal pressure; the takeoff warning watches it
    parkBrake: { valve: 'sim/cockpit2/controls/park_brake_valve' },
    checklists: B738_CHECKLISTS,
  },
  { ...JET_BASE, ...B737_FLYING, ...ZIBO },
  {
    ...JET_BASE,
    id: 'a333',
    type: 'A333',
    name: 'Airbus A330-300',
    match: /Laminar Research[\\/]Airbus A330-300[\\/][^\\/]+\.acf$/i,
    avionics: 'Airbus MCDU',
    fmc: 'airbus',
    parkBrake: { set: 'laminar/A333/switch/parking_brake_right', release: 'laminar/A333/switch/parking_brake_left' },
    switches: without(JET_BASE.switches, 'strobe', 'transponder'),
    checklists: A333_CHECKLISTS,
    // its V/S knob arms the altitude as well
    autopilot: { ...JET_BASE.autopilot, vs: { ...AUTOPILOT.vs, command: 'sim/autopilot/alt_vs' } },
    flapHandle: 'sim/cockpit2/controls/flap_handle_request_ratio',
    flaps: evenDetents(['0', '1', '2', '3', 'FULL']),
    speeds: {
      vr: byWeight(210000, 145), v2: byWeight(210000, 151), vref: byWeight(182000, 138),
      climb: 300, climbMach: 0.79, cruiseMach: 0.81, descent: 290,
      vfe: { 1: 215, 2: 196, 3: 186, FULL: 180 },
    },
    takeoff: { flaps: '1', throttle: 1, fullThrustKg: 210000, pitch: 13, liftoffPitch: 9 },
    retract: [{ flaps: '0', overV2: 42 }],
    approach: [
      { nm: 24, speed: 205, flaps: '1' },
      { nm: 18, speed: 180, flaps: '2' },
      { nm: 7, speed: 165, flaps: '3', gear: true },
      { nm: 4.8, speed: 'vapp', flaps: 'FULL' },
    ],
    goAroundFlaps: '2',
    landing: { flareRate: 0.2, retardFt: 32, maxPitch: 8 },
    taxi: { size: 'E', wheelbaseM: 25.4, noseM: 23, steerDeg: 65, radiusM: 45, maxThrottle: 0.3 },
  },
];

// X-Plane returns byte-array datarefs (aircraft path, ICAO) as base64.
export function decodeBytes(v) {
  if (typeof v !== 'string') return '';
  return Buffer.from(v, 'base64').toString('latin1').replace(/\0.*$/s, '');
}

export function profileFor(relativePath) {
  return PROFILES.find(p => p.match.test(relativePath)) ?? null;
}
