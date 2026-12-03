/**
 * Vortex Lattice Method (quasi-steady), Katz & Plotkin "Low-Speed Aerodynamics" ch. 12.
 *
 * Each panel carries a horseshoe vortex (bound segment + two trailing legs running downstream
 * along -x). The flow-tangency condition at every control point gives a linear system
 *     sum_j AIC_ij Gamma_j = (u_rel + omega x r_i) . n_i
 * where u_rel is the body's velocity relative to the air and omega its rotation rate.
 *
 * Key trick: the geometry never changes during a flight, and the right-hand side is LINEAR in the
 * six motion variables s = (u_rel, omega). So we solve the system once for each of the six unit
 * motions; during flight Gamma = sum_k s_k G_k. Same for the induced velocity at each bound
 * vortex. Rotation-rate effects (pitch/roll/yaw damping) come out of the same solution for free.
 */
import { luFactor, luSolve } from '../../math/linalg';
import { Lattice } from './lattice';

export interface VlmSolution {
  /** G[k][i]: circulation of panel i for unit motion k (u, v, w, p, q, r). */
  G: Float64Array[];
  /** VI[k][3i..3i+2]: induced velocity at bound midpoint i for unit motion k. */
  VI: Float64Array[];
}

const FAR = 100; // length of the "semi-infinite" trailing legs (m); the plane is ~0.3 m
const FOUR_PI = 4 * Math.PI;

/**
 * Velocity induced at P by a straight vortex segment A->B of unit circulation, added into out.
 * Biot-Savart with a small vortex core (rc) to keep it finite near the line.
 */
export function addSegmentVelocity(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  rc2: number, out: Float64Array | number[], o = 0,
): void {
  const r1x = px - ax, r1y = py - ay, r1z = pz - az;
  const r2x = px - bx, r2y = py - by, r2z = pz - bz;
  const r0x = bx - ax, r0y = by - ay, r0z = bz - az;
  const cx = r1y * r2z - r1z * r2y;
  const cy = r1z * r2x - r1x * r2z;
  const cz = r1x * r2y - r1y * r2x;
  const r1 = Math.sqrt(r1x * r1x + r1y * r1y + r1z * r1z);
  const r2 = Math.sqrt(r2x * r2x + r2y * r2y + r2z * r2z);
  if (r1 < 1e-12 || r2 < 1e-12) return;
  const denom = cx * cx + cy * cy + cz * cz + rc2 * (r0x * r0x + r0y * r0y + r0z * r0z);
  if (denom < 1e-30) return;
  const k = (r0x * (r1x / r1 - r2x / r2) + r0y * (r1y / r1 - r2y / r2) + r0z * (r1z / r1 - r2z / r2)) / (FOUR_PI * denom);
  out[o] += k * cx;
  out[o + 1] += k * cy;
  out[o + 2] += k * cz;
}

/** Velocity at P induced by horseshoe j (unit circulation), added into out[o..o+2]. */
export function addHorseshoeVelocity(L: Lattice, j: number, px: number, py: number, pz: number, rc2: number, out: Float64Array | number[], o = 0): void {
  const ax = L.A[3 * j], ay = L.A[3 * j + 1], az = L.A[3 * j + 2];
  const bx = L.B[3 * j], by = L.B[3 * j + 1], bz = L.B[3 * j + 2];
  addSegmentVelocity(px, py, pz, ax - FAR, ay, az, ax, ay, az, rc2, out, o);
  addSegmentVelocity(px, py, pz, ax, ay, az, bx, by, bz, rc2, out, o);
  addSegmentVelocity(px, py, pz, bx, by, bz, bx - FAR, by, bz, rc2, out, o);
}

export function solveVlm(L: Lattice, coreRadius = 5e-4): VlmSolution {
  const n = L.n;
  const rc2 = coreRadius * coreRadius;
  const aic = new Float64Array(n * n);
  const v = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    const px = L.ctrl[3 * i], py = L.ctrl[3 * i + 1], pz = L.ctrl[3 * i + 2];
    const nx = L.normal[3 * i], ny = L.normal[3 * i + 1], nz = L.normal[3 * i + 2];
    for (let j = 0; j < n; j++) {
      v[0] = v[1] = v[2] = 0;
      addHorseshoeVelocity(L, j, px, py, pz, rc2, v);
      aic[i * n + j] = v[0] * nx + v[1] * ny + v[2] * nz;
    }
  }
  const lu = luFactor(aic, n);

  // Right-hand sides for the six unit motions: n_i (translation) and r_i x n_i (rotation).
  const G: Float64Array[] = [];
  for (let k = 0; k < 6; k++) {
    const rhs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const rx = L.ctrl[3 * i], ry = L.ctrl[3 * i + 1], rz = L.ctrl[3 * i + 2];
      const nx = L.normal[3 * i], ny = L.normal[3 * i + 1], nz = L.normal[3 * i + 2];
      const rn = [ry * nz - rz * ny, rz * nx - rx * nz, rx * ny - ry * nx];
      rhs[i] = k < 3 ? [nx, ny, nz][k] : rn[k - 3];
    }
    G.push(luSolve(lu, rhs));
  }

  // Induced velocity at each bound-vortex midpoint, per unit motion.
  const VI = Array.from({ length: 6 }, () => new Float64Array(3 * n));
  for (let i = 0; i < n; i++) {
    const px = L.mid[3 * i], py = L.mid[3 * i + 1], pz = L.mid[3 * i + 2];
    for (let j = 0; j < n; j++) {
      v[0] = v[1] = v[2] = 0;
      addHorseshoeVelocity(L, j, px, py, pz, rc2, v);
      for (let k = 0; k < 6; k++) {
        const g = G[k][j];
        VI[k][3 * i] += v[0] * g;
        VI[k][3 * i + 1] += v[1] * g;
        VI[k][3 * i + 2] += v[2] * g;
      }
    }
  }
  return { G, VI };
}
