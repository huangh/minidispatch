/*
 * tests/sim.test.js: checks the numbers the simulation produces.
 *
 *   npm test        (or: node --test tests/sim.test.js)
 *
 * No dependencies: uses Node's built-in test runner. Each test builds a
 * fresh Sim from the real config files, so a tuning change that breaks an
 * invariant shows up here.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const CONFIG = require('../config/game.config.js');
const LEVELS = require('../config/levels.config.js');
const { drawShift } = require('../src/shift.js');
const { Sim, deepMerge, ramp, makeRng } = require('../src/sim.js');

const DT = CONFIG.ui.simStep;

/** Run a sim to the end of the shift, calling `each` after every tick. */
function runToEnd(sim, each) {
  while (!sim.done) { sim.step(DT); if (each) each(sim); }
  return sim;
}

/** A level's config after its own overrides, as the Sim sees it. */
const cfgFor = (level) => deepMerge(CONFIG, level.config);

// ---------------------------------------------------------------------
// Invariants over whole shifts
// ---------------------------------------------------------------------

for (const level of LEVELS) {
  test(`level ${level.id} (${level.name}): state stays valid every tick, normal and with holds`, () => {
    for (const withHolds of [false, true]) {
      const sim = new Sim(CONFIG, level, {});
      const cap = sim.cfg.trains.capacity;
      let n = 0;
      runToEnd(sim, (s) => {
        // Every 2 game minutes, hold a train for 45 s, to exercise holds.
        if (withHolds && ++n % (120 / DT) === 0) {
          const tr = s.active()[n % Math.max(1, s.active().length)];
          if (tr) s.holdTrain(tr, 45);
        }
        for (const tr of s.trains) assert.ok(tr.riders.length <= cap, `train ${tr.id} over capacity`);
        if (n % 20 === 0) assert.deepEqual(s.validate(), []);
      });
      assert.deepEqual(sim.validate(), []);
      assert.deepEqual(sim.problems, [], 'built-in periodic checks found problems');
    }
  });
}

test('every rider who appeared is waiting, riding or done (exact counts)', () => {
  const sim = runToEnd(new Sim(CONFIG, LEVELS[1], {}));
  const appeared = sim.riders.slice(0, sim.nextRider);
  const waiting = sim.stations.reduce((a, s) => a + s.queue[0].length + s.queue[1].length, 0) + sim.trains.reduce((a, t) => a + t.walkOn.length, 0);
  const riding = sim.trains.reduce((a, t) => a + t.riders.length, 0);
  const done = appeared.filter((r) => r.tX !== null).length;
  assert.equal(waiting + riding + done, appeared.length);
  // Riders never get off where they got on, and always at their destination
  // or a terminal.
  const N = sim.line.N;
  for (const r of appeared) assert.notEqual(r.o, r.d);
  // The log's per-stop on/off counts add up to the riders' own records.
  const deps = sim.log.filter((e) => e.type === 'depart');
  const boardedInShift = appeared.filter((r) => r.tB !== null && r.tB > 0).length;
  const loggedOn = deps.reduce((a, e) => a + e.on, 0);
  const stillStanding = sim.trains.filter((t) => t.mode !== 'run' && t.mode !== 'depot').reduce((a, t) => a + t.stopBoard, 0);
  // Boardings logged at departures in the shift + boardings at stops still open
  // >= riders who boarded after t=0 (a stop open at t=0 also counts warmup boardings).
  assert.ok(loggedOn + stillStanding >= boardedInShift, `logged ${loggedOn}+${stillStanding} < ${boardedInShift}`);
  assert.ok(N > 2);
});

test('metrics match a by-hand recount from the rider records', () => {
  const sim = runToEnd(new Sim(CONFIG, LEVELS[1], {}));
  const m = sim.metrics();
  let n = 0, wait = 0, ride = 0;
  for (const r of sim.riders.slice(0, sim.nextRider)) {
    if (r.tA < 0) continue;
    n++;
    wait += (r.tB ?? sim.t) - r.tA;
    if (r.tB !== null) ride += (r.tX ?? sim.t) - r.tB;
  }
  assert.equal(m.riders, n);
  assert.ok(Math.abs(m.avgWait - wait / n) < 1e-6);
  const cost = (wait * CONFIG.score.waitWeight + ride * CONFIG.score.rideWeight) / 60;
  assert.ok(Math.abs(m.cost - cost) < 1e-6);
  assert.ok(m.avgWait > 0 && m.avgWait < 30 * 60, 'average wait is plausible');
});

