/*
 * tests/ui.test.js: checks that what the screen shows matches the sim.
 *
 *   npm run test:ui      (needs Playwright + Chromium installed)
 *
 * Opens index.html in a headless browser as an iPhone (portrait and
 * landscape) and as a desktop, plays level 1 and a busy level, and at
 * several moments compares the drawn numbers with the simulation:
 *   - every train on the line is drawn once, inside the map, with the
 *     right rider count; trains in the depot are not drawn but listed
 *   - trains going the same way never overlap on the map
 *   - platform counts on the map equal the riders really waiting
 *   - clock, "waiting now" and the info panel agree with the sim
 *   - the map has its own tinted background; touch screens can scroll the
 *     page over it, and only draw a box after "Box select"
 *   - no script errors, sim self-checks stay clean, nothing widens the page
 * Screenshots go to tests/screens/ so a person can look them over.
 */
const path = require('path');
const fs = require('fs');
const { chromium, devices } = require('playwright');

const FILE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const OUT = path.join(__dirname, 'screens');
fs.mkdirSync(OUT, { recursive: true });

// The page picks a random shift each game. Here Math.random is seeded, so a
// failure can be repeated: npm run test:ui, or SEED=7 node tests/ui.test.js
const SEED = Number(process.env.SEED || 1);
const seedRandom = (page) => page.addInitScript((seed) => {
  let a = seed * 7919;
  Math.random = () => { a = (a * 48271) % 2147483647; return a / 2147483647; };
}, SEED);

const failures = [];
let checks = 0;
function check(cond, msg) { checks++; if (!cond) failures.push(msg); }

/** Advance the sim to game time t and wait for two frames to be drawn. */
async function jumpTo(page, t) {
  await page.evaluate((t) => { const s = MD.game.ui.sim; if (t > s.t) s.advance(t - s.t); }, t);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(300); // let the 4x-a-second panels catch up
}

