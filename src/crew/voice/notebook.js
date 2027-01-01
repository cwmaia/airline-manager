// The notebook the app shares with the project: a private git repository with
// the captain's handbook, the logbook and the project's answers. Questions go
// out as a message to the project's cloud session, answers come back as files.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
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

const OURS = ['logbook.jsonl', 'conversation.jsonl'];             // the only files this app writes

export class Notebook {
  constructor(dir, { exec = run } = {}) { this.dir = dir; this.exec = exec; this.waiting = new Map(); this.busy = Promise.resolve(); this.told = new Set(this.#messages()); }
  get linked() { return existsSync(join(this.dir, '.git')); }
  #git(...args) { return this.exec('git', args, { cwd: this.dir }); }

  // Brings both sides up to date, one sync at a time. The app only writes the logbook and the conversation, so the two never edit the same file.
  sync() {
    const now = this.busy.then(() => this.#sync());
    this.busy = now.catch(() => {});
    return now;
  }
  async #sync() {
    if (!this.linked) return false;
    // a line written while git works stops the pull: write that one down too and go again
    for (let i = 0; ; i++) try { await this.#commitAndPull(); break; } catch (e) { if (i === 2 || !/unstaged changes/i.test(e.message)) throw e; }
    if ((await this.#git('rev-list', '--count', '@{u}..HEAD')).trim() !== '0') await this.#git('push', '--quiet');
    return true;
  }
  async #commitAndPull() {
    const files = OURS.filter(f => existsSync(join(this.dir, f)));
    if (files.length) {
      await this.#git('add', '--', ...files);
      if ((await this.#git('status', '--porcelain', '--', ...files)).trim()) await this.#git('-c', 'user.name=Crew app', '-c', 'user.email=crew@localhost', 'commit', '-m', 'Cockpit notes', '--', ...files);
    }
    await this.#git('-c', 'user.name=Crew app', '-c', 'user.email=crew@localhost', 'pull', '--rebase', '--quiet');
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

  // What was said in the cockpit, so the project knows it and the captain never has to repeat it.
  record(who, text, now = Date.now()) { if (this.linked) appendFileSync(join(this.dir, 'conversation.jsonl'), `${JSON.stringify({ t: now, who, text })}\n`); }

  // What the chat and the captain agreed on for right now: the flight, its numbers, who does what.
  now() { try { return readFileSync(join(this.dir, 'now.md'), 'utf8').trim().slice(0, 6000); } catch { return ''; } }

  // What the project wants to tell the captain: one file in say/ per message, spoken once.
  #messages() { try { return readdirSync(join(this.dir, 'say')).filter(f => f.endsWith('.md')).sort(); } catch { return []; } }
  messages() {
    const out = [];
    for (const f of this.#messages()) if (!this.told.has(f)) { const text = readFileSync(join(this.dir, 'say', f), 'utf8').trim(); this.told.add(f); if (text) out.push(text.slice(0, 2000)); }
    return out;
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
