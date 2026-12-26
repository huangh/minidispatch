/*
 * shortturn.js: the "Short turn" order. Adds methods to MD.Sim.
 *
 * WHAT IT IS
 * A short turn sends a train back the other way before the end of the line.
 * It fills a gap in the other direction, at two costs:
 *   - everyone still on board has to get off and wait for the next train
 *   - the stations past the turn miss a train, so the gap there grows
 *
 * WHAT HAPPENS (tr.turning tracks the stage)
 *   ordered   tr.turnAt = the loop stop to turn at; the train runs there as usual
 *   'empty'   doors open: riders for this station leave, the rest are put off
 *             and join the platform crowd. Nobody boards.
 *   'wait'    empty, waiting until the opposite platform is clear. After
 *             cfg.shortTurn.maxWait it gives up and carries on forwards.
 *   'cross'   the driver changes ends and the train crosses over
 *             (cfg.shortTurn.reverseSeconds). Other trains keep clear.
 *   then it arrives at the opposite platform like any other train.
 *
 * ON THE LOOP (see the top of sim.js)
 * Station k eastbound is stop k, westbound it is stop L - k. A short turn
 * jumps the train from stop p to stop L - p. This is the only thing in the
 * game that changes the ORDER of trains round the loop. Order is worked out
 * fresh from positions every tick, so "the train ahead" stays right. The
 * timetable slots do have to be handed out again: see reslot().
 *
 * sim.js calls in here from a few marked places ("short turn" comments);
 * everything else about the order lives in this file.
 */