/** Compare the drawn frame with the sim. Must run while paused. */
async function compare(page, label) {
  const r = await page.evaluate(() => {
    const { ui, renderer, clock } = MD.game, sim = ui.sim;
    const fmt = MD.util.fmt;
    return {
      t: sim.t,
      active: sim.active().map((tr) => ({ id: tr.id, load: tr.riders.length, mode: tr.mode, doorT: tr.doorT, held: tr.holdTotal, stuck: sim.t < tr.stuckUntil, dir: sim.dirOf(tr.s), fmtDoor: fmt(tr.doorT) })),
      depot: sim.trains.filter((tr) => tr.mode === 'depot').map((tr) => ({ id: tr.id, leaves: clock(tr.depAt).slice(0, 5) })),
      drawn: renderer.hits.trains,
      drawnStations: renderer.hits.stations.drawn,
      queues: sim.stations.map((s) => s.queue.map((q) => q.length)),
      hard: sim.hard,
      worstGapText: document.getElementById('kGap').textContent,
      worstGapWant: fmt(sim.metrics().worstHeadway),
      starsShown: document.querySelectorAll('#kGap .kstars').length ? document.querySelector('#kGap .kstars').innerHTML.split('class="off"').length - 1 : -1,
      starsWant: 3 - sim.metrics().stars,
      maxGap: Math.max(0, ...sim.gapPairs().map((p) => p.gap)), headway: sim.line.H,
      infoText: document.getElementById('info').textContent, focus: ui.focus,
      clockText: document.getElementById('kClock').textContent,
      clockWant: clock(sim.t),
      waitingText: document.getElementById('kRiders').textContent,
      waitingWant: sim.metrics().onPlatforms,
      depotText: document.getElementById('depot').hidden ? '' : document.getElementById('depot').textContent,
      problems: sim.problems.length + sim.validate().length,
      pageWidth: document.documentElement.scrollWidth, viewWidth: innerWidth,
      mapW: renderer.L.W, mapH: renderer.L.H, vertical: renderer.vertical, side: renderer.side,
      ringX: renderer.hits.stations.map((h) => h.x),
      capacity: sim.cfg.trains.capacity,
    };
  });
  const tag = `[${label} t=${Math.round(r.t)}]`;
  // trains
  check(r.drawn.length === r.active.length, `${tag} drew ${r.drawn.length} trains, ${r.active.length} on the line`);
  for (const a of r.active) {
    const d = r.drawn.find((x) => x.id === a.id);
    check(!!d, `${tag} train ${a.id} not drawn`);
    if (!d) continue;
    check(d.load === a.load, `${tag} train ${a.id} shows ${d.load} riders, has ${a.load}`);
    check(a.load <= r.capacity, `${tag} train ${a.id} over capacity`);
    check(d.x > 0 && d.x < r.mapW && d.y > 0 && d.y < r.mapH, `${tag} train ${a.id} drawn off the map at ${d.x},${d.y}`);
    if (a.mode === 'dwell' && !a.held && !a.stuck) check(d.tag === a.fmtDoor, `${tag} train ${a.id} dwell tag "${d.tag}" should be "${a.fmtDoor}"`);
  }
  for (const a of r.drawn) for (const b of r.drawn) {
    // same lane (same side of the line): far enough apart along it
    const lane = r.vertical ? a.x === b.x : a.y === b.y, gap = r.vertical ? Math.abs(a.y - b.y) : Math.abs(a.x - b.x);
    if (a.id < b.id && lane) check(gap >= (r.vertical ? 37 : 44), `${tag} trains ${a.id} and ${b.id} overlap (${gap.toFixed(1)} apart)`);
  }
  // vertical map: the line runs down the chosen side
  if (r.vertical) check(r.ringX.every((x) => (r.side === 'right' ? x > r.mapW / 2 : x < r.mapW / 2)), `${tag} line should run down the ${r.side} side (x ${r.ringX[0]})`);
  for (const d of r.depot) {
    check(!r.drawn.some((x) => x.id === d.id), `${tag} depot train ${d.id} drawn on the line`);
    check(r.depotText.includes('Train ' + d.id) && r.depotText.includes(d.leaves), `${tag} depot strip missing train ${d.id} at ${d.leaves}`);
  }
  // platforms
  if (!r.hard) r.queues.forEach((q, k) => check(JSON.stringify(r.drawnStations[k]) === JSON.stringify(q), `${tag} station ${k} shows ${r.drawnStations[k]} waiting, really ${q}`));
  // header
  check(r.clockText === r.clockWant, `${tag} clock shows ${r.clockText}, want ${r.clockWant}`);
  if (!r.hard) check(r.waitingText === String(r.waitingWant), `${tag} waiting shows ${r.waitingText}, want ${r.waitingWant}`);
  check(r.worstGapText.startsWith(r.worstGapWant + ' '), `${tag} longest gap shows ${r.worstGapText}, want ${r.worstGapWant}`);
  check(r.starsShown === r.starsWant, `${tag} shows ${3 - r.starsShown} stars, sim says ${3 - r.starsWant}`);
  check(r.maxGap < r.headway * 4, `${tag} implausible gap ${Math.round(r.maxGap)} s (headway ${Math.round(r.headway)} s)`);
  if (!r.focus) check(r.infoText.startsWith('Tap a train'), `${tag} info panel shows stale content with nothing selected`);
  check(r.problems === 0, `${tag} sim self-check problems: ${r.problems}`);
  check(r.pageWidth <= r.viewWidth + 1, `${tag} page is wider than the screen (${r.pageWidth} > ${r.viewWidth})`);
}

