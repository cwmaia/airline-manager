// Taxiing: a route over the simulator's own taxiways, then slowly along it. No simulator calls.
import { clamp, wrap, runwayEnd } from './pilot.js';
const rad = Math.PI / 180, dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), dir = (a, b) => (Math.atan2(b.x - a.x, b.y - a.y) / rad + 360) % 360;
const HOLD = new Set([2, 4, 5, 6]), RUNWAY = 2, STAND = 3;                      // point and path types of the simulator

// to: "runway 19" / "19" (its hold line nearest the start) or a stand number. via: ["E", "G"], as cleared.
export function planTaxi(airport, xy, from, to, via = []) {
  const P = airport.points, S = airport.stands, no = say => ({ ok: false, say }), links = new Map(), add = (a, b, e) => { if (!links.has(a)) links.set(a, []); links.get(a).push({ to: b, ...e }); };
  const at = k => (k[0] === 's' ? S[k.slice(1)] : P[k.slice(1)]);
  for (const e of airport.paths) {
    const a = `p${e.a}`, b = e.type === STAND ? `s${e.b}` : `p${e.b}`; if (!at(a) || !at(b)) continue;
    const x = { len: dist(at(a), at(b)), name: airport.names[e.name] || '', runway: e.type === RUNWAY }; add(a, b, x); add(b, a, x);
  }
  const onRunway = p => airport.runways.some(r => { const c = xy(r.lat, r.lon), dx = p.x - c.x, dy = p.y - c.y, s = Math.sin(r.hdg * rad), k = Math.cos(r.hdg * rad); return Math.abs(dx * k - dy * s) < r.wid / 2 + 4 && Math.abs(dx * s + dy * k) < r.len / 2 + 10; });
  // start: the nearest taxiway, going the way we point
  let start = null;
  for (const [k, es] of links) for (const e of es) {
    if (e.runway || e.to[0] === 's' || k[0] === 's') continue;
    const a = at(k), b = at(e.to), l = dist(a, b) || 1e-6, f = clamp(((from.x - a.x) * (b.x - a.x) + (from.y - a.y) * (b.y - a.y)) / (l * l), 0, 1), near = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    const turn = Math.abs(wrap(dir(a, b) - from.hdg)), cost = dist(near, from) + (turn > 100 ? 1000 : turn * 0.3);
    if (dist(near, from) < 40 && (!start || cost < start.cost)) start = { cost, key: e.to, near, first: l * (1 - f), name: e.name, turn };
  }
  if (!start) return no('I see no taxiway here.');
  if (start.turn > 100) return no('We point the wrong way for the taxiway, and I can not turn on the spot.');
  let goals, goal; const rw = /(?:runway\s*)?(\d{1,2}[LRC]?)$/i.exec(to.trim()), end = /stand|gate|parking|ramp/i.test(to) ? null : rw && runwayEnd(airport, rw[1], xy);
  if (end) {
    const holds = [...links.keys()].filter(k => k[0] === 'p' && HOLD.has(at(k).type) && !onRunway(at(k)) && links.get(k).some(e => !e.runway)).filter(k => dist(at(k), end.thr) < 350);
    if (!holds.length) return no(`I find no hold line near runway ${end.name}.`);
    const best = Math.min(...holds.map(k => dist(at(k), end.thr))); goals = new Set(holds.filter(k => dist(at(k), end.thr) < best + 40)); goal = `the hold line of runway ${end.name}`;
  } else {
    const n = Number(/(\d+)\s*$/.exec(to)?.[1]); goals = new Set(S.map((s, i) => (s && s.number === n && links.has(`s${i}`) ? `s${i}` : null)).filter(Boolean)); goal = `stand ${n}`;
    if (!goals.size) return no('I do not know that stand or runway here.');
  }
  // shortest way: no backtracking, no taxiing along a runway, dear off the cleared taxiways
  const want = (Array.isArray(via) ? via : String(via).split(/[\s,]+/)).filter(Boolean).map(v => v.toUpperCase()), queue = [{ key: start.key, prev: null, cost: start.first, back: null, hdg: dir(start.near, at(start.key)), name: start.name }], seen = new Set(); let found = null;
  while (queue.length) {
    queue.sort((a, b) => a.cost - b.cost); const c = queue.shift(), id = `${c.prev}>${c.key}`; if (seen.has(id)) continue; seen.add(id);
    if (goals.has(c.key)) { found = c; break; }
    if (c.key[0] === 's') continue;
    for (const e of links.get(c.key) ?? []) {
      if (e.runway || e.len < 0.01) continue; const h = dir(at(c.key), at(e.to)), turn = Math.abs(wrap(h - c.hdg)); if (turn > 110) continue;
      queue.push({ key: e.to, prev: c.key, back: c, hdg: h, name: e.name, cost: c.cost + e.len * (want.length && e.name && !want.includes(e.name.toUpperCase()) ? 6 : 1) + turn * 0.3 });
    }
  }
  if (!found) return no(`I find no way to ${goal} from here.`);
  const steps = []; for (let c = found; c; c = c.back) steps.unshift(c);
  const pts = [{ x: from.x, y: from.y }, ...(dist(from, start.near) > 3 ? [start.near] : []), ...steps.map(c => ({ x: at(c.key).x, y: at(c.key).y, hold: c.key[0] === 'p' && HOLD.has(at(c.key).type) && !onRunway(at(c.key)) }))].filter((p, i, a) => !i || dist(p, a[i - 1]) > 0.3);
  // after a crossing the hold line on the far side is not one to stop at
  let off = false; for (let i = 1; i < pts.length; i++) { const p = pts[i], q = pts[i - 1]; for (let f = 0; f <= 1; f += 0.1) if (onRunway({ x: q.x + (p.x - q.x) * f, y: q.y + (p.y - q.y) * f })) off = true; if (p.hold && off) { off = false; if (i < pts.length - 1) p.hold = false; } }
  return { ok: true, pts, goal, end: Boolean(end), names: [...new Set(steps.map(s => s.name).filter(Boolean))].slice(0, 8), holds: pts.filter(p => p.hold).length };
}

