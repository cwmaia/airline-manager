import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { Store } from './db.js';
import { Airports } from './world/airports.js';
import { Navaids } from './world/navaids.js';
import { AIRCRAFT_TYPES } from './world/catalog.js';
import { planFlight } from './flightplan/plan.js';
import { toFms, parsePlanFile } from './flightplan/formats.js';
import { distanceKm } from './world/geo.js';
import { Decider } from './pilots/decider.js';
import { Game, GameError } from './game.js';
import { bridgeRoutes } from './bridge/routes.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

export function createApp({ game, decider, airports, navaids = game.navaids }) {
  const sse = new Set();
  game.on('event', ev => { for (const res of sse) res.write(`data: ${JSON.stringify(ev)}\n\n`); });

  const text = (res, status, body, type, filename) => {
    res.writeHead(status, { 'content-type': type, ...(filename ? { 'content-disposition': `attachment; filename="${filename}"` } : {}) });
    res.end(body);
  };
  // A stored flight's plan, or a fresh plan for ?from=&to=&type=
  const planFor = q => {
    if (q.get('flight')) {
      const f = game.flights.get(q.get('flight'));
      if (!f?.plan) throw new GameError('Flight not found or has no plan (it may have landed)', 404);
      return f.plan;
    }
    const from = airports.get((q.get('from') || '').toUpperCase()), to = airports.get((q.get('to') || '').toUpperCase());
    const type = AIRCRAFT_TYPES[q.get('type') || 'skylark'];
    if (!from || !to) throw new GameError('Unknown departure or arrival airport');
    if (from === to) throw new GameError('Departure and arrival are the same airport');
    if (!type) throw new GameError('Unknown aircraft type');
    return planFlight({ from, to, type, navaids });
  };
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const body = req => new Promise((resolve, reject) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new GameError('Bad JSON')); } });
  });

  const routes = {
    'GET /api/state': () => game.state(),
    'GET /api/airports/search': (_, q) => airports.search(q.get('q') || '').map(a => ({ code: a.code, iata: a.iata, name: a.name, city: a.city, country: a.country, size: a.size })),
    'GET /api/airports/all': () => airports.list.map(a => [a.code, a.lat, a.lon, a.size]),
    'GET /api/airport': (_, q) => {
      const code = (q.get('code') || '').toUpperCase();
      const v = game.airportView(code);
      if (!v) throw new GameError('Unknown airport', 404);
      return { ...v, jobs: game.player ? game.jobs.at(code, game.now()).sort((a, b) => b.pay - a.pay) : [] };
    },
    'GET /api/ai': () => decider.status(),
    'GET /api/flightplan': (_, q) => planFor(q),
    'POST /api/flightplan/import': b => {
      const parsed = parsePlanFile(String(b.text || ''));
      let cum = 0;
      parsed.waypoints.forEach((w, i) => { if (i) { w.legKm = +distanceKm(parsed.waypoints[i - 1], w).toFixed(1); cum += w.legKm; } w.cumKm = +cum.toFixed(1); });
      return { ...parsed, routeKm: +cum.toFixed(1), route: parsed.waypoints.map(w => w.ident).join(' DCT ') };
    },
    'POST /api/setup': b => game.setup(b),
    'POST /api/hire': b => game.hire(b.candidateId),
    'POST /api/fire': b => game.fire(b.pilotId),
    'POST /api/focus': b => game.setFocus(b.pilotId, b.focus),
    'POST /api/assign': b => game.assign(b.pilotId, b.aircraftId || null),
    'POST /api/dispatch': b => game.dispatch(b.pilotId, b.to, b.runway),
    'POST /api/buy': b => game.buyAircraft(b.type),
    'POST /api/sell': b => game.sellAircraft(b.aircraftId),
    'POST /api/targets': b => game.setTargets(b.airports),
    'POST /api/rename': b => game.rename(b.name),
    'POST /api/ai': async b => { decider.setProvider(b.provider); return decider.status(); },
    'POST /api/time': b => {
      const s = Number(b.scale);
      if (!(s >= 0.1 && s <= 3600)) throw new GameError('Scale must be between 0.1 and 3600');
      game.clock.setScale(s);
      return { timeScale: s };
    },
    ...bridgeRoutes(game, airports),
  };

  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': hello\n\n');
        sse.add(res);
        req.on('close', () => sse.delete(res));
        return;
      }
      if (url.pathname === '/api/flightplan.fms') {
        const plan = planFor(url.searchParams);
        return text(res, 200, toFms(plan, game.now()), 'text/plain; charset=utf-8', `${plan.from}${plan.to}.fms`);
      }
      const handler = routes[`${req.method} ${url.pathname}`];
      if (handler) {
        const b = req.method === 'POST' ? await body(req) : null;
        const out = await handler(b, url.searchParams);
        game.flush();
        return json(res, 200, out ?? { ok: true });
      }
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
      if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
      const file = normalize(join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
      if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'Forbidden' });
      const data = await readFile(file).catch(() => null);
      if (!data) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      const status = e instanceof GameError ? e.status : 500;
      if (status === 500) console.error(e);
      json(res, status, { error: e.message });
    }
  };
}

export function start() {
  const airports = Airports.load();
  const store = new Store(config.dbPath);
  const navaids = Navaids.load();
  const decider = new Decider(config.ai);
  const game = new Game({ store, airports, navaids, decider, timeScale: config.timeScale });
  const server = createServer(createApp({ game, decider, airports, navaids }));

  let ticking = false;
  const timer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try { await game.tick(); game.flush(); } catch (e) { console.error('tick failed', e); } finally { ticking = false; }
  }, config.tickMs);

  const stop = () => { clearInterval(timer); game.flush(); store.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  server.listen(config.port, () => {
    console.log(`Airline server on http://localhost:${config.port}  (${airports.list.length} airports, ${navaids.list.length} navaids, time x${config.timeScale}, AI: ${decider.active})`);
  });
  return { server, game };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) start();
