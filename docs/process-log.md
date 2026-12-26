# Process log

What went wrong or slowly, what was changed because of it, and whether that helped.
Kept by the `process-improver` agent, newest first.

| Date | What happened | Change | Helped? |
| --- | --- | --- | --- |
| 2026-12-26 | The random yard let an express order hide long gaps, so two levels gave 3 stars instead of 1. All tests passed; a design review found it | `tools/compare-versions.js` replays old and new versions. Run on that commit, it flags the bug | too early |
| 2026-12-26 | PR 2 was stacked on PR 1 and merged after PR 1 had landed, so its file never reached `main` and needed PR 3 | Branch rules in `AGENTS.md`: base on `main`, retarget, check that files arrive | too early |
| 2026-12-26 | Four versions are being built at once and may all change `src/sim.js` | `AGENTS.md`: list the functions changed, and run the gate again on the merged result | too early |
| 2026-12-26 | One of four screen-check runs failed and couldn't be reproduced | `ui-tester`: keep the first failure's details and replay with the yard fixed. Cause still unknown | too early |
| 2026-12-26 | "Some of the people counts don't make sense" took a full playthrough to track down | `coordinator`: what to ask for when a report can't be reproduced | too early |
| 2026-12-22 | The first version showed rider counts that didn't match, and only errors had been checked | Number and screen checks, plus looking at screenshots, before every handover | worked, though not for every bug |
