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
 *               `train` is the train number (1-based).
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
 *               levels use it to set their own star limits (score.headwayTiers).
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
      blurb: 'Early morning. You send each train out of the yard; a small hiccup later.',
      startEmpty: true,
      demandRamp: [[0, 0.25], [20 * 60, 0.6], [45 * 60, 1.0]],
      // 1-star limit is loose: where the yard is changes how bad the
      // breakdown gets, and doing nothing should still earn 1 star.
      config: { shift: { clockStart: 5 * 3600 + 30 * 60, warmup: 0 }, score: { headwayTiers: [2.8, 1.8, 1.65] } },
      events: [
        { type: 'breakdown', at: 32 * 60, train: 1, duration: 3 * 60, revealAfter: 60,
          cause: 'Door fault', estimateError: 0.3 },
      ],
    },
    // --- Busier scenarios, kept for later ---------------------------------
    {
      id: 2,
      name: 'Morning wobble',
      seed: 11,
      config: { score: { headwayTiers: [4.0, 3.5, 3.1] } }, // a 5-minute stop: big gaps can't all be avoided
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
      config: { score: { headwayTiers: [3.5, 3.0, 2.6] } },
      blurb: 'A crowd builds somewhere, then a train stalls.',
      events: [
        { type: 'surge', at: 6 * 60, station: 'busy', extraRate: 0.25, duration: 8 * 60 },
        { type: 'breakdown', at: 18 * 60, train: 4, duration: 6 * 60, revealAfter: 90,
          cause: 'Sick passenger', estimateError: 0.5 },
      ],
    },
    {
      id: 4,
      name: 'Long day',
      seed: 53,
      config: { score: { headwayTiers: [3.6, 3.1, 2.8] } },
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
