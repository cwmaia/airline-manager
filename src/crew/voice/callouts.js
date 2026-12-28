// Callouts by fixed rules. They never wait for Claude or the internet.
// feed(state) is called several times a second and returns what to say now.
import { cabinCheck, stableCheck, CENTRE_FUEL_KG } from './checks.js';

const URGENT = 2, NORMAL = 1;

export class Callouts {
  constructor({ takeoff = true } = {}) { this.takeoff = takeoff; this.reset(); }
  reset() { this.prev = null; this.said = new Set(); this.phase = null; this.badCabin = 0; this.nextCabin = 0; this.centre = null; }

  feed(s, plan) {
    const p = this.prev, out = [];
    if (s.paused || s.simTime === undefined || s.onGround === undefined) return out;
    // a new flight, a restored one or a jump: start watching afresh
    if (p && (s.simTime < p.simTime || Math.abs(s.altFt - p.altFt) > 3000)) { this.reset(); this.prev = s; return out; }
    if (!p || s.simTime === p.simTime) { this.prev ??= s; return out; }
    this.prev = s;
    const say = (id, text, priority = NORMAL) => { if (!this.said.has(id)) { this.said.add(id); out.push({ id, text, priority }); } };
    const up = (k, v) => v !== undefined && p[k] < v && s[k] >= v, down = (k, v) => p[k] > v && s[k] <= v;
    const field = plan?.waypoints?.[0]?.elev ?? 0;

    if (s.onGround) {
      this.centre = null;
      if (!p.onGround) { this.said.clear(); this.airborne = false; }          // landed: ready for the next takeoff
      const rolling = s.n1?.every(n => n > 70);
      if (rolling && this.takeoff) {
        const calls = [];
        if (up('iasKt', 80)) calls.push(['eighty', 'Eighty knots']);
        if (up('iasKt', s.v1)) calls.push(['v1', 'V 1']);
        if (up('iasKt', s.vr)) calls.push(['rotate', 'Rotate']);
        // after a freeze several can pass at once: only the last still matters
        if (calls.length) say(...calls.at(-1), URGENT);
      }
      return out;
    }
    if (p.onGround) { this.airborne = true; this.said.clear(); }
    if (this.airborne && this.takeoff && s.aglFt > 30 && s.aglFt < 1000 && s.vsFpm > 300) say('positive', 'Positive rate', URGENT);

    if (up('altFt', 10000)) say('ten up', 'Ten thousand feet, climbing');
    if (down('altFt', 10000)) say('ten down', 'Ten thousand feet, descending. Landing lights and speed two fifty');
    if (s.known) { this.#cabin(s, field, plan, out); this.#centreTank(s, out); }

    // the last thousand feet, only on the way down with the ground close below. Flaps and speeds are only known for the 737.
    if (!s.known) {
      const sink = s.vsFpm < -1000 ? '. Sinking too fast' : '';
      for (const [ft, words] of [[1000, 'One thousand'], [500, 'Five hundred']]) if (s.vsFpm < -200 && down('aglFt', ft)) say(words, words + sink, sink || ft === 500 ? URGENT : NORMAL);
      return out;
    }
    if (s.vsFpm < -200 && down('aglFt', 1000)) { const c = stableCheck(s); say('thousand', `One thousand. ${c.say}`, c.ok === false ? URGENT : NORMAL); }
    if (s.vsFpm < -200 && down('aglFt', 500)) { const c = stableCheck(s); say('five hundred', c.ok === false ? `Five hundred. ${c.say}. Go around` : 'Five hundred', URGENT); }
    return out;
  }

  #cabin(s, dep, plan, out) {
    // near the destination the cabin comes down to that field instead
    const field = s.vsFpm < -300 ? Math.max(dep, plan?.waypoints?.at(-1)?.elev ?? 0) : dep;
    const c = cabinCheck(s, field);
    // in a descent the cabin may rightly come close to the aircraft; only a high cabin counts then
    const matters = c.ok === false && (s.vsFpm > -300 || s.cabinWarning || s.cabinAltFt > 8500);
    this.badCabin = matters ? (this.badCabin || s.simTime) : 0;
    if (this.badCabin && s.simTime - this.badCabin > 5 && s.simTime >= this.nextCabin) {
      this.nextCabin = s.simTime + 60;                                          // still wrong a minute later: say it again
      out.push({ id: 'cabin', text: `${c.say}. ${s.altFt > 10000 ? 'Level off and descend to ten thousand' : 'Stop the climb'}`, priority: URGENT });
    } else if (!matters) {
      this.nextCabin = 0;
      if (c.ok && this.airborne && s.vsFpm > 300 && this.#crossed(s, [6000, 15000, 25000])) out.push({ id: 'cabin ok', text: c.say, priority: NORMAL });
    }
  }
  // In flight the centre tank empties first. Not falling for five minutes means its pumps aren't working.
  #centreTank(s, out) {
    const kg = s.centreFuelKg;
    if (kg === undefined || kg < CENTRE_FUEL_KG) { this.centre = null; return; }
    this.centre ??= { kg, at: s.simTime };
    if (s.simTime - this.centre.at < 300) return;
    if (this.centre.kg - kg < 30) out.push({ id: 'centre tank', text: 'The centre tank is not being used. Switch both centre pumps off and on again, and check the low pressure lights', priority: NORMAL });
    this.centre = { kg, at: s.simTime };
  }
  #crossed(s, levels) { const n = levels.filter(l => s.altFt >= l).length, was = this.levels ?? n; this.levels = n; return n > was; }
}
