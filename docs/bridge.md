# Sim bridge contract (v1)

The game server knows nothing about any simulator. A bridge (an X-Plane plugin, a
small desktop app, later an MSFS SimConnect client) talks to these HTTP routes.
All times are game-clock milliseconds since the Unix epoch; the clock may run faster
than real time (`timeScale`).

## Read

`GET /api/bridge/info`
: bridge version, game time, time scale, aircraft types with `simClass` and an
  `icaoHint` for picking a sim model (EC35, DHC6, CRJ7), and the airlines with colors.

`GET /api/bridge/flights[?airline=<id>][&near=<ICAO>&radiusKm=<n>]`
: every flight in progress with `lat`, `lon`, `altFt` (MSL), `headingDeg`,
  `groundSpeedKt`, `phase` (`boarding`, `climb`, `cruise`, `descent`, `taxi-in`),
  `progress` (0 to 1), `callsign`, `pilot`, `from`, `to`, `departAt`, `arriveAt`.
  Positions follow the great circle; poll about once a second and interpolate.

`GET /api/bridge/flight?id=<flightId>`
: one flight plus both airports and its full flight plan (`plan.waypoints` with
  lat/lon/altitude, runways, cruise altitude, top of climb and descent), for ride-along.

`GET /api/flightplan.fms?flight=<flightId>`
: the same plan as an X-Plane 11/12 `.fms` file (v1100) to load into the sim's FMS.

`GET /api/events`
: server-sent events: departures, landings, radio calls, influence changes.

## Write (step 4)

`POST /api/bridge/report` returns 501 for now. Planned body:

```json
{
  "jobRef": "<id of a job the human accepted in the hub>",
  "mode": "assisted | manual",
  "departure": { "icao": "SBGR", "time": 0, "fuelKg": 0 },
  "arrival":   { "icao": "SBRJ", "time": 0, "fuelKg": 0, "landingRateFpm": -140 },
  "phasesHandFlown": ["takeoff", "approach", "landing"],
  "track": [[0, -23.43, -46.47, 2459]]
}
```

The server will check the track against the job (right airports, plausible times and
speeds) before paying.
