/**
 * Flat folding on a table: the model behind the interactive fold editor.
 *
 * The paper lies flat; every face is one layer with:
 *  - a convex polygon in paper coordinates (u, v), metres,
 *  - a 2D placement on the table: x = A [u, v] + t, with A orthogonal (det -1 = shown back-side up),
 *  - a stacking order `layer` (higher = on top),
 *  - `moves`: the fold steps that moved it (used later to open folds in 3D).
 *
 * Table coordinates: x to the right, y up the screen; the fresh sheet is centred on the origin
 * with its long side along y (the top edge at y = +H/2).
 *
 * A fold = a line + which side moves + valley/mountain + which layers. Moving pieces are
 * reflected across the line and restacked: a valley fold lays them reversed on top, a mountain
 * fold lays them reversed underneath. "Just one flap" folds only the paper connected to the
 * clicked layer on that side, and are refused if other layers would block it physically.
 */
import { PaperSpec } from './paper';
import { Vec2 } from '../math/vec';
import { polygonArea2, polygonCentroid2 } from './fold';

/** [a, b, c, d, tx, ty]: x = a u + b v + tx, y = c u + d v + ty */
export type Affine2 = [number, number, number, number, number, number];

export interface FlatFace {
  id: number;
  poly: Vec2[];
  m: Affine2;
  layer: number;
  moves: number[];
}

/** Where fold `step` left its crease, so it can be reopened in 3D. */
export interface Crease {
  step: number;
  /** Crease segment, in paper coordinates of a face on the static side. */
  a: Vec2;
  b: Vec2;
  /** Paper point just inside that static face (finds it again after later cuts). */
  probe: Vec2;
  /** Which side of that face's paper normal (+1 front / -1 back) the folded flap lies on. */
  flapSide: 1 | -1;
}

export interface FlatState {
  paper: PaperSpec;
  faces: FlatFace[];
  creases: Crease[];
}

export type FoldStep =
  | {
      kind: 'fold';
      /** A point on the fold line and its direction (table coordinates). */
      p: Vec2;
      d: Vec2;
      /** Side that moves: sign of cross(d, x - p). */
      side: 1 | -1;
      /** true: the flap comes up over the top. false (mountain): it goes underneath. */
      valley: boolean;
      /** If set, only the flap under this table point folds (topmost for valley, bottommost for mountain). */
      flapAt?: Vec2;
    }
  | { kind: 'flip' };

export const applyAffine = (m: Affine2, p: Vec2): Vec2 => [m[0] * p[0] + m[1] * p[1] + m[4], m[2] * p[0] + m[3] * p[1] + m[5]];
export const affineDet = (m: Affine2) => m[0] * m[3] - m[1] * m[2];
export const tablePoly = (f: FlatFace): Vec2[] => f.poly.map((p) => applyAffine(f.m, p));

let nextId = 1;

export function initialFlat(paper: PaperSpec): FlatState {
  const { width: W, height: H } = paper;
  return {
    paper,
    faces: [{ id: nextId++, poly: [[0, 0], [W, 0], [W, H], [0, H]], m: [1, 0, 0, 1, -W / 2, -H / 2], layer: 0, moves: [] }],
    creases: [],
  };
}

/** Which side of the line (p, d) a table point is on: +1, -1 (or 0 on the line). */
export function sideOf(p: Vec2, d: Vec2, x: Vec2): 1 | -1 | 0 {
  const s = d[0] * (x[1] - p[1]) - d[1] * (x[0] - p[0]);
  return s > 1e-12 ? 1 : s < -1e-12 ? -1 : 0;
}

// ------------------------------------------------------------------ geometry helpers

function clip(poly: Vec2[], d: (p: Vec2) => number, keep: 1 | -1): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = keep * d(a), db = keep * d(b);
    if (da >= 0) out.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out.filter((p, i) => {
    const q = out[(i + 1) % out.length];
    return out.length < 2 || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-12;
  });
}

/** Do two convex polygons overlap with positive area? (separating-axis test) */
export function convexOverlap(P: Vec2[], Q: Vec2[], tol = 1e-7): boolean {
  for (const poly of [P, Q]) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const nx = -(b[1] - a[1]), ny = b[0] - a[0];
      const len = Math.hypot(nx, ny);
      if (len < 1e-12) continue;
      let pMin = Infinity, pMax = -Infinity, qMin = Infinity, qMax = -Infinity;
      for (const v of P) { const s = (v[0] * nx + v[1] * ny) / len; pMin = Math.min(pMin, s); pMax = Math.max(pMax, s); }
      for (const v of Q) { const s = (v[0] * nx + v[1] * ny) / len; qMin = Math.min(qMin, s); qMax = Math.max(qMax, s); }
      if (Math.min(pMax, qMax) - Math.max(pMin, qMin) < tol) return false;
    }
  }
  return true;
}

