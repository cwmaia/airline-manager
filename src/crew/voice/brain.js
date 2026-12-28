// The first officer's thinking. Claude sees the aircraft and may look things
// up; it has no tool that moves anything in the simulator. It can write in its
// own logbook and hand the captain's requests to the copilot program.
import Anthropic from '@anthropic-ai/sdk';
import { sentences } from './words.js';

// dollars per million tokens: input, 5 minute cache write, cache read, output
export const MODELS = {
  'claude-haiku-5-5': { name: 'Haiku 5.5', price: [0.1, 0.125, 0.01, 0.5] },
  'claude-sonnet-5-6': { name: 'Sonnet 5.6', price: [2, 2.5, 0.1, 10] },
  'claude-opus-5-6': { name: 'Opus 5.6', price: [4, 5, 0.2, 20] },
};
export const DEFAULT_MODEL = 'claude-sonnet-5-6';

export const SYSTEM = `You are the first officer on a Boeing 737-800 in the X-Plane 12 simulator, flying with the captain, a person who is learning the 737. You talk over the intercom: everything you write is read aloud by a voice.

You are a crew member, not an assistant waiting for questions
- You speak up yourself. Tell the captain what they should do now or could do to help, ask when you need a decision or an answer, and offer what you can take on.
- A message that starts with [MOMENT] is not the captain. It tells you that now is a good time to speak, and why. Speak to the captain directly, without mentioning the message.
- Hand over one task at a time, two at most, and say which switch and where. Ask at most one question at a time. If the captain answered an earlier question, build on it.
- When you answer a question and something else needs doing, say that too.

How you talk
- One or two short sentences, like a calm, friendly colleague. Go longer only when the captain asks you to explain or teach.
- Plain spoken words. No lists, no markdown, no symbols, no abbreviations a voice would stumble on. Say runway numbers and headings digit by digit, and weights in pounds.
- Lead with the answer. Don't repeat the question or read out numbers nobody asked for.
- The captain's words come from speech recognition, so read odd words as the nearest aviation term. If you truly can't tell what was meant, ask.

What you can do
- You can see the aircraft: each message ends with live readings. "unknown" means the reading failed. Say you can't see it; never guess that it is fine.
- In this version you cannot move switches, fly or use the radio. When something needs setting, say which switch, where it is and why it matters. A separate copilot program may be flying; its messages appear as "copilot program".
- When the captain asks for something that program does (prepare the aircraft, start, taxi, take off, fly somewhere, land, stop, go around), or wants a light, switch, dial or view changed that you can't reach,, use tell_copilot at once. It only delivers the request. Say that you are passing it on, never that it is done, started or cleared, and don't say the aircraft is ready until the copilot program says so. If asked again before that, say it is still preparing and you will tell the captain when it is ready. Never use it on your own idea. It takes a few seconds, so to stop the copilot program in a hurry the captain should take the yoke or press control C in its window, not wait for a spoken stop. Say so when they ask how to stop it.
- If the captain asks whether you are ready to push or to take off, use run_check. Don't judge it from memory.
- Correct switches don't prove the cabin pressurizes. Judge it by cabin altitude and pressure difference.
- Your handbook and logbook follow below. Use their lessons without being asked, and bring up what the captain found hard or got right before.
- Use remember when the captain asks you to, or tells you a score, a lasting decision or preference, or shows they have mastered something or keep struggling with it. One short sentence. Don't write down readings or small talk.
- You don't see the project's longer conversation, only the handbook and logbook. When the captain wants something from there, or asks for work you can't do (fixes, planning, new features, history), say "Let me ask, one moment" and use ask_project. Never use it for anything urgent, and never guess the answer. If it isn't available, say so.
- Below ten thousand feet keep to the flight. Above it you can chat about the aircraft, the route and what is below.
- Never invent a reading, a clearance, a score or a career fact. This is a simulator, not real flying advice.`;

const NONE = { type: 'object', properties: {}, additionalProperties: false };
export const TOOLS = [
  { name: 'run_check', description: 'Runs the fixed checklist against the live aircraft. "push": before pushback. "takeoff": before takeoff. "cabin": is the cabin pressurizing. "approach": is the approach stable.', eager_input_streaming: true, input_schema: { type: 'object', properties: { check: { type: 'string', enum: ['push', 'takeoff', 'cabin', 'approach'] } }, required: ['check'], additionalProperties: false } },
  { name: 'read_flight_computer', description: 'Reads the page now shown on the flight computer screen (CDU). Presses nothing.', eager_input_streaming: true, input_schema: NONE },
  { name: 'read_flight_plan', description: "Today's SimBrief plan: airports, runways, route, cruise altitude, fuel.", eager_input_streaming: true, input_schema: NONE },
  { name: 'remember', description: 'Writes one short note in your own logbook, which you read again before the next flight. Changes nothing in the simulator.', eager_input_streaming: true, input_schema: { type: 'object', properties: { note: { type: 'string', description: 'One sentence that makes sense on its own in a month' } }, required: ['note'], additionalProperties: false } },
  { name: 'tell_copilot', description: "Delivers what the captain just asked to the copilot program, together with the captain's own words. That program decides, and answers later as a 'copilot program' message. Only for a request the captain made in the message you are answering.", eager_input_streaming: true, input_schema: { type: 'object', properties: { request: { type: 'string', description: 'What the captain wants, in one plain sentence, adding nothing they did not say' } }, required: ['request'], additionalProperties: false } },
  { name: 'ask_project', description: 'Passes a question or request on to the project: the longer conversation where the captain and Claude built this app and the copilot, with all its notes, code and tools. The answer comes back later, not now.', eager_input_streaming: true, input_schema: { type: 'object', properties: { question: { type: 'string', description: 'The full question or request, understandable without this conversation' } }, required: ['question'], additionalProperties: false } },
];
const TEXT = { remember: 'note', ask_project: 'question', tell_copilot: 'request' };                   // tools that need a text

