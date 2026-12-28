// What the captain can order by voice: the fixed list, its limits, what needs a
// spoken yes, and the plain phrases that are understood without asking Claude.
const LIGHTS = ['cockpit', 'landing', 'taxi', 'strobe', 'beacon'], FLAPS = ['0', '1', '2', '5', '10', '15', '25', '30', '40'];
const refuse = m => { throw new Error(m); };
const digits = n => String(n).split('').join(' ');
const spoken = rwy => `${rwy.replace(/\D/g, '').split('').join(' ')}${{ L: ' left', R: ' right', C: ' centre' }[rwy.slice(-1)] ?? ''}`;
const number = (v, lo, hi, what) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : refuse(`${what} must be between ${lo} and ${hi}`); };
const airport = v => { const a = String(v).toUpperCase(); return /^[A-Z][A-Z0-9]{3}$/.test(a) ? a : refuse('Give the airport by its four letter code'); };
const runway = v => { const r = String(v).toUpperCase().replace(/^(\d)(?!\d)/, '0$1'); return /^(0[1-9]|[12]\d|3[0-6])[LRC]?$/.test(r) ? r : refuse('There is no such runway number'); };
const some = (o, kinds) => Object.fromEntries(Object.entries(kinds).filter(([k]) => o[k] !== undefined && o[k] !== '').map(([k, f]) => [k, f(o[k])]));
const TRIP = { from: airport, to: airport, dep: runway, arr: runway };       // left out: the last prepared trip, or the SimBrief plan
const trip = o => (o.to ? ` for ${digits(o.to)}${o.arr ? `, landing on runway ${spoken(o.arr)}` : ''}` : '');
const where = o => [o.airport && (o.name ?? digits(o.airport)), o.runway && `runway ${spoken(o.runway)}`].filter(Boolean).join(', ');

// make: checks the values. ask: read back and wait for a yes. now: never waits for anything.
export const ORDERS = {
  lights: { make: o => ({ light: LIGHTS.includes(o.light) ? o.light : refuse(`I can switch these lights: ${LIGHTS.join(', ')}`), to: ['on', 'off', 'dim', 'bright'].includes(o.to) ? o.to : refuse('Say on, off, dim or bright') }) },
  flaps: { make: (o, { flaps = FLAPS }) => { const to = String(o.to).toLowerCase().replace('up', '0'), all = flaps.map(String); return { to: all.includes(to) ? to : refuse(`The flaps go to ${all.join(', ')}`) }; } },
  gear: { make: o => ({ to: ['up', 'down'].includes(o.to) ? o.to : refuse('Say gear up or gear down') }) },
  heading: { make: o => ({ to: number(o.to, 0, 360, 'The heading') || 360, ...(['left', 'right'].includes(o.turn) ? { turn: o.turn } : {}) }), read: o => `${o.turn ? `${o.turn === 'left' ? 'Left' : 'Right'} heading` : 'Heading'} ${digits(String(o.to).padStart(3, '0'))}` },
  altitude: { make: (o, { altitude = [1000, 41000] }) => ({ to: Math.round(number(o.to, ...altitude, 'The altitude') / 100) * 100 }), read: o => `${o.to} feet` },
  speed: { make: (o, { speed = [110, 340] }) => ({ to: number(o.to, ...speed, 'The speed') }), read: o => `${o.to} knots` },
  resume: { make: () => ({}), read: () => 'Back to the planned route' },
  prepare: { make: o => some(o, TRIP) },
  takeoff: { make: o => some(o, TRIP), ask: o => `Take off now${trip(o)}?` },
  land: { make: o => ({ ...some(o, { airport, name: v => String(v).slice(0, 40) }), runway: runway(o.runway ?? refuse('Say which runway to land on')) }), ask: o => `Land at ${where(o)}?` },
  taxi: { make: o => ({ to: String(o.to ?? '').slice(0, 40) || refuse('Say where to taxi') }), ask: o => `Taxi to ${o.to}?` },
  status: { make: () => ({}) },
  stop: { make: () => ({}), now: true },
  go_around: { make: () => ({}), now: true },
  my_controls: { make: () => ({}), now: true },
};

