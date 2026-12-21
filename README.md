# minidispatch

A small game about running one subway line. Something goes wrong, trains bunch
up, riders wait. You hold trains at stations to space them out again.

## Play

Open `index.html` in a browser. That's it: no install, no build, no server.
Everything runs client side.

- **Tap a train** to select it (tap again to drop it), or **drag a box** around several.
- Pick a hold time with **− / +**, then **Hold** (same for all) or **Cascade hold**
  (lead train 1x, next 2x, next 3x... per direction). **Release** cancels holds.
  A running train is held at its next stop.
- **Space** pauses. **1-4** change speed. **H / C / R** are the commands, **Esc** clears.
- Tap a **station** to see its recent dwells. In **hard mode** crowding is hidden:
  tapping a station asks staff, who report back after a delay.
- At the end you get 0-3 stars for how much rider time you saved compared with
  doing nothing on the same level.

## Change things

| What | Where |
| --- | --- |
| Every tuning number (trains, dwell model, demand, hold amounts, scoring, speeds) | `config/game.config.js` |
| Levels and their events (breakdowns, crowd surges) | `config/levels.config.js` |
| Player commands (labels, keys, hold vs release, same vs cascade) | `commands` in `config/game.config.js` |
| Colours | CSS variables at the top of `index.html` |

The configs are `.js` rather than `.json` so the game still works when opened
straight from disk (browsers block loading local JSON files).

## Code map

- `src/sim.js`: the simulation. Riders, trains, dwell, events, scoring, log export. No DOM, so it also runs in Node.
- `src/render.js`: draws the map on a canvas.
- `src/main.js`: input, panels, frame loop, start and end screens.
- `tools/calibrate.js`: `node tools/calibrate.js` plays every level headless (do nothing vs a simple auto dispatcher) and checks no rider gets lost. Use it after changing tuning values to see whether the star thresholds still make sense.

## Data

Every rider is tracked individually (origin, destination, arrive / board /
alight time, train). **Download run log** saves the whole run, with config and
every event, as JSON for later analysis.