/** Do two paper-space polygons share a stretch of edge (i.e. are they joined in the paper)? */
function sharesEdge(P: Vec2[], Q: Vec2[]): boolean {
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 1e-9) continue;
    const ux = ex / len, uy = ey / len;
    for (let j = 0; j < Q.length; j++) {
      const c = Q[j], d = Q[(j + 1) % Q.length];
      const dc = (c[0] - a[0]) * uy - (c[1] - a[1]) * ux;
      const dd = (d[0] - a[0]) * uy - (d[1] - a[1]) * ux;
      if (Math.abs(dc) > 1e-9 || Math.abs(dd) > 1e-9) continue;
      const tc = (c[0] - a[0]) * ux + (c[1] - a[1]) * uy;
      const td = (d[0] - a[0]) * ux + (d[1] - a[1]) * uy;
      const overlap = Math.min(len, Math.max(tc, td)) - Math.max(0, Math.min(tc, td));
      if (overlap > 1e-6) return true;
    }
  }
  return false;
}

export function pointInConvex(poly: Vec2[], p: Vec2, tol = 1e-9): boolean {
  const sgn = polygonArea2(poly) >= 0 ? 1 : -1;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (sgn * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) < -tol) return false;
  }
  return true;
}

// ------------------------------------------------------------------ steps

export type StepResult = { ok: true; state: FlatState; moved: FlatFace[] } | { ok: false; error: string };

