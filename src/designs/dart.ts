/**
 * The classic dart, folded from a real sheet with the real fold sequence:
 *
 *   1. Fold both top corners to the centre line.
 *   2. Fold the new slanted edges to the centre line again.
 *   3. Fold in half along the centre line (the halves become the keel / fuselage).
 *   4. Fold each wing down along a line parallel to the keel's bottom edge, then open it out.
 *   5. (Optional) bend the rear edge of each wing up: the elevator.
 *
 * Because it is folded rather than drawn, the stacked layers at the nose (and therefore the
 * mass distribution) are exactly what the real paper would have.
 */
import { PAPERS, PaperSpec } from '../geometry/paper';
import { Face, Sheet, createSheet, faceNormal, faceOrigin, fold, signedAngle } from '../geometry/fold';
import { FoldedShape, PointMass, sheetToFacets } from '../geometry/shape';
import { Vec3, rad } from '../math/vec';

export interface DartParams {
  paper: PaperSpec;
  /** Depth of the keel below the wing roots (m). */
  keelDepth: number;
  /** Wing dihedral: angle of each wing above horizontal (deg). */
  dihedralDeg: number;
  /** Chord of the bent-up strip at the rear of each wing (m). 0 = no elevator. */
  elevatorChord: number;
  /** Upward bend of that strip (deg). Positive = trailing edge up. */
  elevatorDeg: number;
  /** Extra masses, e.g. a paper clip on the nose. */
  pointMasses: PointMass[];
}

export const DEFAULT_DART: DartParams = {
  paper: PAPERS.a4,
  keelDepth: 0.025,
  dihedralDeg: 10,
  elevatorChord: 0.015,
  elevatorDeg: 5,
  pointMasses: [],
};

/** A small steel paper clip (~0.5 g) clipped under the nose of the dart. */
export function noseClip(paper: PaperSpec = PAPERS.a4, mass = 0.0005): PointMass {
  return { label: 'paper clip', mass, position: [paper.height - 0.03, 0.004, 0] };
}

export function foldDartSheet(p: DartParams = DEFAULT_DART): Sheet {
  const W = p.paper.width;
  const H = p.paper.height;
  const nose: Vec3 = [H, 0, 0];
  let s = createSheet(p.paper);

  // 1. Corners to the centre line: fold lines at 45 degrees from the nose.
  for (const side of [-1, 1]) {
    s = fold(s, {
      point: nose,
      axis: [-1, 0, side],
      toward: [0, 0, side],
      angle: Math.PI,
    });
  }

  // 2. Slanted edges to the centre line: lines at 22.5 degrees from the nose.
  const a = rad(22.5);
  for (const side of [-1, 1]) {
    s = fold(s, {
      point: nose,
      axis: [-Math.cos(a), 0, side * Math.sin(a)],
      toward: [0, 0, side],
      angle: Math.PI,
    });
  }

  // 3. Fold in half: each half rotates up by 90 degrees so both stand in the plane z = 0,
  //    with the centre crease along the bottom (y = 0). This is the keel.
  for (const side of [-1, 1]) {
    const toward: Vec3 = [0, 0, side];
    const angle = signedAngle([0, 0, 0], [1, 0, 0], toward, [0, 1, 0], Math.PI / 2);
    s = fold(s, { point: [0, 0, 0], axis: [1, 0, 0], toward, angle });
  }

  // 4. Wings: everything above y = keelDepth folds out sideways. Layers that came from the
  //    left half of the sheet form the left wing, and vice versa.
  const h = p.keelDepth;
  const fromSide = (side: number) => (f: Face) => (faceOrigin(f)[0] - W / 2) * side > 0;
  for (const side of [-1, 1]) {
    const angle = signedAngle([0, h, 0], [1, 0, 0], [0, h + 0.01, 0], [0, 0, side], Math.PI / 2 - rad(p.dihedralDeg));
    s = fold(s, { point: [0, h, 0], axis: [1, 0, 0], toward: [0, 1, 0], angle, select: fromSide(side) });
  }

  // 5. Elevators: bend the rear `elevatorChord` of each wing up.
  if (p.elevatorChord > 0 && p.elevatorDeg !== 0) {
    const d = rad(p.dihedralDeg);
    for (const side of [-1, 1]) {
      const span: Vec3 = [0, Math.sin(d), side * Math.cos(d)]; // root -> tip, in the wing plane
      const hinge: Vec3 = [p.elevatorChord, h, 0];
      const isWing = (f: Face) => fromSide(side)(f) && Math.abs(faceNormal(f)[2]) < 0.99; // not a keel face
      const probe: Vec3 = [p.elevatorChord - 0.01, h, 0];
      const up: Vec3 = [0, Math.cos(d), -side * Math.sin(d)]; // wing's upward normal
      const angle = signedAngle(hinge, span, probe, up, rad(Math.abs(p.elevatorDeg))) * Math.sign(p.elevatorDeg);
      s = fold(s, { point: hinge, axis: span, toward: [-1, 0, 0], angle, select: isWing });
    }
  }
  return s;
}

export function makeDart(overrides: Partial<DartParams> = {}): FoldedShape {
  const p = { ...DEFAULT_DART, ...overrides };
  return {
    name: 'Classic dart',
    paper: p.paper,
    facets: sheetToFacets(foldDartSheet(p)),
    pointMasses: p.pointMasses,
  };
}
