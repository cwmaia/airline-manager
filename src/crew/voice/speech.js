// Hearing and speaking, on this PC's processor (no graphics memory).
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { speakable } from './words.js';

const VOICE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'voice');
export const MODELS_DIR = process.env.CREW_MODELS || join(homedir(), '.afk-crew', 'models');
export const MODELS = { hear: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8', speak: 'kokoro-en-v0_19' };
// Kokoro's English voices, by number
export const VOICES = { michael: 6, adam: 5, george: 9, lewis: 10, bella: 1, sarah: 3, emma: 7, isabella: 8 };

class Engine {
  constructor(role, threads) {
    this.jobs = new Map(); this.next = 1;
    this.w = new Worker(join(VOICE_DIR, 'worker.cjs'), { workerData: { role, threads, dir: join(MODELS_DIR, MODELS[role]) } });
    this.ready = new Promise((resolve, reject) => {
      this.w.on('message', m => {
        if (m.ready) return resolve();
        const j = this.jobs.get(m.id); this.jobs.delete(m.id);
        if (m.error) j.reject(new Error(m.error)); else j.resolve(m);
      });
      const fail = e => { reject(e); for (const j of this.jobs.values()) j.reject(e); this.jobs.clear(); };
      this.w.on('error', fail);
      this.w.on('exit', code => fail(new Error(`The speech engine stopped (${code})`)));
    });
    this.ready.catch(() => {});
  }
  async run(job, transfer = []) {
    await this.ready;
    const id = this.next++;
    return new Promise((resolve, reject) => { this.jobs.set(id, { resolve, reject }); this.w.postMessage({ id, ...job }, transfer); });
  }
}

export const speechInstalled = () => existsSync(join(VOICE_DIR, 'node_modules', 'sherpa-onnx-node')) && Object.values(MODELS).every(m => existsSync(join(MODELS_DIR, m, 'tokens.txt')));

export class Speech {
  // measured on the PC it runs on: 8 threads speak 30% sooner than 4, 12 add nothing
  constructor({ threads = 8 } = {}) { this.hearing = new Engine('hear', Math.min(threads, 4)); this.speaking = new Engine('speak', threads); this.cache = new Map(); }
  ready() { return Promise.all([this.hearing.ready, this.speaking.ready]); }

  // pcm: 16 kHz mono, 16 bit. words: names and terms to expect
  async hear(pcm, words = []) {
    const samples = new Float32Array(Math.floor(pcm.length / 2));
    for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
    return (await this.hearing.run({ samples, words }, [samples.buffer])).text;
  }

  // keep: remember the sound, for callouts that must play at once
  async speak(text, { voice = 'michael', speed = 1.05, keep = false } = {}) {
    const key = `${voice}|${speed}|${text}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const { samples, rate } = await this.speaking.run({ text: speakable(text), voice: VOICES[voice] ?? VOICES.michael, speed });
    const pcm = Buffer.alloc(samples.length * 2);
    for (let i = 0; i < samples.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
    const out = { rate, pcm: pcm.toString('base64') };
    if (keep) this.cache.set(key, out);
    return out;
  }
}
