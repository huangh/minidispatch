/*
 * levels.config.js — the scenarios you can play.
 *
 * A level is a seed plus a list of events. The seed decides the station
 * names, spacing, which stations are busy and where cameras go, and is the
 * same every time. Events are what goes wrong. Anything written as a range
 * or 'any' is picked fresh for each new shift (see src/shift.js) and kept
 * for a replay; plain values are fixed.
 *
 * Event types (implemented in src/sim.js, see Sim.startEvent):
 *   breakdown — a train stops wherever it is.
 *               `train`  'any', or a train number (1-based).
 *               `cause`  'any', a list of ids, or one id from `causes` in
 *                        game.config.js. The cause sets how long it lasts
 *                        and what the player is told.
 *               To script one by hand, give any other text as `cause` plus
 *               `duration`, `revealAfter` and `estimate` in seconds.
 *   surge     — `extraRate` extra riders per second appear at `station`
 *               (index from 0 at the west end, or 'busy' for a busy one)
 *               for `duration` seconds. Not announced: you have to notice.
 *
 * `at` is game seconds after the shift starts (t = 0), or [earliest, latest].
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
 *               levels use it to set their own star limits (score.stopSlack).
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
      blurb: 'Early morning. Trains leave the depot one by one. Later, one of them stops.',
      startEmpty: true,
      demandRamp: [[0, 0.25], [20 * 60, 0.6], [45 * 60, 1.0]],
      // Few riders, so gaps grow less after a breakdown: tighter limits.
      config: { shift: { clockStart: 5 * 3600 + 30 * 60, warmup: 0 }, score: { stopSlack: [2.6, 1.4, 1.1] } },
      events: [
        { type: 'breakdown', at: [22 * 60, 34 * 60], train: 'any', cause: ['door', 'brake'] },
      ],
    },
    // --- Busier scenarios, kept for later ---------------------------------
    {
      id: 2,
      name: 'Morning wobble',
      seed: 11,
      blurb: 'One train stops, any time. Keep the gaps even.',
      events: [
        { type: 'breakdown', at: [6 * 60, 24 * 60], train: 'any', cause: 'any' },
      ],
    },
    {
      id: 3,
      name: 'Crowd and a stall',
      seed: 27,
      config: { score: { stopSlack: [2.6, 1.6, 1.3] } },
      blurb: 'A crowd builds somewhere, then a train stops.',
      events: [
        { type: 'surge', at: [4 * 60, 12 * 60], station: 'busy', extraRate: 0.25, duration: [6 * 60, 9 * 60] },
        { type: 'breakdown', at: [14 * 60, 28 * 60], train: 'any', cause: 'any' },
      ],
    },
    {
      id: 4,
      name: 'Long day',
      seed: 53,
      blurb: 'Two breakdowns and a crowd.',
      events: [
        { type: 'breakdown', at: [4 * 60, 10 * 60], train: 'any', cause: 'any' },
        { type: 'surge', at: [12 * 60, 20 * 60], station: 'busy', extraRate: 0.3, duration: [5 * 60, 8 * 60] },
        { type: 'breakdown', at: [23 * 60, 31 * 60], train: 'any', cause: 'any' },
      ],
    },
  ];

  if (typeof module !== 'undefined') module.exports = MD.LEVELS;
})(typeof window !== 'undefined' ? window : globalThis);
