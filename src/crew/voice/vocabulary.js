// Words the speech recognition should expect: cockpit talk, and the airports
// near the aircraft and on its route. Without them "Keflavik" was heard as "Gaplovic".
import { Airports } from '../../world/airports.js';

const COCKPIT = ['flaps', 'gear', 'heading', 'runway', 'altitude', 'takeoff', 'go around', 'my controls', 'cockpit lights', 'landing lights', 'strobes', 'beacon', 'flight level', 'LNAV', 'VNAV', 'ILS', 'localizer', 'glideslope', 'autopilot', 'autothrottle', 'autobrake', 'speedbrake',
  'bleeds', 'packs', 'pressurization', 'FMC', 'APU', 'pushback', 'tower', 'descend', 'cleared to land', 'hold short', 'squawk', 'Cessna', 'final approach', 'knots', 'climb and maintain', 'descend and maintain', 'resume own navigation', 'cleared direct', 'cleared for the approach', 'ILS approach', 'vectors', 'niner', 'reduce speed', 'Zibo', 'SimBrief', 'FlyHub'];
const DULL = new Set('international airport airfield regional municipal intercontinental metropolitan domestic county city field base air force memorial new north south east west old the and of de la le do da del den der el los las san saint st'.split(' '));
const plain = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ð/g, 'd').replace(/þ/gi, 'Th').replace(/[^A-Za-z\s-]/g, ' ').replace(/[-\s]+/g, ' ').trim();

// The spoken names of an airport: its city, and its own name without "International Airport".
export function airportNames({ name = '', city = '' }) {
  const own = plain(name).split(' ').filter(w => w.length > 1 && !DULL.has(w.toLowerCase()));
  return [...new Set([own.slice(0, 2).join(' '), plain(city.split(/[,(/]/)[0])])].filter(n => n.length > 3);
}
// Radio phrases the recognition gets almost right. Only wordings that mean nothing else in a cockpit.
const REPAIRS = [
  [/\bresume (?:on|o|or|our|in|a) navigation\b/gi, 'resume own navigation'],
  [/\b(?:old|fold|hole|told) (?:short|sort) of runway\b/gi, 'hold short of runway'],
  [/\b(runway,? (?:one|two|three|\d))[,. -]*night\b/gi, '$1 niner'],
  [/^(?:squat|squad|clock|walk|squawks?|skawk)[ ,]+(?=(?:\d[ ,]*){4}\W*$|(?:(?:zero|one|two|three|four|five|six|seven)[ ,]*){4}\W*$)/i, 'squawk '],
  [/\b(?:climber|climate|climb|lynch|line) (?:and )?maintain(?:s|ed)?(?= (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|flight|\d))/gi, 'climb and maintain'],
  [/^descent to (?=(?:flight level )?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|\d))/i, 'descend to '],
  [/\b(?:december|descent|descends?|(?:then?|the|to|this|they) (?:send|sent)) (?:and )?maintain(?:s|ed)?(?= (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|flight|\d))/gi, 'descend and maintain'],
];
export const repair = text => REPAIRS.reduce((t, [from, to]) => t.replace(from, to), text);

// "Words to expect: Teems, T Bart" on the shared page: waypoints, written the way they are spoken.
export const pageWords = page => (page.match(/words to expect:\s*(.+)/i)?.[1] ?? '').split(',').map(w => plain(w)).filter(w => w.length > 2).slice(0, 40);

let airports;
export function vocabulary({ lat, lon, codes = [] } = {}, count = 25) {
  airports ??= Airports.load();
  const near = lat === undefined || lon === undefined ? [] : airports.within({ lat, lon }, 600)
    .filter(r => r.airport.size > 1).sort((a, b) => a.km / a.airport.size - b.km / b.airport.size).slice(0, count).map(r => r.airport);
  return [...new Set([...codes.map(c => airports.get(c)).filter(Boolean), ...near].flatMap(airportNames).concat(COCKPIT))];
}
