// The one program that flies the Vision Jet: orders, route, speed, approach, going around and handing over.
// It works the jet's own autopilot and the power lever. It never steers with the yoke; it only centres it.
// Everything runs on simulator time, so a pause of any length changes nothing.
import { hearJet } from './heard.js';
import { clamp, wrap, plane2d, runwayEnd, leg } from './pilot.js';
const NM = 1852, rad = Math.PI / 180, G3 = Math.tan(3 * rad) * 3.28084;
const digits = n => String(n).split('').join(' '), hdg3 = h => digits(String(((Math.round(h) + 359) % 360) + 1).padStart(3, '0'));
const no = say => ({ ok: false, say }), yes = say => ({ ok: true, say });
const off = (p, hdg, m) => ({ x: p.x + Math.sin(hdg * rad) * m, y: p.y + Math.cos(hdg * rad) * m });
const course = (a, b) => (Math.atan2(b.x - a.x, b.y - a.y) / rad + 360) % 360, gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export const JET_VARS = {
  apV: ['AUTOPILOT VERTICAL HOLD', 'bool'], apF: ['AUTOPILOT FLIGHT LEVEL CHANGE', 'bool'], gear: ['GEAR HANDLE POSITION', 'bool'], gearOut: ['GEAR TOTAL PCT EXTENDED', 'percent over 100'],
  ail: ['AILERON POSITION', 'position'], rud: ['RUDDER POSITION', 'position'], cloud: ['AMBIENT IN CLOUD', 'bool'], vis: ['AMBIENT VISIBILITY', 'meters'],
};
export const JET_CAN = ['heard', 'brief', 'heading', 'altitude', 'speed', 'route', 'resume', 'land', 'runway_in_sight', 'go_around', 'my_controls', 'stop', 'status'];

