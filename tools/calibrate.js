/*
 * tools/calibrate.js: headless checks and tuning helper (Node, no browser).
 *
 *   node tools/calibrate.js
 *
 * For every level it plays several shifts (different trouble), each twice,
 * with the real sim:
 *   1. do nothing (the baseline the game scores you against)
 *   2. a simple automatic dispatcher that holds a train at a station when
 *      the gap behind it is much bigger than the gap ahead of it
 * and prints both costs, so you can see whether star thresholds in
 * config/game.config.js are reachable after changing tuning values.
 * It also runs the sim's own validity checks (Sim.validate). The full test
 * suite is in /tests (npm test).
 */
const CONFIG = require('../config/game.config.js');
const LEVELS = require('../config/levels.config.js');
const { Sim } = require('../src/sim.js');

function autoDispatch(sim) {
  // Headway-balancing heuristic: once per tick, any train standing at an
  // intermediate stop with no hold gets held for half the imbalance
  // between the gap behind it and the gap ahead of it.
  const ord = sim.order();
  if (ord.length < sim.trains.length) return; // trains still in the depot: gaps aren't meaningful yet
  const H = sim.line.H;
  for (const tr of ord) {
    if (tr.mode !== 'dwell' || tr.holdTotal > 0 || sim.t < tr.stuckUntil) continue;
    const ahead = sim.gapAhead(tr, ord);
    const behindTrain = ord[(ord.indexOf(tr) - 1 + ord.length) % ord.length];
    const behind = sim.gapAhead(behindTrain, ord);
    // only when the train is clearly too close to the one ahead and far from the one behind
    if (ahead < H * 0.8 && behind > H * 1.2) sim.holdTrain(tr, Math.min(90, (behind - ahead) / 2));
  }
}

// Each shift number brings different trouble, so play several per level.
const SHIFTS = [101, 202, 303, 404, 505, 606];
for (const level of LEVELS) for (const shift of SHIFTS) {
  const base = Sim.runDoNothing(CONFIG, level, { shift });
  const baseGoal = base;
  const sim = new Sim(CONFIG, level, { shift });
  let maxLoad = 0, worstGap = 0;
  while (!sim.done) {
    autoDispatch(sim);
    sim.step(CONFIG.ui.simStep);
    const ord = sim.order();
    for (const tr of sim.trains) {
      maxLoad = Math.max(maxLoad, tr.riders.length);
      worstGap = Math.max(worstGap, sim.gapAhead(tr, ord));
    }
  }
  const m = sim.metrics();
  // Invariant: every generated rider who appeared is waiting, riding or done.
  const appeared = sim.nextRider;
  const waiting = sim.stations.reduce((a, s) => a + s.queue[0].length + s.queue[1].length, 0) + sim.trains.reduce((a, t) => a + t.walkOn.length, 0);
  const problems = sim.validate().length + sim.problems.length;
  const riding = sim.trains.reduce((a, t) => a + t.riders.length, 0);
  const finished = sim.riders.slice(0, appeared).filter((r) => r.tX !== null).length;
  const ok = appeared === waiting + riding + finished && problems === 0;
  const gain = 1 - m.cost / base.cost;
  console.log(
    `L${level.id} ${level.name.padEnd(18)} shift ${shift}: ${sim.incidents.map((i) => i.cause + ' ' + Math.round((i.end ?? sim.t) - i.start) + 's').join(', ')} | C=${sim.line.C}s H=${Math.round(sim.line.H)}s riders=${m.riders}` +
    ` | baseline cost ${base.cost.toFixed(0)} avgWait ${base.avgWait.toFixed(0)}s` +
    ` | auto cost ${m.cost.toFixed(0)} avgWait ${m.avgWait.toFixed(0)}s gain ${(gain * 100).toFixed(1)}%` +
    ` | star limits ${sim.tiers.join("/")}s worst gap: none ${Math.round(baseGoal.worstHeadway)}s (${baseGoal.stars}★) auto ${Math.round(m.worstHeadway)}s (${m.stars}★)` +
    ` | maxLoad ${maxLoad} worstGap ${Math.round(worstGap)}s | self-checks: ${ok ? 'OK' : 'FAILED'}`
  );
  if (!ok) process.exitCode = 1;
}
