// All tuning numbers live here. They are this game's own values.

// fuelKgH: average burn. climbFpm/descentFpm: for the flight-plan profile.
// minRunwayM: shortest runway it will use (helicopters need none).
export const AIRCRAFT_TYPES = {
  skylark: {
    id: 'skylark', name: 'Skylark P4', kind: 'piston', simClass: 'single-piston', icaoHint: 'C172', rules: 'VFR',
    cruiseKmh: 205, cruiseAltFt: 5500, rangeKm: 1000, seats: 3, cargoKg: 120,
    price: 95_000, costPerKm: 1.6, turnaroundMin: 6, minRank: 0,
    fuelKgH: 28, climbFpm: 600, descentFpm: 500, minRunwayM: 450,
    blurb: 'Four-seat single piston (Cessna 172 class). The one to fly yourself in the sim.',
  },
  wren: {
    id: 'wren', name: 'Wren R4', kind: 'helicopter', simClass: 'helicopter-light', icaoHint: 'EC35',
    cruiseKmh: 230, cruiseAltFt: 1500, rangeKm: 520, seats: 4, cargoKg: 350,
    price: 140_000, costPerKm: 2.4, turnaroundMin: 8, minRank: 0, rules: 'VFR',
    fuelKgH: 120, climbFpm: 900, descentFpm: 700, minRunwayM: 0,
    blurb: 'Light helicopter. Short hops, lands anywhere, back in under an hour.',
  },
  kestrel: {
    id: 'kestrel', name: 'Kestrel T12', kind: 'turboprop', simClass: 'turboprop-twin', icaoHint: 'DHC6',
    cruiseKmh: 450, cruiseAltFt: 16000, rangeKm: 1800, seats: 12, cargoKg: 1500,
    price: 450_000, costPerKm: 6, turnaroundMin: 15, minRank: 0, rules: 'IFR',
    fuelKgH: 300, climbFpm: 1500, descentFpm: 1500, minRunwayM: 800,
    blurb: 'Twin turboprop. Regional workhorse for islands and short strips.',
  },
  albatross: {
    id: 'albatross', name: 'Albatross J50', kind: 'jet', simClass: 'regional-jet', icaoHint: 'CRJ7',
    cruiseKmh: 780, cruiseAltFt: 33000, rangeKm: 3600, seats: 50, cargoKg: 5000,
    price: 2_400_000, costPerKm: 30, turnaroundMin: 30, minRank: 2, rules: 'IFR',
    fuelKgH: 1500, climbFpm: 2200, descentFpm: 2000, minRunwayM: 1500,
    blurb: 'Regional jet. Needs a Captain. Big money, long legs.',
  },
};

// Hours flown needed for each rank, and wage per flight hour.
export const RANKS = [
  { id: 0, name: 'Cadet', hours: 0, wage: 60 },
  { id: 1, name: 'First Officer', hours: 10, wage: 110 },
  { id: 2, name: 'Captain', hours: 40, wage: 200 },
  { id: 3, name: 'Senior Captain', hours: 120, wage: 320 },
];
export const rankFor = hours => [...RANKS].reverse().find(r => hours >= r.hours);

export const FOCUSES = {
  money: 'Best profit per hour',
  pax: 'Passenger jobs first',
  cargo: 'Cargo jobs first',
  influence: 'Deliver to the airline\'s target airports',
  explore: 'Visit airports the airline has never served',
};

export const ECONOMY = {
  startingFunds: 600_000,
  paxBase: 90, paxPerKm: 1.6,          // per passenger
  cargoBase: 40, cargoPerKmPer100kg: 1.1,
  shortHopKm: 150, shortHopBonus: 1.3, // pacing: short hops pay a bit more per km
  jobExpireHours: 6,
  jobsPerAirport: 14,
  hireFeeWeeks: 1,                     // hire fee = 1 week of 20 flight hours at the starting wage
  sellBackRate: 0.6,
  dutyHoursBeforeRest: 10, restHours: 3,
};

export const INFLUENCE = {
  lastWeekWeight: 0.4,        // score = this week + 40% of last week
  minScoreToHold: 2_500,
  holdRank: 1,                // airline needs a First Officer or better who landed there this week
  capPerPilotPerWeek: 150_000,
  holderFee: 0.04,            // 4% of other airlines' delivered pay at a held airport
  weekStartsDay: 1,           // Monday 00:00 UTC (game clock)
};

export const JOB_TAGS = {
  pax: ['tourists', 'business trip', 'family visit', 'surf trip', 'wedding guests', 'crew change', 'concert fans'],
  cargo: ['mail', 'spare parts', 'fresh fish', 'medicine', 'electronics', 'flowers', 'coffee beans'],
  heli: ['medical transfer', 'offshore crew', 'city shuttle', 'film crew', 'park rangers'],
};

export const PERSONALITIES = [
  { id: 'steady', label: 'Steady', voice: 'calm, dry, by the book' },
  { id: 'hotshot', label: 'Hotshot', voice: 'cocky, loves short fields and big tips' },
  { id: 'chatty', label: 'Chatty', voice: 'friendly, tells passengers stories, overshares on the radio' },
  { id: 'penny', label: 'Penny-pincher', voice: 'counts every cent, complains about fuel prices' },
  { id: 'wanderer', label: 'Wanderer', voice: 'curious, always wants to see a new airport' },
  { id: 'grump', label: 'Grump', voice: 'grumbles about everything, secretly loyal' },
];

export const FIRST_NAMES = ['Ana', 'Bruno', 'Clara', 'Davi', 'Elena', 'Felix', 'Gaia', 'Hugo', 'Iris', 'Joao', 'Kai', 'Lena', 'Marco', 'Nina', 'Otto', 'Paula', 'Quinn', 'Rafa', 'Sofia', 'Theo', 'Uma', 'Vito', 'Wes', 'Yara', 'Zeca', 'Maya', 'Leo', 'Bia', 'Caio', 'Tess'];
export const LAST_NAMES = ['Alves', 'Brandt', 'Costa', 'Duarte', 'Eriksen', 'Fontes', 'Gallo', 'Hart', 'Ito', 'Jansen', 'Klein', 'Lopes', 'Moreau', 'Nakamura', 'Okafor', 'Prado', 'Quiroga', 'Rocha', 'Silva', 'Torres', 'Ueda', 'Vega', 'Wolfe', 'Xavier', 'Young', 'Zanetti'];

export const RIVALS = [
  { name: 'Gullwing Express', color: '#d6336c', focus: 'money' },
  { name: 'Tidewater Cargo', color: '#7048e8', focus: 'cargo' },
];
