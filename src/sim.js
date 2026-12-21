/*
 * sim.js: the simulation. No drawing, no DOM; it runs in the browser and in
 * Node (see tools/calibrate.js), which is how the do-nothing baseline and
 * the automated checks work.
 *
 * ---------------------------------------------------------------------
 * HOW THE LINE IS MODELLED
 * ---------------------------------------------------------------------
 * One line with N stations, indexed 0..N-1 from west to east. Trains run
 * east, turn around at the east terminal, run west, turn around at the west
 * terminal, and so on.
 *
 * Instead of tracking "station + direction" we put every train on a single
 * LOOP COORDINATE `s` that runs 0 .. L where L = 2*(N-1):
 *
 *     s = 0        west terminal (about to head east)
 *     s = 1..N-2   eastbound stops at stations 1..N-2
 *     s = N-1      east terminal (about to head west)   (= SEG below)
 *     s = N..L-1   westbound stops at stations N-2..1
 *     s = L        back to the west terminal, which is s = 0 again
 *
 * Integer values of s are STOPS ("p" in the code); the part between two
 * integers is the train running along a SEGMENT. Station index of a stop:
 * k = p for p <= SEG, else L - p. Because s only ever grows (mod L), "the
 * train ahead" is simply the next train with a larger s, and trains can
 * never overtake each other.
 *
 * ---------------------------------------------------------------------
 * TIME
 * ---------------------------------------------------------------------
 * `t` is game seconds since the shift started. The sim starts at
 * t = -warmup so the line is already busy when the player takes over.
 * Each call to step(dt) advances by dt (the UI uses a fixed 0.25 s tick).
 *
 * ---------------------------------------------------------------------
 * RIDERS
 * ---------------------------------------------------------------------
 * Every rider is an object { id, o, d, dir, tA, tB, tX, train }:
 *   o / d    origin and destination station index
 *   dir      0 = eastbound (d > o), 1 = westbound
 *   tA       time they arrive on the platform
 *   tB       time they board (null while waiting)
 *   tX       time they get off (null while riding)
 *   train    id of the train they boarded
 * All riders for the whole shift are generated up front from the level
 * seed, so player actions never change who shows up. That makes the run
 * repeatable and lets us replay the same level with no commands to get a
 * fair baseline score.
 */