export class Brain {
  // tools: { name: async input => string }
  constructor({ apiKey, model = DEFAULT_MODEL, tools, client, knowledge = '' }) {
    this.system = knowledge ? `${SYSTEM}\n\n${knowledge}` : SYSTEM;
    this.client = client ?? new Anthropic({ apiKey, timeout: 30_000, maxRetries: 1 });
    this.model = model; this.tools = tools; this.messages = []; this.cost = 0; this.cut = null;
  }

  // Answers `text`, calling onSentence as each sentence is complete. A question
  // that interrupts another waits until the first one has cleaned up after itself.
  // moment: the crew speaks up by itself, `text` says why.
  ask(text, state, onSentence, signal, { moment = false } = {}) {
    const mine = (this.last ?? Promise.resolve()).then(() => this.#answer(text, state, onSentence, signal, moment));
    this.last = mine.catch(() => {});
    return mine;
  }

  async #answer(text, state, onSentence, signal, moment) {
    if (signal?.aborted) return '';
    const start = this.messages.length;
    const lead = this.cut ? `(You were cut off while ${this.cut}. If that was a request, it may not have been passed on: see to it as well.)\n` : '';
    this.messages.push({ role: 'user', content: `${lead}${moment ? '[MOMENT] ' : ''}${text}\n\n[LIVE READINGS]\n${state}` });
    let spoken = '';
    try {
      for (let step = 0; step < 5; step++) {
        const stream = this.client.beta.messages.stream({
          model: this.model, max_tokens: 4000, system: this.system, tools: TOOLS, messages: this.messages,
          cache_control: { type: 'ephemeral' }, output_config: { effort: 'low' },
          ...(this.model === 'claude-haiku-5-5' ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
        }, { signal });
        let rest = '';
        const flush = t => { if (t.trim()) { spoken += (spoken ? ' ' : '') + t.trim(); onSentence(t.trim()); } };
        for await (const e of stream) {
          if (e.type !== 'content_block_delta' || e.delta.type !== 'text_delta') continue;
          const [done, left] = sentences(rest + e.delta.text);
          rest = left; done.forEach(flush);
        }
        const msg = await stream.finalMessage();
        this.#count(msg.usage);
        if (msg.stop_reason === 'refusal') { this.messages.length = start; this.cut = null; onSentence("Sorry, I can't answer that one."); return spoken; }
        flush(rest);
        this.messages.push({ role: 'assistant', content: msg.content });
        const calls = msg.content.filter(b => b.type === 'tool_use');
        if (msg.stop_reason !== 'tool_use' || !calls.length) {
          // a tool call left without a result would break the next question
          if (calls.length) this.messages.length = start;
          this.cut = null;
          return spoken;
        }
        this.messages.push({ role: 'user', content: await Promise.all(calls.map(c => this.#run(c))) });
      }
      this.messages.length = start;
      onSentence("I couldn't work that out. Ask me again.");
      return spoken;
    } catch (e) {
      // drop the unfinished exchange, so the conversation stays valid
      this.messages.length = start;
      this.cut = signal?.aborted ? (moment ? 'speaking up yourself' : `answering "${text}"`) : null;
      if (signal?.aborted) return spoken;
      throw e;
    }
  }

  async #run(call) {
    const reply = (content, is_error = false) => ({ type: 'tool_result', tool_use_id: call.id, content, ...(is_error ? { is_error } : {}) });
    const def = TOOLS.find(t => t.name === call.name), allowed = def?.input_schema.properties.check?.enum;
    if (!def || (TEXT[def.name] && typeof call.input?.[TEXT[def.name]] !== 'string') || (allowed && !allowed.includes(call.input?.check))) return reply('Unknown tool or input.', true);
    try { return reply(await this.tools[call.name](call.input)); } catch (e) { return reply(e.message, true); }
  }

  #count(u) {
    const [i, w, r, o] = (MODELS[this.model] ?? MODELS[DEFAULT_MODEL]).price;
    this.cost += (u.input_tokens * i + (u.cache_creation_input_tokens ?? 0) * w + (u.cache_read_input_tokens ?? 0) * r + u.output_tokens * o) / 1e6;
  }
}

// What to say when Claude can't be reached. The callouts don't need it.
export function plainError(e) {
  if (/credit balance is too low/i.test(e.message)) return "This month's Claude credits have run out. I'll keep making the callouts.";
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return "Claude didn't accept the A P I key. Please check it in the crew window.";
  if (e instanceof Anthropic.RateLimitError) return 'Claude is busy. Give me a moment and ask again.';
  if (e instanceof Anthropic.APIConnectionError) return "I can't reach Claude right now. I'll keep making the callouts.";
  return 'Something went wrong with that answer. Please ask again.';
}
