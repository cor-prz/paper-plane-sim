/**
 * Small SVG charts for the Compare tab: line (sweeps), grouped bars with spread (situations),
 * strip of throws (gusty air) and heat map (best throw).
 * Thin marks, hairline grid, legend handled by the caller, direct labels where they fit,
 * and a hover/keyboard tooltip on every chart. Text never takes the series colour.
 */
import { Spread } from '../sim/scenarios';

const NS = 'http://www.w3.org/2000/svg';
const INK = '#191919';
const INK2 = '#666666';
const GRID = '#e7e7e7';
const AXIS = '#c2c2c2';
const SURFACE = '#ffffff';

/** Categorical slots (fixed order; a plane keeps its slot). */
export const SERIES_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
/** Sequential blue, light to dark (100 ... 700). */
const RAMP = ['#cce3fd', '#b6d5f8', '#9dc8f7', '#84b9f3', '#6aabf1', '#519ced', '#338ced', '#257de0', '#2370cd', '#1b64be', '#1757ac', '#0f4a96', '#0e3d7e'];

export interface Axis {
  label: string;
  unit: string;
  digits: number;
  /** Show a + on positive values. */
  signed?: boolean;
}

export const fmt = (v: number, a: Pick<Axis, 'digits' | 'signed'>) =>
  `${a.signed && v > 0 ? '+' : ''}${(Math.abs(v) < 0.5 * 10 ** -a.digits ? 0 : v).toLocaleString('en-US', { minimumFractionDigits: a.digits, maximumFractionDigits: a.digits })}`.replace('-', '−');
const fmtU = (v: number, a: Axis) => `${fmt(v, a)} ${a.unit}`.replace(' °', '°');

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.append(e);
  return e;
}

function text(parent: Element, x: number, y: number, s: string, attrs: Record<string, string | number> = {}) {
  const t = el('text', { x, y, fill: INK2, 'font-size': 11.5, ...attrs }, parent);
  t.textContent = s;
  return t;
}

