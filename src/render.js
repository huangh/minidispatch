/*
 * render.js: draws the line map on a <canvas>. Read-only: it looks at the
 * sim and the UI state (selection, hover) and paints; it never changes them.
 *
 * Two layouts, picked every frame so a phone can rotate mid-game:
 *
 * HORIZONTAL (wide screens, phones held sideways). Logical 1000 x 360:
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
 * VERTICAL (phones held upright). Logical 460 x 760. The line runs down
 * one side (left by default, or right: a setting on the start screen);
 * the west end is at the top, so eastbound trains run DOWN and westbound
 * trains run UP. Columns, for the line on the left (mirrored for right):
 *
 *   x  22   brackets between eastbound (down) trains, gap labels
 *   x  55   status tags of eastbound trains
 *   x 116   eastbound trains (nose pointing down)
 *   x 150   the line, with run times
 *   x 184   westbound trains (nose pointing up)
 *   x 245   status tags of westbound trains
 *   x 278   brackets between westbound trains
 *   x 308+  station name, then the waiting riders: "↓" eastbound, "↑" westbound
 *
 * Everything that sits "beside the line" is placed with P(along, offset):
 * along = position along the line, offset = signed distance from it
 * (negative = the eastbound side). Text is always drawn upright.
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

  // Horizontal layout (logical units; the canvas is scaled to fit).
  const HZ = {
    W: 1000, H: 360,
    start: 100, end: 900, // x of first and last station
    line: 190,            // y of the line
    train: 24,            // train offset from the line
    tag: 46,              // status tag offset
    bracket: 62,          // bracket offset
    siding: 30,           // how far past the end a turning train sits
  };
  // Vertical layout.
  const VT = {
    W: 460, H: 820,
    start: 64, end: 760,  // y of first and last station
    line: 150,            // x of the line (line on the left; mirrored for right)
    train: 34, tag: 95, bracket: 128, siding: 32,
    names: 308,           // x where station names start
  };

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.hits = { trains: [], stations: [] };
      this.vertical = false; // set by the UI each frame (portrait phones)
      this.side = 'left';    // vertical layout: which side the line runs down
      this.readColors();
      // Re-read colours when the OS switches light/dark.
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.readColors());
    }

    /** Current layout constants. */
    get L() { return this.vertical ? VT : HZ; }

    /** Pull colours from CSS custom properties so styling lives in CSS. */
    readColors() {
      const cs = getComputedStyle(document.documentElement);
      const v = (n) => cs.getPropertyValue(n).trim();
      this.c = {
        bg: v('--bg'), ink: v('--ink'), mute: v('--mute'), rule: v('--rule'), card: v('--card'),
        line: v('--line'), late: v('--late'), bad: v('--bad'), ok: v('--ok'), you: v('--you'),
        dead: v('--dead'), stn: v('--stn'), exp: v('--exp'), turn: v('--turn'),
      };
    }

    /** Match the canvas backing store to its CSS size and screen density. */
    resize() {
      const { W, H } = this.L;
      // The CSS height follows the layout's shape (set here, not in CSS,
      // because the shape changes when the phone rotates).
      const r = this.canvas.getBoundingClientRect();
      const cssH = Math.round((r.width * H) / W);
      if (this.canvas.style.height !== cssH + 'px') this.canvas.style.height = cssH + 'px';
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(r.width * dpr), h = Math.round(cssH * dpr);
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      this.scale = w / W;
    }

    /** Convert a mouse event to logical map coordinates. */
    toMap(ev) {
      const r = this.canvas.getBoundingClientRect(), { W, H } = this.L;
      return { x: ((ev.clientX - r.left) / r.width) * W, y: ((ev.clientY - r.top) / r.height) * H };
    }

    /** Position along the line of a (fractional) station index. */
    A(sim, k) {
      const xs = sim.line.xs, i = Math.min(xs.length - 2, Math.floor(k));
      const f = xs[i] + (k - i) * (xs[i + 1] - xs[i]);
      return this.L.start + f * (this.L.end - this.L.start);
    }
    /** Old name, kept for callers that think in x (horizontal layout). */
    X(sim, k) { return this.A(sim, k); }

    /** Vertical layout: mirror an x for the line-on-the-right setting. */
    mx(x) { return this.vertical && this.side === 'right' ? VT.W - x : x; }

    /** Canvas point at `along` the line and `off` from it (negative = eastbound side). */
    P(along, off) {
      return this.vertical ? { x: this.mx(VT.line + off), y: along } : { x: along, y: HZ.line + off };
    }

    /** Text alignment that reads "away from the line" on the names side. */
    get away() { return this.vertical && this.side === 'right' ? 'right' : 'left'; }

    /** Where a train at loop position s is drawn. */
    trainXY(sim, s, layover) {
      const dir = sim.dirOf(s), Lc = this.L;
      let a = this.A(sim, sim.lineK(s));
      if (layover) a += dir === 0 ? -Lc.siding : Lc.siding; // terminal siding, just past the end
      const p = this.P(a, dir === 0 ? -Lc.train : Lc.train);
      return { x: p.x, y: p.y, a, dir };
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
      g.clearRect(0, 0, this.L.W, this.L.H);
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
      const a0 = this.P(this.A(sim, 0), 0), a1 = this.P(this.A(sim, N - 1), 0);
      g.strokeStyle = c.line; g.lineWidth = 12; g.lineCap = 'round';
      g.beginPath(); g.moveTo(a0.x, a0.y); g.lineTo(a1.x, a1.y); g.stroke();
      g.font = '700 10px Jost, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      sim.line.runs.forEach((r, j) => {
        const m = this.P((this.A(sim, j) + this.A(sim, j + 1)) / 2, 0), label = fmt(r);
        if (this.vertical) {
          // the line is narrower than the text: give the label its own pill
          const w = g.measureText(label).width + 8;
          g.fillStyle = c.line; roundRect(g, m.x - w / 2, m.y - 7, w, 14, 7); g.fill();
        }
        g.fillStyle = '#fff'; g.fillText(label, m.x, m.y + 0.5);
      });
    }

    /**
     * Stations: ring, name, and waiting riders. In hard mode the riders are
     * only shown where there's a camera or a staff report.
     */
    drawStations(sim, ui) {
      const g = this.ctx, c = this.c, cfg = sim.cfg, V = this.vertical;
      this.hits.stations.drawn = [];
      for (const st of sim.stations) {
        const a = this.A(sim, st.k), ring = this.P(a, 0);
        const terminal = st.k === 0 || st.k === sim.line.N - 1;
        const focus = ui.focus && ui.focus.type === 'station' && ui.focus.id === st.k;

        // Where the name and the riders go.
        //   horizontal: name above the line, riders above/below by direction
        //   vertical:   name beside the line, riders under the name
        const nameAt = V ? { x: this.mx(VT.names), y: a - 12 } : { x: ring.x, y: 22 };
        const side = this.away;

        // A faint rule from the ring to the name, so it's clear which is which.
        if (V) {
          g.strokeStyle = c.rule; g.lineWidth = 1;
          g.beginPath(); g.moveTo(ring.x, ring.y); g.lineTo(this.mx(VT.names - 6), ring.y); g.stroke();
        }

        // Name.
        g.font = (focus ? '700 ' : '500 ') + '14px Jost, system-ui, sans-serif';
        g.fillStyle = focus ? c.you : c.ink; g.textAlign = V ? side : 'center'; g.textBaseline = 'middle';
        g.fillText(st.name, nameAt.x, nameAt.y);
        // Yard marker on levels that start with every train in the depot.
        if (sim.level.startEmpty && st.k === sim.yard) {
          g.font = '600 10px Jost, system-ui, sans-serif'; g.fillStyle = c.mute;
          if (V) { g.textAlign = side === 'left' ? 'right' : 'left'; g.fillText('▲ YARD', this.mx(VT.W - 6), nameAt.y); }
          else g.fillText('▲ YARD', ring.x, 40);
        }

        // Ring.
        g.beginPath(); g.arc(ring.x, ring.y, terminal ? 11 : 9, 0, Math.PI * 2);
        g.fillStyle = c.stn; g.fill();
        g.lineWidth = focus ? 4 : 3; g.strokeStyle = focus ? c.you : c.ink; g.stroke();

        // What the player is allowed to see of the platform.
        const view = this.platformView(sim, st);
        this.hits.stations.drawn[st.k] = view.counts ? view.counts.slice() : null; // what the map shows (tests)
        if (view.counts) {
          for (let dir = 0; dir < 2; dir++) {
            if ((dir === 0 && st.k === sim.line.N - 1) || (dir === 1 && st.k === 0)) continue; // no service that way
            if (V) this.drawQueueV(a, dir, view.counts[dir], view.alpha, cfg);
            else this.drawQueue(ring.x, dir, view.counts[dir], view.alpha, cfg);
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
          if (V) { g.textAlign = side; g.fillText(label, this.mx(VT.names), a + 8); }
          else { g.textAlign = 'center'; g.fillText(label, ring.x, 346); }
        }
        // Tap areas: the ring, plus the name-and-riders block.
        const areas = V
          ? [{ x: Math.min(this.mx(VT.names - 8), this.mx(VT.W)), y: a - 24, w: VT.W - VT.names + 8, h: 50 }]
          : [{ x: ring.x - 22, y: 0, w: 44, h: 120 }, { x: ring.x - 22, y: 262, w: 44, h: HZ.H - 262 }];
        this.hits.stations.push({ id: st.k, x: ring.x, y: ring.y, r: 16, areas });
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

    /**
     * Vertical layout: riders waiting, under the station name. "↓" row =
     * eastbound (riding down the map), "↑" = westbound. Dots fill rows of
     * 6, then the exact number.
     */
    drawQueueV(a, dir, count, alpha, cfg) {
      const g = this.ctx, c = this.c;
      const dots = Math.min(cfg.ui.maxDots, Math.ceil(count / cfg.ui.dotsPerRider));
      const crowded = count > cfg.trains.capacity * 0.5;
      // Each block reads left to right ("↓ ●●● 12") whichever side the
      // line is on; only where the two blocks sit is mirrored.
      const BW = 76, lx = VT.names + (dir === 0 ? 0 : BW);
      const x0 = this.vertical && this.side === 'right' ? VT.W - lx - BW : lx;
      const y0 = a + 4;
      g.globalAlpha = alpha;
      g.fillStyle = c.mute; g.font = '700 11px Jost, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(dir === 0 ? '↓' : '↑', x0 + 4, y0 + 2);
      g.fillStyle = crowded ? c.bad : c.ink;
      for (let i = 0; i < dots; i++) {
        const cx = x0 + 14 + (i % 6) * 7, cy = y0 + 2 + Math.floor(i / 6) * 7;
        g.beginPath(); g.arc(cx, cy, 2.6, 0, Math.PI * 2); g.fill();
      }
      g.textAlign = 'left';
      g.fillText(String(count), x0 + 14 + Math.min(6, Math.max(1, dots)) * 7 + 2, y0 + 2);
      g.globalAlpha = 1;
    }

    /** Dashed outline where a badly late train should be. */
    drawGhosts(sim) {
      const g = this.ctx, c = this.c;
      g.setLineDash([4, 3]); g.lineWidth = 1.5; g.strokeStyle = withAlpha(c.line, 0.6);
      for (const tr of sim.active()) {
        if (Math.abs(sim.lateness(tr)) < sim.cfg.ui.lateWarn) continue;
        const p = this.trainXY(sim, sim.scheduledS(tr));
        if (this.vertical) roundRect(g, p.x - 10, p.y - 18, 20, 37, 4);
        else roundRect(g, p.x - 22, p.y - 10, 44, 20, 4);
        g.stroke();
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
        const sgn = a.dir === 0 ? -1 : 1, off = sgn * this.L.bracket, tick = -sgn * 5; // ticks point at the line
        const p1 = this.P(a.a, off + tick), p2 = this.P(a.a, off), p3 = this.P(b.a, off), p4 = this.P(b.a, off + tick);
        g.strokeStyle = col; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(p1.x, p1.y); g.lineTo(p2.x, p2.y); g.lineTo(p3.x, p3.y); g.lineTo(p4.x, p4.y); g.stroke();
        g.font = '700 11px Jost, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        // label sits on a small background so it stays readable over dots
        // (horizontal: just outside the bracket; vertical: on it)
        const t = this.P((a.a + b.a) / 2, off + (this.vertical ? 0 : sgn * 8)), label = fmt(gap);
        const w = g.measureText(label).width + 6;
        g.fillStyle = this.c.bg; g.fillRect(t.x - w / 2, t.y - 7, w, 14);
        g.fillStyle = col; g.fillText(label, t.x, t.y);
      }
    }

    /** One train with all its state badges. */
    drawTrain(sim, tr, ui) {
      const g = this.ctx, c = this.c, cfg = sim.cfg;
      let { x, y, dir } = this.trainXY(sim, tr.s, sim.atTerminal(tr)); // turning trains sit on a siding past the end
      if (tr.turning === 'cross') {
        // Short turn: slide across the line to the opposite platform. The
        // nose already points the new way.
        const done = Math.max(0, Math.min(1, 1 - tr.turnLeft / sim.cfg.shortTurn.reverseSeconds));
        const q = this.trainXY(sim, sim.acrossFrom(tr.stopP));
        x += (q.x - x) * done; y += (q.y - y) * done; dir = q.dir;
      }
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
      // In the vertical layout the same body stands upright (nose down for
      // eastbound, up for westbound) and the bar runs along its side.
      const fill = stuck ? c.dead : c.line;
      const f = dir === 0 ? 1 : -1; // +1 nose forward along the line (right / down), -1 backward
      const V = this.vertical;
      // pt(u, v): u along the direction of travel axis, v across it
      const pt = (u, v) => (V ? [x + v, y + u] : [x + u, y + v]);
      g.fillStyle = fill;
      g.beginPath();
      // (a little shorter upright, so close trains don't touch on a phone)
      const bk = V ? 18 : 22, ns = V ? 19 : 23;
      [[-bk * f, -10], [(ns - 8) * f, -10], [ns * f, 0], [(ns - 8) * f, 10], [-bk * f, 10]].forEach(([u, v], i) => { const q = pt(u, v); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); });
      g.closePath(); g.fill();
      if (!stuck && Math.abs(late) >= cfg.ui.lateWarn) { g.strokeStyle = c.late; g.lineWidth = 3; g.stroke(); }

      const cap = cfg.trains.capacity, n = tr.riders.length, full = Math.min(1, n / cap);
      const bar = (u0, len, col) => { g.fillStyle = col; const q = pt(u0, 5); if (V) g.fillRect(q[0], q[1], 3, len); else g.fillRect(q[0], q[1], len, 3); };
      const bl = bk + ns - 9; // bar length
      bar(-bk + 2, bl, 'rgba(255,255,255,0.35)');
      bar(f === 1 ? -bk + 2 : -bk + 2 + bl * (1 - full), bl * full, n >= cap ? '#ffd9a0' : '#fff');

      // Train number in a disc at the back.
      const [bx, by] = pt(-(bk - 9) * f, -1);
      g.beginPath(); g.arc(bx, by, 7, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
      g.fillStyle = fill; g.font = '700 10px Jost, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(tr.id), bx, by + 0.5);
      // Riders on board.
      const [lx, ly] = pt(5 * f, V ? -1.5 : -1);
      g.fillStyle = '#fff'; g.font = '700 11px Jost, system-ui, sans-serif';
      g.fillText(String(n), lx, ly);

      // Selection outline.
      const bw = V ? 30 : 56, bh = V ? 48 : 30;
      if (sel) {
        g.strokeStyle = c.you; g.lineWidth = 2.5; g.setLineDash([5, 3]); g.lineDashOffset = -(ui.now / 60) % 8;
        roundRect(g, x - bw / 2, y - bh / 2, bw, bh, 8); g.stroke(); g.setLineDash([]);
      }

      // Status tag on the outer side, most important first:
      // breakdown > command preview > short turn > pending hold > express > running hold
      // > waiting at a signal > dwell counter / departure countdown.
      // Tag position: just outside the train, away from the line.
      const tp = this.trainXY(sim, tr.s, sim.atTerminal(tr));
      const tq = this.P(tp.a, out * this.L.tag);
      const tx = V ? tq.x : x, ty = V ? tq.y : y + out * 22;
      this.lastTag = null; // tag() records its text here for the tests
      if (stuck && tr.incident) {
        const inc = tr.incident;
        if (!inc.revealed) { const q = V ? this.P(tp.a - 20, out * (this.L.train + 14)) : { x: x + 26, y: y + out * 12 }; this.badge(q.x, q.y, '?', c.late); }
        else this.tag(tx, ty, '~' + fmt(Math.max(0, inc.start + inc.estimate - sim.t)), c.bad, true);
      } else if (ui.preview && ui.preview.has(tr.id)) {
        this.tag(tx, ty, ui.preview.get(tr.id), c.you, false); // e.g. "+0:30" or "skip 2"
      } else if (tr.turning) {
        this.tag(tx, ty, MD.turnStatus(sim, tr), c.turn, true); // short turn under way
      } else if (tr.turnAt !== null) {
        this.tag(tx, ty, MD.turnStatus(sim, tr), c.turn, false); // short turn ordered
      } else if (tr.pendingHold > 0) {
        this.tag(tx, ty, 'hold +' + fmt(tr.pendingHold), c.you, false);
      } else if (tr.skipLeft > 0) {
        this.tag(tx, ty, 'express: skip ' + tr.skipLeft, c.exp, true);
      } else if (tr.mode !== 'run' && tr.holdTotal > 0) {
        // held by the player: hold time still to run (at a station the hold
        // starts once riders have finished moving)
        this.holdRing(x, y, tr);
        const left = tr.mode === 'dwell' ? tr.holdLeft : tr.depAt - sim.t;
        this.tag(tx, ty, 'held ' + fmt(left), c.you, true);
      } else if (tr.mode === 'run' && tr.atSignal) {
        // stopped on the track because the train ahead is too close
        this.tag(tx, ty, 'signal', c.bad, false);
      } else if (tr.mode === 'dwell') {
        // dwell counter: time since the doors opened
        this.tag(tx, ty, fmt(tr.doorT), c.mute, false);
      } else if (tr.mode === 'layover') {
        this.tag(tx, ty, 'dep ' + fmt(tr.depAt - sim.t), c.mute, false);
      }

      // Hit box for taps, plus what was drawn (the UI tests compare these
      // numbers with the sim to make sure the picture tells the truth).
      this.hits.trains.push({ id: tr.id, x, y, w: bw, h: bh, load: n, tag: this.lastTag, selected: sel });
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
  MD.MAP = { HZ, VT };
})(window);
