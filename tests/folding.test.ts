import { describe, expect, it } from 'vitest';
import { PAPERS } from '../src/geometry/paper';
import { FoldStep, applyStep, flatPaperArea, initialFlat, replay, tablePoly } from '../src/geometry/flat';
import { DEFAULT_SHAPE, analyzeFolds, shapeDesign } from '../src/geometry/shaping';
import { dartFoldSteps, dartShape } from '../src/designs/dartSteps';
import { makeDart } from '../src/designs/dart';
import { buildPlane } from '../src/physics/plane';
import { analyzeGlide } from '../src/physics/analysis';
import { makeEnvironment } from '../src/physics/atmosphere';
import { DesignSpec, decodeDesign, emptyDesign, encodeDesign } from '../src/app/state';

const A4 = PAPERS.a4;
const halfFold: FoldStep = { kind: 'fold', p: [0, 0], d: [0, 1], side: 1, valley: true }; // left half over the right

describe('flat folding', () => {
  it('conserves paper through the whole dart sequence', () => {
    const r = replay(A4, dartFoldSteps(A4));
    expect(r.error).toBeUndefined();
    expect(flatPaperArea(r.state)).toBeCloseTo(A4.width * A4.height, 12);
  });

  it('stacks a valley-folded flap on top, reversed', () => {
    const r = applyStep(initialFlat(A4), halfFold, 0);
    if (!r.ok) throw new Error(r.error);
    const [stay, moved] = [r.state.faces.find((f) => f.moves.length === 0)!, r.state.faces.find((f) => f.moves.length === 1)!];
    expect(moved.layer).toBeGreaterThan(stay.layer);
    // Moved half now lies exactly over the static half.
    const xs = tablePoly(moved).map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0, 12);
    expect(Math.max(...xs)).toBeCloseTo(A4.width / 2, 12);
  });

  it('turning over twice changes nothing', () => {
    const s0 = initialFlat(A4);
    const r1 = applyStep(s0, { kind: 'flip' }, 0);
    if (!r1.ok) throw new Error();
    const r2 = applyStep(r1.state, { kind: 'flip' }, 1);
    if (!r2.ok) throw new Error();
    expect(r2.state.faces[0].m.map((x) => x + 0)).toEqual(s0.faces[0].m.map((x) => x + 0));
  });

  it('refuses a fold with no paper on the moving side', () => {
    const r = applyStep(initialFlat(A4), { kind: 'fold', p: [0.5, 0], d: [0, 1], side: -1, valley: true }, 0);
    expect(r.ok).toBe(false);
  });

  it('folds only the clicked flap, with the layers tucked inside it', () => {
    const steps = dartFoldSteps(A4).slice(0, 6); // up to and including the first wing fold
    const r = replay(A4, steps);
    expect(r.error).toBeUndefined();
    const wing = r.state.faces.filter((f) => f.moves.includes(5));
    // Everything in the folded wing comes from the left half of the sheet (u < W/2).
    for (const f of wing) for (const [u] of f.poly) expect(u).toBeLessThanOrEqual(A4.width / 2 + 1e-9);
    // ...and the right half's wing region did not move.
    const rightBeyond = r.state.faces.filter((f) => !f.moves.includes(5) && f.poly.some(([u]) => u > A4.width / 2 + 0.03));
    expect(rightBeyond.length).toBeGreaterThan(0);
  });
});

