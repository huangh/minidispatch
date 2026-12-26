# minidispatch

A small game about running one subway line. Something goes wrong, trains bunch
up, riders wait. You hold trains at stations to space them out again.

## Play

Open `index.html` in a browser. That's it: no install, no build, no server.
Everything runs client side.

- Start with **level 1, First trains**: an early morning where trains leave the yard one at a time
  (the strip under the map shows when). The yard moves each game: usually an end of the line,
  sometimes a middle stop, which sends trains out both ways. Levels 2-4 are busier scenarios.
- **Tap a train** to select it (tap again to drop it), or **drag a box** around several
  (on a phone: press **Box select** first, so the page still scrolls normally).
- A tap selects only that train; shift-click (or Box select) for several. Orders go to selected trains only.
- Pick a hold time with **− / +**, then **Hold** (same for all) or **Cascade hold**
  (lead train 1x, next 2x, next 3x... per direction). A running train is held at its next stop.
- **Express** runs a train through the next 1-4 stations to make up time; riders for those
  stations ride on and are charged extra time. **Release** cancels holds and express orders.
- **Phone held upright:** the map turns vertical, with the line down the left side (or the right:
  a setting on the start screen). Rotate any time; the game carries on as it was.
- **Key** explains every mark on the map; tapping a train explains its current marks.
- **Space** pauses. **1-4** change speed. **H / C / R** are the commands, **Esc** clears.
- Tap a **station** to see its recent dwells. In **hard mode** crowding is hidden:
  tapping a station asks staff, who report back after a delay.
- **Every shift is different:** the time, the train and the cause of each breakdown are picked fresh.
  **Restart shift** and **Replay this shift** bring back exactly the same trouble, so you can try other orders.
- **The cause is a clue.** A door fault is usually short, a brake check usually long, and now and then
  a cause surprises you. The strip above the map shows what it could be and how long each usually takes:
  act at once, or wait about a minute for the radio to name the cause.
- **Goal:** keep every gap between trains under the level's limit (shown above the map).
  Stars come from your longest gap all shift: under the first limit ★★★, then ★★, then ★.
  A breakdown raises the limits while it lasts, so long ones are fair too. The end screen compares you with doing nothing.
- Select a train and the **Estimated effect** table shows, for its next few stops, the gap
  ahead and behind now and after the order (hold, cascade or express).
- **Typical riders per train** lists made-up history: on/off per stop for each half hour.

## Change things

| What | Where |
| --- | --- |
| Every tuning number (trains, capacity, demand, hold amounts, scoring, speeds) | `config/game.config.js` |
| Dwell time formula: seconds per rider getting on/off, from train and platform crowding | `dwell.riderSeconds` in `config/game.config.js` |
| Levels: events (breakdowns, crowd surges), empty start from the depot, demand ramp, per-level config overrides | `config/levels.config.js` |
| Breakdown causes: how often, usual length, chance of a surprise | `causes` in `config/game.config.js` |
| When the cause and the driver's estimate come in, and how good the estimate is | `news` in `game.config.js` |
| What is random in a level: `at: [from, to]`, `train: 'any'`, `cause: 'any'` or a list (plain values stay fixed) | `events` in `config/levels.config.js` |
| Player commands (labels, keys, hold vs release, same vs cascade) | `commands` in `config/game.config.js` |
| Yard: fixed station or random (and how often it's at an end) | `depot.yard`, `depot.endChance` in `game.config.js`; `yard` in a level |
| Star limits (longest gap as a multiple of the timetable headway), and after a breakdown | `score.headwayTiers` and `score.stopSlack`, per level in `levels.config.js` |
| Made-up history (band length, days, noise) and per-level overrides | `history` in `game.config.js`, `history.overrides` in a level |
| Estimate table (stops shown, assumptions) | `forecast` in `game.config.js` |
| Colours | CSS variables at the top of `index.html` |

The configs are `.js` rather than `.json` so the game still works when opened
straight from disk (browsers block loading local JSON files).

## Code map

- `src/shift.js`: turns a level and a shift number into exact events (when, which train, which cause, how long).
- `src/sim.js`: the simulation. Riders, trains, dwell, events, scoring, log export. No DOM, so it also runs in Node.
- `src/render.js`: draws the map on a canvas.
- `src/main.js`: input, panels, frame loop, start and end screens.
- `tests/sim.test.js`: number checks (`npm test`, no install needed): capacity, every rider accounted for, metrics recount, dwell formula and dwell times, holds, cascade, depot start, staff reports.
- `tests/ui.test.js`: screen checks (`npm run test:ui`, needs Playwright): plays levels as an iPhone (portrait, landscape) and a desktop, and checks that drawn trains, rider counts, clock, gaps and the info panel match the sim, that the page scrolls on touch, and box select works. Screenshots land in `tests/screens/`.
- The sim also checks itself every 5 game seconds while you play (bottom of the page says "Self-check: OK").
- `tools/calibrate.js`: `node tools/calibrate.js` plays every level headless (do nothing vs a simple auto dispatcher) and checks no rider gets lost. Use it after changing tuning values to see whether the star thresholds still make sense.

## Data

Every rider is tracked individually (origin, destination, arrive / board /
alight time, train). **Download run log** saves the whole run, with config and
every event, as JSON for later analysis.
