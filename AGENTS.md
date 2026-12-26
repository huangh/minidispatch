# Working on minidispatch

A browser game about dispatching one subway line. `README.md` has how to play,
the config table and the code map. `FEATURES.md` lists every gameplay element with a stable ID.

"The owner" below is the person who decides what the game is.

## The agents

Role files live in `.claude/agents/`. If your tool doesn't load that folder by
itself, read the file for the role you are playing and follow it.

| Agent | Use it to |
| --- | --- |
| `coordinator` | Split a request into work, route it, bring back results and decisions |
| `gameplay-designer` | Turn an idea into rules and the smallest version worth playing |
| `visual-designer` | Decide how something looks and reads on screen, with a mockup |
| `game-builder` | Write the code, config and tests |
| `design-reviewer` | Compare a feature with other games, teach the concept, suggest better |
| `regression-tester` | Prove old features still work; fix bugs, raise design conflicts |
| `ui-tester` | Play it on a phone and a desktop, and check what the screen says |
| `process-improver` | Look back at a round, then speed up the process and these prompts |

## How a feature moves

1. **Shape it.** Small requests go straight to `game-builder`. New mechanics go to
   `gameplay-designer` first, new looks to `visual-designer`.
2. **Review the idea.** Every new feature request also goes to `design-reviewer`, in
   parallel with the build. It doesn't block the build.
3. **Build** on its own branch, with tests and a `FEATURES.md` update in the same PR.
4. **Gate.** `regression-tester` and `ui-tester` both check it. Neither is the agent that built it.
5. **Show the owner** a playable version. The owner decides what merges.
6. **Look back.** `process-improver` runs after a round lands.

## No feature may break an old one

- **It's a bug** if the old behaviour is still wanted and can be restored without giving
  up anything in the new request. Fix it, and add a test that fails without the fix.
- **It's a design issue** if the new request and the old behaviour can't both hold, or if
  the fix would change balance, stars, controls or something the owner decided. Don't
  pick a side: take it to the owner with options and a recommendation.
- **Not sure?** Treat it as a design issue.
- Never edit, loosen, skip or delete an existing check just to get a pass. A check changes only
  when the owner asked for the behaviour it guards to change, and the PR says so.
- A check that passes only on a re-run is a finding. Record it and look for the cause.

## Commands

| What | Command |
| --- | --- |
| Number checks (no install) | `npm test` |
| Screen checks, screenshots in `tests/screens/` (needs Playwright) | `npm run test:ui` |
| Balance and rider accounting | `npm run calibrate` |
| Old version against new, same scripted plans | `node tools/compare-versions.js <old> <new>` |

## Owner's rules

- Plain JavaScript, fully client side. No build step; `index.html` opens straight from disk.
- Every tuning number lives in `config/`. Comment the code extensively.
- Check the numbers **and** the visuals before handing over a version.
- It is played on an iPhone, upright and sideways. Rotating keeps the game exactly as it was.
- Riders are simulated one by one, and the counts on screen always match the simulation.
- An order affects only the selected trains.
- Keep write-ups short: outcome first, then a few bullets.
- When several versions are built in parallel, each gets its own branch and playable
  copy. The owner picks which merge.

## Branches and pull requests

- Base every PR on `main`. If one has to be stacked on another, say so at the top. Once
  the lower one merges, retarget it to `main` and check that its files really arrive there.
- Parallel versions often touch `src/sim.js`. List the functions each one changes, and run
  the gate again on the merged result, not just on each branch.