// Turns loose input, from a phrase or from Claude, into a checked order.
// limits: { speed: [low, high], altitude: [low, high], flaps: [...] } for an aircraft other than the 737.
export function makeOrder(o, limits = {}) {
  const def = Object.hasOwn(ORDERS, o?.do ?? '') ? ORDERS[o.do] : refuse('I have no such order');
  return { do: o.do, ...def.make(o, limits) };
}

// ---- spoken numbers: "two seven zero", "three thousand five hundred", "flight level three five zero"
const ONES = { zero: 0, oh: 0, one: 1, two: 2, three: 3, tree: 3, four: 4, five: 5, fife: 5, six: 6, seven: 7, eight: 8, nine: 9, niner: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
function numbers(text) {
  const out = [];
  let run = [];
  const end = () => {
    if (!run.length) return;
    let total = 0, part = '';
    for (let i = 0; i < run.length; i++) {
      const w = run[i];
      if (w === 'thousand') { total = (total + Number(part || 1)) * 1000; part = ''; }
      else if (w === 'hundred') { total += Number(part || 1) * 100; part = ''; }
      else if (w in TENS) { const next = ONES[run[i + 1]]; part += TENS[w] + (next > 0 && next < 10 ? (i++, next) : 0); }
      else part += /^\d+$/.test(w) ? w : ONES[w];
    }
    out.push(String(/thousand|hundred/.test(run.join(' ')) ? total + Number(part || 0) : part)); run = [];
  };
  for (const w of text.split(' ')) if (/^\d+$/.test(w) || w in ONES || w in TENS || ((w === 'thousand' || w === 'hundred') && run.length)) run.push(w); else { end(); out.push(w); }
  end();
  return out.join(' ');
}

const POLITE = /^(?:(?:ok|okay|hey|claude|captain|copilot|co-pilot|please|now|and|then|can you|could you|would you|will you|let's|i want you to|request|just)\s+)+|(?:\s+(?:please|now|for me|thanks|thank you|claude))+$/g;
export const clean = text => numbers(text.toLowerCase().replace(/(\d),(\d{3})\b/g, '$1$2').replace(/[.,!?;:"]+/g, ' ').replace(/(\d)\s*°/g, '$1').replace(/\s+/g, ' ').trim()).replace(POLITE, '').replace(/\bflight level (\d{2,3})\b/, (_, n) => `${n * 100} feet`).trim();

// The whole phrase has to fit: anything longer or doubtful goes to Claude.
const TO = '(?:to |at |on |of )?';
const PHRASES = [
  [/^go(?:ing)? around$/, () => ({ do: 'go_around' })],
  [/^(?:my controls?|i have (?:the )?controls?|i have control)$/, () => ({ do: 'my_controls' })],
  [/^(?:your controls?|you have (?:the )?controls?|you have control|take (?:over|the controls)|you fly(?: it)?)$/, () => ({ do: 'resume' })],
  [/^(?:we are |you are |i'm |you're |we're )?clear(?:ed)? (?:for |to )?(?:take ?-?off)(?: runway [\w ]+)?$/, () => ({ do: 'takeoff' })],
  [new RegExp(`^(?:(?:turn|fly|set|steer|come|go)\\s+)?(?:(left|right)\\s+)?${TO}(?:the )?heading ${TO}(\\d{1,3})(?: degrees)?$`), m => ({ do: 'heading', to: m[2], turn: m[1] })],
  [new RegExp(`^turn (left|right) ${TO}(\\d{2,3})(?: degrees)?$`), m => ({ do: 'heading', to: m[2], turn: m[1] })],
  [new RegExp(`^(?:climb|descend|go (?:up|down)|level off|maintain|set|fly)?\\s*(?:and maintain )?${TO}(?:the )?(?:altitude )?${TO}(\\d{4,5})(?: feet| ft)$`), m => ({ do: 'altitude', to: m[1] })],
  [new RegExp(`^(?:climb|descend|level off|(?:set )?(?:the )?altitude) (?:and maintain )?${TO}(\\d{4,5})(?: feet| ft)?$`), m => ({ do: 'altitude', to: m[1] })],
  [new RegExp(`^(?:slow down|slow|reduce|accelerate|increase|speed up|set|fly)?\\s*(?:(?:the )?speed )?${TO}(\\d{2,3})(?: knots| kts?)$`), m => ({ do: 'speed', to: m[1] })],
  [new RegExp(`^(?:set )?(?:the )?speed ${TO}(\\d{2,3})$`), m => ({ do: 'speed', to: m[1] })],
  [new RegExp(`^(?:(?:set|select|give me|extend|retract) )?(?:the )?flaps ${TO}(\\d{1,2}|up)$`), m => ({ do: 'flaps', to: m[1] })],
  [/^(?:(?:put|bring|set) )?(?:the )?(?:landing )?gear (up|down)$/, m => ({ do: 'gear', to: m[1] })],
  [/^(?:(?:turn|switch|put|set|bring) )?(?:(on|off|down|up) )?(?:the )?(cockpit|panel|landing|taxi|strobe|beacon) ?(?:lights?|strobes?)?(?: (on|off|down|up|dim|bright))?$/, m => light(m[2], m[1] ?? m[3])],
  [/^(dim|lower|reduce|brighten|raise) (?:the )?(?:cockpit|panel) lights?$/, m => light('cockpit', /br|ra/.test(m[1]) ? 'up' : 'down')],
];
function light(which, to) {
  const inside = which === 'cockpit' || which === 'panel';
  if (!to || (!inside && !/^(on|off)$/.test(to))) return null;
  return { do: 'lights', light: inside ? 'cockpit' : which, to: { down: 'dim', up: 'bright' }[to] ?? to };
}
// Returns a checked order, null when Claude should read it, and throws when a value is out of bounds.
export function hearOrder(text, limits) {
  const t = clean(text);
  for (const [re, make] of PHRASES) { const m = t.match(re), o = m && make(m); if (o) return makeOrder(o, limits); }
  return null;
}

// What a controller said, repeated by the captain, often holds several: "tower says
// turn left heading 270, descend 2,000". Either every part is an order that can be
// done at once, or Claude reads the whole. Returns a list, or null.
const ATC = /^\W*(?:(?:the )?(?:atc|a t c|tower|approach|departure|ground|cent(?:er|re)|radar|control(?:ler)?)\s+(?:says?|said|wants?|told|tells|asks?|cleared|gave)(?: (?:us|me|you))?(?: to| that)?)\b[\s,:]*/i;
const NEXT = /\s*(?:[.;]\s+|,(?!\d{3}\b)\s*(?:and |then )*|(?<!\b(?:climb|descend))\s(?:and|then)\s(?:then )?)(?=(?:turn|fly|climb|descend|maintain|reduce|slow|increase|speed|heading|flaps|gear|left|right)\b)/i;
export function hearOrders(text, limits) {
  const t = text.replace(ATC, ''), whole = hearOrder(t, limits);
  if (whole) return [whole];
  const parts = t.split(NEXT).filter(p => /\w/.test(p));
  if (parts.length < 2 || parts.length > 4) return null;
  const all = parts.map(p => hearOrder(p, limits));
  return all.every(o => o && ORDERS[o.do].read && !question(o)) && new Set(all.map(o => o.do)).size === all.length ? all : null;
}

// "yes" and "no" only count as short answers, so that a longer sentence is really read.
export function yesOrNo(text) {
  const t = clean(text.replace(/\bplease\b/gi, '')) || text.toLowerCase().trim();
  if (/^(?:no|nope|negative|cancel(?: that)?|wait|hold on|not yet|forget it|never mind)\b/.test(t)) return false;
  if (/^(?:yes|yeah|yep|yup|affirm|affirmative|confirm|confirmed|correct|do it|go ahead|go for it|that's right|that is right)(?: (?:yes|do it|go ahead|confirmed|correct|sir))?$/.test(t)) return true;
  return null;
}
export const readBack = o => ORDERS[o.do].read?.(o);
export const question = o => ORDERS[o.do].ask?.(o);
