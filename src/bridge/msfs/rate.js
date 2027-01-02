// Faster time in a quiet cruise, asked for by the captain, and back to normal by itself. Steps are made one at a time and believed only
// when SIMULATION RATE shows them: pilots report steps of two and steps of four. Waits are in real seconds, because the simulator's run faster.
export function createRate({ sim, say, log, now = Date.now, max = 4 }) {
  const s = sim.s, r = { want: 1, mine: false }; let t = -1e9, tries = 0, seen = null, up = false, told = 0, calm = 0, until = 0;
  const step = e => { sim.event(e); t = now(); tries++; seen = s.rate; };
  const toOne = () => { if (s.rate <= 1.01) return true; if (now() - t > 1000) { if (tries >= 3) { if (now() - told > 10000) { told = now(); say('Time does not slow down. Set the sim rate to one, please.', true); log(`rate stuck at ${s.rate}`); } tries = 2; } step('SIM_RATE_DECR'); } return false; };
  r.ask = (to, no) => {
    if (![1, 2, 4].includes(to)) return { ok: false, say: `I go up to ${max} times, not more.` };
    if (to > 1 && no) return { ok: false, say: no };
    r.want = Math.min(to, max); r.mine = r.mine || to > 1; r.done = false; tries = 0; seen = null; calm = 0; t = -1e9; up = to > 1;
    log(`rate ${to} asked`); return { ok: true, say: to > 1 ? `Time times ${to}. I go back to normal before the descent.` : 'Normal time.' };
  };
  // somebody speaks to us: normal time for so many real seconds, without a word, then on as before
  r.hold = secs => { if (r.want > 1 && secs > 0) { until = Math.max(until, now() + Math.min(secs, 120) * 1000); log(`rate held at 1 for ${secs} s`); } return { ok: true, say: '' }; };
  // why: a reason to end it. wait: a reason to fly this bit in normal time and go on afterwards.
  r.tick = (why, wait) => {
    if (!(s.rate > 0)) return; if (seen !== null && s.rate !== seen) { tries = 0; seen = null; }   // it answered
    if (r.want > 1 && why) { r.want = 1; tries = 0; log(`rate back to 1: ${why}`); say(`Normal time. ${why}.`, true); }
    // faster than we wanted, whoever did it: with a reason to slow down it goes to one as well
    if (r.want === 1) { if (r.mine || (why && s.rate > 1.01)) { if (toOne()) { if (r.mine) log('rate 1'); r.mine = false; tries = 0; } } return; }
    if (wait || now() < until) { calm = now(); up = true; if (toOne()) tries = 0; return; }
    if (now() - calm < 4000) return;
    if (s.rate > r.want + 0.01) { if (now() - t > 1000) { up = false; step('SIM_RATE_DECR'); } return; }         // a step of four when two was asked: then we stay below
    if (s.rate >= r.want - 0.01) { if (!r.done) { r.done = true; log(`rate ${s.rate}`); } tries = 0; up = true; return; }
    if (!up || now() - t < 1500) return; 
    if (tries >= 3) { r.want = 1; r.mine = s.rate > 1.01; say('The simulator does not speed up. We stay in normal time.', true); log('rate does not go up'); return; }
    step('SIM_RATE_INCR');
  };
  return r;
}
