// Moves the few things the captain may order while the copilot program is not
// flying: lights, flaps, gear and the autopilot windows. Everything is read
// back, and refused outside its limits. While the program flies, only lights.
import { Systems } from './systems.js';

const Z = n => `laminar/B738/${n}`, wait = ms => new Promise(r => setTimeout(r, ms));
const LANDING = ['left', 'right', 'ret_left', 'ret_right'];
const inside = (panel, flood) => [...[0, 1, 2, 3].map(i => [Z('electric/panel_brightness'), panel, i]), ...[6, 7, 8].map(i => [Z('electric/generic_brightness'), flood, i])];
const COCKPIT = { on: inside(0.75, 0.3), dim: inside(0.35, 0.06), bright: inside(1, 0.6), off: inside(0, 0) };
const SWITCHES = {
  landing: s => LANDING.map(k => Z(`switch/land_lights_${k}_${s}`)),
  taxi: s => [Z(`toggle_switch/taxi_light_brightness_${s}`)],
  strobe: s => [Z(`toggle_switch/position_light_${s === 'on' ? 'strobe' : 'steady'}`)],
};
const no = say => ({ ok: false, say }), yes = say => ({ ok: true, say });

export class Hands {
  constructor(client, profile, { pauseMs = 400 } = {}) { this.x = client; this.pauseMs = pauseMs; this.sys = new Systems(client, profile, { pauseMs, say: () => {} }); }
  async start() { await this.sys.attach(); return this; }
  static can = ['lights', 'flaps', 'gear', 'heading', 'altitude', 'speed'];

  async do(o, s) {
    if (!this.x.ws) return no("X-Plane isn't connected");
    if (s.paused) return no('The simulator is paused, so nothing would move');
    return this[o.do](o, s);
  }

  async lights({ light, to }) {
    if (light === 'cockpit') {
      await this.x.lookup([...new Set(COCKPIT[to].map(w => w[0]))]);
      this.x.set(COCKPIT[to]);
      await wait(this.pauseMs);
      const [name, want, i] = COCKPIT[to][0], is = (await this.x.get(name))?.[i];
      return Math.abs(is - want) < 0.05 ? yes({ on: 'Cockpit lights on', off: 'Cockpit lights off', dim: 'Cockpit lights down', bright: 'Cockpit lights up' }[to]) : no('The cockpit lights did not change');
    }
    if (light === 'beacon') await this.sys.setSwitch('beacon', to === 'on' ? 1 : 0);
    else for (const c of SWITCHES[light](to)) await this.x.command(c, 0.2);
    return yes(`${{ landing: 'Landing lights', taxi: 'Taxi light', strobe: 'Strobes', beacon: 'Beacon' }[light]} ${to}`);
  }

  async flaps({ to }, s) {
    if (s.onGround === undefined || (!s.onGround && s.iasKt === undefined)) return no("I can't read our speed, so I leave the flaps alone");
    if (!s.onGround && s.aglFt < 1000 && to === '0') return no("We're too low to bring the flaps up");
    const r = this.sys.setFlaps(to);
    if (!r.ok) return no(`Too fast for flaps ${to}, we need ${this.sys.p.speeds.vfe[to]} knots or less`);
    await wait(this.pauseMs);
    return this.sys.flapsLabel() === to ? yes(to === '0' ? 'Flaps going up' : `Flaps ${to}`) : no('The flap lever did not move');
  }

  async gear({ to }, s) {
    if (s.onGround !== false) return no(to === 'down' ? 'The gear is down already, we are on the ground' : "I won't touch the gear on the ground");
    if (to === 'up' && !(s.vsFpm > 0 || s.aglFt > 1500)) return no("We're low and not climbing, so the gear stays down");
    if (!(s.iasKt < (to === 'down' ? 270 : 235))) return no(`Too fast to move the gear`);
    await this.sys.setSwitch('gear', to === 'down' ? 1 : 0);
    return yes(`Gear going ${to}`);
  }

  async #window(dial, value, shown = value) {
    this.sys.setDial(dial, value);
    await wait(this.pauseMs * 2);
    const is = this.sys.dialShows(dial);
    return Math.abs(is - shown) < (dial === 'altitude' ? 50 : 1.1) || (dial === 'heading' && Math.abs(is - shown) > 358.9);
  }
  async heading({ to }) {
    if (!await this.#window('heading', to % 360)) return no('The heading window did not take that');
    if (!(this.sys.apStatus('servos') > 0)) return yes("It's in the heading window, but the autopilot is off, so you steer");
    await this.sys.engage('hdg');
    return yes('Turning');
  }
  async altitude({ to }, s) {
    if (s.altFt === undefined || s.aglFt === undefined) return no("I can't read our altitude, so I leave it alone");
    if (!s.onGround && to < s.altFt - s.aglFt + 1000) return no("That's less than a thousand feet above the ground here");
    if (!await this.#window('altitude', to)) return no('The altitude window did not take that');
    if (s.onGround || !(this.sys.apStatus('servos') > 0)) return yes("It's in the altitude window");
    if (Math.abs(s.altFt - to) > 300) await this.sys.engage('flc');
    return yes(to > s.altFt ? 'Climbing' : 'Descending');
  }
  async speed({ to }, s) {
    const label = this.sys.flapsLabel(), max = this.sys.p.speeds.vfe?.[label];
    if (!s.onGround && max && to > max) return no(`Flaps ${label} allow ${max} knots at most`);
    if (this.sys.raw(this.sys.p.machFlag) > 0) return no("The speed window shows Mach now, I can't set knots in it");
    if (!await this.#window('speed', to)) return no('The speed window did not take that');
    return yes("It's in the speed window");
  }
}
