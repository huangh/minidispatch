# minidispatch

A small game about running one subway line. Something goes wrong, trains bunch
up, riders wait. You hold trains at stations to space them out again.

## Play

Open `index.html` in a browser. That's it: no install, no build, no server.
Everything runs client side.

- Start with **level 1, First trains**: an early morning with every train in the yard. Press **Send**
  to let one out; the timetable's time is only a suggestion. The yard moves each game: usually an end of the line,
  sometimes a middle stop, where you also pick the direction. Levels 2-4 are busier scenarios.
- Under each Send button is the time to the train **ahead** and **behind** if it goes now. A train keeps
  the spacing you gave it. Waiting past the timetable counts towards your longest gap.
- Every level has one **spare train** in the yard. Send it when a gap opens near the yard.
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
- **Space** pauses. **1-4** change speed. **S** sends a train (**A** / **D** pick the direction from a middle yard). **H / C / R** are the commands, **Esc** clears.
- Tap a **station** to see its recent dwells. In **hard mode** crowding is hidden:
  tapping a station asks staff, who report back after a delay.
- **Goal:** keep every gap between trains under the level's limit (shown above the map).
  Stars come from your longest gap all shift: under the first limit ★★★, then ★★, then ★.
  They can only go down. The end screen compares you with doing nothing.
- Select a train and the **Estimated effect** table shows, for its next few stops, the gap
  ahead and behind now and after the order (hold, cascade or express).
- **Typical riders per train** lists made-up history: on/off per stop for each half hour.

## Change things

| What | Where |
| --- | --- |
| Every tuning number (trains, capacity, demand, hold amounts, scoring, speeds) | `config/game.config.js` |
| Dwell time formula: seconds per rider getting on/off, from train and platform crowding | `dwell.riderSeconds` in `config/game.config.js` |
| Levels: events (breakdowns, crowd surges), empty start from the depot, demand ramp, per-level config overrides | `config/levels.config.js` |
| Player commands (labels, keys, hold vs release, same vs cascade) | `commands` in `config/game.config.js` |
| Yard: fixed station or random (and how often it's at an end) | `depot.yard`, `depot.endChance` in `game.config.js`; `yard` in a level |
| Manual dispatch on or off, loading time, spare trains, grace for the first train | `depot.manual`, `depot.loadTime`, `depot.spares`, `depot.firstTrainGrace` in `game.config.js` |
| Star limits (longest gap as a multiple of the timetable headway) | `score.headwayTiers`, per level in `levels.config.js` |
| Made-up history (band length, days, noise) and per-level overrides | `history` in `game.config.js`, `history.overrides` in a level |
| Estimate table (stops shown, assumptions) | `forecast` in `game.config.js` |
| Colours | CSS variables at the top of `index.html` |

The configs are `.js` rather than `.json` so the game still works when opened
straight from disk (browsers block loading local JSON files).

## Code map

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
