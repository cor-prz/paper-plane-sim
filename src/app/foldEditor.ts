/**
 * The flat-folding table: an SVG top view of the paper stack.
 * Drag to draw a fold line (snaps to corners, midpoints and edges; Shift snaps the angle),
 * then hover to preview which paper moves and where it lands, and click to fold.
 */
import { FlatState, FoldStep, applyAffine, applyStep, affineDet, sideOf, tablePoly } from '../geometry/flat';
import { Vec2 } from '../math/vec';

export interface EditorOptions {
  valley: boolean;
  flapOnly: boolean;
}

type Mode = { kind: 'idle' } | { kind: 'drawing'; a: Vec2; b: Vec2 } | { kind: 'side'; a: Vec2; b: Vec2 };

const SVG = 'http://www.w3.org/2000/svg';
const mm = (p: Vec2) => `${(p[0] * 1000).toFixed(3)},${(p[1] * 1000).toFixed(3)}`;

export class FoldEditor {
  readonly svg: SVGSVGElement;
  private world: SVGGElement;
  private paperLayer: SVGGElement;
  private overlay: SVGGElement;
  private state?: FlatState;
  private stepIndex = 0;
  private mode: Mode = { kind: 'idle' };
  private opts: EditorOptions = { valley: true, flapOnly: false };
  private radius = 0.2;
  private hover?: Vec2;
  private shift = false;

