#!/usr/bin/env node
// Starts the talking crew and opens its window.
//   npm run talk             (add -- --no-window to only start it)
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { createTalkServer } from '../src/crew/voice/server.js';
import { HOME } from '../src/crew/voice/crew.js';
import { Speech, speechInstalled } from '../src/crew/voice/speech.js';

const port = Number(process.env.TALK_PORT) || 8091, url = `http://localhost:${port}/`;
let speech = null;
if (speechInstalled()) speech = new Speech(); else console.log('Speech is not installed yet: run  npm run talk:setup  once. Until then you can type, and Windows reads the answers.');

const { server, crew } = createTalkServer({ speech });
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `The crew is already running: ${url}` : e.message); process.exit(1); });
server.listen(port, '127.0.0.1', () => {
  console.log(`Crew window: ${url}  (Ctrl+C stops the crew)`);
  crew.run();
  if (!process.argv.includes('--no-window')) openWindow();
});
speech?.ready().then(() => console.log('Speech ready')).catch(e => console.error(`Speech did not start: ${e.message}`));

// Edge comes with Windows. Its own profile keeps the microphone permission,
// and the flags stop Windows from putting the window to sleep behind X-Plane.
function openWindow() {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(d => join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync);
  if (!edge) return console.log(`Open ${url} in your browser.`);
  spawn(edge, [`--app=${url}`, `--user-data-dir=${join(HOME, 'window')}`, '--window-size=560,900', '--no-first-run', '--disable-gpu', '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'], { detached: true, stdio: 'ignore' }).unref();
}
