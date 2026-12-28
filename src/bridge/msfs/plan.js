// Reads the flight plan Flight Simulator 2024 writes when a free flight is loaded (EFB .PLN).
// The file names procedures and fixes; it holds no altitudes for the legs of a procedure.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const customPlan = (local = process.env.LOCALAPPDATA ?? '') => join(local, 'Packages', 'Microsoft.Limitless_8wekyb3d8bbwe', 'LocalState', 'MISSIONS', 'Custom', 'CustomFlight', 'CUSTOMFLIGHT.PLN');

const plain = t => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
const blocks = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map(m => ({ attrs: m[1] ?? '', body: m[2] }));
const text = (xml, tag) => { const b = blocks(xml ?? '', tag)[0]; const t = b && plain(b.body); return t || null; };
const num = (xml, tag) => { const t = text(xml, tag), n = Number(t); return t !== null && Number.isFinite(n) ? n : null; };
const some = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
const SIDES = { LEFT: 'L', RIGHT: 'R', CENTER: 'C' };

function runway(xml) {
  const t = text(xml, 'RunwayNumberFP'), d = text(xml, 'RunwayDesignatorFP');
  if (!t) return null;
  return /^\d+$/.test(t) ? `${t.padStart(2, '0')}${SIDES[d] ?? ''}` : t;
}
// N52° 22' 42.75",E13° 31' 14.27",+006000.00
export function position(t) {
  const m = /([NS])\s*([\d.]+)°\s*([\d.]+)'\s*([\d.]+)"\s*,\s*([EW])\s*([\d.]+)°\s*([\d.]+)'\s*([\d.]+)"\s*(?:,\s*([+-]?[\d.]+))?/.exec(t ?? '');
  if (!m) return null;
  const deg = (s, a, b, c) => (s === 'S' || s === 'W' ? -1 : 1) * (Number(a) + Number(b) / 60 + Number(c) / 3600);
  return some({ lat: deg(m[1], m[2], m[3], m[4]), lon: deg(m[5], m[6], m[7], m[8]), altFt: m[9] === undefined ? null : Number(m[9]) });
}

export function parsePlan(xml) {
  const plan = blocks(xml, 'FlightPlan.FlightPlan')[0]?.body;
  if (!plan) throw new Error('This is not a flight plan');
  const fixes = blocks(plan, 'ATCWaypoint'), head = plan.replace(/<ATCWaypoint[\s\S]*?<\/ATCWaypoint>/g, '');
  const part = tag => blocks(head, tag)[0]?.body ?? null, dep = part('DepartureDetails'), arr = part('ArrivalDetails'), app = part('ApproachDetails'), cruise = num(head, 'CruisingAlt');
  const pattern = (xml_, tag) => { const p = blocks(xml_ ?? '', tag)[0]?.body; return p ? some({ type: text(p, `${tag}Type`), distanceNm: num(p, 'VisualPatternDistance'), heightFt: num(p, 'VisualPatternAltitude'), side: text(p, 'VisualPatternSide') }) : null; };
  return {
    rules: text(head, 'FPType'), from: text(head, 'DepartureID'), to: text(head, 'DestinationID'), cruiseFt: cruise > 0 ? cruise : null,    // the EFB writes -1 for "none"
    departure: some({ runway: runway(dep), sid: text(dep, 'DepartureFP'), transition: text(dep, 'TransitionFP'), pattern: pattern(dep, 'DepartureVisualPattern') }),
    route: fixes.map(({ attrs, body }) => some({
      id: text(body, 'ICAOIdent') ?? /id="([^"]*)"/.exec(attrs)?.[1] ?? null, type: text(body, 'ATCWaypointType'), region: text(body, 'ICAORegion'), airport: text(body, 'ICAOAirport'), airway: text(body, 'ATCAirway'), at: position(text(body, 'WorldPosition')),
      altFt: num(body, 'Alt1FP'), alt2Ft: num(body, 'Alt2FP'), altRule: text(body, 'AltDescFP'), maxKt: num(body, 'SpeedMaxFP') > 0 ? num(body, 'SpeedMaxFP') : null,
    })),
    arrival: some({ runway: runway(arr), star: text(arr, 'ArrivalFP'), transition: text(arr, 'TransitionFP') }),
    approach: some({ type: text(app, 'ApproachTypeFP'), runway: runway(app), suffix: text(app, 'SuffixFP'), transition: text(app, 'TransitionFP'), pattern: pattern(app, 'ApproachVisualPattern') }),
  };
}
// What is missing before we can fly it as planned.
export function gaps(p) {
  const out = [];
  if (!p.from || !p.departure.runway) out.push('departure runway'); if (!p.to || !(p.approach.runway ?? p.arrival.runway)) out.push('arrival runway');
  if (!p.cruiseFt) out.push('cruise altitude'); if (p.approach.runway && p.arrival.runway && p.approach.runway !== p.arrival.runway) out.push('one arrival runway: the plan names two');
  return out;
}
export async function readPlan(path = customPlan()) { return { ...parsePlan(await readFile(path, 'utf8')), savedAt: (await stat(path)).mtime }; }
