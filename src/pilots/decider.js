// Provider layer: routes each pilot decision to the chosen AI provider, with
// a call budget, a concurrency cap, a cool-down after failures, and the
// rule-based provider as the fallback for anything that goes wrong.
import { anthropicProvider } from './providers/anthropic.js';
import { ollamaProvider } from './providers/ollama.js';
import { claudeCodeProvider } from './providers/claude-code.js';
import { rulesProvider } from './providers/rules.js';

export class Decider {
  constructor(aiConfig) {
    this.cfg = aiConfig;
    this.providers = { anthropic: anthropicProvider(aiConfig), 'claude-code': claudeCodeProvider(aiConfig), ollama: ollamaProvider(aiConfig), rules: rulesProvider };
    this.active = aiConfig.provider in this.providers ? aiConfig.provider : 'rules';
    this.inFlight = 0;
    this.calls = []; // timestamps of LLM calls in the last hour
    this.coolUntil = 0;
    this.stats = { llm: 0, fallback: 0, lastError: null, lastErrorAt: null };
  }
  setProvider(name) {
    if (!(name in this.providers)) throw new Error(`unknown provider ${name}`);
    this.active = name;
    this.coolUntil = 0;
    this.stats.lastError = null;
  }
  async status() {
    const p = this.providers[this.active];
    const avail = await p.available();
    return {
      provider: this.active, model: p.model || null, ...avail,
      coolingDown: Date.now() < this.coolUntil,
      callsLastHour: this.#recent(), maxCallsPerHour: this.cfg.maxCallsPerHour, ...this.stats,
    };
  }
  #recent() {
    const cut = Date.now() - 3_600_000;
    this.calls = this.calls.filter(t => t > cut);
    return this.calls.length;
  }
  // `forceRules` is used for rival airlines and for retries.
  async decide(ctx, { forceRules = false } = {}) {
    const name = forceRules ? 'rules' : this.active;
    const canUseLlm = name !== 'rules' && Date.now() >= this.coolUntil &&
      this.inFlight < this.cfg.maxConcurrent && this.#recent() < this.cfg.maxCallsPerHour;
    if (canUseLlm) {
      const p = this.providers[name];
      this.inFlight++;
      this.calls.push(Date.now());
      try {
        const d = await p.decide(ctx);
        this.stats.llm++;
        return { ...d, provider: name };
      } catch (e) {
        this.stats.lastError = e.message.slice(0, 300);
        this.stats.lastErrorAt = new Date().toISOString();
        // Back off: long after auth problems, short after anything else.
        this.coolUntil = Date.now() + (p.isAuthError(e) ? 10 * 60_000 : 60_000);
      } finally {
        this.inFlight--;
      }
    }
    if (name !== 'rules') this.stats.fallback++;
    return { ...(await rulesProvider.decide(ctx)), provider: 'rules' };
  }
}
