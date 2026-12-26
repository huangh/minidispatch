# Features

Every gameplay element in minidispatch, one row each. This is the reference for
design reviews: a review diffs this file to see what changed.

**Keeping it useful:** any change that adds, removes or alters gameplay updates
this file in the same PR. Keep IDs stable, never reuse one, and add a line to the
[change log](#change-log). Numbers are defaults; `config/` is the source of truth.

Status: **live** (in the game), **building** (requested, not in the code yet),
**idea** (discussed, not requested for now).

## Goal and scoring

| ID | Feature | How it works | Status |
| --- | --- | --- | --- |
| G1 | Longest-gap goal | The longest time between two trains leaving the same platform sets the result for the whole shift | live |
| G2 | Stars | 1 to 3, from per-level limits on G1 (`score.headwayTiers` x timetable headway). They can only go down | live |
| G3 | Do-nothing comparison | End screen compares you with the same level played with no commands: gap, stars, average wait, rider minutes | live |
| G4 | Rider cost | Wait minutes + 0.25 x ride minutes. Reported and logged, does not affect stars | live |

## Player actions

| ID | Feature | How it works | Status |
| --- | --- | --- | --- |
| A1 | Hold | Keep selected trains at their station (or next station) 0:15 to 4:00 longer | live |
| A2 | Cascade hold | Lead train in each direction gets 1x the hold, the next 2x, then 3x | live |
| A3 | Express | Skip the next 1 to 4 stops, never a terminal. Riders carried past their stop are charged 180 s | live |
| A4 | Release | Cancel holds and express orders | live |
| A5 | Selection | Tap one train, shift-click or box-select several. Orders reach selected trains only | live |
| A6 | Time control | Real time with pause, 5/10/20/40x speed, auto-pause on a breakdown | live |

There is no limit or cost on how many orders a player gives.

## The line and its trains

| ID | Feature | How it works | Status |
| --- | --- | --- | --- |
| L1 | Single line | 8 stations, both directions, 7 trains that turn around at the ends | live |
| L2 | Uneven spacing | 45 to 110 s between stations, fixed per level by its seed | live |
| L3 | Timetable | Even headways, 28 s planned dwell, 90 s layover at each end that absorbs small delays | live |
| L4 | Signals | A train stops if it gets within 32 s of the one ahead. No overtaking | live |
| L5 | Capacity | 80 riders per train | live |
| L6 | Yard start | On level 1 trains enter service one at a time on a visible schedule | live |
| L7 | Random yard | 70% at an end, otherwise any middle stop, which sends trains both ways. Fixed with `yard`. Affects level 1 only | live |

## Riders

| ID | Feature | How it works | Status |
| --- | --- | --- | --- |
| R1 | Individual riders | Each has an origin, destination and full set of times | live |
| R2 | Demand curves | Two busy stations per level, plus a repeating wave per station | live |
| R3 | Crowding slows dwell | Riders move one at a time, slower on full trains and packed platforms. This is what makes trains bunch | live |

## Things that go wrong

| ID | Feature | How it works | Status |
| --- | --- | --- | --- |
| E1 | Breakdown | A train stops for 3 to 7 min. Cause is "?" at first, then the radio gives a cause and a rough estimate | live |
| E2 | Crowd surge | Extra riders at one station. Never announced | live |

Events are scripted at fixed times, so a level goes wrong the same way each play.

## What the player can see

| ID | Feature | How it works | Status |
| --- | --- | --- | --- |
| I1 | Map | Trains with load, waiting riders, gap brackets in green/amber/red, ghost where a late train should be | live |
| I2 | Estimated effect | Gap ahead and behind at the next 4 stops, now and after the order being considered | live |
| I3 | Rider history | Typical on/off per stop for each half hour, with 15% noise | live |
| I4 | Dwell history | Last 6 dwells for a train or station | live |
| I5 | Radio log | Incidents, estimates, staff reports and your own orders | live |
| I6 | Hard mode | Platform crowding hidden. Tap a station to ask staff: reply in 25 to 60 s, up to 25% off. Two stations have cameras | live |
| I7 | Key and tooltips | Explain every mark on the map | live |

## Levels

| ID | Level | What happens | Status |
| --- | --- | --- | --- |
| V1 | First trains | Yard start, quiet demand that builds, one 3 min breakdown at 32:00 | live |
| V2 | Morning wobble | One 5 min breakdown at 8:00 | live |
| V3 | Crowd and a stall | Surge at 6:00, 6 min breakdown at 18:00 | live |
| V4 | Long day | Breakdowns at 5:00 and 27:00, surge at 15:00 | live |

Each shift is 45 game minutes (4.5 real minutes at the default speed). Levels are
all open from the start and nothing carries over between them.

## Presentation

| ID | Feature | How it works | Status |
| --- | --- | --- | --- |
| P1 | Phone play | Page scrolls over the tinted map. Order buttons stick to the bottom in portrait while a train is selected | live |
| P2 | Vertical layout | On a phone held upright the line runs down the screen. Rotating keeps the game exactly as it was | live |
| P3 | Line side setting | Left (default) or right side for P2, set on the start screen and remembered | live |
| P4 | Run log | Every rider and event as JSON | live |

## Ideas parked

| ID | Idea |
| --- | --- |
| X1 | Stringline chart (time-distance view) |
| X2 | Camera upgrades earned through play |

## Change log

| Date | Change |
| --- | --- |
| 2026-12-26 | Vertical layout (P2) and side setting (P3) are live. Level 1's 1-star limit loosened so doing nothing earns 1 star from every yard |
| 2026-12-26 | First version, written from the code with the random yard (L7) |
