// Taxi routes and steering, without the simulator. planTaxi() picks a runway
// exit, a free-to-use stand and the way between them on the airport's own taxi
// network (apt.dat); buildPath() rounds the corners and sets a speed for every
// metre; TaxiPilot turns the current position into nosewheel, thrust and brake.
const KT = 0.514444, G = 9.81, DEG = Math.PI / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wrapRad = a => Math.atan2(Math.sin(a), Math.cos(a));

// Moves a brake pedal towards the wanted slowdown (error in m/s²). In steps of
// its own size, so fierce brakes get small steps and weak ones large.
export function squeeze(pedal, error, dt, max = 0.5) {
  return clamp(Math.max(pedal || 0, 0.015) * Math.exp(clamp(error, -2, 1.5) * 0.7 * dt), 0.015, max);
}

// Flat metres east (x) and north (y) of a reference point; fine for one airport.
export function localFrame(ref) {
  const kx = 111320 * Math.cos(ref.lat * DEG), ky = 110574 + 1120 * Math.sin(ref.lat * DEG) ** 2;
  return { xy: p => ({ x: (p.lon - ref.lon) * kx, y: (p.lat - ref.lat) * ky }), ll: p => ({ lat: ref.lat + p.y / ky, lon: ref.lon + p.x / kx }) };
}
const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const dir = (a, b) => Math.atan2(b.x - a.x, b.y - a.y);      // compass direction, radians
const step = (p, brg, d) => ({ x: p.x + Math.sin(brg) * d, y: p.y + Math.cos(brg) * d });

const SIZES = 'ABCDEF';

// Stands this aircraft can use: big enough, for jets, and not cargo or military.
export function usableStands(airport, size) {
  return airport.stands.filter(s => {
    if (!['gate', 'tie_down', 'misc'].includes(s.kind)) return false;
    if (s.size && SIZES.indexOf(s.size) < SIZES.indexOf(size)) return false;
    if (s.aircraft.length && !s.aircraft.some(a => ['all', 'jets', 'heavy'].includes(a))) return false;
    return !['cargo', 'military', 'general_aviation'].includes(s.operation);
  });
}

// Where a stand's own centreline, followed backwards, meets a taxi edge.
function leadIn(stand, edges, node) {
  const back = stand.heading * DEG + Math.PI, u = { x: Math.sin(back), y: Math.cos(back) };
  let best = null;
  for (const e of edges) {
    if (e.runway) continue;
    const a = node(e.a), b = node(e.b), ex = b.x - a.x, ey = b.y - a.y;
    const det = u.x * ey - u.y * ex;
    if (Math.abs(det) < 1e-6) continue;
    const wx = a.x - stand.x, wy = a.y - stand.y;
    const d = (wx * ey - wy * ex) / det, t = (wx * u.y - wy * u.x) / det;
    if (t < 0 || t > 1 || d < 15 || d > 260 || (best && d >= best.d)) continue;
    best = { d, t, e, at: step(stand, back, d) };
  }
  return best;
}

// Taxiways beside us that lead the way we point, as first steps of a route.
function joins(links, node, me, nose) {
  const found = [];
  for (const l of links) {
    const a = node(l.a), b = node(l.b), t = clamp(((me.x - a.x) * Math.sin(l.brg) + (me.y - a.y) * Math.cos(l.brg)), 0, l.len);
    const side = dist(me, step(a, l.brg, t)), d = dist(me, b), brg = dir(me, b);
    if (side > 40 || d < 25 || Math.abs(wrapRad(l.brg - nose)) > 60 * DEG || Math.abs(wrapRad(brg - nose)) > 50 * DEG) continue;
    found.push({ cost: d + side * 5 + Math.abs(wrapRad(brg - nose)) / DEG, l: { ...l, len: d, brg }, prev: null });
  }
  return found;
}