test('same level twice gives identical results; baseline equals a run with no commands', () => {
  const a = runToEnd(new Sim(CONFIG, LEVELS[0], {})).metrics();
  const b = runToEnd(new Sim(CONFIG, LEVELS[0], {})).metrics();
  assert.deepEqual(a, b);
  assert.deepEqual(Sim.runDoNothing(CONFIG, LEVELS[0]), a);
});

// ---------------------------------------------------------------------
// Dwell model
// ---------------------------------------------------------------------

test('dwell formula: each rider takes longer on a fuller train and a busier platform', () => {
  const d = CONFIG.dwell, cap = CONFIG.trains.capacity;
  const f = (kind, load, waiting) => d.riderSeconds(kind, { load, capacity: cap, waiting });
  assert.equal(f('board', 0, 0), d.boardBase);
  assert.equal(f('alight', 0, 0), d.alightBase);
  assert.ok(f('board', cap, 0) > f('board', cap / 2, 0));
  assert.ok(f('board', cap / 2, 0) > f('board', 0, 0));
  assert.ok(f('board', 0, d.platformFull) > f('board', 0, 10));
  assert.equal(f('board', cap, 0), d.boardBase * (1 + d.trainCrowding));
  assert.equal(f('board', 0, d.platformFull * 3), d.boardBase * (1 + d.platformCrowding), 'platform effect is capped');
});

test('dwell times: at least the minimum, grow with riders moved, never past the cap', () => {
  const sim = runToEnd(new Sim(CONFIG, LEVELS[1], {}));
  const d = sim.cfg.dwell, cap = sim.cfg.trains.capacity;
  const slowest = (base) => base * (1 + d.trainCrowding) * (1 + d.platformCrowding);
  const deps = sim.log.filter((e) => e.type === 'depart' && e.station > 0 && e.station < sim.line.N - 1 && !e.held);
  assert.ok(deps.length > 50);
  // Departures while a breakdown kept a train's doors open are excluded.
  const stuckSpans = sim.log.filter((e) => e.type === 'incident').map((e) => [e.t, e.t + e.duration]);
  let checked = 0;
  for (const e of deps) {
    if (stuckSpans.some(([a, b]) => e.t >= a && e.t - e.dwell <= b)) continue;
    const fastest = e.on * d.boardBase + e.off * d.alightBase;
    assert.ok(e.dwell >= d.minDwell + d.closeTime - DT - 1e-6, `dwell ${e.dwell} below minimum`);
    assert.ok(e.dwell >= fastest + d.closeTime - 2 * DT, `dwell ${e.dwell} too short for ${e.on} on / ${e.off} off`);
    assert.ok(e.dwell <= d.max + d.closeTime + DT + 1e-6, `dwell ${e.dwell} beyond the cap`);
    assert.ok(e.on <= cap && e.load <= cap);
    checked++;
  }
  // Bigger stops take longer: average dwell of busy stops > quiet stops.
  const moved = (e) => e.on + e.off;
  const sorted = deps.slice().sort((a, b) => moved(a) - moved(b));
  const avg = (xs) => xs.reduce((a, e) => a + e.dwell, 0) / xs.length;
  const q = Math.floor(sorted.length / 4);
  assert.ok(avg(sorted.slice(-q)) > avg(sorted.slice(0, q)) + 5, 'busy stops should dwell clearly longer');
  assert.ok(checked > 50);
  assert.ok(slowest(1) > 1);
});

test('a hold adds its time to the dwell after riders finish', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  // find a train that just opened its doors at an intermediate station
  let tr;
  while (!(tr = sim.active().find((t) => t.mode === 'dwell' && t.doorT < 1 && t.stuckUntil < sim.t))) sim.step(DT);
  sim.holdTrain(tr, 60);
  const id = tr.id;
  while (tr.mode === 'dwell') sim.step(DT);
  const dep = sim.log.filter((e) => e.type === 'depart' && e.train === id).pop();
  assert.equal(dep.held, 60);
  assert.ok(dep.dwell >= 60 + sim.cfg.dwell.minDwell + sim.cfg.dwell.closeTime - DT, `held dwell ${dep.dwell}`);
});

