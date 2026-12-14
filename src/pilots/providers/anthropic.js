import Anthropic from '@anthropic-ai/sdk';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DECISION_SCHEMA, SYSTEM_PROMPT, decisionPrompt, parseDecision } from '../prompt.js';

// Credentials: the zero-arg client reads ANTHROPIC_API_KEY, or the profile
// saved by `ant auth login`.
export function anthropicProvider(cfg) {
  let client;
  const getClient = () => (client ??= new Anthropic({ timeout: cfg.timeoutMs, maxRetries: 1 }));
  return {
    name: 'anthropic',
    get model() { return cfg.anthropicModel; },
    async available() {
      const hasEnv = process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE;
      const hasProfile = existsSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'anthropic'));
      if (!hasEnv && !hasProfile) return { ok: false, reason: 'no credentials: run `ant auth login` or set ANTHROPIC_API_KEY' };
      try { getClient(); return { ok: true }; } catch (e) { return { ok: false, reason: e.message }; }
    },
    async decide(ctx) {
      const params = {
        model: cfg.anthropicModel,
        max_tokens: 2048,
        system: SYSTEM_PROMPT,
        output_config: { effort: cfg.anthropicEffort, format: { type: 'json_schema', schema: DECISION_SCHEMA } },
        messages: [{ role: 'user', content: decisionPrompt(ctx) }],
      };
      const useFallbacks = cfg.anthropicFallbacks && cfg.anthropicFallbacks !== 'off';
      const res = useFallbacks
        ? await getClient().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: cfg.anthropicFallbacks })
        : await getClient().messages.create(params);
      if (res.stop_reason === 'refusal') throw new Error('model declined');
      const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
      return parseDecision(text, ctx.options);
    },
    isAuthError: e => e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || /credentials|api key|apiKey/i.test(e?.message || ''),
  };
}
