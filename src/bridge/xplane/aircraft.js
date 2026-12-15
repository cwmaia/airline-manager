// Aircraft profiles: what a crew needs to know about one type. Speeds, flap
// detents, the switches on its panel, which autopilot modes it has, and its
// checklists. The systems layer (systems.js) turns these into dataref writes
// and command presses, so the copilot flips the same switches a pilot would.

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
];

// X-Plane returns byte-array datarefs (aircraft path, ICAO) as base64.
export function decodeBytes(v) {
  if (typeof v !== 'string') return '';
  return Buffer.from(v, 'base64').toString('latin1').replace(/\0.*$/s, '');
}

export function profileFor(relativePath) {
  return PROFILES.find(p => p.match.test(relativePath)) ?? null;
}