/** Tap train `id` through the real input path (touch or mouse). */
async function tapTrain(page, id, touch) {
  const p = await page.evaluate((id) => {
    const h = MD.game.renderer.hits.trains.find((x) => x.id === id);
    const wrap = document.getElementById('mapWrap');
    const c = document.getElementById('map');
    let r = c.getBoundingClientRect();
    const { W, H } = MD.game.renderer.L;
    // bring the train itself to the middle of the screen
    scrollBy(0, r.top + (h.y / H) * r.height - innerHeight / 2);
    r = c.getBoundingClientRect();
    return { x: r.left + (h.x / W) * r.width, y: r.top + (h.y / H) * r.height };
  }, id);
  if (touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(150);
}

/**
 * Breakdown strip, auto-pause, replay and new shift, through the real page.
 */
async function breakdown(name, ctxOpts) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  await seedRandom(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(FILE);
  // the start screen can be taller than a phone: its top must be reachable
  const top = await page.evaluate(() => { const o = document.getElementById('start'); o.scrollTop = 0; return o.querySelector('.panel').getBoundingClientRect().top; });
  check(top >= 0, `[${name}] top of the start screen is cut off (${top})`);
  await page.click('button[data-lv="2"]');
  await page.click('#go');
  const shift = await page.evaluate(() => MD.game.ui.sim.shift);
  check(await page.evaluate(() => document.getElementById('news').hidden), `[${name}] breakdown strip shown before anything broke down`);
  // play up to just before each piece of news, then let the page itself run
  const playTo = async (what) => {
    await page.evaluate((what) => {
      const { ui } = MD.game, s = ui.sim, e = s.level.events.find((x) => x.type === 'breakdown'), i = s.incidents[0];
      const at = what === 'stop' ? e.at : i.start + (what === 'cause' ? e.revealAfter : e.duration);
      s.advance(at - s.t - 3);
      if (ui.paused) document.getElementById('pause').click();
    }, what);
    if (what !== 'moving') await page.waitForFunction(() => MD.game.ui.paused, null, { timeout: 8000 }).catch(() => check(false, `[${name}] game did not pause at: ${what}`));
    else { await page.waitForFunction(() => MD.game.ui.sim.incidents[0].end !== null, null, { timeout: 8000 }); await page.click('#pause'); }
    await page.waitForTimeout(300);
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: `${OUT}/${name}-${what}.png` });
    return page.evaluate(() => ({ text: document.getElementById('news').textContent, rows: document.querySelectorAll('#news .cause').length, out: document.querySelectorAll('#news .cause.out').length,
      h: document.getElementById('news').offsetHeight, cause: MD.game.ui.sim.incidents[0].cause, train: MD.game.ui.sim.incidents[0].train, wide: document.documentElement.scrollWidth <= innerWidth + 1 }));
  };
  const a = await playTo('stop');
  const n = await page.evaluate(() => MD.CONFIG.causes.length);
  check(a.text.includes(`Train ${a.train} stopped`) && a.text.includes('cause unknown') && a.rows === n && a.out === 0, `[${name}] strip at the stop: ${a.text}`);
  check(a.wide, `[${name}] strip widens the page`);
  const b = await playTo('cause');
  check(b.text.includes(b.cause.toLowerCase()) && b.out === n - 1, `[${name}] strip after the cause: ${b.text}`);
  check(Math.abs(b.h - a.h) <= 2, `[${name}] strip changed height from ${a.h} to ${b.h}, which moves the map`);
  const c = await playTo('moving');
  check(c.text.includes('moving again'), `[${name}] strip after the stop: ${c.text}`);
  check(Math.abs(c.h - a.h) <= 2, `[${name}] strip changed height from ${a.h} to ${c.h} when the train moved`);
  const finish = async () => {
    await page.evaluate(() => { const { ui } = MD.game, s = ui.sim; s.advance(s.cfg.shift.length - s.t - 0.5); if (ui.paused) document.getElementById('pause').click(); });
    await page.waitForFunction(() => MD.game.ui.ended, null, { timeout: 10000 });
  };
  const events = () => page.evaluate(() => JSON.stringify([MD.game.ui.sim.shift, MD.game.ui.sim.yard, MD.game.ui.sim.level.events]));
  const first = await events();
  await finish();
  await page.screenshot({ path: `${OUT}/${name}-end.png` });
  check(await page.evaluate((c) => document.getElementById('happened').textContent.includes(c), a.cause), `[${name}] end screen should say what happened`);
  check(await page.evaluate(() => JSON.stringify(MD.game.ui.baseline) === JSON.stringify(MD.game.ui.sim.metrics())), `[${name}] no orders given, so the comparison should match exactly`);
  await page.click('#replay');
  check((await events()) === first, `[${name}] replay changed the shift`);
  await finish();
  check(await page.evaluate(() => document.getElementById('endNote').textContent.includes('Last try')), `[${name}] a replay should compare with the last try`);
  await page.screenshot({ path: `${OUT}/${name}-end-replay.png` });
  await page.click('#again');
  check((await events()) !== first && (await page.evaluate(() => MD.game.ui.sim.shift)) !== shift, `[${name}] new shift repeated the old one`);
  const again = await events();
  await page.click('#restart');
  check((await events()) === again, `[${name}] restart changed the shift`);
  check(errors.length === 0, `[${name}] script errors: ${errors.join(' | ')}`);
  await browser.close();
}

