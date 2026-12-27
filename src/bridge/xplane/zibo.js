// The Zibo 737-800X's own panel. Its autopilot and most of its switches live in
// its plugin, so X-Plane's standard buttons do nothing there. Names come from
// the command and dataref lists published with the aircraft.
const Z = n => `laminar/B738/${n}`;
const AP = n => Z(`autopilot/${n}`);
const twice = (...c) => c.flatMap(x => [x, x]);

const LAMPS = {
  cmd: AP('cmd_a_status'), hdg: AP('hdg_sel_status'), lnav: AP('lnav_status'), flc: AP('lvl_chg_status'),
  vs: AP('vs_status'), alt: AP('alt_hld_status'), app: AP('app_status'), vorloc: AP('vorloc_status'),
  spd: AP('speed_status1'), n1: AP('n1_status'), atArm: AP('autothrottle_arm_pos'), fd: AP('flight_director_pos'),
};
const ALT_DIAL = AP('mcp_alt_dial');

// Our mode names (0 off, 1 armed, 2 flying it) from the mode line on the pilot's
// display, plus the button lights for CMD, LNAV and the flight director.
const PFD = { spd: AP('pfd_spd_mode'), hdg: AP('pfd_hdg_mode'), hdgArm: AP('pfd_hdg_mode_arm'), alt: AP('pfd_alt_mode'), altArm: AP('pfd_alt_mode_arm') };
export function ziboModes(raw) {
  const n = k => [raw(PFD[k])].flat()[0] ?? 0, lit = k => raw(LAMPS[k]) > 0;
  const mode = (active, armed) => (active ? 2 : armed ? 1 : 0);
  const [spd, hdg, hdgArm, alt, altArm] = ['spd', 'hdg', 'hdgArm', 'alt', 'altArm'].map(k => Math.round(n(k)));
  const loc = mode([2, 4, 5].includes(hdg), [1, 4, 5, 7].includes(hdgArm)), gs = mode([5, 6, 7].includes(alt), [1, 4, 6].includes(altArm));
  return {
    servos: mode(lit('cmd')), fd: mode(lit('fd')), hdg: mode(hdg === 1), loc, gs, apr: lit('app') || (loc && gs) ? 1 : 0,
    // LNAV armed counts as on: pressing again would cancel it
    gpss: mode(hdg === 3, [3, 5, 6, 7].includes(hdgArm)), vs: mode(alt === 1), alt: mode(alt === 3 || alt === 4), flc: mode(lit('flc')),
    at: mode(spd > 1),
  };
}

const lights = (group, state) => group.map(n => Z(`${n}_${state}`));
const LANDING = ['switch/land_lights_left', 'switch/land_lights_right', 'switch/land_lights_ret_left', 'switch/land_lights_ret_right'];
const set = o => Object.entries(o).map(([k, v]) => [Z(k), v]);

const LANDING_ON = { say: 'Landing lights on', press: lights(LANDING, 'on') }, LANDING_OFF = { say: 'Landing lights off', press: lights(LANDING, 'off') };