export function createJet({ sim, type: Y, say = () => {}, log = () => {}, heights = null, practice = false, now = Date.now, clock = Date.now, stick = { held: false } }) {
  const s = sim.s, c = { mode: 'off', pilot: { phase: 'idle', xtk: 0 }, practice };
  let last = s.t, seen = now(), tick = 0, dt = 1, xy = plane2d(s.lat, s.lon), nav = null, vert = null, app = null, route = null, power = null, assist = null;
  let sent = {}, at = {}, warned = {}, bankT = 0, speedT = 0, offT = 0, settle = 0, ground = null, looking = false, plan = null, spoke = 0;
  const mag = tru => tru + s.hm - s.hdg, tru = m => (m + s.hdg - s.hm + 360) % 360, bank = () => -s.bnk, pos = () => xy(s.lat, s.lon), geo = p => [s.lat + (p.y - pos().y) / 111412, s.lon + (p.x - pos().x) / (111412 * Math.cos(s.lat * rad))];
  const trk = () => s.gs > 30 ? (Math.atan2(s.vx, s.vz) / rad + 360) % 360 : s.hdg;
  const every = (k, secs) => { if (s.t - (at[k] ?? -1e9) < secs) return false; at[k] = s.t; return true; };
  const once = (k, t, urgent) => { if (!warned[k]) { warned[k] = 1; say(t, urgent); } };
  const phase = p => { if (c.pilot.phase !== p) { c.pilot.phase = p; log(`phase ${p}`); c.onPhase?.(p); } };

  // ---- the only places that write to the simulator
  const centre = () => { for (const n of ['ELEVATOR', 'AILERON', 'RUDDER']) sim.set(`${n} POSITION`, 'position', 0); };
  const setBug = h => { h = ((Math.round(h) % 360) + 360) % 360; if (sent.bug === undefined || Math.abs(wrap(h - sent.bug)) >= 1) { sent.bug = h; at.bug = s.t; sim.event('HEADING_BUG_SET', h); } };
  const setSel = a => { a = Math.round(a / 100) * 100; if (sent.sel !== a) { sent.sel = a; at.sel = s.t; sim.event('AP_ALT_VAR_SET_ENGLISH', a); } };
  const setVs = v => { v = Math.round(v / 100) * 100; if (sent.vs !== v) { sent.vs = v; sim.event('AP_VS_VAR_SET_ENGLISH', v); } };
  const setThr = p => { power.cmd = clamp(p, 0, 100); sim.set('GENERAL ENG THROTTLE LEVER POSITION:1', 'percent', power.cmd); };
  const pause = why => { sim.event('PAUSE_ON'); say(`I paused the simulator: ${why}.`, true); log(`pause: ${why}`); };

  const free = () => { c.mode = 'off'; nav = vert = app = power = assist = null; sent = {}; phase('idle'); };
  // the autopilot is asked for, then watched until it does what we want
  function take() {
    if (c.mode === 'fly') return null;
    if (s.ground) return 'We are on the ground.';
    if (stick.held) return 'You are holding the stick. Let it go first.';
    if (s.agl < 700) return 'We are too low for me to take over.';
    if (Math.abs(bank()) > 15 || Math.abs(s.pit) > 15) return 'Level the wings first, then ask me again.';
    if (s.ias < Y.slow + 5) return 'We are too slow. Get some speed first.';
    centre(); sent = {}; at = {}; warned = {}; last = s.t; settle = s.t; bankT = speedT = offT = 0; c.mode = 'fly';
    power = { cmd: s.thr, mine: true, rate: 0, was: s.ias, moved: 0 }; nav = { hdg: s.hm }; vert = { alt: Math.round(s.ialt / 100) * 100 };
    if (!s.ap) sim.event('AUTOPILOT_ON'); at.ap = s.t; phase('cruise'); return null;
  }

  // by voice, by the stick, or by switching the autopilot off
  function handOver() {
    const share = practice && c.mode === 'fly' && app?.stage === 'final' && power?.mine && !s.ground;
    const was = c.mode, a = app; if (!stick.held) centre(); if (s.ap) sim.event('AUTOPILOT_OFF');
    if (share) { const cmd = power.cmd; nav = vert = null; assist = { ...a, t0: s.t, brk: -1, up: 0 }; app = null; power = { cmd, mine: true, rate: 0, was: s.ias, moved: 0 }; c.mode = 'assist'; phase('assist'); return yes('You have the stick. I have the power.'); }
    free(); return yes(was === 'off' ? 'You have the controls.' : 'You have the controls, and the power.');
  }

  // flying needs a clear handover first: "your controls"
  const mine = () => c.mode === 'fly' ? null : s.ground ? 'We are on the ground.' : 'You have the controls. Say "your controls" first.';

  // ---- ground below: the highest within reach, in feet
  async function highest(points, reach = 2.5) {
    if (!heights) return null;
    const all = []; for (const p of points) for (const dx of [-1, -0.5, 0, 0.5, 1]) for (const dy of [-1, -0.5, 0, 0.5, 1]) all.push(geo({ x: p.x + dx * reach * NM, y: p.y + dy * reach * NM }));
    return Math.max(...await heights(all));
  }
  const along = (a, b, step = 1.5) => { const d = gap(a, b), n = Math.max(1, Math.ceil(d / NM / step)); return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n })); };

  const orders = {
    heading(o) {
      const e = mine(); if (e) return no(e); if (app?.stage === 'final' && s.alt - app.elev < 1500) return no('We are low on final. Say go around first.');
      app = null; nav = { hdg: o.to % 360, turn: o.turn }; phase('cruise'); return yes(`${o.turn ? `Turning ${o.turn}, h` : 'H'}eading ${hdg3(o.to)}.`);
    },
    async altitude(o) {
      const e = mine(); if (e) return no(e);
      if (o.to < Y.limits.altitude[0] || o.to > Y.limits.altitude[1]) return no(`I stay between ${Y.limits.altitude.join(' and ')} feet.`);
      if (o.to < s.ialt - 200) {
        const top = await highest(along(pos(), off(pos(), trk(), 12 * NM))).catch(() => null);
        if (top !== null && o.to < top + 1000 && !app) return no(`Not below ${Math.ceil((top + 1000) / 100) * 100} here, because of the high ground.`);
        if (top === null && s.ialt - o.to > s.agl - 1500) return no('I can not see the ground heights, and that is too low to try.');
      }
      if (app) { app.cap = o.to; return yes(`${o.to} feet, on my path to the runway.`); }
      vert = { alt: o.to }; return yes(`${o.to} feet.`);
    },
    speed(o) {
      if (o.to < Y.limits.speed[0] || o.to > Y.limits.speed[1]) return no(`I fly between ${Y.limits.speed.join(' and ')} knots.`);
      const e = mine(); if (e) return no(e); if (app) return no('I need the approach speeds now.');
      power.mine = true; power.want = o.to; power.cmd = s.thr; return yes(`${o.to} knots.`);
    },
    // points: [["BRNDN", lat, lon], ...]
    route(o) {
      if (!Array.isArray(o.points) || !o.points.length || !o.points.every(p => Number.isFinite(p[1]) && Number.isFinite(p[2]))) return no('That route has no usable points.');
      route = o.points.map(([name, lat, lon]) => ({ name, ...xy(lat, lon) })); if (s.ground) return yes('Route noted.');
      return orders.resume();
    },
    resume() {
      const e = take(); if (e) return no(e); if (app) return yes('Still going to the runway.');
      power.mine = true; power.cmd = s.thr;
      if (!route) return yes('I have the controls. Holding heading and altitude.');
      const p = pos(); let i = 0; while (i < route.length - 1 && (gap(p, route[i]) < 2 * NM || leg(route[i], route[i + 1], p).along > 0)) i++;
      nav = { route: i }; return yes(`Direct ${route[i].name}.`);
    },
    // everything is settled on the ground: { airport, runway, route, alternate, goals }. In the air "land" needs no more words.
    async brief(o) {
      if (!s.ground) return no('That belongs before takeoff.');
      const a = await sim.airport(o.airport), r = runwayEnd(a, o.runway, xy); if (!r) return no(`I find no runway ${digits(o.runway)} there.`);
      if (r.len < Y.minRunway) return no('That runway is too short for this jet.');
      const top = await highest(along(off(r.thr, r.hdg, -9 * NM), off(r.far, r.hdg, 6 * NM))).catch(() => null); if (top === null) return no('I can not read the ground heights around it.');
      if (o.route) { const q = orders.route({ points: o.route }); if (!q.ok) return q; }
      plan = o; const safe = Math.ceil(Math.max(top + 1000, r.elev + 2000) / 100) * 100;
      return yes(`${o.airport}, runway ${digits(r.name)}, ${Math.round(r.len * 3.28084 / 10) * 10} feet long. Safe altitude ${safe}, minimum ${Math.ceil((r.elev + 700) / 10) * 10}. If we do not see it: straight ahead, climb to ${safe}${o.alternate ? `, then ${o.alternate}` : ''}.${o.goals ? ` Mission: ${o.goals}.` : ''} You land.`);
    },
    async land(o) {
      o = { ...(plan ? { airport: plan.airport, runway: plan.runway } : {}), ...o }; if (!o.airport || !o.runway) return no('Tell me the airport and the runway.');
      const e0 = mine() ?? (app?.stage === 'final' ? 'We are on final already.' : null); if (e0) return no(e0);
      if (looking) return no('One moment, I am still checking the ground around the runway.');
      looking = true;
      try {
        const a = await sim.airport(o.airport), r = runwayEnd(a, o.runway, xy); if (!r) return no(`I find no runway ${digits(o.runway)} there.`);
        if (r.len < Y.minRunway) return no('That runway is too short for this jet.');
        const w = wrap(s.wd - r.hdg) * rad; if (Math.abs(s.agl) < 4000 && Math.cos(w) * s.wv < -10) return no('The wind is too much from behind on that runway.');
        const p = pos(), ff = off(r.thr, r.hdg, -9 * NM), g = leg(r.thr, r.far, p), pts = [];
        const wrong = g.along > -7 * NM || Math.abs(wrap(course(p, ff) - r.hdg)) > 100;
        if (wrong) { const side = g.xtk >= 0 ? 90 : -90; if (g.along > -4 * NM && Math.abs(g.xtk) < 2 * NM) pts.push(off(off(r.thr, r.hdg, Math.max(g.along, -2 * NM)), r.hdg + side, 2.6 * NM)); pts.push(off(ff, r.hdg + side, 2.6 * NM)); } else pts.push(ff);
        const ways = [p, ...pts, ff]; let top = null;
        try { top = await highest(ways.slice(1).flatMap((q, i) => along(ways[i], q)).concat(along(ff, r.thr), along(r.far, off(r.far, r.hdg, 6 * NM)))); } catch { /* said below */ }
        if (top === null && !o.safe) return no('I can not read the ground heights, so I will not plan an approach. Give me a safe altitude.');
        const safe = Math.ceil(Math.max(o.safe ?? 0, (top ?? 0) + 1000, r.elev + 2000) / 100) * 100, e = mine(); if (e) return no(e);
        app = { icao: o.airport, name: r.name, hdg: r.hdg, elev: r.elev, thr: r.thr, far: r.far, pts, i: 0, stage: 'to', safe, min: Math.ceil((r.elev + 700) / 10) * 10, take: r.elev + (practice ? 450 : 700), cap: null, sight: false };
        warned = {}; nav = { app: true }; phase('descent'); log(`approach ${o.airport} ${r.name}: safe ${safe}, minimum ${app.min}, highest ground ${top === null ? 'unknown' : Math.round(top)}`);
        return yes(`Runway ${digits(r.name)}. ${safe} feet until final, then minimum ${app.min}. You land it, and I will tell you when to take it.`);
      } finally { looking = false; }
    },
    runway_in_sight() { if (!app) return no('We are not on an approach.'); app.sight = true; app.blind = false; return yes('Continue.'); },
    no_runway() { if (app?.stage !== 'final') return no('We are not on final.'); app.sight = false; app.blind = true; if (s.alt < app.min + 60) { away('no runway in sight'); return yes(''); } return yes('Keep looking.'); },
    go_around() { if (!app || app.stage !== 'final') return no('We are not on final.'); if (c.mode !== 'fly') return no('You have the controls. Full power and climb.'); away('as you asked'); return yes(''); },
    my_controls() { return handOver(); },
    stop() { if (c.mode === 'off') return yes('You have the controls. I am not moving anything.'); if (c.mode === 'assist') return no('You have the stick.'); const e = mine(); if (e) return no(e); if (app?.stage === 'final') return no('Say go around instead.'); app = null; nav = { hdg: s.hm }; vert = { alt: Math.round(s.ialt / 100) * 100 }; return yes('Holding this heading and altitude.'); },
    status() { return yes(c.mode === 'off' ? 'You have the controls.' : `${{ cruise: 'Flying', descent: 'Going to the runway', final: 'On final', away: 'Going around', assist: 'You steer, I have the power' }[c.pilot.phase] ?? 'Flying'}, ${Math.round(s.ialt / 100) * 100} feet, ${Math.round(s.ias)} knots, heading ${hdg3(s.hm)}.`); },
  };
  orders.nav = orders.resume;
  // the captain's own words, from the radio app. { pass: true }: not about flying, so the app sends it on.
  orders.heard = async o => {
    let all; try { all = hearJet(String(o.text ?? ''), { limits: Y.limits, asked: app?.wait > 0, low: c.mode !== 'off' && s.agl < 2000 }); } catch (e) { return no(`${e.message}.`); }
    if (all === null) return { ok: true, pass: true }; if (all === 'again') return no('Say again, captain?');
    const said = []; let ok = true;
    for (const q of all) { const a = !Object.hasOwn(orders, q.do) ? no(q.do === 'flaps' || q.do === 'gear' || q.do === 'lights' ? 'That one is your switch.' : 'I can not do that in this jet.') : await orders[q.do](q); ok &&= a.ok; if (a.say) said.push(a.say); if (!a.ok) break; }
    return { ok, say: said.join(' ') };
  };
  // An order passed on from the chat ({ from: 'chat', at: when the captain wrote it }) can be a minute old: only done while it still makes sense.
  function stale(o) {
    const t = Date.parse(o.at ?? ''), age = (clock() - t) / 1000; if (!Number.isFinite(age) || age < -30) return 'That order has no usable time on it.';
    if (o.do === 'status' || o.do === 'brief') return null;
    if (o.do === 'my_controls') return 'Not from the chat. Move the stick, or switch the autopilot off.';
    if (t < spoke) return 'You told me something newer since.';
    if (o.do === 'go_around' || o.do === 'runway_in_sight') return age > 15 ? 'That came too late.' : null;
    if (!s.ground && (c.mode === 'assist' || app?.stage === 'final' || c.pilot.phase === 'away' || s.agl < 2000)) return 'Too close to the ground for an order from the chat.';
    return age > 75 ? 'That order is too old. Say it again if you still want it.' : null;
  }
  c.order = async o => {
    if (!Object.hasOwn(orders, o.do)) return no('I can not do that in this jet.');
    const old = o.from === 'chat' ? stale(o) : null; if (old) { log(`late order refused: ${o.do}`); return no(old); }
    if (o.do !== 'status') spoke = Math.max(spoke, o.from === 'chat' ? Date.parse(o.at) : clock());
    return orders[o.do](o);
  };

  function away(why) {
    log(`going around: ${why}, ${Math.round(s.alt - app.elev)} ft above the field`); say(`Going around, ${why}. Gear up when we climb.`, true);
    if (!Y.proven.goAround) say('I have not done this in this jet before, so stay ready.');
    ground = { hdg: app.hdg, elev: app.elev, turn: false }; vert = { alt: app.safe, vs: 400, since: s.t }; nav = { hdg: mag(app.hdg) }; app = null; power.mine = true; phase('away'); setThr(Y.away);
  }

  function steer() {
    let want = null;
    if (nav?.hdg !== undefined) {
      let d = wrap(nav.hdg - s.hm);
      if (nav.turn && Math.abs(d) > 20 && (nav.turn === 'left' ? d > 0 : d < 0)) want = s.hm + (nav.turn === 'left' ? -90 : 90); else { if (Math.abs(d) < 150) nav.turn = null; want = nav.hdg; }
    } else {
      const p = pos(), crab = Math.abs(bank()) < 8 ? (c.crab = clamp(wrap(s.hdg - trk()), -25, 25)) : c.crab ?? 0; let crs;
      if (nav?.route !== undefined) {
        const q = route[nav.route], d = gap(p, q);
        if (d < Math.max(1.2 * NM, s.gs * 0.5144 * 22)) { log(`passing ${q.name}`); if (nav.route < route.length - 1) nav.route++; else { say(`That was ${q.name}, the last point. Holding this heading.`); nav = { hdg: s.hm }; return; } }
        crs = course(p, route[nav.route]);
      } else if (app) {
        const g = leg(app.thr, app.far, p); app.D = -g.along / NM; app.xt = g.xtk; c.pilot.xtk = g.xtk;
        if (app.stage === 'to') {
          const q = app.pts[app.i]; if (gap(p, q) < 1.1 * NM) { if (++app.i >= app.pts.length) { app.stage = 'final'; phase('final'); log(`final, ${app.D.toFixed(1)} nm`); } }
          crs = app.stage === 'to' ? course(p, app.pts[app.i]) : app.hdg;
        }
        if (app.stage === 'final') crs = app.hdg + clamp(-app.xt / NM * (app.D < 4 ? 60 : 45), -40, 40);
      }
      if (crs === undefined) return; want = mag(crs + crab);
    }
    // the captain's own turn of the knob wins
    if (sent.bug !== undefined && s.t - at.bug > 2.5 && Math.abs(wrap(s.bug - sent.bug)) > 3) { log('heading knob moved by the captain'); say(`Your heading, ${hdg3(s.bug)}.${app ? ' The approach is off.' : ''}`); if (app) vert = { alt: Math.max(app.safe, Math.round(s.ialt / 100) * 100) }; app = null; nav = { hdg: s.bug }; sent.bug = Math.round(s.bug); phase('cruise'); return; }
    if (every('steer', 1)) setBug(want);
    if (!s.apH && every('hdgMode', 3)) sim.event('AP_PANEL_HEADING_HOLD');
  }

  const vsMode = v => { setVs(v); if (!s.apV && every('vsMode', 3)) { sent.vs = undefined; sim.event('AP_PANEL_VS_HOLD'); setVs(v); if ((c.vsTries = (c.vsTries ?? 0) + 1) === 4) say('The jet does not take vertical speed. Press V S for me.', true); } if (s.apV) c.vsTries = 0; };
  function height() {
    if (app) {
      const p = pos(), rest = app.stage === 'to' ? [p, ...app.pts.slice(app.i), app.thr].reduce((d, q, i, l) => i ? d + gap(l[i - 1], q) : 0, 0) / NM : app.D, onPath = app.stage === 'final' && Math.abs(app.xt) < 0.3 * NM;
      const gp = app.elev + 50 + Math.max(0, app.D) * NM * G3, path = app.stage === 'final' ? Math.min(app.safe, onPath ? gp : app.safe) : app.safe + Math.max(0, rest - 11) * 300;
      app.rest = rest; const floor = app.cap ? Math.max(app.safe, app.cap) : app.safe, low = onPath && gp < app.safe + 60; setSel(low ? app.elev + 300 : floor);
      const e = s.alt - path, slope = low ? 318 : 300; if (!low && s.ialt < floor + 150) return;
      if (e < -250) { if (low) return vsMode(-100); return; }
      return vsMode(clamp(-slope * s.gs / 60 - e * (low ? 1.8 : 0.6), low ? -1300 : -2400, -100));
    }
    if (!vert) return; setSel(vert.alt);
    if (sent.sel !== undefined && s.t - at.sel > 3 && Math.abs(s.sel - sent.sel) > 60) { log('altitude knob moved by the captain'); vert.alt = sent.sel = Math.round(s.sel / 100) * 100; say(`Your altitude, ${vert.alt}.`); }
    const e = vert.alt - s.ialt; if (Math.abs(e) < 150) return;
    // hold at the wrong height is what "climb" looked like when we crashed, so the mode is always checked
    if (c.pilot.phase === 'away') return vsMode(s.t - vert.since < 6 || s.ias < Y.slow ? 400 : s.ias > 135 ? 1700 : 1000);
    vsMode(e > 0 ? (s.ias > 150 ? 1500 : s.ias > 125 ? 800 : 400) : clamp(e * 2, -1800, -300));
  }

  function speed() {
    if (!power) return; power.rate += ((s.ias - power.was) / dt - power.rate) * Math.min(1, dt / 1.2); power.was = s.ias;
    if (power.mine && Math.abs(s.thr - power.cmd) > 8) { if (++power.moved >= 3) { power.mine = false; say('You moved the power, so it is yours. Say a speed to give it back.'); log('power released'); } return; } power.moved = 0; if (!power.mine) return;
    if (c.pilot.phase === 'away' || (vert && !app && vert.alt - s.ialt > 400)) return void (Math.abs(power.cmd - (c.pilot.phase === 'away' ? Y.away : Y.climbPower)) > 1 && setThr(power.cmd + clamp((c.pilot.phase === 'away' ? Y.away : Y.climbPower) - power.cmd, -5 * dt, 8 * dt)));
    const A = Y.approach, lim = s.flap > 1.5 ? Y.flaps[1].max - 15 : s.flap > 0.5 ? Y.flaps[0].max - 15 : Y.top;
    const want = Math.min(lim, app ? (app.stage === 'final' && app.D < 6.5 ? A.final : app.rest < 13 ? A.mid : app.rest < 20 ? A.far : Y.cruise) : power.want ?? Y.cruise);
    const w = clamp(power.cmd + clamp((want - s.ias) * 0.07 - power.rate * 1.3, -5, 5) * dt, s.ias > want + 15 ? 5 : app?.stage === 'final' ? 14 : 12, 88); if (Math.abs(w - power.cmd) > 0.15) setThr(w);
  }

  // flaps and gear: ask the jet, look, then ask the captain. Never above the limit.
  function config() {
    const need = (k, when, done, ask, words) => { if (!when || done) return; if (!at[k]) { at[k] = s.t; ask(); say(words[0]); } else if (s.t - at[k] > 5 && every(`${k}2`, 25)) say(words[1], true); };
    if (s.alt < 10000) once('lights', s.land ? 'Ten thousand.' : 'Ten thousand. Landing lights on, please.');
    if (!app) return;
    need('f1', app.rest < 13 && s.ias < Y.flaps[0].max, s.flap > 0.5, () => sim.event('FLAPS_INCR'), ['Flaps fifty.', 'Flaps did not move. Press F seven once, please.']);
    need('gear', app.rest < 9 && s.ias < Y.gearMax, s.gear > 0.5, () => sim.event('GEAR_DOWN'), ['Gear down.', 'Gear did not move. Press G, please.']);
    need('f2', app.rest < 7 && s.ias < Y.flaps[1].max && s.flap > 0.5, s.flap > 1.5, () => sim.event('FLAPS_INCR'), ['Flaps full.', 'Flaps are not full. Press F seven, please.']);
  }

  function final() {
    if (app?.stage !== 'final') return; const up = s.alt - app.elev, xt = Math.abs(app.xt);
    if (s.alt < app.min + 700) once('look', 'Look for the runway. Tell me when you see it.');
    if (s.alt < app.min + 60) {
      // the captain's eyes come first, the simulator's cloud and visibility only stand in for them
      if (!app.sight && !app.blind && s.cloud < 0.5 && s.vis > Math.max(1, app.D) * NM * 1.05) app.sight = true;
      if (!app.sight) { app.wait = (app.wait ?? 0) + dt; once('min', 'Minimum. Do you see it?', true); if (app.wait > 5) return away('no runway in sight'); }
    }
    if (up < 1000 && (s.gear < 0.5 || s.gearOut < 0.95)) return away('the gear is not down');
    if (app.D < 5 && s.alt < app.safe - 300 && xt > 0.3 * NM) return away('we are far off the line');
    if (app.sight && s.alt < app.take + 60) {
      once('yours', practice ? 'Your landing. Autopilot off when you are ready. I keep the power.' : 'Your landing. Autopilot off when you are ready. The power is yours too.', true); app.late = (app.late ?? 0) + dt;
      if (app.late > (practice ? 14 : 7) || up < (practice ? 300 : 560)) return away('you did not take it');
    }
  }

  // the captain steers and flares, we only have the power and then the brakes. Practice flights only, until it is proven.
  function help() {
    const g = leg(assist.thr, assist.far, pos()), h = s.alt - assist.elev, x = g.xtk; c.pilot.xtk = x; power.rate += ((s.ias - power.was) / dt - power.rate) * Math.min(1, dt / 1.2); power.was = s.ias;
    if (power.mine && s.t - assist.t0 > 2 && Math.abs(s.thr - power.cmd) > 9) { if (++power.moved >= 3) { power.mine = false; say('Power is yours.'); } } else power.moved = 0;
    if (s.ground) {
      if (!assist.down) { assist.down = s.t; say('Down. Braking.'); log(`touchdown ${Math.round(s.ias)} kt, ${x.toFixed(1)} m off the line, ${Math.round(s.tdv * 60)} fpm`); } if (power.mine && power.cmd > 0) setThr(0);
      const q = s.t - assist.down < 1 || s.gs > 105 ? -1 : s.gs < 4 ? 0 : s.gs > 70 ? 0.45 : 0.7; if (q !== assist.brk && q >= 0) { assist.brk = q; sim.set('BRAKE LEFT POSITION', 'position', q); sim.set('BRAKE RIGHT POSITION', 'position', q); }
      if (q === 0) { say('Stopped. Your jet, captain.'); free(); } return;
    }
    if (assist.brk > 0) { assist.brk = -1; sim.set('BRAKE LEFT POSITION', 'position', 0); sim.set('BRAKE RIGHT POSITION', 'position', 0); }
    assist.up = s.vs > 450 && h > 60 ? assist.up + dt : 0; if (assist.up > 2.5 && !assist.away) { assist.away = true; say('Climbing with you. Full power.'); }
    if (power.mine) { if (assist.away) setThr(power.cmd + Math.min(15 * dt, 92 - power.cmd)); else if (h < 45) setThr(power.cmd - 18 * dt); else setThr(clamp(power.cmd + clamp(((h > 250 ? Y.approach.final - 3 : Y.approach.over) - s.ias) * 0.1 - power.rate * 1.3, -6, 6) * dt, 25, 88)); }
    if (assist.away) { if (h > 1500) { say('Say resume when you want me to fly.'); free(); } return; }
    const lim = h > 200 ? 14 : h > 60 ? 8 : 4, m = s.ias < Y.floor && h > 50 ? 'Speed. Nose down.' : s.vs < -1100 && h < 500 ? 'Sink rate.' : Math.abs(x) > lim ? (x > 0 ? 'Come left.' : 'Come right.') : null; if (m && every('talk', 4.5)) say(m);
  }

  function guard() {
    const b = Math.abs(bank()), low = s.agl < 1500;
    if (b > 28 && every('bankSay', 6)) say('Bank. I am watching it.', true);
    bankT = b > 33 ? bankT + dt : 0; speedT = s.ias < Y.floor ? speedT + dt : 0;
    // early, with height left, and with the simulator stopped: never "take it" into a falling jet
    const why = bankT > 0.4 ? `we are banking ${Math.round(b)} degrees to the ${bank() < 0 ? 'left' : 'right'}` : speedT > 0.8 ? `we are at ${Math.round(s.ias)} knots, too slow` : s.vs < -3500 && low ? 'we are falling too fast' : null;
    if (why) { centre(); if (s.ap) sim.event('AUTOPILOT_OFF'); free(); pause(`${why}. Take the stick, then continue`); return false; }
    if (!app && c.pilot.phase !== 'away' && s.agl < 700 && every('terrain', 8)) { say('Terrain. Climbing.', true); vert = { alt: Math.ceil((s.ialt + 1500) / 100) * 100 }; }
    return true;
  }

  sim.on(() => {
    if (c.mode === 'fly' && stick.held) { log('the captain moved the stick'); spoke = clock(); say(handOver().say, true); return; }
    if (c.mode === 'off') { last = s.t; seen = now(); return; }
    dt = s.t - last; if (dt < 0) { last = s.t; return; } if (dt < 0.25) { if (dt > 0) tick = 1; return; }
    // after a pause: first look, then touch. Controls left turned while the autopilot has it are centred.
    if (now() - seen > 3000 && tick) { settle = s.t; log('back from a pause'); if (c.mode === 'fly' && Math.max(Math.abs(s.ail), Math.abs(s.rud)) > 0.08) { centre(); log('controls centred'); } }
    seen = now(); last = s.t; dt = Math.min(dt, 1);
    if (c.mode === 'assist') return help();
    if (!guard()) return;
    if (!s.ap && app?.stage === 'final' && s.t - settle > 8) { orders.my_controls(); if (c.mode === 'assist') say('You have the stick. I have the power.'); else say('You have the controls, and the power.'); return; }
    if (!s.ap) {
      offT += dt; if (offT < 5 && s.t - settle < 8) { if (every('ap', 1.4)) sim.event('AUTOPILOT_ON'); return; }
      if (offT > 0.6) { say('The autopilot is off. You have the controls, and the power.', true); free(); } return;
    } offT = 0;
    if (c.pilot.phase === 'away') {
      if (!ground.turn && s.alt - ground.elev > 1300 && s.ias > Y.slow) ground.turn = true;
      if (s.t - vert.since > 12 && s.vs < 200 && vert.alt - s.ialt > 200) once('noClimb', 'We are not climbing. Full power, and be ready to take it.', true);
      if (Math.abs(vert.alt - s.ialt) < 150) { say('Level. Tell me a heading, or the runway again.'); phase('cruise'); power.want = s.flap > 0.5 ? 125 : 160; }
    }
    steer(); if (c.mode !== 'fly') return; height(); config(); speed(); final();
  });

  c.start = () => { centre(); };                                                           // only once no other program flies
  c.flying = () => c.mode !== 'off' && !s.ground;
  c.readings = () => ({ simTime: s.t, lat: s.lat, lon: s.lon, altFt: s.ialt, aglFt: Math.max(0, s.agl), iasKt: s.ias, gsKt: s.gs, vsFpm: s.vs, headingMag: s.hm, onGround: s.ground > 0.5, engines: [s.eng > 0.5], windKt: s.wv, windDir: s.wd, fuelKg: s.fuel, massKg: s.mass, flaps: s.flap > 0.5 ? Number(Y.flaps[Math.round(s.flap) - 1]?.name) : 0, parkingBrake: s.park > 0.5, beacon: s.bcn > 0.5, autopilot: s.ap > 0.5, selAltFt: s.sel, selHeading: s.bug });
  // the program is ending: a working autopilot keeps flying, otherwise the simulator waits
  c.fail = why => { if (!c.flying()) return; const was = c.mode; centre(); free(); if (was === 'assist' || !s.ap) pause(why); else say(`I am leaving: ${why}. The autopilot still flies.`, true); };
  return c;
}
