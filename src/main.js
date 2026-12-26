/*
 * main.js: the game shell. Owns the UI state (selection, speed, pause),
 * turns mouse and keyboard input into sim commands, runs the frame loop,
 * fills in the side panels and shows the start and end screens.
 *
 * Flow:
 *   start screen -> newGame(level, hard) -> loop() every animation frame
 *     -> advance the sim by (real seconds x speed) in fixed ticks
 *     -> renderer.draw() + panel updates
 *   when the shift ends -> end screen with stars vs the do-nothing run
 */
(function () {
  const { CONFIG, LEVELS, Sim, Renderer } = MD;
  const { fmt } = MD.util;
  const $ = (id) => document.getElementById(id);

  // ===================================================================
  // UI state
  // ===================================================================
  const ui = {
    sim: null,              // the running MD.Sim
    level: LEVELS[0],
    hard: false,
    boxMode: false,         // touch screens: next drag on the map draws a selection box
    baseline: null,         // metrics of the same level with no commands
    paused: true,
    speedIdx: CONFIG.ui.defaultSpeed,
    selected: new Set(),    // selected train ids
    focus: null,            // { type: 'train'|'station', id } shown in the info panel
    amount: CONFIG.holdAmount.start,
    skip: CONFIG.skipStops.start, // stations an express runs through
    histBand: null,         // history table: half hour shown (null = follow the clock)
    estCmdId: null,         // estimate table: which command to preview
    previewCmd: null,       // command whose per-train amounts are previewed on the map
    box: null,              // drag-select rectangle in map units
    radioSeen: 0,           // how many radio messages are already on screen
    ended: false,
    now: 0,                 // performance.now() of the current frame (animations)
  };
  const renderer = new Renderer($('map'));

  // Phones held upright get the vertical map (same rule as the CSS).
  const portraitQuery = matchMedia('(max-width: 700px) and (orientation: portrait)');

  // Player settings, kept between visits when the browser allows it.
  //   side: which side the line runs down on the vertical map
  const settings = { side: 'left' };
  try { Object.assign(settings, JSON.parse(localStorage.getItem('minidispatch.settings') || '{}')); } catch (_) { /* storage blocked: defaults */ }
  function saveSettings() {
    try { localStorage.setItem('minidispatch.settings', JSON.stringify(settings)); } catch (_) { /* storage blocked: this visit only */ }
  }
  function showSettings() {
    document.querySelectorAll('#sideSet button').forEach((b) => b.classList.toggle('on', b.dataset.side === settings.side));
  }
  document.querySelectorAll('#sideSet button').forEach((b) => {
    b.onclick = () => { settings.side = b.dataset.side; saveSettings(); showSettings(); };
  });
  showSettings();

  // ===================================================================
  // Starting, restarting and ending a game
  // ===================================================================

  /** A new shift number: decides the yard and what goes wrong (src/shift.js). */
  const newShift = () => 1 + Math.floor(Math.random() * 99999);

  /** Start a shift. Pass a shift number to play that exact shift again. */
  function newGame(level, hard, shift = newShift()) {
    // Remember earlier tries at the same shift, to compare at the end.
    if (!ui.baseline || ui.level !== level || ui.sim.shift !== shift) ui.lastTry = null;
    ui.level = level;
    ui.hard = hard;
    ui.sim = new Sim(CONFIG, level, { hard, shift });
    // The baseline is the exact same shift (same yard, same trouble), played
    // with no commands. It is cheap (well under a second) because the sim
    // has no drawing.
    ui.baseline = Sim.runDoNothing(CONFIG, level, { shift });
    ui.selected.clear();
    ui.focus = null;
    ui.histBand = null;
    ui.radioSeen = 0;
    ui.ended = false;
    $('news').hidden = true;
    $('radio').innerHTML = '';
    $('title').textContent = 'Level ' + level.id + ': ' + level.name + (hard ? ' (hard)' : '');
    lastHistKey = '';
    $('start').classList.remove('show');
    $('end').classList.remove('show');
    setPaused(false);
    buildCommandBar();
    renderInfo();
  }

  /** Stars and the comparison table, shown when the shift is over. */
  function endGame() {
    ui.ended = true;
    setPaused(true);
    const you = ui.sim.metrics(), base = ui.baseline;
    // Stars come from the headway goal: the longest gap of the shift.
    $('stars').innerHTML = starsHtml(you.stars);
    const row = (label, a, b) => '<div>' + label + '</div><div><b>' + a + '</b></div><div>' + b + '</div>';
    const pct = (x) => Math.round(x * 100) + '%';
    $('cmp').innerHTML =
      '<div class="h"></div><div class="h">You</div><div class="h">Doing nothing</div>' +
      row('Longest gap between trains', fmt(you.worstHeadway), fmt(base.worstHeadway)) +
      row('Stars', starsText(you.stars), starsText(base.stars)) +
      row('Gaps under ' + fmt(you.goal), pct(you.keptShare), pct(base.keptShare)) +
      row('Average wait', fmt(you.avgWait), fmt(base.avgWait)) +
      row('Rider minutes waiting', Math.round(you.waitMin), Math.round(base.waitMin)) +
      row('Rider minutes on board', Math.round(you.rideMin), Math.round(base.rideMin));
    const t = you.tiers;
    const next = you.stars < 3 ? 'For ' + starsText(you.stars + 1) + ' keep every gap under ' + fmt(t[you.stars]) + '.' : 'Every gap stayed under the goal.';
    const was = ui.lastTry;
    $('endNote').textContent = 'Your longest gap was ' + fmt(you.worstHeadway) + '. ' + next +
      (was ? ' Last try at this shift: longest gap ' + fmt(was.worstHeadway) + ', stars: ' + starsText(was.stars) + ', average wait ' + fmt(was.avgWait) + '.' : '');
    ui.lastTry = you;
    // What this shift had in store, now that it can't spoil anything.
    const sim = ui.sim;
    $('happened').innerHTML = sim.log.filter((e) => e.type === 'incident' || e.type === 'surge').map((e) => {
      const at = '<b>' + clock(e.t).slice(0, 5) + '</b> ';
      if (e.type === 'surge') return '<li>' + at + 'Extra riders at ' + esc(sim.line.names[e.station]) + ' for ' + fmt(e.duration) + '.</li>';
      const i = sim.incidents.find((x) => x.train === e.train && Math.abs(x.start - e.t) < 1);
      return '<li>' + at + 'Train ' + i.train + ' stopped ' + esc(i.where) + ' for ' + fmt(e.duration) + '. ' + esc(i.cause) +
        (i.usual ? ', usually ' + range(i.usual) : '') + '.</li>';
    }).join('');
    $('shiftNo').textContent = 'Shift number ' + sim.shift + '. Replay it to try other orders on the same trouble.';
    $('end').classList.add('show');
  }

  const range = (r) => fmt(r[0]) + ' to ' + fmt(r[1]);
  const starsText = (n) => (n ? '★'.repeat(n) : 'none');
  const starsHtml = (n) => [0, 1, 2].map((i) => (i < n ? '★' : '<span class="off">★</span>')).join('');

  function showMenu() {
    setPaused(true);
    $('end').classList.remove('show');
    $('start').classList.add('show');
  }

  // ===================================================================
  // Frame loop
  // ===================================================================

  let last = performance.now();
  function loop(now) {
    const realDt = Math.min(0.1, (now - last) / 1000); // clamp so a background tab doesn't jump minutes
    last = now;
    ui.now = now;
    const sim = ui.sim;
    if (sim && !ui.paused && !ui.ended) {
      let budget = realDt * CONFIG.ui.speeds[ui.speedIdx];
      // Never run past the end of the shift.
      budget = Math.min(budget, sim.cfg.shift.length - sim.t);
      const before = sim.radio.length;
      sim.advance(budget);
      // Auto-pause when an incident is reported so the player can react.
      // and again when its cause is known, because that changes the decision.
      const fresh = sim.radio.slice(before);
      if ((CONFIG.ui.autoPauseOnIncident && fresh.some((m) => m.kind === 'bad')) ||
          (CONFIG.ui.autoPauseOnCause && fresh.some((m) => m.kind === 'news'))) setPaused(true);
      if (sim.done) endGame();
    }
    if (sim) {
      ui.preview = previewPlan();
      // Layout follows the screen every frame, so rotating the phone just
      // redraws the same game the other way round. Nothing in the game
      // state depends on the layout.
      const vertical = portraitQuery.matches;
      if (vertical !== renderer.vertical) { renderer.vertical = vertical; document.documentElement.classList.toggle('vmap', vertical); }
      renderer.side = settings.side;
      renderer.draw(sim, ui);
      updateKpis();
      updateRadio();
      if (Math.floor(now / 250) !== Math.floor((now - realDt * 1000) / 250)) renderInfo(); // 4x a second is plenty
    }
    requestAnimationFrame(loop);
  }

  // ===================================================================
  // Header numbers and panels
  // ===================================================================

  /** Wall-clock time for game time t (the level may start at another hour). */
  function clock(t) {
    const s = Math.round(ui.sim.cfg.shift.clockStart + t);
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((v) => String(v).padStart(2, '0')).join(':');
  }

  function updateKpis() {
    const sim = ui.sim, m = sim.metrics();
    const ord = sim.order();
    $('kClock').textContent = clock(sim.t);
    $('kLeft').textContent = fmt(sim.cfg.shift.length - sim.t);
    $('kWait').textContent = fmt(m.avgWait);
    // A gap only means something once two trains are out.
    // Goal: longest gap between trains so far, and the stars it still allows.
    $('kGap').innerHTML = fmt(m.worstHeadway) + ' <span class="kstars">' + starsHtml(m.stars) + '</span>';
    $('goal').innerHTML = 'Goal: keep every gap between trains under <b>' + fmt(m.tiers[2]) + '</b> for ★★★ (' + fmt(m.tiers[1]) + ' ★★, ' + fmt(m.tiers[0]) + ' ★). ' +
      'A breakdown raises these limits while it lasts.';
    renderHistory();
    renderEstimate();
    $('kRiders').textContent = ui.hard ? '?' : m.onPlatforms; // same riders as the dots on the map
    updateDepot();
    updateNews();
    // Self-check status (see Sim.validate). Should always say OK.
    const chk = $('checks');
    chk.textContent = sim.problems.length ? 'Self-check: ' + sim.problems.length + ' problem(s), see console' : 'Self-check: OK';
    chk.classList.toggle('bad', sim.problems.length > 0);
  }

  // -------------------------------------------------------------------
  // History table: typical riders per train (made up, see sim buildHistory)
  // -------------------------------------------------------------------
  let lastHistKey = '';
  function renderHistory() {
    const sim = ui.sim, h = sim.history;
    const now = Math.max(0, Math.min(h.bands.length - 1, Math.floor(sim.t / h.bandSeconds)));
    const b = ui.histBand === null ? now : Math.max(0, Math.min(h.bands.length - 1, ui.histBand));
    const key = sim.level.id + ':' + b + ':' + now + ':' + sim.hard;
    if (key === lastHistKey) return; // only rebuild when something changed
    lastHistKey = key;
    const band = h.bands[b];
    $('histTitle').textContent = 'Typical riders per train, ' + clock(band.start).slice(0, 5) + '–' + clock(band.end).slice(0, 5) + (b === now ? ' (now)' : '');
    const max = Math.max(1, ...band.rows.flat().map((c) => c.on));
    const cell = (c, served) => served ? '<td class="' + (c.on >= max * 0.6 ? 'busy' : '') + '">' + c.on + '</td><td>' + c.off + '</td>' : '<td class="muted">–</td><td>' + c.off + '</td>';
    const N = sim.line.N;
    $('hist').innerHTML = '<table><tr><th>Station</th><th>East on</th><th>East off</th><th>West on</th><th>West off</th></tr>' +
      band.rows.map((r, k) => '<tr><td>' + esc(sim.line.names[k]) + '</td>' + cell(r[0], k !== N - 1) + cell(r[1], k !== 0) + '</tr>').join('') +
      '</table><p class="muted" style="font-size:12px;margin:6px 0 0">Average of the last ' + h.days + ' weekdays for a train on time (made-up history, tunable in config). ' +
      'A late train finds more riders waiting; an early one, fewer. Bold = busiest.</p>';
  }
  $('histPrev').onclick = () => { const n = Math.floor(ui.sim.t / ui.sim.history.bandSeconds); ui.histBand = (ui.histBand === null ? n : ui.histBand) - 1; lastHistKey = ''; renderHistory(); };
  $('histNext').onclick = () => { const n = Math.floor(ui.sim.t / ui.sim.history.bandSeconds); ui.histBand = (ui.histBand === null ? n : ui.histBand) + 1; lastHistKey = ''; renderHistory(); };

  // -------------------------------------------------------------------
  // Estimate: what the order you're about to give does to the gaps
  // -------------------------------------------------------------------
  let lastEst = 0;
  function renderEstimate(force) {
    const el = $('est'), sim = ui.sim;
    if (!ui.selected.size || ui.ended) { el.hidden = true; el.dataset.html = ''; return; }
    if (!force && performance.now() - lastEst < 250) return; // 4x a second is plenty
    lastEst = performance.now();
    el.hidden = false;
    const choices = CONFIG.commands.filter((c) => c.type === 'hold' || c.type === 'express');
    const cmd = (ui.previewCmd && choices.includes(ui.previewCmd) && ui.previewCmd) || choices.find((c) => c.id === ui.estCmdId) || choices[0];
    const plan = sim.planCommand(cmd, [...ui.selected], paramFor(cmd));
    const f = sim.forecast(cmd.type, plan);
    const goal = sim.goal;
    const g = (v) => (v === null || v === undefined ? '–' : fmt(v));
    const cell = (now, after, skipped) => {
      if (skipped) return '<td class="muted">skipped</td>';
      const cls = after !== null && after > goal ? 'bad' : now !== null && after !== null && now > goal && after <= goal ? 'good' : '';
      return '<td class="' + cls + '">' + g(now) + ' → ' + g(after) + '</td>';
    };
    const label = (p) => (cmd.type === 'express' ? 'skip ' + p.amount : '+' + fmt(p.amount));
    let html = '<h2>Estimated effect on the gaps</h2><div class="seg">' + choices.map((c) =>
      '<button data-est="' + c.id + '" class="' + (c === cmd ? 'on' : '') + '">' + c.label + '</button>').join('') + '</div>';
    if (!f.length) html += '<p class="muted">Needs at least two trains on the line.</p>';
    for (const t of f.slice(0, 3)) {
      const p = plan.find((q) => q.train === t.train);
      html += '<p style="margin:8px 0 4px"><b>Train ' + t.train + '</b> ' + label(p) + ' <span class="muted">· train ahead: ' + t.ahead + ' · behind: ' + t.behind + '</span></p>' +
        '<div class="scroll"><table><tr><th>Stop</th><th>Usually on/off</th><th>Gap ahead</th><th>Gap behind</th></tr>' +
        t.rows.map((r) => '<tr><td>' + esc(r.name) + ' ' + (r.dir === 0 ? '→' : '←') + (r.current ? ' <span class="muted">(here)</span>' : '') + '</td><td>' + r.typicalOn + ' / ' + r.typicalOff + '</td>' +
          cell(r.aheadNow, r.aheadAfter, r.skippedAfter) + cell(r.behindNow, r.behindAfter, false) + '</tr>').join('') + '</table></div>';
    }
    if (f.length > 3) html += '<p class="muted">…and ' + (f.length - 3) + ' more trains.</p>';
    html += '<p class="note">Each gap reads "now → after this order". Gap = time between two trains leaving that stop. Red: over the ' + fmt(goal) + ' goal. Green: brought back under it. ' +
      'Estimated from history and the platforms you can see; breakdowns and signals can change it.</p>';
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }
  $('est').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-est]');
    if (b) { ui.estCmdId = b.dataset.est; renderEstimate(true); }
  });

  /** "Depot" strip: trains not yet out, with their departure times. */
  function updateDepot() {
    const sim = ui.sim, el = $('depot');
    const waiting = sim.trains.filter((tr) => tr.mode === 'depot').sort((a, b) => a.depAt - b.depAt);
    el.hidden = !waiting.length;
    if (!waiting.length) return;
    const both = sim.yard > 0 && sim.yard < sim.line.N - 1; // middle yard: say which way each goes
    const html = '<b>Yard: ' + sim.line.names[sim.yard] + '</b> ' + waiting.map((tr) => '<span class="chip">Train ' + tr.id + ' <span class="muted">leaves ' +
      clock(tr.depAt).slice(0, 5) + (both ? (sim.dirOf(tr.entryS) === 0 ? ' east →' : ' ← west') : '') + '</span></span>').join('');
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  /**
   * Breakdown strip above the map: what the player knows about the current
   * (or last) breakdown. One row per possible cause on a shared time scale:
   * the band is how long that cause usually takes, the line is how long the
   * train has been stopped. Before the cause is known every row is live;
   * afterwards the others fade. It never shows how long the stop will
   * really last. The number of rows stays the same so the map doesn't jump.
   */
  function updateNews() {
    const sim = ui.sim, el = $('news');
    const inc = [...sim.incidents].reverse().find((i) => i.end === null) || sim.incidents[sim.incidents.length - 1];
    el.hidden = !inc;
    if (!inc) return;
    const over = inc.end !== null, gone = (over ? inc.end : sim.t) - inc.start;
    const list = sim.causesOf(inc), all = list.reduce((a, c) => a + c.weight, 0);
    const scale = Math.max(gone, inc.estimated ? inc.estimate : 0, ...list.map((c) => c.usual[1])) * 1.05;
    const pos = (v) => (Math.min(1, v / scale) * 100).toFixed(1) + '%';
    const head = over ? 'Train ' + inc.train + ' is moving again after ' + fmt(gone) + (inc.revealed ? '.' : '. Cause never reported.')
      : 'Train ' + inc.train + ' stopped ' + fmt(gone) + ' ago: ' + (inc.revealed ? inc.cause.toLowerCase() + '.' : 'cause unknown.');
    const left = inc.start + inc.estimate - sim.t;
    const note = over ? '' : inc.estimated ? (left > 7 ? 'Driver expects about ' + fmt(Math.round(left / 15) * 15) + ' more.' : 'Should move any moment.')
      : inc.revealed ? 'Bar: usual time, not a promise. Estimate soon.'
      : 'Act now, or wait for the radio to name the cause?';
    const html = '<p><b>' + esc(head) + '</b> <span class="muted">' + note + '</span></p>' + list.map((c) =>
      '<div class="cause' + (inc.revealed && c.label !== inc.cause ? ' out' : '') + '"><span>' + esc(c.label) + '</span><span class="muted">' +
      (inc.revealed ? '' : Math.round((c.weight / all) * 100) + '%') + '</span><div class="track"><i style="left:' + pos(c.usual[0]) + ';right:calc(100% - ' + pos(c.usual[1]) + ')"></i>' +
      '<u style="left:' + pos(gone) + '"></u></div><span class="t">' + fmt(c.usual[0]) + '–' + fmt(c.usual[1]) + '</span></div>').join('');
    el.classList.toggle('over', over);
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  /** Append any new radio messages (newest on top). */
  function updateRadio() {
    const sim = ui.sim, list = $('radio');
    while (ui.radioSeen < sim.radio.length) {
      const m = sim.radio[ui.radioSeen++];
      const li = document.createElement('li');
      li.className = m.kind;
      li.innerHTML = '<time>' + clock(m.t).slice(0, 5) + '</time>';
      li.appendChild(document.createTextNode(m.msg));
      list.prepend(li);
    }
  }

  /** Info panel: details and recent dwells for the focused train or station. */
  function renderInfo() {
    const sim = ui.sim, el = $('info');
    if (!sim || !ui.focus) {
      $('infoTitle').textContent = 'Info';
      el.innerHTML = '<p class="muted">Tap a train or a station to see its recent dwells.</p>';
      return;
    }
    const names = sim.line.names;
    const dwellRows = (hist, showTrain) =>
      hist.length
        ? '<table><tr><th>Left at</th><th>' + (showTrain ? 'Train' : 'Station') + '</th><th>Off</th><th>On</th><th>Dwell</th><th>Held</th></tr>' +
          hist.map((d) => '<tr><td>' + clock(d.t).slice(0, 5) + '</td><td>' + (showTrain ? d.train : names[d.station]) +
            '</td><td>' + d.off + '</td><td>' + d.on + '</td><td>' + fmt(d.dwell) + '</td><td>' + (d.held ? fmt(d.held) : '') + '</td></tr>').join('') + '</table>'
        : '<p class="muted">No departures yet.</p>';

    if (ui.focus.type === 'train') {
      const tr = sim.trains[ui.focus.id - 1];
      const late = sim.lateness(tr);
      const dir = sim.dirOf(tr.s) === 0 ? 'eastbound' : 'westbound';
      $('infoTitle').textContent = 'Train ' + tr.id;
      if (tr.mode === 'depot') {
        el.innerHTML = '<p>In the yard. Leaves ' + names[sim.stationOf(tr.entryS)] + ' ' + (sim.dirOf(tr.entryS) === 0 ? 'eastbound' : 'westbound') + ' at ' + clock(tr.depAt).slice(0, 5) + '.</p>';
        return;
      }
      const where = tr.mode === 'run' ? 'running ' + sim.describeWhere(tr).replace('at ', 'near ') : (tr.mode === 'layover' ? (sim.atTerminal(tr) ? 'turning around at ' : 'starting service at ') : 'at ') + names[sim.stationOf(tr.stopP)];
      el.innerHTML =
        '<p>' + dir + ', ' + where + '.<br>' +
        'On board <b>' + tr.riders.length + '</b> of ' + sim.cfg.trains.capacity + '. ' +
        (Math.abs(late) < 15 ? 'On time.' : late > 0 ? '<b>' + fmt(late) + '</b> late.' : fmt(-late) + ' early.') +
        (tr.mode !== 'run' ? '<br>This stop so far: ' + tr.stopAlight + ' off, ' + tr.stopBoard + ' on' + (tr.toAlight.length ? ', ' + tr.toAlight.length + ' still getting off' : '') + '.' : '') + '</p>' +
        '<ul class="why">' + explainTrain(sim, tr).map((x) => '<li>' + x + '</li>').join('') + '</ul>' +
        dwellRows(tr.dwellHist, false);
    } else {
      const st = sim.stations[ui.focus.id];
      const view = renderer.platformView(sim, st);
      $('infoTitle').textContent = st.name;
      let crowd;
      if (!view.counts) crowd = st.asking ? 'Waiting for staff to report.' : 'Crowding unknown. Tap the station again to ask staff.';
      else crowd = (sim.hard && !st.camera ? 'Staff report from ' + fmt(sim.t - st.report.t) + ' ago: about ' : 'Waiting: ') +
        '<b>' + view.counts[0] + '</b> eastbound, <b>' + view.counts[1] + '</b> westbound.' + (st.camera && sim.hard ? ' (camera)' : '');
      el.innerHTML = '<p>' + crowd + '</p>' + dwellRows(st.dwellHist, true);
    }
  }

  /**
   * What the marks on a train mean right now, in plain words. Shown in the
   * info panel (tap a train) and as a tooltip when a mouse points at it.
   */
  function explainTrain(sim, tr) {
    const out = [], c = sim.cfg, late = sim.lateness(tr);
    const ahead = sim.order().length > 1 ? sim.leader(tr) : null;
    out.push('The number in the white disc is the train; the big number is riders on board. The white bar along the bottom shows how full it is (' + tr.riders.length + ' of ' + c.trains.capacity + ').');
    if (sim.t < tr.stuckUntil) out.push(tr.incident && tr.incident.revealed ? 'Grey and pulsing: broken down (' + tr.incident.cause.toLowerCase() + '). The red tag is ' + (tr.incident.estimated ? 'the driver\'s estimate of the time left.' : 'how long it has been stopped.') : 'Grey with a "?": stopped, cause not known yet. The radio will report it.');
    if (Math.abs(late) >= c.ui.lateWarn && sim.t >= tr.stuckUntil) out.push('Amber outline: ' + fmt(Math.abs(late)) + (late > 0 ? ' late' : ' early') + ' against the timetable. The dashed box on the line is where it should be now.');
    if (tr.pendingHold > 0) out.push('Blue "hold" tag: will wait ' + fmt(tr.pendingHold) + ' extra at its next station.');
    if (tr.mode !== 'run' && tr.holdTotal > 0) out.push('Blue ring and "held" tag: kept at the platform by your hold; the ring empties as it runs out.');
    if (tr.skipLeft > 0) out.push('Purple "express" tag: will run through the next ' + tr.skipLeft + ' station' + (tr.skipLeft === 1 ? '' : 's') + ' without stopping.');
    if (tr.mode === 'run' && tr.atSignal) out.push('Red "signal" tag: stopped on the track because train ' + (ahead ? ahead.id : '?') + ' ahead is too close. It moves again when that train does.');
    if (tr.mode === 'dwell' && !tr.holdTotal) out.push('Grey tag: how long the doors have been open. Every rider getting on or off adds time, more on a full train or a packed platform.');
    if (tr.mode === 'layover') out.push('"dep" tag: time until it leaves on its next scheduled trip.');
    if (ui.selected.has(tr.id)) out.push('Blue dashed outline: selected. Orders go to selected trains only.');
    return out;
  }

  // ===================================================================
  // Command bar
  // ===================================================================

  /**
   * Rebuild the command bar from CONFIG.commands for the current selection.
   * Layout:  [Train 3 ×] [Train 5 ×]
   *          Hold  [−] 0:30 [+]  [Hold] [Cascade hold]
   *          Express [−] 1 stop [+]  [Express]
   *          [Release] [Clear]
   * Each command button carries its config `hint` as a tooltip, and the
   * same hint is shown under the bar while you press or hover a button.
   */
  function buildCommandBar() {
    const bar = $('cmd');
    const touch = document.documentElement.classList.contains('touch');
    if (!ui.selected.size) {
      bar.classList.remove('active');
      bar.innerHTML = '<span class="hint">Tap a train to select it. ' +
        (touch ? 'To select several, press Box select and drag over them.' : 'Shift-click to add more, or drag a box around several.') + '</span>';
      return;
    }
    const ids = [...ui.selected].sort((a, b) => a - b);
    const btn = (c) => '<button class="go" data-cmd="' + c.id + '" title="' + esc(c.hint || '') + '">' + c.label + '<kbd>' + c.key + '</kbd></button>';
    const of = (type) => CONFIG.commands.filter((c) => c.type === type);
    const stops = (n) => n + ' stop' + (n === 1 ? '' : 's');
    bar.classList.add('active');
    bar.innerHTML =
      '<div class="row">' + ids.map((id) => '<button class="chip sel" data-drop="' + id + '" title="Remove from selection">Train ' + id + ' ×</button>').join('') +
      '<span class="muted">' + (ids.length === 1 ? 'Only this train gets the order.' : 'Only these ' + ids.length + ' trains get the order.') + '</span></div>' +
      (of('hold').length ? '<div class="row"><span class="lbl">Hold for</span><button data-amt="-1" aria-label="Shorter">−</button><span id="amt">' + fmt(ui.amount) +
        '</span><button data-amt="1" aria-label="Longer">+</button>' + of('hold').map(btn).join('') + '</div>' : '') +
      (of('express').length ? '<div class="row"><span class="lbl">Skip</span><button data-skip="-1" aria-label="Fewer stops">−</button><span id="skip">' + stops(ui.skip) +
        '</span><button data-skip="1" aria-label="More stops">+</button>' + of('express').map(btn).join('') + '</div>' : '') +
      '<div class="row">' + of('release').map(btn).join('') + '<button data-clear="1">Clear <kbd>esc</kbd></button></div>' +
      '<div class="row hint" id="cmdHint"></div>';
  }

  /** Escape text for use inside HTML attributes and content. */
  const esc = (t) => String(t).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  $('cmd').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.amt) changeAmount(+b.dataset.amt);
    else if (b.dataset.skip) changeSkip(+b.dataset.skip);
    else if (b.dataset.drop) { ui.selected.delete(+b.dataset.drop); ui.previewCmd = null; buildCommandBar(); }
    else if (b.dataset.clear) clearSelection();
    else if (b.dataset.cmd) runCommand(CONFIG.commands.find((c) => c.id === b.dataset.cmd));
  });
  // Pointing at (or pressing) a command button previews what each selected
  // train would get, on the map, and shows the command's hint.
  $('cmd').addEventListener('pointerover', (e) => {
    const b = e.target.closest('button[data-cmd]');
    ui.previewCmd = b ? CONFIG.commands.find((c) => c.id === b.dataset.cmd) : null;
    const h = $('cmdHint');
    if (h) h.textContent = ui.previewCmd ? ui.previewCmd.hint || '' : '';
  });
  $('cmd').addEventListener('pointerleave', () => { ui.previewCmd = null; const h = $('cmdHint'); if (h) h.textContent = ''; });

  function changeAmount(dir) {
    const h = CONFIG.holdAmount;
    ui.amount = Math.max(h.min, Math.min(h.max, ui.amount + dir * h.step));
    const a = $('amt');
    if (a) a.textContent = fmt(ui.amount);
    renderEstimate(true);
  }

  function changeSkip(dir) {
    const k = CONFIG.skipStops;
    ui.skip = Math.max(k.min, Math.min(k.max, ui.skip + dir));
    const a = $('skip');
    if (a) a.textContent = ui.skip + ' stop' + (ui.skip === 1 ? '' : 's');
    renderEstimate(true);
  }

  /** The number a command uses: seconds for a hold, stations for an express. */
  const paramFor = (cmd) => (cmd.type === 'express' ? ui.skip : ui.amount);

  function runCommand(cmd) {
    if (!cmd || !ui.selected.size || ui.ended) return;
    ui.sim.applyCommand(cmd, [...ui.selected], paramFor(cmd));
    clearSelection();
  }

  /** Map of trainId -> preview label for the command being pointed at, or null. */
  function previewPlan() {
    const cmd = ui.previewCmd;
    if (!cmd || !ui.selected.size || (cmd.type !== 'hold' && cmd.type !== 'express')) return null;
    return new Map(ui.sim.planCommand(cmd, [...ui.selected], paramFor(cmd))
      .map((p) => [p.train, cmd.type === 'express' ? 'skip ' + p.amount : '+' + fmt(p.amount)]));
  }

  function clearSelection() {
    ui.selected.clear();
    ui.previewCmd = null;
    buildCommandBar();
  }

  // ===================================================================
  // Map input: tap trains, drag a box, tap stations
  // ===================================================================

  let drag = null; // { x0, y0, moved, add }
  const canvas = $('map');

  /**
   * Nearest train to a tap. Fingers are blunt, so on touch screens the hit
   * area grows (in map units, which shrink with the screen) and we pick the
   * closest train rather than the first one found.
   */
  function hitTrain(p, touch) {
    const pad = touch ? 1.6 : 1;
    let best = null, bestD = Infinity;
    for (const h of renderer.hits.trains) {
      const dx = Math.abs(p.x - h.x), dy = Math.abs(p.y - h.y);
      if (dx > (h.w / 2) * pad || dy > (h.h / 2) * pad) continue;
      const d = dx + dy * 1.5;
      if (d < bestD) { bestD = d; best = h; }
    }
    return best;
  }
  function hitStation(p) {
    // The ring itself, or the station's name, dots and labels column.
    return renderer.hits.stations.find((h) => Math.hypot(p.x - h.x, p.y - h.y) <= h.r ||
      h.areas.some((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h));
  }

  // On touch screens the map scrolls with the page like anything else, and
  // a drag only draws a selection box after you switch on "Box select".
  // With a mouse, dragging always draws a box.
  canvas.addEventListener('pointerdown', (e) => {
    if (!ui.sim) return;
    const touch = e.pointerType !== 'mouse';
    if (!touch || ui.boxMode) { try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* pointer already gone */ } }
    const p = renderer.toMap(e);
    drag = { x0: p.x, y0: p.y, moved: false, add: e.shiftKey || e.metaKey || e.ctrlKey || (touch && ui.boxMode), touch, box: !touch || ui.boxMode };
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!drag) {
      // Pointer cursor over things you can tap, and a tooltip that says
      // what the marks on the train or station mean (mouse only; on touch
      // screens the same text is in the info panel after a tap).
      const p = renderer.toMap(e);
      const tr = hitTrain(p), st = tr ? null : hitStation(p);
      canvas.style.cursor = tr || st ? 'pointer' : 'crosshair';
      if (e.pointerType === 'mouse') showTip(e, tr ? '<b>Train ' + tr.id + '</b><br>' + explainTrain(ui.sim, ui.sim.trains[tr.id - 1]).join('<br>') : st ? explainStation(ui.sim, ui.sim.stations[st.id]) : '');
      return;
    }
    const p = renderer.toMap(e);
    if (Math.hypot(p.x - drag.x0, p.y - drag.y0) > 6) drag.moved = true;
    if (drag.moved && drag.box) ui.box = { x: Math.min(drag.x0, p.x), y: Math.min(drag.y0, p.y), w: Math.abs(p.x - drag.x0), h: Math.abs(p.y - drag.y0) };
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const p = renderer.toMap(e);
    if (drag.moved && ui.box) {
      // Box select: every train inside the box.
      const b = ui.box;
      if (!drag.add) ui.selected.clear();
      for (const h of renderer.hits.trains) {
        if (h.x >= b.x && h.x <= b.x + b.w && h.y >= b.y && h.y <= b.y + b.h) ui.selected.add(h.id);
      }
      buildCommandBar();
      if (drag.touch) setBoxMode(false); // one box per press of the button
    } else if (!drag.moved) {
      onTap(p, drag.touch, drag.add && !drag.touch);
    }
    ui.box = null;
    drag = null;
  });

  // The browser took the gesture over (e.g. the map scrolled sideways on a
  // phone): forget the drag.
  canvas.addEventListener('pointercancel', () => { ui.box = null; drag = null; });

  canvas.addEventListener('pointerleave', () => showTip(null, ''));

  // Rotating the phone mid-drag would leave a half-drawn box in the old
  // layout's coordinates: drop it. The game itself carries on untouched.
  addEventListener('resize', () => { ui.box = null; drag = null; showTip(null, ''); });

  /** Mouse tooltip next to the pointer; empty html hides it. */
  function showTip(e, html) {
    const tip = $('tip');
    if (!html) { tip.hidden = true; return; }
    tip.innerHTML = html;
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(innerWidth - w - 8, e.clientX + 14) + 'px';
    tip.style.top = (e.clientY + 18 + h > innerHeight ? e.clientY - h - 12 : e.clientY + 18) + 'px';
  }

  /** What a station's marks mean, for the tooltip. */
  function explainStation(sim, st) {
    const v = renderer.platformView(sim, st);
    let t = '<b>' + esc(st.name) + '</b><br>';
    const where = renderer.vertical ? '"↓" row eastbound (down the map), "↑" row westbound' : 'eastbound above the line, westbound below';
    if (v.counts) t += 'Dots: riders waiting (one dot = ' + sim.cfg.ui.dotsPerRider + '), ' + where + '. Red dots: more than half a train is waiting.';
    else t += 'Crowding hidden (hard mode). Tap to ask staff; they answer after a delay with a rough count.';
    return t + '<br>Tap for recent dwells.';
  }

  /** A tap (not a drag) on the map. */
  function onTap(p, touch, add) {
    const tr = hitTrain(p, touch);
    if (tr) {
      // A tap selects just this train (tap it again to drop it). Shift- or
      // Ctrl-click adds or removes it without touching the others. Several
      // trains at once: drag a box (Box select on touch screens).
      if (add) ui.selected.has(tr.id) ? ui.selected.delete(tr.id) : ui.selected.add(tr.id);
      else if (ui.selected.size === 1 && ui.selected.has(tr.id)) ui.selected.clear();
      else { ui.selected.clear(); ui.selected.add(tr.id); }
      ui.previewCmd = null;
      ui.focus = { type: 'train', id: tr.id };
      buildCommandBar();
      renderInfo();
      return;
    }
    const st = hitStation(p);
    if (st) {
      const station = ui.sim.stations[st.id];
      // Hard mode: tapping a station without a camera asks staff. Tapping
      // again while a question is out does nothing extra.
      if (ui.hard && !station.camera && ui.focus && ui.focus.type === 'station' && ui.focus.id === st.id) ui.sim.askStaff(st.id);
      else if (ui.hard && !station.camera && !station.report && !station.asking) ui.sim.askStaff(st.id);
      ui.focus = { type: 'station', id: st.id };
      renderInfo();
      return;
    }
    clearSelection(); // tap on empty map
  }

  /** Touch screens: toggle whether dragging on the map draws a box. */
  function setBoxMode(on) {
    ui.boxMode = on;
    canvas.classList.toggle('boxing', on);
    $('boxBtn').classList.toggle('on', on);
    $('boxBtn').textContent = on ? 'Drag on the map…' : 'Box select';
  }
  $('boxBtn').onclick = () => setBoxMode(!ui.boxMode);

  // ===================================================================
  // Keyboard
  // ===================================================================

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input')) return;
    if (e.code === 'Space') { e.preventDefault(); if (ui.sim && !ui.ended) setPaused(!ui.paused); return; }
    if (e.key === 'Escape') { clearSelection(); return; }
    if (e.key === '+' || e.key === '=') { changeAmount(1); return; }
    if (e.key === '-') { changeAmount(-1); return; }
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= CONFIG.ui.speeds.length) { setSpeed(n - 1); return; }
    const cmd = CONFIG.commands.find((c) => c.key === e.key.toLowerCase());
    if (cmd) runCommand(cmd);
  });

  // ===================================================================
  // Pause and speed
  // ===================================================================

  function setPaused(p) {
    ui.paused = p;
    $('pause').innerHTML = (p ? 'Resume' : 'Pause') + ' <kbd>space</kbd>';
    $('pause').classList.toggle('on', p);
  }
  function setSpeed(i) {
    ui.speedIdx = i;
    [...$('speeds').children].forEach((b, j) => b.classList.toggle('on', j === i));
  }
  $('speeds').innerHTML = CONFIG.ui.speeds.map((s, i) => '<button data-sp="' + i + '">' + s + 'x<kbd>' + (i + 1) + '</kbd></button>').join(' ');
  $('speeds').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setSpeed(+b.dataset.sp); });
  setSpeed(ui.speedIdx);
  $('pause').onclick = () => { if (ui.sim && !ui.ended) setPaused(!ui.paused); };

  // ===================================================================
  // Menus and download
  // ===================================================================

  let pickedLevel = LEVELS[0];
  function buildLevelList() {
    $('levels').innerHTML = LEVELS.map((l) =>
      '<button data-lv="' + l.id + '" class="' + (l === pickedLevel ? 'on' : '') + '"><b>' + l.id + '. ' + l.name + '</b><small>' + l.blurb + '</small></button>').join('');
  }
  $('levels').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    pickedLevel = LEVELS.find((l) => String(l.id) === b.dataset.lv);
    buildLevelList();
  });
  $('go').onclick = () => newGame(pickedLevel, $('hardChk').checked);
  $('again').onclick = () => newGame(ui.level, ui.hard);
  $('replay').onclick = $('restart').onclick = () => newGame(ui.level, ui.hard, ui.sim.shift);
  $('menu').onclick = showMenu;
  $('keyBtn').onclick = () => { $('key').classList.add('show'); setPaused(true); };
  $('keyClose').onclick = () => $('key').classList.remove('show');
  $('toMenu').onclick = showMenu;

  /**
   * Save the full run (config, riders, events) as a JSON file. Inside an
   * embedded frame (e.g. a hosted page) downloads are usually blocked, so
   * there we copy the JSON to the clipboard instead.
   */
  function download(e) {
    if (!ui.sim) return;
    if (window.top !== window) {
      const btn = e.currentTarget, label = btn.textContent;
      navigator.clipboard.writeText(JSON.stringify(ui.sim.exportData()))
        .then(() => (btn.textContent = 'Copied run log'), () => (btn.textContent = 'Copy failed'))
        .finally(() => setTimeout(() => (btn.textContent = label), 2000));
      return;
    }
    const blob = new Blob([JSON.stringify(ui.sim.exportData())], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'minidispatch-level' + ui.level.id + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  $('download').onclick = download;
  $('download2').onclick = download;

  // ===================================================================
  // Boot: draw a paused preview of level 1 behind the start screen.
  // ===================================================================
  buildLevelList();
  if (window.top !== window) { $('download').textContent = 'Copy run log (JSON)'; $('download2').textContent = 'Copy run log'; }
  ui.sim = new Sim(CONFIG, LEVELS[0], {});
  buildCommandBar();
  $('start').classList.add('show');
  requestAnimationFrame(loop);

  // Exposed for debugging in the browser console: MD.game.ui.sim etc.
  MD.game = { ui, newGame, renderer, clock };
})();