/** About `count` round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) hi = lo + 1;
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  // From the last tick at or below lo to the first at or above hi, so the data always fits.
  const out: number[] = [];
  const first = Math.floor(lo / step + 1e-9), last = Math.ceil(hi / step - 1e-9);
  for (let i = first; i <= last; i++) out.push(i * step);
  return out;
}

const stepDigits = (ticks: number[]) => {
  if (ticks.length < 2) return 0;
  const step = Math.abs(ticks[1] - ticks[0]);
  return step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step) - 1e-9));
};

// ------------------------------------------------------------------ tooltip

export interface TipRow { color?: string; value: string; name: string; note?: string }

class Tip {
  readonly box: HTMLDivElement;
  constructor(private host: HTMLElement) {
    this.box = document.createElement('div');
    this.box.className = 'chart-tip';
    this.box.hidden = true;
    host.append(this.box);
  }
  show(x: number, y: number, title: string, rows: TipRow[]) {
    const b = this.box;
    b.replaceChildren();
    const h = document.createElement('div');
    h.className = 'tip-title';
    h.textContent = title;
    b.append(h);
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'tip-row';
      if (r.color) {
        const k = document.createElement('i');
        k.className = 'tip-key';
        k.style.borderTopColor = r.color;
        row.append(k);
      }
      const v = document.createElement('b');
      v.textContent = r.value;
      const n = document.createElement('span');
      n.textContent = r.name + (r.note ? ` · ${r.note}` : '');
      row.append(v, n);
      b.append(row);
    }
    b.hidden = false;
    const W = this.host.clientWidth;
    const bw = b.offsetWidth, bh = b.offsetHeight;
    let left = x + 14;
    if (left + bw > W - 4) left = x - bw - 14;
    b.style.left = `${Math.max(4, left)}px`;
    b.style.top = `${Math.max(4, y - bh / 2)}px`;
  }
  hide() { this.box.hidden = true; }
}

function frame(host: HTMLElement, height: number) {
  host.replaceChildren();
  host.classList.add('chart');
  const width = Math.max(320, host.clientWidth);
  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' });
  host.append(svg);
  return { svg, width, tip: new Tip(host) };
}

const localXY = (host: HTMLElement, e: PointerEvent) => {
  const r = host.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};

// ------------------------------------------------------------------ line chart

export interface LineSeries {
  id: string;
  name: string;
  color: string;
  points: { x: number; y?: number; flipped?: boolean }[];
}

export function lineChart(host: HTMLElement, o: { series: LineSeries[]; x: Axis; y: Axis; marker?: { x: number; label: string }; label: string }) {
  const H = 360;
  const { svg, width, tip } = frame(host, H);
  svg.setAttribute('aria-label', o.label);
  const xs = o.series[0]?.points.map((p) => p.x) ?? [];
  if (!xs.length) return;
  const ys = o.series.flatMap((s) => s.points.map((p) => p.y).filter((v): v is number => v !== undefined));
  const yMax = Math.max(0.1, ...ys), yMin = Math.min(0, ...ys);
  const yt = niceTicks(yMin, yMax * 1.05);
  const narrow = width < 560;
  const nameW = narrow ? 0 : Math.min(150, Math.max(...o.series.map((s) => s.name.length)) * 6.6 + 14);
  const m = { l: 52, r: 18 + nameW, t: 28, b: 46 };
  const x0 = xs[0], x1 = xs[xs.length - 1];
  const sx = (v: number) => m.l + ((v - x0) / (x1 - x0 || 1)) * (width - m.l - m.r);
  const sy = (v: number) => H - m.b - ((v - yt[0]) / (yt[yt.length - 1] - yt[0])) * (H - m.t - m.b);

  const yd = Math.max(stepDigits(yt), 0);
  for (const v of yt) {
    el('line', { x1: m.l, x2: width - m.r, y1: sy(v), y2: sy(v), stroke: v === 0 ? AXIS : GRID, 'stroke-width': 1 }, svg);
    text(svg, m.l - 8, sy(v) + 4, fmt(v, { digits: yd }), { 'text-anchor': 'end', class: 'num' });
  }
  text(svg, 4, 14, `${o.y.label} (${o.y.unit})`);
  const xt = niceTicks(x0, x1, Math.max(3, Math.floor((width - m.l - m.r) / 70)));
  const xd = stepDigits(xt);
  for (const v of xt) {
    if (v < x0 - 1e-9 || v > x1 + 1e-9) continue;
    el('line', { x1: sx(v), x2: sx(v), y1: H - m.b, y2: H - m.b + 4, stroke: AXIS }, svg);
    text(svg, sx(v), H - m.b + 18, fmt(v, { digits: xd, signed: o.x.signed }), { 'text-anchor': 'middle', class: 'num' });
  }
  text(svg, (m.l + width - m.r) / 2, H - 8, `${o.x.label} (${o.x.unit})`, { 'text-anchor': 'middle' });
  if (o.marker && o.marker.x >= x0 && o.marker.x <= x1) {
    el('line', { x1: sx(o.marker.x), x2: sx(o.marker.x), y1: m.t - 6, y2: H - m.b, stroke: '#9c9c9c', 'stroke-width': 1 }, svg);
    text(svg, sx(o.marker.x) + 5, m.t - 2, o.marker.label, { fill: INK2, 'font-size': 11 });
  }

  // Lines, flipped throws (hollow), and each plane's best result (filled, with a surface ring).
  const ends: { y: number; name: string }[] = [];
  for (const s of o.series) {
    let d = '';
    let pen = false;
    for (const p of s.points) {
      if (p.y === undefined) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`;
      pen = true;
    }
    el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    for (const p of s.points) {
      if (p.flipped && p.y !== undefined) el('circle', { cx: sx(p.x), cy: sy(p.y), r: 3.5, fill: SURFACE, stroke: s.color, 'stroke-width': 2 }, svg);
    }
    const def = s.points.filter((p) => p.y !== undefined);
    const steady = def.filter((p) => !p.flipped);
    if (steady.length) {
      const best = steady.reduce((a, b) => (b.y! > a.y! ? b : a));
      el('circle', { cx: sx(best.x), cy: sy(best.y!), r: 5, fill: s.color, stroke: SURFACE, 'stroke-width': 2 }, svg);
    }
    if (def.length) ends.push({ y: sy(def[def.length - 1].y!), name: s.name });
  }
  // End labels only when they don't collide (otherwise the legend and tooltip carry the names).
  const sorted = [...ends].sort((a, b) => a.y - b.y);
  if (!narrow && sorted.every((e, i) => i === 0 || e.y - sorted[i - 1].y >= 14)) {
    for (const e of ends) text(svg, width - m.r + 8, e.y + 4, e.name, { fill: INK, 'font-size': 12 });
  }

  // Crosshair + tooltip listing every plane at that x.
  const cross = el('line', { y1: m.t - 6, y2: H - m.b, stroke: INK, 'stroke-width': 1, opacity: 0, 'pointer-events': 'none' }, svg);
  const dots = el('g', { 'pointer-events': 'none' }, svg);
  let idx = -1;
  const showAt = (i: number, py?: number) => {
    idx = Math.max(0, Math.min(xs.length - 1, i));
    const X = sx(xs[idx]);
    cross.setAttribute('x1', String(X));
    cross.setAttribute('x2', String(X));
    cross.setAttribute('opacity', '0.35');
    dots.replaceChildren();
    const rows: { y: number; row: TipRow }[] = [];
    for (const s of o.series) {
      const p = s.points[idx];
      if (p?.y === undefined) continue;
      el('circle', { cx: X, cy: sy(p.y), r: 4.5, fill: s.color, stroke: SURFACE, 'stroke-width': 2 }, dots);
      rows.push({ y: p.y, row: { color: s.color, value: fmtU(p.y, o.y), name: s.name, note: p.flipped ? 'flipped over' : undefined } });
    }
    rows.sort((a, b) => b.y - a.y);
    tip.show(X, py ?? H / 2, `${o.x.label}: ${fmtU(xs[idx], o.x)}`, rows.map((r) => r.row));
  };
  const hit = el('rect', { x: m.l, y: m.t - 6, width: width - m.l - m.r, height: H - m.t - m.b + 6, fill: 'transparent' }, svg);
  hit.addEventListener('pointermove', (e) => {
    const [px, py] = localXY(host, e);
    let best = 0;
    xs.forEach((v, i) => { if (Math.abs(sx(v) - px) < Math.abs(sx(xs[best]) - px)) best = i; });
    showAt(best, py);
  });
  const clear = () => { cross.setAttribute('opacity', '0'); dots.replaceChildren(); tip.hide(); };
  hit.addEventListener('pointerleave', clear);
  svg.setAttribute('tabindex', '0');
  svg.addEventListener('focus', () => showAt(idx < 0 ? Math.floor(xs.length / 2) : idx));
  svg.addEventListener('blur', clear);
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); showAt(idx + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); showAt(idx - 1); }
  });
}

// ------------------------------------------------------------------ grouped bars with spread

export interface BarGroup {
  label: string;
  detail: string;
  bars: { seriesId: string; spread?: Spread; flips?: number }[];
}

export function barChart(host: HTMLElement, o: { groups: BarGroup[]; series: { id: string; name: string; color: string }[]; axis: Axis; label: string }) {
  const bar = 14, gap = 2, groupGap = 22;
  const nb = o.series.length;
  const narrow = host.clientWidth < 560;
  const head = narrow ? 34 : 0; // narrow: the situation's name sits above its bars
  const groupH = Math.max(narrow ? 0 : 34, nb * bar + (nb - 1) * gap) + head;
  const m = { l: narrow ? 0 : 214, r: 48, t: 10, b: 46 };
  const H = m.t + m.b + o.groups.length * groupH + (o.groups.length - 1) * groupGap;
  const { svg, width, tip } = frame(host, H);
  svg.setAttribute('aria-label', o.label);
  const vals = o.groups.flatMap((g) => g.bars.flatMap((b) => (b.spread ? [b.spread.median, b.spread.p90] : [])));
  const xt = niceTicks(0, Math.max(0.5, ...vals) * 1.04);
  const sx = (v: number) => m.l + (v / xt[xt.length - 1]) * (width - m.l - m.r);
  const xd = stepDigits(xt);
  for (const v of xt) {
    el('line', { x1: sx(v), x2: sx(v), y1: m.t, y2: H - m.b, stroke: v === 0 ? AXIS : GRID }, svg);
    text(svg, sx(v), H - m.b + 18, fmt(v, { digits: xd }), { 'text-anchor': 'middle', class: 'num' });
  }
  text(svg, (m.l + width - m.r) / 2, H - 8, `${o.axis.label} (${o.axis.unit})`, { 'text-anchor': 'middle' });

  o.groups.forEach((g, gi) => {
    const gy = m.t + gi * (groupH + groupGap);
    const lineY = narrow ? gy + 11 : gy + groupH / 2 - 3;
    text(svg, 0, lineY, g.label, { fill: INK, 'font-size': 12.5 });
    text(svg, 0, lineY + 16, g.detail, { 'font-size': 11.5 });
    g.bars.forEach((b, bi) => {
      const s = o.series.find((x) => x.id === b.seriesId)!;
      const y = gy + head + (groupH - head - (nb * bar + (nb - 1) * gap)) / 2 + bi * (bar + gap);
      if (!b.spread) return;
      const sp = b.spread;
      const x1 = sx(Math.max(0, sp.median));
      const w = Math.max(0, x1 - m.l);
      const r = Math.min(4, w);
      // 4 px rounded data end, square at the baseline.
      el('path', {
        d: `M${m.l},${y}H${x1 - r}Q${x1},${y} ${x1},${y + r}V${y + bar - r}Q${x1},${y + bar} ${x1 - r},${y + bar}H${m.l}Z`,
        fill: s.color,
      }, svg);
      if (sp.n > 1) {
        const a = sx(sp.p10), c = sx(sp.p90), cy = y + bar / 2;
        el('line', { x1: a, x2: c, y1: cy, y2: cy, stroke: INK, 'stroke-width': 1.5, opacity: 0.6 }, svg);
        for (const xx of [a, c]) el('line', { x1: xx, x2: xx, y1: cy - 4, y2: cy + 4, stroke: INK, 'stroke-width': 1.5, opacity: 0.6 }, svg);
      }
      // Values in their own column, so a value is never mistaken for the whisker's end.
      text(svg, width - 4, y + bar / 2 + 4, fmt(sp.median, o.axis), { class: 'num', 'font-size': 11.5, fill: INK, 'text-anchor': 'end' });
      const hit = el('rect', { x: 0, y: y - gap / 2, width, height: bar + gap, fill: 'transparent' }, svg);
      const rows: TipRow[] = [{ color: s.color, value: fmtU(sp.median, o.axis), name: s.name, note: sp.n > 1 ? 'median' : undefined }];
      if (sp.n > 1) {
        rows.push({ value: `${fmt(sp.p10, o.axis)}–${fmtU(sp.p90, o.axis)}`, name: `8 throws in 10 (of ${sp.n})` });
        if (b.flips) rows.push({ value: `${b.flips} of ${sp.n}`, name: 'flipped over' });
      } else if (b.flips) rows.push({ value: 'flipped over', name: '' });
      hit.addEventListener('pointermove', (e) => { const [px, py] = localXY(host, e); tip.show(px, py, g.label, rows); });
      hit.addEventListener('pointerleave', () => tip.hide());
    });
  });
}

// ------------------------------------------------------------------ strip of throws

export interface StripRow {
  id: string;
  name: string;
  color: string;
  values: (number | undefined)[];
  flipped: boolean[];
}

export function stripChart(host: HTMLElement, o: { rows: StripRow[]; axis: Axis; label: string }) {
  const narrow = host.clientWidth < 560;
  const rowH = narrow ? 96 : 70;
  const m = { l: narrow ? 8 : 150, r: narrow ? 8 : 170, t: 8, b: 46 };
  const H = m.t + m.b + o.rows.length * rowH;
  const { svg, width, tip } = frame(host, H);
  svg.setAttribute('aria-label', o.label);
  const all = o.rows.flatMap((r) => r.values.filter((v): v is number => v !== undefined));
  const xt = niceTicks(0, Math.max(0.5, ...all) * 1.03);
  const sx = (v: number) => m.l + (v / xt[xt.length - 1]) * (width - m.l - m.r);
  const xd = stepDigits(xt);
  for (const v of xt) {
    el('line', { x1: sx(v), x2: sx(v), y1: m.t, y2: H - m.b, stroke: v === 0 ? AXIS : GRID }, svg);
    text(svg, sx(v), H - m.b + 18, fmt(v, { digits: xd }), { 'text-anchor': 'middle', class: 'num' });
  }
  text(svg, (m.l + width - m.r) / 2, H - 8, `${o.axis.label} (${o.axis.unit}), one dot per throw`, { 'text-anchor': 'middle' });

  o.rows.forEach((r, ri) => {
    const cy = m.t + ri * rowH + (narrow ? 60 : rowH / 2);
    text(svg, 0, narrow ? cy - 40 : cy + 4, r.name, { fill: INK, 'font-size': 12.5 });
    const defined = r.values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== undefined);
    if (!defined.length) return;
    const sorted = defined.map((p) => p.v).sort((a, b) => a - b);
    const q = (p: number) => { const i = p * (sorted.length - 1); const lo = Math.floor(i); return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo); };
    const med = q(0.5);
    el('rect', { x: sx(q(0.25)), y: cy - 20, width: Math.max(1, sx(q(0.75)) - sx(q(0.25))), height: 40, fill: r.color, opacity: 0.1, rx: 4 }, svg);
    // Deterministic jitter so dots at the same distance stay visible.
    const pos = defined.map(({ v, i }) => ({ v, i, x: sx(v), y: cy + (((i * 7919) % 23) / 22 - 0.5) * 30 }));
    for (const p of pos) {
      el('circle', r.flipped[p.i]
        ? { cx: p.x, cy: p.y, r: 4, fill: SURFACE, stroke: r.color, 'stroke-width': 2 }
        : { cx: p.x, cy: p.y, r: 4, fill: r.color, stroke: SURFACE, 'stroke-width': 1.5 }, svg);
    }
    el('line', { x1: sx(med), x2: sx(med), y1: cy - 22, y2: cy + 22, stroke: INK, 'stroke-width': 2 }, svg);
    const flips = defined.filter((p) => r.flipped[p.i]).length;
    const summary = `${fmt(q(0.1), o.axis)}–${fmtU(q(0.9), o.axis)} · ${flips} flipped`;
    if (narrow) {
      text(svg, width, cy - 40, `median ${fmtU(med, o.axis)} · ${summary}`, { 'font-size': 11, 'text-anchor': 'end' });
    } else {
      text(svg, width - m.r + 12, cy - 2, `median ${fmtU(med, o.axis)}`, { fill: INK, 'font-size': 12 });
      text(svg, width - m.r + 12, cy + 14, summary, { 'font-size': 11 });
    }

    const ring = el('circle', { r: 6, fill: 'none', stroke: INK, 'stroke-width': 1.5, opacity: 0, 'pointer-events': 'none' }, svg);
    const hit = el('rect', { x: m.l - 8, y: cy - rowH / 2, width: width - m.l - m.r + 16, height: rowH, fill: 'transparent' }, svg);
    hit.addEventListener('pointermove', (e) => {
      const [px, py] = localXY(host, e);
      const p = pos.reduce((a, b) => (Math.hypot(b.x - px, b.y - py) < Math.hypot(a.x - px, a.y - py) ? b : a));
      ring.setAttribute('cx', String(p.x));
      ring.setAttribute('cy', String(p.y));
      ring.setAttribute('opacity', '1');
      tip.show(p.x, p.y, `${r.name}, throw ${p.i + 1}`, [{ color: r.color, value: fmtU(p.v, o.axis), name: `gust pattern ${p.i + 1}`, note: r.flipped[p.i] ? 'flipped over' : undefined }]);
    });
    hit.addEventListener('pointerleave', () => { ring.setAttribute('opacity', '0'); tip.hide(); });
  });
}

// ------------------------------------------------------------------ heat map

/** Colour on the sequential blue ramp for t in [0, 1]. */
export function rampColor(t: number): string {
  const x = Math.max(0, Math.min(1, t)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(x)), f = x - i;
  const a = parseInt(RAMP[i].slice(1), 16), b = parseInt(RAMP[i + 1].slice(1), 16);
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - f) + ((b >> s) & 255) * f);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