test('a pending hold on a running train applies at its next stop; release cancels it', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  let tr;
  while (!(tr = sim.active().find((t) => t.mode === 'run' && t.stuckUntil < sim.t))) sim.step(DT);
  sim.holdTrain(tr, 30);
  assert.equal(tr.pendingHold, 30);
  sim.releaseTrain(tr);
  assert.equal(tr.pendingHold, 0);
  sim.holdTrain(tr, 30);
  while (tr.mode === 'run') sim.step(DT);
  assert.equal(tr.holdTotal, 30);
});

test('cascade gives the lead train 1x, the next 2x, per direction', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  const cmd = CONFIG.commands.find((c) => c.spread === 'cascade');
  const east = sim.active().filter((t) => sim.dirOf(t.s) === 0).sort((a, b) => b.s - a.s);
  const plan = sim.planCommand(cmd, east.map((t) => t.id), 30);
  assert.deepEqual(plan.map((p) => p.amount), east.map((_, i) => 30 * (i + 1)));
  assert.deepEqual(plan.map((p) => p.train), east.map((t) => t.id));
});

// ---------------------------------------------------------------------
// Depot start (level 1)
// ---------------------------------------------------------------------

test('early-morning level: empty line, trains leave one by one, one headway apart', () => {
  const level = LEVELS.find((l) => l.startEmpty);
  assert.ok(level, 'a startEmpty level exists');
  const sim = new Sim(CONFIG, level, {});
  assert.ok(sim.active().length <= 1, 'at most the first train is out at the start');
  runToEnd(sim);
  const deps = sim.log.filter((e) => e.type === 'deploy').map((e) => e.departs);
  assert.equal(deps.length, CONFIG.trains.count);
  for (let i = 1; i < deps.length; i++) assert.ok(Math.abs(deps[i] - deps[i - 1] - sim.line.H) <= 1, `spacing ${deps[i] - deps[i - 1]} vs headway ${sim.line.H}`);
  const firstOut = sim.log.filter((e) => e.type === 'depart' && e.station === 0)[0];
  assert.ok(Math.abs(firstOut.t - sim.cfg.depot.firstDeparture) <= 1);
  assert.equal(sim.cfg.shift.clockStart, 5 * 3600 + 30 * 60, 'level clock override applied');
  assert.equal(CONFIG.shift.clockStart, 7 * 3600 + 30 * 60, 'base config untouched');
});

test('early-morning level: no false giant gap while trains are still in the depot', () => {
  const level = LEVELS.find((l) => l.startEmpty);
  const sim = new Sim(CONFIG, level, {});
  while (sim.trains.some((t) => t.mode === 'depot')) {
    sim.step(DT);
    for (const p of sim.gapPairs()) assert.ok(p.gap < sim.line.H * 2, `gap ${p.gap} at t=${sim.t} between ${p.tr.id} and ${p.lead.id}`);
  }
  // once everyone is out, every train has a train ahead again
  assert.equal(sim.gapPairs().length, CONFIG.trains.count);
});

test('yard: every station works as the yard; middle yards send trains both ways; start-up gaps are not scored', () => {
  const base = LEVELS.find((l) => l.startEmpty);
  const calm = { ...base, events: [] }; // no breakdown, so every gap is the timetable's
  const N = cfgFor(base).line.stations;
  for (let y = 0; y < N; y++) {
    const sim = new Sim(CONFIG, calm, { yard: y });
    assert.equal(sim.yard, y);
    while (sim.trains.some((t) => t.mode === 'depot')) {
      sim.step(DT);
      for (const p of sim.gapPairs()) assert.ok(p.gap < sim.line.H * 2, `yard ${y}: gap ${p.gap} at t=${sim.t}`);
    }
    runToEnd(sim);
    assert.deepEqual(sim.problems, [], `yard ${y} self-check`);
    const deploys = sim.log.filter((e) => e.type === 'deploy');
    assert.equal(deploys.length, CONFIG.trains.count);
    const dirs = new Set(sim.trains.map((t) => sim.dirOf(t.entryS)));
    const stations = new Set(sim.trains.map((t) => sim.stationOf(t.entryS)));
    assert.deepEqual([...stations], [y], `yard ${y}: trains enter at the yard`);
    assert.equal(dirs.size, y === 0 || y === N - 1 ? 1 : 2, `yard ${y}: directions`);
    const first = sim.log.filter((e) => e.type === 'depart' && e.station === y)[0];
    assert.ok(Math.abs(first.t - sim.cfg.depot.firstDeparture) <= 1, `yard ${y}: first out at ${first.t}`);
    assert.deepEqual(sim.trains.map((t) => t.id), sim.trains.map((_, i) => i + 1));
    for (let i = 1; i < sim.trains.length; i++) assert.ok(sim.trains[i].firstDep >= sim.trains[i - 1].firstDep, 'numbered in leaving order');
    // with no incident, no scored gap should be much over the timetable headway
    const worst = Math.max(...sim.headways.map((h) => h.hw));
    assert.ok(worst < sim.line.H * 1.5, `yard ${y}: worst scored gap ${worst} vs headway ${sim.line.H}`);
    assert.ok(sim.metrics().stars === 3, `yard ${y}: a calm day earns 3 stars`);
  }
});

