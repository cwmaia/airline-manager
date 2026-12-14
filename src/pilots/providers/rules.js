// Deterministic fallback. Always available, costs nothing.
const LINES = {
  steady: o => `Departing for ${o.to}, ${o.km} km. Weather looks fine.`,
  hotshot: o => (o.km < 200 ? `Quick hop to ${o.to}. Watch me grease it.` : `${o.to}, here I come. Shortest turnaround in the fleet.`),
  chatty: o => `Off to ${o.to}! ${o.jobs[0] ? `Got ${o.jobs[0].tag} on board` : 'Flying empty, more legroom for me'}. Talk soon!`,
  penny: o => `${o.to}: $${o.profit.toLocaleString('en-US')} margin. Fuel's still a robbery.`,
  wanderer: o => (o.newAirport ? `Never been to ${o.to}. Can't wait.` : `Back to ${o.to}, fine by me.`),
  grump: o => (o.newAirport ? `${o.to}. Never heard of it. Fine.` : `${o.to}. Again. Fine.`),
};

export function scoreOption(o, pilot) {
  let s = o.profitPerHour;
  if (o.ferry) s = -1e9 + (o.target ? 1 : 0); // ferry only when nothing pays
  const f = pilot.focus;
  if (f === 'pax') s *= 1 + o.pax / 10;
  if (f === 'cargo') s *= 1 + o.kg / 1000;
  if (f === 'influence') s = o.revenue * (o.target ? 3 : 1) + (o.ferry && o.target ? -1e8 : 0);
  if (f === 'explore') s *= o.newAirport ? 2.5 : 1;
  if (pilot.personality === 'wanderer' && o.newAirport) s *= 1.3;
  if (pilot.personality === 'hotshot' && o.km < 200) s *= 1.15;
  if (pilot.personality === 'penny') s = o.ferry ? s : o.profit;
  // Drift home a little: penalise ending far from the hub.
  s -= o.kmFromHubAfter * 0.2;
  return s;
}

export const rulesProvider = {
  name: 'rules',
  async available() { return { ok: true }; },
  async decide({ pilot, options }) {
    let best = options[0], bestScore = -Infinity;
    for (const o of options) {
      const s = scoreOption(o, pilot);
      if (s > bestScore) { best = o; bestScore = s; }
    }
    return { choice: best.index, radio: (LINES[pilot.personality] || LINES.steady)(best) };
  },
};