(function (root) {
  const MD = (root.MD = root.MD || {});

  // ===================================================================
  // Small helpers
  // ===================================================================

  /** Seeded pseudo random generator (mulberry32). Same seed, same numbers. */
  function makeRng(seed) {
    let a = seed >>> 0 || 1;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Modulo that is always positive: md(-1, 10) = 9. */
  const md = (v, m) => ((v % m) + m) % m;

  /** Fisher-Yates shuffle with a seeded rng (returns a new array). */
  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /** Format seconds as m:ss (negative values clamp to 0:00). */
  function fmt(sec) {
    sec = Math.max(0, Math.round(sec));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }

  // ===================================================================
  // Level building: geometry, demand profile and timetable
  // ===================================================================

  /**
   * Build everything about the line that depends only on config + level
   * seed: station names and spacing, busy stations, camera stations, the
   * per-station demand curves and the timetable.
   */
  function buildLine(cfg, level) {
    const rng = makeRng(level.seed * 9973 + 1);
    const N = cfg.line.stations;
    const SEG = N - 1; // number of segments between stations (one direction)
    const L = 2 * SEG; // length of the loop coordinate

    // --- Geometry: random run time per segment, map position proportional.
    const runs = [];
    for (let j = 0; j < SEG; j++) {
      runs.push(Math.round(cfg.line.runMin + rng() * (cfg.line.runMax - cfg.line.runMin)));
    }
    const total = runs.reduce((a, b) => a + b, 0);
    const xs = [0]; // station positions along the line, 0..1
    runs.forEach((r, j) => xs.push(xs[j] + r / total));

    // --- Station names: a random pick from the pool.
    const names = shuffle(cfg.line.namePool, rng).slice(0, N);

    // --- Busy stations and cameras, chosen randomly per level.
    const busy = new Set(shuffle([...Array(N).keys()], rng).slice(0, cfg.demand.busyStations));
    const cameras = new Set(shuffle([...Array(N).keys()], rng).slice(0, cfg.hard.cameras));

    // --- Demand: base rate, phase of the periodic wave, destination weight.
    const d = cfg.demand;
    const stations = [];
    for (let k = 0; k < N; k++) {
      const terminal = k === 0 || k === N - 1;
      stations.push({
        k,
        name: names[k],
        busy: busy.has(k),
        camera: cameras.has(k),
        rate: d.baseRate * (busy.has(k) ? d.busyMultiplier : 1) * (terminal ? d.terminalFactor : 1),
        phase: rng() * Math.PI * 2,
        attract: busy.has(k) ? d.attractBusy : 1,
      });
    }

    // --- Timetable. R(p) = run time of the segment that starts at stop p.
    //     TA[p] / TD[p] = scheduled arrival / departure at stop p, measured
    //     from the moment a train leaves the west terminal. One full round
    //     trip takes C seconds ("cycle"); trains are spaced C / count apart.
    const R = (p) => (p < SEG ? runs[p] : runs[L - 1 - p]);
    const tt = cfg.timetable;
    const TA = [0], TD = [0];
    for (let p = 0; p < L; p++) {
      TA[p + 1] = TD[p] + R(p);
      const terminal = p + 1 === SEG || p + 1 === L;
      TD[p + 1] = TA[p + 1] + (terminal ? tt.layover : tt.scheduledDwell);
    }
    const C = TD[L]; // a full cycle ends with the west-terminal layover
    const H = C / cfg.trains.count; // scheduled headway

    // --- Resolve level events against this line (e.g. 'busy' station).
    const events = (level.events || []).map((e) => {
      const ev = Object.assign({}, e);
      if (ev.type === 'surge' && ev.station === 'busy') {
        const list = [...busy];
        ev.station = list[Math.floor(rng() * list.length)];
      }
      return ev;
    }).sort((a, b) => a.at - b.at);

    return { N, SEG, L, runs, xs, names, stations, busy, cameras, R, TA, TD, C, H, events };
  }

  /**
   * Generate every rider for the whole run (warmup + shift) up front.
   * Arrivals at each station follow a time-varying Poisson process whose
   * rate is the station's base rate times a sine wave (the learnable daily
   * curve), plus any surge events. We sample it with "thinning": draw
   * candidates at the maximum rate and keep each with probability
   * rate(t) / maxRate.
   */
  function generateRiders(cfg, line, level) {
    const rng = makeRng(level.seed * 7919 + 7);
    const d = cfg.demand;
    const t0 = -cfg.shift.warmup;
    const t1 = cfg.shift.length;
    const riders = [];

    for (const st of line.stations) {
      const surges = line.events.filter((e) => e.type === 'surge' && e.station === st.k);
      const rateAt = (t) => {
        let r = st.rate * (1 + d.waveAmplitude * Math.sin((2 * Math.PI * t) / d.wavePeriod + st.phase));
        for (const s of surges) if (t >= s.at && t < s.at + s.duration) r += s.extraRate;
        return Math.max(0, r);
      };
      const maxRate = st.rate * (1 + d.waveAmplitude) + surges.reduce((a, s) => a + s.extraRate, 0);
      if (maxRate <= 0) continue;

      // Destination weights: every other station, weighted by attraction.
      const dests = line.stations.filter((o) => o.k !== st.k);
      const wsum = dests.reduce((a, o) => a + o.attract, 0);

      let t = t0;
      while (true) {
        t += -Math.log(1 - rng()) / maxRate; // next candidate arrival
        if (t >= t1) break;
        if (rng() * maxRate > rateAt(t)) continue; // thinned out
        let pick = rng() * wsum, dest = dests[0];
        for (const o of dests) { pick -= o.attract; if (pick <= 0) { dest = o; break; } }
        riders.push({ id: 0, o: st.k, d: dest.k, dir: dest.k > st.k ? 0 : 1, tA: t, tB: null, tX: null, train: null });
      }
    }
    riders.sort((a, b) => a.tA - b.tA);
    riders.forEach((r, i) => (r.id = i));
    return riders;
  }

  // ===================================================================
  // The simulation
  // ===================================================================

  class Sim {
    /**
     * @param cfg    MD.CONFIG
     * @param level  one entry of MD.LEVELS
     * @param opts   { hard: bool }  hard mode only changes what the player
     *               can see, never the physics, so the baseline is shared.
     */
    constructor(cfg, level, opts = {}) {
      this.cfg = cfg;
      this.level = level;
      this.hard = !!opts.hard;
      this.line = buildLine(cfg, level);
      this.riders = generateRiders(cfg, this.line, level);
      this.nextRider = 0;     // index of the next rider who hasn't appeared yet
      this.rng = makeRng(level.seed * 31 + 3); // for estimates and staff noise
      this.t = -cfg.shift.warmup;
      this.log = [];          // every event, for analysis / export
      this.radio = [];        // the subset shown to the player as messages
      this.pendingEvents = this.line.events.slice();
      this.logging = false;   // stays off during warmup

      // Station runtime state: who is waiting, recent dwells, staff reports.
      this.stations = this.line.stations.map((s) => ({
        ...s,
        queue: [[], []],       // waiting riders, [eastbound, westbound]
        dwellHist: [],         // recent dwells: { t, train, dwell }
        report: null,          // last staff report: { t, w: [east, west] }
        asking: null,          // pending staff question: { doneAt }
      }));

      this.trains = this.placeTrains();
      this.advance(cfg.shift.warmup); // warm up to t = 0
      this.logging = true;
      this.emit('shift-start', {}, 'Shift started. ' + this.line.names[0] + ' to ' + this.line.names[this.line.N - 1] + ', ' + cfg.trains.count + ' trains.');
    }

    // ---------------------------------------------------------------
    // Setup
    // ---------------------------------------------------------------

    /**
     * Put each train where the timetable says it should be at the start.
     * Train i runs (i * headway) seconds ahead of train 0 in the cycle;
     * that offset is its phase `ph`, used for all schedule comparisons.
     */
    placeTrains() {
      const { C, H, TD, TA, L, SEG } = this.line;
      const trains = [];
      for (let i = 0; i < this.cfg.trains.count; i++) {
        const ph = md(-i * H, C); // train 1 leads, the rest follow at one headway each
        const tau = md(this.t + ph, C); // where in the cycle this train is now
        const tr = {
          id: i + 1, ph,
          s: 0, mode: 'run', stopP: 0,
          natLeft: 0, natTotal: 0, holdLeft: 0, holdTotal: 0, pendingHold: 0,
          depAt: 0, baseDepAt: 0, arrivedAt: this.t,
          riders: [], dwellHist: [],
          stuckUntil: -Infinity, incident: null,
          lastBoard: 0, lastAlight: 0,
        };
        // Walk the timetable to find where tau falls.
        for (let p = 0; p < L; p++) {
          if (tau < TD[p]) { // dwelling at stop p (only reachable for p > 0)
            tr.s = p; tr.stopP = p;
            if (p === SEG) { tr.mode = 'layover'; tr.depAt = tr.baseDepAt = this.t + (TD[p] - tau); }
            else { tr.mode = 'dwell'; tr.natLeft = tr.natTotal = TD[p] - tau; }
            break;
          }
          if (tau < TA[p + 1]) { // running on the segment after stop p
            tr.s = p + (tau - TD[p]) / this.line.R(p);
            break;
          }
          if (p === L - 1) { // in the west-terminal layover at the end of the cycle
            tr.s = 0; tr.stopP = 0; tr.mode = 'layover';
            tr.depAt = tr.baseDepAt = this.t + (C - tau);
          }
        }
        trains.push(tr);
      }
      return trains;
    }

    // ---------------------------------------------------------------
    // Geometry and schedule helpers
    // ---------------------------------------------------------------

    /** Station index of loop stop p. */
    stationOf(p) { return p <= this.line.SEG ? p : this.line.L - p; }

    /** Direction a train at loop position s is travelling: 0 east, 1 west. */
    dirOf(s) { return md(s, this.line.L) < this.line.SEG ? 0 : 1; }

    /** Position along the drawn line (station index, fractional) for loop s. */
    lineK(s) { s = md(s, this.line.L); return s <= this.line.SEG ? s : this.line.L - s; }

    /** Scheduled cycle time at which a train passes loop position s. */
    timeAt(s) {
      const j = Math.floor(s + 1e-9) % this.line.L;
      return this.line.TD[j] + (s - j) * this.line.R(j);
    }

    /** Loop position where the timetable wants a train at cycle time tau. */
    schedS(tau) {
      const { TA, TD, L, R, C } = this.line;
      tau = md(tau, C);
      for (let p = 0; p < L; p++) {
        if (tau < TD[p]) return p;
        if (tau < TA[p + 1]) return p + (tau - TD[p]) / R(p);
      }
      return 0;
    }

    /** Trains sorted by loop position (used to find the train ahead). */
    order() { return this.trains.slice().sort((a, b) => a.s - b.s); }

    /** The train directly ahead of tr (the next one along the loop). */
    leader(tr, ord = this.order()) {
      const i = ord.indexOf(tr);
      return ord[(i + 1) % ord.length];
    }

    /**
     * Headway gap in seconds between tr and the train ahead, measured in
     * scheduled running time (how long tr would take to reach where the
     * leader is now).
     */
    gapAhead(tr, ord) {
      const lead = this.leader(tr, ord);
      return md(this.timeAt(lead.s) - this.timeAt(tr.s), this.line.C) || this.line.C;
    }

    /**
     * Seconds late (+) or early (-) versus the timetable. For a train
     * standing at a stop we compare its EXPECTED departure, so a hold shows
     * up as lateness straight away.
     */
    lateness(tr) {
      const { C, TD } = this.line;
      const wrap = (v) => md(v + C / 2, C) - C / 2;
      if (tr.mode === 'run') return wrap(this.t + tr.ph - this.timeAt(tr.s));
      const expDep = tr.mode === 'layover' ? tr.depAt : this.t + tr.natLeft + tr.holdLeft;
      return wrap(expDep + tr.ph - TD[tr.stopP]);
    }

    /** Where this train should be right now according to the timetable. */
    scheduledS(tr) { return this.schedS(this.t + tr.ph); }

    // ---------------------------------------------------------------
    // Main loop
    // ---------------------------------------------------------------

    /** Advance the sim by `seconds`, in fixed ticks. */
    advance(seconds) {
      const dt = this.cfg.ui.simStep;
      const end = this.t + seconds;
      while (this.t < end - 1e-9) this.step(Math.min(dt, end - this.t));
    }

    /** One tick: riders appear, events fire, then every train moves. */
    step(dt) {
      this.t += dt;
      const t = this.t;

      // 1. Riders whose arrival time has come walk onto their platform.
      const R = this.riders;
      while (this.nextRider < R.length && R[this.nextRider].tA <= t) {
        const r = R[this.nextRider++];
        this.stations[r.o].queue[r.dir].push(r);
      }

      // 2. Scripted level events (breakdowns, surges).
      while (this.pendingEvents.length && this.pendingEvents[0].at <= t) {
        this.startEvent(this.pendingEvents.shift());
      }

      // 3. Staff reports that are due (hard mode).
      for (const st of this.stations) {
        if (st.asking && t >= st.asking.doneAt) this.finishStaffReport(st);
      }

      // 4. Trains. Sort once so every train can see the one ahead.
      const ord = this.order();
      for (const tr of ord) this.updateTrain(tr, dt, ord);
    }

    /** Move one train forward by dt according to its mode. */
    updateTrain(tr, dt, ord) {
      const t = this.t;
      const stuck = t < tr.stuckUntil;

      // Incident bookkeeping: reveal the cause, then announce recovery.
      const inc = tr.incident;
      if (inc && !inc.revealed && t >= inc.revealAt) {
        inc.revealed = true;
        this.emit('incident-reveal', { train: tr.id, cause: inc.cause, estimate: inc.estimate },
          'Train ' + tr.id + ': ' + inc.cause.toLowerCase() + '. Driver estimates about ' + Math.max(1, Math.round(inc.estimate / 60)) + ' min.', 'warn');
      }
      if (inc && !stuck) {
        tr.incident = null;
        this.emit('incident-clear', { train: tr.id }, 'Train ' + tr.id + ' is moving again.', 'ok');
      }

      if (tr.mode === 'run') {
        if (stuck) return; // stopped on the track
        const { L, R } = this.line;
        const base = Math.floor(tr.s + 1e-9);       // stop we last left
        const nextStop = base + 1;                 // stop we are heading to (may equal L)
        let ns = tr.s + dt / R(base % L);          // free-running progress
        const lead = this.leader(tr, ord);
        const gap = md(lead.s - tr.s, L) || L;
        ns = Math.min(ns, tr.s + gap - this.cfg.trains.minGap); // don't get too close (signals)
        if (ns >= nextStop - 1e-9) {
          tr.s = nextStop % L;
          this.arrive(tr);
        } else if (ns > tr.s) {
          tr.s = ns;
        }
        return;
      }

      if (tr.mode === 'dwell') {
        // Doors are open: late arrivals on the platform keep boarding and
        // stretch the natural dwell (not the player's hold).
        const n = this.board(tr);
        if (n && tr.natLeft > 0) {
          const extra = Math.min(n * this.cfg.dwell.perBoard, this.cfg.dwell.max - tr.natTotal);
          if (extra > 0) { tr.natLeft += extra; tr.natTotal += extra; }
        }
        // Count down the natural dwell first, then any hold.
        let rem = dt;
        if (tr.natLeft > 0) { const u = Math.min(rem, tr.natLeft); tr.natLeft -= u; rem -= u; }
        if (rem > 0 && tr.holdLeft > 0) tr.holdLeft = Math.max(0, tr.holdLeft - rem);
        if (!stuck && tr.natLeft <= 0 && tr.holdLeft <= 0) this.depart(tr);
        return;
      }

      if (tr.mode === 'layover') {
        this.board(tr);
        tr.holdLeft = Math.max(0, tr.depAt - Math.max(t, tr.baseDepAt)); // for display
        if (!stuck && t >= tr.depAt) this.depart(tr);
      }
    }

    /**
     * A train reaches stop p: riders for this station get off, waiting
     * riders get on, and we work out how long the doors stay open.
     */
    arrive(tr) {
      const { SEG } = this.line;
      const cd = this.cfg.dwell;
      const p = Math.round(tr.s) % this.line.L;
      const k = this.stationOf(p);
      const terminal = p === 0 || p === SEG;
      tr.stopP = p;
      tr.arrivedAt = this.t;

      // Alight: riders whose destination is here (everyone at a terminal).
      const stay = [];
      let alight = 0;
      for (const r of tr.riders) {
        if (terminal || r.d === k) { r.tX = this.t; alight++; } else stay.push(r);
      }
      tr.riders = stay;
      const board = this.board(tr);
      tr.lastAlight = alight;
      tr.lastBoard = board;

      if (terminal) {
        // Turn around and wait for the next scheduled departure, but never
        // less than the minimum turnaround time.
        tr.mode = 'layover';
        tr.baseDepAt = Math.max(this.t + this.cfg.timetable.minLayover, this.scheduledDeparture(tr, p));
        tr.depAt = tr.baseDepAt + tr.pendingHold;
        tr.holdTotal = tr.pendingHold;
        tr.holdLeft = tr.pendingHold;
      } else {
        tr.mode = 'dwell';
        tr.natTotal = tr.natLeft = Math.min(cd.max, cd.base + alight * cd.perAlight + board * cd.perBoard);
        tr.holdTotal = tr.holdLeft = tr.pendingHold;
      }
      tr.pendingHold = 0;
      this.emit('arrive', { train: tr.id, station: k, dir: this.dirOf(p), alight, board, load: tr.riders.length, late: Math.round(this.lateness(tr)) });
    }

    /**
     * The scheduled departure from terminal stop p closest to now. If the
     * train is late, that departure is already in the past and the train
     * leaves after the minimum turnaround.
     */
    scheduledDeparture(tr, p) {
      const { C, TD } = this.line;
      let T = this.t + md(TD[p] - (this.t + tr.ph), C); // next slot at or after now
      if (T - this.t > C / 2) T -= C;                    // we're late: use the slot we missed
      return T;
    }

    /** Board as many waiting riders as fit. Returns how many got on. */
    board(tr) {
      const st = this.stations[this.stationOf(tr.stopP)];
      const q = st.queue[this.dirOf(tr.stopP)];
      const cap = this.cfg.trains.capacity;
      let n = 0;
      while (q.length && tr.riders.length < cap) {
        const r = q.shift();
        r.tB = this.t;
        r.train = tr.id;
        tr.riders.push(r);
        n++;
      }
      return n;
    }

    /** Close the doors and go. Records the dwell for the info panels. */
    depart(tr) {
      const k = this.stationOf(tr.stopP);
      const dwell = this.t - tr.arrivedAt;
      const keep = this.cfg.dwell.historySize;
      const rec = { t: this.t, train: tr.id, station: k, dwell, held: tr.holdTotal };
      tr.dwellHist.unshift(rec); tr.dwellHist.length = Math.min(tr.dwellHist.length, keep);
      const st = this.stations[k];
      st.dwellHist.unshift(rec); st.dwellHist.length = Math.min(st.dwellHist.length, keep);
      tr.mode = 'run';
      tr.natLeft = tr.holdLeft = tr.holdTotal = 0;
      this.emit('depart', { train: tr.id, station: k, dir: this.dirOf(tr.stopP), dwell: Math.round(dwell), load: tr.riders.length });
    }

    // ---------------------------------------------------------------
    // Level events
    // ---------------------------------------------------------------

    /** Fire a scripted event. Add new event types here. */
    startEvent(e) {
      if (e.type === 'breakdown') {
        const tr = this.trains[e.train - 1];
        if (!tr) return;
        const err = (this.rng() * 2 - 1) * (e.estimateError || 0);
        tr.stuckUntil = this.t + e.duration;
        tr.incident = {
          cause: e.cause || 'Unknown problem',
          start: this.t,
          revealAt: this.t + (e.revealAfter || 0),
          estimate: Math.max(30, Math.round(e.duration * (1 + err))),
          revealed: false,
        };
        this.emit('incident', { train: tr.id, where: this.describeWhere(tr), duration: e.duration },
          'Train ' + tr.id + ' has stopped ' + this.describeWhere(tr) + '. Cause unknown.', 'bad');
      } else if (e.type === 'surge') {
        // Riders were generated up front; this just records it in the log.
        // It is deliberately not announced on the radio.
        this.emit('surge', { station: e.station, extraRate: e.extraRate, duration: e.duration });
      }
    }

    /** "at Canal" or "between Canal and Dock St", for radio messages. */
    describeWhere(tr) {
      const names = this.line.names;
      if (tr.mode !== 'run' || Math.abs(tr.s - Math.round(tr.s)) < 1e-6) return 'at ' + names[this.stationOf(Math.round(tr.s) % this.line.L)];
      const a = this.stationOf(Math.floor(tr.s)), b = this.stationOf(Math.floor(tr.s) + 1);
      return 'between ' + names[a] + ' and ' + names[b];
    }

    // ---------------------------------------------------------------
    // Player actions
    // ---------------------------------------------------------------

    /**
     * Apply a command from config.commands to a list of train ids.
     * Returns the plan actually applied: [{ train, amount }].
     */
    applyCommand(cmd, ids, amount) {
      const plan = this.planCommand(cmd, ids, amount);
      for (const { train, amount: a } of plan) {
        const tr = this.trains[train - 1];
        if (cmd.type === 'hold') this.holdTrain(tr, a);
        else if (cmd.type === 'release') this.releaseTrain(tr);
      }
      const text = cmd.type === 'hold'
        ? 'You: hold ' + plan.map((x) => x.train + ' +' + fmt(x.amount)).join(', ') + '.'
        : 'You: ' + cmd.label.toLowerCase() + ' ' + plan.map((x) => x.train).join(', ') + '.';
      this.emit('command', { command: cmd.id, plan }, text, 'you');
      return plan;
    }

    /**
     * Work out who gets what without applying it (the UI uses this to
     * preview amounts on the map). For a cascade, trains are grouped by
     * direction and the one furthest along gets 1x, the next 2x, and so on,
     * which opens a gap that grows linearly toward the back.
     */
    planCommand(cmd, ids, amount) {
      const trs = ids.map((id) => this.trains[id - 1]).filter(Boolean);
      if (cmd.type !== 'hold' || cmd.spread !== 'cascade') return trs.map((tr) => ({ train: tr.id, amount }));
      const out = [];
      for (const dir of [0, 1]) {
        trs.filter((tr) => this.dirOf(tr.s) === dir)
          .sort((a, b) => b.s - a.s) // furthest along first
          .forEach((tr, i) => out.push({ train: tr.id, amount: amount * (i + 1) }));
      }
      return out;
    }

    /** Hold a train: now if it is standing at a stop, else at its next stop. */
    holdTrain(tr, amount) {
      if (tr.mode === 'dwell') { tr.holdLeft += amount; tr.holdTotal += amount; }
      else if (tr.mode === 'layover') { tr.depAt += amount; tr.holdTotal += amount; tr.holdLeft = tr.depAt - Math.max(this.t, tr.baseDepAt); }
      else tr.pendingHold += amount;
    }

    /** Cancel any hold on a train. */
    releaseTrain(tr) {
      tr.pendingHold = 0;
      tr.holdLeft = 0;
      tr.holdTotal = 0;
      if (tr.mode === 'layover') tr.depAt = tr.baseDepAt;
    }

    /** Hard mode: ask staff at station k how busy it is (answer comes later). */
    askStaff(k) {
      const st = this.stations[k];
      if (st.asking) return false;
      const h = this.cfg.hard;
      st.asking = { at: this.t, doneAt: this.t + h.staffDelayMin + this.rng() * (h.staffDelayMax - h.staffDelayMin) };
      this.emit('ask-staff', { station: k }, 'You: asked staff at ' + st.name + ' how busy it is.', 'you');
      return true;
    }

    finishStaffReport(st) {
      const noise = () => 1 + (this.rng() * 2 - 1) * this.cfg.hard.staffNoise;
      const w = st.queue.map((q) => Math.max(0, Math.round((q.length * noise()) / 5) * 5)); // staff round to 5
      st.report = { t: this.t, w };
      st.asking = null;
      const total = w[0] + w[1];
      this.emit('staff-report', { station: st.k, reported: w, actual: st.queue.map((q) => q.length) },
        'Staff at ' + st.name + ': ' + (total === 0 ? 'platform is quiet.' : 'about ' + total + ' waiting (' + w[0] + ' eastbound, ' + w[1] + ' westbound).'));
    }

    // ---------------------------------------------------------------
    // Logging, metrics and export
    // ---------------------------------------------------------------

    /**
     * Record an event. Everything goes into `log` (for analysis); events
     * with a message also go to `radio`, which the UI shows.
     */
    emit(type, data, msg, kind) {
      if (!this.logging) return;
      const e = Object.assign({ t: Math.round(this.t * 100) / 100, type }, data);
      this.log.push(e);
      if (msg) this.radio.push({ t: this.t, msg, kind: kind || 'info' });
    }

    /**
     * Running totals for riders who arrived during the shift (t >= 0).
     * Wait counts until boarding (or now); ride counts until getting off
     * (or now). Cost is what the score compares.
     */
    metrics() {
      const t = this.t, sc = this.cfg.score;
      let n = 0, wait = 0, ride = 0, waitingNow = 0;
      for (let i = 0; i < this.nextRider; i++) {
        const r = this.riders[i];
        if (r.tB === null) waitingNow++;
        if (r.tA < 0) continue;
        n++;
        wait += (r.tB === null ? t : r.tB) - r.tA;
        if (r.tB !== null) ride += (r.tX === null ? t : r.tX) - r.tB;
      }
      return {
        riders: n,
        waitingNow,
        waitMin: wait / 60,
        rideMin: ride / 60,
        avgWait: n ? wait / n : 0,
        cost: (wait * sc.waitWeight + ride * sc.rideWeight) / 60,
      };
    }

    /** True once the scored shift is over. */
    get done() { return this.t >= this.cfg.shift.length - 1e-9; }

    /** Everything needed to analyse a run later, as plain JSON. */
    exportData() {
      return {
        game: 'minidispatch',
        version: 1,
        level: this.level,
        hard: this.hard,
        config: this.cfg,
        line: { names: this.line.names, runs: this.line.runs, busy: [...this.line.busy], cameras: [...this.line.cameras], cycle: this.line.C, headway: this.line.H },
        metrics: this.metrics(),
        riderFields: ['id', 'origin', 'dest', 'tArrive', 'tBoard', 'tAlight', 'train'],
        riders: this.riders.slice(0, this.nextRider).map((r) => [r.id, r.o, r.d, round2(r.tA), round2(r.tB), round2(r.tX), r.train]),
        events: this.log,
      };
    }

    /** Play a level to the end with no commands. Used for the baseline. */
    static runDoNothing(cfg, level) {
      const s = new Sim(cfg, level, {});
      s.advance(cfg.shift.length - s.t);
      return s.metrics();
    }
  }

  const round2 = (v) => (v === null ? null : Math.round(v * 100) / 100);

  MD.Sim = Sim;
  MD.util = { makeRng, md, fmt, shuffle };
  if (typeof module !== 'undefined') module.exports = { Sim, makeRng, md, fmt };
})(typeof window !== 'undefined' ? window : globalThis);