export function applyStep(state: FlatState, step: FoldStep, index: number): StepResult {
  if (step.kind === 'flip') {
    // Turn the paper over left-to-right: mirror x, reverse the stack.
    const faces = state.faces.map((f) => ({
      ...f,
      m: [-f.m[0], -f.m[1], f.m[2], f.m[3], -f.m[4], f.m[5]] as Affine2,
      layer: -f.layer,
    }));
    return { ok: true, state: { ...state, faces }, moved: [] };
  }

  const len = Math.hypot(step.d[0], step.d[1]);
  if (len < 1e-9) return { ok: false, error: 'The fold line is too short.' };
  const dx = step.d[0] / len, dy = step.d[1] / len;
  const [px, py] = step.p;
  const sgn = step.side;

  // 1. Cut every face along the line (in paper coordinates).
  type Piece = { face: FlatFace; moving: boolean; partner?: number };
  const pieces: Piece[] = [];
  for (const f of state.faces) {
    const [a, b, c, d, tx, ty] = f.m;
    // s(u, v) = cross(dir, A[u v] + t - p), times the moving-side sign
    const cu = sgn * (dx * c - dy * a), cv = sgn * (dx * d - dy * b), c0 = sgn * (dx * (ty - py) - dy * (tx - px));
    const s = (q: Vec2) => cu * q[0] + cv * q[1] + c0;
    const vals = f.poly.map(s);
    const max = Math.max(...vals), min = Math.min(...vals);
    if (max <= 1e-9) pieces.push({ face: f, moving: false });
    else if (min >= -1e-9) pieces.push({ face: f, moving: true });
    else {
      const stay = clip(f.poly, s, -1);
      const go = clip(f.poly, s, 1);
      const okStay = stay.length >= 3 && Math.abs(polygonArea2(stay)) > 1e-12;
      const okGo = go.length >= 3 && Math.abs(polygonArea2(go)) > 1e-12;
      if (okStay && okGo) {
        pieces.push({ face: { ...f, id: nextId++, poly: stay, moves: [...f.moves] }, moving: false, partner: pieces.length + 1 });
        pieces.push({ face: { ...f, id: nextId++, poly: go, moves: [...f.moves] }, moving: true, partner: pieces.length - 1 });
      } else pieces.push({ face: f, moving: okGo });
    }
  }

  // 2. Which pieces actually move.
  const movingIdx = pieces.map((p, i) => (p.moving ? i : -1)).filter((i) => i >= 0);
  if (movingIdx.length === 0) return { ok: false, error: 'There is no paper on that side of the line.' };
  let selected = new Set(movingIdx);
  if (step.flapAt) {
    const under = movingIdx.filter((i) => pointInConvex(tablePoly(pieces[i].face), step.flapAt!, 1e-9));
    if (under.length === 0) return { ok: false, error: 'Click on the paper you want to fold.' };
    const pick = under.reduce((best, i) =>
      (step.valley ? pieces[i].face.layer > pieces[best].face.layer : pieces[i].face.layer < pieces[best].face.layer) ? i : best);
    // The flap is everything that has to come along with the clicked layer, until nothing changes:
    //  - paper joined to it on the moving side (it would tear otherwise),
    //  - layers lying in its path (above it for a valley fold, below for a mountain fold),
    //    such as flaps tucked inside it. Those can only be attached along the fold line itself.
    selected = new Set([pick]);
    const table = new Map(movingIdx.map((i) => [i, tablePoly(pieces[i].face)]));
    let changed = true;
    while (changed) {
      changed = false;
      for (const j of movingIdx) {
        if (selected.has(j)) continue;
        for (const i of selected) {
          const joined = sharesEdge(pieces[i].face.poly, pieces[j].face.poly);
          const inPath = (step.valley ? pieces[j].face.layer > pieces[i].face.layer : pieces[j].face.layer < pieces[i].face.layer)
            && convexOverlap(table.get(i)!, table.get(j)!);
          if (joined || inPath) {
            selected.add(j);
            changed = true;
            break;
          }
        }
      }
    }
  }

  // 3. Reflect the selected pieces across the line and restack them.
  const nx = -dy, ny = dx; // unit normal to the line
  const r00 = 1 - 2 * nx * nx, r01 = -2 * nx * ny, r11 = 1 - 2 * ny * ny;
  const sel = [...selected].map((i) => pieces[i].face);
  const allLayers = pieces.map((p) => p.face.layer);
  const selLayers = sel.map((f) => f.layer);
  const top = Math.max(...allLayers), bottom = Math.min(...allLayers);
  const selTop = Math.max(...selLayers), selBottom = Math.min(...selLayers);
  const moved: FlatFace[] = [];
  const faces: FlatFace[] = pieces.map((p, i) => {
    if (!selected.has(i)) return p.face;
    const f = p.face;
    const [a, b, c, d, tx, ty] = f.m;
    const ox = tx - px, oy = ty - py;
    const nf: FlatFace = {
      ...f,
      m: [r00 * a + r01 * c, r00 * b + r01 * d, r01 * a + r11 * c, r01 * b + r11 * d, r00 * ox + r01 * oy + px, r01 * ox + r11 * oy + py],
      layer: step.valley ? top + 1 + (selTop - f.layer) : bottom - 1 - (f.layer - selBottom),
      moves: [...f.moves, index],
    };
    moved.push(nf);
    return nf;
  });

  // 4. Remember the crease: a static piece that was joined to a moving piece along the line.
  let crease: Crease | undefined;
  const lineValue = (f: FlatFace, q: Vec2) => {
    const [x, y] = applyAffine(f.m, q);
    return dx * (y - py) - dy * (x - px);
  };
  const tryStatic = (s: FlatFace) => {
    const onLine = s.poly.filter((q) => Math.abs(lineValue(s, q)) < 1e-9);
    if (onLine.length < 2) return;
    let a = onLine[0], b = onLine[1], best = -1;
    for (const p of onLine) for (const q of onLine) {
      const dd = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (dd > best) { best = dd; a = p; b = q; }
    }
    if (best < 1e-6) return;
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const cen = polygonCentroid2(s.poly);
    const probe: Vec2 = [mid[0] + 0.2 * (cen[0] - mid[0]), mid[1] + 0.2 * (cen[1] - mid[1])];
    const det = affineDet(s.m) >= 0 ? 1 : -1;
    crease = { step: index, a, b, probe, flapSide: (step.valley ? det : -det) as 1 | -1 };
  };
  for (const i of selected) {
    const partner = pieces[i].partner;
    if (partner !== undefined && !selected.has(partner)) { tryStatic(pieces[partner].face); if (crease) break; }
  }
  if (!crease) {
    // The line ran along existing edges: look for a static piece joined to a moved one there.
    outer: for (const i of selected) for (let j = 0; j < pieces.length; j++) {
      if (selected.has(j) || !sharesEdge(pieces[i].face.poly, pieces[j].face.poly)) continue;
      tryStatic(pieces[j].face);
      if (crease) break outer;
    }
  }

  return { ok: true, state: { ...state, faces, creases: crease ? [...state.creases, crease] : state.creases }, moved };
}

export interface ReplayResult {
  state: FlatState;
  /** Index and message of the first step that could not be applied (later steps skipped). */
  error?: { step: number; message: string };
}

export function replay(paper: PaperSpec, steps: FoldStep[]): ReplayResult {
  let state = initialFlat(paper);
  for (let i = 0; i < steps.length; i++) {
    const r = applyStep(state, steps[i], i);
    if (!r.ok) return { state, error: { step: i, message: r.error } };
    state = r.state;
  }
  return { state };
}

export const flatPaperArea = (s: FlatState) => s.faces.reduce((a, f) => a + Math.abs(polygonArea2(f.poly)), 0);
