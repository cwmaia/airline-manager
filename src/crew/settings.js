// Crew settings: Carlos's own account details for the services the crew tool
// talks to, saved on this PC only (never in the repo, never sent anywhere but
// the service they belong to). No passwords: SimBrief needs only a username or
// pilot ID, and FSCharter and OnAir sign in inside their own apps.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

export const SETTINGS_PATH = process.env.CREW_SETTINGS || join(homedir(), '.afk-crew', 'settings.json');

export const DEFAULTS = {
  simbrief: { username: '', pilotId: '' },
  xplane: { host: '127.0.0.1', port: 8086, folder: 'C:\\X-Plane 12' },
  aircraft: 'c172-g1000',
  career: { service: 'fscharter', username: '' },
};

const AIRCRAFT = ['c172', 'c172-g1000', 'b738', 'a333'];
const SERVICES = ['fscharter', 'onair', 'none'];

export class SettingsError extends Error { constructor(m) { super(m); this.status = 400; } }

function merge(base, over) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object') out[k] = merge(out[k], v);
    else if (k in out) out[k] = v;
  }
  return out;
}

export function validate(s) {
  const u = String(s.simbrief.username ?? '').trim();
  const id = String(s.simbrief.pilotId ?? '').trim();
  if (u && !/^[\w.\- ]{1,40}$/.test(u)) throw new SettingsError('SimBrief username has characters SimBrief does not use');
  if (id && !/^\d{1,7}$/.test(id)) throw new SettingsError('SimBrief pilot ID is 1 to 7 digits');
  if (!/^[\w.\-]+$/.test(String(s.xplane.host))) throw new SettingsError('X-Plane host looks wrong');
  const port = Number(s.xplane.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SettingsError('X-Plane port must be 1 to 65535');
  if (!AIRCRAFT.includes(s.aircraft)) throw new SettingsError(`Aircraft must be one of ${AIRCRAFT.join(', ')}`);
  if (!SERVICES.includes(s.career.service)) throw new SettingsError(`Career service must be one of ${SERVICES.join(', ')}`);
  const cu = String(s.career.username ?? '').trim();
  if (cu.length > 60) throw new SettingsError('Career username is too long');
  return {
    simbrief: { username: u, pilotId: id },
    xplane: { host: String(s.xplane.host), port, folder: String(s.xplane.folder).trim() },
    aircraft: s.aircraft,
    career: { service: s.career.service, username: cu },
  };
}

export function loadSettings(path = SETTINGS_PATH) {
  try { return validate(merge(DEFAULTS, JSON.parse(readFileSync(path, 'utf8')))); }
  catch (e) { if (e.code === 'ENOENT') return structuredClone(DEFAULTS); throw e; }
}

export function saveSettings(patch, path = SETTINGS_PATH) {
  const next = validate(merge(loadSettings(path), patch));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2));
  return next;
}