// here: true when we stand on a taxiway (position with hdg) instead of rolling out.
// position: { lat, lon }, runway: { lat, lon, far }, speedKt: now, decel: what the
// brakes may do (m/s²). Returns { points, stand, exit, names, metres } or { reason }.
export function planTaxi(airport, { runway, position, speedKt = 0, size = 'C', standName = null, traffic = [], decel = 2, here: standing = false }) {
  const f = localFrame(runway), far = f.xy(runway.far), course = dir({ x: 0, y: 0 }, far), rwLen = Math.hypot(far.x, far.y);
  const onRunway = p => ({ along: p.x * Math.sin(course) + p.y * Math.cos(course), right: p.x * Math.cos(course) - p.y * Math.sin(course) });
  const nodes = new Map(airport.nodes.map(n => [n.id, f.xy(n)]));
  const node = id => nodes.get(id);
  const edges = airport.edges.filter(e => nodes.has(e.a) && nodes.has(e.b) && e.a !== e.b
    && !(e.size && SIZES.indexOf(e.size) < SIZES.indexOf(size)));
  if (!edges.length) return { reason: 'this airport has no taxi routes in X-Plane' };

  let stands = usableStands(airport, size);
  // not where another aircraft stands
  const taken = s => traffic.some(t => dist(f.xy(s), f.xy(t)) < 40);
  stands = stands.filter(s => !taken(s));
  if (standName) stands = airport.stands.filter(s => s.name.toLowerCase() === String(standName).toLowerCase());
  if (!stands.length) return { reason: standName ? `there is no stand called ${standName}` : 'there is no stand big enough' };

  // Graph of directed edges, so that turns can be judged.
  const out = new Map();
  const link = (a, b, e) => { if (!out.has(a)) out.set(a, []); out.get(a).push({ a, b, e, len: dist(node(a), node(b)), brg: dir(node(a), node(b)) }); };
  const goals = new Map();
  stands.forEach((s, i) => {
    const p = { ...s, ...f.xy(s) }, l = leadIn(p, edges, node);
    let from, extra;
    if (l) {
      from = `lead${i}`; nodes.set(from, l.at); extra = l.d;
      link(l.e.a, from, l.e);
      if (!l.e.oneway) link(l.e.b, from, l.e);
    } else {
      // no edge behind the stand: from the nearest node that is roughly behind it
      const near = airport.nodes.map(n => n.id).map(id => ({ id, d: dist(node(id), p) }))
        .filter(n => n.d > 20 && n.d < 150 && Math.abs(wrapRad(dir(node(n.id), p) - s.heading * DEG)) < 60 * DEG).sort((a, b) => a.d - b.d)[0];
      if (!near) return;
      from = near.id; extra = near.d;
    }
    // Some stands overlap (8 and 8A): rather one with room beside it.
    if (airport.stands.some(o => o !== s && dist(f.xy(o), p) < 25)) extra += 200;
    if (!goals.has(from)) goals.set(from, []);
    goals.get(from).push({ stand: p, extra });
  });
  if (!goals.size) return { reason: 'no stand connects to the taxiways' };
  for (const e of edges) { link(e.a, e.b, e); if (!e.oneway) link(e.b, e.a, e); }

  const isOurs = id => { const r = onRunway(node(id)); return Math.abs(r.right) < 12 && r.along > -50 && r.along < rwLen + 50; };
  const here = onRunway(f.xy(position)).along, v = speedKt * KT;
  const reach = here + Math.max(20, (v * v - 25) / (2 * decel) + v * 1.5);
  // Dijkstra over directed edges, starting with every exit we can still slow down for.
  const queue = [], seen = new Set();
  const push = q => queue.push(q);
  if (standing) joins([...out.values()].flat().filter(l => !l.e.runway), node, f.xy(position), position.hdg * DEG).forEach(push);
  else for (const [id, links] of out) {
    if (!isOurs(id)) continue;
    const along = onRunway(node(id)).along;
    if (along < reach) continue;
    for (const l of links) {
      const turn = Math.abs(wrapRad(l.brg - course));
      if (l.e.runway || isOurs(l.b) || turn > 135 * DEG) continue;
      push({ cost: (along - here) * 0.7 + l.len + turn / DEG * 0.8, l, prev: null, exit: id });
    }
  }
  if (!queue.length) return { reason: standing ? 'no taxiway leads on from where the nose points' : 'there is no exit ahead of us' };
  let best = null;
  while (queue.length) {
    let k = 0; for (let i = 1; i < queue.length; i++) if (queue[i].cost < queue[k].cost) k = i;
    const q = queue[k]; queue[k] = queue.at(-1); queue.pop();
    if (best && q.cost >= best.cost) break;
    const key = `${q.l.a}>${q.l.b}`;
    if (seen.has(key)) continue; seen.add(key);
    for (const g of goals.get(q.l.b) ?? []) {
      const turn = Math.abs(wrapRad(dir(node(q.l.b), g.stand) - q.l.brg));
      if (turn > 120 * DEG) continue;
      // jet bridges first, open stands when they are much nearer
      const cost = q.cost + g.extra + turn / DEG + (g.stand.kind === 'gate' ? 0 : 400);
      if (!best || cost < best.cost) best = { cost, q, g };
    }
    for (const l of out.get(q.l.b) ?? []) {
      const turn = Math.abs(wrapRad(l.brg - q.l.brg));
      if (turn > 120 * DEG) continue;
      push({ cost: q.cost + l.len * (l.e.runway ? 4 : 1) + turn / DEG * 0.8 + (l.e.runway || isOurs(l.b) ? 600 : 0), l, prev: q, exit: q.exit });
    }
  }
  if (!best) return { reason: 'no taxi route reaches a stand' };
  const chain = []; for (let q = best.q; q; q = q.prev) chain.unshift(q.l);
  const pts = [...(standing ? [f.xy(position)] : [step({ x: 0, y: 0 }, course, here), node(chain[0].a)]), ...chain.map(l => node(l.b)), { x: best.g.stand.x, y: best.g.stand.y }];
  // Junctions a few metres apart would ask for impossible corners: cut across.
  for (let i = pts.length - 2; i > 2; i--) if (dist(pts[i - 1], pts[i]) < 25) pts.splice(--i, 1);
  const names = [];
  for (const l of chain) if (l.e.name && !l.e.runway && names.at(-1) !== l.e.name) names.push(l.e.name);
  return {
    frame: f, points: pts.filter((p, i) => !i || dist(p, pts[i - 1]) > 0.5), stand: best.g.stand, names, course,
    exitAlong: onRunway(node(chain[0].a)).along, exitTurn: Math.abs(wrapRad(chain[0].brg - course)) / DEG, onRunway,
    crossesRunway: chain.slice(1).some(l => l.e.runway),
  };
}