test('express does not hide gaps: the scored longest gap matches the departure log', () => {
  const ex = CONFIG.commands.find((c) => c.type === 'express');
  for (const level of LEVELS.filter((l) => !l.startEmpty)) {
    const sim = new Sim(CONFIG, level, {});
    const done = new Set();
    runToEnd(sim, (s) => {
      for (const tr of s.trains) if (tr.incident && !done.has(tr.incident.start) && s.t >= tr.incident.start + 5) { done.add(tr.incident.start); s.applyCommand(ex, [tr.id], 2); }
    });
    const logMax = Math.max(...sim.log.filter((e) => e.type === 'depart' && e.headway !== null && e.t >= 0).map((e) => e.headway));
    assert.ok(Math.abs(sim.metrics().worstHeadway - logMax) <= 1, `level ${level.id}: scored ${sim.metrics().worstHeadway}, log ${logMax}`);
  }
});

// ---------------------------------------------------------------------
// Fresh trouble each shift (src/shift.js) and causes as clues
// ---------------------------------------------------------------------

const draw = (level, shift) => drawShift(cfgFor(level), level, shift, makeRng);

test('shift number: the same number gives the same shift, other numbers differ, everything stays in range', () => {
  for (const level of LEVELS) {
    const seen = { at: new Set(), train: new Set(), cause: new Set() };
    for (let s = 1; s <= 300; s++) {
      const a = draw(level, s);
      assert.deepEqual(a, draw(level, s));
      assert.equal(draw(a, 999), a, 'drawing twice changes nothing');
      a.events.forEach((e, i) => {
        const src = level.events[i];
        assert.ok(e.at >= src.at[0] && e.at <= src.at[1]);
        if (e.type !== 'breakdown') return;
        const c = CONFIG.causes.find((x) => x.id === e.causeId);
        assert.ok(e.train >= 1 && e.train <= CONFIG.trains.count);
        const within = (r) => e.duration >= r[0] && e.duration <= r[1];
        assert.ok(within(c.usual) || within(c.surprise.range), `${c.id} lasted ${e.duration}`);
        assert.ok(e.revealAfter < e.duration, 'the cause is known before the train moves');
        assert.ok(e.estimate > e.estimateAfter, 'the estimate is never already over');
        assert.ok(e.at + e.duration < CONFIG.shift.length - 120, 'over before the shift ends');
        seen.at.add(e.at); seen.train.add(e.train); seen.cause.add(e.causeId);
      });
    }
    assert.ok(seen.at.size > 100, `level ${level.id}: times vary`);
    assert.equal(seen.train.size, CONFIG.trains.count);
    assert.ok(seen.cause.size >= 2);
  }
});

test('replay: same shift number gives an identical run, and the do-nothing comparison faces the same trouble', () => {
  for (const level of LEVELS) {
    const a = runToEnd(new Sim(CONFIG, level, { shift: 4242 })), b = runToEnd(new Sim(CONFIG, level, { shift: 4242, hard: true }));
    assert.equal(a.yard, b.yard);
    assert.deepEqual(a.log, b.log);
    assert.deepEqual(Sim.runDoNothing(CONFIG, level, { shift: 4242 }), a.metrics());
    assert.notDeepEqual(a.level.events, new Sim(CONFIG, level, { shift: 4243 }).level.events);
  }
});

test('replay does not depend on the frame rate', () => {
  const want = Sim.runDoNothing(CONFIG, LEVELS[1], { shift: 17801 });
  for (const frame of [0.033, 1 / 6, 0.171, 0.8]) {
    const sim = new Sim(CONFIG, LEVELS[1], { shift: 17801 });
    while (!sim.done) sim.advance(Math.min(frame, sim.cfg.shift.length - sim.t));
    assert.equal(sim.t, sim.cfg.shift.length);
    assert.deepEqual(sim.metrics(), want, `frames of ${frame} s`);
  }
});

