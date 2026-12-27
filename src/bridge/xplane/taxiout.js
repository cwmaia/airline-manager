// Taxi from the end of the pushback to the runway: follows the route, lines up and
// sets the parking brake. The takeoff is a separate decision. No simulator code.
import { planTaxiOut, buildPath, TaxiPilot } from './taxi.js';

export class TaxiOut {
  // airport: taxi network and runways of the departure airport, dep: runway end with `far`
  constructor({ profile, airport, dep, crew, state }) {
    Object.assign(this, { p: profile, dep, crew, said: new Set() });
    const r = planTaxiOut(airport, { runway: dep, position: state, size: profile.taxi.size, runways: airport.runways ?? [] });
    if (r.reason) { this.reason = r.reason; return; }
    const path = buildPath(r.points, { radius: profile.taxi.radiusM });
    for (const c of r.crossings) c.s = path.reduce((a, q) => (Math.hypot(q.x - c.x, q.y - c.y) < Math.hypot(a.x - c.x, a.y - c.y) ? q : a)).s;
    r.crossings.sort((a, b) => a.s - b.s);
    this.route = { ...r, path };
    this.metres = Math.round(path.at(-1).s);
    this.pilot = new TaxiPilot(path, r.frame, profile.taxi);
    this.phase = 'taxi';
  }

  brief() {
    const { names, crossings } = this.route;
    return `Taxi to runway ${this.dep.id}${names.length ? ` via ${names.join(', ')}` : ''}, ${(this.metres / 1000).toFixed(1)} km${crossings.length ? `, crossing ${crossings.map(c => `${c.name} at ${Math.round(c.s)} m`).join(' and ')}` : ''}.`;
  }

  once(key, fn) { if (!this.said.has(key)) { this.said.add(key); fn(); } }

  step(s, dt) {
    if (this.phase !== 'taxi') return;
    const c = this.pilot.last = this.pilot.step(s, dt), at = this.metres - c.left;
    this.route.crossings.forEach((x, i) => { if (at > x.s - 150) this.once(`x${i}`, () => this.crew.say(`Crossing runway ${x.name} ahead, look both ways.`)); });
    if (c.blocked !== !!this.waiting) { this.waiting = c.blocked; this.crew.say(c.blocked ? 'Traffic ahead, holding.' : 'Traffic is clear, moving on.'); }
    if (c.lost || c.stuck) this.failed ??= c.lost ? 'I am off the taxi line, stopping.' : 'We are not moving.';
    if (this.failed) {
      this.crew.throttle(0);
      this.crew.hands({ pitch: 0, roll: 0, yaw: 0, brake: 0.25 });
      this.once('giveup', () => this.crew.say(`${this.failed} Your aircraft, captain.`));
      if (s.gs < 0.5) { this.crew.stopped(); this.phase = 'done'; }
      return;
    }
    this.crew.throttle(c.throttle);
    this.crew.hands({ pitch: 0, roll: 0, yaw: c.yaw, tiller: c.yaw, brake: c.brake });
    if (!c.stopped) return;
    this.crew.say(`Lined up on runway ${this.dep.id}.`);
    this.crew.stopped();
    this.phase = 'done';
  }
}
