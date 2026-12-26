/*
 * shift.js: decides what goes wrong in one particular shift.
 *
 * A level in config/levels.config.js says what KIND of trouble to expect
 * ("one breakdown somewhere between 7:00 and 16:00"). drawShift() turns
 * that into exact events (time, train, cause, length, when the news comes)
 * using a SHIFT NUMBER as the random seed:
 *
 *   same level + same shift number = exactly the same trouble, every time
 *   a new shift number             = fresh trouble
 *
 * The game picks a new number for each new shift and reuses it for "Replay
 * this shift" and for the do-nothing comparison, so all of them face the
 * same day. The line itself (stations, riders' habits) comes from the
 * level's own seed and stays put, so what you learn about it still counts.
 *
 * What an event in a level may leave open:
 *   at      [from, to]          a time picked in that range; or a number
 *   train   'any'               a train picked at random; or a number, or
 *                               'lagging' (see Sim.startEvent)
 *   cause   'any'               a cause picked by weight from config `causes`
 *           ['door', 'brake']   the same, from these ids only
 *           'door'              always this one
 *   duration [from, to]         only for events without a listed cause
 *                               (surges); or a number
 * An event whose `cause` is not an id in the config is used exactly as
 * written, so fully scripted events still work.
 */
(function (root) {
  const MD = (root.MD = root.MD || {});

  /** Pick a whole number from [from, to]; plain numbers pass through. */
  const inRange = (v, rnd) => (Array.isArray(v) ? Math.round(v[0] + rnd() * (v[1] - v[0])) : v);

  /** The causes a breakdown event could turn out to have (config entries). */
  function possibleCauses(cfg, ev) {
    const all = cfg.causes || [];
    if (ev.cause === 'any') return all;
    const ids = Array.isArray(ev.cause) ? ev.cause : [ev.cause];
    return all.filter((c) => ids.includes(c.id));
  }

  /** Pick one cause, more often those with a bigger `weight`. */
  function pickCause(list, rnd) {
    let x = rnd() * list.reduce((a, c) => a + c.weight, 0);
    return list.find((c) => (x -= c.weight) < 0) || list[list.length - 1];
  }

  /** Fill in everything a level's breakdown event left open. */
  function drawBreakdown(cfg, ev, rnd) {
    const list = possibleCauses(cfg, ev);
    const train = ev.train === 'any' ? 1 + Math.floor(rnd() * cfg.trains.count) : ev.train;
    if (!list.length) return { ...ev, train, duration: inRange(ev.duration, rnd) }; // scripted by hand
    const c = pickCause(list, rnd);
    // Most of the time the cause behaves as usual; now and then it doesn't,
    // so a cause is a good clue and never a promise.
    const surprise = c.surprise && rnd() < c.surprise.chance;
    const duration = inRange(surprise ? c.surprise.range : c.usual, rnd);
    const revealAfter = inRange(cfg.news.causeAfter, rnd);
    const estimateAfter = revealAfter + inRange(cfg.news.estimateAfter, rnd);
    const err = (rnd() * 2 - 1) * cfg.news.estimateError;
    return {
      ...ev, train, duration, revealAfter, estimateAfter,
      cause: c.label, causeId: c.id, usual: c.usual,
      candidates: list.map((x) => x.id), // what the player can expect before the cause is known
      // The driver's guess at the time still to go, made when it is given.
      estimate: Math.round(estimateAfter + Math.max(15, (duration - estimateAfter) * (1 + err))),
    };
  }

  /**
   * The level with every open choice made for shift number `shift`. Calling
   * it again on the result changes nothing.
   * @param makeRng  the sim's seeded random generator
   */
  MD.drawShift = function drawShift(cfg, level, shift, makeRng) {
    if (level.shift !== undefined) return level;
    const events = (level.events || []).map((ev, i) => {
      const rnd = makeRng(shift * 6151 + i * 7717 + 13); // one per event, so editing one leaves the others alone
      const at = inRange(ev.at, rnd);
      return ev.type === 'breakdown'
        ? { ...drawBreakdown(cfg, ev, rnd), at }
        : { ...ev, at, duration: inRange(ev.duration, rnd) };
    });
    return { ...level, shift, events };
  };

  if (typeof module !== 'undefined') module.exports = { drawShift: MD.drawShift };
})(typeof window !== 'undefined' ? window : globalThis);