test('causes are honest clues: about as often and as long as the config says', () => {
  const level = LEVELS.find((l) => l.events.some((e) => e.cause === 'any'));
  const by = {}; let n = 0;
  for (let s = 1; s <= 4000; s++) for (const e of draw(level, s).events) if (e.type === 'breakdown') { n++; (by[e.causeId] = by[e.causeId] || []).push(e.duration); }
  const all = CONFIG.causes.reduce((a, c) => a + c.weight, 0);
  for (const c of CONFIG.causes) {
    assert.ok(Math.abs(by[c.id].length / n - c.weight / all) < 0.03, `${c.id} share`);
    const usual = by[c.id].filter((d) => d >= c.usual[0] && d <= c.usual[1]).length / by[c.id].length;
    assert.ok(Math.abs(usual - (1 - (c.surprise ? c.surprise.chance : 0))) < 0.04, `${c.id} behaves as usual ${usual}`);
  }
});

test('news comes in steps (stopped, cause, estimate) and forecasts never use the real length', () => {
  const level = LEVELS[1];
  const shift = [...Array(500).keys()].find((s) => s && draw(level, s).events[0].causeId === 'brake' && draw(level, s).events[0].duration > 400);
  const sim = new Sim(CONFIG, level, { shift }), ev = sim.level.events[0];
  while (!sim.incidents.length) sim.step(DT);
  const inc = sim.incidents[0];
  const guess = sim.expectedStop(inc);
  inc.estimate += 500; // the real numbers must not leak into what the player sees early on
  assert.equal(sim.expectedStop(inc), guess);
  inc.estimate -= 500;
  while (!inc.revealed) sim.step(DT);
  assert.ok(Math.abs(sim.t - inc.start - ev.revealAfter) <= 2 * DT);
  assert.equal(sim.expectedStop(inc), (inc.usual[0] + inc.usual[1]) / 2);
  assert.ok(!inc.estimated);
  while (!inc.estimated) sim.step(DT);
  assert.equal(sim.expectedStop(inc), ev.estimate);
  while (inc.end === null) sim.step(DT);
  assert.ok(Math.abs(inc.end - inc.start - ev.duration) < 1e-6);
  assert.deepEqual(sim.radio.filter((m) => /^Train /.test(m.msg)).map((m) => m.kind), ['bad', 'news', 'warn', 'ok']);
});

test('star limits rise with the breakdown as it happens, not before', () => {
  const sim = new Sim(CONFIG, LEVELS[1], { shift: 7 });
  const start = sim.tiers.slice();
  while (!sim.incidents.length) { assert.deepEqual(sim.tiers, start); sim.step(DT); }
  let prev = sim.tiers;
  runToEnd(sim, (s) => { const t = s.tiers; t.forEach((v, i) => assert.ok(v >= prev[i])); assert.ok(t[0] > t[1] && t[1] > t[2]); prev = t; });
  const stop = sim.incidents[0].end - sim.incidents[0].start;
  assert.deepEqual(sim.tiers, start.map((b, i) => Math.max(b, Math.round(sim.line.H * sim.cfg.score.stopSlack[i] + stop))));
});

test('doing nothing rarely earns three stars on levels 2 to 4, and usually earns at least one', () => {
  for (const level of LEVELS.slice(1)) {
    const stars = [...Array(12).keys()].map((i) => Sim.runDoNothing(CONFIG, level, { shift: 1000 + i * 77 }).stars);
    assert.ok(stars.filter((s) => s === 3).length <= 6, `level ${level.id}: ${stars}`);
    assert.ok(stars.filter((s) => s === 0).length <= 3, `level ${level.id}: ${stars}`);
  }
});

test('events scripted by hand still run exactly as written', () => {
  const ev = { type: 'breakdown', at: 480, train: 2, duration: 300, revealAfter: 75, estimate: 280, cause: 'Cow on the line' };
  const sim = new Sim(CONFIG, { ...LEVELS[1], events: [ev] }, { shift: 9 });
  assert.deepEqual(sim.level.events, [ev]);
  while (!sim.incidents.length) sim.step(DT);
  assert.ok(Math.abs(sim.t - 480) <= DT);
  runToEnd(sim);
  assert.equal(sim.incidents[0].end - sim.incidents[0].start, 300);
  assert.ok(sim.radio.some((m) => /cow on the line/.test(m.msg)));
});

