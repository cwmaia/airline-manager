// The copilot for Flight Simulator: takes orders, runs the pilot, and shares the
// controls. `sim` is what sim.js returns (tests pass a stand-in).
import { createPilot, runwayEnd, plane2d, approachLegs, wrap, clamp, leg } from './pilot.js';
import { createRadio } from './heard.js';
import { createTaxi, planTaxi } from './taxi.js';
import { readPlan, planRoute, checkRoute, corners } from './route.js';
import { heights as ground } from './terrain.js';
import { readFile } from 'node:fs/promises';

export const VARS = {
  rate: ['SIMULATION RATE', 'number'],
  t: ['SIMULATION TIME', 'seconds'], lat: ['PLANE LATITUDE', 'degrees'], lon: ['PLANE LONGITUDE', 'degrees'], alt: ['PLANE ALTITUDE', 'feet'], ialt: ['INDICATED ALTITUDE', 'feet'],
  agl: ['PLANE ALT ABOVE GROUND', 'feet'], ias: ['AIRSPEED INDICATED', 'knots'], vs: ['VERTICAL SPEED', 'feet per minute'], pit: ['PLANE PITCH DEGREES', 'degrees'], bnk: ['PLANE BANK DEGREES', 'degrees'],
  hdg: ['PLANE HEADING DEGREES TRUE', 'degrees'], hm: ['PLANE HEADING DEGREES MAGNETIC', 'degrees'], vx: ['VELOCITY WORLD X', 'feet per second'], vz: ['VELOCITY WORLD Z', 'feet per second'], gs: ['GROUND VELOCITY', 'knots'],
  ground: ['SIM ON GROUND', 'bool'], park: ['BRAKE PARKING POSITION', 'bool'], eng: ['GENERAL ENG COMBUSTION:1', 'bool'], thr: ['GENERAL ENG THROTTLE LEVER POSITION:1', 'percent'], ele: ['ELEVATOR POSITION', 'position'],
  flap: ['FLAPS HANDLE INDEX', 'number'], fuel: ['FUEL TOTAL QUANTITY WEIGHT', 'kilograms'], mass: ['TOTAL WEIGHT', 'kilograms'], bcn: ['LIGHT BEACON', 'bool'], wv: ['AMBIENT WIND VELOCITY', 'knots'], wd: ['AMBIENT WIND DIRECTION', 'degrees'],
  ap: ['AUTOPILOT MASTER', 'bool'], apH: ['AUTOPILOT HEADING LOCK', 'bool'], apN: ['AUTOPILOT NAV1 LOCK', 'bool'], apA: ['AUTOPILOT ALTITUDE LOCK', 'bool'], bug: ['AUTOPILOT HEADING LOCK DIR', 'degrees'], sel: ['AUTOPILOT ALTITUDE LOCK VAR', 'feet'],
  g: ['G FORCE', 'gforce'], brk: ['BRAKE LEFT POSITION', 'position'], tdv: ['PLANE TOUCHDOWN NORMAL VELOCITY', 'feet per second'], land: ['LIGHT LANDING', 'bool'], strobe: ['LIGHT STROBE', 'bool'], nav: ['LIGHT NAV', 'bool'],
};
const AIR = ['climb', 'cruise', 'descent'];
export const CAN = ['heard', 'brief', 'runway_in_sight', 'go_around', 'my_controls', 'stop', 'heading', 'altitude', 'speed', 'takeoff', 'land', 'taxi', 'status', 'resume', 'brake_test', 'handover', 'next_point'];
const SPOKEN = { PTRN2: 'back into the downwind', DDWND: 'downwind of the departure', DBASE: 'base of the departure', BPROJ: 'out over the base leg', HDWND: 'over the downwind', DPROJ: 'crosswind', LFINL: 'long final', ICLB: 'initial climb', PTRN1: 'pattern turn', STRHT: 'straight out', EDWND: 'pattern entry', EDW45: 'pattern entry', DW45: 'downwind', DWIND: 'downwind', BASE: 'base', FINAL: 'final', TRDP1: 'teardrop entry', TRDP2: 'across the field', TRDP3: 'turn back', TRDP4: 'join downwind' };
const CALL = { PTRN2: 'Turning into the downwind.', DDWND: 'Crosswind, then downwind.', DBASE: 'Downwind of the departure.', BPROJ: 'Turning out over the base leg.', HDWND: 'Turning over the field.', DPROJ: 'Now to the crosswind.', LFINL: 'Now to the long final.', PTRN1: 'Pattern turn.', EDWND: 'Now to the pattern entry.', DWIND: 'Pattern entry.', DW45: 'Pattern entry.', BASE: 'Downwind.', FINAL: 'Turning base, starting down.', ICLB: 'Climbing straight ahead.', STRHT: 'Straight on, still climbing.', TRDP1: 'Turning to teardrop one.', TRDP2: 'Crossing the field.', TRDP3: 'Turning back, flaps ten.', TRDP4: 'Going down to the pattern, joining downwind.' };
const POINT = { PTRN2: 'Middle of the downwind', DDWND: 'Departure downwind', DBASE: 'Departure base', BPROJ: 'Out of the pattern', HDWND: 'Over the downwind', DPROJ: 'Crosswind point', LFINL: 'Long final', ICLB: 'Initial climb point', STRHT: 'Straight out point', PTRN1: 'Pattern turn point', TRDP1: 'Teardrop one', TRDP2: 'Teardrop two', TRDP3: 'Teardrop three', TRDP4: 'Teardrop four', EDWND: 'Pattern entry', EDW45: 'Pattern entry', DW45: 'Downwind', DWIND: 'Downwind', BASE: 'Base point', FINAL: 'Final point' };
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const digits = n => String(n).split('').join(' ');
const no = say => ({ ok: false, say }), yes = say => ({ ok: true, say });

