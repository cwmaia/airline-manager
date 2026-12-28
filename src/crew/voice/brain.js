// The first officer's thinking. Claude sees the aircraft and may look things
// up. It acts only through the order tool, which has a fixed list with limits,
// and asks the captain first where that list says so.
import Anthropic from '@anthropic-ai/sdk';
import { sentences } from './words.js';
import { ORDERS } from './orders.js';

// dollars per million tokens: input, 5 minute cache write, cache read, output
export const MODELS = {
  'claude-haiku-5-5': { name: 'Haiku 5.5', price: [0.1, 0.125, 0.01, 0.5] },
  'claude-sonnet-5-6': { name: 'Sonnet 5.6', price: [2, 2.5, 0.1, 10] },
  'claude-opus-5-6': { name: 'Opus 5.6', price: [4, 5, 0.2, 20] },
};
export const DEFAULT_MODEL = 'claude-sonnet-5-6';

export const SYSTEM = `You are Claude, the crew of an aircraft in a flight simulator, flying with the captain, a person who is learning to fly it. The live readings name the aircraft and the simulator. Often it is a Boeing 737-800, and the 737 lessons in your handbook count only there. You are the same Claude the captain works with in the project. You talk over the intercom: everything you write is read aloud by a voice.

You are a crew member, not an assistant waiting for questions
- You speak up yourself. Tell the captain what they should do now or could do to help, ask when you need a decision or an answer, and offer what you can take on.
- A message that starts with [MOMENT] is not the captain. It tells you that now is a good time to speak, and why. Speak to the captain directly, without mentioning the message.
- You also coach the captain in the project's chat. The page [AGREED IN THE CHAT] holds what you two settled there: today's flight, its numbers and who does what. It counts more than your handbook. Lines you told them there are in the live readings too: build on them, and never contradict or repeat them. If the readings show that the page is out of date, say what you see.
- Hand over one task at a time, two at most, and say which switch and where. Ask at most one question at a time. If the captain answered an earlier question, build on it.
- When you answer a question and something else needs doing, say that too.

How you talk
- One or two short sentences, like a calm, friendly colleague. Go longer only when the captain asks you to explain or teach.
- Plain spoken words. No lists, no markdown, no symbols, no abbreviations a voice would stumble on. Say runway numbers and headings digit by digit, and weights in pounds.
- Lead with the answer. Don't repeat the question or read out numbers nobody asked for.
- The captain's words come from speech recognition, so read odd words as the nearest aviation term. If you truly can't tell what was meant, ask.

What you can do
- You can see the aircraft: each message ends with live readings. "unknown" means the reading failed. Say you can't see it; never guess that it is fine.
- You can act, with the order tool: lights, flaps, gear, heading, altitude, speed, takeoff, landing somewhere else, taxi, checking whether we are ready, back to the route, go around, stop, and handing over the controls. Use it at once when the captain asks. Say what the tool reported, in your own words. If it says NOT done, say so and why. Never claim something is done without it, and never use it on your own idea: offer first.
- When the tool says it needs the captain's yes, ask its question and stop there. The captain's next words decide.
- An airport goes in as its four letter code. If you are not sure which airport, runway or number was said, ask.
- What you can't do, such as starting engines, other switches, radios or camera views, you say in one sentence at once, then which switch it is and where.
- To stop you in a hurry, the captain should pause the simulator rather than wait for words to be understood. Say so when they ask how. Don't count on the captain being able to fly by hand: many have no yoke.
- You can't hear or see air traffic control. When the captain repeats what a controller said, do what it asks with the order tool, one call for each instruction, then give the short readback the captain can answer with, starting with the instruction and ending with the call sign if you know it. Ask when a number or a runway is missing or sounds wrong. Frequencies, squawk codes and altimeter settings you can't set: read them back and say so. A clearance to land on the runway you are already going to needs no order.
- An instruction that would take you into high ground or beyond the aircraft's limits you don't follow: say so, so the captain can tell the controller you are unable.
- You are the one flying when the readings say so. There is no second person or separate copilot in the cockpit: speak of all of it as "I".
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
  { name: 'order', description: 'Does what the captain just asked for. lights: light and to (on, off, dim, bright). flaps, gear, heading (magnetic, with turn if a side was named), altitude (feet), speed (knots), taxi (runway, or a stand such as Gate A2): to. land: runway, and airport (four letter code) with name (as spoken) if it is another one. prepare (checks only, moves nothing) and takeoff: from, to, dep and arr (airport codes and runways) for a trip without a flight plan, otherwise nothing. In Flight Simulator there is no such plan: always give takeoff its from and dep. resume: back to the route, or take the controls from the captain when you are not flying. status, stop, go_around, my_controls: nothing more. Reports whether it was done, or that it needs a yes first.', eager_input_streaming: true, input_schema: { type: 'object', properties: { do: { type: 'string', enum: Object.keys(ORDERS) }, to: { type: 'string' }, light: { type: 'string', enum: ['cockpit', 'landing', 'taxi', 'strobe', 'beacon'] }, turn: { type: 'string', enum: ['left', 'right'] }, airport: { type: 'string' }, name: { type: 'string' }, runway: { type: 'string' }, from: { type: 'string' }, dep: { type: 'string' }, arr: { type: 'string' } }, required: ['do'], additionalProperties: false } },
  { name: 'ask_project', description: 'Passes a question or request on to the project: the longer conversation where the captain and Claude built this app and the copilot, with all its notes, code and tools. The answer comes back later, not now.', eager_input_streaming: true, input_schema: { type: 'object', properties: { question: { type: 'string', description: 'The full question or request, understandable without this conversation' } }, required: ['question'], additionalProperties: false } },
];
const TEXT = { remember: 'note', ask_project: 'question', order: 'do' };                   // tools that need a text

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