  constructor(
    container: HTMLElement,
    private onFold: (step: FoldStep) => void,
    private onHint: (text: string, kind: 'info' | 'error') => void,
  ) {
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.classList.add('fold-table');
    this.svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    this.world = document.createElementNS(SVG, 'g');
    this.world.setAttribute('transform', 'scale(1,-1)'); // table y points up
    this.paperLayer = document.createElementNS(SVG, 'g');
    this.overlay = document.createElementNS(SVG, 'g');
    this.world.append(this.paperLayer, this.overlay);
    this.svg.append(this.world);
    container.append(this.svg);

    this.svg.addEventListener('pointerdown', (e) => this.down(e));
    this.svg.addEventListener('pointermove', (e) => this.move(e));
    this.svg.addEventListener('pointerup', (e) => this.up(e));
    this.svg.addEventListener('pointerleave', () => { this.hover = undefined; this.drawOverlay(); });
    this.svg.addEventListener('contextmenu', (e) => { e.preventDefault(); this.cancel(); });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Shift') this.shift = true;
      if (e.key === 'Escape') this.cancel();
    });
    window.addEventListener('keyup', (e) => { if (e.key === 'Shift') this.shift = false; });
  }

  setState(state: FlatState, stepIndex: number) {
    this.state = state;
    this.stepIndex = stepIndex;
    const r = Math.max(0.2, ...state.faces.flatMap((f) => tablePoly(f).map((p) => Math.hypot(p[0], p[1]) * 1.08)));
    this.radius = Math.max(this.radius, r);
    const R = this.radius * 1000;
    this.svg.setAttribute('viewBox', `${-R} ${-R} ${2 * R} ${2 * R}`);
    this.cancel();
    this.drawPaper();
  }

  setOptions(opts: EditorOptions) {
    this.opts = opts;
    this.drawOverlay();
  }

  cancel() {
    this.mode = { kind: 'idle' };
    this.hint();
    this.drawOverlay();
  }

  // ---------------------------------------------------------------- drawing

  private el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent: SVGGElement) {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    parent.append(e);
    return e;
  }

  private drawPaper() {
    this.paperLayer.replaceChildren();
    if (!this.state) return;
    const faces = [...this.state.faces].sort((a, b) => a.layer - b.layer);
    for (const f of faces) {
      this.el('polygon', {
        points: tablePoly(f).map(mm).join(' '),
        class: affineDet(f.m) >= 0 ? 'face front' : 'face back',
      }, this.paperLayer);
    }
  }

  private clipLine(a: Vec2, b: Vec2): [Vec2, Vec2] {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const L = this.radius * 3;
    return [[a[0] - (dx / len) * L, a[1] - (dy / len) * L], [a[0] + (dx / len) * L, a[1] + (dy / len) * L]];
  }

  private drawOverlay() {
    this.overlay.replaceChildren();
    const m = this.mode;
    if (m.kind === 'side' && this.hover) this.drawPreview(m.a, m.b, this.hover);
    if (m.kind !== 'idle') {
      const [p, q] = this.clipLine(m.a, m.b);
      this.el('line', { x1: p[0] * 1000, y1: p[1] * 1000, x2: q[0] * 1000, y2: q[1] * 1000, class: 'fold-line' }, this.overlay);
      this.el('line', { x1: m.a[0] * 1000, y1: m.a[1] * 1000, x2: m.b[0] * 1000, y2: m.b[1] * 1000, class: 'fold-seg' }, this.overlay);
      for (const p of [m.a, m.b]) this.el('circle', { cx: p[0] * 1000, cy: p[1] * 1000, r: this.px(4.5), class: 'snap-dot' }, this.overlay);
    }
    if (m.kind !== 'side' && this.hover) {
      const s = this.snap(this.hover);
      if (s.snapped) this.el('circle', { cx: s.p[0] * 1000, cy: s.p[1] * 1000, r: this.px(6), class: 'snap-ring' }, this.overlay);
    }
  }

  private drawPreview(a: Vec2, b: Vec2, at: Vec2) {
    if (!this.state) return;
    const step = this.stepFor(a, b, at);
    if (!step) return;
    const r = applyStep(this.state, step, this.stepIndex);
    if (!r.ok) {
      this.onHint(r.error, 'error');
      return;
    }
    this.hint();
    // Where the moving paper is now (reflect back) and where it will land.
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(d[0], d[1]);
    const nx = -d[1] / len, ny = d[0] / len;
    const reflect = (p: Vec2): Vec2 => {
      const s = 2 * ((p[0] - a[0]) * nx + (p[1] - a[1]) * ny);
      return [p[0] - s * nx, p[1] - s * ny];
    };
    for (const f of r.moved) {
      const dest = f.poly.map((p) => applyAffine(f.m, p));
      this.el('polygon', { points: dest.map(reflect).map(mm).join(' '), class: 'moving-src' }, this.overlay);
    }
    for (const f of r.moved) {
      this.el('polygon', { points: f.poly.map((p) => mm(applyAffine(f.m, p))).join(' '), class: 'moving-dst' }, this.overlay);
    }
  }

  private stepFor(a: Vec2, b: Vec2, at: Vec2): FoldStep | undefined {
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const side = sideOf(a, d, at);
    if (side === 0) return undefined;
    return { kind: 'fold', p: a, d, side, valley: this.opts.valley, flapAt: this.opts.flapOnly ? at : undefined };
  }

  private hint() {
    const m = this.mode;
    if (m.kind === 'idle') this.onHint('Drag across the paper to draw a fold line.', 'info');
    else if (m.kind === 'drawing') this.onHint('Release to place the line. Hold Shift to snap the angle.', 'info');
    else this.onHint(
      this.opts.flapOnly
        ? 'Click the flap that should fold. Esc cancels.'
        : `Click the side that should fold${this.opts.valley ? ' over the top' : ' behind'}. Esc cancels.`,
      'info',
    );
  }

  // ---------------------------------------------------------------- input

  /** Table coordinates (m) of a pointer event. */
  private toTable(e: PointerEvent): Vec2 {
    const pt = this.svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(this.world.getScreenCTM()!.inverse());
    return [p.x / 1000, p.y / 1000];
  }

  /** Convert screen pixels to SVG units (mm). */
  private px(n: number): number {
    const ctm = this.world.getScreenCTM();
    return ctm ? n / Math.hypot(ctm.a, ctm.b) : n;
  }

  private snap(p: Vec2, from?: Vec2): { p: Vec2; snapped: boolean } {
    if (!this.state) return { p, snapped: false };
    const r1 = this.px(10) / 1000, r2 = this.px(7) / 1000;
    let best: Vec2 | undefined, bestD = r1;
    const edges: [Vec2, Vec2][] = [];
    for (const f of this.state.faces) {
      const poly = tablePoly(f);
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        edges.push([a, b]);
        for (const c of [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Vec2]) {
          const d = Math.hypot(c[0] - p[0], c[1] - p[1]);
          if (d < bestD) { bestD = d; best = c; }
        }
      }
    }
    if (best) return { p: best, snapped: true };
    if (from && this.shift) {
      // Snap the angle to 15°, then slide along that ray onto a nearby paper edge if there is one.
      const ang = Math.round(Math.atan2(p[1] - from[1], p[0] - from[0]) / (Math.PI / 12)) * (Math.PI / 12);
      const ux = Math.cos(ang), uy = Math.sin(ang);
      const len = Math.hypot(p[0] - from[0], p[1] - from[1]);
      let q: Vec2 = [from[0] + ux * len, from[1] + uy * len];
      let bestT = 3 * r1;
      for (const [a, b] of edges) {
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const den = ux * ey - uy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const wx = a[0] - from[0], wy = a[1] - from[1];
        const t = (wx * ey - wy * ex) / den; // distance along the ray
        const s = (wx * uy - wy * ux) / den; // position along the edge
        if (t > 1e-6 && s >= -1e-9 && s <= 1 + 1e-9 && Math.abs(t - len) < bestT) {
          bestT = Math.abs(t - len);
          q = [from[0] + ux * t, from[1] + uy * t];
        }
      }
      return { p: q, snapped: true };
    }
    bestD = r2;
    for (const [a, b] of edges) {
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const l2 = ex * ex + ey * ey;
      if (l2 < 1e-12) continue;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2));
      const c: Vec2 = [a[0] + t * ex, a[1] + t * ey];
      const d = Math.hypot(c[0] - p[0], c[1] - p[1]);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best ? { p: best, snapped: true } : { p, snapped: false };
  }

  private down(e: PointerEvent) {
    if (e.button !== 0) return;
    const p = this.toTable(e);
    if (this.mode.kind === 'side') {
      const step = this.stepFor(this.mode.a, this.mode.b, p);
      if (step && this.state) {
        const r = applyStep(this.state, step, this.stepIndex);
        if (r.ok) this.onFold(step);
        else this.onHint(r.error, 'error');
      }
      return;
    }
    const a = this.snap(p).p;
    this.mode = { kind: 'drawing', a, b: a };
    this.svg.setPointerCapture(e.pointerId);
    this.hint();
    this.drawOverlay();
  }

  private move(e: PointerEvent) {
    this.hover = this.toTable(e);
    if (this.mode.kind === 'drawing') this.mode.b = this.snap(this.hover, this.mode.a).p;
    this.drawOverlay();
  }

  private up(e: PointerEvent) {
    if (this.mode.kind !== 'drawing') return;
    this.svg.releasePointerCapture(e.pointerId);
    const { a, b } = this.mode;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.004) {
      this.cancel();
      return;
    }
    this.mode = { kind: 'side', a, b };
    this.hint();
    this.drawOverlay();
  }
}
