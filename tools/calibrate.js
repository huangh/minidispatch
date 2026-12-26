/*
 * tools/calibrate.js: headless checks and tuning helper (Node, no browser).
 *
 *   node tools/calibrate.js
 *
 * Plays every level (and, on depot levels, every yard) with the real sim and
 * a few simple dispatchers, and prints the rider time each one saves against
 * doing nothing, with its stars. Use it to pick score.gapLimit and
 * score.savedTiers in config/levels.config.js after changing tuning values:
 *   - doing nothing should pass the gap limit (1 star)
 *   - a good hold on its own should be worth about 2 stars
 *   - expressing the stalled train AND a well-chosen hold should reach 3
 * It also runs the sim's own validity checks (Sim.validate). The full test
 * suite is in /tests (npm test).
 */
const CONFIG = require('../config/game.config.js');
const LEVELS = require('../config/levels.config.js');
const { Sim, fmt } = require('../src/sim.js');

/** Headway balancing: hold any train too close to the one ahead and far from the one behind. */
function autoDispatch(sim) {
  const ord = sim.order();
  if (ord.length < sim.trains.length) return; // trains still in the depot: gaps aren't meaningful yet
  const H = sim.line.H;
  for (const tr of ord) {
    if (tr.mode !== 'dwell' || tr.holdTotal > 0 || sim.t < tr.stuckUntil) continue;
    const ahead = sim.gapAhead(tr, ord);
    const behind = sim.gapAhead(ord[(ord.indexOf(tr) - 1 + ord.length) % ord.length], ord);
    if (ahead < H * 0.8 && behind > H * 1.2) sim.holdTrain(tr, Math.min(90, (behind - ahead) / 2));
  }
}

/**
 * React to each breakdown 20 s in: express the stalled train past `skip`
 * stops, and hold each of the next `trains` trains ahead of it for `hold` s.
 */
function onBreakdown({ skip = 0, hold = 0, trains = 0 }) {
  const seen = new Set();
  return (sim) => {
    for (const tr of sim.trains) {
      if (!tr.incident || seen.has(tr.incident) || sim.t < tr.incident.start + 20) continue;
      seen.add(tr.incident);
      if (skip) sim.expressTrain(tr, skip);
      const ord = sim.order();
      for (let i = 0, a = tr; i < trains; i++) { a = sim.leader(a, ord); sim.holdTrain(a, hold); }
    }
  };
}

const PLANS = {
  'even out gaps': () => autoDispatch,
  'hold 1 ahead 2:30': () => onBreakdown({ hold: 150, trains: 1 }),
  'hold 3 ahead 2:00': () => onBreakdown({ hold: 120, trains: 3 }),
  'express 2': () => onBreakdown({ skip: 2 }),
  'express 3 + hold 1 ahead 1:30': () => onBreakdown({ skip: 3, hold: 90, trains: 1 }),
  'express 3 + hold 1 ahead 2:30': () => onBreakdown({ skip: 3, hold: 150, trains: 1 }),
};

/** Invariant: every rider who appeared is waiting, riding or done, and the self-checks are clean. */
function healthy(sim) {
  const waiting = sim.stations.reduce((a, s) => a + s.queue[0].length + s.queue[1].length, 0) + sim.trains.reduce((a, t) => a + t.walkOn.length, 0);
  const riding = sim.trains.reduce((a, t) => a + t.riders.length, 0);
  const finished = sim.riders.slice(0, sim.nextRider).filter((r) => r.tX !== null).length;
  return sim.nextRider === waiting + riding + finished && !sim.validate().length && !sim.problems.length;
}

for (const level of LEVELS) {
  const yards = level.startEmpty ? new Sim(CONFIG, level).line.stations.map((s) => s.k) : [undefined];
  for (const yard of yards) {
    const base = Sim.runDoNothing(CONFIG, level, { yard });
    const pct = (min) => ((100 * min) / base.cost).toFixed(1) + '%';
    console.log(`\nL${level.id} ${level.name}${yard === undefined ? '' : ', yard ' + yard}: do nothing = ${Math.round(base.cost)} rider min, ` +
      `longest gap ${fmt(base.worstHeadway)} (limit ${fmt(base.limit)}), ${base.stars}★`);
    for (const [name, make] of Object.entries(PLANS)) {
      const sim = new Sim(CONFIG, level, { yard, baseline: base }), act = make();
      while (!sim.done) { act(sim); sim.step(CONFIG.ui.simStep); }
      const m = sim.metrics(), ok = healthy(sim);
      console.log(`  ${name.padEnd(30)} saved ${pct(m.saved).padStart(7)}  gap ${fmt(m.worstHeadway).padStart(5)}  ${m.stars}★  (★★ ${pct(m.targets[0])}, ★★★ ${pct(m.targets[1])})${ok ? '' : '  SELF-CHECK FAILED'}`);
      if (!ok) process.exitCode = 1;
    }
  }
}
