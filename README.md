# Airline manager (working title)

A persistent airline-management game. **AFK Air** is the first airline in it.
Your airline runs itself: AI pilots pick jobs and fly them on real routes between
real airports, compete with rival airlines for airport influence, and report in the
crew room. A flight simulator bridge (X-Plane 12 first) comes next, so you can ride
along in your crew's flights. This repo is **step 1: the server and the pixel hub, no sim yet.**

![hub](docs/hub.png)

## Run it

Needs Node 22.13 or newer (uses the built-in `node:sqlite`).

```bash
npm install
npm start            # real time, http://localhost:8080
npm run dev          # 60x speed: one game hour per real minute
npm test
```

Open the hub, name your airline, pick a hub airport, and watch.

Configuration is through environment variables or a `.env` file; see `.env.example`.

## AI pilots

Each time a pilot is free, the server builds a short menu of **legal** flight plans
(jobs that fit the aircraft, within range, priced with real costs) and asks the
pilot's brain to pick one and write a radio call. The model can only choose from the
menu, so it can't invent jobs, overload a plane or spend money.

Brains, switchable live in the hub (AI pilots panel) or with `AI_PROVIDER`:

| Provider | What it needs | Notes |
|---|---|---|
| `anthropic` (default) | `ant auth login` once, or `ANTHROPIC_API_KEY` | Model `claude-opus-5-5` at low effort; change with `ANTHROPIC_MODEL` / `ANTHROPIC_EFFORT`. Capped at `AI_MAX_CALLS_PER_HOUR` (120). |
| `claude-code` | [Claude Code](https://code.claude.com) installed and signed in with your Claude plan | Runs `claude -p` on your machine, so decisions use your Pro/Max login and its usage limits, not an API key. For your own testing only: Anthropic's terms don't allow routing other players' requests through a subscription login, so use `anthropic` once friends play. `CLAUDE_CODE_MODEL` (alias like `sonnet`, blank = CLI default), `CLAUDE_CODE_EFFORT`. |
| `ollama` | [Ollama](https://ollama.com) running, `ollama pull llama3.2` | Free, local. `OLLAMA_URL`, `OLLAMA_MODEL`. |
| `rules` | nothing | Deterministic scoring by focus and personality. |

Any failure (no credentials, timeout, bad JSON, refusal, hourly cap reached) falls
back to the rule-based brain for that decision and backs off for a minute (ten after
an auth error). Rival airlines always use the rules brain, so they cost nothing.

## Game rules (step 1 numbers, all tunable in `src/world/catalog.js`)

- **Aircraft:** Wren R4 helicopter (short hops, under an hour), Kestrel T12 turboprop, Albatross J50 regional jet (needs a Captain).
- **Jobs:** generated per airport from the OurAirports dataset, weighted to short legs and bigger airports, expiring after a few hours. Passenger and cargo, with short-hop and remote-strip bonuses.
- **Pilots:** rank up by flight hours (Cadet, First Officer at 10 h, Captain at 40 h, Senior Captain at 120 h), are paid per flight hour, and rest 3 h after a 10 h duty day. Each has a personality and a focus you set: money, pax, cargo, influence (your target airports) or explore.
- **Influence:** every delivered job adds its pay as influence at the arrival airport (capped at $150k per pilot per airport per week). Score = this week + 40% of last week. You hold an airport with first place, at least $2,500, and a First Officer or better landing there this week or last. Holders take 4% of other airlines' job pay there. Weeks reset Monday 00:00 UTC on the game clock.
- **Rivals:** two rule-based airlines open near your hub and grow their fleets over time.

## Layout

```
src/server.js           HTTP API, static hub, server-sent events, tick loop
src/game.js             the world: airlines, pilots, aircraft, flights, money, influence
src/world/              airports + spatial index, job board, influence ledger, clock, catalog (tuning)
src/pilots/planner.js   builds the menu of legal flight plans
src/pilots/decider.js   provider layer with budget, back-off and rules fallback
src/pilots/providers/   anthropic.js, ollama.js, rules.js
src/bridge/routes.js    sim-agnostic bridge API (see docs/bridge.md)
public/                 the pixel hub (plain HTML/CSS/JS, no build)
data/airports.json      large + medium airports and small ones with scheduled service
scripts/import-airports.mjs  rebuilds data/airports.json from OurAirports
```

Airport data: [OurAirports](https://ourairports.com/data/), public domain.

## Roadmap

1. **Server and hub** (this).
2. **Ride-along in X-Plane 12:** a plugin reads `/api/bridge/flights` and moves your aircraft along any company flight.
3. **LLM crew chat and Telegram.**
4. **Assisted and manual jobs:** the bridge reports human flights to `/api/bridge/report`.
5. **Your fleet as traffic around you (XPMP2), then friends join.**