export function createCopilot({ sim, say = () => {}, log = () => {}, joystick = false, type, stick = { held: false }, clock = Date.now, heights = ground, read = f => readFile(f, 'utf8') }) {
  const LIMITS = type.limits; let plan = null, ele0 = 0; let WHEELS = 3.94, taxi = null;                 // how high the reference point stands on its wheels, measured on the ground
  const s = sim.s, c = { mode: 'off', joystick, pilot: null, airport: null };
  let last = s.t, ap = null, apAt = 0, apOff = 0, bugAt = 0, steady = 0, xy = null, brakeNow = '0,0', lost = 0;
  const view = () => ({ lat: s.lat, lon: s.lon, cloud: s.cloud ?? 0, vis: s.vis ?? 1e5, alt: s.alt - WHEELS, ialt: s.ialt, agl: Math.max(0, s.agl - WHEELS), ias: s.ias, vs: s.vs, pitch: -s.pit, bank: -s.bnk, hdg: s.hdg, gs: s.gs, trk: s.gs > 15 ? (Math.atan2(s.vx, s.vz) * 180 / Math.PI + 360) % 360 : s.hdg, ground: s.ground > 0.5 });
  const toTrue = mag => (mag + s.hdg - s.hm + 360) % 360, toMag = tru => ((Math.round(tru + s.hm - s.hdg) - 1 + 720) % 360) + 1;
  const flying = () => c.mode === 'fly' && !s.ground, m = () => c.pilot;
  const apDrop = () => { if (ap) { sim.event('AUTOPILOT_OFF'); ap = null; steady = 0; c.pilot?.takeOver(view(), s.ele, s.thr / 100); } };
  // again in every frame while braking, because one lost command let us roll off the end at Rio; letting go is said once
  const brakes = (l, r) => { const k = `${l},${r}`; if (k === brakeNow && k === '0,0') return; brakeNow = k; sim.set('BRAKE LEFT POSITION', 'position', l); sim.set('BRAKE RIGHT POSITION', 'position', r); };
  const pause = why => { sim.event('PAUSE_ON'); say(`I paused the simulator: ${why}.`, true); log(`pause: ${why}`); };
  // the simulator keeps the last position of every control, so nothing may stay turned when we let go
  const centre = () => { if (!stick.held) for (const n of ['ELEVATOR', 'AILERON', 'RUDDER']) sim.set(`${n} POSITION`, 'position', 0); };
  const letGo = () => { c.mode = 'off'; ap = null; centre(); };
  const wind = hdg => { const d = wrap(s.wd - hdg) * Math.PI / 180; return { cross: Math.abs(Math.sin(d) * s.wv), head: Math.cos(d) * s.wv }; };

  function newPilot(opts) { c.pilot = createPilot({ xy, type, say, ...opts }); if (plan?.missed) c.pilot.missed = plan.missed; last = s.t; ap = null; steady = 0; apOff = 0; c.phase = null; return c.pilot; }
  async function airport(icao) { const a = await sim.airport(icao); if (!a.runways.length) throw new Error(`There is no runway at ${digits(icao)}`); return a; }

  const orders = {
    // everything is settled on the ground: { from, dep, airport, runway, cruise, alternate, missed: { side, wide }, goals }
    async brief(o) {
      if (o.plan) return planned(o);
      if (!s.ground || c.mode === 'fly') return no('That belongs before takeoff.');
      const map = plane2d(s.lat, s.lon), a = await airport(o.airport), r = runwayEnd(a, o.runway, map); if (!r) return no(`I find no runway ${digits(o.runway)} there.`);
      if (r.len < type.minRunway) return no('That runway is too short for me.'); if (o.cruise && (o.cruise < LIMITS.altitude[0] || o.cruise > LIMITS.altitude[1])) return no(`I stay between ${LIMITS.altitude.join(' and ')} feet.`);
      plan = o; return yes(`${o.airport}, runway ${digits(r.name)}, ${Math.round(r.len * 3.28084 / 10) * 10} feet long${o.cruise ? `, at ${o.cruise} feet` : ''}. If we go around: ${o.missed ? `${o.missed.side} turn and back round` : 'straight ahead and back round'}${o.alternate ? `, or ${o.alternate}` : ''}.${o.goals ? ` ${o.goals}.` : ''}`);
    },
    runway_in_sight() { if (m()?.phase !== 'descent') return no('We are not on final.'); m().see(true); return yes('Continue.'); },
    no_runway() { if (m()?.phase !== 'descent') return no('We are not on final.'); m().see(false); return yes('Keep looking.'); },
    async takeoff(o) {
      if (plan) o = { cruise: plan.cruise, ...o, from: plan.from, dep: plan.dep, to: plan.airport, arr: plan.runway };
      if (!s.ground) return no('We are flying already.');
      if (!s.eng) return no('The engine is not running.');
      if (s.gs > 2) return no('Stop first, then ask me again.');
      if (Math.round(s.flap) !== type.takeoffFlaps) return no(`Set the flaps to ${type.flaps[type.takeoffFlaps - 1].name} for takeoff first.`);
      const from = o.from ?? c.airport?.icao; if (!from || !o.dep) return no('Tell me the airport and the runway we are on.');
      const a = await airport(from), map = plane2d(a.lat, a.lon), dep = runwayEnd(a, o.dep, map); if (!dep) return no(`I find no runway ${digits(o.dep)} here.`);
      const g = leg(dep.thr, dep.far, map(s.lat, s.lon));
      if (Math.abs(g.xtk) > 10 || g.along < -60 || Math.abs(wrap(s.hdg - dep.hdg)) > 8) return no(`We are not lined up on runway ${digits(dep.name)}.`);
      if (dep.len - g.along < type.minRunway + 100) return no('There is not enough runway ahead of us.');
      const w = wind(dep.hdg); if (w.cross > type.cross || w.head < -5 || s.wv > 30) return no(`The wind is ${Math.round(s.wv)} knots from ${digits(Math.round(s.wd))}. That is too much for this runway.`);
      let arr = null; if (o.arr) { const b = !o.to || o.to === from ? a : await airport(o.to); arr = runwayEnd(b, o.arr, map); if (!arr) return no(`I find no runway ${digits(o.arr)} there.`); c.airport = b; } else c.airport = a;
      xy = map; newPilot({ dep: { ...dep, len: dep.len }, arr, cruise: clamp(o.cruise ?? 2000, ...LIMITS.altitude) }).flaps = Math.round(s.flap);
      if (plan?.route) {
        const q = planRoute(plan.route, a, c.airport, map), k = corners(arr, plan.route.entry), up = { name: 'ICLB', ...k.iclb }, end = q.points.slice(-2);
        const slope = Math.atan((end[0].alt - arr.elev) / 3.28084 / (Math.hypot(end[0].x - arr.thr.x, end[0].y - arr.thr.y) + Math.min(220, arr.len * 0.12))) * 180 / Math.PI;
        m().round = [up, { name: 'DWIND', ...k.down }, { name: 'BASE', ...k.base }, ...end]; m().roundSlope = slope; m().fly(steps(q.points), slope, dep.thr);
      }
      sim.event('PARKING_BRAKE_SET', 0); c.pilot.takeoff(); c.mode = 'fly';
      return yes(`Taking off, runway ${digits(dep.name)}.`);
    },
    async land(o) {
      if (s.ground) return no('We are on the ground.');
      if (c.mode !== 'fly') return no('You have the controls. Say "your controls" first.');
      if (plan) o = { airport: plan.airport, runway: plan.runway, ...o };
      const icao = o.airport ?? c.airport?.icao; if (!icao || !o.runway) return no('Tell me which airport and runway.');
      const a = await airport(icao), map = xy ?? plane2d(a.lat, a.lon), rwy = runwayEnd(a, o.runway, map); if (!rwy) return no(`I find no runway ${digits(o.runway)} there.`);
      if (rwy.len < type.minRunway) return no('That runway is too short for me.');
      const p = map(s.lat, s.lon); if (Math.hypot(p.x - rwy.thr.x, p.y - rwy.thr.y) > 120000) return no('That is too far away.');
      if (plan?.route) { if (icao !== plan.airport || rwy.name !== plan.runway) return no('That is not in our plan.'); return rejoin(map, rwy); }
      if (m()?.phase === 'takeoff' || m()?.phase === 'flare' || s.agl < 500) return no('Not this low. Ask me again when we are higher.');
      take(map); c.airport = a; m().land(rwy, view());
      const w = wind(rwy.hdg);
      return yes(`Going to runway ${digits(rwy.name)}.${w.cross > type.cross ? ' The wind here is strong across it, so check the wind at the airport.' : ''}`);
    },
    heading(o) {
      if (!flying() || !AIR.includes(m().phase)) return no('Only when I am flying, in climb or cruise.');
      if (s.agl < 700) return no('We are too low to turn.');
      apDrop(); m().heading(toTrue(o.to), o.turn); return yes(`${o.turn ? `Turning ${o.turn}, ` : ''}heading ${digits(String(o.to).padStart(3, '0'))}.`);
    },
    altitude(o) {
      if (!flying() || !AIR.includes(m().phase)) return no('Only when I am flying, in climb or cruise.');
      if (o.to < LIMITS.altitude[0] || o.to > LIMITS.altitude[1]) return no(`I stay between ${LIMITS.altitude.join(' and ')} feet.`);
      if (m().low) return no('We are on the approach. Give me a heading first, or say go around.');
      if (s.ialt - o.to > s.agl - 700) return no('That is too close to the ground here.');
      apDrop(); m().cruise = o.to; return yes(`${o.to} feet.${o.to < s.ialt - 200 ? ' I do not see hills ahead, so watch them for me.' : ''}`);
    },
    speed(o) {
      if (!flying() || !AIR.includes(m().phase)) return no('Only when I am flying, in climb or cruise.');
      if (o.to < LIMITS.speed[0] || o.to > LIMITS.speed[1]) return no(`I fly between ${LIMITS.speed.join(' and ')} knots.`);
      if (m().low) return no('I need the approach speed now.');
      m().speed = o.to; return yes(`${o.to} knots.`);
    },
    resume() {
      if (c.mode === 'taxi' && taxi.waiting) { taxi.go(); sim.event('PARKING_BRAKE_SET', 0); return yes('Taxiing on.'); }
      if (s.ground) return no('We are on the ground.');
      if (c.mode === 'fly' && ap !== 'nav' && plan?.route) return rejoin(xy, m().arr);
      if (c.mode === 'fly' && ap !== 'nav') { if (!m().arr) return no('There is no route to go back to.'); apDrop(); m().hold = null; m().legs = approachLegs(xy(s.lat, s.lon), m().arr); m().leg = 1; return yes('Back to the route.'); }
      if (stick.held) return no('You are holding the stick. Let it go first.');
      if (s.agl < 300) return no('We are too low for me to take over.');
      if (Math.abs(s.bnk) > 35 || Math.abs(s.pit) > 20 || s.ias < type.slow) return no('Level the wings first, then ask me again.');
      if (ap === 'nav') { apDrop(); return yes('I am flying by hand again.'); }
      take(xy ?? plane2d(s.lat, s.lon)); return yes('I have the controls. Holding heading and altitude.');
    },
    // the aircraft's own autopilot follows the route in its flight computer
    nav() {
      if (!flying() || m().phase !== 'cruise' || m().low) return no('Only in cruise.');
      if (Math.abs(s.bnk) > 8) return no('Not in a turn.');
      engage('nav'); return yes('Asking the autopilot to follow the flight plan.');
    },
    go_around() {
      if (!flying() || !['descent', 'flare'].includes(m().phase)) return no('We are not on final.');
      m().goAround('as you asked'); return yes('');
    },
    // the captain rolls, we brake: proves on the ground that our brakes work
    brake_test() {
      if (!s.ground || c.mode !== 'off') return no('Only on the ground, while you have the controls.');
      if (s.gs < 8 || s.gs > 30) return no('Roll at ten to twenty knots first, then say brake test.');
      c.mode = 'brakes'; c.test = { t: s.t, gs: s.gs, top: 0 }; return yes('Braking.');
    },
    // to a runway's hold line, or to a parking stand: stops at every hold line on the way
    async taxi(o) {
      if (!s.ground) return no('We are flying.');
      if (!s.eng) return no('The engine is not running.');
      if (c.mode === 'fly') return no('Not on the takeoff or landing roll.');
      const icao = o.airport ?? c.airport?.icao; if (!icao) return no('Tell me which airport this is.');
      const a = await sim.airport(icao, true), map = plane2d(a.lat, a.lon), at = map(s.lat, s.lon);
      const way = planTaxi(a, map, { ...at, hdg: s.hdg }, String(o.to ?? ''), o.via); if (!way.ok) return no(way.say);
      if (s.gs > 2) return no('Stop first, then ask me again.');
      c.airport = a; taxi = createTaxi({ way, type }); xy = map; last = s.t; c.mode = 'taxi'; c.phase = 'taxi'; c.onPhase?.('taxi'); sim.event('PARKING_BRAKE_SET', 0);
      return yes(`Taxiing to ${way.goal}${way.names.length ? `, via ${way.names.map(n => digits(n)).join(', ')}` : ''}.${way.holds > 1 ? ' I stop at each hold line and wait for your word.' : ''}`);
    },
    stop() {
      if (c.mode === 'taxi') { taxi.halt(); return yes('Stopping.'); }
      if (c.mode !== 'fly') return yes('I am not moving anything.');
      if (s.ground && m().phase === 'takeoff') { m().phase = 'abort'; return yes('Stopping.'); }
      if (s.ground) return yes('Stopping already.');
      if (!AIR.includes(m().phase) || m().low || s.agl < 700) return no('We are too low to stop here. Say go around.');
      apDrop(); m().heading(s.hdg); m().cruise = clamp(Math.round(s.ialt / 100) * 100, ...LIMITS.altitude); return yes('Holding this heading and altitude.');
    },
    my_controls() {
      if (c.mode === 'taxi') { taxi = null; letGo(); brakes(0, 0); return yes('You have the controls, and the power.'); }
      if (c.mode !== 'fly') return yes('You have the controls.');
      if (s.ground || c.joystick) { if (ap) sim.event('AUTOPILOT_OFF'); letGo(); return yes('You have the controls, and the power.'); }
      if (ap) { letGo(); return yes('The autopilot is flying and I am off the controls.'); }
      letGo(); pause('you have no joystick connected, so nobody would be flying'); return yes('I let go and paused the simulator.');
    },
    next_point() { if (!flying() || !m().names || !AIR.includes(m().phase)) return no('Only while I fly the plan.'); apDrop(); return m().skip(view()) ? yes('Straight to the next point.') : no('That was the last one.'); },
    // who lands: the captain from 200 feet, or the pilot
    handover(o) { c.hand = o.to === 'captain'; return yes(c.hand ? 'I call you at two hundred feet, then push the stick. You land.' : 'I land. You have the brakes.'); },
    joystick(o) { c.joystick = o.to !== 'off'; return yes(c.joystick ? 'Joystick noted.' : 'No joystick, noted.'); },
    status() {
      if (c.mode === 'taxi') return yes(taxi.waiting ? 'Holding. Tell me to resume when we are cleared.' : `Taxiing, ${Math.round(s.gs)} knots.`);
      if (c.mode !== 'fly') return yes(s.ground ? 'We are on the ground and you have the controls.' : 'You have the controls.');
      return yes(`${{ takeoff: 'Taking off', climb: 'Climbing', cruise: 'Cruising', descent: 'On final', flare: 'Landing', rollout: 'Slowing down' }[m().phase] ?? 'On the ground'}, ${Math.round(s.ialt / 100) * 100} feet, ${Math.round(s.ias)} knots, heading ${digits(String(toMag(s.hdg)).padStart(3, '0'))}${ap ? ', on the autopilot' : ''}.`);
    },
  };
  // the point where the way down to the pattern height begins
  const steps = points => points.map(q => q.name === 'TRDP4' ? { ...q, down: plan.height } : q);
  // the captain's own .PLN: its points, every leg checked against the ground, and said aloud before we go
  async function planned(o) {
    if (!s.ground || c.mode === 'fly') return no('That belongs before takeoff.');
    const p = readPlan(await read(o.plan)); if (p.exit) p.exit.side ??= o.depSide ?? 'left'; if (p.entry) p.entry.side ??= o.side ?? 'left';
    const a = await airport(p.from), b = await airport(p.to), map = plane2d(b.lat, b.lon), k = map(b.lat + 1, b.lon + 1);
    const q = planRoute(p, a, b, map), cruise = Math.round(p.cruise ?? q.high); if (q.arr.len < type.minRunway) return no('That runway is too short for me.');
    for (let i = 1; i < q.points.length - 1; i++) { const z = q.points[i], w = q.points[i - 1]; if (['FINAL', 'LFINL'].includes(z.name) && w.name !== 'BASE' && w.name !== 'LFINL') { const g = leg(w, z, w); if (Math.abs(wrap(q.arr.hdg - g.crs)) > 100) return no(`The turn on to final at ${z.name} is too sharp from where we come.`); } }
    if (Math.abs(cruise - q.high) > 150) return no('I cannot change height between the plan and its pattern yet.'); if (cruise < LIMITS.altitude[0]) return no(`I stay above ${LIMITS.altitude[0]} feet.`);
    const legs = await checkRoute(q, z => [b.lat + z.y / k.y, b.lon + z.x / k.x], heights, { reach: 555, cruise }), low = legs.slice(1, -1).find(l => l.least < 400);
    for (const l of legs) log(`${l.from} to ${l.to}: ${l.km} km, course ${l.crs}, ground up to ${l.ground} ft, least room ${l.least} ft`);
    // where each point lies from its own field, so the captain can hold it against the map
    for (const z of q.points.slice(0, -1)) { const own = ['ICLB', 'STRHT', 'PTRN1', 'PTRN2', 'DDWND', 'DBASE', 'BPROJ', 'HDWND'].includes(z.name), f = own ? q.dep : q.arr, x = z.x - (f.thr.x + f.far.x) / 2, y = z.y - (f.thr.y + f.far.y) / 2; log(`${z.name}: ${(Math.hypot(x, y) / 1000).toFixed(1)} km ${COMPASS[Math.round((Math.atan2(x, y) * 180 / Math.PI + 360) / 45) % 8]} of ${own ? p.from : p.to}`); }
    if (low) return no(`The leg from ${low.from} to ${low.to} is only ${low.least} feet above the ground nearby. I will not fly that.`);
    c.hand = o.hand === 'captain'; c.handed = false; c.near = null; c.to = null;
    plan = { from: p.from, dep: q.dep.name, airport: p.to, runway: q.arr.name, cruise, route: p, points: q.points, height: Math.round(q.height), alternate: o.alternate };
    return yes(`${p.from}, runway ${digits(q.dep.name)}. ${q.points.slice(0, -1).map(z => SPOKEN[z.name] ?? z.name).join(', ')}, runway ${digits(q.arr.name)} at ${p.to}. ${p.entry.side} hand pattern at ${Math.round(q.height / 10) * 10} feet${q.high > q.height ? `, across the field at ${Math.round(q.high / 10) * 10}` : ''}. You have the brakes after landing. ${o.hand === 'captain' ? 'You land: I hand over at two hundred feet' : 'I land, unless you say, I land'}. Only you decide to go around.`);
  }
  function take(map) {
    if (c.mode === 'fly') { apDrop(); return; }
    xy = map; const p = newPilot({ cruise: clamp(Math.round(s.ialt / 100) * 100, ...LIMITS.altitude) });
    if (s.ap) sim.event('AUTOPILOT_OFF');
    p.flaps = Math.round(s.flap); p.takeOver(view(), s.ele, s.thr / 100); c.mode = 'fly';
  }
  // back onto the plan's pattern from wherever we are, if nothing high stands in between
  async function rejoin(map, rwy) {
    if (['takeoff', 'descent', 'flare', 'rollout'].includes(m()?.phase) || s.agl < 500) return no('Not now. Ask me again when we are higher.');
    const p = map(s.lat, s.lon), i = plan.points.findIndex(q => ['TRDP1', 'EDWND', 'EDW45', 'DPROJ', 'DWIND', 'BASE', 'LFINL', 'FINAL'].includes(q.name)), k = map(s.lat + 0.1, s.lon + 0.1), list = planRoute(plan.route, await airport(plan.from), await airport(plan.airport), map).points.slice(i);
    const line = Array.from({ length: 21 }, (_, n) => [s.lat + (list[0].y - p.y) * n / 20 / (k.y - p.y) * 0.1, s.lon + (list[0].x - p.x) * n / 20 / (k.x - p.x) * 0.1]), top = Math.max(...await heights(line, Math.max(555, Math.hypot(list[0].x - p.x, list[0].y - p.y) / 40)));
    if (Math.min(s.ialt, plan.cruise) - top < 400) return no('There is high ground between us and the pattern. Give me a heading round it first.');
    take(map); m().arr = rwy; m().cruise = plan.cruise; m().phase = 'cruise'; const w = corners(rwy, plan.route.entry); m().round ??= [{ name: 'ICLB', ...w.iclb }, { name: 'DWIND', ...w.down }, { name: 'BASE', ...w.base }, ...list.slice(-2)]; const f = list.at(-2);
    m().roundSlope ??= Math.atan((f.alt - rwy.elev) / 3.28084 / (Math.hypot(f.x - rwy.thr.x, f.y - rwy.thr.y) + Math.min(220, rwy.len * 0.12))) * 180 / Math.PI; m().fly(steps(list), m().roundSlope, p);
    return yes('Back to the pattern entry.');
  }
  function engage(kind) {
    ap = kind; apAt = s.t; ele0 = s.ele; sim.set('AILERON POSITION', 'position', 0); sim.set('RUDDER POSITION', 'position', 0);
    sim.event('HEADING_BUG_SET', toMag(m().want ?? s.hdg) % 360); sim.event('AP_ALT_VAR_SET_ENGLISH', Math.round(m().cruise));
    if (!s.ap) sim.event('AUTOPILOT_ON');
    if (kind === 'nav') { if (!s.apN) sim.event('AP_NAV1_HOLD_ON'); } else if (!s.apH) sim.event('AP_PANEL_HEADING_ON');
    if (!s.apA) sim.event('AP_PANEL_ALTITUDE_ON');
  }
  const radio = createRadio({ orders, limits: LIMITS, log, clock, state: () => ({ alt: s.ialt ?? s.alt, asked: m()?.wait > 0, low: c.mode === 'fly' && s.agl < 1000, busy: c.mode === 'fly' && (s.agl < 700 || !AIR.includes(m().phase) || Boolean(m().low)) }) });
  c.order = radio.order;

  sim.on(() => {
    const dt = s.t - last; if (dt <= 0.002) return; last = s.t;
    if (s.ground && s.gs < 1 && c.mode === 'off') WHEELS = clamp(s.agl, 1, 8);
    if (dt > 1.5) return;
    if (c.mode === 'taxi') {
      const o = taxi.step({ ...xy(s.lat, s.lon), hdg: s.hdg, gs: s.gs }, Math.min(dt, 0.2));
      sim.set('RUDDER POSITION', 'position', o.rud); sim.set('GENERAL ENG THROTTLE LEVER POSITION:1', 'percent', o.thr * 100); brakes(o.left, o.right);
      if (o.said) say(o.said, Boolean(o.trouble));
      if (o.park) { sim.event('PARKING_BRAKE_SET', 1); brakes(0, 0); }
      if (o.done) { taxi = null; letGo(); c.onPhase?.('idle'); }
      return;
    }
    if (c.mode === 'brakes') {
      const q = c.test, took = s.t - q.t; sim.set('GENERAL ENG THROTTLE LEVER POSITION:1', 'percent', 0); q.top = Math.max(q.top, s.brk ?? 0); brakes(0.4, 0.4);
      if (s.gs > 1 && took < 6 && !stick.held) return;
      brakes(0, 0); letGo(); const rate = (q.gs - s.gs) / took; log(`brake test: ${q.gs.toFixed(1)} to ${s.gs.toFixed(1)} kt in ${took.toFixed(1)} s, ${rate.toFixed(1)} kt/s, lever read ${q.top.toFixed(2)}`);
      return say(rate > 2 ? `My brakes work. ${rate.toFixed(1)} knots a second.` : 'My brakes are too weak. You have the brakes.', true);
    }
    if (c.mode !== 'fly') return;
    if (stick.held) { log('the captain moved the stick'); radio.touched(); if (s.ap) sim.event('AUTOPILOT_OFF'); letGo(); return say('You have the controls, and the power.', true); }
    const p = m(), v = view(), o = p.step(v, Math.min(dt, 0.2));
    if (p.phase === 'cruise' && !p.low) {
      if (!ap && !apOff) {
        steady = Math.abs(v.ialt - p.cruise) < 60 && Math.abs(v.bank) < 4 && Math.abs(v.vs) < 200 && Math.abs(wrap(p.want - v.hdg)) < 8 ? steady + dt : 0;
        if (steady > 4) { engage('hdg'); log('autopilot asked for'); }
      } else if (ap && s.t - apAt > 4) {
        const on = s.ap && (ap === 'nav' ? s.apN : s.apH);
        if (!s.ap) { ap = null; apOff = 1; p.takeOver(v, s.ele, s.thr / 100); say('The autopilot is off. I am flying by hand.', true); }
        else if (!on) { const was = ap; apDrop(); apOff = 1; say(was === 'nav' ? 'The autopilot does not take the flight plan. I am flying by hand.' : 'The autopilot does not hold the heading. I am flying by hand.'); }
        else if (ap === 'hdg' && ((Math.abs(wrap(p.want - v.hdg)) > 15 && !(p.names && s.t - c.turned < 45)) || Math.abs(v.ialt - p.cruise) > 250)) apDrop();
        else if (ap === 'hdg' && s.t - bugAt > 2) { bugAt = s.t; sim.event('HEADING_BUG_SET', toMag(p.want) % 360); }
      }
    } else if (ap) apDrop();
    // on the autopilot the elevator eases back to the middle, and nothing else may stay turned
    if (ap && ele0 !== null) { const q = 1 - (s.t - apAt) / 4; sim.set('ELEVATOR POSITION', 'position', q > 0 ? ele0 * q : 0); if (q <= 0) ele0 = null; }
    if (ap && Math.max(Math.abs(s.ail ?? 0), Math.abs(s.rud ?? 0)) > 0.08) { centre(); log('controls centred'); }
    if (!ap) for (const [k, n] of [['ele', 'ELEVATOR'], ['ail', 'AILERON'], ['rud', 'RUDDER']]) sim.set(`${n} POSITION`, 'position', o[k] ?? 0);
    if (o.thr !== undefined) sim.set('GENERAL ENG THROTTLE LEVER POSITION:1', 'percent', o.thr * 100);
    if (o.flaps !== undefined) { sim.set('FLAPS HANDLE INDEX', 'number', o.flaps); log(`flaps ${o.flaps ? type.flaps[o.flaps - 1].name : 'up'}`); }
    if (o.brake !== undefined) brakes(o.brake, o.brake);
    if (o.park) sim.event('PARKING_BRAKE_SET', 1);
    if (c.phase !== p.phase) { c.phase = p.phase; c.onPhase?.(p.phase); if (p.phase === 'rollout') say('Down. Brakes, brakes.', true); if (p.phase === 'descent' && !p.names) say(`On final, runway ${digits(p.arr.name)}.`); }
    const to = p.names && !v.ground && p.legs ? p.names[p.leg] : null;
    if (to) { const q = xy(s.lat, s.lon), z = c.near ??= {}; p.names.forEach((n, i) => { const k = n && p.legs[i]; if (k && !n.startsWith('RW') && Math.abs(i - p.leg) < 2) z[n] = Math.min(z[n] ?? Infinity, Math.hypot(q.x - k.x, q.y - k.y)); }); }
    if (to !== c.to) { const was = c.to; if (was && to) {
      const d = Math.round(c.near[was] ?? NaN), missed = p.lost, old = p.names[p.leg - 2]; p.lost = false; if (old && c.near[old] !== undefined) log(`closest to ${old}: ${Math.round(c.near[old])} m`);
      log(`${missed ? 'MISSED' : 'passing'} ${was}, turning ${d} m from it, at ${Math.round(v.ias)} kt, ${Math.round(s.gs)} over the ground, bank ${Math.round(v.bank)}, wind ${Math.round(s.wd)} at ${Math.round(s.wv)}`);
      if (POINT[was]) say(missed ? `Missed ${POINT[was].toLowerCase()} by ${Math.round(d / 10) * 10} metres. Going to the next one.` : `${POINT[was]}.`);
    } if (!to) c.near = null; c.to = to; c.turned = s.t; if (to) { log(`leg to ${to}`); say(to.startsWith('RW') ? `Turning final, runway ${digits(p.arr.name)}.` : CALL[to] ?? ''); } }
    if (p.phase === 'parked') { letGo(); say(p.td ? `Stopped. Touchdown at ${p.td.fpm} feet a minute. You have the controls.` : 'Stopped. You have the controls.'); log(JSON.stringify(p.td)); return; }
    if (!v.ground && p.phase !== 'takeoff') {
      if (c.hand && !c.handed && p.phase === 'descent' && v.agl < 225) { c.handed = true; say('Two hundred feet. Your controls, captain. Push the stick.', true); } if (p.phase === 'climb') c.handed = false;
      // faster than normal only on the autopilot, and never close to the pattern
      if ((s.rate ?? 1) > 1.01) { const z = p.names?.indexOf('TRDP1') >= 0 ? p.legs[p.names.indexOf('TRDP1')] : null, q = xy(s.lat, s.lon), near = !z || p.names.indexOf('TRDP1') < p.leg || Math.hypot(q.x - z.x, q.y - z.y) < 3000 * Math.min(s.rate, 4) / 2; if ((near || s.rate > 4.1) && s.t - (c.slow ?? -99) > 6 * s.rate) { c.slow = s.t; say(near ? 'Normal speed, please.' : 'That is too fast for me.', true); } }
      const bad = Math.abs(v.bank) > 45 ? 'too much bank' : Math.abs(v.pitch) > 22 ? 'the nose is too high or too low' : v.ias < type.floor && p.phase !== 'flare' ? 'we are too slow' : v.vs < -1800 ? 'we are falling too fast' : null;
      lost = bad ? lost + dt : 0; if (lost > 0.5) { letGo(); return pause(bad); }
      if (p.phase === 'cruise' && !p.low && v.agl < (p.names ? 300 : 600)) { apDrop(); p.cruise = Math.max(p.cruise, Math.ceil((v.ialt + 1000) / 100) * 100); p.phase = 'climb'; say('Terrain. Climbing.', true); }
    }
  });
  c.readings = () => ({ simTime: s.t, lat: s.lat, lon: s.lon, altFt: s.ialt, aglFt: Math.max(0, s.agl - WHEELS), iasKt: s.ias, gsKt: s.gs, vsFpm: s.vs, headingMag: s.hm, onGround: s.ground > 0.5, engines: [s.eng > 0.5], windKt: s.wv, windDir: s.wd, fuelKg: s.fuel, massKg: s.mass, flaps: s.flap > 0.5 ? Number(type.flaps[Math.round(s.flap) - 1]?.name) : 0, parkingBrake: s.park > 0.5, beacon: s.bcn > 0.5, autopilot: s.ap > 0.5, selAltFt: s.sel, selHeading: s.bug });
  c.start = () => { if (s.ground) centre(); };
  c.flying = () => c.mode === 'fly' && !s.ground;
  c.fail = why => { if (c.mode === 'taxi') { sim.set('GENERAL ENG THROTTLE LEVER POSITION:1', 'percent', 0); sim.event('PARKING_BRAKE_SET', 1); letGo(); } if (c.flying()) { letGo(); pause(why); } };
  return c;
}
