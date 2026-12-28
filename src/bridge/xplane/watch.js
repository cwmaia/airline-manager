// The crew's eyes: reads the aircraft and turns X-Plane's names into the plain
// values the crew talks about. Read only: nothing here can move a control.
// A value that cannot be read is left out, so "unknown" never looks like "fine".
import { decodeBytes, profileFor } from './aircraft.js';

const P = 'sim/flightmodel/position/', L = 'laminar/B738/', D = '737u/doors/';
const one = v => (Array.isArray(v) ? v[0] : v);
const num = v => (typeof one(v) === 'number' && Number.isFinite(one(v)) ? one(v) : undefined);
const nums = (v, n) => (Array.isArray(v) ? v.slice(0, n) : undefined);
const flag = v => (num(v) === undefined ? undefined : num(v) > 0.5);
// Zibo warning lights: 0 is off, but a lit one reads only 0.05 with the lights on DIM
const lit = v => (num(v) === undefined ? undefined : num(v) > 0.01);
const named = map => v => map[Math.round(num(v))] ?? undefined;

// state key: [dataref, how to read it]
const ANY = {
  paused: ['sim/time/paused', flag], simTime: ['sim/time/total_running_time_sec', num],
  lat: [`${P}latitude`, num], lon: [`${P}longitude`, num], aglFt: [`${P}y_agl`, v => num(v) / 0.3048],
  headingMag: [`${P}mag_psi`, num], gsKt: [`${P}groundspeed`, v => num(v) / 0.514444], vsFpm: [`${P}vh_ind_fpm`, num],
  iasKt: ['sim/cockpit2/gauges/indicators/airspeed_kts_pilot', num], altFt: ['sim/cockpit2/gauges/indicators/altitude_ft_pilot', num],
  onGround: ['sim/flightmodel/failures/onground_any', flag],
  n1: ['sim/cockpit2/engine/indicators/N1_percent', v => nums(v, 2)], engines: ['sim/flightmodel/engine/ENGN_running', v => nums(v, 2)?.map(x => x > 0.5)],
  gear: ['sim/flightmodel2/gear/deploy_ratio', v => nums(v, 3)], beacon: ['sim/cockpit2/switches/beacon_on', flag],
  fuelKg: ['sim/flightmodel/weight/m_fuel_total', num], massKg: ['sim/flightmodel/weight/m_total', num],
  windKt: ['sim/cockpit2/gauges/indicators/wind_speed_kts', num], windDir: ['sim/cockpit2/gauges/indicators/wind_heading_deg_mag', num],
};

