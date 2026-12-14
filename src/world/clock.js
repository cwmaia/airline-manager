// Game clock: game time advances `scale` times faster than real time.
// At scale 1 it is real UTC, so weeks line up with real Mondays.
const HOUR = 3_600_000, DAY = 24 * HOUR, WEEK = 7 * DAY;
// 1970-01-05 was a Monday.
const MONDAY_EPOCH = 4 * DAY;

export class Clock {
  constructor({ gameMs = Date.now(), scale = 1 } = {}) {
    this.base = gameMs;
    this.realBase = Date.now();
    this.scale = scale;
  }
  now() { return this.base + (Date.now() - this.realBase) * this.scale; }
  setScale(scale) {
    this.base = this.now();
    this.realBase = Date.now();
    this.scale = scale;
  }
  // Advance game time instantly (tests and "skip ahead" dev tool).
  skip(ms) { this.base += ms; }
  static weekIndex(t) { return Math.floor((t - MONDAY_EPOCH) / WEEK); }
  static weekStart(idx) { return MONDAY_EPOCH + idx * WEEK; }
}
export const T = { HOUR, DAY, WEEK, MIN: 60_000 };
