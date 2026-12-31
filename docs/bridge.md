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
  Also `gameTime`, `timeScale`, and `airborneAt` / `touchdownAt`: the game times the
  plan's progress runs from 0 to 1, so a bridge can run its own smooth clock.

`GET /api/flightplan.fms?flight=<flightId>`
: the same plan as an X-Plane 11/12 `.fms` file (v1100) to load into the sim's FMS.

`GET /api/events`
: server-sent events: departures, landings, radio calls, influence changes.

## Write

`POST /api/bridge/report` with `mode: "ride-along"` records that the sim watched an AI
flight land (logged in the hub; no pay changes hands, it is the AI pilot's flight):

```json
{ "mode": "ride-along", "flightId": "fl_…", "arrival": { "icao": "EDPC", "landingRateFpm": -90 }, "sim": { "name": "X-Plane 12.4.4", "aircraft": "C172" } }
```

`POST /api/dispatch` `{ "pilotId", "to" }` (a player action, not bridge-only) sends an idle
pilot on an empty positioning flight to any airport in range: the easy way to get a short
hop to ride along with.

### Human-flown jobs (step 4)

Any other `mode` returns 501 for now. Planned body:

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

## X-Plane 12 bridge (ride-along)

`scripts/xplane-ride-along.mjs` talks to X-Plane 12's built-in web API (12.1.1+, on by
default at port 8086; no plugin to install):

```bash
npm start                                   # or TIME_SCALE=2 for quicker hops
node scripts/xplane-ride-along.mjs          # first company flight in progress, C172s first
node scripts/xplane-ride-along.mjs --flight fl_xxx [--server …] [--xplane http://127.0.0.1:8086] [--xplane-dir "C:/X-Plane 12"]
```

Load any aircraft (the Cessna 172 matches the Skylark P4) anywhere, then run it. It:

1. saves the flight's `.fms` plan to `X-Plane 12/Output/FMS plans/` for the cockpit GPS;
2. sets `sim/operation/override/override_planepath[0]` and writes the aircraft's
   `local_x/y/z`, `psi/theta/phi`, `q` and velocities about 30 times a second;
3. follows a path built from the plan (`src/bridge/xplane/ridepath.js`): lined up on the
   departure runway while boarding, takeoff roll, climb, the route at the planned altitude,
   a 3° straight-in final with a flare, rollout and stop;