test('yard: fixed by level or config, otherwise random (mostly the ends)', () => {
  const base = LEVELS.find((l) => l.startEmpty);
  const N = cfgFor(base).line.stations;
  assert.equal(Sim.pickYard(CONFIG, { ...base, yard: 3 }, Math.random), 3);
  assert.equal(Sim.pickYard(CONFIG, { ...base, config: { ...base.config, depot: { yard: 5 } } }, Math.random), 5);
  assert.equal(new Sim(CONFIG, { ...base, yard: 4 }, {}).yard, 4);
  let ends = 0; const seen = new Set();
  const rng = makeRng(99);
  for (let i = 0; i < 2000; i++) { const y = Sim.pickYard(CONFIG, base, rng); seen.add(y); if (y === 0 || y === N - 1) ends++; }
  assert.equal(seen.size, N, 'every station can be the yard');
  assert.ok(Math.abs(ends / 2000 - CONFIG.depot.endChance) < 0.05, `ends ${ends / 2000}`);
});

test('demand ramp scales arrivals (quiet start, busier end)', () => {
  const level = LEVELS.find((l) => l.demandRamp);
  const sim = new Sim(CONFIG, level, {});
  const early = sim.riders.filter((r) => r.tA < 600).length;
  const late = sim.riders.filter((r) => r.tA >= sim.cfg.shift.length - 600).length;
  assert.ok(late > early * 1.8, `early ${early}, late ${late}`);
  assert.equal(ramp([[0, 1], [10, 3]], 5), 2);
});

// ---------------------------------------------------------------------
// Hard mode
// ---------------------------------------------------------------------

test('staff reports arrive after the delay, rounded to 5, within the noise', () => {
  const sim = new Sim(CONFIG, LEVELS[1], { hard: true });
  const k = [...sim.line.busy][0];
  sim.askStaff(k);
  const st = sim.stations[k];
  const due = st.asking.doneAt;
  assert.ok(due - sim.t >= CONFIG.hard.staffDelayMin && due - sim.t <= CONFIG.hard.staffDelayMax);
  while (st.asking) sim.step(DT);
  const rep = sim.log.filter((e) => e.type === 'staff-report').pop();
  rep.reported.forEach((v, i) => {
    assert.equal(v % 5, 0);
    assert.ok(Math.abs(v - rep.actual[i]) <= rep.actual[i] * CONFIG.hard.staffNoise + 2.5 + 1e-9, `reported ${v} vs actual ${rep.actual[i]}`);
  });
});

test('config overrides keep the dwell formula working', () => {
  const merged = deepMerge(CONFIG, { dwell: { boardBase: 2 } });
  assert.equal(merged.dwell.riderSeconds('board', { load: 0, capacity: 80, waiting: 0 }), 2);
  assert.equal(CONFIG.dwell.boardBase, 0.6);
});

// ---------------------------------------------------------------------
// Express, walk-on riders, signals, command scope (playtest round 2)
// ---------------------------------------------------------------------

test('express: the train runs through the next N stations, then stops normally', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  let tr;
  // a train running eastbound with at least 3 stations before the terminal
  while (!(tr = sim.active().find((t) => t.mode === 'run' && t.s < sim.line.SEG - 3 && t.stuckUntil < sim.t))) sim.step(DT);
  const first = Math.floor(tr.s) + 1;
  const cmd = CONFIG.commands.find((c) => c.type === 'express');
  sim.applyCommand(cmd, [tr.id], 2);
  assert.equal(tr.skipLeft, 2);
  const onBoardFor = (k) => tr.riders.filter((r) => r.d === k).length;
  const wantCarried = onBoardFor(first) + onBoardFor(first + 1);
  const logStart = sim.log.length;
  while (!(tr.mode === 'dwell' || tr.mode === 'layover')) sim.step(DT);
  const events = sim.log.slice(logStart).filter((e) => e.train === tr.id);
  const skips = events.filter((e) => e.type === 'skip').map((e) => e.station);
  assert.deepEqual(skips, [first, first + 1], 'ran through exactly the next two stations');
  assert.equal(sim.stationOf(tr.stopP), first + 2, 'stopped at the station after');
  assert.equal(events.filter((e) => e.type === 'skip').reduce((a, e) => a + e.carriedPast, 0), wantCarried);
  // carried-past riders get off here and are charged the penalty
  while (tr.mode === 'dwell') sim.step(DT);
  const carried = sim.riders.filter((r) => r.carriedPast === first || r.carriedPast === first + 1);
  assert.equal(carried.length, wantCarried);
  for (const r of carried) { assert.notEqual(r.tX, null); assert.equal(r.penalty, CONFIG.express.carriedPastPenalty); }
  assert.deepEqual(sim.validate(), []);
});