const FLAPS = [0, 1, 2, 5, 10, 15, 25, 30, 40];
// Names read live on the Zibo; X-Plane's own door and cabin values are wrong for it.
const ZIBO = {
  ...Object.fromEntries(['Fwd_Cargo', 'aft_Cargo', 'L1', 'R1', 'L2', 'R2'].map(k => [`door:${k}`, [D + k, num]])),
  'window:capt': [`${L}door/capt_window_ratio`, num], 'window:fo': [`${L}door/fo_window_ratio`, num],
  cabinAltFt: [`${L}cabin_alt`, num], cabinRateFpm: [`${L}cabin_vvi`, num], cabinDiffPsi: [`${L}cabin_pressure_diff`, num],
  cabinWarning: [`${L}annunciator/cabin_alt`, lit],
  fltAltFt: ['sim/cockpit/pressure/max_allowable_altitude', num], landAltFt: [`${L}pressurization/knobs/landing_alt`, num],
  pressMode: [`${L}toggle_switch/air_valve_ctrl`, named(['AUTO', 'ALTN', 'MAN'])],
  bleed1: [`${L}toggle_switch/bleed_air_1_pos`, flag], bleed2: [`${L}toggle_switch/bleed_air_2_pos`, flag], bleedApu: [`${L}toggle_switch/bleed_air_apu_pos`, flag],
  packL: [`${L}air/l_pack_pos`, named(['OFF', 'AUTO', 'HIGH'])], packR: [`${L}air/r_pack_pos`, named(['OFF', 'AUTO', 'HIGH'])],
  isolation: [`${L}air/isolation_valve_pos`, named(['CLOSE', 'AUTO', 'OPEN'])],
  ...Object.fromEntries(['l_side', 'l_fwd', 'r_side', 'r_fwd'].map(k => [`heat:${k}`, [`${L}ice/window_heat_${k}_pos`, flag]])),
  'probe:capt': [`${L}toggle_switch/capt_probes_pos`, flag], 'probe:fo': [`${L}toggle_switch/fo_probes_pos`, flag],
  positionLight: [`${L}toggle_switch/position_light_pos`, v => ({ '-1': 'STEADY', 0: 'OFF', 1: 'STROBE' })[Math.round(num(v))]],
  ...Object.fromEntries(['lft1', 'lft2', 'rgt1', 'rgt2'].map(k => [`pump:${k}`, [`${L}fuel/fuel_tank_pos_${k}`, flag]])),
  centreFuelKg: ['sim/flightmodel/weight/m_fuel', v => num(v?.[1])],         // tanks: left, centre, right
  ...Object.fromEntries([1, 2].flatMap(i => [[`centrePump:${i}`, [`${L}fuel/fuel_tank_pos_ctr${i}`, flag]], [`centreLow:${i}`, [`${L}annunciator/low_fuel_press_c${i}`, lit]]])),
  flaps: [`${L}flt_ctrls/flap_lever`, v => FLAPS[Math.round(num(v) * 8)]], takeoffFlaps: [`${L}FMS/takeoff_flaps`, v => num(v) || undefined],
  parkingBrake: [`${L}parking_brake_pos`, flag], v1: [`${L}FMS/v1`, v => num(v) || undefined], vr: [`${L}FMS/vr`, v => num(v) || undefined],
  selAltFt: [`${L}autopilot/mcp_alt_dial`, num], selSpeed: [`${L}autopilot/mcp_speed_dial_kts2`, num], selHeading: [`${L}autopilot/mcp_hdg_dial`, num],
  autopilot: [`${L}autopilot/cmd_a_status`, flag],
};

export class Watch {
  // client: a connected XPlaneClient. ptt: the command the talk button is tied to.
  constructor(client, { ptt, onTalk = () => {} } = {}) { this.x = client; this.ptt = ptt; this.onTalk = onTalk; this.map = {}; this.missing = []; }

  async start() {
    const path = decodeBytes(await this.x.get('sim/aircraft/view/acf_relative_path'));
    this.path = path;
    this.profile = profileFor(path);
    const all = { ...ANY, ...(this.profile?.id === 'zibo738' ? ZIBO : {}) };
    await Promise.all(Object.entries(all).map(async ([k, spec]) => {
      try { await this.x.lookup([spec[0]]); this.map[k] = spec; } catch { this.missing.push(k); }
    }));
    await this.x.subscribe([...new Set(Object.values(this.map).map(([n]) => n))]);
    this.talkReady = this.ptt ? await this.#listenForTalk().catch(() => false) : false;
    return this;
  }

  get aircraft() { return this.profile?.name ?? this.path?.split(/[\\/]/).pop().replace(/\.acf$/i, '') ?? 'unknown aircraft'; }

  // X-Plane reports the talk command while its key or button is held.
  async #listenForTalk() {
    const d = await this.x.rest(`/commands?filter[name]=${encodeURIComponent(this.ptt)}`);
    const id = d?.[0]?.id;
    if (id === undefined) return false;
    this.x.ws.addEventListener('message', m => {
      const msg = JSON.parse(m.data);
      if (msg.type === 'command_update_is_active' && String(id) in msg.data) this.onTalk(Boolean(msg.data[id]));
    });
    return this.x.send('command_subscribe_is_active', { commands: [{ id }] });
  }

  state() {
    const s = { aircraft: this.aircraft, known: this.profile?.id === 'zibo738', doors: {}, windows: {}, windowHeat: {}, probeHeat: {}, fuelPumps: {}, centrePumps: {}, centreLowPressure: {} };
    const group = { door: 'doors', window: 'windows', heat: 'windowHeat', probe: 'probeHeat', pump: 'fuelPumps', centrePump: 'centrePumps', centreLow: 'centreLowPressure' };
    for (const [k, [name, read]] of Object.entries(this.map)) {
      const raw = this.x.values.get(name);
      const v = raw === undefined ? undefined : read(raw);
      if (v === undefined || Number.isNaN(v)) continue;
      const [g, item] = k.split(':');
      if (item) s[group[g]][item] = v; else s[k] = v;
    }
    return s;
  }
}
