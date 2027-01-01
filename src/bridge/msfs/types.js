// The aircraft the Flight Simulator copilot can fly. Speeds in knots, for the simulator only.
// flaps: steps of the handle after "up", each with the highest speed for it.
export const TYPES = [
  {
    id: 'c172', name: 'Cessna 172', match: /\bC(essna )?-?172/i, flown: true, castor: false,
    rotate: 55, liftPitch: 8, climb: 76, climbPitch: 7, climbMax: 11, clean: 60, cruise: 95, base: 82, final: 68, slow: 60, floor: 44, gate: [56, 85], ref: 80, takeoffFlaps: 1,
    flaps: [{ name: '10', max: 98 }, { name: '20', max: 84 }, { name: '30', max: 80 }], minRunway: 600, cross: 15,
    limits: { speed: [70, 110], altitude: [1000, 10000] },
  },
  {
    // SR22/SR22T G6: rotate 73, best climb 108, half flaps to 150, full flaps to 110, final 80 to 85 (figures quoted from its handbook)
    id: 'sr22', name: 'Cirrus SR22', match: /\bSR-?22/i, flown: false, castor: true,
    rotate: 73, liftPitch: 8, climb: 110, climbPitch: 8, climbMax: 12, clean: 90, cruise: 140, base: 105, final: 83, slow: 85, floor: 62, gate: [75, 102], ref: 110, takeoffFlaps: 1,
    flaps: [{ name: '50', max: 140 }, { name: '100', max: 100 }], minRunway: 900, cross: 15,
    limits: { speed: [95, 165], altitude: [1200, 12000] },
  },
  {
    // Vision Jet: flown through its own autopilot only (jet.js), never by moving the yoke. Limits from articles, speeds from our recordings.
    // proven: a going around that has worked in the real simulator; until then it is said aloud
    id: 'sf50', name: 'Cirrus Vision Jet', match: /Vision Jet|\bSF-?50\b/i, jet: true, flown: false, castor: true,
    flaps: [{ name: '50', max: 185 }, { name: '100', max: 145 }], gearMax: 205, top: 235, cruise: 190, slow: 100, floor: 88, minRunway: 1000, cross: 15,
    approach: { far: 170, mid: 125, final: 104, over: 97 }, climbPower: 88, away: 90,
    proven: { goAround: false },
    limits: { speed: [110, 230], altitude: [1500, 31000] },
  },
  {
    // Grand Caravan EX: through its own autopilot with the jet's program, no autothrottle, the captain lands. Limits from the type certificate
    // (175 kt, flaps 175/150/125), approach speeds from pilots' crib sheets. idle, climbPower, torque and every climb rate are guesses until the first recording.
    id: 'c208', name: 'Cessna Grand Caravan', match: /Grand Caravan|\bC(essna )?-?208/i, jet: true, prop: true, hands: false, flown: false, castor: false,
    flaps: [{ name: '10', max: 150 }, { name: '20', max: 140 }, { name: '30', max: 115 }], top: 165, cruise: 150, slow: 90, floor: 75, clean: 100, rotate: 72, minRunway: 800, cross: 15,
    approach: { far: 135, near: 125, mid: 110, final: 90, over: 82 }, climbPower: 88, away: 92, torque: 92, idle: 15, sink: 1000,
    climbAt: [[120, 900], [105, 600], [95, 300], [-1, 100]], awayAt: [110, 900, 500],
    proven: { goAround: false },
    limits: { speed: [95, 165], altitude: [1500, 12000] },
  },
];
export const typeOf = title => TYPES.find(t => t.match.test(title ?? '')) ?? null;
