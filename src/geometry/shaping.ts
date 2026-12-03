/**
 * From a flat-folded stack to a 3D plane ready to fly.
 *
 * 1. Lift the flat faces into 3D (all coplanar on the table).
 * 2. Open chosen folds part-way. Fold k is reopened by rotating every face it moved about its
 *    crease, located through a face on the static side. Folds are opened in step order, so
 *    opening the centre fold carries the wing folds along with it, as with real paper.
 *    A fold is locked (cannot open) when a later fold went through its flap and the rest of
 *    the paper together.
 * 3. Orient: "up" is the normal of the largest flat surfaces (the wings), with the keel hanging
 *    below; the nose is along the long axis, at the end the centre of gravity is closest to.
 * 4. Bend elevators: the rear strip of every wing surface is bent trailing edge up.
 */
import { PaperSpec } from './paper';
import { Crease, FlatState, affineDet, pointInConvex } from './flat';
import { Face, fold, faceNormal, faceToBody, faceVertices, signedAngle } from './fold';
import { FoldedShape, makeFacet } from './shape';
import { buildLattice } from '../physics/aero/lattice';
import { computeMassProperties } from '../physics/mass';
import { symEig3 } from '../math/eig';
import {
  Mat3, Vec3, add, cross, dot, mat3FromAxisAngle, mat3Mul, mat3MulVec, normalize, rad, scale, sub,
} from '../math/vec';

export interface ShapeParams {
  /** Fold angle per step index, degrees: 180 = folded flat (default), 0 = fully opened. */
  angles: Record<number, number>;
  elevatorDeg: number;
  /** Width of the bent strip (m). */
  elevatorChord: number;
  turnAround: boolean;
  upsideDown: boolean;
}

export const DEFAULT_SHAPE: ShapeParams = { angles: {}, elevatorDeg: 0, elevatorChord: 0.015, turnAround: false, upsideDown: false };

export interface FoldInfo {
  step: number;
  /** Can this fold be opened? */
  openable: boolean;
  /** Fraction of the paper area this fold moved. */
  share: number;
}

export interface ShapedDesign {
  shape: FoldedShape;
  folds: FoldInfo[];
  warnings: string[];
}

type SFace = Face & { moves: number[] };

/** Table (x right, y up-screen, z out of the table) -> body-like 3D (x forward, y up, z right). */
const TABLE_TO_3D: Mat3 = [0, 1, 0, 0, 0, 1, 1, 0, 0];

function liftTo3D(state: FlatState): SFace[] {
  return state.faces.map((f) => {
    const [a, b, c, d, tx, ty] = f.m;
    const det = affineDet(f.m) >= 0 ? 1 : -1;
    const Rt: Mat3 = [a, b, 0, c, d, 0, 0, 0, det];
    return { id: f.id, poly: f.poly, R: mat3Mul(TABLE_TO_3D, Rt), t: mat3MulVec(TABLE_TO_3D, [tx, ty, 0]), moves: f.moves };
  });
}

function rotateFaces(faces: SFace[], pick: (f: SFace) => boolean, point: Vec3, axis: Vec3, angle: number): SFace[] {
  const rot = mat3FromAxisAngle(axis, angle);
  const shift = sub(point, mat3MulVec(rot, point));
  return faces.map((f) => (pick(f) ? { ...f, R: mat3Mul(rot, f.R), t: add(mat3MulVec(rot, f.t), shift) } : f));
}