export function createTaxi({ way, type }) {
  const P = way.pts, cum = [0]; for (let i = 1; i < P.length; i++) cum[i] = cum[i - 1] + dist(P[i], P[i - 1]);
  const total = cum.at(-1), at = d => { d = clamp(d, 0, total); let i = 1; while (i < P.length - 1 && cum[i] < d) i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return { x: P[i - 1].x + (P[i].x - P[i - 1].x) * f, y: P[i - 1].y + (P[i].y - P[i - 1].y) * f }; };
  const course = d => dir(at(d - 1), at(d + 1)), stops = P.map((p, i) => (p.hold && i < P.length - 1 ? cum[i] - 4 : null)).filter(d => d !== null && d > 5);
  const t = { waiting: false, d: 0 }; let halt = false, I = 0.18, still = 0, ph, rf = 0, thr = 0;
  t.halt = () => { halt = true; }; t.go = () => { t.waiting = false; halt = false; still = 0; };
  t.step = (s, dt) => {
    let best = Infinity, bd = t.d; for (let q = Math.max(0, t.d - 2); q <= Math.min(total, t.d + 8); q += 0.25) { const e = dist(at(q), s); if (e < best) { best = e; bd = q; } }
    t.d = bd; if (ph !== undefined) rf += (wrap(s.hdg - ph) / dt - rf) * Math.min(1, dt / 0.2); ph = s.hdg;
    while (stops.length && stops[0] < t.d - 6) stops.shift();
    const o = { rud: 0, thr: 0, left: 0, right: 0 }, goal = Math.min(stops[0] ?? Infinity, total - (way.end ? 4 : 0)), left = goal - t.d, v = s.gs * 0.5144;
    if (t.waiting) return o;
    // speed for the sharpest turn ahead, and for stopping in time (0.8 m/s2)
    let want = 14; for (let q = 0; q < 60; q += 3) { const bend = Math.abs(wrap(course(Math.min(t.d + q + 6, total)) - course(t.d + q))), v2 = (bend > 45 ? 4 : bend > 20 ? 6 : bend > 8 ? 9 : 14) * 0.5144; want = Math.min(want, Math.sqrt(v2 * v2 + 2 * 0.5 * q) / 0.5144); }
    want = halt ? 0 : Math.min(want, Math.max(1.5, Math.sqrt(2 * 0.5 * Math.max(0, left - 1)) / 0.5144));
    const a = at(t.d + clamp(6 + v * 1.0, 7, 14)), he = wrap(dir(s, a) - s.hdg);
    o.rud = clamp(he * 0.045 - rf * 0.02, -1, 1);
    const e = want - s.gs; I = clamp(I + e * 0.015 * dt, 0.03, 0.4); let lever = clamp(I + e * 0.03, 0, 0.45); if (halt || s.gs > want + 1.5) lever = 0; thr += clamp(lever - thr, -0.6 * dt, 0.15 * dt); o.thr = thr;
    const b = halt || left < 0.7 ? 0.5 : s.gs > want + 1.5 ? clamp((s.gs - want) * 0.08, 0.1, 0.4) : 0;
    // a castoring nosewheel is steered with one brake; others get help in tight turns
    const one = s.gs > 1 || type.castor ? clamp((Math.abs(he) - (type.castor ? 6 : 25)) * 0.02, 0, 0.35) : 0, r = x => Math.round(x * 20) / 20;
    o.left = r(b + (he < 0 ? one : 0)); o.right = r(b + (he > 0 ? one : 0));
    still = s.gs < 0.4 && want > 1 ? still + dt : 0;
    const stop = (said, more) => { Object.assign(o, { rud: 0, thr: 0, left: 0.5, right: 0.5, park: true, said, ...more }); thr = 0; I = 0.18; };
    if (best > 8) stop('I am off the taxiway line, so I stopped. You have the controls.', { done: true, trouble: true });
    else if (s.gs > 22) stop('Too fast, stopping. You have the controls.', { done: true, trouble: true });
    else if (still > 15) stop('The aircraft does not move. You have the controls.', { done: true, trouble: true });
    else if (s.gs < 0.5 && halt) { stop('Stopped.'); t.waiting = true; }
    else if (s.gs < 0.8 && left < 1.5) {
      if (goal >= total - 5) stop(way.end ? `Holding short, at ${way.goal}. You have the controls.` : `We are at ${way.goal}. You have the controls.`, { done: true });
      else { stops.shift(); stop('Holding short of the runway. Say resume when we are cleared to cross.'); t.waiting = true; }
    }
    return o;
  };
  return t;
}
