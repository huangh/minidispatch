/*
 * render.js: draws the line map on a <canvas>. Read-only: it looks at the
 * sim and the UI state (selection, hover) and paints; it never changes them.
 *
 * Layout of the map (logical units; the canvas is scaled to fit):
 *
 *   y  22        station names
 *   y  54..104   eastbound riders waiting (dots, one per CONFIG.ui.dotsPerRider)
 *   y 128         headway brackets between eastbound trains
 *   y 144         status tags of eastbound trains (dwell counter, hold...)
 *   y 166         eastbound trains (heading right)
 *   y 190         the line itself, with run times between stations
 *   y 214         westbound trains (heading left)
 *   y 236         status tags of westbound trains
 *   y 252         headway brackets between westbound trains
 *   y 276..326   westbound riders waiting
 *   y 346         hard-mode station labels
 *
 * Trains turning around at a terminal are drawn just past the end of the
 * line so they don't sit on top of trains arriving behind them.
 *
 * The renderer also records where it drew each train and station so the UI
 * can hit-test clicks (see `hits`).
 */
(function (root) {
  const MD = (root.MD = root.MD || {});
  const { fmt } = MD.util;

  const W = 1000, H = 360;     // logical canvas size
  const LEFT = 100, RIGHT = 900; // x of first and last station
  const LY = 190;              // y of the line
  const TY = 24;               // train offset from the line
  const BY = 62;               // bracket offset from the line

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.hits = { trains: [], stations: [] };
      this.readColors();
      // Re-read colours when the OS switches light/dark.
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.readColors());
    }

    /** Pull colours from CSS custom properties so styling lives in CSS. */
    readColors() {
      const cs = getComputedStyle(document.documentElement);
      const v = (n) => cs.getPropertyValue(n).trim();
      this.c = {
        bg: v('--bg'), ink: v('--ink'), mute: v('--mute'), rule: v('--rule'), card: v('--card'),
        line: v('--line'), late: v('--late'), bad: v('--bad'), ok: v('--ok'), you: v('--you'),
        dead: v('--dead'), stn: v('--stn'), exp: v('--exp'),
      };
    }

    /** Match the canvas backing store to its CSS size and screen density. */
    resize() {
      const r = this.canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(r.width * dpr), h = Math.round((r.width * H / W) * dpr);
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      this.scale = w / W;
    }

    /** Convert a mouse event to logical map coordinates. */
    toMap(ev) {
      const r = this.canvas.getBoundingClientRect();
      return { x: ((ev.clientX - r.left) / r.width) * W, y: ((ev.clientY - r.top) / r.height) * H };
    }

    /** x position of a (fractional) station index along the line. */
    X(sim, k) {
      const xs = sim.line.xs, i = Math.min(xs.length - 2, Math.floor(k));
      const f = xs[i] + (k - i) * (xs[i + 1] - xs[i]);
      return LEFT + f * (RIGHT - LEFT);
    }

    /** Where a train at loop position s is drawn. */
    trainXY(sim, s, layover) {
      const dir = sim.dirOf(s);
      let x = this.X(sim, sim.lineK(s));
      if (layover) x += dir === 0 ? -30 : 30; // terminal siding, just past the end
      return { x, y: dir === 0 ? LY - TY : LY + TY, dir };
    }

    // =================================================================
    // Frame
    // =================================================================

    /**
     * Paint one frame.
     * @param ui { selected:Set, preview:Map(trainId->amount), box, focus, now }
     */
    draw(sim, ui) {
      this.resize();
      const g = this.ctx, c = this.c;
      g.setTransform(this.scale, 0, 0, this.scale, 0, 0);
      g.clearRect(0, 0, W, H);
      this.hits = { trains: [], stations: [] };

      this.drawLine(sim);
      this.drawStations(sim, ui);
      this.drawGhosts(sim);
      this.drawBrackets(sim);
      for (const tr of sim.active()) this.drawTrain(sim, tr, ui); // depot trains are listed under the map instead

      // Drag-select box.
      if (ui.box) {
        const b = ui.box;
        g.fillStyle = withAlpha(c.you, 0.12);
        g.strokeStyle = c.you; g.setLineDash([5, 4]); g.lineWidth = 1.5;
        g.fillRect(b.x, b.y, b.w, b.h); g.strokeRect(b.x, b.y, b.w, b.h);
        g.setLineDash([]);
      }
    }

    /** The red line, direction hints and run-time labels. */
    drawLine(sim) {
      const g = this.ctx, c = this.c, N = sim.line.N;
      g.strokeStyle = c.line; g.lineWidth = 12; g.lineCap = 'round';
      g.beginPath(); g.moveTo(this.X(sim, 0), LY); g.lineTo(this.X(sim, N - 1), LY); g.stroke();
      g.font = '700 10px Jost, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#fff';
      sim.line.runs.forEach((r, j) => g.fillText(fmt(r), (this.X(sim, j) + this.X(sim, j + 1)) / 2, LY + 0.5));
    }

    /**
     * Stations: ring, name, and waiting riders. In hard mode the riders are
     * only shown where there's a camera or a staff report.
     */
    drawStations(sim, ui) {
      const g = this.ctx, c = this.c, cfg = sim.cfg;
      for (const st of sim.stations) {
        const x = this.X(sim, st.k);
        const terminal = st.k === 0 || st.k === sim.line.N - 1;
        const focus = ui.focus && ui.focus.type === 'station' && ui.focus.id === st.k;

        // Name.
        g.font = (focus ? '700 ' : '500 ') + '14px Jost, system-ui, sans-serif';
        g.fillStyle = focus ? c.you : c.ink; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(st.name, x, 22);
        // Yard marker on levels that start with every train in the depot.
        if (sim.level.startEmpty && st.k === sim.yard) {
          g.font = '600 10px Jost, system-ui, sans-serif'; g.fillStyle = c.mute;
          g.fillText('▲ YARD', x, 40);
        }

        // Ring.
        g.beginPath(); g.arc(x, LY, terminal ? 11 : 9, 0, Math.PI * 2);
        g.fillStyle = c.stn; g.fill();
        g.lineWidth = focus ? 4 : 3; g.strokeStyle = focus ? c.you : c.ink; g.stroke();

        // What the player is allowed to see of the platform.
        const view = this.platformView(sim, st);
        this.hits.stations.drawn = this.hits.stations.drawn || [];
        this.hits.stations.drawn[st.k] = view.counts ? view.counts.slice() : null; // what the map shows (tests)
        if (view.counts) {
          for (let dir = 0; dir < 2; dir++) {
            if ((dir === 0 && st.k === sim.line.N - 1) || (dir === 1 && st.k === 0)) continue; // no service that way
            this.drawQueue(x, dir, view.counts[dir], view.alpha, cfg);
          }
        }
        // Hard-mode labels: camera, report age, asking, unknown.
        g.font = '11px Jost, system-ui, sans-serif'; g.fillStyle = c.mute;
        if (sim.hard) {
          let label = '';
          // Kept short: neighbouring stations can be close together.
          if (st.camera) label = '◉ cam';
          else if (st.asking) label = 'asking' + '.'.repeat(1 + (Math.floor(ui.now / 400) % 3));
          else if (st.report) label = Math.max(0, Math.round((sim.t - st.report.t) / 60)) + 'm old';
          else label = '?';
          g.fillStyle = st.asking ? c.you : c.mute;
          g.fillText(label, x, 346);
        }
        this.hits.stations.push({ id: st.k, x, y: LY, r: 16, top: 0, bottom: H });
      }
    }

    /** Returns { counts:[east,west], alpha } or { counts:null } if hidden. */
    platformView(sim, st) {
      const live = st.queue.map((q) => q.length);
      if (!sim.hard || st.camera) return { counts: live, alpha: 1 };
      if (st.report) {
        const age = sim.t - st.report.t;
        return { counts: st.report.w, alpha: Math.max(0.25, 0.8 - age / sim.cfg.hard.reportFadeAfter) };
      }
      return { counts: null };
    }

    /** Stack of dots for waiting riders, with the exact number beside it. */
    drawQueue(x, dir, count, alpha, cfg) {
      const g = this.ctx, c = this.c;
      const dots = Math.min(cfg.ui.maxDots, Math.ceil(count / cfg.ui.dotsPerRider));
      const crowded = count > cfg.trains.capacity * 0.5;
      g.globalAlpha = alpha;
      g.fillStyle = crowded ? c.bad : c.ink;
      for (let i = 0; i < dots; i++) {
        const cx = x - 12 + (i % 4) * 8;
        const row = Math.floor(i / 4);
        const cy = dir === 0 ? 104 - row * 10 : 276 + row * 10;
        g.beginPath(); g.arc(cx, cy, 3, 0, Math.PI * 2); g.fill();
      }
      if (count > 0) {
        g.font = '700 11px Jost, system-ui, sans-serif'; g.textAlign = 'left';
        g.fillText(String(count), x + 20, dir === 0 ? 104 : 276);
      }
      g.globalAlpha = 1;
    }

    /** Dashed outline where a badly late train should be. */
    drawGhosts(sim) {
      const g = this.ctx, c = this.c;
      g.setLineDash([4, 3]); g.lineWidth = 1.5; g.strokeStyle = withAlpha(c.line, 0.6);
      for (const tr of sim.active()) {
        if (Math.abs(sim.lateness(tr)) < sim.cfg.ui.lateWarn) continue;
        const p = this.trainXY(sim, sim.scheduledS(tr));
        roundRect(g, p.x - 22, p.y - 10, 44, 20, 4); g.stroke();
      }
      g.setLineDash([]);
    }

    /**
     * Headway brackets between consecutive trains going the same way,
     * coloured by how far the gap is from the scheduled headway.
     */
    drawBrackets(sim) {
      const g = this.ctx, c = this.c, u = sim.cfg.ui, Hs = sim.line.H;
      for (const { tr, lead, gap } of sim.gapPairs()) {
        const a = this.trainXY(sim, tr.s, sim.atTerminal(tr)), b = this.trainXY(sim, lead.s, sim.atTerminal(lead));
        if (a.dir !== b.dir) continue; // pair spans a terminal: skip
        const col = gap > sim.goal ? c.bad : gap > Hs * u.gapWarn || gap < Hs * u.gapTight ? c.late : c.ok;
        const y = a.dir === 0 ? LY - BY : LY + BY, tick = a.dir === 0 ? 5 : -5;
        g.strokeStyle = col; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(a.x, y + tick); g.lineTo(a.x, y); g.lineTo(b.x, y); g.lineTo(b.x, y + tick); g.stroke();
        g.fillStyle = col; g.font = '700 11px Jost, system-ui, sans-serif'; g.textAlign = 'center';
        g.textBaseline = 'middle';
        // label sits on a small background so it stays readable over dots
        const tx = (a.x + b.x) / 2, ty = y - (a.dir === 0 ? 8 : -8), label = fmt(gap);
        const w = g.measureText(label).width + 6;
        g.fillStyle = this.c.bg; g.fillRect(tx - w / 2, ty - 7, w, 14);
        g.fillStyle = col; g.fillText(label, tx, ty);
      }
    }

    /** One train with all its state badges. */
    drawTrain(sim, tr, ui) {
      const g = this.ctx, c = this.c, cfg = sim.cfg;
      const { x, y, dir } = this.trainXY(sim, tr.s, sim.atTerminal(tr)); // turning trains sit on a siding past the end
      const late = sim.lateness(tr);
      const stuck = sim.t < tr.stuckUntil;
      const sel = ui.selected.has(tr.id);
      const out = dir === 0 ? -1 : 1; // which side is "away from the line"

      // Breakdown pulse.
      if (stuck) {
        const p = (ui.now / 900) % 1;
        g.beginPath(); g.arc(x, y, 20 + p * 16, 0, Math.PI * 2);
        g.strokeStyle = withAlpha(c.bad, (1 - p) * 0.6); g.lineWidth = 2; g.stroke();
      }

      // Body, with a pointed nose in the direction of travel.
      //   [ (id)  load ]>    id in a white disc at the back,
      //                      riders on board in the middle,
      //                      white bar along the bottom = how full.
      const fill = stuck ? c.dead : c.line;
      const f = dir === 0 ? 1 : -1; // +1 nose to the right, -1 nose to the left
      g.fillStyle = fill;
      g.beginPath();
      g.moveTo(x - 22 * f, y - 10); g.lineTo(x + 15 * f, y - 10); g.lineTo(x + 23 * f, y);
      g.lineTo(x + 15 * f, y + 10); g.lineTo(x - 22 * f, y + 10);
      g.closePath(); g.fill();
      if (!stuck && Math.abs(late) >= cfg.ui.lateWarn) { g.strokeStyle = c.late; g.lineWidth = 3; g.stroke(); }

      const cap = cfg.trains.capacity, n = tr.riders.length;
      g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x - 20, y + 5, 36, 3);
      g.fillStyle = n >= cap ? '#ffd9a0' : '#fff'; g.fillRect(f === 1 ? x - 20 : x + 16 - 36 * Math.min(1, n / cap), y + 5, 36 * Math.min(1, n / cap), 3);

      // Train number in a disc at the back.
      const bx = x - 13 * f;
      g.beginPath(); g.arc(bx, y - 1, 7, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
      g.fillStyle = fill; g.font = '700 10px Jost, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(tr.id), bx, y - 0.5);
      // Riders on board.
      g.fillStyle = '#fff'; g.font = '700 11px Jost, system-ui, sans-serif';
      g.fillText(String(n), x + 5 * f, y - 1);

      // Selection outline.
      if (sel) {
        g.strokeStyle = c.you; g.lineWidth = 2.5; g.setLineDash([5, 3]); g.lineDashOffset = -(ui.now / 60) % 8;
        roundRect(g, x - 28, y - 15, 56, 30, 8); g.stroke(); g.setLineDash([]);
      }

      // Status tag on the outer side, most important first:
      // breakdown > command preview > pending hold > express > running hold
      // > waiting at a signal > dwell counter / departure countdown.
      const ty = y + out * 22;
      this.lastTag = null; // tag() records its text here for the tests
      if (stuck && tr.incident) {
        const inc = tr.incident;
        if (!inc.revealed) this.badge(x + 26, y + out * 12, '?', c.late);
        else this.tag(x, ty, '~' + fmt(Math.max(0, inc.start + inc.estimate - sim.t)), c.bad, true);
      } else if (ui.preview && ui.preview.has(tr.id)) {
        this.tag(x, ty, ui.preview.get(tr.id), c.you, false); // e.g. "+0:30" or "skip 2"
      } else if (tr.pendingHold > 0) {
        this.tag(x, ty, 'hold +' + fmt(tr.pendingHold), c.you, false);
      } else if (tr.skipLeft > 0) {
        this.tag(x, ty, 'express: skip ' + tr.skipLeft, c.exp, true);
      } else if (tr.mode !== 'run' && tr.holdTotal > 0) {
        // held by the player: hold time still to run (at a station the hold
        // starts once riders have finished moving)
        this.holdRing(x, y, tr);
        const left = tr.mode === 'dwell' ? tr.holdLeft : tr.depAt - sim.t;
        this.tag(x, ty, 'held ' + fmt(left), c.you, true);
      } else if (tr.mode === 'run' && tr.atSignal) {
        // stopped on the track because the train ahead is too close
        this.tag(x, ty, 'signal', c.bad, false);
      } else if (tr.mode === 'dwell') {
        // dwell counter: time since the doors opened
        this.tag(x, ty, fmt(tr.doorT), c.mute, false);
      } else if (tr.mode === 'layover') {
        this.tag(x, ty, 'dep ' + fmt(tr.depAt - sim.t), c.mute, false);
      }

      // Hit box for taps, plus what was drawn (the UI tests compare these
      // numbers with the sim to make sure the picture tells the truth).
      this.hits.trains.push({ id: tr.id, x, y, w: 56, h: 30, load: n, tag: this.lastTag, selected: sel });
    }

    /** Blue ring that drains as a hold counts down. */
    holdRing(x, y, tr) {
      const g = this.ctx, f = tr.holdTotal ? Math.max(0, Math.min(1, tr.holdLeft / tr.holdTotal)) : 1;
      g.strokeStyle = this.c.you; g.lineWidth = 3;
      g.beginPath(); g.arc(x, y, 26, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); g.stroke();
    }

    /** Pill-shaped label. */
    tag(x, y, text, color, solid) {
      const g = this.ctx;
      g.font = '700 10px Jost, system-ui, sans-serif';
      const w = g.measureText(text).width + 12;
      roundRect(g, x - w / 2, y - 8, w, 16, 8);
      if (solid) { g.fillStyle = color; g.fill(); g.fillStyle = '#fff'; }
      else { g.fillStyle = this.c.stn; g.fill(); g.strokeStyle = color; g.lineWidth = 1.5; g.stroke(); g.fillStyle = color; }
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x, y + 0.5);
      this.lastTag = text;
    }

    /** Round badge (used for the "?" unknown-cause marker). */
    badge(x, y, text, color) {
      const g = this.ctx;
      g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2);
      g.fillStyle = this.c.stn; g.fill(); g.strokeStyle = color; g.lineWidth = 2.5; g.stroke();
      g.fillStyle = color; g.font = '700 12px Jost, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(text, x, y + 0.5);
    }
  }

  // --- canvas helpers -------------------------------------------------
  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  /** "#rrggbb" + alpha -> rgba() string. */
  function withAlpha(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  MD.Renderer = Renderer;
  MD.MAP = { W, H };
})(window);
