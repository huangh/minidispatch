/*
 * tools/compare-versions.js: did a change alter how the game already plays?
 *
 *   node tools/compare-versions.js <old checkout> <new checkout>
 *
 * Loads the sim, config and levels from two copies of the repo and plays
 * every level both have with the same scripted plans, then prints each
 * number that moved. It needs no browser and takes a few seconds.
 *
 * A difference is not automatically a bug: a change may be meant to alter
 * scores. The point is that every difference has to be explained.
 *
 * Exit code: 1 if the new version crashes, fails its own self-checks, or
 * scores a shorter longest-gap than its departure log shows where the old
 * version did not. 0 otherwise, even when numbers moved.
 */
const path = require('path');

const [oldDir, newDir] = process.argv.slice(2);
if (!oldDir || !newDir) {
  console.error('Usage: node tools/compare-versions.js <old checkout> <new checkout>');
  process.exit(2);
}

/** Load one version of the game from its folder. */
function load(dir) {
  const from = (p) => require(path.resolve(dir, p));
  return { CONFIG: from('config/game.config.js'), LEVELS: from('config/levels.config.js'), Sim: from('src/sim.js').Sim };
}

/**
 * Calls `act(sim, train)` once per breakdown, 5 s after it starts, with the
 * train that broke down.
 */
function onBreakdown(act) {
  const seen = new Set();
  return (sim) => {
    for (const tr of sim.trains) {
      if (!tr.incident || seen.has(tr.incident.start) || sim.t < tr.incident.start + 5) continue;
      seen.add(tr.incident.start);
      act(sim, tr);
    }
  };
}

/** Give an order by type and spread, so relabelled commands still match. */
function order(sim, game, type, spread, ids, amount) {
  const cmd = game.CONFIG.commands.find((c) => c.type === type && (!spread || c.spread === spread));
  if (!cmd) throw new Error(`no "${type}${spread ? ' ' + spread : ''}" command`);
  sim.applyCommand(cmd, ids, amount);
}

/** Up to n trains on the line other than `tr`, lowest number first. */
const others = (sim, tr, n) => sim.active().filter((t) => t.id !== tr.id).slice(0, n).map((t) => t.id);

// The plans. Each returns a function called on every tick. Add one here
// when a new player command lands, so later versions are checked for it.
const PLANS = {
  'do nothing': () => () => {},
  'hold 3 trains': (game) => onBreakdown((sim, tr) => order(sim, game, 'hold', 'same', others(sim, tr, 3), 60)),
  'cascade 3 trains': (game) => onBreakdown((sim, tr) => order(sim, game, 'hold', 'cascade', others(sim, tr, 3), 30)),
  'express the broken train': (game) => onBreakdown((sim, tr) => order(sim, game, 'express', null, [tr.id], 2)),
};

/** Play one shift and return the numbers a player would notice. */
function play(game, level, plan, yard) {
  try {
    const sim = new game.Sim(game.CONFIG, level, { yard });
    const each = PLANS[plan](game);
    while (!sim.done) { sim.step(game.CONFIG.ui.simStep); each(sim); }
    const m = sim.metrics();
    const gaps = sim.log.filter((e) => e.type === 'depart' && e.headway != null && e.t >= 0).map((e) => e.headway);
    return {
      stars: m.stars,
      'longest gap (s)': Math.round(m.worstHeadway),
      'average wait (s)': Math.round(m.avgWait),
      riders: m.riders,
      'rider cost (min)': Math.round(m.cost),
      problems: sim.problems.length + sim.validate().length,
      // How far the scored gap falls below the longest gap in the log. Only
      // meaningful when trains start on the line: start-up gaps from an
      // empty line are left out of the score on purpose.
      hidden: level.startEmpty ? 0 : Math.max(0, Math.round(Math.max(0, ...gaps) - m.worstHeadway)),
    };
  } catch (e) {
    return { error: e.message };
  }
}

const before = load(oldDir), after = load(newDir);
let runs = 0, moved = 0, failed = 0;

for (const level of before.LEVELS) {
  const now = after.LEVELS.find((l) => l.id === level.id);
  if (!now) { failed++; console.log(`FAIL  level ${level.id} (${level.name}) is gone`); continue; }
  // The yard is random when unset, so pin it: one end, then a middle stop.
  for (const yard of level.startEmpty ? [0, 3] : [undefined]) {
    for (const plan of Object.keys(PLANS)) {
      runs++;
      const a = play(before, level, plan, yard), b = play(after, now, plan, yard);
      const label = `L${level.id} ${level.name}${yard === undefined ? '' : `, yard ${yard}`}, ${plan}`;
      if (b.error) {
        // A command the old version lacks too is not a regression.
        if (a.error) { console.log(`skip  ${label}: ${b.error}`); continue; }
        failed++; console.log(`FAIL  ${label}: ${b.error}`); continue;
      }
      if (b.problems) { failed++; console.log(`FAIL  ${label}: ${b.problems} self-check problem(s)`); }
      if (b.hidden > 1 && !(a.hidden > 1)) { failed++; console.log(`FAIL  ${label}: score hides ${b.hidden} s of the longest gap`); }
      if (a.error) { console.log(`new   ${label}: old version could not play it (${a.error})`); continue; }
      const diffs = Object.keys(b).filter((k) => k !== 'problems' && k !== 'hidden' && a[k] !== b[k]);
      if (!diffs.length) continue;
      moved++;
      console.log(`moved ${label}: ${diffs.map((k) => `${k} ${a[k]} -> ${b[k]}`).join(', ')}`);
    }
  }
}

console.log(`${runs} runs compared, ${moved} moved, ${failed} failure(s)`);
process.exitCode = failed ? 1 : 0;