async function run(name, ctxOpts, touch) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...ctxOpts, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await seedRandom(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(FILE);
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT}/${name}-0-start.png` });

  // Level 1 is the default and starts empty.
  await page.click('#go');
  await page.evaluate(() => MD.game.ui.paused || document.getElementById('pause').click());
  const startActive = await page.evaluate(() => MD.game.ui.sim.active().length);
  check(startActive <= 1, `[${name}] level 1 should start with at most one train out, had ${startActive}`);

  // Map looks like its own area.
  const bg = await page.evaluate(() => [getComputedStyle(document.getElementById('map')).backgroundColor, getComputedStyle(document.body).backgroundColor]);
  check(bg[0] !== bg[1] && bg[0] !== 'rgba(0, 0, 0, 0)', `[${name}] map background ${bg[0]} not distinct from page ${bg[1]}`);
  if (touch) {
    const ta = await page.evaluate(() => getComputedStyle(document.getElementById('map')).touchAction);
    check(/pan-x pan-y|auto|manipulation/.test(ta), `[${name}] map blocks page scrolling (touch-action ${ta})`);
  }

  const moments = [30, 420, 1000, 1500, 1950, 2400];
  for (const [i, t] of moments.entries()) {
    await jumpTo(page, t);
    await compare(page, name + ' L1');
    await page.screenshot({ path: `${OUT}/${name}-1-L1-${String(i + 1)}-t${t}.png`, fullPage: true });
  }

  // Select a train by tapping it; the info panel must agree with the sim.
  const id = await page.evaluate(() => MD.game.ui.sim.active().find((t) => t.mode === 'run').id);
  await tapTrain(page, id, touch);
  const sel = await page.evaluate(() => [...MD.game.ui.selected]);
  check(sel.includes(id), `[${name}] tapping train ${id} did not select it (selected: ${sel})`);
  const info = await page.evaluate((id) => ({ text: document.getElementById('info').textContent, load: MD.game.ui.sim.trains[id - 1].riders.length, cap: MD.game.ui.sim.cfg.trains.capacity }), id);
  check(info.text.includes(`On board ${info.load} of ${info.cap}`), `[${name}] info panel "${info.text.slice(0, 80)}" disagrees with load ${info.load}`);
  // Estimate table appears and agrees with the sim's forecast.
  await page.evaluate(() => document.getElementById('pause').classList.contains('on') || true);
  await page.waitForTimeout(400);
  const est = await page.evaluate((id) => {
    const el = document.getElementById('est');
    const sim = MD.game.ui.sim, cmd = MD.CONFIG.commands[0];
    const f = sim.forecast(cmd.type, sim.planCommand(cmd, [id], MD.game.ui.amount))[0];
    const fmt = MD.util.fmt, g = (v) => (v === null ? '–' : fmt(v));
    const row = f && f.rows.find((r) => !r.skippedAfter);
    return { hidden: el.hidden, text: el.textContent, want: row ? g(row.aheadNow) + ' → ' + g(row.aheadAfter) : null };
  }, id);
  check(!est.hidden, `[${name}] estimate table hidden with a train selected`);
  check(est.want === null || est.text.includes(est.want), `[${name}] estimate table missing "${est.want}"`);
  // History table shows the sim's numbers for the current half hour.
  const hist = await page.evaluate(() => {
    const sim = MD.game.ui.sim, b = sim.history.bands[Math.min(sim.history.bands.length - 1, Math.floor(sim.t / sim.history.bandSeconds))];
    const cells = [...document.querySelectorAll('#hist tr')][2].querySelectorAll('td');
    return { shown: [...cells].slice(1).map((c) => c.textContent), want: [b.rows[1][0].on, b.rows[1][0].off, b.rows[1][1].on, b.rows[1][1].off].map(String) };
  });
  check(JSON.stringify(hist.shown) === JSON.stringify(hist.want), `[${name}] history row shows ${hist.shown}, sim has ${hist.want}`);
  const goalText = await page.evaluate(() => document.getElementById('goal').textContent);
  const tiers = await page.evaluate(() => MD.game.ui.sim.tiers.map(MD.util.fmt));
  check(tiers.every((t) => goalText.includes(t)), `[${name}] goal line "${goalText}" should list ${tiers}`);
  await page.screenshot({ path: `${OUT}/${name}-2-selected.png`, fullPage: true });

  // Tapping another train selects only that one (no piling up).
  const other = await page.evaluate((id) => MD.game.ui.sim.active().find((t) => t.id !== id && t.mode === 'run').id, id);
  await tapTrain(page, other, touch);
  const sel2 = await page.evaluate(() => [...MD.game.ui.selected]);
  check(sel2.length === 1 && sel2[0] === other, `[${name}] tapping train ${other} should select only it, got ${sel2}`);
  const why = await page.evaluate(() => document.querySelector('#info ul.why') && document.querySelector('#info ul.why').textContent);
  check(!!why && why.includes('riders on board'), `[${name}] info panel should explain the train's marks`);
  await tapTrain(page, id, touch);

  // Hold it and check the order reached the sim, and only that train.
  const snap = () => page.evaluate(() => MD.game.ui.sim.trains.map((t) => [t.pendingHold, t.holdTotal, t.skipLeft]));
  const before = await snap();
  await page.click('button[data-cmd="hold-same"]');
  const held = await page.evaluate((id) => { const t = MD.game.ui.sim.trains[id - 1]; return t.pendingHold + t.holdTotal; }, id);
  check(held === 30, `[${name}] hold did not reach train ${id} (got ${held})`);
  const after = await snap();
  after.forEach((v, i) => { if (i + 1 !== id) check(JSON.stringify(v) === JSON.stringify(before[i]), `[${name}] hold on train ${id} also changed train ${i + 1}`); });
  check(await page.evaluate(() => MD.game.ui.selected.size === 0), `[${name}] selection should clear after an order`);

  // Express: select one train, 2 stops, only it gets it.
  const ex = await page.evaluate(() => {
    const s = MD.game.ui.sim, ok = (t) => t.mode === 'run' && (t.s % 7) < 4 && !t.pendingHold && !t.holdTotal && s.t >= t.stuckUntil;
    while (!s.active().some(ok)) s.advance(1); // wait until some train can take the order
    return s.active().find(ok).id;
  });
  await page.waitForTimeout(100); // drawn where it is now
  await tapTrain(page, ex, touch);
  await page.click('button[data-skip="1"]');
  const before2 = await snap();
  await page.click('button[data-cmd="express"]');
  const after2 = await snap();
  check(after2[ex - 1][2] === 2, `[${name}] express on train ${ex} should skip 2, got ${after2[ex - 1][2]}`);
  after2.forEach((v, i) => { if (i + 1 !== ex) check(JSON.stringify(v) === JSON.stringify(before2[i]), `[${name}] express on train ${ex} also changed train ${i + 1}`); });
  await jumpTo(page, (await page.evaluate(() => MD.game.ui.sim.t)) + 1);
  const exTag = await page.evaluate((ex) => MD.game.renderer.hits.trains.find((h) => h.id === ex).tag, ex);
  check(/express: skip [12]/.test(exTag || ''), `[${name}] express train should show its tag, shows "${exTag}"`);
  await page.screenshot({ path: `${OUT}/${name}-2b-express.png`, fullPage: true });

  // Key overlay opens and closes.
  await page.click('#keyBtn');
  check(await page.evaluate(() => document.getElementById('key').classList.contains('show')), `[${name}] Key did not open`);
  await page.screenshot({ path: `${OUT}/${name}-2c-key.png` });
  await page.click('#keyClose');

  if (touch) {
    // Box select: a drag without the button selects nothing...
    const drag = async () => page.evaluate(() => {
      const c = document.getElementById('map'), r = c.getBoundingClientRect();
      const ev = (type, x, y) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: r.left + x * r.width, clientY: r.top + y * r.height, isPrimary: true }));
      ev('pointerdown', 0.02, 0.3); ev('pointermove', 0.5, 0.5); ev('pointermove', 0.98, 0.75); ev('pointerup', 0.98, 0.75);
      return [...MD.game.ui.selected];
    });
    await page.evaluate(() => MD.game.ui.selected.clear());
    const none = await drag();
    check(none.length === 0, `[${name}] touch drag selected trains without Box select: ${none}`);
    await page.click('#boxBtn');
    const ta = await page.evaluate(() => getComputedStyle(document.getElementById('map')).touchAction);
    check(ta === 'none', `[${name}] box mode should stop scrolling on the map (touch-action ${ta})`);
    await page.screenshot({ path: `${OUT}/${name}-3-boxmode.png`, fullPage: true });
    const some = await drag();
    check(some.length > 0, `[${name}] box select selected nothing`);
    const off = await page.evaluate(() => MD.game.ui.boxMode);
    check(off === false, `[${name}] box mode should switch off after one box`);
  }

  if (!touch) {
    // Mouse tooltip over a train explains its marks.
    const tid = await page.evaluate(() => MD.game.ui.sim.active()[0].id);
    const p = await page.evaluate((id) => { const h = MD.game.renderer.hits.trains.find((x) => x.id === id), r = document.getElementById('map').getBoundingClientRect(); const { W, H } = MD.game.renderer.L; return { x: r.left + h.x / W * r.width, y: r.top + h.y / H * r.height }; }, tid);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(100);
    const tip = await page.evaluate(() => !document.getElementById('tip').hidden && document.getElementById('tip').textContent);
    check(!!tip && tip.includes('Train'), `[${name}] no tooltip over a train`);
    await page.screenshot({ path: `${OUT}/${name}-2d-tooltip.png` });
    await page.mouse.move(1, 1);
  }

  // End of the shift: stars screen.
  await page.evaluate(() => { const s = MD.game.ui.sim; s.advance(s.cfg.shift.length - s.t - 0.5); document.getElementById('pause').click(); });
  await page.waitForFunction(() => MD.game.ui.ended, null, { timeout: 10000 });
  await page.screenshot({ path: `${OUT}/${name}-4-end.png` });

  // Level 1 with the yard in the middle: trains go out both ways.
  await page.click('#toMenu');
  await page.evaluate(() => { MD.game.newGame({ ...MD.LEVELS[0], yard: 3 }, false); MD.game.ui.paused || document.getElementById('pause').click(); });
  const yardInfo = await page.evaluate(() => { const s = MD.game.ui.sim; return { yard: s.yard, name: s.line.names[3], strip: document.getElementById('depot').textContent }; });
  check(yardInfo.yard === 3, `[${name}] level yard setting ignored (${yardInfo.yard})`);
  let strip = '';
  for (const [i, t] of [150, 520].entries()) {
    await jumpTo(page, t);
    await compare(page, name + ' yard');
    if (i === 0) strip = await page.evaluate(() => document.getElementById('depot').textContent);
    await page.screenshot({ path: `${OUT}/${name}-4b-yard-${i + 1}-t${t}.png`, fullPage: true });
  }
  check(strip.includes('Yard: ' + yardInfo.name) && strip.includes('east') && strip.includes('west'), `[${name}] yard strip should name the yard and both directions: ${strip}`);
  const dirs = await page.evaluate(() => { const s = MD.game.ui.sim; return [...new Set(s.active().map((t) => s.dirOf(t.s)))].length; });
  check(dirs === 2, `[${name}] middle yard should have trains out both ways by 8:40, had ${dirs} direction(s)`);

  // A busy level (with a breakdown) for crowded trains and platforms.
  await page.click('#menu');
  await page.click('button[data-lv="3"]');
  await page.click('#go');
  await page.evaluate(() => MD.game.ui.paused || document.getElementById('pause').click());
  for (const [i, t] of [600, 1150, 1500].entries()) {
    await jumpTo(page, t);
    await compare(page, name + ' L3');
    await page.screenshot({ path: `${OUT}/${name}-5-L3-${i + 1}-t${t}.png`, fullPage: true });
  }

  check(errors.length === 0, `[${name}] script errors: ${errors.join(' | ')}`);
  await browser.close();
}

