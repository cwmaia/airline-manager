// Words the speech recognition should expect: cockpit talk, and the airports
// near the aircraft and on its route. Without them "Keflavik" was heard as "Gaplovic".
import { Airports } from '../../world/airports.js';

const COCKPIT = ['flaps', 'gear', 'heading', 'runway', 'altitude', 'takeoff', 'go around', 'my controls', 'cockpit lights', 'landing lights', 'strobes', 'beacon', 'flight level', 'LNAV', 'VNAV', 'ILS', 'localizer', 'glideslope', 'autopilot', 'autothrottle', 'autobrake', 'speedbrake',
  'bleeds', 'packs', 'pressurization', 'FMC', 'APU', 'pushback', 'tower', 'descend', 'cleared to land', 'hold short', 'squawk', 'Cessna', 'final approach', 'knots', 'Zibo', 'SimBrief', 'FlyHub'];
const DULL = new Set('international airport airfield regional municipal intercontinental metropolitan domestic county city field base air force memorial new north south east west old the and of de la le do da del den der el los las san saint st'.split(' '));
const plain = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ð/g, 'd').replace(/þ/gi, 'Th').replace(/[^A-Za-z\s-]/g, ' ').replace(/[-\s]+/g, ' ').trim();

// The spoken names of an airport: its city, and its own name without "International Airport".
export function airportNames({ name = '', city = '' }) {
  const own = plain(name).split(' ').filter(w => w.length > 1 && !DULL.has(w.toLowerCase()));
  return [...new Set([own.slice(0, 2).join(' '), plain(city.split(/[,(/]/)[0])])].filter(n => n.length > 3);
}
let airports;
export function vocabulary({ lat, lon, codes = [] } = {}, count = 25) {
  airports ??= Airports.load();
  const near = lat === undefined || lon === undefined ? [] : airports.within({ lat, lon }, 600)
    .filter(r => r.airport.size > 1).sort((a, b) => a.km / a.airport.size - b.km / b.airport.size).slice(0, count).map(r => r.airport);
  return [...new Set([...codes.map(c => airports.get(c)).filter(Boolean), ...near].flatMap(airportNames).concat(COCKPIT))];
}