/** Which folds can be reopened, and how much paper each one moved. */
export function analyzeFolds(state: FlatState): FoldInfo[] {
  const area = (f: { poly: [number, number][] }) => {
    let a = 0;
    for (let i = 0; i < f.poly.length; i++) {
      const p = f.poly[i], q = f.poly[(i + 1) % f.poly.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  };
  const total = state.faces.reduce((s, f) => s + area(f), 0);
  const sets = new Map<number, Set<number>>();
  for (const c of state.creases) sets.set(c.step, new Set(state.faces.filter((f) => f.moves.includes(c.step)).map((f) => f.id)));
  return state.creases.map((c) => {
    const mk = sets.get(c.step)!;
    let openable = mk.size > 0;
    for (const other of state.creases) {
      if (other.step <= c.step || !openable) continue;
      const mj = sets.get(other.step)!;
      let inter = 0;
      for (const id of mj) if (mk.has(id)) inter++;
      if (inter > 0 && inter < mj.size && inter < mk.size) openable = false;
    }
    const share = state.faces.filter((f) => mk.has(f.id)).reduce((s, f) => s + area(f), 0) / total;
    return { step: c.step, openable, share };
  });
}

function openFold(faces: SFace[], crease: Crease, angleDeg: number): SFace[] | undefined {
  const inFlap = (f: SFace) => f.moves.includes(crease.step);
  const ref = faces.find((f) => !inFlap(f) && pointInConvex(f.poly, crease.probe, 1e-9));
  if (!ref) return undefined;
  const A = faceToBody(ref, crease.a);
  const B = faceToBody(ref, crease.b);
  const axis = sub(B, A);
  const desired = scale(faceNormal(ref), crease.flapSide);
  const opening = rad(180 - angleDeg);
  const angle = signedAngle(A, axis, faceToBody(ref, crease.probe), desired, opening);
  return rotateFaces(faces, inFlap, A, axis, angle);
}

function facetsOf(faces: Face[]) {
  return faces.map((f) => makeFacet(faceVertices(f))).filter((f) => f.area > 1e-10);
}

/** Rotate into flight axes: x to the nose, y up, z right wing; origin at the CG. */
function orient(faces: SFace[], paper: PaperSpec, p: ShapeParams): SFace[] {
  const facets = facetsOf(faces);
  const mass = computeMassProperties({ name: '', paper, facets, pointMasses: [] });
  const lattice = buildLattice(facets, [0, 0, 0]);

  // Up: dominant surface normal, weighted by aerodynamic (not paper) area.
  const N = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const st of lattice.strips) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) N[i * 3 + j] += st.area * st.normal[i] * st.normal[j];
  const en = symEig3(N);
  let up = en.vectors[en.values.indexOf(Math.max(...en.values))];

  // Keel below the wings: the CG should sit below the wing surfaces' mean height.
  let wa = 0, wh = 0;
  for (const st of lattice.strips) {
    const w = st.area * Math.abs(dot(st.normal, up));
    if (Math.abs(dot(st.normal, up)) > 0.7) { wa += w; wh += w * dot(st.centroid, up); }
  }
  const lift = wa > 0 ? wh / wa - dot(mass.cg, up) : 0;
  if (lift < -1e-3 || (Math.abs(lift) <= 1e-3 && dot(up, [0, 1, 0]) < 0)) up = scale(up, -1);

  // Nose: in-plane axis about which the plane is easiest to spin (its long axis).
  const helper: Vec3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const e1 = normalize(sub(helper, scale(up, dot(helper, up))));
  const e2 = cross(up, e1);
  const I = mass.inertia;
  const q = (a: Vec3, b: Vec3) => dot(a, mat3MulVec(I, b));
  const i11 = q(e1, e1), i22 = q(e2, e2), i12 = q(e1, e2);
  const phi = 0.5 * Math.atan2(2 * i12, i11 - i22);
  const c1 = add(scale(e1, Math.cos(phi)), scale(e2, Math.sin(phi)));
  const c2 = add(scale(e1, -Math.sin(phi)), scale(e2, Math.cos(phi)));
  let nose = q(c1, c1) < q(c2, c2) ? c1 : c2;

  // Planes are nose-heavy: the CG lies ahead of the planform centroid.
  let pa = 0, pc: Vec3 = [0, 0, 0];
  for (const st of lattice.strips) {
    const w = st.area * Math.abs(dot(st.normal, up));
    pa += w;
    pc = add(pc, scale(st.centroid, w));
  }
  const ahead = pa > 0 ? dot(sub(mass.cg, scale(pc, 1 / pa)), nose) : 0;
  if (ahead < 0) nose = scale(nose, -1);
  if (p.turnAround) nose = scale(nose, -1);
  if (p.upsideDown) up = scale(up, -1);
  const right = cross(nose, up);

  const Rb: Mat3 = [...nose, ...up, ...right];
  return faces.map((f) => ({ ...f, R: mat3Mul(Rb, f.R), t: mat3MulVec(Rb, sub(f.t, mass.cg)) }));
}

function bendElevators(faces: Face[], paper: PaperSpec, deg: number, chord: number): Face[] {
  if (deg === 0 || chord <= 0) return faces;
  // Group the wing faces (mostly horizontal) by plane.
  const groups: { n: Vec3; d: number; ids: Set<number> }[] = [];
  for (const f of faces) {
    let n = faceNormal(f);
    if (Math.abs(n[1]) < 0.6) continue;
    if (n[1] < 0) n = scale(n, -1);
    const d = dot(n, faceToBody(f, f.poly[0]));
    const g = groups.find((g) => dot(g.n, n) > Math.cos(rad(0.5)) && Math.abs(g.d - d) < 0.0015);
    if (g) g.ids.add(f.id);
    else groups.push({ n, d, ids: new Set([f.id]) });
  }
  let sheet = { paper, faces };
  for (const g of groups) {
    const members = sheet.faces.filter((f) => g.ids.has(f.id));
    const verts = members.flatMap(faceVertices);
    const rear = verts.reduce((a, b) => (b[0] < a[0] ? b : a));
    const chordDir = normalize(sub([1, 0, 0], scale(g.n, g.n[0])));
    const span = normalize(cross(g.n, chordDir));
    const hinge = add(rear, scale(chordDir, chord));
    const angle = signedAngle(hinge, span, sub(hinge, scale(chordDir, 0.01)), g.n, rad(Math.abs(deg))) * Math.sign(deg);
    sheet = fold(sheet, { point: hinge, axis: span, toward: scale(chordDir, -1), angle, select: (f) => g.ids.has(f.id) });
  }
  return sheet.faces;
}

export function shapeDesign(state: FlatState, params: ShapeParams, name = 'My design'): ShapedDesign {
  const folds = analyzeFolds(state);
  const warnings: string[] = [];
  let faces = liftTo3D(state);
  for (const c of [...state.creases].sort((a, b) => a.step - b.step)) {
    const angle = params.angles[c.step] ?? 180;
    if (angle === 180) continue;
    const info = folds.find((f) => f.step === c.step);
    if (!info?.openable) { warnings.push(`Fold ${c.step + 1} is locked by a later fold and stays flat.`); continue; }
    const opened = openFold(faces, c, angle);
    if (opened) faces = opened;
    else warnings.push(`Fold ${c.step + 1} could not be located.`);
  }
  faces = orient(faces, state.paper, params);
  const bent = bendElevators(faces, state.paper, params.elevatorDeg, params.elevatorChord);
  return {
    shape: { name, paper: state.paper, facets: facetsOf(bent), pointMasses: [] },
    folds,
    warnings,
  };
}