(function (root) {
  const MD = (root.MD = root.MD || {});
  const { md, fmt } = MD.util;

  const methods = {
    // ---------------------------------------------------------------
    // Giving the order
    // ---------------------------------------------------------------

    /** The loop stop across the platform from stop p (same station, other way). */
    acrossFrom(p) { return md(-p, this.line.L); },

    /**
     * Loop stops where this train could turn back: every station before
     * the end of the line, starting with the one it is standing at. Empty
     * while trains are still coming out of the yard (the timetable is
     * still being filled in then) and once a turn has started.
     */
    turnOptions(tr) {
      if (tr.turning || this.trains.some((x) => x.mode === 'depot')) return [];
      const { SEG, L } = this.line;
      const first = tr.mode === 'run' ? Math.floor(tr.s + 1e-9) + 1 : tr.mode === 'dwell' ? tr.stopP : tr.stopP + 1;
      const end = first <= SEG ? SEG : L;
      const out = [];
      for (let p = first; p < end; p++) out.push(p);
      return out;
    },

    /** Order a short turn at loop stop p. Returns false if it can't be done. */
    turnTrain(tr, p) {
      if (!this.turnOptions(tr).includes(p)) return false;
      tr.turnAt = p;
      if (tr.mode === 'dwell' && tr.stopP === p) this.beginTurn(tr); // already standing there
      return true;
    },

    // ---------------------------------------------------------------
    // Carrying it out
    // ---------------------------------------------------------------

    /** The train is at its turning station: everybody off. */
    beginTurn(tr) {
      tr.turning = 'empty';
      tr.turnWait = 0;
      tr.putOff = 0;
      tr.skipLeft = 0;
      tr.holdLeft = tr.holdTotal = 0; // a hold ordered for later applies after the turn
      tr.doorT = 0;
      tr.toAlight = tr.riders.slice();
      this.platformQueue(tr).push(...tr.walkOn); // they were about to board; now they wait
      tr.walkOn = [];
    },

    /**
     * One rider is put off short of their stop. They go back to waiting on
     * this platform. `rode` keeps the riding time so far, so wait and ride
     * minutes both stay exact (see metrics() in sim.js).
     */
    putOffOne(tr, r) {
      r.rode = (r.rode || 0) + (this.t - r.tB);
      r.tB = null;
      r.train = null;
      r.at = this.stationOf(tr.stopP); // where they wait now (not their origin)
      r.offT = this.t;
      tr.putOff++;
      this.platformQueue(tr).push(r);
    },

    /** Every tick, before trains move: advance the turns under way. */
    updateTurns(dt) {
      for (const tr of this.trains) {
        if (!tr.turning || this.t < tr.stuckUntil) continue;
        if (tr.turning === 'wait') {
          if (this.crossingClear(tr)) { tr.turning = 'cross'; tr.turnLeft = this.cfg.shortTurn.reverseSeconds; }
          else if ((tr.turnWait += dt) >= this.cfg.shortTurn.maxWait) this.abandonTurn(tr);
        } else if (tr.turning === 'cross') {
          tr.turnLeft -= dt;
          if (tr.turnLeft <= 0) this.finishTurn(tr);
        }
      }
    },

    /** No train standing at, just past, or about to reach the other platform? */
    crossingClear(tr) {
      const D = this.line.cum[this.line.L], gap = this.cfg.trains.minGapSeconds;
      const at = this.distOf(this.acrossFrom(tr.stopP));
      return this.active().every((o) => {
        if (o === tr) return true;
        const d = md(this.distOf(o.s) - at, D);
        return d >= gap && D - d >= gap;
      });
    },

    /**
     * How far (running seconds) `tr` may go before it gets too close to a
     * train that is crossing over in front of it. Works like a signal.
     */
    roomToCrossing(tr) {
      const D = this.line.cum[this.line.L];
      let room = Infinity;
      for (const o of this.trains) {
        if (o === tr || o.turning !== 'cross') continue;
        room = Math.min(room, md(this.distOf(this.acrossFrom(o.stopP)) - this.distOf(tr.s), D) - this.cfg.trains.minGapSeconds);
      }
      return room;
    },

    /** The other platform never cleared: board again and carry on forwards. */
    abandonTurn(tr) {
      tr.turning = tr.turnAt = null;
      tr.doorT = 0;
      tr.closeLeft = this.cfg.dwell.closeTime;
      this.emit('turn-abandoned', { train: tr.id, station: this.stationOf(tr.stopP) },
        'Train ' + tr.id + ' could not cross over at ' + this.line.names[this.stationOf(tr.stopP)] + ' and carries on.', 'warn');
    },

    /** Across: leave the old platform and arrive at the opposite one. */
    finishTurn(tr) {
      const from = tr.stopP, k = this.stationOf(from), dir = this.dirOf(from), st = this.stations[k];
      if (st.standing[dir] === tr) st.standing[dir] = null;
      // Shown in the dwell lists. It is NOT counted as a departure in the
      // old direction: nobody could board, so that gap is still open.
      const rec = { t: this.t, train: tr.id, station: k, dwell: this.t - tr.arrivedAt, held: 0, on: tr.stopBoard, off: tr.stopAlight, turned: true };
      for (const h of [tr.dwellHist, st.dwellHist]) { h.unshift(rec); h.length = Math.min(h.length, this.cfg.dwell.historySize); }
      this.emit('turn', { train: tr.id, station: k, dir, putOff: tr.putOff },
        'Train ' + tr.id + ' turned back at ' + this.line.names[k] + '. ' + tr.putOff + ' rider' + (tr.putOff === 1 ? '' : 's') + ' put off.', 'you');
      tr.turning = tr.turnAt = null;
      tr.s = this.acrossFrom(from);
      this.reslot();
      this.arrive(tr);
    },

    /**
     * Hand out the timetable slots again after a short turn.
     *
     * Trains hold slots in the order they run round the loop. A turned
     * train has moved to another place in that order, so without this it
     * would sit at the end of the line for minutes waiting for its old
     * slot, blocking everyone. We keep the same slots and the same order of
     * trains, and pick the one matching that leaves trains least off time
     * in total. A train that was late by about as much as the turn saved
     * simply gets its own slot back, and is on time again.
     */
    reslot() {
      const slots = this.matchSlots(this.order(), this.t);
      for (const [tr, slot] of slots) {
        if (tr.ph === slot.ph) continue;
        tr.ph = slot.ph; tr.firstDep = slot.firstDep;
        if (tr.mode === 'layover') { // standing at an end: new departure time, same hold on top
          const hold = tr.depAt - tr.baseDepAt;
          tr.baseDepAt = Math.max(this.t, tr.arrivedAt + this.cfg.timetable.minLayover, this.scheduledDeparture(tr, tr.stopP));
          tr.depAt = tr.baseDepAt + hold;
        }
      }
    },

    /**
     * The matching itself: given trains in loop order, where each one is at
     * time t (`posOf`, default its position now), Map(train -> slot).
     */
    matchSlots(ord, t, posOf = (x) => x.s) {
      const { C } = this.line, n = ord.length;
      const slots = ord.map((x) => ({ ph: x.ph, firstDep: x.firstDep })).sort((a, b) => a.ph - b.ph);
      const off = (tr, ph) => Math.abs(md(t + ph - this.timeAt(posOf(tr)) + C / 2, C) - C / 2);
      let best = 0, bestCost = Infinity;
      for (let r = 0; r < n; r++) {
        const cost = ord.reduce((a, tr, i) => a + off(tr, slots[(i + r) % n].ph), 0);
        if (cost < bestCost - 1e-6) { bestCost = cost; best = r; }
      }
      return new Map(ord.map((tr, i) => [tr, slots[(i + best) % n]]));
    },

    // ---------------------------------------------------------------
    // Estimate shown before you give the order
    // ---------------------------------------------------------------

    /**
     * What turning `tr` at stop `p` would do. Uses only what the player
     * could know (positions, visible crowds, history), like forecast().
     * Returns {
     *   off, wait   riders put off, and how long until their next train (s)
     *   rows        [{ k, dir, gain, t, now, after }] longest gap around this
     *               train's visit (at time t): first the platform that gains a train,
     *               then the ones that lose one (biggest gap first)
     * } or null if the turn isn't possible.
     */
    forecastTurn(tr, p) {
      if (!this.turnOptions(tr).includes(p)) return null;
      const { L, SEG } = this.line, back = this.acrossFrom(p);
      const now = this.departures(tr, null), first = this.departures(tr, { turn: p });
      const turned = first.own.find((r) => r.turned);
      if (!turned) return null;
      // Second pass, now that we know when it turns and how many get off:
      // timetable slots are handed out again (see reslot), and the train
      // behind finds the riders who were put off.
      const after = this.departures(tr, { turn: p }, { at: turned.dep, stop: p, riders: turned.putOff, rows: first.rows });

      // Departures either side of time t at a stop, leaving out this train.
      const around = (deps, lp, t) => {
        const xs = (deps.at.get(lp) || []).filter((d) => d.train !== tr.id).map((d) => d.dep);
        const last = this.lastDep[this.stationOf(lp)][this.dirOf(lp)];
        if (last !== null) xs.push(last);
        const before = xs.filter((x) => x <= t), later = xs.filter((x) => x > t);
        return { prev: before.length ? Math.max(...before) : null, next: later.length ? Math.min(...later) : null };
      };
      const whole = (g) => (g.prev === null || g.next === null ? null : g.next - g.prev);
      const split = (g, t) => (g.prev === null || g.next === null ? null : Math.max(t - g.prev, g.next - t));

      const rows = [];
      const gainAt = after.own.find((r) => r.p % L === back && !r.skipped);
      if (gainAt) {
        rows.push({ k: this.stationOf(back), dir: this.dirOf(back), gain: true, t: gainAt.dep,
          now: whole(around(now, back, gainAt.dep)), after: split(around(after, back, gainAt.dep), gainAt.dep) });
      }
      const lost = [];
      const end = p < SEG ? L - p : L + (L - p); // stops from p round to the opposite platform
      for (let q = p; q < end; q++) {
        const lp = q % L, visit = now.own.find((r) => r.p === q && !r.skipped);
        if (!visit) continue;
        lost.push({ k: this.stationOf(lp), dir: this.dirOf(lp), gain: false, t: visit.dep,
          now: split(around(now, lp, visit.dep), visit.dep), after: whole(around(after, lp, visit.dep)) });
      }
      lost.sort((a, b) => (b.after || 0) - (a.after || 0));
      const nextHere = around(after, p, turned.arr).next;
      return { off: turned.putOff, wait: nextHere === null ? null : nextHere - turned.arr, rows: rows.concat(lost.slice(0, this.cfg.shortTurn.forecastRows)) };
    },

    /**
     * Projected departures of every train for about one trip round the
     * loop, with `adj` applied to train X. Trains are projected front to
     * back starting with the one ahead of X, so a train never runs through
     * the one in front of it. `turn` = { at, stop, riders, rows } describes
     * the short turn, with the rows of a first pass, for a closer second pass.
     * Returns { own: rows of X, at: Map(loop stop -> [{ train, dep }]),
     *           rows: Map(train -> rows) }.
     */
    departures(X, adj, turn) {
      const L = this.line.L, ord = this.order(), n = ord.length, xi = ord.indexOf(X);
      const at = new Map(), done = [];
      let own = [], slots = null;
      if (turn) {
        // where each train is when the turn is finished
        const posOf = (tr) => {
          const r = turn.rows.get(tr).find((x) => x.dep > turn.at && !x.turned);
          return !r ? tr.s : md(turn.at >= r.arr ? r.p : r.p - Math.min(1, (r.arr - turn.at) / this.line.R(md(r.p - 1, L))), L);
        };
        slots = this.matchSlots(ord.slice().sort((a, b) => posOf(a) - posOf(b)), turn.at, posOf);
      }
      for (let j = 0; j < n; j++) {
        const tr = ord[(xi + 1 - j + 2 * n) % n]; // ahead of X, X, behind X, ...
        // Next departure from each stop by whichever train gets there first in front of tr.
        const before = new Map(), base = Math.floor(tr.s + 1e-9);
        for (let q = base; q <= base + L; q++) {
          for (let i = done.length - 1; i >= 0; i--) {
            const o = done[i];
            if (md(q - o.tr.s, L) > md(q - tr.s, L)) continue; // o has already passed that stop
            // its visit on this lap only (a turned train skips the stops past the turn)
            const lap = Math.round(o.tr.s + md(q - o.tr.s, L));
            const row = o.rows.find((r) => r.p === lap && (!r.skipped || r.turned));
            if (row) { before.set(q, row.dep); break; }
          }
          // nobody in front still has to call there: the last train that did
          const last = this.lastDep[this.stationOf(q % L)][this.dirOf(q % L)];
          if (!before.has(q) && last !== null) before.set(q, last);
        }
        const mine = Object.assign({}, tr === X ? adj : null);
        if (slots) {
          mine.slot = { ph: slots.get(tr).ph, from: turn.at };
          if (j === 2) mine.crowd = { stop: turn.stop < tr.s ? turn.stop + L : turn.stop, riders: turn.riders };
        }
        const rows = this.project(tr, mine, before, L + 2);
        done.push({ tr, rows });
        if (tr === X) own = rows;
        for (const r of rows) {
          if (r.skipped) continue;
          if (!at.has(r.p % L)) at.set(r.p % L, []);
          at.get(r.p % L).push({ train: tr.id, dep: r.dep });
        }
      }
      return { own, at, rows: new Map(done.map((o) => [o.tr, o.rows])) };
    },

    /** Text for the radio when the order is given. */
    turnOrderText(plan) {
      return 'You: ' + plan.map((x) => 'train ' + x.train + ' turns back at ' + this.line.names[this.stationOf(x.amount)]).join(', ') + '.';
    },
  };

  Object.assign(MD.Sim.prototype, methods);
  MD.turnStatus = (sim, tr) => {
    // Short label for the map tag: what a train with a short turn is doing.
    if (tr.turning === 'empty') return 'all off ' + tr.toAlight.length;
    if (tr.turning === 'wait') return 'waits to cross';
    if (tr.turning === 'cross') return 'turning ' + fmt(tr.turnLeft);
    return tr.turnAt !== null ? 'turn: ' + sim.line.names[sim.stationOf(tr.turnAt)] : null;
  };
})(typeof window !== 'undefined' ? window : globalThis);
