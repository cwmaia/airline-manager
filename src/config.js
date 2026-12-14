import { readFileSync, existsSync } from 'node:fs';

// Minimal .env loader so the server runs with zero extra dependencies.
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(env.PORT, 8080),
  dbPath: env.DB_PATH || './game.db',
  timeScale: num(env.TIME_SCALE, 1),
  tickMs: num(env.TICK_MS, 2000),
  ai: {
    provider: env.AI_PROVIDER || 'anthropic',
    anthropicModel: env.ANTHROPIC_MODEL || 'claude-opus-5-5',
    anthropicEffort: env.ANTHROPIC_EFFORT || 'low',
    anthropicFallbacks: env.ANTHROPIC_FALLBACKS || 'default',
    claudeCodeBin: env.CLAUDE_CODE_BIN || 'claude',
    claudeCodeModel: env.CLAUDE_CODE_MODEL || '',
    claudeCodeEffort: env.CLAUDE_CODE_EFFORT || 'low',
    ollamaUrl: env.OLLAMA_URL || 'http://localhost:11434',
    ollamaModel: env.OLLAMA_MODEL || 'llama3.2',
    timeoutMs: num(env.AI_TIMEOUT_MS, 25000),
    maxCallsPerHour: num(env.AI_MAX_CALLS_PER_HOUR, 120),
    maxConcurrent: num(env.AI_MAX_CONCURRENT, 2),
  },
};