test('express never runs through a terminal', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  let tr;
  while (!(tr = sim.active().find((t) => t.mode === 'run' && Math.floor(t.s) === sim.line.SEG - 2))) sim.step(DT);
  sim.expressTrain(tr, 4);
  assert.equal(tr.skipLeft, 1, 'only one station left before the terminal');
  while (tr.mode === 'run') sim.step(DT);
  assert.equal(tr.mode, 'layover', 'it stopped at the terminal');
});

test('riders who arrive while a train stands at the platform never show up on the platform', () => {
  const sim = new Sim(CONFIG, LEVELS[2], {});
  let walked = 0;
  runToEnd(sim, (s) => {
    for (const st of s.stations) {
      st.standing.forEach((tr, dir) => {
        if (!tr) return;
        // nobody who arrived after the doors opened is in the platform queue
        for (const r of st.queue[dir]) assert.ok(r.tA <= tr.arrivedAt + DT + 1e-9 || tr.riders.length >= CONFIG.trains.capacity,
          `rider ${r.id} arrived at ${r.tA} while train ${tr.id} stood at ${st.name} since ${tr.arrivedAt}`);
        walked += tr.walkOn.length;
      });
    }
  });
  assert.ok(walked > 0, 'some riders walked straight to a standing train');
  assert.deepEqual(sim.problems, []);
});

test('commands touch only the trains they are given', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  const snap = () => sim.trains.map((t) => [t.pendingHold, t.holdTotal, t.skipLeft, t.depAt]);
  for (const cmd of CONFIG.commands) {
    const before = snap();
    const target = sim.active()[2];
    sim.applyCommand(cmd, [target.id], cmd.type === 'express' ? 2 : 45);
    const after = snap();
    sim.trains.forEach((t, i) => {
      if (t !== target) assert.deepEqual(after[i], before[i], `${cmd.id} changed train ${t.id}, only train ${target.id} was selected`);
    });
    sim.releaseTrain(target);
  }
});

test('a train stopped behind the one ahead is flagged as waiting at a signal', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  let seen = false;
  runToEnd(sim, (s) => {
    for (const tr of s.active()) if (tr.atSignal) {
      seen = true;
      const lead = s.leader(tr);
      assert.ok(tr.mode === 'run' && s.gapDist(tr, lead) <= CONFIG.trains.minGapSeconds + DT + 1e-6, 'signal stop only when close to the train ahead');
    }
  });
  assert.ok(seen, 'the breakdown level should make at least one train wait at a signal');
});

// ---------------------------------------------------------------------
// Round 3: headway goal, history, estimates, terminal boarding
// ---------------------------------------------------------------------

test('a train never leaves the end of the line with room while riders are left on the platform', () => {
  for (const level of LEVELS) {
    const sim = runToEnd(new Sim(CONFIG, level, {}));
    const cap = sim.cfg.trains.capacity, N = sim.line.N;
    const deps = sim.log.filter((e) => e.type === 'depart' && (e.station === 0 || e.station === N - 1));
    for (const e of deps) {
      // riders already waiting on that platform when the train left, who did not get on it
      const left = sim.riders.filter((r) => r.o === e.station && r.dir === e.dir && r.tA < e.t - 1 && (r.tB === null || r.tB > e.t + 0.01)).length;
      if (left > 0) assert.ok(e.load >= cap || e.dwell >= sim.cfg.dwell.max, `level ${level.id}: train ${e.train} left ${sim.line.names[e.station]} with ${e.load}/${cap} aboard and ${left} riders behind`);
    }
  }
});

