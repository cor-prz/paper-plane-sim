/**
 * Everything the simulator needs about one folded plane, computed once after folding:
 * mass properties, vortex lattice + solved influence system, added mass, collision hull.
 */
import { FoldedShape } from '../geometry/shape';
import { AeroParams, AeroModel, DEFAULT_AERO, makeAeroModel } from './aero/forces';
import { DEFAULT_LATTICE, LatticeOptions, buildLattice } from './aero/lattice';
import { solveVlm } from './aero/vlm';
import { addedMassPerRho } from './addedMass';
import { MassProperties, computeMassProperties } from './mass';
import { gustRotationMap } from './wind';
import { sub } from '../math/vec';

export interface PlaneModel {
  shape: FoldedShape;
  mass: MassProperties;
  aero: AeroModel;
  /** 6x6 added-mass matrix per unit air density, about the CG, body axes. */
  addedMassPerRho: Float64Array;
  /** All facet vertices relative to the CG (flat xyz list), for ground contact. */
  hull: Float64Array;
  /** 3x9 map from an air-velocity gradient (body axes) to the air rotation this shape feels. */
  gustRotation: Float64Array;
}

export interface BuildOptions {
  lattice?: Partial<LatticeOptions>;
  aero?: Partial<AeroParams>;
}

/** The same plane with other aerodynamic parameters (cheap: the vortex-lattice solution is reused). */
export function withAero(plane: PlaneModel, aero: Partial<AeroParams>): PlaneModel {
  return { ...plane, aero: makeAeroModel(plane.aero.lattice, plane.aero.vlm, { ...DEFAULT_AERO, ...aero }) };
}

export function buildPlane(shape: FoldedShape, opts: BuildOptions = {}): PlaneModel {
  const mass = computeMassProperties(shape);
  const lattice = buildLattice(shape.facets, mass.cg, { ...DEFAULT_LATTICE, ...opts.lattice });
  const vlm = solveVlm(lattice);
  const aero = makeAeroModel(lattice, vlm, { ...DEFAULT_AERO, ...opts.aero });
  const hull: number[] = [];
  for (const f of shape.facets) for (const v of f.vertices) hull.push(...sub(v, mass.cg));
  return {
    shape, mass, aero,
    addedMassPerRho: addedMassPerRho(lattice),
    hull: Float64Array.from(hull),
    gustRotation: gustRotationMap(lattice),
  };
}