export function heatmap(host: HTMLElement, o: {
  xs: number[]; ys: number[]; values: (number | undefined)[]; flipped: boolean[];
  x: Axis; y: Axis; value: Axis; label: string;
  /** Cell to ring, and what the ring means. */
  best?: { index: number; label: string };
}) {
  const m = { l: 56, r: 16, t: 10, b: 90 };
  const width0 = Math.max(320, host.clientWidth);
  const cw = Math.min(56, (width0 - m.l - m.r) / o.xs.length);
  const ch = Math.min(28, cw * 0.62);
  const H = m.t + m.b + ch * o.ys.length;
  const { svg, tip } = frame(host, H);
  svg.setAttribute('aria-label', o.label);
  const defined = o.values.filter((v): v is number => v !== undefined);
  const vMax = Math.max(0.01, ...defined);
  const best = o.best?.index ?? -1;
  const nx = o.xs.length, ny = o.ys.length;
  const cx = (i: number) => m.l + i * cw;
  const cy = (j: number) => m.t + (ny - 1 - j) * ch; // first y at the bottom

  for (let j = 0; j < ny; j++) {
    text(svg, m.l - 8, cy(j) + ch / 2 + 4, fmt(o.ys[j], o.y), { 'text-anchor': 'end', class: 'num' });
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const v = o.values[k];
      const fill = v === undefined ? '#f3f3f3' : rampColor(v / vMax);
      const rect = el('rect', { x: cx(i) + 1, y: cy(j) + 1, width: cw - 2, height: ch - 2, rx: 2, fill }, svg);
      if (v !== undefined && o.flipped[k]) {
        el('circle', { cx: cx(i) + cw / 2, cy: cy(j) + ch / 2, r: 3, fill: 'none', stroke: v / vMax > 0.55 ? SURFACE : INK, 'stroke-width': 1.5, 'pointer-events': 'none' }, svg);
      }
      rect.addEventListener('pointermove', (e) => {
        const [px, py] = localXY(host, e);
        rect.setAttribute('stroke', INK);
        rect.setAttribute('stroke-width', '1');
        tip.show(px, py, `${fmtU(o.xs[i], o.x)}, ${fmtU(o.ys[j], o.y)}`, v === undefined ? [] : [{ value: fmtU(v, o.value), name: o.value.label.toLowerCase(), note: o.flipped[k] ? 'flipped over' : undefined }]);
      });
      rect.addEventListener('pointerleave', () => { rect.removeAttribute('stroke'); tip.hide(); });
    }
  }
  if (best >= 0) {
    const i = best % nx, j = Math.floor(best / nx);
    el('rect', { x: cx(i) + 1, y: cy(j) + 1, width: cw - 2, height: ch - 2, rx: 2, fill: 'none', stroke: INK, 'stroke-width': 2.5, 'pointer-events': 'none' }, svg);
  }
  const step = Math.ceil(nx / Math.max(3, Math.floor((nx * cw) / 44)));
  for (let i = 0; i < nx; i += step) text(svg, cx(i) + cw / 2, m.t + ny * ch + 16, fmt(o.xs[i], o.x), { 'text-anchor': 'middle', class: 'num' });
  text(svg, m.l + (nx * cw) / 2, m.t + ny * ch + 36, `${o.x.label} (${o.x.unit})`, { 'text-anchor': 'middle' });
  text(svg, 4, m.t + ny * ch + 36, `↑ ${o.y.label}`, { 'font-size': 11 });

  // Scale legend.
  const ly = m.t + ny * ch + 58, lw = 180;
  const grad = el('linearGradient', { id: 'heat-grad' }, el('defs', {}, svg));
  RAMP.forEach((c, i) => el('stop', { offset: `${(i / (RAMP.length - 1)) * 100}%`, 'stop-color': c }, grad));
  text(svg, m.l, ly + 10, `${o.value.label} (${o.value.unit})`, { fill: INK2 });
  const gx = m.l + 130;
  el('rect', { x: gx, y: ly, width: lw, height: 10, rx: 2, fill: 'url(#heat-grad)' }, svg);
  text(svg, gx, ly + 24, '0', { class: 'num', 'text-anchor': 'start' });
  text(svg, gx + lw, ly + 24, fmt(vMax, o.value), { class: 'num', 'text-anchor': 'end' });
  const kx = gx + lw + 24;
  el('rect', { x: kx, y: ly - 1, width: 16, height: 12, rx: 2, fill: 'none', stroke: INK, 'stroke-width': 2 }, svg);
  const bl = text(svg, kx + 22, ly + 10, o.best?.label ?? 'best', { fill: INK2 });
  const fx = kx + 22 + (bl.getComputedTextLength?.() || 60) + 18;
  el('circle', { cx: fx, cy: ly + 5, r: 3, fill: 'none', stroke: INK, 'stroke-width': 1.5 }, svg);
  text(svg, fx + 8, ly + 10, 'flipped over', { fill: INK2 });
}

