// Uses the Claude Code CLI installed on this machine (`claude -p`), so pilot
// decisions run on your own Claude subscription login (Pro/Max) instead of an
// API key. Meant for personal testing on your own computer: Anthropic's terms
// allow ordinary individual use of the unmodified CLI with your own login, but
// not routing other people's requests through it. Use the `anthropic` provider
// (API key) for anything other players touch.
import { spawn, execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DECISION_SCHEMA, SYSTEM_PROMPT, decisionPrompt, parseDecision } from '../prompt.js';

// An empty working folder, so the CLI picks up no project CLAUDE.md, hooks or MCP config.
const WORKDIR = join(tmpdir(), 'airline-manager-pilot');

function childEnv() {
  const env = { ...process.env };
  // With an API key in the environment the CLI would bill the key instead of the login.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

export function claudeCodeProvider(cfg) {
  const bin = cfg.claudeCodeBin || 'claude';
  let version = null;
  return {
    name: 'claude-code',
    get model() { return cfg.claudeCodeModel || 'CLI default'; },
    async available() {
      if (!version) {
        version = await new Promise(resolve => execFile(bin, ['--version'], { timeout: 10_000 }, (err, out) => resolve(err ? null : out.trim())));
      }
      return version ? { ok: true, cli: version } : { ok: false, reason: `Claude Code CLI not found (${bin}). Install it and run \`claude\` once to sign in.` };
    },
    decide(ctx) {
      mkdirSync(WORKDIR, { recursive: true });
      const args = [
        '-p', '--output-format', 'json',
        '--json-schema', JSON.stringify(DECISION_SCHEMA),
        '--system-prompt', SYSTEM_PROMPT,
        '--tools', '', '--strict-mcp-config', '--disable-slash-commands',
        '--no-session-persistence', '--max-turns', '3',
      ];
      if (cfg.claudeCodeModel) args.push('--model', cfg.claudeCodeModel);
      if (cfg.claudeCodeEffort) args.push('--effort', cfg.claudeCodeEffort);
      return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { cwd: WORKDIR, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '', err = '';
        const timer = setTimeout(() => { child.kill('SIGINT'); reject(new Error('claude -p timed out')); }, Math.max(cfg.timeoutMs, 60_000));
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { err += d; });
        child.on('error', e => { clearTimeout(timer); reject(e); });
        child.on('close', code => {
          clearTimeout(timer);
          let res;
          try { res = JSON.parse(out); } catch { return reject(new Error(`claude -p exited ${code}: ${(err || out).trim().slice(0, 200)}`)); }
          if (res.is_error || code !== 0) return reject(new Error(`claude -p: ${String(res.result || res.subtype || err).slice(0, 200)}`));
          try {
            resolve(res.structured_output ? parseDecision(JSON.stringify(res.structured_output), ctx.options) : parseDecision(res.result, ctx.options));
          } catch (e) { reject(e); }
        });
        child.stdin.end(decisionPrompt(ctx));
      });
    },
    isAuthError: e => /logged in|log ?in|auth|credential|not signed/i.test(e?.message || ''),
  };
}
