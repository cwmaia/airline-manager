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
  [/^(?:resume|resume (?:own )?(?:navigation|route|the route|the plan)|own navigation|(?:follow|back to|continue on) (?:the )?(?:route|plan|flight plan)|direct|take it|it's yours|your (?:plane|jet|aircraft))$/, { do: 'resume' }],
  [/^(?:land|land (?:it|us|the jet|the plane)|(?:start|begin|fly|do|continue)(?: the| our)? (?:approach|landing)|take us (?:in|down)|bring (?:us|it|her) (?:in|down)|let's land)$/, { do: 'land' }],
  [/^(?:status|report|say status|where are we|how are we doing|what(?:'s| is) our (?:status|altitude|speed|heading)|who has (?:the )?controls?)$/, { do: 'status' }],
];
const LAND = /^(?:land|(?:start |begin |fly )?(?:the )?approach|make (?:the )?approach|go)(?: (?:on|to|for|at))?(?: the)? runway (\d{1,2})(?: ?(left|right|center|centre))?$/;
export function hearJet(text, { limits = {}, asked = false, low = false } = {}) {
  const t = clean(text.replace(/[’`]/g, "'"));
  for (const [re, o] of SAME) if (re.test(t)) return [{ ...o }];
  const m = t.match(LAND); if (m) return [{ do: 'land', runway: m[1].padStart(2, '0') + ({ left: 'L', right: 'R', center: 'C', centre: 'C' }[m[2]] ?? '') }];
  if (asked) { const y = yesOrNo(text); if (y !== null) return [{ do: y ? 'runway_in_sight' : 'no_runway' }]; }
  // the vital ones also inside a short sentence, unless it is a question or a "not"
  if (t.split(' ').length <= 8 && !HELD.test(t) && !/\?\s*$/.test(text)) {
    if (/\b(?:my controls?|i have (?:the )?controls?)\b/.test(t)) return [{ do: 'my_controls' }];
    if (/\bgo around\b/.test(t)) return [{ do: 'go_around' }];
    if (/\bi see (?:it|the runway)\b/.test(t)) return [{ do: 'runway_in_sight' }];
  }
  const all = hearOrders(text, limits); if (all) return all;
  if (/\b(?:controls?|go around|turn|climb|descend|heading)\b/.test(t) && (low || t.split(' ').length <= 4) && !/\?\s*$/.test(text)) return 'again';
  return null;
}