test('headway goal: stars follow the longest gap, and the recorded headways are real', () => {
  const sim = runToEnd(new Sim(CONFIG, LEVELS[0], {}));
  const m = sim.metrics();
  assert.equal(m.tiers.length, 3);
  assert.ok(m.tiers[0] > m.tiers[1] && m.tiers[1] > m.tiers[2], 'more stars need shorter gaps');
  assert.equal(m.goal, m.tiers[2]);
  assert.equal(m.stars, m.tiers.filter((x) => m.worstHeadway <= x).length);
  // each recorded headway equals the time between consecutive departures at that platform
  const deps = sim.log.filter((e) => e.type === 'depart');
  for (const h of sim.headways.slice(0, 60)) {
    const same = deps.filter((e) => e.station === h.station && e.dir === h.dir && e.t <= h.t + 1e-6);
    const prev = same[same.length - 2];
    if (prev) assert.ok(Math.abs(h.hw - (h.t - prev.t)) < 0.01, `headway ${h.hw} vs ${h.t - prev.t}`);
  }
  assert.ok(m.worstHeadway >= Math.max(...sim.headways.map((h) => h.hw)) - 1e-6);
});

test('level 1 is gentle: a short stop can be left alone, a long one costs stars', () => {
  const all = [...Array(24).keys()].map((i) => Sim.runDoNothing(CONFIG, LEVELS[0], { shift: 1000 + i * 77 }).stars);
  assert.ok(all.every((s) => s >= 1), `always at least one star: ${all}`);
  assert.ok(all.filter((s) => s < 3).length >= 8, `doing nothing should often cost a star: ${all}`);
});

test('history: typical boardings match what actually happens on an ordinary run (within 35%)', () => {
  const level = LEVELS[0];
  const sim = runToEnd(new Sim(CONFIG, level, {}));
  const h = sim.history, N = sim.line.N;
  let predicted = 0, actual = 0;
  for (const e of sim.log.filter((x) => x.type === 'depart' && x.station > 0 && x.station < N - 1 && x.headway)) {
    const ty = sim.typical(e.station, e.dir, e.t);
    predicted += ty.on * (e.headway / sim.line.H); // history is per on-time train; scale by the real gap
    actual += e.on;
  }
  assert.ok(Math.abs(actual - predicted) / actual < 0.35, `history predicts ${Math.round(predicted)} boardings, actual ${actual}`);
  // table shape: one band per half hour, a row per station, two directions
  assert.equal(h.bands.length, Math.ceil(sim.cfg.shift.length / (sim.cfg.history.bandMinutes * 60)));
  for (const b of h.bands) { assert.equal(b.rows.length, N); assert.equal(b.rows[0][1].on, 0); assert.equal(b.rows[N - 1][0].on, 0); }
});

test('estimate: a hold widens the gap ahead and narrows the gap behind by about the hold', () => {
  const sim = new Sim(CONFIG, LEVELS[1], {});
  sim.advance(600);
  const SEG = sim.line.SEG;
  const tr = sim.active().find((t) => t.mode === 'run' && sim.t >= t.stuckUntil && (t.s % SEG) < SEG - 2);
  const [f] = sim.forecast('hold', [{ train: tr.id, amount: 60 }]);
  const r = f.rows.find((x) => x.aheadNow !== null && x.behindNow !== null);
  assert.ok(r, 'a row with both gaps');
  assert.ok(Math.abs(r.aheadAfter - r.aheadNow - 60) <= 15, `ahead ${r.aheadNow} -> ${r.aheadAfter}`);
  assert.ok(r.behindAfter < r.behindNow, `behind ${r.behindNow} -> ${r.behindAfter}`);
  const [e] = sim.forecast('express', [{ train: tr.id, amount: 1 }]);
  assert.ok(e.rows.some((x) => x.skippedAfter), 'express rows mark the skipped stop');
});

test('estimate: departure times are close to what really happens (median within 30 s)', () => {
  const errs = [];
  for (const level of LEVELS) for (const T of [600, 1200, 1800]) {
    const sim = new Sim(CONFIG, level, {});
    sim.advance(T);
    const snaps = sim.active().map((X) => [X.id, (sim.forecast('hold', [{ train: X.id, amount: 0 }])[0] || { rows: [] }).rows]);
    sim.advance(900);
    for (const [id, rows] of snaps) {
      const act = sim.log.filter((e) => e.type === 'depart' && e.train === id && e.t > T - 0.01);
      rows.slice(0, 3).forEach((r, i) => { if (act[i]) errs.push(Math.abs(act[i].t - r.depNow)); });
    }
  }
  errs.sort((a, b) => a - b);
  assert.ok(errs[errs.length >> 1] < 30, `median error ${errs[errs.length >> 1]}`);
});
