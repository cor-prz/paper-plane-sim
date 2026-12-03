/**
 * Rigid folding kernel.
 *
 * The sheet is a set of faces. Each face is a convex polygon in *paper coordinates* (u, v) in metres,
 * u along the sheet's short side [0, width], v along the long side [0, height], plus a rigid
 * transform that places it in the body frame: X = R * [u, v, 0] + t.
 *
 * Every face is exactly ONE layer of paper. Stacked layers are simply coincident faces, so mass
 * distribution falls out naturally: a nose with 8 layers has 8 faces there.
 *
 * A fold = a line in 3D + which side moves + an angle. Faces crossing the line are cut in two
 * (a convex polygon cut by a line stays convex), and the pieces on the moving side are rotated
 * rigidly about the line. A 180 degree rotation is a flat fold; smaller angles open wings, bend
 * elevators, etc. Folding never creates or destroys paper.
 */
import { PaperSpec } from './paper';
import {
  Mat3, Vec2, Vec3, add, cross, dot, mat3FromAxisAngle, mat3Mul, mat3MulVec, norm, normalize, scale, sub,
} from '../math/vec';

export interface Face {
  id: number;
  /** Convex polygon in paper coordinates (m), counter-clockwise. */
  poly: Vec2[];
  /** Paper -> body rotation (row-major 3x3). */
  R: Mat3;
  /** Paper -> body translation. */
  t: Vec3;
}

export interface Sheet {
  paper: PaperSpec;
  faces: Face[];
}

export interface FoldOp {
  /** Any point on the fold line (body frame, m). */
  point: Vec3;
  /** Direction of the fold line. */
  axis: Vec3;
  /** A vector pointing to the side of the line that moves. */
  toward: Vec3;
  /** Rotation of the moving side about `axis`, radians, right-hand rule. */
  angle: number;
  /** Only faces for which this returns true take part (others neither move nor get cut). */
  select?: (face: Face, sheet: Sheet) => boolean;
}

const EPS = 1e-9;
let nextId = 1;

/**
 * Flat sheet lying in the horizontal plane: the long side (v) runs along body +x (v = height is the
 * front edge), u runs along +z (right), and the printed side faces up (+y). Centred on z = 0.
 */
export function createSheet(paper: PaperSpec): Sheet {
  const { width: W, height: H } = paper;
  // Columns: e_u -> +z, e_v -> +x, e_w (paper normal) -> +y. Proper rotation (det = +1).
  const R: Mat3 = [0, 1, 0, 0, 0, 1, 1, 0, 0];
  return {
    paper,
    faces: [{ id: nextId++, poly: [[0, 0], [W, 0], [W, H], [0, H]], R, t: [0, 0, -W / 2] }],
  };
}

export const faceToBody = (f: Face, p: Vec2): Vec3 => add(mat3MulVec(f.R, [p[0], p[1], 0]), f.t);
export const faceVertices = (f: Face): Vec3[] => f.poly.map((p) => faceToBody(f, p));
export const faceNormal = (f: Face): Vec3 => [f.R[2], f.R[5], f.R[8]];

export function polygonArea2(poly: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

export function polygonCentroid2(poly: Vec2[]): Vec2 {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const c = x1 * y2 - x2 * y1;
    a += c;
    cx += (x1 + x2) * c;
    cy += (y1 + y2) * c;
  }
  return a === 0 ? poly[0] : [cx / (3 * a), cy / (3 * a)];
}

/** Keep the part of a convex polygon where the affine function d(p) >= 0 (or <= 0 if keepNegative). */
function clipPolygon(poly: Vec2[], d: (p: Vec2) => number, keepNegative: boolean): Vec2[] {
  const out: Vec2[] = [];
  const sgn = keepNegative ? -1 : 1;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = sgn * d(a);
    const db = sgn * d(b);
    if (da >= 0) out.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  // Drop consecutive duplicates produced by vertices exactly on the line.
  return out.filter((p, i) => {
    const q = out[(i + 1) % out.length];
    return out.length < 2 || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-12;
  });
}

/** Apply one fold operation and return the new sheet (the input is not modified). */
export function fold(sheet: Sheet, op: FoldOp): Sheet {
  const axis = normalize(op.axis);
  // Normal of the cutting plane: the component of `toward` perpendicular to the fold line.
  const m = normalize(sub(op.toward, scale(axis, dot(op.toward, axis))));
  if (norm(m) === 0) throw new Error('fold: `toward` must not be parallel to the fold axis');
  const rot = mat3FromAxisAngle(axis, op.angle);
  // Rotation about the line through P: X' = rot X + (P - rot P)
  const shift = sub(op.point, mat3MulVec(rot, op.point));
  const moveFace = (f: Face, poly: Vec2[]): Face => ({
    id: nextId++,
    poly,
    R: mat3Mul(rot, f.R),
    t: add(mat3MulVec(rot, f.t), shift),
  });

  const faces: Face[] = [];
  for (const f of sheet.faces) {
    if (op.select && !op.select(f, sheet)) {
      faces.push(f);
      continue;
    }
    // Signed distance to the cutting plane, as an affine function of paper coordinates.
    const mu = f.R[0] * m[0] + f.R[3] * m[1] + f.R[6] * m[2];
    const mv = f.R[1] * m[0] + f.R[4] * m[1] + f.R[7] * m[2];
    const m0 = dot(sub(f.t, op.point), m);
    const d = (p: Vec2) => mu * p[0] + mv * p[1] + m0;
    const ds = f.poly.map(d);
    const max = Math.max(...ds);
    const min = Math.min(...ds);
    if (max <= EPS) {
      faces.push(f); // entirely on the static side
    } else if (min >= -EPS) {
      faces.push(moveFace(f, f.poly)); // entirely on the moving side
    } else {
      const stay = clipPolygon(f.poly, d, true);
      const go = clipPolygon(f.poly, d, false);
      if (stay.length >= 3 && Math.abs(polygonArea2(stay)) > 1e-12) faces.push({ ...f, id: nextId++, poly: stay });
      if (go.length >= 3 && Math.abs(polygonArea2(go)) > 1e-12) faces.push(moveFace(f, go));
    }
  }
  return { paper: sheet.paper, faces };
}

/**
 * Pick the sign of `angle` so that rotating `probe` about the line moves it toward `desired`.
 * Lets fold sequences be written as "fold this flap up" instead of reasoning about handedness.
 */
export function signedAngle(point: Vec3, axis: Vec3, probe: Vec3, desired: Vec3, angle: number): number {
  const a = normalize(axis);
  const r = sub(probe, point);
  // d/dθ of the rotated probe at θ = 0 is a × r
  return dot(cross(a, r), desired) >= 0 ? Math.abs(angle) : -Math.abs(angle);
}

/** Paper-coordinate centroid of a face: handy for selecting flaps by where they came from. */
export const faceOrigin = (f: Face): Vec2 => polygonCentroid2(f.poly);

export const totalPaperArea = (sheet: Sheet): number =>
  sheet.faces.reduce((s, f) => s + Math.abs(polygonArea2(f.poly)), 0);