describe('3D shaping', () => {
  it('knows which dart folds can be reopened', () => {
    const r = replay(A4, dartFoldSteps(A4));
    const open = analyzeFolds(r.state).filter((f) => f.openable).map((f) => f.step);
    expect(open).toEqual([4, 5, 7]); // fold in half, and both wing folds; the nose folds are locked
  });

  it('fully reopening a fold gives back the flat sheet', () => {
    const r = applyStep(initialFlat(A4), halfFold, 0);
    if (!r.ok) throw new Error();
    const d = shapeDesign(r.state, { ...DEFAULT_SHAPE, angles: { 0: 0 } });
    const all = d.shape.facets.flatMap((f) => f.vertices);
    const span = (k: number) => Math.max(...all.map((v) => v[k])) - Math.min(...all.map((v) => v[k]));
    const dims = [span(0), span(1), span(2)].sort((a, b) => a - b);
    expect(dims[0]).toBeLessThan(1e-9); // flat again
    expect(dims[1]).toBeCloseTo(A4.width, 9);
    expect(dims[2]).toBeCloseTo(A4.height, 9);
  });

  it('the dart folded in the editor is identical to the parametric dart', () => {
    const env = makeEnvironment();
    const editor = buildPlane(shapeDesign(replay(A4, dartFoldSteps(A4)).state, dartShape(10, 5, 0.015)).shape);
    const param = buildPlane(makeDart({ dihedralDeg: 10, elevatorDeg: 5, elevatorChord: 0.015 }));
    expect(editor.mass.mass).toBeCloseTo(param.mass.mass, 12);
    const a = analyzeGlide(editor, env), b = analyzeGlide(param, env);
    expect(a.cgFromNose).toBeCloseTo(b.cgFromNose, 6);
    expect(a.neutralPointFromNose).toBeCloseTo(b.neutralPointFromNose, 5);
    expect(a.glideRatio).toBeCloseTo(b.glideRatio, 5);
    expect(a.speed).toBeCloseTo(b.speed, 5);
  });
});

describe('designs from the editor', () => {
  it('a share link refolds exactly the same plane', () => {
    const d: DesignSpec = { ...emptyDesign('a4'), steps: dartFoldSteps(A4), angles: dartShape(12).angles, elevatorDeg: 7, elevatorChordMm: 20 };
    const back = decodeDesign(encodeDesign(d))!;
    expect(back.steps).toHaveLength(8);
    const shape = (x: DesignSpec) => shapeDesign(replay(A4, x.steps).state, {
      angles: x.angles, elevatorDeg: x.elevatorDeg, elevatorChord: x.elevatorChordMm / 1000, turnAround: x.turnAround, upsideDown: x.upsideDown,
    }).shape;
    const a = buildPlane(shape(d)).mass, b = buildPlane(shape(back)).mass;
    expect(b.mass).toBeCloseTo(a.mass, 12);
    for (let k = 0; k < 3; k++) expect(b.cg[k]).toBeCloseTo(a.cg[k], 5); // link rounds to 1 µm
    expect(decodeDesign('not a design')).toBeUndefined();
  });

  it('flags a flat rectangular wing that only balances past the stall', () => {
    // CG near 40 % of the chord: unstable in attached flow, so the only balance point is deep stall.
    const H = A4.height;
    const steps: FoldStep[] = [
      { kind: 'fold', p: [0, H / 2 - 0.04], d: [1, 0], side: 1, valley: true },
      { kind: 'fold', p: [0, H / 2 - 0.08], d: [1, 0], side: 1, valley: true },
      halfFold,
      { kind: 'fold', p: [0.02, 0], d: [0, 1], side: -1, valley: true, flapAt: [0.04, 0] },
      { kind: 'flip' },
      { kind: 'fold', p: [-0.02, 0], d: [0, 1], side: 1, valley: true, flapAt: [-0.04, 0] },
    ];
    const plank = buildPlane(shapeDesign(replay(A4, steps).state, { ...DEFAULT_SHAPE, angles: { 3: 90, 5: 90 }, elevatorDeg: 5 }).shape);
    const g = analyzeGlide(plank, makeEnvironment());
    expect(g.deepStall).toBe(true);
    expect(g.alphaDeg).toBeGreaterThan(16);
    const dart = analyzeGlide(buildPlane(makeDart()), makeEnvironment());
    expect(dart.deepStall).toBe(false);
  });
});