/**
 * Rotate a phone mid-game: same game, same selection and orders, the map
 * just redraws the other way. Also checks the "line on the right" setting.
 */
async function rotation() {
  const name = 'rotate';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await seedRandom(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(FILE);
  await page.waitForTimeout(200);
  // setting on the start screen
  await page.click('#sideSet button[data-side="right"]');
  await page.click('button[data-lv="2"]');
  await page.screenshot({ path: `${OUT}/${name}-0-settings.png` });
  await page.click('#go');
  await page.evaluate(() => MD.game.ui.paused || document.getElementById('pause').click());
  await jumpTo(page, 700);
  await compare(page, name + ' portrait-right');
  const id = await page.evaluate(() => MD.game.ui.sim.active().find((t) => t.mode === 'run').id);
  await tapTrain(page, id, true);
  await page.click('#cmd button[data-cmd]'); // first order button: hold
  const before = await page.evaluate(() => { const { ui, renderer } = MD.game; return { t: ui.sim.t, sel: [...ui.selected], holds: ui.sim.trains.map((t) => t.pendingHold + t.holdTotal), paused: ui.paused, vertical: renderer.vertical, side: renderer.side }; });
  check(before.vertical && before.side === 'right', `[${name}] portrait should draw the vertical map on the right (${before.vertical}, ${before.side})`);
  check(before.holds.some((h) => h > 0), `[${name}] the hold order did not apply`);
  await page.screenshot({ path: `${OUT}/${name}-1-portrait-right.png`, fullPage: true });
  for (const [label, size, vert] of [['landscape', { width: 844, height: 390 }, false], ['portrait', { width: 390, height: 664 }, true]]) {
    await page.setViewportSize(size);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => { const { ui, renderer } = MD.game; return { t: ui.sim.t, sel: [...ui.selected], holds: ui.sim.trains.map((t) => t.pendingHold + t.holdTotal), paused: ui.paused, vertical: renderer.vertical, side: renderer.side }; });
    check(after.vertical === vert, `[${name}] ${label}: vertical map ${after.vertical}, want ${vert}`);
    check(after.t === before.t && after.paused === before.paused, `[${name}] ${label}: game moved on or unpaused when rotating`);
    check(JSON.stringify(after.sel) === JSON.stringify(before.sel), `[${name}] ${label}: selection lost (${after.sel} vs ${before.sel})`);
    check(JSON.stringify(after.holds) === JSON.stringify(before.holds), `[${name}] ${label}: holds changed when rotating`);
    await compare(page, `${name} ${label}`);
    await page.screenshot({ path: `${OUT}/${name}-2-${label}.png`, fullPage: true });
  }
  // tapping still selects in the rotated-back layout
  await page.evaluate(() => MD.game.ui.selected.clear());
  await tapTrain(page, id, true);
  const sel = await page.evaluate(() => [...MD.game.ui.selected]);
  check(sel.length === 1 && sel[0] === id, `[${name}] tap after rotating selected ${sel}, want ${id}`);
  // left is the default again once chosen
  await page.click('#menu');
  await page.click('#sideSet button[data-side="left"]');
  await page.click('#go');
  await page.evaluate(() => MD.game.ui.paused || document.getElementById('pause').click());
  await jumpTo(page, 400);
  await compare(page, name + ' portrait-left');
  check(errors.length === 0, `[${name}] script errors: ${errors.join(' | ')}`);
  await browser.close();
}

(async () => {
  // Each part has its own browser and shares nothing, so run them together.
  await Promise.all([
    rotation(),
    breakdown('news-iphone', devices['iPhone 13']),
    breakdown('news-desktop', { viewport: { width: 1280, height: 900 } }),
    run('iphone-portrait', devices['iPhone 13'], true),
    run('iphone-landscape', devices['iPhone 13 landscape'], true),
    run('desktop', { viewport: { width: 1280, height: 900 } }, false),
  ]);
  console.log(`${checks} checks, ${failures.length} failed. Screenshots in tests/screens/`);
  failures.slice(0, 40).forEach((f) => console.log('FAIL ' + f));
  process.exitCode = failures.length ? 1 : 0;
})();
