import { FOCUSES, PERSONALITIES, RANKS } from '../world/catalog.js';

export const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    choice: { type: 'integer', description: 'index of the chosen option' },
    radio: { type: 'string', description: 'one short in-character radio call to the crew room, under 140 characters' },
  },
  required: ['choice', 'radio'],
  additionalProperties: false,
};

export const SYSTEM_PROMPT = `You are an AI pilot in an airline management game. Each turn the server gives you a short menu of legal flights from your current airport. Pick exactly one by its index, in line with the focus your airline set for you and your personality. Then write one short radio call for the crew chat, in character, under 140 characters, no hashtags or emoji. Reply with JSON only: {"choice": <index>, "radio": "<text>"}.`;

export function decisionPrompt({ pilot, airline, aircraftName, location, options }) {
  const p = PERSONALITIES.find(x => x.id === pilot.personality);
  const lines = options.map(o => {
    const load = o.ferry ? 'empty repositioning leg' : o.jobs.map(j => `${j.kind === 'pax' ? `${j.amount} pax` : `${j.amount} kg`} (${j.tag})`).join(', ');
    const flags = [o.target && 'airline target airport', o.newAirport && 'never served before', o.ferry && 'ferry'].filter(Boolean).join(', ');
    return `[${o.index}] to ${o.to} (${o.destName}), ${o.km} km, ${o.hours} h. Load: ${load}. Revenue $${o.revenue}, costs $${o.cost}, profit $${o.profit} ($${o.profitPerHour}/h). Ends ${o.kmFromHubAfter} km from hub.${flags ? ` Note: ${flags}.` : ''}`;
  });
  return `You are ${pilot.name}, ${RANKS[pilot.rankId].name} at ${airline.name}, flying a ${aircraftName}.
Personality: ${p?.label} (${p?.voice}).
Focus set by the airline: ${pilot.focus} (${FOCUSES[pilot.focus]}).
Airline hub: ${airline.hub}. Target airports: ${(airline.focusAirports || []).join(', ') || 'none'}.
You are at ${location}. Hours on duty: ${pilot.dutyHours.toFixed(1)}.

Options:
${lines.join('\n')}`;
}

export function parseDecision(text, options) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON in reply');
  const d = JSON.parse(m[0]);
  const choice = Number(d.choice);
  if (!Number.isInteger(choice) || !options.some(o => o.index === choice)) throw new Error(`invalid choice ${d.choice}`);
  return { choice, radio: String(d.radio || '').slice(0, 160) };
}