// The way from wherever we stand (position with hdg, after the pushback) to the start
// of the runway, lined up on its centreline. Never along a runway. runways: every
// runway of the airport as { a, b } ends, to name the ones we cross.
export function planTaxiOut(airport, { runway, position, size = 'C', runways = [], rollM = 85 }) {
  const f = localFrame(runway), far = f.xy(runway.far), course = dir({ x: 0, y: 0 }, far);
  const onRunway = p => ({ along: p.x * Math.sin(course) + p.y * Math.cos(course), right: p.x * Math.cos(course) - p.y * Math.sin(course) });
  const nodes = new Map(airport.nodes.map(n => [n.id, f.xy(n)])), node = id => nodes.get(id);
  const edges = airport.edges.filter(e => !e.runway && nodes.has(e.a) && nodes.has(e.b) && e.a !== e.b && !(e.size && SIZES.indexOf(e.size) < SIZES.indexOf(size)));
  if (!edges.length) return { reason: 'this airport has no taxi routes in X-Plane' };
  const me = f.xy(position), nose = position.hdg * DEG;
  const out = new Map(), links = [];
  for (const e of edges) for (const [a, b] of e.oneway ? [[e.a, e.b]] : [[e.a, e.b], [e.b, e.a]]) {
    const l = { a, b, e, len: dist(node(a), node(b)), brg: dir(node(a), node(b)) };
    if (!out.has(a)) out.set(a, []); out.get(a).push(l); links.push(l);
  }
  const ours = id => { const r = onRunway(node(id)); return Math.abs(r.right) < 12 && r.along > -80 && r.along < Math.hypot(far.x, far.y) + 80; };
  const queue = [], seen = new Set();
  queue.push(...joins(links, node, me, nose));
  if (!queue.length) return { reason: 'no taxiway leads on from where the nose points' };
  let best = null;
  while (queue.length) {
    let k = 0; for (let i = 1; i < queue.length; i++) if (queue[i].cost < queue[k].cost) k = i;
    const q = queue[k]; queue[k] = queue.at(-1); queue.pop();
    if (best && q.cost >= best.cost) break;
    const key = `${q.l.a}>${q.l.b}`;
    if (seen.has(key)) continue; seen.add(key);
    if (ours(q.l.b)) {
      // On our runway: good only near its start, the nearer the better.
      const along = onRunway(node(q.l.b)).along, turn = Math.abs(wrapRad(course - q.l.brg)), cost = q.cost + Math.max(0, along) * 3;
      if (along < 400 && turn < 140 * DEG && (!best || cost < best.cost)) best = { cost, q, along };
      continue;
    }
    for (const l of out.get(q.l.b) ?? []) {
      const turn = Math.abs(wrapRad(l.brg - q.l.brg));
      if (turn <= 120 * DEG) queue.push({ cost: q.cost + l.len + turn / DEG * 0.8, l, prev: q });
    }
  }
  if (!best) return { reason: 'no taxi route reaches the start of the runway' };
  const chain = []; for (let q = best.q; q; q = q.prev) chain.unshift(q.l);
  const pts = [me, ...chain.slice(0, -1).map(l => node(l.b)), step({ x: 0, y: 0 }, course, best.along)];
  for (let i = pts.length - 2; i > 1; i--) if (dist(pts[i - 1], pts[i]) < 25) pts.splice(--i, 1);
  pts.push(step({ x: 0, y: 0 }, course, best.along + rollM));
  const names = [];
  for (const l of chain) if (l.e.name && names.at(-1) !== l.e.name) names.push(l.e.name);
  const crossings = [];
  for (const r of runways) {
    const a = f.xy(r.a), b = f.xy(r.b);
    if (r.a.id === runway.id || r.b.id === runway.id) continue;
    const side = p => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    for (let i = 1; i < pts.length; i++) {
      const [p, q] = [pts[i - 1], pts[i]], w = o => Math.sign((q.x - p.x) * (o.y - p.y) - (q.y - p.y) * (o.x - p.x));
      if (side(p) === side(q) || w(a) === w(b)) continue;
      const na = Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)), nb = Math.abs((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)), t = na / (na + nb);
      crossings.push({ name: `${r.a.id}/${r.b.id}`, x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return { frame: f, points: pts, names, course, onRunway, crossings, stand: { name: `runway ${runway.id}` } };
}

// Rounds each corner with an arc and returns a point about every metre:
// { x, y, brg, s, k: 1/radius, v: speed limit in m/s }.
export function buildPath(points, { radius = 32, straightKt = 28, decel = 0.4, runwayM = 0, runwayKt = 28, runwayDecel = 0.65, stopShort = 0 } = {}) {
  const raw = [{ ...points[0], k: 0 }];
  const seg = (to, k) => {
    const a = raw.at(-1), d = dist(a, to), n = Math.ceil(d);
    for (let i = 1; i <= n; i++) raw.push({ x: a.x + (to.x - a.x) * i / n, y: a.y + (to.y - a.y) * i / n, k });
  };
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const inn = dir(a, b), out = dir(b, c), turn = wrapRad(out - inn);
    const room = Math.min(dist(a, b), dist(b, c)) * 0.49;
    const cut = Math.min(radius * Math.tan(Math.abs(turn) / 2), room);
    if (Math.abs(turn) < 1 * DEG || cut < 0.3) { seg(b, 0); continue; }
    const r = cut / Math.tan(Math.abs(turn) / 2), n = Math.max(2, Math.ceil(r * Math.abs(turn)));
    seg(step(b, inn, -cut), 0);
    let p = raw.at(-1);
    for (let j = 1; j <= n; j++) { p = step(p, inn + turn * (j - 0.5) / n, 2 * r * Math.sin(Math.abs(turn) / (2 * n))); raw.push({ ...p, k: Math.sign(turn) / r }); }
  }
  seg(points.at(-1), 0);
  // The last point is where the nosewheel goes; the path is for the aircraft's own position.
  for (let cut = stopShort; cut > 0.01 && raw.length > 2;) {
    const a = raw.at(-2), b = raw.at(-1), d = dist(a, b);
    if (d <= cut) { raw.pop(); cut -= d; continue; }
    Object.assign(b, { x: b.x + (a.x - b.x) * cut / d, y: b.y + (a.y - b.y) * cut / d }); break;
  }
  let s = 0;
  const path = raw.map((p, i) => { if (i) s += dist(raw[i - 1], p); const q = raw[Math.min(i + 1, raw.length - 1)], o = raw[Math.min(i, raw.length - 2)]; return { ...p, s, brg: dir(o, q) }; });
  // Corner speed from sideways force, averaged over 20 m so short kinks don't stop us.
  for (let i = 0; i < path.length; i++) {
    let turned = 0, j = i;
    while (j < path.length - 1 && path[j].s - path[i].s < 20) { turned += wrapRad(path[j + 1].brg - path[j].brg); j++; }
    const kAvg = Math.abs(turned) / 20;
    path[i].v = Math.min((path[i].s < runwayM ? runwayKt : straightKt) * KT, Math.max(4 * KT, Math.sqrt(0.06 * G / Math.max(kAvg, 1e-4))));
    if (path.at(-1).s - path[i].s < 60) path[i].v = Math.min(path[i].v, 5 * KT);
  }
  path.at(-1).v = 0;
  for (let i = path.length - 2; i >= 0; i--) {
    const a = path[i].s < runwayM ? runwayDecel : decel;
    path[i].v = Math.min(path[i].v, Math.sqrt(path[i + 1].v ** 2 + 2 * a * (path[i + 1].s - path[i].s)));
  }
  return path;
}

export class TaxiPilot {
  // wheelbase and steerDeg (nosewheel angle at full pedal) come from the aircraft profile
  constructor(path, frame, { wheelbaseM = 15.6, steerDeg = 60, maxThrottle = 0.3 } = {}) {
    Object.assign(this, { path, frame, L: wheelbaseM, steerDeg, maxThrottle, i: 0, thr: 0, fix: 0, braking: false, stillFor: 0 });
  }

  // Starts from wherever we are on the path.
  join(s) {
    const p = this.frame.xy(s);
    let best = Infinity;
    this.path.forEach((q, i) => { const d = dist(p, q); if (d < best) { best = d; this.i = i; } });
    return this;
  }

  // s: { lat, lon, hdg, gs (kt), r (deg/s) }. Returns { yaw, throttle, brake, off, left, stopped, lost, stuck }.
  step(s, dt) {
    const p = this.frame.xy(s), v = s.gs * KT, path = this.path;
    // nearest point, searching forwards only
    let best = Infinity, at = this.i;
    for (let i = this.i; i < path.length && path[i].s - path[this.i].s < 40; i++) { const d = dist(p, path[i]); if (d < best) { best = d; at = i; } }
    this.i = at;
    const here = path[at], end = path.at(-1);
    const off = (p.x - here.x) * Math.cos(here.brg) - (p.y - here.y) * Math.sin(here.brg);
    const past = (p.x - end.x) * Math.sin(end.brg) + (p.y - end.y) * Math.cos(end.brg);
    const left = at === path.length - 1 ? -past : end.s - here.s;

    // Aim at a point ahead on the line; near the end, at the line carried on.
    const look = clamp(6 + v * 1.5, 9, 40);
    let j = at; while (j < path.length - 1 && path[j].s < here.s + look) j++;
    const aim = path[j].s < here.s + look ? step(end, end.brg, here.s + look - end.s) : path[j];
    const alpha = wrapRad(dir(p, aim) - s.hdg * DEG);
    const k = 2 * Math.sin(clamp(alpha, -1.5, 1.5)) / Math.max(look, dist(p, aim));
    // The pedal-to-wheel ratio varies with speed, so the turn rate trims it.
    const rate = v * k / DEG;
    // What the nosewheel really does with the pedals, when the aircraft tells us.
    if (Number.isFinite(s.steerDeg) && Math.abs(this.yaw ?? 0) > 0.04) this.steerDeg += (clamp(s.steerDeg / this.yaw, 7, 90) - this.steerDeg) * Math.min(1, dt);
    // The same pedal turns the nose faster the faster we roll, so correct less:
    // a fixed share of the pedal that would give the missing turn rate. More
    // than that swings from side to side at speed.
    const pedal = this.L / (Math.max(v, 1.5) * this.steerDeg), miss = rate - s.r;
    if (v > 1.5) this.fix = clamp(this.fix + miss * Math.min(0.02, pedal * 0.6) * dt, -0.3, 0.3);
    const yaw = clamp(Math.atan(this.L * k) / DEG / this.steerDeg + this.fix + (v > 1.5 ? miss * Math.min(0.012, pedal * 0.35) : 0), -1, 1);

    this.yaw = yaw;
    // Another aircraft on our line, or about to be: wait for it.
    const others = (s.traffic ?? []).map(t => this.frame.xy(t)).filter(t => dist(p, t) < 150 && dist(p, t) > 5);
    this.blocked = others.length > 0 && path.slice(at).some(q => q.s - here.s < 20 + v * 6 + this.L * 2 && others.some(t => dist(q, t) < 28));
    const want = this.blocked || left <= 0.3 ? 0 : path[Math.min(path.length - 1, at + Math.round(v * 0.7))].v;
    const target = this.blocked || left <= 0.3 ? 0 : Math.max(want, 0.6);
    const over = v - target;
    this.slowing = (this.slowing ?? 0) + (((this.v0 ?? v) - v) / Math.max(dt, 0.01) - (this.slowing ?? 0)) * Math.min(1, dt / 0.4);
    this.v0 = v;
    // The slowdown that the next corners and the stand ask for.
    let need = 0;
    for (let i = at; i < path.length && path[i].s < here.s + 300; i += 2) need = Math.max(need, (v * v - path[i].v ** 2) / (2 * Math.max(2.5, path[i].s - here.s)));
    if (target === 0 || need > 0.4 || over > (target > 7 ? 0.8 : 0.3)) this.braking = true;
    else if (need < 0.15 && over < 0) this.braking = false;
    let brake = 0;
    if (this.braking) {
      this.thr = 0;
      // Squeezed by the slowdown we feel, and eased off just before standstill.
      const goal = target === 0 ? clamp(v * 0.8, 0.2, 0.8) : clamp(need * 1.1, 0.3, 0.95);
      this.pedal = squeeze(this.pedal || (this.lastPedal ?? 0) * 0.5, goal - this.slowing, dt);
      this.lastPedal = this.pedal;
      brake = target === 0 && v < 0.15 ? Math.max(this.pedal, 0.12) : this.pedal;
    } else {
      this.pedal = 0;
      // Jets keep pushing for seconds after the levers close, so look ahead.
      const soon = over - this.slowing * 4;
      if (soon < -0.4) this.thr = clamp(this.thr + clamp(-soon, 0, 2) * 0.02 * dt, 0, this.maxThrottle);
      else this.thr = Math.max(0, this.thr - 0.06 * dt);
    }
    this.stillFor = v < 0.3 && !this.braking ? this.stillFor + dt : 0;
    return { yaw, throttle: this.thr, brake, off, left, limit: target / KT, stopped: !this.blocked && target === 0 && v < 0.15, blocked: this.blocked, lost: Math.abs(off) > 12, stuck: this.stillFor > 40 };
  }
}
