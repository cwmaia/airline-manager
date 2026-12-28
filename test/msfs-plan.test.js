import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan, gaps, position } from '../src/bridge/msfs/plan.js';
const wrapIn = x => `<?xml version="1.0"?><SimBase.Document><FlightPlan.FlightPlan>${x}</FlightPlan.FlightPlan></SimBase.Document>`;

test('a direct VFR plan as the EFB saves it: no cruise altitude', () => {
  const p = parsePlan(wrapIn('<DepartureID>BIRK</DepartureID><DestinationID>BIKF</DestinationID><FPType>VFR</FPType><CruisingAlt>-1.000</CruisingAlt><DepartureDetails><RunwayNumberFP>19</RunwayNumberFP><DepartureVisualPattern><VisualPatternDistance>0.950</VisualPatternDistance><VisualPatternAltitude>1000.000</VisualPatternAltitude></DepartureVisualPattern></DepartureDetails><ArrivalDetails><RunwayNumberFP>28</RunwayNumberFP></ArrivalDetails><ApproachDetails><ApproachVisualPattern><ApproachVisualPatternType>Long Final</ApproachVisualPatternType><VisualPatternDistance>0.950</VisualPatternDistance><VisualPatternAltitude>1000.000</VisualPatternAltitude></ApproachVisualPattern></ApproachDetails>'));
  assert.equal(p.from, 'BIRK'); assert.equal(p.departure.runway, '19'); assert.equal(p.arrival.runway, '28'); assert.equal(p.cruiseFt, null);
  assert.deepEqual(p.approach.pattern, { type: 'Long Final', distanceNm: 0.95, heightFt: 1000 }); assert.deepEqual(gaps(p), ['cruise altitude']);
});
test('an instrument plan: SID, STAR, approach, fixes and limits', () => {
  const p = parsePlan(wrapIn(`<FPType>IFR</FPType><DepartureID>AAAA</DepartureID><DestinationID>BBBB</DestinationID><CruisingAlt>9000</CruisingAlt><DepartureDetails><RunwayNumberFP>8</RunwayNumberFP><RunwayDesignatorFP>LEFT</RunwayDesignatorFP><DepartureFP>ABC1A</DepartureFP><TransitionFP>XYZ</TransitionFP></DepartureDetails><ATCWaypoint id="FIXAA"><ATCWaypointType>Intersection</ATCWaypointType><ICAO><ICAORegion>K5</ICAORegion><ICAOIdent>FIXAA</ICAOIdent></ICAO><Alt1FP>5000</Alt1FP><AltDescFP>ALT_DESC_AT_OR_ABOVE</AltDescFP><SpeedMaxFP>-1</SpeedMaxFP></ATCWaypoint><ATCWaypoint><ATCWaypointType>User</ATCWaypointType><WorldPosition>S52° 30' 0.00",W13° 15' 0.00",+006000.00</WorldPosition><ICAO><ICAOIdent>MY POINT</ICAOIdent></ICAO></ATCWaypoint><ArrivalDetails><RunwayNumberFP>27</RunwayNumberFP><ArrivalFP>STR2</ArrivalFP></ArrivalDetails><ApproachDetails><ApproachTypeFP>ILS</ApproachTypeFP><RunwayNumberFP>27</RunwayNumberFP><SuffixFP>Z</SuffixFP></ApproachDetails>`));
  assert.deepEqual(p.departure, { runway: '08L', sid: 'ABC1A', transition: 'XYZ' }); assert.deepEqual(p.route.map(f => f.id), ['FIXAA', 'MY POINT']);
  assert.equal(p.route[0].altFt, 5000); assert.equal(p.route[0].maxKt, undefined); assert.deepEqual(p.route[1].at, { lat: -52.5, lon: -13.25, altFt: 6000 });
  assert.equal(p.arrival.star, 'STR2'); assert.deepEqual(p.approach, { type: 'ILS', runway: '27', suffix: 'Z' }); assert.deepEqual(gaps(p), []);
});
test('not a plan, and a broken position', () => { assert.throws(() => parsePlan('<a/>')); assert.equal(position('here'), null); });
