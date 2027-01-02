// The one program that flies the Vision Jet: orders, route, speed, approach, going around and handing over.
// It works the jet's own autopilot and the power lever. With `practice` it also lands by hand (touchdown.js): free flight
// only, until that is proven. Otherwise it never steers with the yoke; it only centres it.
// Everything runs on simulator time, so a pause of any length changes nothing.
import { createRate } from './rate.js';
import { createRadio } from './heard.js';
import { createTouchdown, JET_FEEL, lever } from './touchdown.js';
import { clamp, wrap, plane2d, runwayEnd, leg } from './pilot.js';
const NM = 1852, FT = 3.28084, rad = Math.PI / 180, G3 = Math.tan(3 * rad) * 3.28084;
const digits = n => String(n).split('').join(' '), hdg3 = h => digits(String(((Math.round(h) + 359) % 360) + 1).padStart(3, '0'));
const no = say => ({ ok: false, say }), yes = say => ({ ok: true, say });
const off = (p, hdg, m) => ({ x: p.x + Math.sin(hdg * rad) * m, y: p.y + Math.cos(hdg * rad) * m });
const course = (a, b) => (Math.atan2(b.x - a.x, b.y - a.y) / rad + 360) % 360, gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export const JET_VARS = {
  prk: ['BRAKE PARKING POSITION', 'bool'], bl: ['BRAKE LEFT POSITION', 'position'], br: ['BRAKE RIGHT POSITION', 'position'],
  apV: ['AUTOPILOT VERTICAL HOLD', 'bool'], vsv: ['AUTOPILOT VERTICAL HOLD VAR', 'feet per minute'], apF: ['AUTOPILOT FLIGHT LEVEL CHANGE', 'bool'], gear: ['GEAR HANDLE POSITION', 'bool'], gc: ['GEAR CENTER POSITION', 'percent'], gl: ['GEAR LEFT POSITION', 'percent'], gr: ['GEAR RIGHT POSITION', 'percent'],
  tas: ['AIRSPEED TRUE', 'knots'], spdv: ['AUTOPILOT AIRSPEED HOLD VAR', 'knots'], ail: ['AILERON POSITION', 'position'], rud: ['RUDDER POSITION', 'position'], cloud: ['AMBIENT IN CLOUD', 'bool'], vis: ['AMBIENT VISIBILITY', 'meters'],
  apr: ['AUTOPILOT APPROACH HOLD', 'bool'], gsA: ['AUTOPILOT GLIDESLOPE ACTIVE', 'bool'], loc: ['NAV HAS LOCALIZER:1', 'bool'], f1: ['NAV ACTIVE FREQUENCY:1', 'MHz'], gpsd: ['GPS DRIVES NAV1', 'bool'], iced: ['STRUCTURAL ICE PCT', 'percent'], cdi: ['NAV CDI:1', 'number'], att: ['AUTOPILOT THROTTLE ARM', 'bool'], oat: ['AMBIENT TEMPERATURE', 'celsius'], tq: ['TURB ENG MAX TORQUE PERCENT:1', 'percent'], taxiL: ['LIGHT TAXI', 'bool'], pitot: ['PITOT HEAT', 'bool'],
};
// how the jet answered the control test at Richmond, for a landing without a test before it
export const MEASURED = { roll: 17, pitch: 23 };
export const JET_CAN = ['heard', 'brief', 'heading', 'altitude', 'speed', 'route', 'resume', 'land', 'visual', 'runway_in_sight', 'go_around', 'my_controls', 'handover', 'feel', 'taxi', 'stop', 'status', 'rate'];

