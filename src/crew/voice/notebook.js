// The notebook the app shares with the project: a private git repository with
// the captain's handbook, the logbook and the project's answers. Questions go
// out as a message to the project's cloud session, answers come back as files.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SESSION = /^(?:https:\/\/claude\.ai\/code\/)?((?:session|cse)_[A-Za-z0-9]{10,60})$/;
export const sessionId = v => String(v ?? '').trim().match(SESSION)?.[1] ?? null;

// Runs a program without a shell and without the crew's API key, so Claude Code uses its own login.
export function run(cmd, args, { cwd, input = '', timeout = 60_000 } = {}) {
  const { ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ...env } = process.env;
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout, windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.stdin.on('error', () => {});
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`${cmd} ${args[0]}: ${(err || out).trim().slice(0, 300) || `stopped (${code})`}`))));
    p.stdin.end(input);
  });
}

export class Notebook {
  constructor(dir, { exec = run } = {}) { this.dir = dir; this.exec = exec; this.waiting = new Map(); this.busy = Promise.resolve(); }
  get linked() { return existsSync(join(this.dir, '.git')); }
  #git(...args) { return this.exec('git', args, { cwd: this.dir }); }

  // Brings both sides up to date, one sync at a time. The app only writes the logbook, so the two never edit the same file.
  sync() {
    const now = this.busy.then(() => this.#sync());
    this.busy = now.catch(() => {});
    return now;
  }
  async #sync() {
    if (!this.linked) return false;
    if (existsSync(join(this.dir, 'logbook.jsonl'))) {
      await this.#git('add', '--', 'logbook.jsonl');
      if ((await this.#git('status', '--porcelain', '--', 'logbook.jsonl')).trim()) await this.#git('-c', 'user.name=Crew app', '-c', 'user.email=crew@localhost', 'commit', '-m', 'Logbook', '--', 'logbook.jsonl');
    }
    await this.#git('-c', 'user.name=Crew app', '-c', 'user.email=crew@localhost', 'pull', '--rebase', '--quiet');
    if ((await this.#git('rev-list', '--count', '@{u}..HEAD')).trim() !== '0') await this.#git('push', '--quiet');
    return true;
  }

  // Sends a question into the project. The answer arrives later through answers().
  async ask(session, question, state, now = Date.now()) {
    const to = sessionId(session);
    if (!to) throw new Error('The project link is not set up');
    if (!this.linked) throw new Error('The shared notebook is not set up');
    const id = randomUUID().slice(0, 8);
    const message = `[Crew app, question ${id}] The captain asked this aloud in the cockpit, through speech recognition:\n${question}\n\nLive readings when it was asked:\n${state}\n\nWrite the answer to answers/${id}.md in the crew-notes repository and push it. The app reads that file aloud, so keep it to a few plain spoken sentences.`;
    await this.exec('claude', ['-p', '--cloud', to, '--output-format', 'json'], { input: message });
    this.waiting.set(id, { question, at: now });
    return id;
  }

  // Answers that have arrived since the last look.
  answers() {
    const out = [];
    for (const [id, q] of this.waiting) {
      let text; try { text = readFileSync(join(this.dir, 'answers', `${id}.md`), 'utf8').trim(); } catch { continue; }
      if (!text) continue;
      this.waiting.delete(id);
      out.push({ id, question: q.question, text: text.slice(0, 4000) });
    }
    return out;
  }
  overdue(ms, now = Date.now()) { return [...this.waiting].filter(([, q]) => !q.told && now - q.at > ms).map(([, q]) => { q.told = true; return q; }); }
}
