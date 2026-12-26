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

  /**
   * Deep merge for level overrides: returns a copy of `base` with every
   * key in `over` replaced (objects merged, everything else overwritten).
   * Functions in the config (like dwell.riderSeconds) are kept.
   */
  function deepMerge(base, over) {
    if (!over) return base;
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    for (const k of Object.keys(over)) {
      const b = base ? base[k] : undefined, o = over[k];
      out[k] = b && o && typeof b === 'object' && typeof o === 'object' && !Array.isArray(o) ? deepMerge(b, o) : o;
    }
    return out;
  }

  /** Piecewise-linear lookup in [[t, value], ...] (flat outside the ends). */
  function ramp(points, t) {
    if (!points || !points.length) return 1;
    if (t <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [t1, v1] = points[i];
      if (t <= t1) { const [t0, v0] = points[i - 1]; return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0 || 1); }
    }
    return points[points.length - 1][1];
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
    // cum[p] = running seconds from the west terminal to stop p (no dwell)
    const cum = [0];
    for (let p = 0; p < L; p++) cum.push(cum[p] + R(p));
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

    return { N, SEG, L, runs, xs, names, stations, busy, cameras, R, TA, TD, C, H, cum, events };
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
        let r = st.rate * ramp(level.demandRamp, t) * (1 + d.waveAmplitude * Math.sin((2 * Math.PI * t) / d.wavePeriod + st.phase));
        for (const s of surges) if (t >= s.at && t < s.at + s.duration) r += s.extraRate;
        return Math.max(0, r);
      };
      const maxRamp = level.demandRamp ? Math.max(...level.demandRamp.map((p) => p[1])) : 1;
      const maxRate = st.rate * maxRamp * (1 + d.waveAmplitude) + surges.reduce((a, s) => a + s.extraRate, 0);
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

  /**
   * Invent a "historical" table of typical riders per train: for each
   * half hour (cfg.history.bandMinutes) and each station and direction, how
   * many usually get on and off a train that runs on schedule.
   *
   * The numbers come from the same demand curves the sim uses (expected
   * value, without surge events), plus some noise so history is a good
   * but imperfect guide, like real data averaged over cfg.history.days
   * past days. Everything is tunable in config/game.config.js (history).
   * A level can also replace any cell with level.history.overrides.
   */
  function buildHistory(cfg, line, level) {
    const hcfg = cfg.history, d = cfg.demand;
    const rng = makeRng(level.seed * 104729 + 11);
    const N = line.N, H = line.H, bandSeconds = hcfg.bandMinutes * 60;
    const wsum = (k) => line.stations.reduce((a, o) => a + (o.k === k ? 0 : o.attract), 0);
    const rateAt = (st, t) => st.rate * ramp(level.demandRamp, t) * (1 + d.waveAmplitude * Math.sin((2 * Math.PI * t) / d.wavePeriod + st.phase));
    const bands = [];
    for (let t0 = 0; t0 < cfg.shift.length; t0 += bandSeconds) {
      // average each station's arrival rate over the band (sampled each minute)
      const avg = line.stations.map((st) => {
        let sum = 0, n = 0;
        for (let t = t0; t < t0 + bandSeconds; t += 60) { sum += rateAt(st, t); n++; }
        return sum / n;
      });
      const rows = [];
      for (let k = 0; k < N; k++) {
        const cell = [];
        for (let dir = 0; dir < 2; dir++) {
          const served = !((k === N - 1 && dir === 0) || (k === 0 && dir === 1));
          // boardings: riders appearing at k heading this way, per headway
          const towards = line.stations.filter((o) => (dir === 0 ? o.k > k : o.k < k));
          const pDir = towards.reduce((a, o) => a + o.attract, 0) / wsum(k);
          let on = served ? avg[k] * pDir * H : 0;
          // alightings: riders from upstream stations whose destination is k
          let off = 0;
          for (const o of line.stations) {
            if ((dir === 0 && o.k < k) || (dir === 1 && o.k > k)) off += avg[o.k] * (line.stations[k].attract / wsum(o.k)) * H;
          }
          const noise = () => 1 + (rng() * 2 - 1) * hcfg.noise;
          cell.push({ on: Math.round(on * noise()), off: Math.round(off * noise()) });
        }
        rows.push(cell);
      }
      bands.push({ start: t0, end: Math.min(cfg.shift.length, t0 + bandSeconds), rows });
    }
    for (const o of (level.history && level.history.overrides) || []) {
      const b = bands.find((x) => x.start <= o.at && o.at < x.end) || bands[0];
      Object.assign(b.rows[o.station][o.dir], o.value);
    }
    return { bandSeconds, days: hcfg.days, bands };
  }

  // ===================================================================
  // The simulation
  // ===================================================================

  class Sim {
    /**
     * @param cfg    MD.CONFIG
     * @param level  one entry of MD.LEVELS
     * @param opts   { hard: bool, yard: station index, manual: bool }
     *               manual: a player is there to send trains from the yard
     *               (needs config depot.manual too). Without it, trains leave
     *               on the timetable, as in the baseline run. Hard mode only
     *               changes what the player can see, never the physics, so
     *               the baseline is shared. `yard` is the depot station
     *               picked for this game (see Sim.pickYard); without it the
     *               level/config value, else a pick from the level seed.
     */
    constructor(cfg, level, opts = {}) {
      cfg = deepMerge(cfg, level.config); // per-level overrides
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
      this.problems = [];     // validity-check failures (should stay empty)
      // Headway goal: the longest gap between two trains leaving any
      // platform decides the stars. tiers[i] = the longest gap allowed for
      // i+1 stars (seconds, from cfg.score.headwayTiers x scheduled headway,
      // rounded up). The 3-star limit is "the goal".
      const step = cfg.score.headwayGoalRound;
      this.tiers = cfg.score.headwayTiers.map((f) => Math.ceil((this.line.H * f) / step) * step);
      this.goal = this.tiers[this.tiers.length - 1];
      this.lastDep = this.line.stations.map(() => [null, null]); // last serving departure per platform side
      this.lastDepTr = this.line.stations.map(() => [null, null]); // ...and the train that made it
      this.headways = [];     // scored headways: { t, station, dir, train, hw }
      // Made-up history of typical boardings and alightings (see buildHistory).
      this.history = buildHistory(cfg, this.line, level);
      this.nextCheck = 0;     // next game time to run validate()
      // Depot/yard station for empty-start levels.
      this.yard = Sim.pickYard(cfg, level, makeRng(level.seed * 17 + 9), opts.yard);

      // Station runtime state: who is waiting, recent dwells, staff reports.
      this.stations = this.line.stations.map((s) => ({
        ...s,
        queue: [[], []],       // waiting riders, [eastbound, westbound]
        standing: [null, null],// train standing at each platform side right now (doors open)
        dwellHist: [],         // recent dwells: { t, train, dwell }
        report: null,          // last staff report: { t, w: [east, west] }
        asking: null,          // pending staff question: { doneAt }
      }));

      this.manual = !!(cfg.depot.manual && opts.manual); // trains leave the yard only when sent
      this.plan = [];         // yard departures the timetable suggests: { t, p }, in order
      this.trains = this.placeTrains();
      if (cfg.depot.manual) this.addSpares();
      this.planned = this.plannedDepartures();
      this.advance(cfg.shift.warmup); // warm up to t = 0
      this.logging = true;
      this.emit('shift-start', {}, 'Shift started. ' + this.line.names[0] + ' to ' + this.line.names[this.line.N - 1] + ', ' + cfg.trains.count + ' trains' +
        (level.startEmpty ? ', all in the yard at ' + this.line.names[this.yard] + '. ' +
          (this.manual ? 'They leave when you send them.'
            : 'They leave one at a time' + (this.yard > 0 && this.yard < this.line.N - 1 ? ', in both directions.' : '.')) : '.') +
        (this.manual && !level.startEmpty && this.yardTrains().length ? ' A spare waits in the yard at ' + this.line.names[this.yard] + '.' : ''));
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
      const empty = !!this.level.startEmpty;
      const lead = this.cfg.depot.firstDeparture; // depot levels: first train leaves this long after t = 0
      // Depot levels: a train can enter service at the yard station going
      // east (loop stop Y) or west (loop stop L - Y). The ends only have one.
      const entries = this.yardStops();
      const wait = (p, ph) => md(TD[p] - this.t - ph + 1e-6, C) - 1e-6; // s until a train with phase ph next leaves stop p
      // Shift every phase by the same amount so the first train out leaves
      // the yard exactly `lead` seconds after the start.
      let shift = 0;
      if (empty) {
        shift = Infinity;
        for (let i = 0; i < this.cfg.trains.count; i++) {
          for (const p of entries) shift = Math.min(shift, wait(p, md(-i * H, C)) - lead);
        }
      }
      for (let i = 0; i < this.cfg.trains.count; i++) {
        // Trains are spread one headway apart round the cycle (train 1
        // leads), as in the timetable.
        const ph = md(-i * H + shift, C);
        const tau = md(this.t + ph, C); // where in the cycle this train is now
        const tr = {
          id: i + 1, ph,
          s: 0, mode: 'run', stopP: 0,
          // dwell state (see updateTrain): doors-open time, riders still to
          // get off, banked rider-moving time, closing countdown
          doorT: 0, toAlight: [], flow: 0, closeLeft: 0,
          holdLeft: 0, holdTotal: 0, pendingHold: 0,
          depAt: 0, baseDepAt: 0, arrivedAt: this.t,
          riders: [], dwellHist: [],
          stuckUntil: -Infinity, incident: null,
          stopBoard: 0, stopAlight: 0, // riders on / off at the current or last stop
          deployAt: null, // depot levels: when the train appears at the terminal
          deployedAt: -Infinity, // when it came out of the depot (-Infinity = started on the line)
          entryS: 0,      // depot levels: loop stop where it enters service
          skipLeft: 0,    // express: intermediate stations still to run through
          walkOn: [],     // riders who reached the platform while this train stood there
          atSignal: false,// running but stopped behind the train ahead
          spare: false,   // extra train with no timetable slot (config depot.spares)
          sent: false,    // manual dispatch: the player has sent it (it may still wait for the platform)
          lapped: false,  // has been all the way round to where it entered service
        };
        if (empty) {
          // Waits in the depot until shortly before its first departure.
          // At a middle yard it takes whichever direction's slot comes
          // first, so the service fills in both ways at once.
          tr.mode = 'depot';
          tr.entryS = entries.reduce((a, b) => (wait(b, ph) < wait(a, ph) ? b : a));
          tr.baseDepAt = tr.depAt = tr.firstDep = this.t + wait(tr.entryS, ph);
          tr.deployAt = Math.max(this.t, tr.depAt - this.cfg.depot.appearBefore);
          trains.push(tr);
          continue;
        }
        // Walk the timetable to find where tau falls.
        for (let p = 0; p < L; p++) {
          if (tau < TD[p]) { // dwelling at stop p (only reachable for p > 0)
            tr.s = p; tr.stopP = p;
            this.stations[this.stationOf(p)].standing[this.dirOf(p)] = tr;
            if (p === SEG) { tr.mode = 'layover'; tr.depAt = tr.baseDepAt = this.t + (TD[p] - tau); }
            else { tr.mode = 'dwell'; tr.doorT = this.cfg.timetable.scheduledDwell - (TD[p] - tau); tr.closeLeft = this.cfg.dwell.closeTime; }
            break;
          }
          if (tau < TA[p + 1]) { // running on the segment after stop p
            tr.s = p + (tau - TD[p]) / this.line.R(p);
            break;
          }
          if (p === L - 1) { // in the west-terminal layover at the end of the cycle
            tr.s = 0; tr.stopP = 0; tr.mode = 'layover';
            this.stations[0].standing[0] = tr;
            tr.depAt = tr.baseDepAt = this.t + (C - tau);
          }
        }
        trains.push(tr);
      }
      if (empty) {
        // Number trains in the order they leave the yard (level events
        // name trains by number, so "train 2" is always the second out).
        trains.sort((a, b) => a.depAt - b.depAt).forEach((tr, i) => { tr.id = i + 1; });
        this.plan = trains.map((tr) => ({ t: tr.firstDep, p: tr.entryS }));
      }
      return trains;
    }

    // ---------------------------------------------------------------
    // Manual dispatch: sending trains from the yard
    // ---------------------------------------------------------------

    /** Loop stops where a train can leave the yard: one at an end, two (east, west) in the middle. */
    yardStops() {
      const { SEG, L } = this.line, Y = this.yard;
      return Y === 0 ? [0] : Y === SEG ? [SEG] : [Y, L - Y];
    }

    /**
     * depot.spares extra trains wait in the yard on every level. They have
     * no timetable slot: only the player sends them, after the others.
     */
    addSpares() {
      const p = this.yardStops()[0];
      for (let i = 0; i < this.cfg.depot.spares; i++) {
        this.trains.push({ ...this.trains[0], id: this.trains.length + 1, ph: 0, s: p, stopP: p, entryS: p,
          mode: 'depot', spare: true, firstDep: undefined, riders: [], toAlight: [], walkOn: [], dwellHist: [],
          depAt: Infinity, baseDepAt: Infinity, deployAt: Infinity });
      }
    }

    /** Trains in the yard that haven't been sent yet, in the order they go. */
    yardTrains() { return this.trains.filter((tr) => tr.mode === 'depot' && !tr.sent); }

    /**
     * The timetable's suggestion for the next train: { at, p } = when to
     * send it (early enough to load and leave on time) and from which loop
     * stop. null if nothing is waiting or it is a spare with no slot.
     */
    nextSlot() {
      const tr = this.yardTrains()[0];
      const slot = tr && this.plan[tr.id - 1];
      return slot ? { at: slot.t - this.cfg.depot.loadTime, p: slot.p } : null;
    }

    /**
     * Send the next train out of the yard from loop stop p. It comes onto
     * the platform as soon as that is clear, loads for depot.loadTime, and
     * leaves. Returns the train, or null if there is none to send.
     */
    sendTrain(p) {
      const tr = this.yardTrains()[0];
      if (!this.manual || !tr || !this.yardStops().includes(p)) return null;
      const slot = this.nextSlot(), off = slot ? Math.round(this.t - slot.at) : null;
      tr.sent = true;
      tr.entryS = p;
      this.emit('send', { train: tr.id, dir: this.dirOf(p), offTimetable: off },
        'You: send train ' + tr.id + ' towards ' + this.endName(p) +
        (off === null || Math.abs(off) < 10 ? '.' : ', ' + fmt(Math.abs(off)) + (off < 0 ? ' before' : ' after') + ' the timetable.'), 'you');
      return tr;
    }

    /** Name of the last station in the direction a train at loop stop p travels. */
    endName(p) { return this.line.names[this.dirOf(p) === 0 ? this.line.N - 1 : 0]; }

    /**
     * What sending a train from loop stop p right now would do there:
     * { ahead, behind } = seconds between it and the train before / after
     * it at the yard platform. null = no such train yet.
     */
    sendPreview(p) {
      const { C, TD } = this.line, k = this.stationOf(p), dir = this.dirOf(p), c = this.cfg;
      const times = []; // when each train on the line next leaves this platform
      for (const tr of this.active()) {
        let left = 0; // seconds still lost to a breakdown
        if (this.t < tr.stuckUntil) {
          const inc = tr.incident;
          left = inc && inc.revealed ? Math.max(0, inc.start + inc.estimate - this.t) : c.forecast.unknownStop;
        }
        times.push(left + (tr.mode === 'run' ? this.t + md(TD[p] - this.timeAt(tr.s), C)
          : this.expectedDeparture(tr) + (tr.stopP === p ? 0 : md(TD[p] - TD[tr.stopP], C))));
      }
      // A train standing at this platform has to clear it first.
      const here = this.stations[k].standing[dir];
      const dep = Math.max(this.t, here ? this.expectedDeparture(here) + c.trains.minGapSeconds : 0) + c.depot.loadTime;
      const before = times.filter((x) => x <= dep), after = times.filter((x) => x > dep);
      if (this.lastDep[k][dir] !== null) before.push(this.lastDep[k][dir]);
      return { ahead: before.length ? dep - Math.max(...before) : null, behind: after.length ? Math.min(...after) - dep : null };
    }

    /**
     * Manual dispatch, scoring: every departure the timetable plans at each
     * platform side, on a day when all goes well. Null for levels that
     * start with trains running (their planned gaps are all one headway).
     */
    plannedDepartures() {
      if (!this.level.startEmpty || !this.cfg.depot.manual) return null;
      const { N, L, C, TD, H } = this.line;
      return this.line.stations.map((_, k) => [0, 1].map((dir) => {
        if ((k === N - 1 && dir === 0) || (k === 0 && dir === 1)) return [];
        const p = dir === 0 ? k : L - k, out = [];
        this.plan.forEach((s) => {
          for (let t = s.t + md(TD[p] - TD[s.p], C); t < this.cfg.shift.length + C; t += C) out.push(t);
        });
        out.sort((a, b) => a - b);
        // As if a train had left one headway before the first one, so an
        // on-time first train counts as one normal gap and a late one as
        // more. It gets some grace, because it meets every waiting crowd.
        out.unshift(out[0] - H + Math.min(H, this.cfg.depot.firstTrainGrace));
        return out;
      }));
    }

    /**
     * Manual dispatch, scoring: the gap at platform (k, dir) from time a to
     * time b, less any hole the timetable itself has there. (From a middle
     * yard some slots have no train until it comes round from the other
     * end; the player isn't charged for those.) Waiting to send a train is
     * never free: past its slot, the gap grows second by second.
     */
    scoredGap(k, dir, a, b) {
      let excused = 0;
      const plan = this.planned ? this.planned[k][dir] : [];
      for (let i = 1; i < plan.length && plan[i - 1] < b; i++) {
        excused += Math.max(0, Math.min(b, plan[i]) - Math.max(a, plan[i - 1]) - this.line.H);
      }
      return b - a - excused;
    }

    /** The gap still open at platform (k, dir), or null if it doesn't count (yet). */
    openGap(k, dir) {
      const a = this.lastDep[k][dir];
      if ((k === 0 && dir === 1) || (k === this.line.N - 1 && dir === 0)) return null; // no service that way
      if (!this.cfg.depot.manual) return a === null ? null : this.t - a - this.unservedOpen(k, dir, this.lastDepTr[k][dir]) * this.line.H;
      if (a !== null) return this.scoredGap(k, dir, a, this.t);
      if (!this.planned) return null;
      // No train yet: counts once the first one is late.
      const g = this.scoredGap(k, dir, this.planned[k][dir][0], this.t);
      return g > this.line.H ? g : null;
    }

    /**
     * Pick the yard station for a game: `forced` (from the caller), else
     * the level's `yard`, else config depot.yard, else random: one of the
     * two ends with chance depot.endChance, otherwise any middle stop.
     * rand() returns [0, 1); the game passes Math.random so every game
     * differs, the sim falls back to the level seed so runs repeat.
     */
    static pickYard(cfg, level, rand, forced) {
      cfg = deepMerge(cfg, level.config);
      const N = cfg.line.stations;
      const fixed = [forced, level.yard, cfg.depot.yard].find((v) => v !== undefined && v !== null);
      if (fixed !== undefined) return Math.max(0, Math.min(N - 1, Math.round(fixed)));
      if (N < 3 || rand() < cfg.depot.endChance) return rand() < 0.5 ? 0 : N - 1;
      return 1 + Math.floor(rand() * (N - 2));
    }

    /** True if the train is standing at either end of the line. */
    atTerminal(tr) { const k = this.stationOf(tr.stopP); return tr.mode !== 'run' && (k === 0 || k === this.line.N - 1); }

    // ---------------------------------------------------------------
    // Geometry and schedule helpers
    // ---------------------------------------------------------------

    /** Station index of loop stop p. */
    stationOf(p) { return p <= this.line.SEG ? p : this.line.L - p; }

    /** Direction a train at loop position s is travelling: 0 east, 1 west. */
    dirOf(s) { return md(s, this.line.L) < this.line.SEG ? 0 : 1; }

    /** Position along the drawn line (station index, fractional) for loop s. */
    lineK(s) { s = md(s, this.line.L); return s <= this.line.SEG ? s : this.line.L - s; }

    /**
     * Distance along the loop in RUNNING SECONDS (no dwell): how long a
     * train takes to drive from the west terminal to loop position s.
     */
    distOf(s) {
      const j = Math.floor(s + 1e-9) % this.line.L;
      return this.line.cum[j] + (s - j) * this.line.R(j);
    }

    /** Running seconds from train a forward to train b (the whole loop if b is a). */
    gapDist(a, b) {
      const D = this.line.cum[this.line.L];
      return a === b ? D : md(this.distOf(b.s) - this.distOf(a.s), D);
    }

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

    /** Trains on the line (not in the depot). */
    active() { return this.trains.filter((tr) => tr.mode !== 'depot'); }

    /** Active trains sorted by loop position (used to find the train ahead). */
    order() { return this.active().sort((a, b) => a.s - b.s); }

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
     * Every meaningful "train -> train ahead" pair with its gap in seconds.
     * While trains are still coming out of the depot, the front train has
     * nobody ahead of it: its "leader" would be the newest train, all the
     * way round the loop. That pair is left out until every train is out.
     */
    gapPairs(ord = this.order()) {
      if (ord.length < 2) return [];
      const deploying = this.trains.some((tr) => tr.mode === 'depot' && !tr.spare);
      const L = this.line.L;
      // While deploying, a pair only counts if the train ahead has already
      // run over the spot where the follower is now (it came out of the
      // yard behind it). Otherwise the stretch between them hasn't had a
      // train yet and there is no gap to speak of.
      const covered = (lead, tr) => lead.deployedAt === -Infinity || lead.lapped ||
        md(tr.s - lead.entryS, L) <= md(lead.s - lead.entryS, L) + 1e-9;
      return ord
        .map((tr) => ({ tr, lead: this.leader(tr, ord), gap: this.gapAhead(tr, ord) }))
        .filter((p) => !deploying || covered(p.lead, p.tr));
    }

    /**
     * Seconds late (+) or early (-) versus the timetable. For a train
     * standing at a stop we compare its EXPECTED departure, so a hold shows
     * up as lateness straight away.
     */
    lateness(tr) {
      const { C, TD } = this.line;
      const wrap = (v) => md(v + C / 2, C) - C / 2;
      if (tr.mode === 'depot') return 0;
      if (tr.mode === 'run') return wrap(this.t + tr.ph - this.timeAt(tr.s));
      return wrap(this.expectedDeparture(tr) + tr.ph - TD[tr.stopP]);
    }

    /**
     * Best guess of when a standing train will leave: at a terminal, its
     * departure slot; at a station, the rider moves still to do (at base
     * speed), the minimum dwell, closing the doors and any hold.
     */
    expectedDeparture(tr) {
      if (tr.mode === 'layover' || tr.mode === 'depot') return tr.depAt;
      const d = this.cfg.dwell;
      const q = this.platformQueue(tr);
      const moves = tr.toAlight.length * d.alightBase + Math.min(q.length + tr.walkOn.length, this.cfg.trains.capacity - tr.riders.length) * d.boardBase;
      const natural = Math.max(d.minDwell - tr.doorT, moves) + (tr.closeLeft || d.closeTime);
      return this.t + Math.min(natural, Math.max(0, d.max - tr.doorT) + d.closeTime) + tr.holdLeft;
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
        const st = this.stations[r.o], here = st.standing[r.dir];
        // If a train is standing at this platform, the rider walks straight
        // to its doors instead of joining the platform crowd (so dots don't
        // pop up and vanish). If the doors close first, they join the
        // platform then (see depart).
        if (here) here.walkOn.push(r); else st.queue[r.dir].push(r);
      }

      // 2. Scripted level events (breakdowns, surges).
      while (this.pendingEvents.length && this.pendingEvents[0].at <= t) {
        this.startEvent(this.pendingEvents.shift());
      }

      // 3. Staff reports that are due (hard mode).
      for (const st of this.stations) {
        if (st.asking && t >= st.asking.doneAt) this.finishStaffReport(st);
      }

      // 4. Depot: trains whose time has come (or that the player has sent)
      //    appear at the yard platform, as long as it is free.
      for (const tr of this.trains) {
        if (tr.mode === 'depot' && (this.manual ? tr.sent : t >= tr.deployAt)) this.tryDeploy(tr);
      }

      // 5. Trains. Sort once so every train can see the one ahead.
      const ord = this.order();
      for (const tr of ord) this.updateTrain(tr, dt, ord);

      // 6. Every few seconds, check that the state still makes sense.
      const every = this.cfg.ui.checkEvery;
      if (every > 0 && t >= this.nextCheck) {
        this.nextCheck = t + every;
        const bad = this.validate();
        if (bad.length) {
          this.problems.push(...bad.map((m) => ({ t, m })));
          if (typeof console !== 'undefined') console.error('minidispatch sim check failed at t=' + t.toFixed(1), bad);
        }
      }
    }

    /** Put a depot train onto its yard platform if it is free. */
    tryDeploy(tr) {
      // Free if the platform is empty and no train is within minGapSeconds
      // of it, either just leaving or about to arrive.
      const D = this.line.cum[this.line.L], gap = this.cfg.trains.minGapSeconds;
      const p = tr.entryS, k = this.stationOf(p), dir = this.dirOf(p), at = this.distOf(p);
      if (this.stations[k].standing[dir]) return;
      const blocked = this.active().some((o) => { const d = md(this.distOf(o.s) - at, D); return d < gap || D - d < gap; });
      if (blocked) return;
      // 'layover' = standing with doors open until a set departure time,
      // the same state as a turnaround at the ends.
      tr.mode = 'layover';
      tr.deployedAt = this.t;
      tr.s = p; tr.stopP = p; tr.arrivedAt = this.t;
      tr.walkOn = [];
      this.stations[k].standing[dir] = tr; tr.doorT = 0; tr.flow = 0; tr.toAlight = [];
      tr.stopBoard = tr.stopAlight = 0;
      if (this.manual) {
        // The train's own timetable starts from when it really leaves, so
        // the spacing you choose lasts: it isn't undone at the next end.
        tr.baseDepAt = this.t + this.cfg.depot.loadTime;
        tr.ph = md(this.line.TD[p] - tr.baseDepAt, this.line.C);
      } else tr.baseDepAt = Math.max(tr.depAt, this.t + this.cfg.timetable.minLayover);
      tr.depAt = tr.baseDepAt + tr.pendingHold;
      tr.holdTotal = tr.pendingHold; tr.pendingHold = 0;
      this.emit('deploy', { train: tr.id, departs: Math.round(tr.depAt) }, 'Train ' + tr.id + ' is out of the yard at ' + this.line.names[k] + ', heading ' + (dir === 0 ? 'east' : 'west') + '.', 'ok');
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
        // Work in "running seconds" along the loop (see distOf): a train
        // covers dt of them per tick, but must stay minGapSeconds behind the
        // train ahead (signals). This also keeps trains from overlapping on
        // the map.
        const lead = this.leader(tr, ord);
        const room = this.gapDist(tr, lead) - this.cfg.trains.minGapSeconds;
        const adv = Math.min(dt, room);
        tr.atSignal = adv <= 0;
        if (adv <= 0) return; // waiting at a signal (too close to the train ahead)
        const d = this.distOf(tr.s) + adv;
        const cum = this.line.cum;
        if (d >= cum[nextStop] - 1e-9) {
          tr.s = nextStop % L;
          this.arrive(tr);
        } else {
          tr.s = base + (d - cum[base]) / R(base % L);
        }
        return;
      }

      if (tr.mode === 'dwell') {
        tr.doorT += dt;
        // Riders get off, then on, one at a time (see moveRiders).
        let pending = this.moveRiders(tr, dt);
        const d = this.cfg.dwell;
        if (tr.doorT >= d.max) {
          // Doors close no matter what. Nobody is carried past their stop:
          // anyone still getting off does so now; boarding stops.
          this.alightAll(tr);
          pending = false;
        }
        if (stuck) return; // doors stay open while the train can't move
        if (pending || tr.doorT < d.minDwell) { tr.closeLeft = d.closeTime; return; }
        // Natural dwell is over. A player hold keeps the doors open now.
        if (tr.holdLeft > 0) { tr.holdLeft = Math.max(0, tr.holdLeft - dt); return; }
        tr.closeLeft -= dt;
        if (tr.closeLeft <= 0) this.depart(tr);
        return;
      }

      if (tr.mode === 'layover') {
        tr.doorT += dt;
        const pending = this.moveRiders(tr, dt);
        tr.holdLeft = Math.max(0, tr.depAt - Math.max(t, tr.baseDepAt)); // for display
        // Leave at the departure time, but never with riders still getting
        // off or a crowd still getting on (a late train used to pull out
        // nearly empty and leave everyone behind). Same door rules as at a
        // station: finish moving riders, close the doors, go.
        // (doors start closing closeTime before the departure time, so an
        // on-time train leaves exactly on time)
        if (stuck || t < tr.depAt - this.cfg.dwell.closeTime) { tr.closeLeft = this.cfg.dwell.closeTime; return; }
        if (pending && tr.doorT < this.cfg.dwell.max) { tr.closeLeft = this.cfg.dwell.closeTime; return; }
        tr.closeLeft -= dt;
        if (tr.closeLeft <= 0) {
          this.alightAll(tr); // only matters if the dwell cap cut boarding short
          this.depart(tr);
        }
      }
    }

    /**
     * Move riders through the doors for dt seconds. Each rider costs
     * cfg.dwell.riderSeconds() seconds, worked out from how full the train
     * and the platform are at that moment. Unused time is banked in
     * tr.flow so a slow rider can take longer than one tick. Returns true
     * if anyone is still waiting to get off or on.
     */
    moveRiders(tr, dt) {
      const d = this.cfg.dwell, cap = this.cfg.trains.capacity;
      const q = this.platformQueue(tr);
      // Boarding order: the platform crowd first, then riders who walked
      // up while the train was standing here.
      const next = () => (q.length ? q : tr.walkOn);
      const hasWork = () => tr.toAlight.length > 0 || ((q.length > 0 || tr.walkOn.length > 0) && tr.riders.length < cap);
      if (!hasWork()) { tr.flow = 0; return false; }
      tr.flow += dt;
      while (hasWork()) {
        const alighting = tr.toAlight.length > 0;
        const cost = d.riderSeconds(alighting ? 'alight' : 'board', { load: tr.riders.length, capacity: cap, waiting: q.length });
        if (tr.flow < cost) break;
        tr.flow -= cost;
        if (alighting) this.alightOne(tr, tr.toAlight.shift());
        else this.boardOne(tr, next().shift());
      }
      return hasWork();
    }

    /** One rider gets off. */
    alightOne(tr, r) {
      const i = tr.riders.indexOf(r);
      if (i >= 0) tr.riders.splice(i, 1);
      r.tX = this.t;
      // Carried past their stop by an express: they still have to get back.
      if (r.carriedPast !== null && r.carriedPast !== undefined) r.penalty = this.cfg.express.carriedPastPenalty;
      tr.stopAlight++;
    }

    /** Everyone still due to get off does so at once. */
    alightAll(tr) {
      while (tr.toAlight.length) this.alightOne(tr, tr.toAlight.shift());
    }

    /** One rider gets on (the caller has checked there is room). */
    boardOne(tr, r) {
      r.tB = this.t;
      r.train = tr.id;
      tr.riders.push(r);
      tr.stopBoard++;
    }

    /** The waiting riders on the platform side this standing train serves. */
    platformQueue(tr) {
      return this.stations[this.stationOf(tr.stopP)].queue[this.dirOf(tr.stopP)];
    }

    /**
     * A train reaches stop p: riders for this station get off, waiting
     * riders get on, and we work out how long the doors stay open.
     */
    arrive(tr) {
      const { SEG } = this.line;
      const p = Math.round(tr.s) % this.line.L;
      const k = this.stationOf(p);
      const terminal = p === 0 || p === SEG;
      if (p === tr.entryS) tr.lapped = true;
      // Express: pass straight through this station without stopping.
      // Riders who wanted to get off here stay on and get off at the next
      // stop the train makes (they are marked as carried past).
      if (!terminal && tr.skipLeft > 0) {
        tr.skipLeft--;
        let carried = 0;
        for (const r of tr.riders) if (r.d === k) { r.carriedPast = k; carried++; }
        tr.s = p; // keep running from here
        this.emit('skip', { train: tr.id, station: k, carriedPast: carried, waiting: this.stations[k].queue[this.dirOf(p)].length });
        return;
      }
      if (terminal) tr.skipLeft = 0; // express never runs through a terminal

      tr.stopP = p;
      tr.arrivedAt = this.t;
      tr.atSignal = false;

      // Riders whose destination is this station (everyone, at a
      // terminal) queue up to get off. They leave gradually during the dwell.
      tr.toAlight = tr.riders.filter((r) => terminal || r.d === k || (r.carriedPast !== null && r.carriedPast !== undefined));
      tr.walkOn = [];
      this.stations[k].standing[this.dirOf(p)] = tr;
      tr.doorT = 0;
      tr.flow = 0;
      tr.closeLeft = this.cfg.dwell.closeTime;
      tr.stopBoard = tr.stopAlight = 0;

      if (terminal) {
        // Turn around and wait for the next scheduled departure, but never
        // less than the minimum turnaround time.
        tr.mode = 'layover';
        tr.baseDepAt = Math.max(this.t + this.cfg.timetable.minLayover, this.scheduledDeparture(tr, p));
        tr.depAt = tr.baseDepAt + tr.pendingHold;
      } else {
        tr.mode = 'dwell';
        tr.holdLeft = tr.pendingHold;
      }
      tr.holdTotal = tr.pendingHold;
      tr.pendingHold = 0;
      this.emit('arrive', { train: tr.id, station: k, dir: this.dirOf(p), load: tr.riders.length, toAlight: tr.toAlight.length,
        waiting: this.platformQueue(tr).length, late: Math.round(this.lateness(tr)) });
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

    /** Close the doors and go. Records the dwell for the info panels. */
    depart(tr) {
      const k = this.stationOf(tr.stopP);
      // Riders who walked up but didn't get on join the platform crowd.
      const st0 = this.stations[k], dir0 = this.dirOf(tr.stopP);
      st0.queue[dir0].push(...tr.walkOn);
      tr.walkOn = [];
      if (st0.standing[dir0] === tr) st0.standing[dir0] = null;
      const dwell = this.t - tr.arrivedAt;
      const keep = this.cfg.dwell.historySize;
      const rec = { t: this.t, train: tr.id, station: k, dwell, held: tr.holdTotal, on: tr.stopBoard, off: tr.stopAlight };
      tr.dwellHist.unshift(rec); tr.dwellHist.length = Math.min(tr.dwellHist.length, keep);
      const st = this.stations[k];
      st.dwellHist.unshift(rec); st.dwellHist.length = Math.min(st.dwellHist.length, keep);
      // Headway at this platform: time since the previous train left it.
      const prev = this.lastDep[k][dir0];
      // At the start of service from a middle yard some timetable slots
      // have no train yet (that train went out the other way). Those
      // missing slots are the timetable's doing, not the player's, so
      // they are taken off the scored gap (unserved = 0 on a normal day).
      const unserved = prev === null || this.cfg.depot.manual ? 0 : this.unservedSlots(k, dir0, this.lastDepTr[k][dir0], tr) * this.line.H;
      const hw = this.cfg.depot.manual ? this.openGap(k, dir0) : prev === null ? null : this.t - prev - unserved;
      if (hw !== null && this.logging) this.headways.push({ t: this.t, station: k, dir: dir0, train: tr.id, hw });
      this.lastDep[k][dir0] = this.t;
      this.lastDepTr[k][dir0] = tr;
      this.emit('depart', { train: tr.id, station: k, dir: dir0, dwell: Math.round(dwell * 10) / 10,
        on: tr.stopBoard, off: tr.stopAlight, load: tr.riders.length, held: tr.holdTotal, headway: prev === null ? null : Math.round(this.t - prev) });
      tr.mode = 'run';
      tr.holdLeft = tr.holdTotal = 0;
      tr.flow = 0;
    }

    // ---------------------------------------------------------------
    // Level events
    // ---------------------------------------------------------------

    /** Fire a scripted event. Add new event types here. */
    startEvent(e) {
      if (e.type === 'breakdown') {
        // The named train, unless it is in the yard, turning around, or
        // about to reach an end (the turnaround slack would swallow the
        // stall): then the next train that is out in the middle of a trip.
        // With a random yard the named train can be anywhere, and a
        // breakdown should always matter.
        const { SEG, L } = this.line;
        const toEnd = (o) => (o.s <= SEG ? SEG - o.s : L - o.s); // stops left before turning around
        const ok = (o) => o.mode !== 'depot' && o.mode !== 'layover' && toEnd(o) >= (e.minStopsToEnd ?? 2.5);
        let tr;
        if (e.train === 'lagging') {
          // the train with the biggest gap ahead of it, so the stall
          // always stretches a gap that is already long
          const ord = this.order();
          const cands = this.active().filter(ok);
          tr = cands.sort((a, b) => this.gapAhead(b, ord) - this.gapAhead(a, ord))[0] || this.trains[0];
        } else {
          tr = this.trains[e.train - 1];
          if (!tr) return;
          for (let i = 1; i < this.trains.length && !ok(tr); i++) tr = this.trains[(e.train - 1 + i) % this.trains.length];
        }
        if (tr.mode === 'depot') return; // nothing out on the line to break down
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
      if (tr.mode === 'depot') return 'in the depot';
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
        else if (cmd.type === 'express') this.expressTrain(tr, a);
        else if (cmd.type === 'release') this.releaseTrain(tr);
      }
      const stops = (n) => n + ' stop' + (n === 1 ? '' : 's');
      const text = cmd.type === 'hold'
        ? 'You: hold ' + plan.map((x) => 'train ' + x.train + ' +' + fmt(x.amount)).join(', ') + '.'
        : cmd.type === 'express'
          ? 'You: express ' + plan.map((x) => 'train ' + x.train).join(', ') + ', skipping the next ' + stops(plan[0] ? plan[0].amount : 0) + '.'
          : 'You: ' + cmd.label.toLowerCase() + ' ' + plan.map((x) => 'train ' + x.train).join(', ') + '.';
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
      else if (tr.mode === 'layover' || tr.mode === 'depot') { tr.depAt += amount; tr.holdTotal += amount; tr.holdLeft = tr.depAt - Math.max(this.t, tr.baseDepAt); }
      else tr.pendingHold += amount;
    }

    /**
     * Express: run through the next `stops` intermediate stations without
     * stopping (never through a terminal: the count is cut to the stations
     * left before the end of the line). Replaces any express already set.
     */
    expressTrain(tr, stops) {
      const { SEG, L } = this.line;
      // stations still ahead before the terminal, not counting where it stands now
      const base = tr.mode === 'run' ? Math.floor(tr.s + 1e-9) + 1 : tr.stopP + 1;
      const end = base <= SEG ? SEG : L;
      const ahead = tr.mode === 'depot' ? SEG - 1 : Math.max(0, end - base);
      tr.skipLeft = Math.min(stops, ahead);
    }

    /** Cancel any hold or express on a train. */
    releaseTrain(tr) {
      tr.skipLeft = 0;
      tr.pendingHold = 0;
      tr.holdLeft = 0;
      tr.holdTotal = 0;
      if (tr.mode === 'layover' || tr.mode === 'depot') tr.depAt = tr.baseDepAt;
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
        if (r.tB !== null) ride += (r.tX === null ? t : r.tX) - r.tB + (r.penalty || 0);
      }
      return {
        riders: n,
        waitingNow,                                   // everyone not yet on a train
        onPlatforms: this.stations.reduce((a, st) => a + st.queue[0].length + st.queue[1].length, 0), // what the map shows
        waitMin: wait / 60,
        rideMin: ride / 60,
        avgWait: n ? wait / n : 0,
        cost: (wait * sc.waitWeight + ride * sc.rideWeight) / 60,
        ...this.goalStats(),
      };
    }

    /**
     * How well the headway goal is kept. Every departure counts as one
     * headway (time since the previous train left that platform). A
     * platform that has already waited longer than the goal right now
     * counts too, so a long gap shows up before the next train finally
     * arrives. Stars come from the WORST headway so far: under tiers[2]
     * three stars, under tiers[1] two, under tiers[0] one. So stars can
     * only go down during a shift.
     */
    /**
     * Timetable slots between train a and the next train b at platform
     * (k, dir) that had no train because that train was still in the yard
     * (start of service from a middle yard). 0 on a normal day. A train
     * that is in service but didn't stop (express, or stuck) does NOT
     * count: that gap is real and the player's to fix.
     */
    unservedSlots(k, dir, a, b) {
      const { C, H } = this.line;
      const between = Math.round(md(a.ph - b.ph, C) / H) - 1;
      return this.yardSlots(k, dir, a, Math.max(0, between));
    }

    /**
     * Same, for a gap still open at platform (k, dir) whose last train was
     * a: the next train due is the first one behind a (in timetable
     * order) that is in service by the time its slot here comes up.
     */
    unservedOpen(k, dir, a) {
      return this.yardSlots(k, dir, a, this.trains.length - 1);
    }

    /** Leading slots after a's (up to max) whose train hadn't left the yard yet. */
    yardSlots(k, dir, a, max) {
      const { C, H, TD, L } = this.line;
      const p = dir === 0 ? k : L - k;
      const t0 = this.lastDep[k][dir];
      const slotA = t0 + md(TD[p] - t0 - a.ph + C / 2, C) - C / 2;
      let n = 0;
      for (let j = 1; j <= max; j++) {
        const o = this.trains.find((x) => Math.abs(md(a.ph - x.ph, C) - j * H) < 1);
        if (!o || o.firstDep === undefined || o.firstDep <= slotA + j * H + 1) break; // this slot had a train in service
        n++;
      }
      return n;
    }

    goalStats() {
      const goal = this.goal;
      let total = this.headways.length, kept = this.headways.filter((h) => h.hw <= goal + 1e-6).length;
      let worst = Math.max(0, ...this.headways.map((h) => h.hw));
      // The gap still open at each platform sets the longest gap too; it only
      // counts in the share once it is over the goal.
      this.lastDep.forEach((sides, k) => sides.forEach((_, dir) => {
        const open = this.openGap(k, dir);
        if (open === null) return;
        worst = Math.max(worst, open);
        if (open > goal) total++;
      }));
      const share = total ? kept / total : 1;
      const stars = this.tiers.filter((lim) => worst <= lim + 1e-6).length;
      return { goal, tiers: this.tiers, headwayCount: total, headwayKept: kept, keptShare: share, worstHeadway: worst, stars };
    }

    // ---------------------------------------------------------------
    // History and forecasts
    // ---------------------------------------------------------------

    /** Typical riders per train at station k, direction dir, at time t: { on, off }. */
    typical(k, dir, t) {
      const h = this.history;
      const b = Math.max(0, Math.min(h.bands.length - 1, Math.floor(t / h.bandSeconds)));
      return h.bands[b].rows[k][dir];
    }

    /**
     * Estimate departure times of the next stops for one train, with no
     * signals and no surprises. Used to preview what a hold or express
     * would do to the gaps, before you commit to it.
     *
     * @param tr       the train
     * @param adj      { hold: seconds } or { skip: stops } or null (no new order)
     * @param before   Map loopStopAbs -> departure time of the train in front
     *                 (the last train to serve that platform before this one),
     *                 used to guess how many riders will be waiting
     * @param count    how many stops to project
     * Returns [{ p (absolute loop stop, may exceed L), k, dir, arr, dep, skipped, on, off }]
     */
    project(tr, adj, before, count) {
      const { L, SEG, R, cum } = this.line, d = this.cfg.dwell, f = this.cfg.forecast, H = this.line.H;
      const cap = this.cfg.trains.capacity;
      const out = [];
      let hold = adj && adj.hold ? adj.hold : 0;
      let skip = adj && adj.skip !== undefined ? adj.skip : tr.skipLeft;
      if (tr.mode === 'depot') return out;
      let p, t;
      // Seconds still lost to a breakdown: the driver's estimate if known.
      const stuckLeft = () => {
        if (this.t >= tr.stuckUntil) return 0;
        const inc = tr.incident;
        return inc && inc.revealed ? Math.max(0, inc.start + inc.estimate - this.t) : f.unknownStop;
      };
      if (tr.mode === 'run') {
        p = Math.floor(tr.s + 1e-9);
        t = this.t + stuckLeft() + (cum[p + 1] - this.distOf(tr.s)) - R(p % L); // pretend departure, so t + R(p) = arrival at p+1
        hold += tr.pendingHold;
      } else {
        // standing at stopP: its departure is the first "stop" we report
        p = tr.stopP;
        const dep = this.expectedDeparture(tr) + hold + stuckLeft();
        hold = 0;
        const k = this.stationOf(p), dir = this.dirOf(p);
        out.push({ p, k, dir, arr: tr.arrivedAt, dep, skipped: false, on: null, off: null, now: true });
        t = dep; // t = departure from the previous stop
      }
      // Riders on board now: we know exactly where they get off. Riders
      // the projection adds later get off at the typical rate.
      const knownOff = new Map();
      for (const r of tr.riders) if (!tr.toAlight.includes(r)) knownOff.set(r.d, (knownOff.get(r.d) || 0) + 1);
      let known = tr.riders.length - tr.toAlight.length, unknown = 0;
      let load = known;
      while (out.length < count) {
        const runFrom = p;
        p += 1;
        let arr = t + R(runFrom % L);
        // Signals: can't arrive until the train in front has left and is
        // minGapSeconds down the line.
        if (before && before.has(p)) arr = Math.max(arr, before.get(p) + this.cfg.trains.minGapSeconds);
        const lp = p % L, k = this.stationOf(lp), dir = this.dirOf(lp);
        const terminal = lp === 0 || lp === SEG;
        let dep, on = 0, off = 0, skipped = false;
        if (!terminal && skip > 0) {
          skip--; skipped = true; dep = arr;
        } else if (terminal) {
          skip = 0;
          const T = this.scheduledDepartureAt(tr, lp, arr);
          dep = Math.max(arr + this.cfg.timetable.minLayover, T) + hold;
          load = 0; known = 0; unknown = 0; knownOff.clear();
        } else {
          // How many will get on: riders waiting grow with the time since
          // the train in front left. If the train in front has already
          // left and you can see the platform (not hard mode, or a camera),
          // start from the riders really waiting now; otherwise use history.
          const ty = this.typical(k, dir, arr);
          const prevDep = before && before.has(p) ? before.get(p) : arr - H;
          const st = this.stations[k];
          let expectOn;
          if (prevDep <= this.t && (!this.hard || st.camera)) expectOn = st.queue[dir].length + (ty.on / H) * (arr - this.t);
          else expectOn = ty.on * Math.max(f.minFactor, Math.min(f.maxFactor, (arr - prevDep) / H));
          // Off: known riders for this station, plus a typical share of
          // riders who got on during the projection.
          const offKnown = knownOff.get(k) || 0;
          knownOff.delete(k);
          const typicalLoad = Math.max(1, ty.on + ty.off, load);
          const offUnknown = Math.min(unknown, Math.round(unknown * (ty.off / typicalLoad)));
          off = offKnown + offUnknown;
          known -= offKnown; unknown -= offUnknown;
          on = Math.min(cap - (load - off), Math.round(expectOn));
          unknown += on;
          const c = { load: load - off, capacity: cap, waiting: on };
          const moves = off * d.riderSeconds('alight', c) + on * d.riderSeconds('board', c);
          dep = arr + Math.min(d.max, Math.max(d.minDwell, moves)) + d.closeTime + hold;
          load = load - off + on;
        }
        hold = 0;
        out.push({ p, k, dir, arr, dep, skipped, on, off });
        t = dep;
      }
      return out;
    }

    /** scheduledDeparture() for an arrival at time `at` instead of now. */
    scheduledDepartureAt(tr, p, at) {
      const { C, TD } = this.line;
      let T = at + md(TD[p] - (at + tr.ph), C);
      if (T - at > C / 2) T -= C;
      return T;
    }

    /**
     * Preview of a planned order: for each train in `plan` ([{ train,
     * amount }] from planCommand), the gaps ahead and behind at its next
     * few stops, now and with the order. `type` is 'hold' or 'express'.
     */
    forecast(type, plan) {
      const ord = this.order();
      if (ord.length < 2) return [];
      const count = this.cfg.forecast.stops;
      const adjOf = (tr, on) => {
        if (!on) return null;
        const x = plan.find((q) => q.train === tr.id);
        return x ? (type === 'express' ? { skip: x.amount } : { hold: x.amount }) : null;
      };
      // Departure times (by absolute loop stop) of the train in front, as
      // seen from `tr`: projected where it hasn't got to yet, otherwise
      // the platform's last departure.
      const L = this.line.L;
      const lead = (tr, projLead) => {
        const m = new Map();
        const leadTr = this.leader(tr, ord);
        const base = Math.floor(tr.s + 1e-9);
        for (let p = base; p <= base + count + 1; p++) {
          const lp = p % L, k = this.stationOf(lp), dir = this.dirOf(lp);
          // Has the leader still to leave stop p? Yes if it is standing
          // there now, or if p lies ahead of it (closer to the leader than
          // to tr along the loop). Then use its projected departure.
          const dl = md(p - leadTr.s, L);
          const stillToLeave = dl < 1e-6 ? leadTr.mode !== 'run' : dl < md(p - tr.s, L) + 1e-6;
          const fromProj = projLead.find((r) => r.p % L === lp && r.dep >= this.t - 1e-6 && !r.skipped);
          if (stillToLeave && fromProj) m.set(p, fromProj.dep);
          else if (this.lastDep[k][dir] !== null) m.set(p, this.lastDep[k][dir]);
        }
        return m;
      };
      const out = [];
      for (const { train } of plan) {
        const X = this.trains[train - 1];
        if (X.mode === 'depot') continue;
        const A = this.leader(X, ord), B = ord[(ord.indexOf(X) - 1 + ord.length) % ord.length];
        const rows = [];
        const scen = {};
        for (const on of [false, true]) {
          const pa = this.project(A, adjOf(A, on), null, count + 3);
          const px = this.project(X, adjOf(X, on), lead(X, pa), count);
          // the follower's "train in front" at each stop is X, unless X skips it
          const bm = new Map();
          const lastServe = lead(X, pa);
          for (const r of px) bm.set(r.p, r.skipped ? (lastServe.get(r.p) ?? r.dep) : r.dep);
          const pb = this.project(B, adjOf(B, on), bm, count + 3);
          scen[on ? 'after' : 'now'] = { pa, px, pb, lastServe };
        }
        for (let i = 0; i < scen.now.px.length; i++) {
          const n = scen.now.px[i], a = scen.after.px[i];
          if (!a) break;
          const gapAhead = (sc, r) => { const v = sc.lastServe.get(r.p); return v === undefined ? null : r.dep - v; };
          const behindDep = (sc, r) => { const m = sc.pb.find((q) => q.p % L === r.p % L && q.dep > r.dep - 1); return m ? m.dep : null; };
          const ty = this.typical(n.k, n.dir, n.arr);
          const bnow = behindDep(scen.now, n), baft = behindDep(scen.after, a);
          rows.push({
            k: n.k, dir: n.dir, name: this.line.names[n.k], current: !!n.now,
            typicalOn: ty.on, typicalOff: ty.off,
            depNow: n.dep, depAfter: a.dep, skippedNow: n.skipped, skippedAfter: a.skipped,
            aheadNow: gapAhead(scen.now, n), aheadAfter: a.skipped ? null : gapAhead(scen.after, a),
            behindNow: bnow === null ? null : bnow - n.dep, behindAfter: baft === null ? null : baft - (a.skipped ? (scen.after.lastServe.get(a.p) ?? a.dep) : a.dep),
          });
        }
        out.push({ train: X.id, ahead: A.id, behind: B.id, rows });
      }
      return out;
    }

    /**
     * Sanity checks on the whole state. Returns a list of problems (empty
     * when all is well). Runs every cfg.ui.checkEvery game seconds and in
     * the test suite. Checks:
     *  - no train carries more than its capacity
     *  - every rider is in exactly one place: not yet arrived, waiting on
     *    the right platform, on exactly one train, or done
     *  - rider times are in order (arrive <= board <= alight <= now)
     *  - riders still to get off are actually on that train
     *  - trains keep their order and safe spacing on the line
     */
    validate() {
      const bad = [], cap = this.cfg.trains.capacity, t = this.t + 1e-6;
      const where = new Map(); // rider id -> place
      const place = (r, p) => { if (where.has(r.id)) bad.push('rider ' + r.id + ' is both ' + where.get(r.id) + ' and ' + p); where.set(r.id, p); };
      for (const tr of this.trains) {
        if (tr.riders.length > cap) bad.push('train ' + tr.id + ' carries ' + tr.riders.length + ' > capacity ' + cap);
        if (tr.mode === 'depot' && tr.riders.length) bad.push('train ' + tr.id + ' has riders in the depot');
        for (const r of tr.riders) {
          place(r, 'on train ' + tr.id);
          if (r.tB === null || r.tX !== null || r.train !== tr.id) bad.push('rider ' + r.id + ' on train ' + tr.id + ' has bad times/train');
          if (r.tB < r.tA - 1e-6) bad.push('rider ' + r.id + ' boarded before arriving');
        }
        for (const r of tr.toAlight) if (!tr.riders.includes(r)) bad.push('train ' + tr.id + ' waits for rider ' + r.id + ' who is not on board');
        if (tr.s < 0 || tr.s >= this.line.L) bad.push('train ' + tr.id + ' off the line at s=' + tr.s);
      }
      for (const tr of this.trains) {
        for (const r of tr.walkOn) {
          place(r, 'walking to train ' + tr.id);
          if (r.tB !== null || r.tA > t) bad.push('rider ' + r.id + ' walking to train ' + tr.id + ' in a bad state');
        }
        if (tr.walkOn.length && tr.mode !== 'dwell' && tr.mode !== 'layover') bad.push('train ' + tr.id + ' has riders walking to it while not at a platform');
        if (tr.skipLeft < 0) bad.push('train ' + tr.id + ' has a negative express count');
      }
      for (const st of this.stations) {
        st.standing.forEach((tr, dir) => {
          if (tr && (tr.mode === 'run' || tr.mode === 'depot' || this.stationOf(tr.stopP) !== st.k)) bad.push(st.name + ' thinks train ' + tr.id + ' is standing there, but it is not');
        });
        st.queue.forEach((q, dir) => q.forEach((r) => {
          place(r, 'waiting at ' + st.name);
          if (r.o !== st.k || r.dir !== dir || r.tB !== null || r.tA > t) bad.push('rider ' + r.id + ' waiting in the wrong place or state');
        }));
      }
      for (let i = 0; i < this.riders.length; i++) {
        const r = this.riders[i];
        if (i >= this.nextRider) { if (r.tB !== null) bad.push('rider ' + r.id + ' boarded before appearing'); continue; }
        if (r.tX !== null) {
          place(r, 'done');
          if (r.tB === null || r.tX < r.tB - 1e-6 || r.tX > t) bad.push('rider ' + r.id + ' has bad alight time');
        }
        if (!where.has(r.id)) bad.push('rider ' + r.id + ' is lost');
      }
      const ord = this.order();
      if (ord.length > 1) {
        for (const tr of ord) {
          const g = this.gapDist(tr, this.leader(tr, ord));
          if (g < this.cfg.trains.minGapSeconds - 1e-6) bad.push('train ' + tr.id + ' is too close to the train ahead (' + g.toFixed(2) + ' s)');
        }
      }
      return bad;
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
        manualDispatch: this.manual,
        yard: this.yard,
        config: this.cfg,
        line: { names: this.line.names, runs: this.line.runs, busy: [...this.line.busy], cameras: [...this.line.cameras], cycle: this.line.C, headway: this.line.H },
        metrics: this.metrics(),
        headwayGoal: this.goal,
        headways: this.headways.map((h) => ({ ...h, hw: Math.round(h.hw * 10) / 10 })),
        history: this.history,
        dwellFormula: String(this.cfg.dwell.riderSeconds),
        problems: this.problems,
        riderFields: ['id', 'origin', 'dest', 'tArrive', 'tBoard', 'tAlight', 'train', 'carriedPastStation', 'penalty'],
        riders: this.riders.slice(0, this.nextRider).map((r) => [r.id, r.o, r.d, round2(r.tA), round2(r.tB), round2(r.tX), r.train, r.carriedPast ?? null, r.penalty || 0]),
        events: this.log,
      };
    }

    /**
     * Play a level to the end with no commands, trains leaving the yard on
     * the timetable and spares staying in it. Used for the baseline.
     */
    static runDoNothing(cfg, level, opts = {}) {
      const s = new Sim(cfg, level, { yard: opts.yard });
      s.advance(cfg.shift.length - s.t);
      return s.metrics();
    }
  }

  const round2 = (v) => (v === null ? null : Math.round(v * 100) / 100);

  MD.Sim = Sim;
  MD.util = { makeRng, md, fmt, shuffle, deepMerge, ramp };
  if (typeof module !== 'undefined') module.exports = { Sim, makeRng, md, fmt, deepMerge, ramp };
})(typeof window !== 'undefined' ? window : globalThis);
