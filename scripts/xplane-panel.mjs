// Reads the loaded aircraft's panel through the systems layer and prints it,
// or runs one checklist on it.
//   node scripts/xplane-panel.mjs                       # read-only report
//   node scripts/xplane-panel.mjs --checklist "before start"
import { XPlaneClient } from '../src/bridge/xplane/webapi.js';
import { profileFor, decodeBytes } from '../src/bridge/xplane/aircraft.js';
import { Systems } from '../src/bridge/xplane/systems.js';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const host = opt('--host') ?? '127.0.0.1';

const x = new XPlaneClient(`http://${host}:8086`);
await x.connect();
const path = decodeBytes(await x.get('sim/aircraft/view/acf_relative_path'));
const profile = profileFor(path);
if (!profile) {
  console.error(`No profile yet for ${path}. Known: C172 SP, C172 SP G1000.`);
  process.exit(1);
}
console.log(`Aircraft: ${profile.name} (${path})`);
const s = new Systems(x, profile);
await s.attach();
await new Promise(r => setTimeout(r, 1500)); // first values arrive

const name = opt('--checklist');
if (name) await s.runChecklist(name);
console.log(JSON.stringify(s.snapshot(), null, 2));
x.close();
