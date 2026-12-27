// Taxi from wherever we stand: after the pushback to the runway, where it lines up
// and sets the parking brake (the takeoff is a separate decision), or on to a
// stand when a taxi in was broken off. No simulator code.
import { planTaxi, planTaxiOut, buildPath, TaxiPilot } from './taxi.js';

export class TaxiOut {
  // airport: taxi network and runways, dep: runway end with `far` (the one we go to, or
  // landed on), toStand: true to park, stand: a stand by name, maxKt: speed on straights
  constructor({ profile, airport, dep, crew, state, toStand = false, stand = null, noseM = profile.taxi.noseM, maxKt }) {
    Object.assign(this, { p: profile, dep, crew, toStand, said: new Set() });
    const r = toStand ? planTaxi(airport, { runway: dep, position: state, here: true, size: profile.taxi.size, standName: stand, traffic: state.traffic }) : planTaxiOut(airport, { runway: dep, position: state, size: profile.taxi.size, runways: airport.runways ?? [] });
    if (r.reason) { this.reason = r.reason; return; }
    const path = buildPath(r.points, { radius: profile.taxi.radiusM, straightKt: maxKt, stopShort: toStand ? noseM : 0 });
    for (const c of r.crossings ??= []) c.s = path.reduce((a, q) => (Math.hypot(q.x - c.x, q.y - c.y) < Math.hypot(a.x - c.x, a.y - c.y) ? q : a)).s;
    r.crossings.sort((a, b) => a.s - b.s);
    this.route = { ...r, path };
    this.metres = Math.round(path.at(-1).s);
    this.pilot = new TaxiPilot(path, r.frame, profile.taxi);
    this.phase = 'taxi';
  }

  brief() {
    const { names, crossings } = this.route;
    return `Taxi to ${this.route.stand.name}${names.length ? ` via ${names.join(', ')}` : ''}, ${(this.metres / 1000).toFixed(1)} km${crossings.length ? `, crossing ${crossings.map(c => `${c.name} at ${Math.round(c.s)} m`).join(' and ')}` : ''}.${this.route.crossesRunway ? ' This route uses a runway, watch for traffic.' : ''}`;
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
    if (this.toStand) { this.crew.say(`Parked at ${this.route.stand.name}.`); this.crew.parked(); this.phase = 'done'; return; }
    this.crew.say(`Lined up on runway ${this.dep.id}.`);
    this.crew.stopped();
    this.phase = 'done';
  }
}
