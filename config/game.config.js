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
      clockStart: 7 * 3600 + 30 * 60, // wall clock shown at t=0 (07:30:00)
      length: 45 * 60,                // scored game seconds (45 min)
      warmup: 15 * 60,                // simulated before t=0 so queues and loads look natural; not scored, not playable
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
      capacity: 100,     // riders a train can carry
      minGap: 0.22,      // closest a train may follow the one ahead, as a fraction of a segment (signals)
    },
    timetable: {
      scheduledDwell: 28, // dwell the timetable assumes at intermediate stations (s)
      layover: 90,        // planned wait at each terminal before the next departure (s)
      minLayover: 25,     // a late train still needs at least this long to turn around (s)
    },

    // ------------------------------------------------------------------
    // Dwell model. Dwell grows with boardings, which is what makes a late
    // train get later (it picks up more riders) and the one behind it catch
    // up: classic bunching.
    // ------------------------------------------------------------------
    dwell: {
      base: 14,        // doors open/close overhead (s)
      perBoard: 0.55,  // extra seconds per boarding rider
      perAlight: 0.35, // extra seconds per alighting rider
      max: 150,        // natural dwell can't exceed this (s); player holds come on top
      historySize: 6,  // dwells remembered per train and per station for the info panel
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
    //   release : cancel pending and running holds.
    // `key` is the keyboard shortcut.
    // ------------------------------------------------------------------
    commands: [
      { id: 'hold-same', label: 'Hold', type: 'hold', spread: 'same', key: 'h' },
      { id: 'hold-cascade', label: 'Cascade hold', type: 'hold', spread: 'cascade', key: 'c' },
      { id: 'release', label: 'Release', type: 'release', key: 'r' },
    ],
    holdAmount: { start: 30, step: 15, min: 15, max: 240 },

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
      stars: [0.02, 0.05, 0.10], // improvement over do-nothing needed for 1, 2, 3 stars
    },

    // ------------------------------------------------------------------
    // Presentation and controls.
    // ------------------------------------------------------------------
    ui: {
      speeds: [5, 10, 20, 40],  // game seconds per real second
      defaultSpeed: 1,          // index into speeds
      simStep: 0.25,            // fixed simulation tick (game s)
      autoPauseOnIncident: true,
      dotsPerRider: 2,          // one queue dot on the map = this many riders
      maxDots: 24,              // dots drawn per platform before the rest is just a number
      gapWarn: 1.3,             // headway bracket turns amber above this x scheduled headway
      gapBad: 1.7,              // ...and red above this
      gapTight: 0.5,            // amber when trains are closer than this x headway
      lateWarn: 60,             // amber outline when a train is this many seconds off schedule
    },
  };

  if (typeof module !== 'undefined') module.exports = MD.CONFIG;
})(typeof window !== 'undefined' ? window : globalThis);
