/*
 * game.config.js: every tuning number in the game lives here.
 *
 * This is a plain JavaScript file (not JSON) on purpose: browsers refuse to
 * fetch() local JSON files when you open index.html straight from disk, but
 * they happily load a <script>. Edit any value, save, and reload the page.
 *
 * Units: time is always in GAME SECONDS. Numbers are abstract ("riders",
 * "seconds") rather than calibrated to a real metro.
 *
 * The file assigns to a global `MD` (minidispatch) namespace so the other
 * scripts can find it. It also exports itself for Node, so the headless
 * tools in /tools can reuse the exact same config.
 */
(function (root) {
  const MD = (root.MD = root.MD || {});

  MD.CONFIG = {
    // ------------------------------------------------------------------
    // Shift: the scored window of play.
    // ------------------------------------------------------------------
    shift: {
      clockStart: 7 * 3600 + 30 * 60, // wall clock shown at t=0 (07:30:00); a level can override
      length: 45 * 60,                // scored game seconds (45 min)
      warmup: 15 * 60,                // simulated before t=0 so queues and loads look natural; not scored, not playable. A level can override
    },

    // ------------------------------------------------------------------
    // Line geometry. Station spacing is randomised per level from a seed.
    // ------------------------------------------------------------------
    line: {
      stations: 8,      // stations on the line (both ends are terminals)
      runMin: 45,       // shortest run time between two stations (s)
      runMax: 110,      // longest run time between two stations (s)
      namePool: [
        'Ashby', 'Birch', 'Canal', 'Dock St', 'Elm', 'Fairview', 'Grove', 'Harbor',
        'Iris', 'Juniper', 'Kings', 'Lantern', 'Mill', 'North Gate', 'Orchard', 'Pier',
      ],
    },

    // ------------------------------------------------------------------
    // Trains and the timetable that spaces them evenly.
    // ------------------------------------------------------------------
    trains: {
      count: 7,          // trains in service
      capacity: 80,      // riders a train can carry (never exceeded; the sim checks)
      minGapSeconds: 32, // closest a train may follow the one ahead, in seconds of running (signals); also keeps trains apart on the map
    },
    depot: {
      firstDeparture: 60, // on depot levels, train 1 leaves the west terminal this long after the shift starts (s)
      appearBefore: 60,   // a train comes out of the depot onto the platform this long before its departure (s)
      // Where the yard is. A station index (0 = west end) fixes it for every
      // game; null = pick a new one each game. A level can set its own with
      // `yard: <index>` (or config.depot.yard).
      yard: null,
      endChance: 0.7,     // random yards: chance it is at one of the two ends; otherwise any middle stop
    },
    timetable: {
      scheduledDwell: 28, // dwell the timetable assumes at intermediate stations (s)
      layover: 90,        // planned wait at each terminal before the next departure (s)
      minLayover: 25,     // a late train still needs at least this long to turn around (s)
    },

    // ------------------------------------------------------------------
    // Dwell model. Doors open, riders get off one at a time, then riders
    // get on one at a time, then the doors close. Each rider takes a few
    // seconds, and that time grows when the train is full (people squeeze
    // past each other) and when the platform is packed (people block the
    // doors). So a late train that meets a crowd dwells longer, gets later
    // still, and the train behind catches up: bunching.
    //
    // riderSeconds() is the formula. It is plain JavaScript, so you can
    // replace it with anything; the sim calls it once per rider who moves.
    // ------------------------------------------------------------------
    dwell: {
      minDwell: 12,    // doors stay open at least this long (s), even for an empty stop
      closeTime: 4,    // closing the doors once nobody else moves (s)
      max: 120,        // doors close after this long no matter what (s); player holds come on top
      historySize: 6,  // dwells remembered per train and per station for the info panel

      // Inputs to the formula (all edited here):
      boardBase: 0.6,      // s per boarding rider on an empty train and quiet platform
      alightBase: 0.4,     // s per alighting rider on an empty train
      trainCrowding: 1.5,  // at a full train, each move takes (1 + this) times as long
      trainCurve: 2,       // how sharply train crowding bites (2 = only near full)
      platformCrowding: 0.8, // at a packed platform, each move takes (1 + this) times as long
      platformFull: 60,    // riders waiting on one side that count as "packed"

      /**
       * Seconds for ONE rider to get off or on.
       * @param kind  'board' or 'alight'
       * @param c     { load, capacity, waiting }:
       *              load      riders on the train right now
       *              capacity  trains.capacity
       *              waiting   riders on this platform side right now
       */
      riderSeconds(kind, c) {
        const fill = Math.min(1, c.load / c.capacity);
        const crowd = Math.min(1, c.waiting / this.platformFull);
        const base = kind === 'board' ? this.boardBase : this.alightBase;
        return base * (1 + this.trainCrowding * fill ** this.trainCurve) * (1 + this.platformCrowding * crowd);
      },
    },

    // ------------------------------------------------------------------
    // Demand. Each rider is an individual with an origin, a destination and
    // an arrival time, all generated up front from the level seed so a run
    // is repeatable (that is how the do-nothing baseline is computed).
    // ------------------------------------------------------------------
    demand: {
      baseRate: 0.075,     // riders per second appearing at a normal station (both directions together)
      busyStations: 2,     // how many stations are randomly made busy each level
      busyMultiplier: 2.6, // rate multiplier at a busy station
      terminalFactor: 0.8, // terminals see a bit less demand
      waveAmplitude: 0.45, // periodic curve: rate swings +/- this fraction around the base
      wavePeriod: 1200,    // length of one demand wave (s); each station gets a random phase
      attractBusy: 2.0,    // busy stations are also popular destinations (weight multiplier)
    },

    // ------------------------------------------------------------------
    // Player commands. The command bar is built from this list, so adding,
    // removing or relabelling commands is a config change. `type` picks the
    // behaviour implemented in src/sim.js (see Sim.applyCommand):
    //   hold    : add a hold at the next stop (or now, if already stopped).
    //             spread 'same'    every selected train gets `amount`
    //             spread 'cascade' the lead train in each direction gets
    //                              `amount`, the next 2x, the next 3x...
    //   release : cancel holds and express orders.
    //   express : run through the next N intermediate stations without
    //             stopping (N from skipStops). Riders for those stations
    //             ride on to the next stop and pay express.carriedPastPenalty.
    // `key` is the keyboard shortcut; `hint` is the tooltip.
    // ------------------------------------------------------------------
    commands: [
      { id: 'hold-same', label: 'Hold', type: 'hold', spread: 'same', key: 'h',
        hint: 'Keep each selected train at its station this much longer (at its next station if it is moving). Use it to let the train behind catch up less, or the gap ahead grow.' },
      { id: 'hold-cascade', label: 'Cascade hold', type: 'hold', spread: 'cascade', key: 'c',
        hint: 'Hold several trains by growing amounts: the front one 1x, the next 2x, then 3x. Spreads a bunch out evenly.' },
      { id: 'express', label: 'Express', type: 'express', key: 'e',
        hint: 'Run through the next stations without stopping to make up time. Riders for those stations ride on and lose time getting back.' },
      { id: 'release', label: 'Release', type: 'release', key: 'r',
        hint: 'Cancel holds and express orders on the selected trains.' },
    ],
    holdAmount: { start: 30, step: 15, min: 15, max: 240 },
    skipStops: { start: 1, min: 1, max: 4 },  // stations an express runs through
    express: {
      carriedPastPenalty: 180, // seconds added to a rider's trip when an express carries them past their stop
    },

    // ------------------------------------------------------------------
    // Breakdown causes. The cause is a clue to how long the train will be
    // stuck, so once it is known you can judge whether to act now or wait.
    //   id        used by levels (event `cause`)
    //   weight    how often it happens, compared with the others
    //   usual     [from, to] whole stop in seconds; the player is told this
    //   surprise  chance that it takes `range` instead (not announced), so
    //             the clue is good but never certain
    // ------------------------------------------------------------------
    causes: [
      { id: 'door',   label: 'Door fault',     weight: 4, usual: [90, 180],  surprise: { chance: 0.15, range: [300, 390] } },
      { id: 'sick',   label: 'Sick passenger', weight: 2, usual: [180, 330], surprise: { chance: 0.15, range: [390, 480] } },
      { id: 'signal', label: 'Signal fault',   weight: 2, usual: [120, 420] }, // could be anything: worth waiting for the driver
      { id: 'brake',  label: 'Brake check',    weight: 3, usual: [360, 510], surprise: { chance: 0.15, range: [120, 180] } },
    ],
    // When news about a breakdown comes in. Same for every cause, so the
    // timing itself gives nothing away.
    news: {
      causeAfter: [40, 75],     // cause known this long after the train stops (s)
      estimateAfter: [75, 105], // then the driver's estimate this much later, if still stuck (s)
      estimateError: 0.2,       // the estimate of the time left is off by up to +/- this fraction
    },

    // ------------------------------------------------------------------
    // Hard mode: crowding is hidden. Click a station to ask staff, who
    // answer after a delay with a rough count. Camera stations stay live.
    // ------------------------------------------------------------------
    hard: {
      staffDelayMin: 25,    // shortest wait for a staff report (s)
      staffDelayMax: 60,    // longest wait (s)
      staffNoise: 0.25,     // reports are off by up to +/- this fraction
      cameras: 2,           // stations with a permanent camera (chosen per level)
      reportFadeAfter: 240, // reports fade out on the map over this many seconds
    },

    // ------------------------------------------------------------------
    // Scoring. Cost = wait minutes x waitWeight + on-board minutes x rideWeight,
    // counted for riders who arrive during the shift. Stars compare your cost
    // with the same level played with no commands at all.
    // ------------------------------------------------------------------
    score: {
      waitWeight: 1.0,
      rideWeight: 0.25,          // holding a full train costs its riders time too
      // THE GOAL: keep the longest headway (time between two trains leaving
      // the same platform) short. The worst headway of the shift decides
      // the stars: it must stay under headwayTiers[0] x the scheduled
      // headway for 1 star, [1] for 2 stars, [2] for 3 stars (rounded up to
      // headwayGoalRound seconds). Levels can override the tiers.
      headwayTiers: [2.2, 1.8, 1.65],
      headwayGoalRound: 15,
      // Breakdown lengths differ from shift to shift, so once a train has
      // broken down each limit becomes this many timetable headways PLUS
      // the length of the longest breakdown so far, if that is higher (same
      // order as headwayTiers). Check changes with tools/calibrate.js.
      stopSlack: [2.8, 1.85, 1.45],
      stars: [0.02, 0.05, 0.10], // (old rider-minutes stars, kept for reference in the run log)
    },

    // ------------------------------------------------------------------
    // Made-up history of typical riders per train, per stop, per half
    // hour. It is computed from the demand settings above (so it matches
    // how the line behaves on an ordinary day), with noise so it is a
    // good but imperfect guide. Shown as a table and used to estimate the
    // effect of a hold or express before you order it.
    // ------------------------------------------------------------------
    history: {
      bandMinutes: 30, // one row of history per this many minutes
      days: 20,        // "average of the last N weekdays" (label only)
      noise: 0.15,     // history is off from today's true averages by up to +/- this fraction
    },

    // Estimating the effect of an order (the table under the command bar).
    forecast: {
      stops: 4,          // how many upcoming stops to show
      unknownStop: 120,  // a stopped train we know nothing about is assumed stuck this much longer (s)
      minStopLeft: 20,   // a train past its expected stop is assumed to need at least this much longer (s)
      minFactor: 0.3,    // riders waiting scale with the gap since the train in front,
      maxFactor: 3,      // between these multiples of the usual number
    },

    // ------------------------------------------------------------------
    // Presentation and controls.
    // ------------------------------------------------------------------
    ui: {
      speeds: [5, 10, 20, 40],  // game seconds per real second
      defaultSpeed: 1,          // index into speeds
      simStep: 0.25,            // fixed simulation tick (game s)
      autoPauseOnIncident: true,
      autoPauseOnCause: true,   // also pause when the cause comes in: that is when to decide
      checkEvery: 5,            // run the sim's validity checks every this many game seconds (0 = off)
      dotsPerRider: 2,          // one queue dot on the map = this many riders
      maxDots: 24,              // dots drawn per platform before the rest is just a number
      gapWarn: 1.2,             // headway bracket turns amber above this x scheduled headway
      // brackets turn red above the level's 3-star headway goal
      gapTight: 0.5,            // amber when trains are closer than this x headway
      lateWarn: 60,             // amber outline when a train is this many seconds off schedule
    },
  };

  if (typeof module !== 'undefined') module.exports = MD.CONFIG;
})(typeof window !== 'undefined' ? window : globalThis);