export const ZIBO = {
  id: 'zibo738',
  type: 'B738',
  name: 'Zibo 737-800X',
  match: /B737-800X[^\\/]*[\\/]b738(_4k)?\.acf$/i,
  avionics: 'Zibo FMC',
  fmc: 'zibo',
  readModes: ziboModes,
  modeDatarefs: [...Object.values(LAMPS), ...Object.values(PFD)],
  modeNumbers: Object.values(PFD),   // logged with the flight
  // its autothrottle also sets climb thrust, and CMD refuses while the yoke is moved
  autothrottleClimbs: true,
  engageNeutralMs: 700,
  holdS: 0.2,   // its plugin misses shorter presses of some switches
  autopilot: {
    servos: { command: AP('cmd_a_press'), off: AP('capt_disco_press'), status: LAMPS.cmd },
    fd: { command: AP('flight_director_toggle'), status: LAMPS.fd },
    hdg: { command: AP('hdg_sel_press'), status: LAMPS.hdg },
    gpss: { command: AP('lnav_press'), status: LAMPS.lnav },
    alt: { command: AP('alt_hld_press'), status: LAMPS.alt },
    vs: { command: AP('vs_press'), status: LAMPS.vs },
    flc: { command: AP('lvl_chg_press'), status: LAMPS.flc },
    apr: { command: AP('app_press'), status: LAMPS.app },
    loc: { command: AP('vorloc_press'), status: LAMPS.vorloc },
    gs: { command: AP('app_press'), status: LAMPS.app },
    at: {
      command: raw => (!(raw(LAMPS.atArm) > 0) ? AP('autothrottle_arm_toggle') : raw(LAMPS.flc) > 0 ? AP('n1_press') : AP('speed_press')),
      commands: [AP('autothrottle_arm_toggle'), AP('speed_press'), AP('n1_press')], off: twice(AP('left_at_dis_press')), status: LAMPS.spd,
    },
  },
  // the disconnect warning sounds until the captain's P/RST light is pressed
  warning: { command: Z('push_button/ap_light_pilot'), read: 'laminar/b738/fmodpack/fmod_ap_disconnect' },
  toga: AP('left_toga_press'),
  dials: { heading: AP('mcp_hdg_dial'), altitude: ALT_DIAL, vs: 'sim/cockpit2/autopilot/vvi_dial_fpm', speed: AP('mcp_speed_dial_kts_mach') },
  // what the windows really show; X-Plane's own speed dial does not reach them
  dialShows: { speed: AP('mcp_speed_dial_kts2') },
  // panel and flood lights, for flights in the dark
  cockpitLights: [...[0, 1, 2, 3].map(i => [Z('electric/panel_brightness'), 0.75, i]), [Z('electric/generic_brightness'), 0.35, 6], [Z('electric/generic_brightness'), 0.3, 7], [Z('electric/generic_brightness'), 0.3, 8]],
  machFlag: 'sim/cockpit2/autopilot/airspeed_is_mach',
  courses: [AP('course_pilot'), AP('course_copilot')],
  parkBrake: { toggle: 'sim/flight_controls/brakes_toggle_max', read: Z('parking_brake_pos') },
  flapHandle: Z('flt_ctrls/flap_lever'),
  // its plugin owns the thrust levers, so these are moved along with X-Plane's own
  thrustLever: Z('engine/thrust12_leveler'),
  reverseLever: Z('flt_ctrls/reverse_lever12'),
  // Its plugin ignores X-Plane's pedals and tiller but listens to its own axes
  // (tried parked: tiller 0.4 gives 31 degrees, pedals 0.5 give 0.158 of the brakes).
  // Pedals alone turn the nosewheel 7 degrees; the tiller does the rest.
  tiller: Z('axis/nosewheel'),
  // X-Plane's own yoke input is reset to zero between our writes, so the yoke
  // flickers; these hold steady.
  yokeAxes: { pitch: Z('axis/pitch'), roll: Z('axis/roll'), yaw: Z('axis/heading') },
  brakeAxis: { datarefs: [Z('axis/left_toe_brake'), Z('axis/right_toe_brake')], curve: 2.66 },
  switches: {
    beacon: { dataref: 'sim/cockpit2/switches/beacon_on' },
    parkingBrake: { dataref: 'sim/cockpit2/controls/parking_brake_ratio', kind: 'ratio' },
    gear: { dataref: 'sim/cockpit2/controls/gear_handle_down', press: { 0: 'sim/flight_controls/landing_gear_up', 1: 'sim/flight_controls/landing_gear_down' } },
    // its lever: 0 down, 0.0889 armed, 1 full
    speedbrake: { dataref: Z('flt_ctrls/speedbrake_lever'), kind: 'ratio', to: v => (v < 0 ? 0.0889 : v), from: v => (Math.abs(v - 0.0889) < 0.02 ? -0.5 : v) },
  },
  checklists: {
    'before takeoff': [
      { say: 'Strobes on', press: [Z('toggle_switch/position_light_strobe')] },
      LANDING_ON,
      { say: 'Transponder TA/RA', press: [Z('knob/transponder_tara')] },
      { say: 'Speedbrake down', set: ['speedbrake', 0] },
      { say: 'Autobrake RTO', press: [Z('knob/autobrake_rto')] },
    ],
    'after takeoff': [{ say: 'Gear up', set: ['gear', 0] }, { say: 'Autobrake off', press: [Z('knob/autobrake_off')] }],
    // one switch for both; a restored flight can come back with it off
    'in flight': [{ say: 'Navigation lights and strobes on', press: [Z('toggle_switch/position_light_strobe')] }, { say: 'Beacon on', set: ['beacon', 1] }],
    'ten thousand up': [LANDING_OFF],
    'ten thousand down': [LANDING_ON],
    'before landing': [
      { say: 'Speedbrake armed', set: ['speedbrake', -0.5] },
      { say: 'Autobrake off, I brake by hand', press: [Z('knob/autobrake_off')] },
      LANDING_ON,
    ],
    'after landing': [
      { say: 'Speedbrake down', set: ['speedbrake', 0] },
      { say: 'Flaps up', flaps: '0' },
      { say: 'Strobes off', press: [Z('toggle_switch/position_light_steady')] },
      LANDING_OFF,
      { say: 'Taxi light on', press: [Z('toggle_switch/taxi_light_brightness_on')] },
      { say: 'Transponder standby', press: [Z('knob/transponder_stby')] },
      { say: 'Probe heat off', write: set({ 'toggle_switch/capt_probes_pos': 0, 'toggle_switch/fo_probes_pos': 0 }) },
    ],
    parking: [
      { say: 'Taxi light off', press: [Z('toggle_switch/taxi_light_brightness_off')] },
      { say: 'Engine 1 fuel cut off', press: [Z('engine/mixture1_cutoff')], read: [Z('engine/mixture_ratio1'), 0] },
      { say: 'Engine 2 fuel cut off', press: [Z('engine/mixture2_cutoff')], read: [Z('engine/mixture_ratio2'), 0] },
      { say: 'Seat belt sign off', press: twice(Z('toggle_switch/seatbelt_sign_up')), read: [Z('toggle_switch/seatbelt_sign_pos'), 0] },
      { say: 'Engines winding down', until: ['sim/cockpit2/engine/indicators/N1_percent', 8, [0, 1]] },
      { say: 'Beacon off', set: ['beacon', 0] },
      { say: 'Fuel pumps off', write: set(Object.fromEntries(['lft1', 'lft2', 'ctr1', 'ctr2', 'rgt1', 'rgt2'].map(k => [`fuel/fuel_tank_pos_${k}`, 0]))) },
      { say: 'Window heat off', write: set(Object.fromEntries(['l_fwd', 'l_side', 'r_fwd', 'r_side'].map(k => [`ice/window_heat_${k}_pos`, 0]))) },
      { say: 'Hydraulic pumps off', write: set(Object.fromEntries(['hydro_pumps1', 'hydro_pumps2', 'electric_hydro_pumps1', 'electric_hydro_pumps2'].map(k => [`toggle_switch/${k}_pos`, 0]))) },
      { say: 'Packs and bleeds off', write: set({ 'air/l_pack_pos': 0, 'air/r_pack_pos': 0, 'toggle_switch/bleed_air_1_pos': 0, 'toggle_switch/bleed_air_2_pos': 0 }) },
      { say: 'Position lights off', press: [Z('toggle_switch/position_light_off')] },
      // left running on the battery, the navigation units sound a horn
      { say: 'Left IRS off', press: twice(Z('toggle_switch/irs_L_left')), read: [Z('toggle_switch/irs_left'), 0] },
      { say: 'Right IRS off', press: twice(Z('toggle_switch/irs_R_left')), read: [Z('toggle_switch/irs_right'), 0] },
      { say: 'Emergency exit lights off', press: [Z('push_button/emer_exit_full_off')], read: [Z('toggle_switch/emer_exit_lights'), 0] },
      // closing these guards again would put the switches back on
      { say: 'Standby power guard open', press: [Z('button_switch_cover03')], read: [Z('button_switch/cover_position'), 1, 3] },
      { say: 'Standby power off', press: [Z('switch/standby_bat_off')], read: [Z('electric/standby_bat_pos'), 0] },
      { say: 'Battery guard open', press: [Z('button_switch_cover02')], read: [Z('button_switch/cover_position'), 1, 2] },
      { say: 'Battery off', press: [Z('switch/battery_up')], read: [Z('electric/battery_pos'), 0] },
    ],
  },
};