// ------------------------------------------------------------------ flight path (Validate tab)

export interface PathSeries {
  id: string;
  name: string;
  color: string;
  t: number[];
  x: number[];
  h: number[];
}

/** Value of a time series at time t (linear), or undefined outside it. */
function atTime(s: { t: number[]; x: number[]; h: number[] }, t: number): [number, number] | undefined {
  const n = s.t.length;
  if (!n || t < s.t[0] - 1e-9 || t > s.t[n - 1] + 1e-9) return undefined;
  let i = 0;
  while (i < n - 2 && s.t[i + 1] < t) i++;
  const a = s.t[i], b = s.t[Math.min(i + 1, n - 1)];
  const u = b > a ? Math.max(0, Math.min(1, (t - a) / (b - a))) : 0;
  return [s.x[i] + (s.x[Math.min(i + 1, n - 1)] - s.x[i]) * u, s.h[i] + (s.h[Math.min(i + 1, n - 1)] - s.h[i]) * u];
}

/**
 * Height against distance at true proportions: measured points as dots, model flights as lines.
 * `startUntil`: the measured points before this time were used to measure the throw (shaded).
 */
export function pathChart(host: HTMLElement, o: { measured: { t: number[]; x: number[]; h: number[] }; models: PathSeries[]; startUntil?: number; label: string }) {
  const width0 = Math.max(320, host.clientWidth);
  const m = { l: 48, r: 16, t: 26, b: 46 };
  const all = [o.measured, ...o.models];
  const xs = all.flatMap((s) => s.x), hs = all.flatMap((s) => s.h);
  const xMin = Math.min(0, ...xs), xMax = Math.max(1, ...xs);
  const hMax = Math.max(0.5, ...hs);
  const xt = niceTicks(xMin, xMax, Math.max(3, Math.floor((width0 - m.l - m.r) / 70)));
  const k = (width0 - m.l - m.r) / (xt[xt.length - 1] - xt[0]); // px per metre, same on both axes
  let yt = niceTicks(0, hMax * 1.05, 4);
  let H = m.t + m.b + k * (yt[yt.length - 1] - yt[0]);
  if (H < 240) { // too flat to read: give height more room (the axes stay labelled)
    yt = niceTicks(0, hMax * 1.05, 4);
    H = 240;
  }
  const { svg, width, tip } = frame(host, Math.min(H, 520));
  const Hh = Math.min(H, 520);
  svg.setAttribute('aria-label', o.label);
  const sx = (v: number) => m.l + ((v - xt[0]) / (xt[xt.length - 1] - xt[0])) * (width - m.l - m.r);
  const sy = (v: number) => Hh - m.b - ((v - yt[0]) / (yt[yt.length - 1] - yt[0])) * (Hh - m.t - m.b);
  const yd = stepDigits(yt), xd = stepDigits(xt);
  for (const v of yt) {
    el('line', { x1: m.l, x2: width - m.r, y1: sy(v), y2: sy(v), stroke: v === 0 ? AXIS : GRID }, svg);
    text(svg, m.l - 8, sy(v) + 4, fmt(v, { digits: yd }), { 'text-anchor': 'end', class: 'num' });
  }
  for (const v of xt) {
    el('line', { x1: sx(v), x2: sx(v), y1: Hh - m.b, y2: Hh - m.b + 4, stroke: AXIS }, svg);
    text(svg, sx(v), Hh - m.b + 18, fmt(v, { digits: xd }), { 'text-anchor': 'middle', class: 'num' });
  }
  text(svg, 4, 14, 'Height (m)');
  text(svg, (m.l + width - m.r) / 2, Hh - 8, 'Distance from the release (m)', { 'text-anchor': 'middle' });

  const meas = o.measured;
  if (o.startUntil !== undefined && meas.t.length) {
    const end = atTime(meas, Math.min(o.startUntil, meas.t[meas.t.length - 1]));
    if (end) {
      el('rect', { x: sx(Math.min(0, end[0])), y: m.t, width: Math.abs(sx(end[0]) - sx(0)), height: Hh - m.t - m.b, fill: '#f1f1f1' }, svg);
      text(svg, sx(0) + 4, m.t + 12, 'throw measured here', { 'font-size': 11 });
    }
  }
  for (const s of o.models) {
    const d = s.x.map((x, i) => `${i ? 'L' : 'M'}${sx(x).toFixed(1)},${sy(s.h[i]).toFixed(1)}`).join('');
    el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    const n = s.x.length - 1;
    if (n >= 0) el('circle', { cx: sx(s.x[n]), cy: sy(s.h[n]), r: 4, fill: s.color, stroke: SURFACE, 'stroke-width': 2 }, svg);
  }
  const dots = meas.x.map((x, i) => ({ X: sx(x), Y: sy(meas.h[i]), i }));
  for (const p of dots) el('circle', { cx: p.X, cy: p.Y, r: 3, fill: INK, stroke: SURFACE, 'stroke-width': 1 }, svg);

  // Hover: the nearest measured point, and where each model was at that moment.
  const ring = el('circle', { r: 6, fill: 'none', stroke: INK, 'stroke-width': 1.5, opacity: 0, 'pointer-events': 'none' }, svg);
  const ghosts = el('g', { 'pointer-events': 'none' }, svg);
  let idx = -1;
  const show = (i: number) => {
    if (!dots.length) return;
    idx = Math.max(0, Math.min(dots.length - 1, i));
    const p = dots[idx];
    ring.setAttribute('cx', String(p.X));
    ring.setAttribute('cy', String(p.Y));
    ring.setAttribute('opacity', '1');
    ghosts.replaceChildren();
    const t = meas.t[idx];
    const rows: TipRow[] = [{ value: `${fmt(meas.x[idx], { digits: 2 })} m, ${fmt(meas.h[idx], { digits: 2 })} m up`, name: 'video' }];
    for (const s of o.models) {
      const q = atTime(s, t);
      if (!q) { rows.push({ color: s.color, value: 'landed', name: s.name }); continue; }
      el('circle', { cx: sx(q[0]), cy: sy(q[1]), r: 4.5, fill: s.color, stroke: SURFACE, 'stroke-width': 2 }, ghosts);
      const miss = Math.hypot(q[0] - meas.x[idx], q[1] - meas.h[idx]);
      rows.push({ color: s.color, value: `${fmt(q[0], { digits: 2 })} m, ${fmt(q[1], { digits: 2 })} m up`, name: s.name, note: `${Math.round(miss * 100)} cm away` });
    }
    tip.show(p.X, p.Y, `${fmt(t, { digits: 2 })} s after release`, rows);
  };
  const hit = el('rect', { x: m.l, y: m.t, width: width - m.l - m.r, height: Hh - m.t - m.b, fill: 'transparent' }, svg);
  hit.addEventListener('pointermove', (e) => {
    const [px, py] = localXY(host, e);
    let best = 0;
    dots.forEach((p, i) => { if (Math.hypot(p.X - px, p.Y - py) < Math.hypot(dots[best].X - px, dots[best].Y - py)) best = i; });
    show(best);
  });
  const clear = () => { ring.setAttribute('opacity', '0'); ghosts.replaceChildren(); tip.hide(); };
  hit.addEventListener('pointerleave', clear);
  svg.setAttribute('tabindex', '0');
  svg.addEventListener('focus', () => show(idx < 0 ? 0 : idx));
  svg.addEventListener('blur', clear);
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); show(idx + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(idx - 1); }
  });
}

