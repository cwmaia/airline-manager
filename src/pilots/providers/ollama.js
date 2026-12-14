import { DECISION_SCHEMA, SYSTEM_PROMPT, decisionPrompt, parseDecision } from '../prompt.js';

// Free local models through Ollama (https://ollama.com). Run `ollama pull llama3.2` first.
export function ollamaProvider(cfg) {
  const url = p => cfg.ollamaUrl.replace(/\/$/, '') + p;
  return {
    name: 'ollama',
    get model() { return cfg.ollamaModel; },
    async available() {
      try {
        const r = await fetch(url('/api/tags'), { signal: AbortSignal.timeout(3000) });
        if (!r.ok) return { ok: false, reason: `Ollama answered ${r.status}` };
        const { models = [] } = await r.json();
        const has = models.some(m => m.name === cfg.ollamaModel || m.name.startsWith(cfg.ollamaModel + ':'));
        return has ? { ok: true } : { ok: false, reason: `model ${cfg.ollamaModel} not pulled (ollama pull ${cfg.ollamaModel})` };
      } catch (e) {
        return { ok: false, reason: `Ollama not reachable at ${cfg.ollamaUrl}` };
      }
    },
    async decide(ctx) {
      const r = await fetch(url('/api/chat'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(cfg.timeoutMs),
        body: JSON.stringify({
          model: cfg.ollamaModel,
          stream: false,
          format: DECISION_SCHEMA,
          options: { temperature: 0.7 },
          messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: decisionPrompt(ctx) }],
        }),
      });
      if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const data = await r.json();
      return parseDecision(data.message?.content || '', ctx.options);
    },
    isAuthError: () => false,
  };
}
