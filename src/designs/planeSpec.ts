/**
 * Plain-data descriptions of a plane, enough to fold it again exactly: the parametric classic
 * dart, or a design folded in the editor. Used by the app, the simulation workers and the report.
 */
import { PAPERS } from '../geometry/paper';
import { FlatState, FoldStep, replay } from '../geometry/flat';
import { ShapeParams, ShapedDesign, shapeDesign } from '../geometry/shaping';
import { FoldedShape } from '../geometry/shape';
import { makeDart, noseClip } from './dart';

export type PaperKey = keyof typeof PAPERS;

/** A design from the Fold tab: everything needed to refold it exactly. */
export interface DesignSpec {
  paper: PaperKey;
  steps: FoldStep[];
  /** Fold angle (deg) per step index; 180 = flat. */
  angles: Record<number, number>;
  elevatorDeg: number;
  elevatorChordMm: number;
  turnAround: boolean;
  upsideDown: boolean;
}

export const emptyDesign = (paper: PaperKey = 'a4'): DesignSpec => ({
  paper, steps: [], angles: {}, elevatorDeg: 5, elevatorChordMm: 15, turnAround: false, upsideDown: false,
});

/** The parametric classic dart (Fly tab sliders). */
export interface DartSpec {
  paper: PaperKey;
  dihedralDeg: number;
  elevatorDeg: number;
  elevatorChordMm: number;
  keelDepthMm: number;
}

export type PlaneSpec =
  | { kind: 'dart'; dart: DartSpec; noseClip: boolean }
  | { kind: 'custom'; design: DesignSpec; noseClip: boolean };

export function shapeParamsOf(d: DesignSpec): ShapeParams {
  return { angles: d.angles, elevatorDeg: d.elevatorDeg, elevatorChord: d.elevatorChordMm / 1000, turnAround: d.turnAround, upsideDown: d.upsideDown };
}

/** Fold and shape a design; steps from the first one that cannot be folded onward are ignored. */
export function buildDesign(d: DesignSpec, name = 'My design'): { flat: FlatState; shaped: ShapedDesign; validSteps: number; error?: string } {
  const r = replay(PAPERS[d.paper], d.steps);
  const validSteps = r.error ? r.error.step : d.steps.length;
  return { flat: r.state, shaped: shapeDesign(r.state, shapeParamsOf(d), name), validSteps, error: r.error?.message };
}

/** A 0.5 g paper clip 3 cm behind the tip, on the lowest paper there (flight axes: x to the nose). */
export function withNoseClip(shape: FoldedShape, mass = 0.0005): FoldedShape {
  const verts = shape.facets.flatMap((f) => f.vertices);
  const noseX = Math.max(...verts.map((v) => v[0]));
  const front = verts.filter((v) => v[0] > noseX - 0.05);
  const minY = Math.min(...front.map((v) => v[1]));
  const meanZ = front.reduce((sum, v) => sum + v[2], 0) / front.length;
  return { ...shape, pointMasses: [...shape.pointMasses, { label: 'paper clip', mass, position: [noseX - 0.03, minY + 0.004, meanZ] }] };
}

export function planeShape(spec: PlaneSpec, name?: string): FoldedShape {
  if (spec.kind === 'dart') {
    const paper = PAPERS[spec.dart.paper];
    const shape = makeDart({
      paper,
      dihedralDeg: spec.dart.dihedralDeg,
      elevatorDeg: spec.dart.elevatorDeg,
      elevatorChord: spec.dart.elevatorChordMm / 1000,
      keelDepth: spec.dart.keelDepthMm / 1000,
      pointMasses: spec.noseClip ? [noseClip(paper)] : [],
    });
    return name ? { ...shape, name } : shape;
  }
  const shape = buildDesign(spec.design, name).shaped.shape;
  return spec.noseClip ? withNoseClip(shape) : shape;
}

/** Same key = same plane. */
export function planeKey(spec: PlaneSpec): string {
  return JSON.stringify(spec);
}
