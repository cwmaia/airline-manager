// The crew tool's local web page and API: settings, SimBrief, and sending a
// plan to X-Plane. Listens on 127.0.0.1 only; it holds Carlos's account
// details and drives his sim, so nothing off this PC may reach it.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSettings, saveSettings, SETTINGS_PATH } from './settings.js';
import { fetchLatestOfp, ofpToPlan, briefing } from './simbrief.js';
import { writeFms, loadFuelAndPayload } from './simload.js';
import { XPlaneClient } from '../bridge/xplane/webapi.js';
import { decodeBytes, profileFor } from '../bridge/xplane/aircraft.js';
import { loadPlanIntoG1000 } from '../bridge/xplane/g1000.js';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

const json = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };

async function readBody(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e5) throw Object.assign(new Error('Body too large'), { status: 413 }); }
  return s ? JSON.parse(s) : {};
}

export function createCrewApp({ settingsPath = SETTINGS_PATH, fetchImpl = fetch } = {}) {
  let lastPlan = null;

  const xplane = s => new XPlaneClient(`http://${s.xplane.host}:${s.xplane.port}`);

  const routes = {
    'GET /api/crew/settings': () => ({ settings: loadSettings(settingsPath), savedAt: settingsPath }),
    'POST /api/crew/settings': b => ({ settings: saveSettings(b, settingsPath), savedAt: settingsPath }),

    'GET /api/crew/status': async () => {
      const s = loadSettings(settingsPath);
      const out = { simbrief: !!(s.simbrief.username || s.simbrief.pilotId), xplane: { reachable: false } };
      try {
        const x = xplane(s);
        const path = decodeBytes(await x.get('sim/aircraft/view/acf_relative_path'));
        const p = profileFor(path);
        out.xplane = { reachable: true, aircraft: p?.name ?? path.split('/').pop(), profile: p?.id ?? null };
      } catch (e) { out.xplane.error = e.cause?.code === 'ECONNREFUSED' ? 'X-Plane is not running (or its web API is off)' : e.message; }
      return out;
    },

    'POST /api/crew/simbrief/fetch': async () => {
      const s = loadSettings(settingsPath);
      lastPlan = ofpToPlan(await fetchLatestOfp(s.simbrief, fetchImpl));
      return { briefing: briefing(lastPlan), plan: lastPlan };
    },

    'POST /api/crew/simbrief/send': async b => {
      if (!lastPlan) throw Object.assign(new Error('Fetch a SimBrief plan first'), { status: 409 });
      const s = loadSettings(settingsPath);
      const out = { fms: writeFms(lastPlan, s.xplane.folder) };
      if (b?.fuelAndPayload !== false) {
        const x = xplane(s);
        try {
          await x.connect();
          out.load = await loadFuelAndPayload(x, lastPlan);
          await new Promise(r => setTimeout(r, 300)); // let the writes go out before closing
        } catch (e) {
          out.load = { ok: false, reason: e.cause?.code === 'ECONNREFUSED' ? 'X-Plane is not running' : e.message };
        } finally { x.close(); }
      }
      return out;
    },

    'POST /api/crew/g1000/load': async () => {
      if (!lastPlan) throw Object.assign(new Error('Fetch a SimBrief plan first'), { status: 409 });
      const s = loadSettings(settingsPath);
      const x = xplane(s);
      const path = decodeBytes(await x.get('sim/aircraft/view/acf_relative_path'));
      if (profileFor(path)?.avionics !== 'G1000') throw Object.assign(new Error('The loaded aircraft has no G1000'), { status: 409 });
      writeFms(lastPlan, s.xplane.folder);
      return loadPlanIntoG1000(x, s.xplane.folder, lastPlan);
    },
  };

  return async (req, res) => {
    try {
      if (!LOCAL_HOSTS.test(req.headers.host ?? '')) return json(res, 403, { error: 'Local use only' });
      const url = new URL(req.url, 'http://localhost');
      const handler = routes[`${req.method} ${url.pathname}`];
      if (handler) {
        if (req.method === 'POST' && !/^application\/json/.test(req.headers['content-type'] ?? '')) return json(res, 415, { error: 'Send JSON' });
        const b = req.method === 'POST' ? await readBody(req) : null;
        return json(res, 200, (await handler(b)) ?? { ok: true });
      }
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
      if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
      const file = normalize(join(PUBLIC, url.pathname === '/' ? 'crew/index.html' : url.pathname));
      if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'Forbidden' });
      const data = await readFile(file).catch(() => null);
      if (!data) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      const status = e.status ?? (e instanceof SyntaxError ? 400 : 500);
      if (status === 500) console.error(e);
      json(res, status, { error: e.message });
    }
  };
}

export function startCrew(port = Number(process.env.CREW_PORT) || 8090) {
  const server = createServer(createCrewApp());
  server.listen(port, '127.0.0.1', () => console.log(`Crew tool on http://localhost:${port} (settings in ${SETTINGS_PATH})`));
  return server;
}
