# Airline manager

Original airline-management game (owner's airline: AFK Air). Not a clone of any
existing game: tune numbers fresh, never copy another game's values, names or art.

- Node 22.13+, ESM, no build step. Only runtime dependency: `@anthropic-ai/sdk`.
- `npm test` runs node:test suites in `test/`. `npm run dev` runs at 60x speed.
- Keep `src/game.js` sim-agnostic. Simulator code goes behind `src/bridge/` and docs/bridge.md.
- AI pilots only choose from the planner's legal options; never let a model mutate state directly.
- All tuning numbers live in `src/world/catalog.js`.
- The hub is plain HTML/CSS/JS in `public/` with the pixel look (Pixelify Sans, Press Start 2P, chunky borders).
