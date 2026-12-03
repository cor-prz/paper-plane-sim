import { describe, expect, it } from 'vitest';
import { PAPERS } from '../src/geometry/paper';
import { createSheet, fold, faceVertices, totalPaperArea } from '../src/geometry/fold';
import { foldDartSheet, makeDart, noseClip } from '../src/designs/dart';
import { computeMassProperties } from '../src/physics/mass';
import { buildLattice } from '../src/physics/aero/lattice';

const A4 = PAPERS.a4;
const sheetMass = A4.width * A4.height * A4.grammage;

describe('folding', () => {
  it('never creates or destroys paper', () => {
    expect(totalPaperArea(foldDartSheet())).toBeCloseTo(A4.width * A4.height, 12);
  });

  it('folding 180 degrees twice about the same line restores the sheet', () => {
    const s0 = createSheet(A4);
    const op = { point: [0.1, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], toward: [1, 0, 0] as [number, number, number], angle: Math.PI };
    const s2 = fold(fold(s0, op), { ...op, toward: [-1, 0, 0], angle: Math.PI });
    const pts = s2.faces.flatMap(faceVertices);
    for (const p of pts) {
      expect(Math.abs(p[1])).toBeLessThan(1e-12); // back in the original plane
      expect(p[0]).toBeGreaterThanOrEqual(-1e-12);
    }
    expect(totalPaperArea(s2)).toBeCloseTo(A4.width * A4.height, 12);
  });

  it('produces a dart with the expected outline', () => {
    const d = makeDart({ dihedralDeg: 0, elevatorDeg: 0 });
    const xs = d.facets.flatMap((f) => f.vertices.map((v) => v[0]));
    const zs = d.facets.flatMap((f) => f.vertices.map((v) => v[2]));
    expect(Math.max(...xs)).toBeCloseTo(A4.height, 9); // nose at the top of the sheet
    // Half-width after the 22.5 degree folds is W/2 = 105 mm, minus the 25 mm keel = 80 mm per wing.
    expect(Math.max(...zs)).toBeCloseTo(A4.width / 2 - 0.025, 6);
    expect(Math.min(...zs)).toBeCloseTo(-(A4.width / 2 - 0.025), 6);
  });
});

describe('mass properties', () => {
  it('match the analytic rectangular plate for a flat sheet', () => {
    const flat = { name: 'flat', paper: A4, facets: makeDart().facets.slice(0, 0), pointMasses: [] };
    const sheet = createSheet(A4);
    flat.facets = sheet.faces.map((f) => ({ vertices: faceVertices(f), normal: [0, 1, 0], area: A4.width * A4.height, layers: 1 }));
    const mp = computeMassProperties(flat);
    expect(mp.mass).toBeCloseTo(sheetMass, 12);
    expect(mp.cg[0]).toBeCloseTo(A4.height / 2, 12);
    expect(mp.cg[2]).toBeCloseTo(0, 12);
    // Sheet spans x (length H) and z (width W).
    expect(mp.inertia[0]).toBeCloseTo((sheetMass * A4.width ** 2) / 12, 12); // about x
    expect(mp.inertia[4]).toBeCloseTo((sheetMass * (A4.width ** 2 + A4.height ** 2)) / 12, 12); // about y
    expect(mp.inertia[8]).toBeCloseTo((sheetMass * A4.height ** 2) / 12, 12); // about z
  });

  it('conserve mass through folding and put the CG well ahead of the wing area', () => {
    const dart = makeDart();
    const mp = computeMassProperties(dart);
    expect(mp.mass).toBeCloseTo(sheetMass, 12);
    expect(mp.cg[2]).toBeCloseTo(0, 9); // symmetric
    // Folding the corners down moves paper BACK from the very front of the sheet...
    expect(mp.cg[0]).toBeLessThan(A4.height / 2);
    // ...but stacks it in front of the wings: the CG sits far ahead of the planform centroid.
    const L = buildLattice(dart.facets, [0, 0, 0]);
    let a = 0, ax = 0;
    for (const st of L.strips) {
      const w = st.area * Math.abs(st.normal[1]);
      a += w;
      ax += w * st.centroid[0];
    }
    expect(mp.cg[0] - ax / a).toBeGreaterThan(0.03);
  });

  it('account for a paper clip exactly', () => {
    const clip = noseClip(A4, 0.0005);
    const a = computeMassProperties(makeDart());
    const b = computeMassProperties(makeDart({ pointMasses: [clip] }));
    expect(b.mass).toBeCloseTo(a.mass + 0.0005, 12);
    const expectedX = (a.mass * a.cg[0] + 0.0005 * clip.position[0]) / b.mass;
    expect(b.cg[0]).toBeCloseTo(expectedX, 12);
  });
});