// ------------------------------------------------------------------ before / after per row

export interface DumbbellRow {
  label: string;
  detail?: string;
  /** One value per series (undefined = not available). */
  values: (number | undefined)[];
}

/** Each row's value for every series on one line, joined, with zero marked: model error before and after. */
export function dumbbellChart(host: HTMLElement, o: { rows: DumbbellRow[]; series: { name: string; color: string }[]; axis: Axis; label: string }) {
  const narrow = host.clientWidth < 560;
  const rowH = narrow ? 44 : 30;
  const m = { l: narrow ? 8 : 170, r: 16, t: 8, b: 46 };
  const H = m.t + m.b + o.rows.length * rowH;
  const { svg, width, tip } = frame(host, H);
  svg.setAttribute('aria-label', o.label);
  const vals = o.rows.flatMap((r) => r.values.filter((v): v is number => v !== undefined));
  const lim = Math.max(0.1, ...vals.map(Math.abs)) * 1.08;
  const xt = niceTicks(-lim, lim, narrow ? 4 : 6);
  const sx = (v: number) => m.l + ((v - xt[0]) / (xt[xt.length - 1] - xt[0])) * (width - m.l - m.r);
  const xd = stepDigits(xt);
  for (const v of xt) {
    el('line', { x1: sx(v), x2: sx(v), y1: m.t, y2: H - m.b, stroke: Math.abs(v) < 1e-9 ? '#9c9c9c' : GRID, 'stroke-width': Math.abs(v) < 1e-9 ? 1.5 : 1 }, svg);
    text(svg, sx(v), H - m.b + 18, fmt(v, { digits: xd, signed: true }), { 'text-anchor': 'middle', class: 'num' });
  }
  text(svg, (m.l + width - m.r) / 2, H - 8, `${o.axis.label} (${o.axis.unit})`, { 'text-anchor': 'middle' });
  o.rows.forEach((r, ri) => {
    const cy = m.t + ri * rowH + (narrow ? rowH - 12 : rowH / 2);
    text(svg, 0, narrow ? cy - 14 : cy + 4, r.label, { fill: INK, 'font-size': 12 });
    const pts = r.values.map((v, i) => (v === undefined ? undefined : { x: sx(v), i })).filter((p): p is { x: number; i: number } => !!p);
    if (pts.length > 1) {
      const xs = pts.map((p) => p.x);
      el('line', { x1: Math.min(...xs), x2: Math.max(...xs), y1: cy, y2: cy, stroke: '#c2c2c2', 'stroke-width': 2 }, svg);
    }
    for (const p of pts) el('circle', { cx: p.x, cy, r: 5, fill: o.series[p.i].color, stroke: SURFACE, 'stroke-width': 2 }, svg);
    const hit = el('rect', { x: 0, y: cy - rowH / 2, width, height: rowH, fill: 'transparent' }, svg);
    hit.addEventListener('pointermove', (e) => {
      const [px, py] = localXY(host, e);
      tip.show(px, py, r.detail ? `${r.label}: ${r.detail}` : r.label, r.values.map((v, i) => ({
        color: o.series[i].color, value: v === undefined ? '—' : fmtU(v, { ...o.axis, signed: true }), name: o.series[i].name,
      })));
    });
    hit.addEventListener('pointerleave', () => tip.hide());
  });
}
