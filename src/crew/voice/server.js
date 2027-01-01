// The crew window's page and API. Listens on 127.0.0.1 only and refuses
// other sites' pages: it can hear the microphone and holds the API key.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Crew } from './crew.js';
import { MODELS } from './brain.js';
import { VOICES } from './speech.js';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'public');
const FILES = { '/': ['talk/index.html', 'text/html; charset=utf-8'], '/talk.js': ['talk/talk.js', 'text/javascript'], '/mic.js': ['talk/mic.js', 'text/javascript'], '/hub.css': ['hub.css', 'text/css'] };
const LOCAL = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const MAX_SOUND = 16000 * 2 * 60;                            // a minute of talking

async function body(req, max) {
  const parts = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw Object.assign(new Error('Too long'), { status: 413 }); parts.push(c); }
  return Buffer.concat(parts);
}

export function createTalkServer(options = {}) {
  const pages = new Set();
  const crew = new Crew({ ...options, send: (type, data) => { const m = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`; for (const p of pages) p.write(m); } });
  const routes = {
    'GET /api/talk/status': () => ({ ...crew.status(), models: Object.fromEntries(Object.entries(MODELS).map(([k, v]) => [k, v.name])), voices: Object.keys(VOICES) }),
    'POST /api/talk/options': b => crew.saveOptions(b),
    'POST /api/talk/key': b => { crew.saveKey(b.key); return { key: true }; },
    'POST /api/talk/forget-key': () => { crew.forgetKey(); return { key: false }; },
    'POST /api/talk/ask': b => { const t = String(b.text ?? '').trim().slice(0, 1000); if (t) crew.ask(t).catch(e => console.error(e.message)); return { ok: true }; },
    'POST /api/talk/say': b => { const t = String(b.text ?? '').trim().slice(0, 600); if (t) crew.tell(t); return { ok: Boolean(t) }; },
    'GET /api/talk/logbook': () => crew.memory.entries(),
    'POST /api/talk/forget': b => crew.forget(Number(b.t)),
    'POST /api/talk/hush': () => { crew.hush(); return { ok: true }; },
    'POST /api/talk/plan': async () => { await crew.loadPlan(); return crew.status(); },
  };
  const server = createServer(async (req, res) => {
    const json = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    try {
      if (!LOCAL.test(req.headers.host ?? '')) return json(403, { error: 'Local use only' });
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(403, { error: 'Local use only' });
      const { pathname } = new URL(req.url, 'http://localhost'), type = req.headers['content-type'] ?? '';
      if (req.method === 'GET' && pathname === '/api/talk/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write(`event: status\ndata: ${JSON.stringify(crew.status())}\n\n`);
        pages.add(res);
        return req.on('close', () => pages.delete(res));
      }
      if (req.method === 'POST' && pathname === '/api/talk/heard') {
        if (type !== 'application/octet-stream') return json(415, { error: 'Send sound' });
        return json(200, await crew.heard(await body(req, MAX_SOUND)));
      }
      const handler = routes[`${req.method} ${pathname}`];
      if (handler) {
        if (req.method === 'POST' && !type.startsWith('application/json')) return json(415, { error: 'Send JSON' });
        return json(200, await handler(req.method === 'POST' ? JSON.parse((await body(req, 1e5)).toString('utf8') || '{}') : null));
      }
      const file = req.method === 'GET' && FILES[pathname];
      if (!file) return json(404, { error: 'Not found' });
      res.writeHead(200, { 'content-type': file[1], 'cache-control': 'no-store' });
      res.end(await readFile(join(PUBLIC, file[0])));
    } catch (e) {
      const status = e.status ?? (e instanceof SyntaxError ? 400 : 500);
      if (status === 500) console.error(e);
      if (!res.headersSent) json(status, { error: e.message });
    }
  });
  server.on('close', () => crew.close());
  return { server, crew };
}
