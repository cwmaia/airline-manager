// Before and after the listening: with expected words, the recognition fills a
// pause with them ("Quantico Quantico ..."), so pauses go out and results are checked.
const FRAME = 320;   // 20 ms at 16 kHz

// Leaves out silence at both ends and shortens pauses inside. Keeps a margin around speech.
function trim(samples, { margin = 12, pause = 30 } = {}) {
  const n = Math.floor(samples.length / FRAME); if (n < 25) return samples;
  const level = Array.from({ length: n }, (_, f) => { let e = 0; for (let i = f * FRAME; i < (f + 1) * FRAME; i++) e += samples[i] * samples[i]; return Math.sqrt(e / FRAME); });
  const sorted = [...level].sort((a, b) => a - b), floor = sorted[Math.floor(n * 0.1)], top = sorted[Math.floor(n * 0.95)];
  const loud = Math.max(floor * 2, top * 0.08), keep = new Uint8Array(n);
  let from = 0;
  for (let f = 0; f <= n; f++) if (f === n || level[f] > loud) {
    const gap = f - from, edge = from === 0 || f === n;
    if (gap <= (edge ? margin : pause)) keep.fill(1, from, f);
    else { if (from > 0) keep.fill(1, from, Math.min(f, from + margin)); if (f < n) keep.fill(1, Math.max(from, f - margin), f); }
    if (f < n) keep[f] = 1; from = f + 1;
  }
  const out = new Float32Array(keep.reduce((s, k) => s + k, 0) * FRAME);
  let at = 0; for (let f = 0; f < n; f++) if (keep[f]) { out.set(samples.subarray(f * FRAME, (f + 1) * FRAME), at); at += FRAME; }
  return at > 25 * FRAME ? out : samples;
}

const list = t => t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(Boolean);
// Is the guided result believable next to the plain one? It may respell words, not add any or repeat a name.
function sane(guided, plain, words) {
  const g = list(guided), p = list(plain); if (!p.length) return !g.length;
  if (g.filter(w => !/\d/.test(w)).length > p.length + 2 && !/\d/.test(plain)) return false;
  const text = ` ${g.join(' ')} `, was = ` ${p.join(' ')} `;
  return !words.some(w => { const k = ` ${list(w).join(' ')} `; const count = t => t.split(k).length - 1; return count(text) > 1 && count(text) > count(was); });
}
module.exports = { trim, sane };
