export const DOOR_NAMES = {
  Fwd_Cargo: 'forward cargo door', aft_Cargo: 'aft cargo door', L1: 'forward entry door', R1: 'forward service door', L2: 'aft entry door', R2: 'aft service door',
};

// Text the voice reads well: no symbols, no markdown.
export const speakable = t => t.replace(/[*_#`]+/g, '').replace(/\s*[–—]\s*/g, ', ').replace(/\bFL\s?(\d)(\d)(\d)\b/g, 'flight level $1 $2 $3')
  .replace(/(\d)\s?°/g, '$1 degrees').replace(/\bft\b/g, 'feet').replace(/\bkts?\b/g, 'knots').replace(/\blbs?\b/g, 'pounds').replace(/\bpsi\b/gi, 'p s i')
  .replace(/\bV([12])\b/g, 'V $1').replace(/\bVR\b/g, 'V R').replace(/\s+/g, ' ').trim();

// Takes whole sentences off the front of a growing answer, so speaking can
// start before the answer is complete. Returns [sentences, rest].
export function sentences(text) {
  const out = [];
  let rest = text, m;
  while ((m = rest.match(/^\s*([\s\S]*?[.!?]["')]?)\s+(?=\S)/))) { out.push(m[1].trim()); rest = rest.slice(m[0].length); }
  return [out, rest];
}
