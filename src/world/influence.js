import { INFLUENCE } from './catalog.js';

// Influence ledger: one entry per (airport, airline).
export class InfluenceLedger {
  constructor() { this.rows = new Map(); }
  static id(airport, airlineId) { return `${airport}|${airlineId}`; }
  load(rows) { for (const r of rows) this.rows.set(r.id, r); }
  row(airport, airlineId) {
    const id = InfluenceLedger.id(airport, airlineId);
    if (!this.rows.has(id)) this.rows.set(id, { id, airport, airlineId, thisWeek: 0, lastWeek: 0, byPilot: {}, rankedLanding: false, rankedLastWeek: false });
    return this.rows.get(id);
  }
  // Returns the influence actually credited (after the per-pilot cap).
  credit(airport, airlineId, pilotId, amount, pilotRank) {
    const r = this.row(airport, airlineId);
    const used = r.byPilot[pilotId] || 0;
    const add = Math.max(0, Math.min(amount, INFLUENCE.capPerPilotPerWeek - used));
    r.byPilot[pilotId] = used + add;
    r.thisWeek += add;
    if (pilotRank >= INFLUENCE.holdRank) r.rankedLanding = true;
    return { row: r, added: add };
  }
  score(r) { return r.thisWeek + INFLUENCE.lastWeekWeight * r.lastWeek; }
  standings(airport) {
    return [...this.rows.values()].filter(r => r.airport === airport)
      .map(r => ({ airlineId: r.airlineId, score: Math.round(this.score(r)), thisWeek: r.thisWeek, lastWeek: r.lastWeek, eligible: this.eligible(r) }))
      .sort((a, b) => b.score - a.score);
  }
  eligible(r) { return this.score(r) >= INFLUENCE.minScoreToHold && (r.rankedLanding || r.rankedLastWeek); }
  holder(airport) {
    const top = this.standings(airport).find(s => s.eligible);
    return top ? top.airlineId : null;
  }
  airports() { return [...new Set([...this.rows.values()].map(r => r.airport))]; }
  // Weekly rollover. `weeks` > 1 means the server was off for a while.
  rollover(weeks = 1) {
    const changed = [];
    for (const r of this.rows.values()) {
      r.lastWeek = weeks === 1 ? r.thisWeek : 0;
      r.rankedLastWeek = weeks === 1 ? r.rankedLanding : false;
      r.thisWeek = 0; r.byPilot = {}; r.rankedLanding = false;
      changed.push(r);
    }
    for (const r of changed) if (!r.lastWeek && !r.thisWeek) this.rows.delete(r.id);
    return changed;
  }
}
