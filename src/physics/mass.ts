/**
 * Exact rigid-body mass properties of a folded sheet.
 *
 * Every facet is a uniform thin plate: mass = area x layers x grammage. Each facet is split into
 * triangles; for a uniform triangle with vertices a, b, c (s = a + b + c):
 *     integral of x x^T dm = m/12 * (a a^T + b b^T + c c^T + s s^T)
 * Summing these gives the second moment about the origin; shifting to the centre of gravity
 * (parallel-axis theorem) and converting gives the inertia tensor I = tr(C) 1 - C.
 * Paper thickness is ignored for inertia (it is ~0.1 mm on a ~300 mm object).
 */
import { FoldedShape } from '../geometry/shape';
import { Mat3, Vec3, add, cross, norm, scale, sub } from '../math/vec';

export interface MassProperties {
  /** Total mass (kg), paper + point masses. */
  mass: number;
  paperMass: number;
  /** Centre of gravity in the design frame (m). */
  cg: Vec3;
  /** Inertia tensor about the CG, body axes, row-major (kg m^2). */
  inertia: Mat3;
}

export function computeMassProperties(shape: FoldedShape): MassProperties {
  const sigma = shape.paper.grammage;
  let m = 0;
  let first: Vec3 = [0, 0, 0];
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0]; // integral of x x^T dm

  const addOuter = (v: Vec3, w: number) => {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] += w * v[i] * v[j];
  };

  for (const f of shape.facets) {
    const v0 = f.vertices[0];
    for (let i = 1; i + 1 < f.vertices.length; i++) {
      const v1 = f.vertices[i];
      const v2 = f.vertices[i + 1];
      const area = norm(cross(sub(v1, v0), sub(v2, v0))) / 2;
      const mt = area * f.layers * sigma;
      if (mt === 0) continue;
      const s = add(add(v0, v1), v2);
      m += mt;
      first = add(first, scale(s, mt / 3));
      for (const v of [v0, v1, v2, s]) addOuter(v, mt / 12);
    }
  }
  const paperMass = m;
  for (const pm of shape.pointMasses) {
    m += pm.mass;
    first = add(first, scale(pm.position, pm.mass));
    addOuter(pm.position, pm.mass);
  }

  const cg = scale(first, 1 / m);
  // Shift second moment to the CG.
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] -= m * cg[i] * cg[j];
  const tr = C[0] + C[4] + C[8];
  const inertia: Mat3 = [
    tr - C[0], -C[1], -C[2],
    -C[3], tr - C[4], -C[5],
    -C[6], -C[7], tr - C[8],
  ];
  return { mass: m, paperMass, cg, inertia };
}
