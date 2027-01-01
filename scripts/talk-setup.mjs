#!/usr/bin/env node
// Installs speech for the talking crew, once: the engine into voice/ and two
// models (about 800 MB) into ~/.afk-crew/models. Changes nothing in X-Plane.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODELS_DIR, MODELS } from '../src/crew/voice/speech.js';

const FROM = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const FILES = [
  [MODELS.hear, 'asr-models', '32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775'],
  [MODELS.speak, 'tts-models', '912804855a04745fa77a30be545b3f9a5d15c4d66db00b88cbcd4921df605ac7'],
];
const run = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' && cmd === 'npm' }); if (r.status !== 0) throw new Error(`${cmd} failed`); };

console.log('Installing the speech engine...');
run('npm', ['ci', '--no-audit', '--no-fund'], join(dirname(fileURLToPath(import.meta.url)), '..', 'voice'));
mkdirSync(MODELS_DIR, { recursive: true });
for (const [name, group, sha] of FILES) {
  if (existsSync(join(MODELS_DIR, name, 'tokens.txt'))) { console.log(`${name}: already here`); continue; }
  const file = `${name}.tar.bz2`, path = join(MODELS_DIR, file);
  console.log(`Downloading ${name}...`);
  const r = await fetch(`${FROM}/${group}/${file}`);
  if (!r.ok) throw new Error(`Download failed: ${r.status}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(path));
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  if (hash.digest('hex') !== sha) { rmSync(path); throw new Error(`${name} is not the file we expected, so I deleted it.`); }
  try { run('tar', ['-xjf', file], MODELS_DIR); } catch (e) { rmSync(join(MODELS_DIR, name), { recursive: true, force: true }); throw e; }
  rmSync(path);
}
console.log('Speech is installed. Start the crew with  npm run talk');
