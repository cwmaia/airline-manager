// What the captain says over the radio app, as orders for the jet. Returns a list of orders,
// 'again' when it sounds like flying but is not clear, or null when it is not about flying the aircraft.
import { clean, hearOrders, yesOrNo } from '../../crew/voice/orders.js';
const HELD = /\b(?:don't|do not|didn't|did not|not|never|when|if|should|would|after|before|until|who|does|did|was|were)\b/;
const SAME = [
  [/^(?:it's |that's )?my (?:controls?|plane|jet|aircraft)$|^i(?:'ve got| have| got|'ll take| take)(?: the| my)? (?:controls?|control|it|stick)$/, { do: 'my_controls' }],
  [/^(?:go(?:ing)? around|abort(?: the)?(?: landing| approach)?|break off(?: the approach)?)$/, { do: 'go_around' }],
  [/^(?:i |we |i can |we can )(?:see|have|got)(?: it| the (?:runway|field|airport|lights))(?: now| in sight)?$|^(?:runway|field|airport|it's)(?: is)? in sight$|^(?:runway|field) visual$/, { do: 'runway_in_sight' }],
  [/^(?:i |we )?(?:don't|do not|can't|can not|cannot)(?: see)(?: it| the runway| anything)?(?: yet)?$|^no (?:runway|contact)$|^negative contact$/, { do: 'no_runway' }],
  [/^(?:stop|stop (?:it|that|turning|climbing|descending)|hold (?:it|this|that|heading|altitude|position)|freeze|level off)$/, { do: 'stop' }],
  [/^(?:resume|resume (?:own )?(?:navigation|route|the route|the plan)|own navigation|(?:follow|back to|continue on) (?:the )?(?:route|plan|flight plan)|direct|take it|it's yours|(?:auto ?pilot (?:is )?on,? )?your (?:plane|jet|aircraft)(?: now)?|(?:set |switch |turn )?(?:the )?auto ?pilot on)$/, { do: 'resume' }],
  [/^(?:take ?off|cleared (?:for )?take ?off|let's (?:go|take off)|take us (?:up|off))$/, { do: 'takeoff' }],
  [/^(?:land|land (?:it|us|the jet|the plane)|(?:start|begin|fly|do|continue)(?: the| our)? (?:approach|landing)|take us (?:in|down)|bring (?:us|it|her) (?:in|down)|let's land)$/, { do: 'land' }],
  [/^(?:i(?:'ll| will)? land(?: it| this one)?|(?:hand over|handover|give me the controls) at (?:200|two hundred)(?: feet)?)$/, { do: 'handover', to: 'captain' }],
  [/^(?:next (?:point|waypoint)|(?:skip|go to the next)(?: (?:it|this|that|point|waypoint|one))?)$/, { do: 'next_point' }],
  [/^(?:you land(?: it| this one)?)$/, { do: 'handover', to: 'copilot' }],
  [/^(?:brakes?|test (?:the |your )?brakes?|brake (?:test|check)|check (?:the |your )?brakes?)$/, { do: 'brake_test' }],
  [/^(?:status|report|say status|where are we|how are we doing|what(?:'s| is) our (?:status|altitude|speed|heading)|who has (?:the )?controls?)$/, { do: 'status' }],
];
// Air traffic control's words as a captain passes them on: "345 heading", "maintain 040 and current altitude",
// "speed not above 90" (flown 5 knots slower, to stay under it). Rewritten into the plain form that hearOrders knows.
// for the jet only: clearances, and who has the power
const TIMES = { '1': 1, one: 1, normal: 1, '2': 2, two: 2, twice: 2, double: 2, '4': 4, four: 4 }, W = '(1|one|normal|2|two|twice|double|4|four)';
const JET = [
  // faster time: "four x", "speed up the sim four times", "sim rate two", "normal time"
  [new RegExp(`^(?:(?:go|go to|set|make it|give me|back to) )?${W} ?(?:x|times)(?: speed)?(?: please| now)?$`), m => ({ do: 'rate', to: TIMES[m[1]] })],
  [new RegExp(`^(?:(?:speed up|speed|set|put|bring|slow down|slow) )?(?:the )?(?:sim|simulation|simulator|time)(?: rate| speed)?(?: up| down| back)?(?: to| at| by)? ${W}(?: ?x| times)?(?: please| now)?$`), m => ({ do: 'rate', to: TIMES[m[1]] })],
  [/^(?:back to )?normal (?:time|sim rate|sim speed)$|^(?:slow down|stop speeding up) (?:the )?(?:sim|simulator|simulation|time)$/, () => ({ do: 'rate', to: 1 })],
  [/^speed up (?:the )?(?:sim|simulator|simulation|time)$/, () => ({ do: 'rate', to: 4 })],
  [/^(?:(?:we're|we are|you're|you are|we have|we've got|we got|i have|i got) )?(?:been )?(?:cleared|clear(?= (?:for|to) )|clearance|the clearance)(?: (?:for|to)(?: the| an)?(?: ils| i l s| visual)? ?(approach|ils|land|landing|descend|descent|climb)?(?: (?:for|to|on))?(?: runway \d{1,2}(?: ?(?:left|right|center|centre))?)?)?$/, m => ({ do: 'cleared', ...(/approach|ils|i l s|land/.test(m[0]) ? { what: 'approach' } : /descen/.test(m[0]) ? { what: 'descent' } : {}) })],
  [/^(?:(?:we're|we are) )?clear(?:ed)? (?:for (?:the )?)?(?:ils|i l s|visual|rnav)(?: approach)?(?: (?:runway )?\d{1,2}(?: ?(?:left|right|center|centre))?)?(?: approach)?$/, () => ({ do: 'cleared', what: 'approach' })],
  [/^(?:we're |we are )?not cleared(?: yet)?$|^no clearance(?: yet)?$/, () => ({ do: 'not_cleared' })],
  [/^(?:(?:you )?(?:take|have|got)(?: the)?|your) (?:power|throttle|thrust)$/, () => ({ do: 'power' })],
  // the speed of the flight plan, true airspeed; and the one thing in the start that stays with the captain
  [/^(?:(?:set|fly|go to|maintain|hold|use|back to) )?(?:the |our )?(?:cruise|cruising) speed$/, () => ({ do: 'cruise_speed' })],
  [/^(?:start|start up) (?:the |our |your )?engines?$|^engines? start$/, () => ({ do: 'engine_start' })],
  [/^(?:(?:you )?(?:hold|keep|set|give me|take)(?: the| our)? )?(?:taxi|taxi speed|taxiing)(?: (?:please|now|mode|speed))*$|^(?:let's|start|ready to|start the) taxi(?:ing)?$|^clean (?:up(?: \w+){0,2}|(?:the jet|it|us|her|the plane) up)$/, () => ({ do: 'taxi' })],
  [/^(?:test|check|feel) (?:the |your )?(?:controls|hands)$/, () => ({ do: 'feel' })],
  [/^(?:i(?:'ve got| have| got|'ll take| take)(?: the| my)?|my) (?:power|throttle|thrust)$/, () => ({ do: 'my_power' })],
];
const HERE = /\b(?:(?:maintain|hold|stay at|keep)\s+)?(?:the |our |my |this )?(?:current|present|this) altitude\b/, H3 = '(0\\d{2}|[1-3]\\d{2}|\\d{2})(?: degrees)?';
const PASSED_ON = [
  [new RegExp(`^(?:turn |fly |set )?(left |right )?(?:to )?${H3} heading$`), m => `${m[1] ? `turn ${m[1]}` : ''}heading ${m[2]}`],
  [new RegExp(`^(?:maintain|hold|keep) (?:the )?heading (?:of |to )?${H3}$`), m => `heading ${m[1]}`],
  [/^(?:maintain|hold|keep) (0\d{2}|[1-3]\d{2})(?: degrees)?$/, m => `heading ${m[1]}`],
  [new RegExp(`^(left|right) (?:to )?${H3}$`), m => `turn ${m[1]} heading ${m[2]}`],
  [/^maintain (\d{4,5})$/, m => `altitude ${m[1]}`],
  [/^(?:keep |maintain )?(?:the )?speed (?:not above|no more than|not more than|below|under|at most|maximum|max) (\d{2,3})(?: knots)?$|^(?:not above|no more than|maximum) (\d{2,3}) knots$|^(?:speed )?(\d{2,3}) (?:knots )?or (?:less|below)$/, m => `speed ${Number(m[1] ?? m[2] ?? m[3]) - 5}`],
  [/^(?:reduce|increase|slow) (?:the |your |our )?speed (?:to )?(\d{2,3})(?: knots)?$/, m => `speed ${m[1]}`],
];
function passedOn(t, alt) {
  const say = t.replace(/^(?:we|we'll|we will|we should|we need to) (?=maintain|hold|keep|turn|fly)/, ''), parts = say.split(/ (?:and|then) /);
  if (parts.length > 3) return null;
  const all = parts.map(p => { if (p.replace(HERE, '').trim() === '' && Number.isFinite(alt)) return `climb to ${Math.round(alt / 100) * 100}`; for (const [re, f] of PASSED_ON) { const m = p.match(re); if (m) return f(m); } return p; });
  return all.join(', ') === parts.join(', ') ? null : all.join(', ');
}
const LAND = /^(?:land|(?:start |begin |fly )?(?:the )?approach|make (?:the )?approach|go)(?: (?:on|to|for|at))?(?: the)? runway (\d{1,2})(?: ?(left|right|center|centre))?$/;
export function hearJet(text, { limits = {}, asked = false, low = false, alt = null, jet = false } = {}) {
  // two orders in one clearance: "left heading 360, climb and maintain 4000". Both halves must make sense, else it is asked again
  const two = jet && !/\?\s*$/.test(text) && text.replace(/\bFL ?(?=\d{3}\b)/gi, 'flight level ').match(/^(.*\b(?:heading|direct|left|right|speed|knots)\b.*?)[,.;]?\s+(?:and |then )?((?:climb|descend|maintain)\b.*)$/i);
  if (two) { const q = [two[1], two[2]].map(w => hearJet(w, { limits, alt, jet })); if (q.every(Array.isArray)) return q.flat(); return 'again'; }
  if (jet) text = text.replace(/\bFL ?(?=\d{3}\b)/gi, 'flight level ');
  const t = clean(text.replace(/[’`]/g, "'"));
  for (const [re, o] of SAME) if (re.test(t)) return [{ ...o }];
  if (jet) for (const [re, f] of JET) { const j = t.match(re); if (j) return [f(j)]; }
  // an altitude the radio half understood ("December maintained ten thousand", "Descent to 8,000 now", "The 11,000"):
  // with "maintain", "climb" or "descent" in it it is the clearance passed on, a bare one is asked back at once
  if (jet && !/\?\s*$/.test(text) && !/\b(?:not|don't|speed|heading|knots|degrees|when|why|after|before|until)\b/.test(t) && t.split(' ').length <= 9) {
    const half = t.match(/^(?:.{0,24}\b)?(?:maintain(?:ed|ing|s)?|(?:descent|descending|descend|climbing|climb) (?:down |up )?to|(?:descent|descending|climbing)|(?:we're |we are )?cleared (?:for|to)) (\S.+?)(?: now| please| feet now)?$/), bare = !half && t.match(/^(?:the |to |okay |ok |and )?(.+?)(?: feet)?$/), a = half ?? bare, q = a && hearOrders(`climb to ${a[1]}`, limits);
    if (q?.length === 1 && q[0].do === 'altitude') return [half ? q[0] : { do: 'ask_altitude', to: q[0].to }];
  }
  const m = t.match(LAND); if (m) return [{ do: 'land', runway: m[1].padStart(2, '0') + ({ left: 'L', right: 'R', center: 'C', centre: 'C' }[m[2]] ?? '') }];
  if (asked) { const y = yesOrNo(text); if (y !== null) return [{ do: asked === 'clear' ? (y ? 'cleared' : 'not_cleared') : y ? 'runway_in_sight' : 'no_runway' }]; }
  if (/^(?:(?:ok|okay|yes|yeah|now) )?i see (?:it|the runway)\b/.test(t) && t.split(' ').length <= 12 && !/\b(?:not|don't|if|when|until|unless|no)\b/.test(t) && !/\?\s*$/.test(text)) return [{ do: 'runway_in_sight' }];   // "I see the runway just after the hill"
  // the vital ones also inside a short sentence, unless it is a question or a "not"
  if (t.split(' ').length <= 8 && !HELD.test(t) && !/\?\s*$/.test(text)) {
    if (/\b(?:my controls?|i have (?:the )?controls?)\b/.test(t)) return [{ do: 'my_controls' }];
    if (/\bgo around\b/.test(t)) return [{ do: 'go_around' }];
    if (/\bi see (?:it|the runway)\b/.test(t)) return [{ do: 'runway_in_sight' }];
  }
  const other = /\?\s*$/.test(text) ? null : passedOn(t, alt), all = hearOrders(jet ? t.replace(/^(?:we're |we are )?cleared to (?=climb|descend)/, '') : text, limits) ?? (other && hearOrders(other, limits)); if (all) return all;
  if (/\b(?:controls?|go around|turn|climb|descend|heading)\b/.test(t) && (low || t.split(' ').length <= 4) && !/\?\s*$/.test(text)) return 'again';
  return null;
}

// The one way orders reach the pilot: spoken words ({ do: 'heard', text }), orders passed on from the chat
// ({ source: 'chat', at: when the captain wrote it }, only while they still make sense), and plain ones.
// state() -> { asked: waiting for "do you see it?", low: near the ground, busy: no order from the chat now }
export function createRadio({ orders, limits, state, log = () => {}, clock = Date.now }) {
  let spoke = 0; const no = say => ({ ok: false, say });
  const cannot = q => no(['flaps', 'gear', 'lights'].includes(q) ? 'That one is your switch.' : 'I can not do that in this aircraft.');
  function stale(o) {
    const t = Date.parse(o.at ?? ''), age = (clock() - t) / 1000; if (!Number.isFinite(age) || age < -30) return 'That order has no usable time on it.';
    if (o.do === 'status' || o.do === 'brief' || (o.do === 'rate' && o.hold)) return null;
    if (o.do === 'my_controls') return 'Not from the chat. Move the stick, or switch the autopilot off.';
    if (t < spoke) return 'You told me something newer since.';
    if (o.do === 'go_around' || o.do === 'runway_in_sight') return age > 15 ? 'That came too late.' : null;
    // the clearance it is asking for, and taking the jet after takeoff, also work from the chat (Miami: 90 seconds lost on final)
    const st = state(); if (st.busy && !(st.clears && o.do === 'cleared' && o.what === 'approach') && !(st.takes && o.do === 'resume')) return 'Too close to the ground for an order from the chat.';
    return age > 75 ? 'That order is too old. Say it again if you still want it.' : null;
  }
  async function heard(text) {
    let all; try { all = hearJet(String(text ?? ''), { limits, ...state() }); } catch (e) { return no(`${e.message}.`); }
    if (all === null) return { ok: true, pass: true }; if (all === 'again') return no('Say again, captain?');
    const said = []; let ok = true;
    for (const q of all) { const a = Object.hasOwn(orders, q.do) ? await orders[q.do](q) : cannot(q.do); ok &&= a.ok; if (a.say) said.push(a.say); if (!a.ok) break; }
    return { ok, say: said.join(' ') };
  }
  return {
    touched: () => { spoke = clock(); },
    // an order that fails is an answer too, and always lands in the log
    order: async o => { try { return await take(o); } catch (e) { log(`order failed: ${o.do}: ${e.stack ?? e}`); return no(`That did not work: ${e.message}`); } },
  };
  async function take(o) {
    const old = o.source === 'chat' ? stale(o) : null; if (old) { log(`late order refused: ${o.do}`); return no(old); }
    if (o.do !== 'heard' && !Object.hasOwn(orders, o.do)) return cannot(o.do);
    if (o.do !== 'status' && !(o.do === 'rate' && o.hold)) spoke = Math.max(spoke, o.source === 'chat' ? Date.parse(o.at) : clock());
    return o.do === 'heard' ? heard(o.text) : orders[o.do](o);
  }
}