4. reports the touchdown (vertical speed measured from the sim's own elevation) and hands
   the aircraft back about 20 seconds after it stops. Ctrl+C hands it back at any time.

Position is written as a correction: each tick it reads the sim's lat/lon/elevation with the
matching local coordinates and moves local x/z (and y) by the remaining error, so there is no
need for X-Plane's world-to-local projection. Near the runways height follows the real ground
(`y_agl`); en route it flies the planned MSL altitude but never closer than ~500 ft to terrain.
Speed follows the game clock, so at `TIME_SCALE=2` the C172 flies at twice its speed.

### Aircraft profiles and the systems layer

`src/bridge/xplane/aircraft.js` holds one profile per aircraft type: speeds, flap detents, the panel switches (dataref and index), the autopilot buttons it has, and its checklists. `src/bridge/xplane/systems.js` uses a profile to read the panel and change it one switch at a time: `runChecklist('before takeoff')` skips items already set and calls out the rest, `setFlaps('20')` refuses above the flap limit speed, and `engage('nav')` presses an autopilot mode only when it is off (the buttons toggle).

`node scripts/xplane-panel.mjs` prints the loaded aircraft's panel; add `--checklist "before start"` to run one. Profiles so far: Cessna 172 SP and 172 SP G1000.

### Crew room (settings and SimBrief)

`npm run crew` starts the crew room on http://localhost:8090 (127.0.0.1 only). Settings (SimBrief username or pilot ID, career service, X-Plane folder and web API, aircraft) are saved in `~/.afk-crew/settings.json` (override with `CREW_SETTINGS`); no passwords are stored. "Fetch latest SimBrief plan" downloads the OFP as JSON, and "Send to X-Plane" writes `Output/FMS plans/<FROM><TO>.fms` and sets fuel and payload, only while the aircraft is parked.

### Talking crew

`npm run talk` (or double-click `talk.cmd`) puts Claude in the cockpit: it listens, answers, calls out and does what the captain asks, in a window on http://localhost:8091 (127.0.0.1 only).

Once: `npm run talk:setup` installs the speech engine in `voice/` and two models (about 800 MB, checksums pinned) in `~/.afk-crew/models`. For a talk button in X-Plane, copy `voice/afk-crew.lua` into FlyWithLua's `Scripts` folder and bind "Talk to the crew (hold)". The Anthropic API key is entered in the window and kept in `~/.afk-crew/claude-key`; the page never gets it back.

It joins whichever simulator is running. Each one is a `cockpit.js` with the same few things (readings, small orders, the program that flies), and nothing in `src/crew/voice` knows more about it:

- `src/bridge/xplane/cockpit.js`: X-Plane's web API. The checklists, cabin callouts and small orders are for the Zibo 737.
- `src/bridge/msfs/cockpit.js`: Microsoft Flight Simulator, through the copilot program that flies there (see "Flight Simulator").

The captain can repeat what a controller said: "tower says turn left heading 270, descend 2,000". Plain instructions become orders at once and are read back; the rest goes through Claude. The crew does not hear or see ATC itself. The talk key (right Ctrl, or another in the settings) works while the simulator is in front; `src/crew/voice/key.js` asks Windows about that one key only.

- `src/bridge/xplane/watch.js` turns dataref names into plain values. A value that can't be read is left out.
- `src/crew/voice/checks.js` holds the checks as plain functions: `pushCheck(state, plan)`, `takeoffCheck`, `cabinCheck(state, fieldFt)`, `stableCheck`. Items are `{ id, ok, say, fix }` where `ok` is `true`, `false` or `null` for "couldn't be checked"; never treat `null` as a pass.
- `src/crew/voice/callouts.js` makes the spoken callouts from fixed rules, so they work without Claude or the internet.
- `src/crew/voice/initiative.js` decides when the crew speaks up unasked. Fixed rules pick the moment and the tasks, and watch until each task is done; Claude finds the words. Nothing during takeoff, landing or below 3,000 ft above the ground (1,500 ft on a circuit without a plan).
- `src/crew/voice/memory.js` gives Claude its knowledge at every start: `src/crew/voice/handbook.md` (lessons for everyone), `~/.afk-crew/handbook.md` (about the captain and career, never in the repository) and the logbook `~/.afk-crew/logbook.jsonl`, which the crew writes. New lessons go in a handbook; anything safety-critical also becomes a check in `checks.js`.
- `src/crew/voice/vocabulary.js` tells the speech recognition what to expect: cockpit words, and the names of airports near the aircraft and on the route.
- `src/crew/voice/orders.js` is the fixed list of what can be ordered by voice, with limits. Plain phrases ("flaps five", "heading two seven zero") are understood there without Claude; the rest goes through Claude's `order` tool, which works only when the captain has just spoken. Takeoff, taxi and landing elsewhere are read back and wait for a spoken yes, which only the captain can give. Stop, go around and "my controls" never wait.
- `src/bridge/xplane/hands.js` does the small things itself (lights, flaps, gear, autopilot windows) and reads them back. While the copilot program is at work it touches only lights.
- `src/crew/voice/copilot.js` sends the rest to the copilot program over its pipe (see "Orders"), starts it when needed and finds it again after a restart.
- `src/crew/voice/notebook.js` links the app to the project. The notebook is a private git repository cloned to `~/.afk-crew/notebook` with `handbook.md`, `logbook.jsonl` and `answers/`; without it the handbook and logbook stay in `~/.afk-crew`. `ask_project` sends a question with `claude -p --cloud <session>` (the PC's own Claude Code login) and the answer comes back as `answers/<id>.md`. A file in `say/` is spoken once, and `conversation.jsonl` records what was said in the cockpit.
- Another program can have lines spoken by appending `{"t": <ms>, "text": "..."}` lines to `~/.afk-crew/copilot-feed.jsonl`.

The Sound section of the window picks the microphone and the speaker separately, with a test for each, and remembers them on the PC. If a chosen device is unplugged, the Windows default is used until it comes back. So that the crew does not hear itself through speakers, only urgent callouts are spoken while the talk button is held.

### Airliners: Boeing 737-800 and Airbus A330-300

`scripts/xplane-jet.mjs` flies X-Plane's own two airliners from a SimBrief plan, and also the freeware Zibo 737-800X, which has its own buttons and flight computer (`zibo.js`; no files of the add-on are kept here).

```bash
npm run jet -- --check   # look only: are all the buttons and readings there? prints the CDU screen
npm run jet -- --selftest # parked, engines running: moves each control a little and reports what answers
npm run jet -- --load    # parked: route file, fuel, payload, and the route into the flight computer
                         # add --arr 18 or --dep 12 to change runway, --direct to skip the SID and STAR
npm run jet -- --practice 12 --arr 18   # NEW flight on a 12 nm final, to practise landings
                         # --at CYYZ --arr 23 instead of the plan's airport
npm run jet -- --circuit --at CYYZ --arr 23   # lined up there: take off, once around, land
                         # add --stand "Gate 9" to choose the stand, --no-taxi to stop on the runway
npm run jet -- --taxi-out # after the pushback: taxi to the departure runway, line up, parking brake on
                         # add --dry to print the route and move nothing
npm run jet -- --taxi-in # standing on a taxiway after landing: taxi on to the stand and shut down
npm run jet              # lined up, engines running; or airborne, to take over mid-flight
```

- `fmc.js` programs the flight computer by reading the CDU screen, pressing the key beside the words it needs, and checking the result.
- `navdat.js` finds the arrival runway's ILS in X-Plane's `earth_nav.dat`.
- `jetflight.js` makes the decisions and has no simulator code. Hand-flown takeoff; autopilot at 500 ft with LNAV on the flight computer's route; level change up; a 3 degree path down in vertical speed; heading mode onto a 13 nm final; ILS; autopilot off at 100 ft; hand-flown flare, full reverse to 60 kt, and only as much brake as the chosen exit needs. It rejects a takeoff with uneven engines, falls back to heading mode when LNAV goes the wrong way, and goes around once from an approach that is not stable at 500 ft.
- `taxi.js` picks an exit it can slow down for, a stand that fits the aircraft and the shortest way there on the airport's taxi network (`apt.dat` rows 1201, 1202, 1300, 1301), then steers with the nosewheel at 28 kt or less (FlyHub scores taxiing under 30), slower in turns. Brakes are squeezed on by the slowdown they give (about 1 m/s² while taxiing), so an aircraft with fierce brakes is not jerked to a stop. It stops and hands over when it is 12 m off the line or not moving.
- `taxiout.js` does the way out: from where the nose points after the pushback to the start of the departure runway, never along a runway. It calls out runways it crosses but does not stop for them, and it does not see aircraft in the air.
- Clear of the runway it runs the `after landing` checklist; at the stand it sets the parking brake and runs `parking` (737 only so far).
- `selftest.js` holds the parked test (`--selftest`) and the slow roll (`--rolltest`), for an aircraft we have not flown yet.
- `~/.afk-crew/landing-<time>.csv` records the takeoff and climb, and every step from 4,000 ft to the stand, for tuning.
- `test/jetflight.test.js` flies whole trips against a rough jet model with toggle buttons like X-Plane's.

Limits: speeds are typical figures scaled by weight, for the simulator only. Vertical navigation is the copilot's own, not the FMC's VNAV. No SIDs, STAR altitude limits or terrain check: the last 16 nm start at 3,000 ft above the field, so pick airports without high ground nearby. Taxiing waits for aircraft that X-Plane reports as traffic and skips stands they occupy, but it cannot see vehicles or the parked aircraft the scenery draws at gates: choose another one with `--stand`. It parks with the nosewheel on the stand point and avoids stands that overlap a neighbour when it can. The A330's route loading and the hand-flown gains still need a live test.

### Checks and faster time

`--gate-check` (before the pushback) and `--takeoff-check` read the Zibo's own values
(`src/bridge/xplane/watch.js`) and judge them with `src/crew/voice/checks.js`. The flight
runs the takeoff check itself and stays on the ground if an item is wrong or cannot be read;
`--looked "item,item"` passes items the captain has checked by eye. In the air
`src/bridge/xplane/guard.js` watches the result, not the switches: a cabin that does not
pressurize holds the flight at 10,000 ft until it has been healthy for two minutes, and a
centre tank that does not empty is called out. `--cruise-x 2` runs time at 2x in a calm
cruise only; a freeze, a cabin problem or the coming descent brings back normal time.
Everything the copilot says also goes to `~/.afk-crew/copilot-feed.jsonl`.

### Orders

`npm run jet -- --serve` waits for orders on a named pipe (`\\.\pipe\afk-copilot`, on Linux
`afk-copilot.sock` in the temp folder, or `COPILOT_PIPE`), one JSON object per line. A second
one ends at once. It starts the copilot program for each job as a process of its own
(`src/bridge/xplane/desk.js`, log in `~/.afk-crew/copilot.log`), so a flight goes on when the
pipe, the crew app or the desk is lost.

Every order `{id, do, ...}` gets `{id, ok, say}`. News: `{event: "say", say}`,
`{event: "state", flying, phase}` (also on connecting) and `{event: "done", job, ok}`.

| do | fields | |
| --- | --- | --- |
| `status` | | where we are |
| `prepare` | `from, to, dep, arr` | runs the takeoff check and says what is missing; moves nothing |
| `takeoff` | `from, to, dep, arr, missed`, or none | lined up, engines running; checks again, then goes after 20 s. Without places: those of `prepare`, or the SimBrief plan |
| `taxi` | `to: "runway"` or a stand | |
| `altitude`, `speed`, `heading` | `to` | climb and cruise only; heading is magnetic |
| `resume` | | back to the route and its altitude |
| `land` | `airport, runway` | lands there from where we are; the airport may be left out |
| `go_around` | | on final |
| `stop` | | rejects the takeoff below 80 kt, stops a taxi |
| `my_controls` | | the copilot lets go; the autopilot stays as it is |

Flaps, gear and engines are refused: the copilot moves flaps and gear itself. It goes no lower
than the plan's cruise altitude or 10,000 ft, whichever is lower, because it has no map of the hills.

### Flight Simulator

`node scripts/msfs-copilot.mjs --watch` only reads and records a flight to `~/.afk-crew/msfs-flight-*.csv`; it cannot move anything. `src/bridge/msfs/types.js` holds the speeds and flaps of each aircraft; one that is not in it is only watched. `src/bridge/msfs/taxi.js` finds a way over the simulator's taxiways and stops at every hold line; order `{"do":"taxi","airport":"BIRK","to":"runway 19","via":["E"]}`, then `resume` when cleared to cross. The Cirrus numbers and the taxi routes are only tested offline so far.

The copilot program for Microsoft Flight Simulator owns the connection to the simulator. It opens a named pipe with `openLine` from `src/bridge/msfs/line.js` (`\\.\pipe\afk-copilot-msfs`, or `MSFS_COPILOT_PIPE`), and the talking crew joins it. `line.js` has no dependencies.

```js
const line = await openLine({
  hello: { aircraft: 'Cessna 172', can: ['heading', 'altitude', 'speed', 'land', 'status'], limits: { speed: [60, 140], altitude: [500, 13000], flaps: [0, 10, 20, 30] } },
  onOrder: async o => ({ ok: true, say: 'Turning' }),
});
line.readings({ simTime, lat, lon, altFt, aglFt, iasKt, gsKt, vsFpm, headingMag, onGround, paused, engines: [true] });
line.state(true, 'cruise');
line.say('Turning final');
```

- Send `readings` two to ten times a second. Other names: `windKt`, `windDir`, `fuelKg`, `massKg`, `flaps`, `gear`, `parkingBrake`, `beacon`, `autopilot`, `selAltFt`, `selHeading`, `selSpeed`. Leave out what can't be read, so that it counts as unknown. After three seconds of silence the crew stops trusting the old ones.
- Orders are those under "Orders", plus `turn: "left"` or `"right"` with a heading: turn that way or refuse. Only what is in `can` is sent, and always `stop`, `go_around` and `my_controls`. Answer within three seconds with what was started, not when it is finished.
- `limits` only keeps misheard numbers out. The program itself must refuse what is unsafe: ground, stall, too much bank or wind.
- `my_controls`: the captain may have no yoke, so leave the aircraft's own autopilot holding it, or pause the simulator.

#### The Cessna 172 copilot

`scripts/msfs-copilot.mjs` flies the Cessna 172 G1000 in Microsoft Flight Simulator 2024 through `node-simconnect` (LGPL, no simulator SDK files). It touches nothing until an order comes. Add `--joystick` only when the captain really has one connected: without it, "my controls" in the air leaves the autopilot flying or pauses the simulator.

- `sim.js` is the connection, `pilot.js` the flying (no simulator code), `copilot.js` the orders, the autopilot and the handover. `test/msfs.test.js` flies whole trips against a rough model.
- `takeoff` works only when lined up, engine running, with a wind it can handle; `resume` in the air means "you have control". `--order '{"do":"nav"}'` asks the aircraft's autopilot to follow the G1000's flight plan (not tried in flight yet).
- `{"do":"brief","plan":"C:/…/flight.PLN"}` flies a saved Flight Simulator VFR plan along its magenta line. The file holds only the runways and the pattern (type, distance, height), so `route.js` works out the corners the way the simulator's planner does: ICLB, PTRN1, EDWND, DWIND, BASE, FINAL, or for the reverse teardrop TRDP1 to TRDP4 before BASE. When the file names no side, `side` says it (left if left out, which is the planner's automatic choice; not confirmed for loaded files). Every leg is checked against public elevation data (not buildings) and one with less than 400 ft to spare within 0.3 nm is refused. The autopilot holds heading and height between the corners; base, final and landing are flown by hand. Not flown in the simulator yet.
- `brake_test` (or say "brake test") while the captain rolls at 10 to 20 knots: brakes to a stop and says how well it worked.
- `brief` before takeoff (`from`, `dep`, `airport`, `runway`, `cruise`, `alternate`, `missed: { side, wide }` in metres) settles the whole flight; then "take off" is enough. Spoken words, chat orders, the stick and the centred controls work as described for the Vision Jet. The stick is found by itself, `--joystick` is not needed.
- Limits: no map of the hills (it climbs when the ground is within 600 ft), no taxiing yet, runways without displaced thresholds, wind known only where the aircraft is.

#### The Vision Jet program

The same script flies the Cirrus Vision Jet with `src/bridge/msfs/jet.js`, and it is the only program that may do so. It owns the pipe, so a second one stops at once. Never swap or restart it in the air. **The ILS approach has been flown once in the simulator, with the captain landing. Landing by hand (`touchdown.js`) has only been tested offline, and only `--practice` allows it: free flight, never a career mission.**

- It works the jet's own autopilot and the power (its own autothrottle where it has one), and without `--practice` it never steers with the yoke. It centres the controls when it starts, stops, hands over, or takes over, and after a pause if it finds them turned. The captain lands.
- Taking over: move the stick clearly (`stick.js`), switch the autopilot off, or say "my controls". None of the first two needs the voice app. A bank or a low speed that it can't stop pauses the simulator.
- `brief` on the ground settles everything: `{"do":"brief","airport":"PA88","runway":"05","route":[["BRNDN",39.49717,-79.53023]],"alternate":"KCKB","goals":"..."}`. Then `resume` flies the route and `land` needs no more words. In the air it asks only for what the captain must do or see.
- Spoken words arrive as `{"do":"heard","text":"..."}` and only this program decides (`heard.js`). What is not about flying gets `pass: true`. It flies only after "your controls" or "resume"; until then heading, altitude, speed and landing are refused.
- An order passed on from a chat needs `"from":"chat"` (`--order` adds it) and `"at"`, the time it was written. Old, overtaken or low-altitude ones are refused, and "my controls" is never taken from there.
- It never climbs or descends by itself before the captain says it is cleared ("we have clearance", "cleared for the approach", or an altitude). It asks, holds the height, and asks again.
- `--practice --lesson KRIC,34,110.7,4000` flies a whole practice circuit without a word: lined up on the runway it takes off by itself (otherwise the captain does, and lets go of the stick), and it does the rest until the jet has slowed to 12 knots; then it says "Your controls" and the captain taxis. The stick or "my controls" ends it, and it does not take the jet back.
- With `--practice` it switches the autopilot off at about 400 feet, lands and brakes. Say "test the controls" above 3,000 feet first: it measures how the jet answers. The stick or "my controls" ends the landing at once, "I land" keeps it for the captain.
- In cruise the captain may turn the altitude knob and set vertical speed or climb by speed on the panel: the program flies to that altitude and keeps that rate. The heading knob and the power lever also win. On an approach the altitudes are the program's.
- A clearance that the radio half understood ("December maintained ten thousand") is flown at once and said back; a bare altitude is asked back and needs a yes.
- Below 3,000 feet the log names the aircraft nearby, and the captain's levers whenever one moves.
- `--autopilot-to 300` leaves the autopilot on to that height instead of the usual 200 feet (150 is the lowest). When it goes off by itself earlier, the height is logged and the landing goes on by hand.
- "Cruising speed" holds the plan's true airspeed (`tas` in the briefing, else 250 knots). "Start the engines" is answered: the start is the captain's.
- `--land` lets it land by hand outside practice. Not in a career mission until several good landings in free flight.
- Going around is announced as untried until `proven` in `types.js` says otherwise. `terrain.js` reads ground heights from public elevation tiles; without them an approach needs a `safe` altitude.

### Flying a visual pattern from a .PLN

The file only names the runways, the pattern type, its distance and its height. `src/bridge/msfs/route.js` works out the points the way the simulator's planner does. All nine entries and eight departures of the planner are supported; a type it does not know is refused by name. The briefing logs where each point lies from its field, so it can be held against the map before takeoff.

- Only the captain decides to go around. The pilot says what it sees ("5 metres left", "too fast") and keeps landing.
- "I'll land" asks for a handover call at 200 feet, "you land" takes that back.
- "Next point" goes straight to the next one. The pilot also does this by itself when a point only gets further away, and says that it missed it.
- Faster simulation speed is for the long legs. The pilot asks for normal speed well before the pattern.