export function createJet({ sim, type: Y, say: tell = () => {}, log = () => {}, heights = null, practice = false, land = practice, lesson = null, apTo = 200, now = Date.now, clock = Date.now, stick = { held: false } }) {
  // the Caravan and the PC-12 go through this program too: a propeller, no autothrottle of mine, and the captain lands. What it does not name is the jet's.
  const fixed = !Y.gearMax; if (Y.hands === false) { land = practice = false; lesson = null; }
  const CLIMB = Y.climbAt ?? [[150, 1500], [125, 800], [115, 400], [-1, 100]], AWAY = Y.awayAt ?? [135, 1700, 1000];
  const s = sim.s, c = { mode: 'off', pilot: { phase: 'idle', xtk: 0 }, practice };
  // while the captain lands a propeller aircraft it is quiet in the cockpit: Reed City had twenty calls in the last two miles
  const FINAL = /^(Turning final|Altitude knob|Your landing|The autopilot is still on|You have the controls|I paused|Going around|Full power|The gear|Gear|Flaps|We are far off)/;
  let still = false; const say = (text, loud) => { if (still && !FINAL.test(text) && !(/^Speed\. More/.test(text) && s.ias < Y.floor - 8 && s.agl > 50)) return log(`quiet: ${text}`); tell(text, loud); };
  let last = s.t, seen = now(), tick = 0, dt = 1, xy = plane2d(s.lat, s.lon), nav = null, vert = null, app = null, route = null, power = null, td = null, feel = null;
  let sent = {}, at = {}, warned = {}, bankT = 0, speedT = 0, offT = 0, settle = 0, ground = null, looking = false, plan = null;
  let high = false, banked = false;                                                          // above ten thousand feet, and in a turn that was called
  let quiz = null; const asking = () => quiz && s.t - quiz.t < 25 ? quiz : null;
  let okAlt = null, pend = null, hand = null, hadH = false, low = null;                    // what the captain cleared, what still waits for it, NAV or APR pressed by the captain
  const mag = tru => tru + s.hm - s.hdg, tru = m => (m + s.hdg - s.hm + 360) % 360, bank = () => -s.bnk, pos = () => xy(s.lat, s.lon), geo = p => [s.lat + (p.y - pos().y) / 111412, s.lon + (p.x - pos().x) / (111412 * Math.cos(s.lat * rad))];
  const trk = () => s.gs > 30 ? (Math.atan2(s.vx, s.vz) / rad + 360) % 360 : s.hdg;
  const every = (k, secs) => { if (s.t - (at[k] ?? -1e9) < secs) return false; at[k] = s.t; return true; };
  const once = (k, t, urgent) => { if (!warned[k]) { warned[k] = 1; say(t, urgent); } };
  const phase = p => { if (c.pilot.phase !== p) { c.pilot.phase = p; log(`phase ${p}`); c.onPhase?.(p); } };

  // ---- the only places that write to the simulator
  const centre = () => { for (const n of ['ELEVATOR', 'AILERON', 'RUDDER']) sim.set(`${n} POSITION`, 'position', 0); };
  const setBug = h => { h = ((Math.round(h) % 360) + 360) % 360; if (sent.bug === undefined || Math.abs(wrap(h - sent.bug)) >= 1) { sent.bug = h; at.bug = s.t; sim.event('HEADING_BUG_SET', h); } };
  const setSel = a => { a = Math.round(a / 100) * 100;
    // the Caravan's G1000 takes one step for each command and not the value, so there the captain turns the knob and we only ask for it
    if (Y.knob === 'captain') {
      if (sent.sel !== a) { sent.sel = a; at.sel = s.t; at.old = s.sel; at.ask2 = undefined; }
      if (Math.abs(s.sel - a) > 60 && Math.abs(s.sel - at.old) < 1 && s.t - (at.ask2 ?? -99) > 20) { at.ask2 = s.t; say(`Altitude knob to ${a}, please.`); } return;
    } if (sent.sel !== a) { sent.sel = a; at.sel = s.t; sim.event('AP_ALT_VAR_SET_ENGLISH', a); } };
  const setVs = v => { v = Math.round(v / 100) * 100; if (sent.vs !== v) { sent.vs = v; at.vs = s.t; sim.event('AP_VS_VAR_SET_ENGLISH', v); } };
  // the jet's own autothrottle, where it has one: only its switches move the real lever
  const AT = 'SF50_AUTOPILOT_AUTOTHROTTLE_ARM', hasAT = () => Boolean(sim.hasSwitch?.(AT));
  const setThr = p => { power.cmd = clamp(p, 0, 100); if (hasAT()) sim.sw('SF50_ENGINE_THROTTLE', power.cmd / 100); else sim.set('GENERAL ENG THROTTLE LEVER POSITION:1', 'percent', power.cmd); };
  // seen in the jet: writing the brake positions and the simulator's own parking brake command do nothing; the pedal axes and the lever work
  const flapTo = (n, ev) => sim.sw?.('SF50_HANDLING_FLAP_SELECTOR', n) || sim.event(Y.prop ? (n ? `FLAPS_${n}` : 'FLAPS_UP') : ev);
  const parking = x => { if (!sim.sw?.('SF50_HANDLING_PARKING_BRAKE', x)) sim.event('PARKING_BRAKE_SET', x); };
  // the pedals answer with a curve (half way gives a quarter), and the left one only takes the right value the second time: so send it three times
  const pedal = x => Math.round((x > 0 ? x ** 0.55 : 0) * 32766 - 16383);
  const brakes = (l, r) => {
    const k = `${l.toFixed(2)},${r.toFixed(2)}`; if (sent.brk === undefined && !l && !r) return; if (sent.brk !== k) { sent.brk = k; sent.brkN = 0; } if (sent.brkN++ > 2) return;
    sim.event('AXIS_LEFT_BRAKE_SET', pedal(l)); sim.event('AXIS_RIGHT_BRAKE_SET', pedal(r));
  };
  const pause = why => { sim.event('PAUSE_ON'); say(`I paused the simulator: ${why}.`, true); log(`pause: ${why}`); };

  // lights and heaters by phase of flight. Written only when the phase asks for something new, so the captain's own switch stays as it is.
  const SW = { landing: 'SF50_LIGHTING_LANDING_LIGHTS', strobe: 'LIGHTING_STROBE_1', probe: 'DEICE_PITOT_1', iceEng: 'SF50_DEICE_ENGINE', iceWing: 'SF50_DEICE_WINGSTAB', iceGlass: 'SF50_DEICE_WINDSHIELD', oxygen: 'SF50_PRESSURIZATION_OXYGEN_MASTER' }, NAMES = { landing: 'Landing lights', strobe: 'Strobes', probe: 'Probe heat', iceEng: 'Engine ice protection', iceWing: 'Wing ice protection', iceGlass: 'Windshield heat', oxygen: 'Oxygen' }, set = {}; let iced = -1e9;
  // an aircraft whose own switches I do not know: the simulator's standard commands, each believed only when its light or heat reads so
  const STD = { beacon: ['bcn', 'BEACON_LIGHTS_SET', 'TOGGLE_BEACON_LIGHTS', 'Beacon'], nav: ['nav', 'NAV_LIGHTS_SET', 'TOGGLE_NAV_LIGHTS', 'Navigation lights'], taxi: ['taxiL', 'TAXI_LIGHTS_SET', 'TOGGLE_TAXI_LIGHTS', 'Taxi light'], landing: ['land', 'LANDING_LIGHTS_SET', 'LANDING_LIGHTS_TOGGLE', 'Landing lights'], strobe: ['strobe', 'STROBES_SET', 'STROBES_TOGGLE', 'Strobes'], probe: ['pitot', 'PITOT_HEAT_SET', 'PITOT_HEAT_TOGGLE', 'Probe heat'] }, job = {};
  function standard() {
    if (!(s.eng > 0.5) || !every('stdLights', 1)) return; if (!s.ground) c.flew = true; const roll = !s.ground || s.thr > 45 || s.gs > 40, back = s.ground && c.flew && s.gs < 30;
    const want = { beacon: 1, nav: 1, taxi: s.ground && !roll ? 1 : 0, landing: roll && !back && s.alt < 10000 ? 1 : 0, strobe: roll && !back ? 1 : 0, probe: back ? 0 : 1 };
    for (const k in want) {
      const [v, set1, flip, name] = STD[k], on = s[v] > 0.5 ? 1 : 0; if (s[v] === undefined) continue;
      if (set[k] !== want[k]) { set[k] = want[k]; job[k] = on === want[k] ? null : { n: 0, t: -9 }; }        // only when the phase asks for something new: the captain's own switch stays
      const j = job[k]; if (!j) continue; if (on === want[k]) { log(`switch ${k} ${on}`); job[k] = null; continue; } if (s.t - j.t < 2) continue; j.t = s.t;
      if (j.n++ === 0) sim.event(set1, want[k]); else if (j.n === 2) sim.event(flip); else { job[k] = null; log(`switch ${k} stays ${on}`); say(`${name} did not move. Please set ${/s$/.test(name) ? 'them' : 'it'} ${want[k] ? 'on' : 'off'}.`); }
    }
    if (!s.ground && s.cloud && s.oat < 6) iced = s.t;
    if (!Y.ice) { if (!s.ground && s.cloud && s.oat < 6 && every('iceMine', 300)) say('Cloud, near freezing. Ice protection is yours, captain.', true); return; }
    const ice = !s.ground && s.t - iced < 120 ? 1 : 0; if (set.ice === ice || (set.ice === undefined && !ice)) return; set.ice = ice;
    for (const k of Y.ice) { sim.sw?.(k, ice); setTimeout(() => sim.swRead?.(k).then(v => { if (v !== null && Math.abs(v - ice) > 0.4) { log(`switch ${k} stays ${v}`); say(`${k.split('_')[1].toLowerCase()} ice protection did not move. Please set it ${ice ? 'on' : 'off'}.`, true); } }), 1500).unref?.(); }
    log(`ice protection ${ice}`); say(ice ? 'Cloud, near freezing. Ice protection on.' : 'Out of the cloud. Ice protection off.');
  }
  // limits called whoever flies. The certificate's numbers, a little early.
  let calm; const bad = {}, held = (k, x, secs) => { if (!x) { bad[k] = undefined; return false; } bad[k] ??= s.t; return s.t - bad[k] >= secs; };
  function limits() {
    if (s.t < (calm ?? s.t)) calm = s.t; calm ??= s.t; if (s.t - calm < 10) return; const W = Y.warn, air = !s.ground, f = Math.min(Math.round(s.flap), W.flaps.length);
    if (held('tq', s.tq > 101 && s.tq < 160, 1.5) && every('tqSay', 20)) say(`Torque ${Math.round(s.tq)} percent. A little less power.`, true);
    if (held('fast', air && s.ias > W.fast, 1) && every('fastSay', 20)) say(`Speed ${Math.round(s.ias)}. Limit ${W.top}.`, true);
    if (held('fl', air && f > 0 && s.ias > W.flaps[f - 1], 1) && every('flSay', 20)) say(`Flaps are out. Limit ${W.flaps[f - 1] + 5}.`, true);
    // after takeoff they are mine: at Livingston Manor the call came at the limit and cost a penalty
    if (s.ground) c.up = false; if (c.mode === 'off' && air && !c.up && s.agl > 300 && f > 0 && s.flap < 1.5 && s.vs > 200 && s.ias > Y.clean) { c.up = true; flapTo(0, 'FLAPS_UP'); say('Flaps up.'); }
    if (held('slowW', c.mode === 'off' && air && s.agl > 50 && s.ias < W.slow, 1) && every('slowW2', 15)) say('Speed. More power.', true);
    if (held('gearW', !fixed && c.mode === 'off' && air && s.gear < 0.5 && s.agl < 800 && s.vs < -250 && s.ias < 150, 2) && every('gearW2', 15)) say('The gear is not down.', true);
  }
  function systems() {
    if (Y.prop) return standard(); if (!sim.sw || !(s.eng > 0.5) || !every('systems', 2)) return;
    if (!s.ground) c.flew = true; if (!s.ground && s.cloud && s.oat < 6) iced = s.t; const ice = s.t - iced < 60 ? 1 : 0, roll = !s.ground || s.thr > 45 || s.gs > 40;
    const want = { landing: s.alt < 10000 && !taxi ? 1 : 0, strobe: roll ? 1 : 0, probe: s.ground && c.flew && s.gs < 30 ? 0 : 1, iceEng: ice, iceWing: ice, iceGlass: ice, oxygen: 1 };
    if (ice && !s.ground) c.iced = true; if (c.iced && s.oat > 8 && s.t - iced > 300) c.iced = false; if (!s.ground && every('iceRead', 10)) sim.swRead(SW.iceWing).then(v => { if (v > 0.5) c.iced = true; });
    for (const k in want) { if (set[k] === want[k] || (set[k] === undefined && !want[k])) continue; set[k] = want[k]; if (!sim.sw(SW[k], want[k])) continue; log(`switch ${k} ${want[k]}`); if (ice && k === 'iceEng') say('Cloud, near freezing. Ice protection on.'); const x = want[k]; setTimeout(() => sim.swRead(SW[k]).then(v => { if (v !== null && Math.abs(v - x) > 0.4) { log(`switch ${k} stays ${v}`); say(`${NAMES[k]} did not move. Please set it ${x ? 'on' : 'off'}.`); } }), 1500).unref?.(); }
  }

  // ---- on the ground the captain steers and I hold the speed: 18 knots, 10 in a turn, brakes above 23. Career mode wants under 25.
  let taxi = null;
  const taxiEnd = (t, power = true) => { if (!taxi) return; taxi = null; sent.brk ??= ''; brakes(0, 0); if (power) sim.sw('SF50_ENGINE_THROTTLE', 0); log(`taxi help off${t ? `: ${t}` : ''}`); if (t) say(t, true); };
  function rolling() {
    if (!s.ground || s.gs > 38) return taxiEnd('', false); const d = s.t - taxi.last; if (d < 0) { taxi.last = s.t; return; } if (d < 0.25) return; const q = Math.min(d, 1); taxi.last = s.t;
    // the lever or a takeoff: the power is the captain's again, and I do not write it once more
    if (Math.abs(s.thr - taxi.cmd) > 10) { taxi.odd += q; if (taxi.odd > 0.7) return taxiEnd('Your power, captain.', false); return; } taxi.odd = 0;
    taxi.rate += ((s.gs - taxi.was) / q - taxi.rate) * Math.min(1, q / 1.2); taxi.was = s.gs; taxi.yaw += (Math.abs(wrap(s.hdg - taxi.hdg)) / q - taxi.yaw) * Math.min(1, q / 0.8); taxi.hdg = s.hdg;
    const want = taxi.stop ? 0 : taxi.yaw > 4 ? 10 : 18; if (taxi.stop && s.gs < 1) { parking(1); parkT = s.t; return taxiEnd('Stopped, the parking brake is set. Say taxi to go on.'); }
    taxi.brk = taxi.stop ? 0.45 : s.gs > want + 5 ? 0.3 : s.gs < want + 1 ? 0 : taxi.brk; sent.brk ??= ''; brakes(taxi.brk, taxi.brk);
    const w = taxi.stop || taxi.brk ? 0 : clamp(taxi.cmd + clamp((want - s.gs) * 1.2 - taxi.rate * 7, -15, 5) * q, 0, 45); if (Math.abs(w - taxi.cmd) > 0.3 || (w === 0 && s.thr > 1)) { taxi.cmd = w; sim.sw('SF50_ENGINE_THROTTLE', w / 100); }
  }

  // ---- faster time: only level, on our route, far from the descent, with nothing waiting
  const rate = createRate({ sim, say, log, now }); let burn = null;
  // the line on the map is a great circle and my legs are straight: silent points every 25 miles keep us on it
  const curve = pts => pts.flatMap(([name, lat, lon], i) => {
    const q = { name, ...xy(lat, lon) }; if (!i) return [q]; const v = ([, a, o]) => [Math.cos(a * rad) * Math.cos(o * rad), Math.cos(a * rad) * Math.sin(o * rad), Math.sin(a * rad)], A = v(pts[i - 1]), B = v(pts[i]);
    const w = Math.acos(clamp(A[0] * B[0] + A[1] * B[1] + A[2] * B[2], -1, 1)), n = Math.ceil(w / rad * 60 / 25), mid = [];
    for (let k = 1; k < n; k++) { const f = k / n, m = A.map((x, j) => (Math.sin((1 - f) * w) * x + Math.sin(f * w) * B[j]) / Math.sin(w)); mid.push({ name: '', ...xy(Math.asin(m[2]) / rad, Math.atan2(m[1], m[0]) / rad) }); }
    return [...mid, q];
  });
  const hush = () => { if (Y.prop && app?.stage === 'final' && app.lander === 'captain' && s.alt - app.elev < 1000) still = true; else if (still && ((s.ground && s.gs < 40) || s.agl > 1500 || c.pilot.phase === 'away')) still = false; };
  const toGo = () => { if (!route || nav?.route === undefined) return null; let d = gap(pos(), route[nav.route]); for (let i = nav.route; i < route.length - 1; i++) d += gap(route[i], route[i + 1]); return d / NM; };
  function noRate() {
    if (c.mode !== 'fly') return 'You have the controls'; if (app || c.pilot.phase !== 'cruise' || low) return 'We are not in cruise'; if (!vert || pend || asking()) return 'An altitude is waiting for your answer';
    if (Math.abs(vert.alt - s.ialt) > 300 || held('rateVs', Math.abs(s.vs) > 500, 4)) return 'We are not level'; if (s.agl < 5000) return 'We are too low'; if (s.ias < Y.slow + 15) return 'We are slow';
    if (s.iced >= 50) return 'Half iced up'; if (Math.abs(bank()) > 29) return 'We bank too much';
    const d = toGo(); if (d === null) return 'I need our route for that'; if (d < (s.alt - 3000) / 300 + (plan?.pattern ? 12 : 30)) return 'The descent is near';
    if (!burn || s.fuel > burn.f) burn = { t: s.t, f: s.fuel }; const h = (s.t - burn.t) / 3600, q = h > 0.08 ? (burn.f - s.fuel) / h : 0; if (q && !burn.told && s.fuel - q * d / Math.max(s.gs, 80) < q * 0.5) { burn.told = true; return 'The fuel gets tight'; }
    return null;
  }
  const slowBit = () => Math.abs(bank()) > 8 || (nav?.route !== undefined && route[nav.route].name && gap(pos(), route[nav.route]) < Math.max(4 * NM, s.gs * 0.5144 * 60)) || (vert && Math.abs(vert.alt - s.ialt) > 200);

  const free = () => { c.mode = 'off'; nav = vert = app = power = td = feel = pend = hand = low = null; sent = {}; phase('idle'); };
  // the autopilot is asked for, then watched until it does what we want
  function take() {
    if (c.mode === 'fly') return null;
    if (s.ground) return 'We are on the ground.';
    if (stick.held) return 'You are holding the stick. Let it go first.';
    if (s.agl < 400) return 'We are too low for me to take over. Ask me again above 400 feet.';
    if (Math.abs(bank()) > 30 || Math.abs(s.pit) > 15) return 'Level the wings first, then ask me again.';
    if (s.ias < Y.slow + 5) return 'We are too slow. Get some speed first.';
    centre(); sent = {}; at = {}; warned = {}; last = s.t; settle = s.t; bankT = speedT = offT = 0; c.mode = 'fly';
    power = { cmd: s.thr, mine: !Y.prop, rate: 0, was: s.ias, moved: 0 }; nav = { hdg: s.hm };
    // near the ground: wings level and climbing first, the turn after that. The height last cleared is kept when it is above us.
    low = s.agl < 1000 || Math.abs(bank()) > 15 ? { hdg: s.hm } : null; hadH = false; hand = null;
    const h = Math.round(Math.max(s.ialt, s.agl < 1500 ? s.ialt - s.agl + 1500 : 0) / 100) * 100; vert = { alt: okAlt > h ? okAlt : h };
    if (!s.ap) sim.event('AUTOPILOT_ON'); at.ap = s.t; phase('cruise'); return null;
  }

  // by voice, by the stick, or by switching the autopilot off
  function handOver() {
    const was = c.mode; taxiEnd(); if (!stick.held) centre(); if (was === 'hand') { sim.set('RUDDER POSITION', 'position', 0); brakes(0, 0);   // my rudder stood at half left for two seconds after the captain took it at Miami
      if (s.ground && td.phase === 'takeoff' && s.ias < 85) setThr(0); } if (s.ap) sim.event('AUTOPILOT_OFF');
    free(); return yes(was === 'off' ? 'You have the controls.' : 'You have the controls, and the power.');
  }

  // flying needs a clear handover first: "your controls"
  const mine = () => c.mode === 'fly' ? null : c.mode === 'hand' ? 'I am landing. Say my controls, or go around.' : c.mode === 'feel' ? 'One moment, I am testing the controls.' : s.ground ? 'We are on the ground.' : 'You have the controls. Say "your controls" first.';

  // ---- ground below: the highest within reach, in feet
  async function highest(points, reach = 2.5) {
    if (!heights) return null;
    return Math.max(...await heights(points.map(geo), reach * NM));
  }
  // The last miles at their real heights: at Lincoln Park a plain 3 degree line went 60 feet over a hill that the published one avoids.
  // Returns null when it is clear, a sentence when it is not, and throws when the ground can not be read.
  async function tight(thr, crs, elev, g, far = 8) {
    if (!heights) return null; const d = Array.from({ length: 30 }, (_, i) => 0.8 + i * 0.25).filter(q => q <= far), h = await heights(d.map(q => geo(off(thr, crs, -q * NM))), 300); let bad = null;
    d.forEach((q, i) => { const up = 50 + q * NM * g, room = elev + up - h[i]; if (room < Math.min(300, up * 0.45) && !(bad?.room <= room)) bad = { q, room }; });
    return bad && `That path goes ${bad.room > 0 ? `only ${Math.round(bad.room / 10) * 10} feet over` : 'into'} high ground, ${bad.q.toFixed(1)} miles before the runway. I do not fly it.`;
  }
  // the published final: its points with their heights, [name, lat, lon, feet], the last one decides the course and the angle to the runway
  function published(o, r) {
    const f = o.final?.at(-1); if (!f) return { crs: r.hdg, g: G3 }; const q = xy(f[1], f[2]), crs = course(q, r.thr), g = (f[3] - r.elev - 50) / gap(q, r.thr), deg = Math.atan(g / 3.28084) / rad;
    if (Math.abs(wrap(crs - r.hdg)) > 30) return { no: `${f[0]} does not lead to that runway.` }; if (!(deg > 2.4 && deg < 4.6)) return { no: `From ${f[0]} at ${f[3]} feet the path would be ${deg.toFixed(1)} degrees. Check that point, please.` };
    return { crs, g, name: f[0] };
  }
  const along = (a, b, step = 1.5) => { const d = gap(a, b), n = Math.max(1, Math.ceil(d / NM / step)); return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n })); };

  const orders = {
    heading(o) {
      const e = mine(); if (e) return no(e); if (app?.stage === 'final' && s.alt - app.elev < 1500) return no('We are low on final. Say go around first.');
      if (app) vert = { alt: Math.round(s.ialt / 100) * 100 }; mineAgain(); app = null; nav = { hdg: o.to % 360, turn: o.turn }; phase('cruise'); return yes(`${o.turn ? `Turning ${o.turn}, h` : 'H'}eading ${hdg3(o.to)}.`);
    },
    async altitude(o) {
      const e = mine(); if (e) return no(e);
      if (o.to < Y.limits.altitude[0] || o.to > Y.limits.altitude[1]) return no(`I stay between ${Y.limits.altitude.join(' and ')} feet.`);
      if (o.to < s.ialt - 200) {
        const top = await highest(along(pos(), off(pos(), trk(), 12 * NM))).catch(() => null);
        if (top !== null && o.to < top + 1000 && !app) return no(`Not below ${Math.ceil((top + 1000) / 100) * 100} here, because of the high ground.`);
        if (top === null && s.ialt - o.to > s.agl - 1500) return no('I can not see the ground heights, and that is too low to try.');
      }
      okAlt = o.to; pend = null; if (app) { app.cap = app.hold = o.to; return yes(`${o.to} feet, on my path to the runway.`); }
      quiz = null; vert = { alt: o.to }; at.vsMode = undefined; const d = o.to - s.ialt; return yes(Math.abs(d) < 150 ? `${o.to} feet.` : `${d > 0 ? 'Climbing' : 'Descending'} to ${o.to} feet.`);
    },
    speed(o) {
      if (o.to < Y.limits.speed[0] || o.to > Y.limits.speed[1]) return no(`I fly between ${Y.limits.speed.join(' and ')} knots.`);
      const e = mine(); if (e) return no(e); if (app?.stage === 'final') return no('I need the approach speeds now.');
      if (app) { app.spd = o.to; return yes(`${o.to} knots, until the final.`); } takePower(); power.want = o.to; power.tas = undefined; return yes(`${o.to} knots.`);
    },
    // half heard: asked back in the same breath, a yes starts it
    ask_altitude(o) { const e = mine(); if (e) return no(e); if (Math.abs(o.to - s.ialt) < 200) return yes(`We are at ${o.to} feet.`); quiz = { to: o.to, t: s.t }; return yes(`${o.to < s.ialt ? 'Descend' : 'Climb'} to ${o.to} feet, confirm?`); },
    // true airspeed, as the flight plan has it: the indicated one follows with the height
    cruise_speed() { const e = mine(); if (e) return no(e); if (app) return no('Not on the approach.'); if (!s.tas || s.ias < 60) return no('I can not see the true airspeed.'); takePower(); power.want = undefined; power.tas = plan?.tas ?? 250; return yes(`Cruise speed, ${power.tas} true.`); },
    engine_start() { return s.eng ? yes('The engine is running.') : no('The engine start is yours, captain. I call it when it runs.'); },
    // the captain's word that air traffic control agreed. Without it nothing here climbs or descends by itself.
    cleared(o) {
      const e = mine(); if (e) return no(e); const q = asking(); quiz = null; if (q && o.what !== 'approach') return orders.altitude({ to: q.to });
      if (pend) { const up = pend.to > s.ialt; vert = { alt: okAlt = pend.to }; pend = null; return yes(`Cleared. ${up ? 'Climbing' : 'Descending'} to ${okAlt} feet.`); }
      if (app) { if (o.what === 'descent' && !app.ok) { app.hold = okAlt = app.safe; return yes(`Descending to ${app.safe} feet. I still need the clearance for the approach.`); } app.ok = true; app.cap = null; return yes('Cleared for the approach.'); }
      return o.what === 'approach' ? orders.land({ cleared: true }) : no('Cleared to what altitude, captain?');
    },
    not_cleared() { const e = mine(); if (e) return no(e); quiz = null; at.ask = s.t + 20; return yes(`Holding ${pend ? vert.alt : app && !app.ok ? app.hold : Math.round(s.ialt / 100) * 100} feet.`); },
    power() { const e = mine(); if (e) return no(e); takePower(); power.tell = hasAT(); return yes(hasAT() ? 'Taking the power.' : Y.at ? 'Arming the autothrottle.' : 'I have the power.'); },
    my_power() { const e = mine(); if (e) return no(e); if (hasAT()) sim.sw(AT, 0); if (Y.at) { sim.sw?.(Y.at, 0); sim.event('AUTO_THROTTLE_DISCONNECT'); } power.keep = true; power.mine = false; return yes('You have the power.'); },
    // points: [["BRNDN", lat, lon], ...]
    route(o) {
      if (!Array.isArray(o.points) || !o.points.length || !o.points.every(p => Number.isFinite(p[1]) && Number.isFinite(p[2]))) return no('That route has no usable points.');
      route = curve(o.points); if (s.ground) return yes('Route noted.');
      return orders.resume();
    },
    resume() {
      const had = c.mode === 'fly', e = take(); if (e) return no(e); mineAgain(); if (app) return yes('Still going to the runway.');
      if (!Y.prop && (!had || !power.mine)) takePower();
      if (!route) return yes(`I have the controls${Y.prop && !power.mine ? ', you have the power' : ''}. Holding heading and altitude.`);
      const p = pos(); let i = 0; while (i < route.length - 1 && (gap(p, route[i]) < 2 * NM || leg(route[i], route[i + 1], p).along > 0)) i++;
      nav = { route: i }; if (plan?.cruise && okAlt === null && Math.abs(plan.cruise - vert.alt) > 150) { pend = { to: plan.cruise }; at.ask = s.t; }
      return yes(`I have it${Y.prop && !power.mine ? ', you have the power' : ''}. Direct ${route.slice(i).find(z => z.name).name}, ${vert.alt} feet.${pend ? ` Are we cleared to ${pend.to}?` : ''}`);
    },
    // everything is settled on the ground: { airport, runway, route, alternate, goals }. In the air "land" needs no more words.
    async brief(o) {
      if (!s.ground && !(o.air && c.mode === 'off')) return no('That belongs before takeoff.');
      const a = await sim.airport(o.airport), r = runwayEnd(a, o.runway, xy); if (!r) return no(`I find no runway ${digits(o.runway)} there.`);
      if (r.len < Y.minRunway) return no(`That runway is too short for this ${Y.prop ? 'aircraft' : 'jet'}.`);
      const P = published(o, r); if (P.no) return no(P.no);
      const top = await highest(along(off(r.thr, r.hdg, -9 * NM), off(r.far, r.hdg, 6 * NM))).catch(() => null); if (top === null) return no('I can not read the ground heights around it.');
      if (!o.ils && !o.pattern) { const bad = await tight(r.thr, P.crs, r.elev, P.g).catch(() => 'I can not read the ground heights under the final.'); if (bad) return no(`${bad}${o.final ? '' : ' Give me the published points.'}`); }
      if (o.ils && !(o.air && Math.abs(s.f1 - o.ils) < 0.01)) { sim.event('NAV1_RADIO_SET_HZ', Math.round(o.ils * 1e6)); sim.event('VOR1_SET', Math.round(mag(r.hdg) + 360) % 360); }
      if (o.route) { if (o.air) route = curve(o.route); else { const q = orders.route({ points: o.route }); if (!q.ok) return q; } }
      plan = o; okAlt = o.cleared ?? null; c.iced = false; const safe = Math.ceil(Math.max(top + 1000, r.elev + 2000) / 100) * 100;
      return yes(`${o.airport}, runway ${digits(r.name)}, ${Math.round(r.len * 3.28084 / 10) * 10} feet long. Safe altitude ${safe}, minimum ${Math.ceil((r.elev + 700) / 10) * 10}. If we do not see it: straight ahead, climb to ${safe}${o.alternate ? `, then ${o.alternate}` : ''}.${o.goals ? ` Mission: ${o.goals}.` : ''} ${land ? 'I land, when you say so' : 'You land'}.`);
    },
    // The visual pattern of the plan, every point of its magenta line: { airport, runway, pattern: [[name, lat, lon, feet or null], ...] } up to the turn to final
    async visual(o) {
      if (!Y.prop || land) return no('The visual pattern is only for a captain who lands.'); if (app?.stage === 'final') return no('We are on final already.'); const e = mine(); if (e) return no(e);
      if (looking) return no('One moment, I am still checking the ground around the runway.'); looking = true; const ok = o.cleared === true;
      try {
        const a = await sim.airport(o.airport), r = runwayEnd(a, o.runway, xy); if (!r) return no(`I find no runway ${digits(o.runway)} there.`); if (r.len < Y.minRunway) return no('That runway is too short for this aircraft.');
        const pts = o.pattern.map(([name, lat, lon, alt]) => ({ name, alt, ...xy(lat, lon) })), F = pts.at(-1); let was = null; for (const q of pts) { q.alt ??= was; was = q.alt; if (!q.alt) return no(`${q.name} has no height.`); q.to = Math.ceil(q.alt / 100 - 0.15) * 100; }
        const D = gap(F, r.thr), g = (F.alt - r.elev - 50) / D, x = leg(r.thr, off(r.thr, r.hdg, 1000), F); if (Math.abs(x.xtk) > 400 || x.along > 0 || Math.atan(g / FT) / rad > 5.2) return no('The last point does not lead to that runway.');
        for (let i = 1; i < pts.length; i++) { const top = await highest(along(pts[i - 1], pts[i], 0.4), 0.4).catch(() => null); if (top === null) return no('I can not read the ground heights under the pattern.'); if (Math.min(pts[i - 1].alt, pts[i].alt) < top + 400) return no(`Only ${Math.round(Math.min(pts[i - 1].alt, pts[i].alt) - top)} feet of room between ${pts[i - 1].name} and ${pts[i].name}. I do not fly it.`); }
        const bad = await tight(r.thr, r.hdg, r.elev, g, D / NM).catch(() => 'I can not read the ground heights under the final.'); if (bad) return no(bad); const e2 = mine(); if (e2) return no(e2);
        const up = Math.ceil((Math.max(...pts.map(q => q.alt)) + 500) / 100) * 100;
        app = { icao: o.airport, name: r.name, hdg: r.hdg, crs: r.hdg, aim: off(r.thr, r.hdg, 1000), g, elev: r.elev, thr: r.thr, far: r.far, len: r.len, wid: r.wid, lander: 'captain', visual: true, pts, i: 0, from: pos(), stage: 'to', safe: F.to, up, min: Math.ceil((r.elev + 500) / 10) * 10, take: r.elev + 600, ils: null, flat: 0, cap: null, sight: false, ok, hold: vert?.alt ?? Math.round(s.ialt / 100) * 100 };
        pend = null; mineAgain(); at.ask = s.t; for (const k of ['f1', 'f12', 'gear', 'gear2', 'f2', 'f22', 'full']) delete at[k]; warned = {}; nav = { app: true }; phase('descent'); log(`visual pattern ${o.airport} ${r.name}: ${pts.map(q => `${q.name} ${q.to}`).join(', ')}`);
        return yes(`Visual pattern, runway ${digits(r.name)}. ${pts[0].name} at ${pts[0].to} feet. I fly the line to the final, then you land.${ok ? '' : ` I hold ${app.hold} until you say we are cleared.`}`);
      } finally { looking = false; }
    },
    async land(o) {
      if (plan?.pattern && !o.final && !o.via && (!o.runway || o.runway === plan.runway)) return orders.visual({ airport: plan.airport, runway: plan.runway, pattern: plan.pattern, ...o });
      o = { ...(plan ? { airport: plan.airport, runway: plan.runway, ils: plan.ils, via: plan.via, final: plan.final, safe: plan.safe, flat: plan.flat } : {}), ...o }; if (!o.airport || !o.runway) return no('Tell me the airport and the runway.');
      const e0 = mine() ?? (app?.stage === 'final' ? 'We are on final already.' : null); if (e0) return no(e0);
      if (looking) return no('One moment, I am still checking the ground around the runway.');
      looking = true; const before = nav, ok = o.cleared === true;
      try {
        const a = await sim.airport(o.airport), r = runwayEnd(a, o.runway, xy); if (!r) return no(`I find no runway ${digits(o.runway)} there.`);
        if (r.len < Y.minRunway) return no(`That runway is too short for this ${Y.prop ? 'aircraft' : 'jet'}.`);
        const w = wrap(s.wd - r.hdg) * rad; if (Math.abs(s.agl) < 1000 && Math.cos(w) * s.wv < -10) return no('The wind is too much from behind on that runway.');   // only near the ground: at 2500 feet over Nassau it was 17 knots, on the runway 8
        const P = published(o, r); if (P.no) return no(P.no); let blind = false;
        if (!o.ils && !o.pattern) { const bad = await tight(r.thr, P.crs, r.elev, P.g).catch(() => { blind = true; return o.safe ? null : 'I can not read the ground heights under the final.'; }); if (bad) return no(`${bad}${o.final ? '' : ' Give me the published points.'}`); }
        const p = pos(), ff = off(r.thr, P.crs, -9 * NM), g = leg(r.thr, r.far, p), pts = [];
        const wrong = g.along > -7 * NM || Math.abs(wrap(course(p, ff) - r.hdg)) > 100;
        if (wrong) { const side = g.xtk >= 0 ? 90 : -90; if (g.along > -4 * NM && Math.abs(g.xtk) < 2 * NM) pts.push(off(off(r.thr, r.hdg, Math.max(g.along, -2 * NM)), r.hdg + side, 2.6 * NM)); pts.push(off(ff, r.hdg + side, 2.6 * NM)); } else pts.push(ff);
        // the chart's own way in: these points, then the final
        const via = (o.via ?? []).map(([name, lat, lon]) => ({ name, ...xy(lat, lon) })); while (via.length && Math.abs(g.xtk) < 6 * NM && leg(r.thr, r.far, via[0]).along < g.along - NM) via.shift();   // led in closer than the chart's point: no turning back
        // a point that is closer in than my own nine miles is the start of the final itself: no turning back to the nine miles
        if (via.length) pts.splice(0, pts.length, ...via, ...(-leg(r.thr, off(r.thr, P.crs, 1000), via.at(-1)).along > 10.5 * NM ? [ff] : []));
        const ways = [p, ...pts, ...(pts.at(-1) === ff ? [] : [off(r.thr, P.crs, -4 * NM)])]; let top = null;
        try { top = await highest(ways.slice(1).flatMap((q, i) => along(ways[i], q)).concat(along(ff, r.thr), along(r.far, off(r.far, r.hdg, 6 * NM)))); } catch { /* said below */ }
        if (top === null && !o.safe) return no('I can not read the ground heights, so I will not plan an approach. Give me a safe altitude.');
        const safe = Math.ceil(Math.max(o.safe ?? 0, (top ?? 0) + 1000, r.elev + 2000) / 100) * 100, e = mine(); if (e) return no(e);
        if (nav !== before && nav?.route === undefined) return no('A newer order came in, so I follow that. Say land when you want the approach.');
        app = { icao: o.airport, name: r.name, hdg: r.hdg, crs: P.crs, aim: off(r.thr, P.crs, 1000), g: P.g, elev: r.elev, thr: r.thr, far: r.far, len: r.len, wid: r.wid, lander: land ? 'copilot' : 'captain', pts, i: 0, stage: 'to', safe, min: Math.ceil((r.elev + 700) / 10) * 10, take: r.elev + (o.ils ? 450 : 700), ils: o.ils ?? null, flat: 11, cap: null, sight: false, ok, hold: pend ? vert.alt : vert?.alt ?? Math.round(s.ialt / 100) * 100 };
        pend = null; mineAgain(); at.ask = s.t; for (const k of ['f1', 'f12', 'gear', 'gear2', 'f2', 'f22', 'full']) delete at[k];
        if (via.length) app.flat = [...pts, r.thr].reduce((d, q, i, l) => i ? d + gap(l[i - 1], q) : 0, 0) / NM + 3;
        if (o.flat) app.flat = app.step = o.flat;   // the chart comes down in steps along the final: level only from here
        warned = {}; nav = { app: true }; phase('descent'); log(`approach ${o.airport} ${r.name}: safe ${safe}, minimum ${app.min}, highest ground ${top === null ? 'unknown' : Math.round(top)}`);
        return yes(`Runway ${digits(r.name)}. ${safe} feet until final, then minimum ${app.min}. ${o.ils ? '' : P.name ? `The published final from ${P.name}. ` : 'This is my own straight line, not a published one. '}${blind ? 'I could not check the ground under it. ' : ''}${land ? "I land it, and the stick takes it back any time." : Y.prop ? "You land it. I fly to 400 feet, then the stick and the power are both yours. If the autopilot is still on at 250 feet, I pause." : "You land it, and I will tell you when to take it."}${ok ? '' : ` I hold ${app.hold} until you say we are cleared.`}`);
      } finally { looking = false; }
    },
    runway_in_sight() { if (!app) return no('We are not on an approach.'); app.sight = true; app.blind = false; return yes('Continue.'); },
    no_runway() { if (app?.stage !== 'final') return no('We are not on final.'); app.sight = false; app.blind = true; return yes('Keep looking. Going around is your call.'); },
    go_around() { if (!app || app.stage !== 'final') return no('We are not on final.'); if (c.mode === 'hand') { if (td.phase === 'roll' && s.gs < 85) return no('We are down and braking.'); if (hasAT()) sim.sw(AT, 0); brakes(0, 0); td.climb(); td.idle = false; log('going around by hand'); return yes('Going around.'); } if (c.mode !== 'fly') return no('You have the controls. Full power and climb.'); away('as you asked'); return yes(''); },
    my_controls() { return handOver(); },
    // who lands: by hand in practice, and in a mission only when it was started with --land
    handover(o) {
      if (!app) return no('We are not on an approach.'); if (c.mode !== 'fly') return no('Not now.');
      if (o.to === 'copilot' && !land) return no('Not in this flight. I only land in practice until we have enough good ones.');
      app.lander = o.to; return yes(o.to === 'captain' ? 'You land it.' : 'I land it.');
    },
    feel() { const e = mine(); if (e) return no(e); if (!practice) return no('Only in a practice flight.'); if (s.agl < 3000 || app || Math.abs(bank()) > 5) return no('Wings level and 3000 feet above the ground first, and not on an approach.'); sim.event('AUTOPILOT_OFF'); c.mode = 'feel'; feel = { t: s.t, roll: [], up: 0 }; return yes('Testing the controls. Small movements, ten seconds.'); },
    stop() { if (taxi) { taxi.stop = true; return yes('Stopping.'); } if (c.mode === 'off') return yes('You have the controls. I am not moving anything.'); const e = mine(); if (e) return no(e); if (app?.stage === 'final') return no('Say go around instead.'); mineAgain(); pend = null; app = null; nav = { hdg: s.hm }; vert = { alt: Math.round(s.ialt / 100) * 100 }; return yes('Holding this heading and altitude.'); },
    taxi() {
      if (!s.ground) return no('We are flying.'); if (Y.prop) { const up = c.flew && s.gs < 40; if (up && s.flap > 0.5) flapTo(0, 'FLAPS_UP'); return yes(`${up ? 'Flaps up, lights for taxi. ' : ''}The taxi speed stays yours, I can not hold it in this aircraft yet.`); } if (c.mode !== 'off') return no('One moment, I am still braking.'); if (s.eng < 0.5) return no('The engine is not running.'); if (!sim.sw) return no('I can not do that in this aircraft.'); if (s.gs > 35) return no('We are still too fast. Ask me again below 35 knots.');
      // cleaned up only after a landing: before the takeoff the flaps stand where they belong
      const clean = c.flew; if (clean && s.flap > 0.5) sim.sw('SF50_HANDLING_FLAP_SELECTOR', 0); if (s.prk > 0.5) parking(0);
      taxi = { cmd: s.thr, last: s.t, was: s.gs, rate: 0, hdg: s.hdg, yaw: 0, brk: 0, odd: 0, stop: false }; set.landing ??= 1; return yes(`${clean ? 'Flaps up, landing light and strobes off. ' : ''}You steer, I hold taxi speed.`);
    },
    rate(o) { if (o.hold) return rate.hold(Number(o.hold)); const e = mine(); if (o.to > 1 && e) return no(e); if (burn) burn.told = false; const a = rate.ask(Number(o.to), o.to > 1 ? noRate() : null); return a.ok ? yes(a.say) : no(`${a.say}.`.replace('..', '.')); },
    status() { return yes(c.mode === 'off' ? 'You have the controls.' : `${{ cruise: 'Flying', descent: 'Going to the runway', final: 'On final', away: 'Going around', landing: 'Landing', takeoff: 'Taking off' }[c.pilot.phase] ?? 'Flying'}, ${Math.round(s.ialt / 100) * 100} feet, ${Math.round(s.ias)} knots, heading ${hdg3(s.hm)}.`); },
  };
  orders.nav = orders.resume;
  const radio = createRadio({ orders, limits: Y.limits, log, clock, state: () => ({ jet: true, alt: s.ialt ?? s.alt, asked: app?.wait > 0 ? 'sight' : asking() || pend || (app && !app.ok) ? 'clear' : false, low: c.mode !== 'off' && s.agl < 2000, clears: c.mode === 'fly' && app && !app.ok && s.agl > 800, takes: c.mode === 'off' && s.agl > 500, busy: !s.ground && (c.mode === 'hand' || app?.stage === 'final' || c.pilot.phase === 'away' || s.agl < 2000) }) });
  c.order = radio.order;

  function away(why) {
    log(`going around: ${why}, ${Math.round(s.alt - app.elev)} ft above the field`); say(`Going around, ${why}.${fixed ? '' : ' Gear up when we climb.'}`, true);
    if (!Y.proven.goAround) say('I have not done this in this jet before, so stay ready.');
    ground = { hdg: app.hdg, elev: app.elev, turn: false }; vert = { alt: okAlt = app.up ?? app.safe, vs: 400, since: s.t }; mineAgain(); nav = { hdg: mag(app.hdg) }; app = null; phase('away'); if (Y.prop && (!power.mine || Y.at)) { power.mine = false; say('Full power, captain.', true); return; } power.mine = true; if (hasAT()) sim.sw(AT, 0); setThr(Y.away);
  }

  const mineAgain = () => { hand = null; hadH = false; sent.bug = undefined; };
  const takePower = () => { power = { ...power, mine: true, keep: false, n: 0, pressT: undefined, cmd: s.thr, on: false, armed: undefined, tries: 0, drops: 0, moved: 0, thr0: s.thr }; };
  function steer() {
    let want = null;
    // NAV or APR pressed by the captain stays pressed. HDG gives the steering back to us, and so does any order.
    if (s.apH) { if (hand) { say('Heading mode. I steer again.'); mineAgain(); } hadH = true; }
    // an armed NAV comes on by itself when we cross the GPS line (Lynchburg, it turned us north), and looks the same as a press: so back to my heading without a word, and when it is on again soon after, the captain wants it
    else if (!hand && hadH && !s.apr && s.apN && s.t - (at.navOff ?? -1e9) > 45) { at.navOff = s.t; hadH = false; log('NAV came on, back to heading mode'); }
    else if (!hand && hadH && !app?.tries && (s.apr || s.apN) && !(s.apr && app?.ok && app.stage === 'final' && app.ils)) { hand = s.apr ? 'apr' : 'nav'; log(`${hand} mode stays on`); say(hand === 'apr' ? 'Approach mode is on.' : 'Following the G P S line. Say resume for my route.'); }
    else if (hand && !s.apr && !s.apN) mineAgain();
    if (low) { if (s.agl >= 1000 && Math.abs(bank()) < 8) low = null; else { if (every('steer', 1)) setBug(low.hdg); if (!s.apH && every('hdgMode', 3)) sim.event('AP_PANEL_HEADING_HOLD'); return; } }
    if (nav?.hdg !== undefined) {
      let d = wrap(nav.hdg - s.hm);
      if (nav.turn && Math.abs(d) > 20 && (nav.turn === 'left' ? d > 0 : d < 0)) want = s.hm + (nav.turn === 'left' ? -90 : 90); else { if (Math.abs(d) < 150) nav.turn = null; want = nav.hdg; }
    } else {
      const p = pos(), crab = Math.abs(bank()) < 8 ? (c.crab = clamp(wrap(s.hdg - trk()), -25, 25)) : c.crab ?? 0; let crs;
      if (nav?.route !== undefined) {
        const q = route[nav.route], d = gap(p, q);
        if (d < Math.max(1.2 * NM, s.gs * 0.5144 * 22)) { if (q.name) log(`passing ${q.name}`); if (nav.route < route.length - 1) { nav.route++; if (q.name) say(`${q.name}. Next, ${route.slice(nav.route).find(z => z.name).name}.`); } else { say(`That was ${q.name}, the last point. Holding this heading.`); nav = { hdg: s.hm }; return; } }
        crs = course(p, route[nav.route]);
        // with a briefed approach we start it ourselves, 30 miles before the last point
        if ((plan?.via || plan?.pattern) && (plan.pattern || !route.slice(nav.route, -1).some(z => z.name)) && toGo() < (plan.pattern ? Math.max(15, (s.ialt - plan.pattern[0][3]) / 300 + 10) : 30) && !looking && every('autoLand', 20)) orders.land({}).then(a => say(a.say));
      } else if (app) {
        const g = leg(app.thr, app.aim, p); app.D = -g.along / NM; app.xt = g.xtk; c.pilot.xtk = g.xtk;
        if (app.stage === 'to' && app.visual) {
          // along each leg, and into the turn so early that we come out on the next one; a point we flew past is never flown back to
          const q = app.pts[app.i], a = app.i ? app.pts[app.i - 1] : app.from, l = leg(a, q, p), v = s.gs * 0.5144, on = app.i < app.pts.length - 1 ? course(q, app.pts[app.i + 1]) : app.crs, T = Math.min(120, Math.abs(wrap(on - l.crs)));
          const lead = q.name === 'TRDP2' ? 0 : Math.min(v * v / (9.81 * Math.tan(20 * rad)) * Math.tan(T / 2 * rad) + v * 2, l.len * 0.6);
          if (l.len - l.along <= lead) { log(`${Math.abs(l.xtk) > 1200 ? 'MISSED' : 'passing'} ${q.name}, ${Math.round(Math.abs(l.xtk))} m beside the line, ${Math.round(s.ialt)} ft, ${Math.round(s.ias)} kt`); if (++app.i >= app.pts.length) { app.stage = 'final'; phase('final'); say('Turning final.'); still = true; } else say(`${q.name}. Next, ${app.pts[app.i].name}${app.pts[app.i].to !== q.to ? `, ${app.pts[app.i].to} feet` : ''}.`); crs = on; }
          else crs = l.crs + clamp(-l.xtk / NM * 70, -45, 45);
        } else if (app.stage === 'to') {
          const q = app.pts[app.i]; if (gap(p, q) < (q.name ? 1.5 : 1.1) * NM) { if (q.name) say(`${q.name}. Turning to the final.`); if (++app.i >= app.pts.length) { app.stage = 'final'; phase('final'); log(`final, ${app.D.toFixed(1)} nm`); } }
          crs = app.stage === 'to' ? course(p, app.pts[app.i]) : app.crs;
        }
        if (app.stage === 'final') crs = app.crs + clamp(-app.xt / NM * (app.visual ? 130 : app.D < 4 ? 60 : 45), -40, 40);
      }
      if (crs === undefined) return; if (hand !== 'apr' && ils()) return; want = mag(crs + crab);
    }
    if (hand) return;
    // the captain's own turn of the knob wins
    if (sent.bug !== undefined && s.t - at.bug > 2.5 && (at.turn || Math.abs(wrap(s.bug - sent.bug)) > 3)) {
      // hands off while it turns, one short call when it has rested; every few degrees was a flood of words over Cuba
      if (at.turn?.bug !== s.bug) at.turn = { bug: s.bug, t: s.t }; if (s.t - at.turn.t < 1.5) return; at.turn = undefined; if (Math.abs(wrap(s.bug - sent.bug)) <= 3) return;
      log('heading knob moved by the captain'); say(`Your heading, ${hdg3(s.bug)}.${app ? ' The approach is off.' : ''}`); if (app) vert = { alt: Math.max(app.safe, Math.round(s.ialt / 100) * 100) }; app = null; nav = { hdg: s.bug, own: true }; sent.bug = Math.round(s.bug); phase('cruise'); return; }
    // the autopilot remembers which way the knob went round and can turn the long way, so the bug only leads the nose by 60 degrees
    if (every('steer', 1)) { const d = wrap(want - s.hm); setBug(Math.abs(d) > 70 && !nav?.own ? s.hm + Math.sign(d) * 60 : want); }
    if (!s.apH && every('hdgMode', 3)) sim.event('AP_PANEL_HEADING_HOLD');
  }

  // approach mode follows whatever the needle shows. On the GPS it flew 65 metres beside the line at Miami, on the ILS 4 metres at Richmond.
  function onIls() { if (s.gpsd > 0.5 && s.loc && Math.abs(s.f1 - app.ils) < 0.01 && every('src', 8)) { sim.event('TOGGLE_GPS_DRIVES_NAV1'); log('needle from the GPS to the ILS, approach mode is on'); } return true; }
  // the jet's own ILS: asked for on the line, believed only when the simulator shows it, dropped when it leaves the line
  function ils() {
    if (!app?.ils || app.stage !== 'final' || app.noIls) return false;
    const x = Math.abs(app.xt) / NM;
    if (app.cap2) { if (s.apr && !s.apH && x < (app.D > 3 ? 0.25 + app.D * 0.03 : 0.02 + Math.max(0, app.D) * 0.02)) return onIls(); app.cap2 = false; app.noIls = true; hadH = false; sent.bug = sent.vs = undefined; if (s.apr) sim.event('AP_APR_HOLD'); say('The I L S let go. I fly the line myself.', true); return false; }
    if (s.apr && !s.apH) { app.cap2 = true; say('Localizer captured.'); return onIls(); }
    // within two degrees of the localizer: at Richmond the button did nothing from further out
    const wide = Math.atan2(Math.abs(app.xt), Math.max(1, app.D * NM + app.len)) / rad;
    if (app.ok && x < 0.4 && wide < 2 && app.D > 3 && s.loc && Math.abs(s.f1 - app.ils) < 0.01 && !s.apr) { if (s.gpsd > 0.5 && !app.src) { app.src = s.t; sim.event('TOGGLE_GPS_DRIVES_NAV1'); log('needle from the GPS to the ILS'); return false; } if (s.t - (app.src ?? -9) < 1.5) return false; if ((app.tries ?? 0) < 2) { if (every('apr', 10)) { app.tries = (app.tries ?? 0) + 1; if (app.tries > 1) { say('Approach mode did not engage. I try once more.', true); if (s.gpsd > 0.5) sim.event('TOGGLE_GPS_DRIVES_NAV1'); } sim.event('AP_APR_HOLD'); log(`approach button, gps source ${s.gpsd}`); return true; } } else if (every('apr', 10)) { app.noIls = true; say('Approach mode does not engage. I fly the line myself, without the I L S.', true); } }
    return false;
  }
  // the jet puts its own rate in when the mode comes on, and sometimes later (Atlanta: 14,000 ft kept with 11,000 selected), so look at the rate it has
  const vsMode = v => { if (s.apV && sent.vs !== undefined && Math.abs(s.vsv - sent.vs) > 150 && s.t - (at.vs ?? -9) > 1.5) sent.vs = undefined; setVs(v); if (!s.apV && every('vsMode', 3)) { sent.vs = undefined; sim.event('AP_PANEL_VS_HOLD'); setVs(v); log('vertical speed mode asked for'); }
    // judged by what the jet does, not by the button: the call about the button was wrong at Miami and at Richmond
    if (s.t - (at.vsSeen ?? -9) > 3 || Math.abs(v) < 300 || (v * s.vs > 0 && Math.abs(s.vs) > 150)) at.vsBad = s.t; at.vsSeen = s.t; if (s.t - at.vsBad > 12 && every('vsSay', 60)) say(`We are not ${v < 0 ? 'descending' : 'climbing'} yet. I keep trying.`, true); };
  const right = (v, e) => Math.abs(v) >= 300 && Math.sign(v) === Math.sign(e);
  function own(e) {
    if (c.pilot.phase === 'away') return false; if (s.apF && (right(s.vs, e) || s.t - (at.flc ??= s.t) < 6)) return true; if (!s.apF) at.flc = undefined;
    if (!s.apV || s.vsv === undefined) return false; if (vert.vs !== undefined) { if (right(s.vsv, e)) return true; vert.vs = undefined; }
    if (vert.own && sent.vs === undefined && right(s.vsv, e)) { vert.vs = s.vsv; return true; }
    // our rate was in, and then the wheel turned to another real one
    if (sent.vs !== undefined && Math.abs(s.vsv - sent.vs) <= 50) vert.in = true; else if (vert.in && right(s.vsv, e) && s.t - (at.vs ?? -9) > 1) { vert.vs = s.vsv; log('climb rate set by the captain'); return true; }
    return false;
  }
  function height() {
    if (app?.stage === 'final') app.rest = app.D;                                      // gear, flaps and speed count these miles, also on the jet's own glide slope
    // on the jet's own glide slope the selected altitude goes out of the way, so it can bring us lower
    if (app && (app.cap2 || hand === 'apr') && s.gsA) { if (s.alt - app.elev < 900) setSel(app.elev); return once('gs', 'Glide slope. Going down.'); }
    if (app?.visual && app.stage === 'to') {
      const p = pos(), q = app.pts[app.i], d = gap(p, q) / NM, to = app.ok && q.name === 'BASE' && leg(app.thr, app.aim, p).along < 0 ? app.pts.at(-1).to : q.to, e = s.ialt - to; app.rest = [p, ...app.pts.slice(app.i), app.thr].reduce((d, q, i, l) => i ? d + gap(l[i - 1], q) : 0, 0) / NM;
      const near = app.i || d < e / 300 + 4; if (app.ok && near) app.down = true; const due = app.down || near; if (!app.ok) { setSel(app.hold); if (due && every('ask', 40)) say(`Are we cleared for the visual approach? I hold ${app.hold} until you say so.`, true); return; }
      if (!due) return setSel(app.hold); setSel(to);                                          // the base leg alone is too short for its descent, so it starts abeam the runway's end
      if (e < 150 || Math.abs(s.sel - to) > 60) return; return vsMode(app.i ? -800 : -700);       // never down without the knob on that height: it is what stops us
    }
    if (app) {
      const p = pos(), rest = app.stage === 'to' ? [p, ...app.pts.slice(app.i), app.thr].reduce((d, q, i, l) => i ? d + gap(l[i - 1], q) : 0, 0) / NM : app.D, onPath = app.stage === 'final' && Math.abs(app.xt) < 0.3 * NM;
      const gp = app.elev + 50 + Math.max(0, app.D) * NM * app.g, high = app.safe + (app.step ? Math.max(0, app.D - app.step) * 300 : 0), path = app.stage === 'final' ? Math.min(high, onPath ? gp : high) : app.safe + Math.max(0, rest - app.flat) * 300;
      app.rest = rest; const kept = app.ok ? app.cap ?? 0 : app.hold, floor = Math.max(app.safe, kept), low = app.ok && onPath && gp < app.safe + 60;
      if (!app.ok && path - floor < 900 && every('ask', 40)) say(`${floor - path > 1000 ? 'We are getting high. ' : ''}Are we cleared ${floor > app.safe + 150 ? `to descend to ${app.safe}, and ` : ''}for the approach? I hold ${floor} until you say so.`, floor - path > 1000);
      if (app.stage === 'to' && kept >= app.safe && kept - s.ialt > 150) { setSel(kept); return vsMode(s.ias > CLIMB[1][0] ? CLIMB[1][1] : CLIMB[2][1]); }
      setSel(low ? app.elev + (app.lander === 'copilot' ? 0 : 300) : floor);         // at 300 feet it would level off before I take it
      const e = s.alt - path, slope = low ? app.g * NM : 300; if (!low && s.ialt < floor + 150) return;
      if (e < -250) { if (low) return vsMode(-100); return; }
      return vsMode(clamp(-slope * s.gs / 60 - e * (low ? 1.8 : 0.6), low ? -1300 : -2400, -100));
    }
    if (!vert) return; setSel(vert.alt);
    if (pend && every('ask', 40)) say(`Are we cleared to ${pend.to} feet? I hold ${vert.alt} until you say so.`);
    if (s.sel < 500 && !s.ground && vert.alt > 500 && sent.sel !== undefined && s.t - at.sel > 3) { sent.sel = undefined; return; }
    if (sent.sel !== undefined && s.t - at.sel > 3 && Math.abs(s.sel - sent.sel) > 60 && !(Y.knob === 'captain' && Math.abs(s.sel - at.old) < 1)) {
      // the captain sets it on the panel: wait until the knob rests, then fly to it, and a climb or descent the captain chose stays as it is
      if (at.knob?.sel !== s.sel) at.knob = { sel: s.sel, t: s.t }; if (s.t - at.knob.t < 1.2) return;
      log('altitude knob moved by the captain'); vert = { alt: okAlt = sent.sel = Math.round(s.sel / 100) * 100, own: true }; pend = quiz = null; say(`Your altitude, ${vert.alt}.`);
    }
    const e = vert.alt - s.ialt; if (Math.abs(e) < 150) return;
    // the captain's own rate, or climb by speed, that goes the right way: not mine to change
    if (own(e)) return;
    // hold at the wrong height is what "climb" looked like when we crashed, so the mode is always checked
    if (c.pilot.phase === 'away') return vsMode(s.t - vert.since < 6 || s.ias < Y.slow ? 400 : s.ias > AWAY[0] ? AWAY[1] : AWAY[2]);
    vsMode(e > 0 ? CLIMB.find(([v]) => s.ias > v)[1] : clamp(e * 2, -(Y.sink ?? 1800), -300));
  }

  function speed() {
    if (!power) return; if (power.tas && !app && s.tas > 100 && every('tas', 8)) power.want = Math.min(Y.limits.speed[1], Math.round(power.tas * s.ias / s.tas)); const A = Y.approach, lim = s.flap > 2.5 && Y.flaps[2] ? Y.flaps[2].max - 15 : s.flap > 1.5 ? Y.flaps[1].max - 15 : s.flap > 0.5 ? Y.flaps[0].max - 15 : Y.top;
    const want = Math.min(lim, app ? (app.stage === 'final' && app.D < 6.5 ? (c.mode === 'hand' ? A.over + (s.flap > 1.5 ? 0 : 3) : s.flap > 1.5 ? A.final : A.final + 11) : Math.min(app.spd ?? 999, app.rest < 13 && s.flap > 0.5 ? A.mid : app.rest < 15 ? A.near ?? 150 : app.rest < 20 ? A.far : Y.cruise)) : power.want ?? Y.cruise);
    if (Y.at && c.mode !== 'hand') return own2(Math.round(want));
    if (Y.prop && s.att > 0.5) { if (power.mine) { power.mine = false; say('The autothrottle is on, so I leave the power alone. Watch the speed, captain.', true); log('power left to the autothrottle'); } }
    if (!power.mine && s.ias < Y.floor + 8 && every('slowSay', 8)) say('Speed. More power.', true);
    if (c.mode === 'hand') { if (!power.mine) return; power.lever = true; }
    if (hasAT() && !power.lever) return void (c.pilot.phase === 'away' ? s.thr < Y.away - 10 && every('awayThr', 3) && setThr(Y.away) : power.mine && auto(Math.round(want)));
    power.rate += ((s.ias - power.was) / dt - power.rate) * Math.min(1, dt / 1.2); power.was = s.ias;
    // when its autothrottle goes off, the jet jumps to where the captain's lever stands: full at Atlanta, idle at Richmond. So by hand I write my power again until it holds. The stick is what takes the jet back.
    if (c.mode === 'hand') {
      if (Math.abs(s.thr - power.cmd) > 4) { power.odd ??= s.t; if (!power.told) { power.told = true; log(`the jet went to ${Math.round(s.thr)} power, I put ${Math.round(power.cmd)} back`); } setThr(power.cmd); if (s.t - power.odd > 3) once('thrFight', 'The power does not follow me. Move the stick and take the jet.', true); } else power.odd = undefined;
    } else if (power.mine && Math.abs(s.thr - power.cmd) > 8) { if (++power.moved >= 3) { power.mine = false; say('You moved the power, so it is yours. Say a speed to give it back.'); log('power released'); } return; } power.moved = 0; if (!power.mine) return;
    // a turboprop's lever can ask for more than the engine may give: the torque decides, in the climb as in going around
    if (Y.torque && s.tq > Y.torque) return setThr(power.cmd - clamp((s.tq - Y.torque) * 0.8, 1, 8) * dt); const full = Y.torque && s.tq > Y.torque - 4;
    if (c.pilot.phase === 'away' || (vert && !app && vert.alt - s.ialt > 400)) return void (!full && Math.abs(power.cmd - (c.pilot.phase === 'away' ? Y.away : Y.climbPower)) > 1 && setThr(power.cmd + clamp((c.pilot.phase === 'away' ? Y.away : Y.climbPower) - power.cmd, -5 * dt, 8 * dt)));
    if (c.mode === 'hand') { const w = lever(power.cmd, want, s.ias, power.rate, dt); if (Math.abs(w - power.cmd) > 0.15) setThr(w); return; }
    const w = clamp(power.cmd + clamp((want - s.ias) * 0.07 - power.rate * 1.3, -5, full ? 0 : 5) * dt, Y.idle ?? (s.ias > want + 15 ? 5 : app?.stage === 'final' ? 14 : 12), 88); if (Math.abs(w - power.cmd) > 0.15) setThr(w);
  }

  // The Pilatus never says that its autothrottle is armed (the variable stayed 0 on the flight to Frankfort while the lever followed our speed),
  // so it is believed by what the lever does. It follows our speed only with the speed knob on MAN; on FMS it flies the plan's own, far too slow.
  function own2(v) {
    const p = power, arm = s.att > 0.5, err = v - s.ias;
    // armed by the captain: it holds the power, I set its speed from there on
    if (!p.mine) { if (!arm || p.keep) return; p.mine = p.on = true; p.n = 0; if (!app && s.spdv >= Y.limits.speed[0]) { p.want = sent.spd = Math.round(s.spdv); at.spd = s.t; v = p.want; } log('autothrottle armed by the captain'); say(`Autothrottle is on. I set the speeds, ${v} now.`); }
    if (p.on && sent.spd === v && s.t - at.spd > 3 && Math.abs(s.spdv - v) > 1) {
      const k = Math.round(s.spdv); if (p.odd !== k) { p.odd = k; p.oddT = s.t; } else if (s.t - p.oddT > 1.5) { p.odd = undefined; if (!app && k >= Y.limits.speed[0] && k <= Y.limits.speed[1]) { p.want = sent.spd = k; p.tas = undefined; return say(`Your speed, ${k}.`); } sent.spd = undefined; }
    }
    if (sent.spd !== v) { sent.spd = v; at.spd = s.t; p.refT = s.t; p.ref = s.thr; if (Y.man) sim.sw?.(Y.man, 1); sim.event('AP_SPD_VAR_SET', v); }
    if (p.pressT === undefined && !p.on) { press(); return; }
    // the right way, or at the speed already: it works. Far from the speed with a lever that stands still: it does not
    const went = (s.thr - (p.ref ?? s.thr)) * Math.sign(err), near = Math.abs(err) < 7, full = err > 0 ? s.thr > 85 : s.thr < 6;
    if (arm || near || full || went > 1.5) { p.ref = s.thr; p.refT = s.t; if (!p.on && s.t - p.pressT > 2) { p.on = true; p.n = 0; log(`autothrottle on, ${v} kt`); say(`Autothrottle on, ${v} knots.`); } return; }
    if (s.t - Math.max(p.refT ?? 0, p.pressT ?? 0) < 8) return;
    if ((p.n ?? 0) < 2) return press();
    p.on = p.mine = false; log('autothrottle does not follow'); say(`The autothrottle does not follow, ${Math.round(s.ias)} knots. The power is yours, captain.`, true);
  }
  function press() { const p = power; p.n = (p.n ?? 0) + 1; p.pressT = p.refT = s.t; p.ref = s.thr; if (Y.man) sim.sw?.(Y.man, 1); sim.sw?.(Y.at, 0); sim.sw?.(Y.at, 1); log('autothrottle pressed'); }

  // speed by the jet's autothrottle: armed, watched, and believed only when the switch reads on and the lever or the speed follows
  function auto(v) {
    const p = power; if (sent.spd !== v) { sent.spd = v; p.setT = p.refT = s.t; sim.event('AP_SPD_VAR_SET', v); }
    // the jet can drop our speed and keep its own (165 instead of 150 at Richmond), so look at what it holds. Long after our order, in cruise, it is the captain's knob.
    if (s.spdv > 0 && Math.abs(s.spdv - v) > 1 && p.on && c.mode === 'fly') {
      const k = Math.round(s.spdv); if (p.odd !== k) { p.odd = k; p.oddT = s.t; }
      if (s.t - p.oddT > 1.5 && s.t - Math.max(p.setT ?? -99, p.armT ?? -99) > 2.5) {
        p.odd = undefined; if (!app && !lesson && p.took && k >= Y.limits.speed[0]) { p.want = sent.spd = k; p.tas = undefined; say(`Your speed, ${k}.`); return; }
        log(`the jet held ${k} kt, not ${v}: speed set again`); p.setT = s.t; sim.event('AP_SPD_VAR_SET', v);
      }
    } else { p.odd = undefined; p.took = Math.abs((s.spdv ?? -99) - v) <= 1 && s.t - (p.setT ?? -99) > 10; }
    if (every('armRead', 1)) sim.swRead(AT).then(x => { if (x !== null) { p.armed = x > 0.5; p.readT = s.t; } });
    // in its own plan speed the autothrottle ignores ours, so look at the mode and not only at the arming
    if (every('modeRead', 2)) sim.swRead('SF50_AUTOPILOT_MAN_SPEED_MODE').then(x => { if (x === 0 && p.armed && c.mode === 'fly') { log('autothrottle was in plan speed'); sim.sw('SF50_AUTOPILOT_MAN_SPEED_MODE', 1); sent.spd = undefined; } });
    if (s.ias > (p.top ?? 0) + 1 || s.ias < (p.top ?? 0) - 6) { if (s.ias > (p.top ?? 0)) p.refT = s.t; p.top = s.ias; }        // gaining speed is an answer too
    if (Math.abs(s.thr - (p.prev ?? s.thr)) > 8) p.jumpT = s.t; p.prev = s.thr; if (Math.abs(s.thr - (p.ref ?? -99)) > 1) { p.ref = s.thr; p.refT = s.t; }
    if (p.armed === undefined || p.readT < (p.armT ?? -1e9) + 0.5) return;
    if (p.armed) {
      // it reads on, and the power stands at the captain's full lever: 251 knots before Richmond. Our speed written again is what brought it back.
      if (s.ias > v + 8 && s.thr > 88) { p.hot ??= s.t; if (s.t - p.hot > 2 && every('hot', 4)) { log(`autothrottle is on, but at full power and ${Math.round(s.ias)} kt: set again`); setThr(50); sim.sw('SF50_AUTOPILOT_MAN_SPEED_MODE', 1); sim.event('AP_SPD_VAR_SET', v); p.setT = s.t; } } else p.hot = undefined;
      p.on = true; p.tries = 0; if (p.tell && (Math.abs(s.thr - p.thr0) > 2 || Math.abs(s.ias - v) < 5)) { p.tell = false; say(`I have the power. ${v} knots.`); }
      // armed and standing still while the speed runs away: 68 power and 235 knots instead of 150 at Richmond. Arming it again is what woke it up there, if that fails less power by hand.
      if (Math.abs(s.thr - (p.stillThr ?? -99)) > 1 || s.ias < (p.stillIas ?? 999) - 2) { p.stillThr = s.thr; p.stillIas = s.ias; p.stillT = s.t; }
      if (s.ias > v + 8 && s.thr > 35 && s.thr <= 88 && s.t - p.stillT > 6 && every('stuckFast', 8)) { log(`autothrottle is on, but stands still at ${Math.round(s.thr)} power and ${Math.round(s.ias)} kt: set again`); if (p.woken && s.t - p.woken < 40) setThr(Math.max(35, s.thr - 15)); p.woken = s.t; sim.sw('SF50_AUTOPILOT_MAN_SPEED_MODE', 1); sim.event('AP_SPD_VAR_SET', v); sim.sw(AT, 1); p.setT = p.armT = s.t; return; }
      if (!(v - s.ias > 8 && s.t - p.refT > 6 && s.thr < 85)) return; log('autothrottle is on, but the power does not move');      // seen after a low power setting
    } else if (c.mode !== 'hand' && p.on && s.t - (p.jumpT ?? -9) < 4 && s.t - (p.armT ?? -99) > 6) { p.mine = false; log('power released'); return say('You moved the power, so it is yours. Say take the power to give it back.'); }
    if (p.on) { p.on = false; p.drops++; log(`autothrottle dropped out, ${Math.round(s.ias)} kt`); }
    if (c.mode === 'hand' && p.tries >= 2) { p.lever = true; p.cmd = s.thr; return log('landing with the lever, not the autothrottle'); }
    if (p.tries >= 3 || p.drops > 4) { p.mine = false; return say(`The autothrottle does not take. The power is yours, captain. ${v} knots.`, true); }
    if ((p.tries++ || s.thr < 40) && (c.mode === 'hand' ? s.ias < v - 6 : s.ias < v + 10)) setThr(c.mode === 'hand' ? Math.max(s.thr, 50) : 70); sim.sw('SF50_AUTOPILOT_MAN_SPEED_MODE', 1); sim.event('AP_SPD_VAR_SET', v); sim.sw(AT, 1); p.armT = s.t; p.refT = s.t;
  }

  // flaps and gear: ask the jet, look, then ask the captain. Never above the limit.
  function config() {
    const need = (k, when, done, ask, words) => { if (!when || done) return; if (!at[k]) { at[k] = s.t; ask(); say(words[0]); } else if (s.t - at[k] > 5 && every(`${k}2`, 25) && (k !== 'f2' || (warned.f2n = (warned.f2n ?? 0) + 1) <= 2)) say(words[1], true); };
    if (s.ialt > 10150) high = true; else if (high && s.ialt < 10000) { high = false; say(s.land || sim.sw ? 'Ten thousand, going down.' : 'Ten thousand, going down. Landing lights on, please.'); }
    if (!app) return; if (s.flap > 1.5) at.full = s.t;
    // the jet warns about full flaps once ice protection was used, so flaps fifty is the landing flap then
    if (c.iced && s.flap > 1.5 && s.alt - app.elev > 1000 && every('lessFlap', 60)) { sim.sw?.('SF50_HANDLING_FLAP_SELECTOR', 1); say('Ice protection was on, so back to flaps fifty. That is our landing flap.'); }
    if (c.iced && app.rest < 7 && s.flap > 0.5) once('ice50', 'We land with flaps fifty, because of the ice protection.');
    if (Y.prop && !power.mine && app.rest < 10 && s.flap < 0.5 && s.ias > Y.flaps[0].max && every('fastF', 30)) say(`Flaps ${Y.flaps[0].name} go out below ${Y.flaps[0].max} knots.`);
    need('f1', app.rest < 13 && s.ias < Y.flaps[0].max, s.flap > 0.5, () => flapTo(1, 'FLAPS_INCR'), [Y.prop ? `Flaps ${Y.flaps[0].name}.` : 'Flaps fifty.', 'Flaps did not move. Press F seven once, please.']);
    need('gear', !fixed && app.rest < 9 && s.ias < Y.gearMax, s.gear > 0.5, () => sim.sw?.('SF50_HANDLING_LANDING_GEAR_LEVER', 1) || sim.event('GEAR_DOWN'), ['Gear down.', 'Gear did not move. Press G, please.']);
    need('f2', app.rest < 7 && s.ias < Y.flaps[1].max && s.flap > 0.5, c.iced || at.full !== undefined, () => flapTo(2, 'FLAPS_INCR'), Y.prop ? [`Flaps ${Y.flaps[1].name}. The last step is yours.`, `Flaps are not at ${Y.flaps[1].name}. Press F seven, please.`] : ['Flaps full.', 'Flaps are not full. Press F seven, please.']);
  }

  function final() {
    if (app?.stage !== 'final') return; const up = s.alt - app.elev, xt = Math.abs(app.xt);
    if (s.alt < app.min + 700 && !part && !app.sight) once('look', 'Look for the runway. Tell me when you see it.');
    if (s.alt < app.min + 60) {
      // the captain's eyes come first, the simulator's cloud and visibility only stand in for them
      if (!app.sight && !app.blind && s.vis > Math.max(1, app.D) * NM * 1.05) app.sight = true;
      if (!app.sight) { app.wait = (app.wait ?? 0) + dt; once('min', 'Do you see the runway?', true); }
    }
    if (!fixed && up < 1000 && (s.gear < 0.5 || Math.min(s.gc, s.gl, s.gr) < 95)) { if (every('noGear', 8)) say('The gear is not down.', true); }
    if (app.D < 5 && s.alt < app.safe - 300 && xt > 0.3 * NM) { if (every('offLine', 10)) say('We are far off the line. Your call.', true); }
    // a gear check out loud, whoever lands: at Atlanta it was forgotten and nobody had said so
    if (!fixed && up < 1500 && s.gear > 0.5 && Math.min(s.gc, s.gl, s.gr) >= 95) once('gearOk', 'Gear check: down.');
    // beside the line close in: say it, so nobody gets the jet next to the runway without knowing (Lynchburg, 55 m)
    if (up < 1000 && xt > 20 && every('beside', 6)) say(`${Math.round(xt / 5) * 5} metres ${app.xt > 0 ? 'right' : 'left'} of the line.`, true);
    if (app.lander === 'copilot' && up < apTo) { const e = byHand(); if (!e) return; app.lander = 'captain'; say(`You land this one, ${e}.`, true); }
    if (app.lander === 'copilot') return;
    const steady = app.cap2 && s.gsA;                                                        // the jet's own ILS brings us lower than my line does
    if (Y.prop) for (const h of [250, 150]) if (up < h) once(`apOn${h}`, 'The autopilot is still on. Move the stick, and it is yours.', true);
    for (const h of Y.prop ? [60] : steady ? [150, 80] : [250, 150]) if (up < h && !warned[`stop${h}`]) { warned.stop250 = warned.stop150 = warned[`stop${h}`] = 1; return pause('the landing is yours, and the autopilot is still on. Hold the stick, continue, then switch it off'); }
    if (steady ? up < 1000 : s.alt < app.take + 60) {
      once('yours', hasAT() && power?.mine ? 'Your landing. Move the stick when you are ready, and pull the power back over the runway.' : 'Your landing. Autopilot off when you are ready. The power is yours too.', true);
      for (const h of steady ? [500, 300, 200] : [400, 300]) if (up < h && !Y.prop) once(`yours${h}`, `${h}. Your landing.`, true);
    }
  }

  // the last 400 feet by hand, then the rollout. The stick or "my controls" ends it at once.
  function byHand(self = false) {
    const e = s.gear < 0.5 || Math.min(s.gc, s.gl, s.gr) < 95 ? 'the gear is not down' : Math.abs(app.xt) > 130 ? 'we are too far off the line' : Math.abs(bank()) > 20 ? 'we are banking too much' : s.ias < Y.floor + 6 ? 'we are slow' : s.ias > 135 ? 'we are fast' : s.alt - app.elev < Math.min(250, apTo - 60) && !self ? 'we are low already' : null; if (e) return e;
    td = createTouchdown({ rwy: { hdg: app.hdg, len: app.len, wid: app.wid }, feel: c.feel ?? MEASURED, say: t => say(t, true) }); td.last = s.t; td.on = app; sim.event('AUTOPILOT_OFF'); at.apOff = s.t; c.mode = 'hand'; if (power?.mine) { if (hasAT()) sim.sw(AT, 0); Object.assign(power, { cmd: s.thr, rate: 0, was: s.ias, moved: 0 }); } phase('landing'); log(`by hand from ${Math.round(s.alt - app.elev)} ft, ${app.xt.toFixed(0)} m off, ${Math.round(s.ias)} kt`); const xw = Math.round(Math.sin(wrap(s.wd - app.hdg) * rad) * s.wv), m = Math.round(Math.abs(app.xt)); say(`Autopilot off, I land it. ${m} metres ${app.xt > 0 ? 'right' : 'left'} of the line, wind ${Math.abs(xw)} knots across from the ${xw > 0 ? 'right' : 'left'}. Move the stick to take over.`, true); return null;
  }
  const FEEL_R = 1.28, FEEL_P = 1.18;                          // from short pulses to the steady answer, worked out on the test model
  const put = (e, a, r) => { sim.set('ELEVATOR POSITION', 'position', e); sim.set('AILERON POSITION', 'position', a); sim.set('RUDDER POSITION', 'position', r); };
  function depart(r) {
    brakes(0, 0);
    td = createTouchdown({ rwy: r, say: t => say(t, true), takeoff: true }); td.last = s.t; td.on = r; sent = {}; at.apOff = s.t; power = { cmd: 0, mine: true, rate: 0, was: s.ias, moved: 0 }; if (s.ap) sim.event('AUTOPILOT_OFF');
    centre(); c.mode = 'hand'; phase('takeoff'); log(`takeoff ${r.name}`);
  }
  // the autopilot takes over while the elevator goes back to the middle slowly: it has not been trimmed for us
  const ease = ele => { c.ease = { ele, t: s.t }; };
  function landing() {
    const step = s.t - td.last; if (step < 0.03) return; td.last = s.t; if (s.ap) { if (every('apOff', 1)) sim.event('AUTOPILOT_OFF'); return; }
    // over the runway the height above the ground itself counts: runways slope, and the field elevation is one number for all of it
    const R = td.on, g = leg(R.thr, R.far, pos()), was = td.phase; c.pilot.xtk = g.xtk; if (app) { app.xt = g.xtk; app.D = -g.along / NM; }
    const o = td.step({ along: g.along, xt: g.xtk, h: (g.along > -200 ? s.agl : s.alt - R.elev) - 3, terrain: s.alt - s.agl, ias: s.ias, gs: s.gs, vs: s.vs, pitch: -s.pit, bank: bank(), hdg: s.hdg, trk: trk(), ground: s.ground > 0.5 }, Math.min(step, 0.2));
    if (td.phase === 'glide' && s.agl < 200) once('last', `Two hundred. ${Math.round(Math.abs(g.xtk))} metres ${g.xtk > 0 ? 'right' : 'left'}. Last good moment to take it or go around.`, true);
    put(o.ele, o.ail, o.rud); brakes(o.left, o.right); if (td.phase !== was) { log(`landing: ${td.phase}`); if (td.phase === 'flare') sim.event('YAW_DAMPER_OFF'); if (td.phase === 'roll' && was === 'flare') { c.td = td.td; log(`touchdown ${JSON.stringify(td.td)}, simulator ${Math.round(s.tdv * 60)} fpm`); } }
    if (o.power !== undefined && Math.abs(s.thr - o.power * 100) > 1 && every('toThr', 0.2)) setThr(o.power * 100);
    if (td.phase === 'up' && s.agl > 600 && s.ias > Y.slow + 8 && Math.abs(bank()) < 10) { log(`by hand to ${Math.round(s.agl)} ft, ${g.xtk.toFixed(0)} m off, elevator ${o.ele.toFixed(2)}`); c.mode = 'off'; td = null; return; }
    if (o.idle && !td.idle) { td.idle = true; if (hasAT()) sim.sw(AT, 0); setThr(0); } if (td.idle && s.thr > 3 && td.phase !== 'climb' && every('idle', 0.5)) setThr(0);
    if (td.phase === 'climb') { if (s.thr < Y.away - 5 && every('awayThr', 1)) setThr(Y.away); if (s.agl > 600 && s.ias > Y.slow && Math.abs(bank()) < 10) { ease(o.ele); sim.event('AUTOPILOT_ON'); at.ap = settle = s.t; offT = 0; c.mode = 'fly'; td = null; away('as you asked'); } }
    // the captain sees the taxi instructions, so at walking pace the jet is theirs, rolling and with the brakes free
    if (td?.phase === 'done' && !td.why) { put(0, 0, 0); brakes(0, 0); part = null; say('Taxi speed. Your controls, captain.', true); free(); }
    else if (td?.phase === 'done') { put(0, 0, 0); brakes(0, 0); parking(1); parkT = s.t; part = null; say(`I stopped the takeoff, ${td.why}, and the parking brake is set. Your jet, captain.`, true); free(); }
  }
  // how hard the jet answers, measured high up with small movements: one wing, the other, nose up, nose down
  function feeling() {
    const k = s.t - feel.t, step = s.t - (feel.last ?? s.t - 0.05); if (step < 0.04) return; feel.last = s.t; if (s.ap) { if (every('apOff', 1)) sim.event('AUTOPILOT_OFF'); if (k > 5) { free(); say('The autopilot does not switch off. You have the controls.'); } return; }
    if (Math.abs(bank()) > 25 || Math.abs(s.pit) > 12) feel.bad = true; const t = k - 1, hold = clamp(-bank() * 0.012, -0.1, 0.1), ail = t > 0 && t < 1 ? 0.1 : t > 1 && t < 2 ? -0.1 : hold, ele = t > 4 && t < 5 ? 0.07 : t > 5 && t < 6 ? -0.07 : 0;
    if (feel.bad) { put(0, 0, 0); } else put(ele, ail, 0);
    for (const [n, w] of [['b0', 0.5], ['b1', 1], ['b2', 1.6], ['b3', 2], ['p0', 4], ['p1', 5], ['p2', 6]]) if (t >= w && feel[n] === undefined) feel[n] = n[0] === 'b' ? bank() : -s.pit;
    if (t < 7 && !feel.bad) return; const f = feel; centre(); sim.event('AUTOPILOT_ON'); at.ap = settle = s.t; offT = 0; c.mode = 'fly'; feel = null; mineAgain(); nav = { hdg: s.hm };
    if (f.bad) return say('The jet moved more than I expected, so I stopped the test. You land today.', true);
    const q = (110 / s.ias) ** 2, roll = (f.b1 - f.b0 + (f.b2 - f.b3)) / 0.9 / 0.1 * q * FEEL_R, pitch = (2 * f.p1 - f.p0 - f.p2) / 2 / 0.07 * FEEL_P; log(`controls: roll ${roll.toFixed(0)}, pitch ${pitch.toFixed(1)} at ${Math.round(s.ias)} kt`);
    if (!(roll > JET_FEEL.roll * 0.35 && roll < JET_FEEL.roll * 3 && pitch > JET_FEEL.pitch * 0.35 && pitch < JET_FEEL.pitch * 3)) { c.odd = true; return say('The controls answer very differently from what I expected. You land today, and I look at the numbers.', true); }
    c.feel = { roll, pitch }; say('Controls tested. I know how the jet answers now.');
  }

  // a practice flight without a word from the captain, who only takes off: { airport, runway, ils, alt }
  // It takes the jet once, after the stick was let go. When the captain takes it back, it stays the captain's.
  let parkT = 0, dep = null, depT = 0, rel = false, flewIt = false, lessonField = null, part = lesson ? 'brief' : null, busy = false, freeT = 0;
  const run = (p, f) => { busy = true; f.then(a => { log(`lesson: ${a.ok ? 'ok' : 'no'} ${a.say}`); if (a.ok) { if (part) part = p; } else { part = null; say(`I stop the practice here. ${a.say}`, true); } }).catch(e => { part = null; log(`lesson failed: ${e.stack}`); say('My practice plan failed. Your jet, captain.', true); }).finally(() => { busy = false; }); };
  function teach() {
    if (!part || busy || !every('teach', 0.5)) return;
    if (part === 'brief') { if (s.ground) run('takeoff', sim.airport(lesson.airport).then(a => { lessonField = a; return orders.brief({ ...lesson, cleared: lesson.alt }); }).then(a => {
      if (!a.ok) return a; const r = dep = runwayEnd(lessonField, lesson.runway, xy), g = leg(r.thr, r.far, pos()), no = s.eng < 0.5 ? 'the engine is not running' : g.along < 0 || g.along > 400 || Math.abs(g.xtk) > 8 || Math.abs(wrap(s.hdg - r.hdg)) > 6 ? 'we are not lined up' : null;
      sim.sw?.('SF50_HANDLING_FLAP_SELECTOR', 1); if (no) { dep = null; say(`I can not take off by myself, ${no}. You take off, let go of the stick by a thousand feet, and I do the rest.`); } else { depT = s.t; say('My jet. Taking off in ten seconds. Hands off the stick, please.', true); } return a;
    })); return; }
    if (part === 'takeoff') {
      if (dep && s.ground && c.mode === 'off') { if (stick.held) { depT = s.t; if (rel) { rel = false; parking(1); brakes(0, 0); } return; } const k = s.t - depT; if (k > 3 && k < 4.5) put(0.15, 0.15, 0.15); else if (k > 5) centre();
        if (k > 4 && k < 4.5 && Math.min(s.ele, s.ail, s.rud) < 0.08) { part = null; centre(); say('The controls do not follow me, so I do not take off. Your jet, captain.', true); return; }
        if (k > 5.5 && !rel) { rel = true; parking(0); } if (k > 7) brakes(0.5, 0.5);
        const bad = k > 9 && (s.prk > 0.5 ? 'The parking brake does not come off' : Math.min(s.bl, s.br) < 0.3 ? 'The wheel brakes do not follow me' : null); if (bad) { part = null; parking(1); brakes(0, 0); say(`${bad}, so I do not take off. Your jet, captain.`, true); return; }
        if (k > 10 && s.flap > 0.5 && s.flap < 1.5) { depart(dep); dep = null; } return; }
      if (c.mode === 'hand') { flewIt = true; return; }
      if (flewIt) { if (s.ground || stick.held) { part = null; return; } const e = s.ele, a = orders.resume(); log(`lesson: ${a.say}`); if (!a.ok) { part = null; say(`The autopilot is not mine yet, ${a.say} Your jet, captain.`, true); return; } ease(e); part = 'climb'; say(`Autopilot on. Climbing to ${lesson.alt} feet.`); return; }
      freeT = !s.ground && s.agl > 900 && !stick.held && Math.abs(bank()) < 20 && s.ias > Y.slow + 8 ? freeT + 0.5 : 0; if (freeT < 3) return;
      const a = orders.resume(); log(`lesson: ${a.say}`); if (!a.ok) { freeT = 0; return; } part = 'climb'; say(`I have it. Climbing to ${lesson.alt} feet.`); return;
    }
    if (c.mode === 'off') { part = null; return; }
    if (part === 'climb') {
      if (s.gear > 0.5 && s.vs > 200 && every('gearUp', 5)) { sim.sw?.('SF50_HANDLING_LANDING_GEAR_LEVER', 0); once('gearUp', 'Gear up.'); }
      if (s.flap > 0.5 && s.ias > Y.slow + 15 && every('flapsUp', 5)) { sim.sw?.('SF50_HANDLING_FLAP_SELECTOR', 0); once('flapsUp', 'Flaps up.'); }
      if (c.mode !== 'fly' || c.pilot.phase !== 'cruise') return; vert.alt = okAlt = lesson.alt; if (power.mine) power.want = 150;
      freeT = Math.abs(lesson.alt - s.ialt) < 150 && Math.abs(s.vs) < 250 && Math.abs(bank()) < 4 && (!power.mine || Math.abs(s.ias - 150) < 6) ? freeT + 0.5 : 0; if (freeT < 6) return; freeT = 0;
      if (c.feel || c.odd) part = 'approach'; else { say('Testing the controls, small movements.'); run('feel', Promise.resolve(orders.feel())); } return;
    }
    if (part === 'feel') { if (c.mode === 'fly') part = 'approach'; return; }
    if (part === 'approach') { say(`Now the approach to runway ${digits(lesson.runway)}.`); run('landing', orders.land({ cleared: true }).then(a => { if (a.ok) { app.sight = true; if (c.odd) app.lander = 'captain'; } return a; })); return; }
    if (part === 'landing' && c.mode === 'fly' && !app && c.pilot.phase === 'cruise') { part = 'climb'; freeT = 0; say('I set up another approach.'); }
  }

  function guard() {
    const b = Math.abs(bank()), low = s.agl < 1500;
    if (b > 28 && !banked) { banked = true; say('Bank.', true); } else if (b < 8) banked = false;
    bankT = b > 33 ? bankT + dt : 0; speedT = s.ias < (Y.prop && app?.stage === 'final' && app.lander === 'captain' ? Y.floor - 13 : Y.floor) ? speedT + dt : 0;
    // early, with height left, and with the simulator stopped: never "take it" into a falling jet
    const why = bankT > 0.4 ? `we are banking ${Math.round(b)} degrees to the ${bank() < 0 ? 'left' : 'right'}` : speedT > 0.8 ? `we are at ${Math.round(s.ias)} knots, too slow` : s.vs < -3500 && low ? 'we are falling too fast' : null;
    if (why) { centre(); if (s.ap) sim.event('AUTOPILOT_OFF'); free(); pause(`${why}. Take the stick, then continue`); return false; }
    if (!app && c.pilot.phase !== 'away' && s.agl < 700 && s.vs < 200 && every('terrain', 8)) { say('Terrain. Climbing.', true); vert = { alt: Math.ceil((s.ialt + 1500) / 100) * 100 }; }
    return true;
  }

  sim.on(() => {
    if (c.mode !== 'off' && stick.held) { log('the captain moved the stick'); radio.touched(); say(handOver().say, true); return; }
    if (parkT && s.t - parkT > 1.5) { const ok = s.prk > 0.5; parkT = ok || !s.ground || s.gs > 3 ? 0 : s.t; if (!ok && parkT) { parking(1); if (every('parkSay', 20)) say('The parking brake is not on yet. Your feet on the brakes, please.', true); } }
    { const w = c.mode === 'off' && !rate.mine ? null : noRate(); rate.tick(w, w ? false : slowBit()); }
    teach(); hush(); systems(); if (Y.warn) limits(); if (c.ease) { const q = 1 - (s.t - c.ease.t) / 4; if (c.mode !== 'fly' || stick.held) c.ease = null; else { sim.set('ELEVATOR POSITION', 'position', Math.max(0, q) * c.ease.ele); if (q <= 0) c.ease = null; } }
    if (c.mode === 'hand' || c.mode === 'feel') { if (s.t < last) last = s.t; (c.mode === 'hand' ? landing : feeling)(); }
    if (s.ground && s.gs < 20) c.slowed = true; else if (!s.ground || s.thr > 60) c.slowed = false;
    if (s.ground && c.slowed && s.gs > 25 && s.eng > 0.5 && s.thr < 60 && every('taxi', 12)) say(`Slow down, ${Math.round(s.gs)} knots.`, true);   // the career takes points above 30 or so
    // taken over after the takeoff with flaps fifty still out: nobody else puts them up
    if (c.mode === 'fly' && !app && c.pilot.phase === 'cruise' && s.flap > 0.5 && s.agl > 800 && s.ias > (Y.clean ?? Y.slow + 25) && every('flapsUp', 5)) { flapTo(0, 'FLAPS_UP'); once('flapsUp', 'Flaps up.'); }
    if (taxi) rolling(); if (c.mode === 'off') { if (s.ground && s.ias > (Y.rotate ?? 90) && s.thr > 50 && !flewIt) once('rotate', 'Rotate.'); last = s.t; seen = now(); return; }
    dt = s.t - last; if (dt < 0) { last = s.t; return; } if (dt < 0.25) { if (dt > 0) tick = 1; return; }
    // after a pause: first look, then touch. Controls left turned while the autopilot has it are centred.
    if (now() - seen > 3000 && tick) { settle = s.t; log('back from a pause'); if (c.mode === 'fly' && Math.max(Math.abs(s.ail), Math.abs(s.rud)) > 0.08) { centre(); log('controls centred'); } }
    seen = now(); last = s.t; dt = Math.min(dt, 1);
    if (c.mode === 'feel') return; if (c.mode === 'hand') { if (!td.idle && (td.phase === 'glide' || (td.phase === 'up' && s.agl > 200)) && !guard()) return; if (!td.idle && td.phase === 'glide' || td.phase === 'flare' && !td.idle) speed(); return; }
    if (!guard()) return;
    // practice: how low the jet's own autopilot stays on is what we want to know, so when it leaves by itself the landing goes on by hand
    if (!s.ap && app?.stage === 'final' && practice && app.lander === 'copilot' && !stick.held && s.alt - app.elev < 700 && s.alt - app.elev > 90) { const up = Math.round(s.alt - app.elev); log(`the autopilot went off by itself, ${up} ft`); say(`The autopilot went off by itself at ${up} feet.`, true); const e = byHand(true); if (!e) return; say(`You land this one, ${e}.`, true); }
    if (!s.ap && app?.stage === 'final' && s.t - settle > 8) { orders.my_controls(); say('You have the controls, and the power.'); return; }
    if (!s.ap) {
      offT += dt; if (offT < 5 && s.t - settle < 8) { if (every('ap', 1.4)) { if (Y.ap && offT > 2) { sim.sw?.(Y.ap, 1); log('autopilot by its own button'); } else sim.event('AUTOPILOT_ON'); } return; }
      if (offT > 0.6) { say('The autopilot is off. You have the controls, and the power.', true); free(); } return;
    } offT = 0;
    if (c.pilot.phase === 'away') {
      if (!ground.turn && s.alt - ground.elev > 1300 && s.ias > Y.slow) ground.turn = true;
      if (s.t - vert.since > 12 && s.vs < 200 && vert.alt - s.ialt > 200) once('noClimb', 'We are not climbing. Full power, and be ready to take it.', true);
      if (Math.abs(vert.alt - s.ialt) < 150) { if (!part) say('Level. Tell me a heading, or the runway again.'); phase('cruise'); power.want = s.flap > 0.5 ? Y.approach.mid : Y.prop ? 130 : 160; }
    }
    steer(); if (c.mode !== 'fly') return; height(); config(); speed(); final();
  });

  // only once no other program flies. Started in the air under a working autopilot, with the controls near the middle, it touches nothing.
  c.start = () => { if (s.ground || !s.ap || Math.max(Math.abs(s.ail), Math.abs(s.ele), Math.abs(s.rud)) > 0.08) centre(); else log('started in the air, nothing touched'); };
  c.flying = () => c.mode !== 'off' && !s.ground;
  c.readings = () => ({ simTime: s.t, lat: s.lat, lon: s.lon, altFt: s.ialt, aglFt: Math.max(0, s.agl), iasKt: s.ias, gsKt: s.gs, vsFpm: s.vs, headingMag: s.hm, onGround: s.ground > 0.5, engines: [s.eng > 0.5], windKt: s.wv, windDir: s.wd, fuelKg: s.fuel, massKg: s.mass, flaps: s.flap > 0.5 ? Number(Y.flaps[Math.round(s.flap) - 1]?.name) : 0, parkingBrake: s.park > 0.5, beacon: s.bcn > 0.5, autopilot: s.ap > 0.5, selAltFt: s.sel, selHeading: s.bug });
  // the program is ending: a working autopilot keeps flying, otherwise the simulator waits
  c.fail = why => { if (!c.flying()) return; const was = c.mode; centre(); free(); if (was === 'hand' || !s.ap) pause(why); else say(`I am leaving: ${why}. The autopilot still flies.`, true); };
  return c;
}
