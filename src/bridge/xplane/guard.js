// What the copilot watches by itself in flight: that the cabin really holds
// pressure, that the centre tank empties, and when cruise can run faster than
// real time. No simulator names here; the values come from watch.js.
import { cabinCheck, CENTRE_FUEL_KG } from '../../crew/voice/checks.js';

export const HOLD_FT = 10000;                 // people can breathe here without cabin pressure

// Stops the climb while the cabin is not healthy. Both ways need patience: a
// cabin that has just recovered can still be on its way up again.
export class CabinGuard {
  constructor({ say, badS = 5, goodS = 120 }) { Object.assign(this, { say, badS, goodS }); this.holding = false; }

  // t: seconds of flight. Returns 'hold', 'release' or null.
  step(t, w, fieldFt) {
    const c = cabinCheck(w, fieldFt);
    this.ok = c.ok;
    if (c.ok === null) { if (!this.blind) { this.blind = true; this.say(`${c.say}. Please watch it yourself, captain.`); } this.badAt = this.goodAt = null; return null; }
    if (!this.holding) {
      this.badAt = c.ok ? null : this.badAt ?? t;
      if (c.ok || t - this.badAt < this.badS) return null;
      this.holding = true; this.goodAt = null; this.toldAt = t;
      this.say(`${c.say}. ${w.altFt > HOLD_FT + 300 ? 'Going down to' : 'No higher than'} ${HOLD_FT.toLocaleString('en-US')} feet until it is healthy. Check doors, bleeds, packs and the pressurization panel.`);
      return 'hold';
    }
    const healthy = c.ok && w.cabinAltFt < 8000 && (w.cabinRateFpm ?? 0) < 300;
    this.goodAt = healthy ? this.goodAt ?? t : null;
    if (healthy && t - this.goodAt >= this.goodS) { this.holding = false; this.badAt = null; this.say(`${c.say}. Healthy for ${Math.round(this.goodS / 60)} minutes, climbing on.`); return 'release'; }
    if (t - this.toldAt > 300) { this.toldAt = t; this.say(`Still holding for the cabin. ${c.say}.`); }
    return null;
  }
}

// Pump switches that are on do not prove that the tank feeds the engines.
export class CentreTankGuard {
  constructor({ say, everyS = 300, leastKg = 30 }) { Object.assign(this, { say, everyS, leastKg }); }
  step(t, kg) {
    if (kg === undefined || kg < CENTRE_FUEL_KG) { this.from = null; return; }
    this.from ??= { t, kg };
    if (t - this.from.t < this.everyS) return;
    const used = this.from.kg - kg;
    this.from = { t, kg };
    this.failing = used < this.leastKg;
    if (this.failing) this.say('The centre tank is not emptying. Switch both centre pumps off and on again.');
  }
}

// Faster than real time, only in a calm cruise with the autopilot flying.
export class TimeKeeper {
  constructor({ say, set, fast = 1 }) { Object.assign(this, { say, set, fast }); this.calmAt = null; }

  // s: { t, rate, calm, toDescentMin }; toDescentMin is in minutes of flight
  step({ t, rate, calm, toDescentMin }) {
    if (!(this.fast > 1)) return;
    this.calmAt = calm ? this.calmAt ?? t : null;
    // Seven minutes to go in, five to go out, so that it never flips to and fro.
    if (rate > 1.01) { if (!calm || toDescentMin < 5) this.normal(calm ? 'The descent is near' : 'Something needs attention'); }
    else if (calm && t - this.calmAt >= 60 && toDescentMin > 7) { this.ours = true; this.set(this.fast); this.say(`Calm cruise: time runs at ${this.fast}x.`); }
  }
  normal(why) { this.calmAt = null; this.ours = false; this.set(1); this.say(`${why}: back to normal time.`); }
}
