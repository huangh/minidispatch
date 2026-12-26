/*
 * levels.config.js — the scenarios you can play.
 *
 * A level is a seed plus a list of scripted events. The seed decides the
 * station names, spacing, which stations are busy and where cameras go.
 * Events are what goes wrong during the shift.
 *
 * Event types (implemented in src/sim.js, see Sim.startEvent):
 *   breakdown — a train stops wherever it is for `duration` seconds.
 *               The cause shows as "?" until `revealAfter` seconds pass,
 *               then the radio reports `cause` and an estimate that is off
 *               by up to `estimateError` (fraction).
 *               `train` is the train number (1-based). If that train is
 *               turning round or within `minStopsToEnd` stops of an end
 *               (default 2.5), the next one that isn't breaks down instead.
 *               `atStop` (instead of `train`) waits, from `at` on, for the
 *               first train to leave that loop stop (0 = west end going
 *               east, 7 = east end going west, with 8 stations), so the
 *               trouble hits the same spot wherever the yard is.
 *   surge     — `extraRate` extra riders per second appear at `station`
 *               (index from 0 at the west end, or 'busy' for a busy one)
 *               for `duration` seconds. Not announced: you have to notice.
 *
 * `at` is game seconds after the shift starts (t = 0).
 *
 * Optional level fields:
 *   startEmpty  true = no trains on the line at t = 0. They leave the depot
 *               at the yard one at a time, each on its first scheduled
 *               departure from there (shown in the "Depot" strip).
 *   yard        station index of the yard (0 = west end). Leave it out for a
 *               random yard each game: usually an end, sometimes a middle
 *               stop, which sends trains out both ways.
 *               See depot.yard / depot.endChance in game.config.js.
 *   demandRamp  [[t, multiplier], ...] scales rider demand over the shift,
 *               linear between points (e.g. a quiet start that builds up).
 *   config      partial copy of game.config.js; anything here overrides the
 *               main config for this level only (deep merge). The busier
 *               levels use it to set their own star limits (score.gapLimit and
 *               score.savedTiers; node tools/calibrate.js helps to pick them).
 *
 * Add a level by copying one of these blocks.
 */
(function (root) {
  const MD = (root.MD = root.MD || {});

  MD.LEVELS = [
    {
      id: 1,
      name: 'First trains',
      seed: 5,
      blurb: 'Early morning. Trains leave the depot one by one; one of them stalls later.',
      startEmpty: true,
      demandRamp: [[0, 0.25], [20 * 60, 0.6], [45 * 60, 1.0]],
      config: { shift: { clockStart: 5 * 3600 + 30 * 60, warmup: 0 }, score: { gapLimit: 3.0, savedTiers: [0.02, 0.04] } },
      events: [
        // At a fixed spot, so every yard gets an equally hard shift and the
        // same star limits are fair for all of them.
        { type: 'breakdown', at: 25 * 60, atStop: 2, duration: 5 * 60, revealAfter: 60,
          cause: 'Door fault', estimateError: 0.3 },
      ],
    },
    // --- Busier scenarios, kept for later ---------------------------------
    {
      id: 2,
      name: 'Morning wobble',
      seed: 11,
      config: { score: { gapLimit: 4.0, savedTiers: [0.06, 0.20] } },
      blurb: 'A train stops mid-line. Keep the gaps even.',
      events: [
        { type: 'breakdown', at: 8 * 60, train: 2, duration: 5 * 60, revealAfter: 75,
          cause: 'Door fault', estimateError: 0.3 },
      ],
    },
    {
      id: 3,
      name: 'Crowd and a stall',
      seed: 27,
      config: { score: { gapLimit: 4.0, savedTiers: [0.04, 0.10] } },
      blurb: 'A crowd builds somewhere, then a train stalls.',
      events: [
        { type: 'surge', at: 6 * 60, station: 'busy', extraRate: 0.25, duration: 8 * 60 },
        { type: 'breakdown', at: 18 * 60, train: 4, minStopsToEnd: 4.5, duration: 6 * 60, revealAfter: 90,
          cause: 'Sick passenger', estimateError: 0.5 },
      ],
    },
    {
      id: 4,
      name: 'Long day',
      seed: 53,
      config: { score: { gapLimit: 3.6, savedTiers: [0.03, 0.12] } },
      blurb: 'Two incidents, uneven spacing.',
      events: [
        { type: 'breakdown', at: 5 * 60, train: 4, duration: 4 * 60, revealAfter: 60,
          cause: 'Signal fault', estimateError: 0.4 },
        { type: 'surge', at: 15 * 60, station: 'busy', extraRate: 0.3, duration: 6 * 60 },
        { type: 'breakdown', at: 27 * 60, train: 3, duration: 7 * 60, revealAfter: 120,
          cause: 'Brake check', estimateError: 0.5 },
      ],
    },
  ];

  if (typeof module !== 'undefined') module.exports = MD.LEVELS;
})(typeof window !== 'undefined' ? window : globalThis);
