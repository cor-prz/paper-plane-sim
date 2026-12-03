/**
 * Added (apparent) mass of the paper surfaces.
 *
 * A plate accelerating normal to itself must also accelerate the air around it. For a 5 g paper
 * plane this is a couple of grams: not negligible, it slows pitch and heave responses.
 *
 * Method: strip theory with a 3D correction.
 *  - Each surface is sliced across its long axis; a 2D slice of width w has added mass
 *    rho * pi * (w/2)^2 per unit length (exact 2D flat-plate result).
 *  - Strip theory overestimates for finite plates. For an elliptic plate it overestimates by
 *    exactly E(e) (complete elliptic integral of the 2nd kind), since the exact 3D value is
 *    (4/3) pi rho a b^2 / E(e). We apply 1/E(e) using the surface's equivalent ellipse
 *    (disc: factor 2/pi, very slender: factor -> 1).
 *  - Each slice acts at its own position with its own normal, which gives the full 6x6 matrix
 *    (heave, pitch, roll coupling) via J = [n; r x n], M += m J J^T.
 *
 * Only acceleration terms are modelled; the steady circulatory loads already come from the VLM.
 * Returned per unit air density (multiply by rho).
 */
import { Lattice, intervalsAt } from './aero/lattice';
import { Vec3, cross } from '../math/vec';

/** Complete elliptic integral of the second kind E(k), by Simpson's rule. */
export function ellipticE(k: number): number {
  const N = 200;
  const h = Math.PI / 2 / N;
  let s = 0;
  for (let i = 0; i <= N; i++) {
    const t = i * h;
    const f = Math.sqrt(1 - k * k * Math.sin(t) ** 2);
    s += f * (i === 0 || i === N ? 1 : i % 2 ? 4 : 2);
  }
  return (s * h) / 3;
}

export function addedMassPerRho(L: Lattice, slices = 48): Float64Array {
  const M = new Float64Array(36);
  for (const sf of L.surfaces) {
    let cmin = Infinity, cmax = -Infinity, smin = Infinity, smax = -Infinity;
    for (const p of sf.polys) for (const v of p) {
      cmin = Math.min(cmin, v[0]); cmax = Math.max(cmax, v[0]);
      smin = Math.min(smin, v[1]); smax = Math.max(smax, v[1]);
    }
    // Slice perpendicular to the long axis.
    const alongChord = cmax - cmin >= smax - smin;
    const lo = alongChord ? cmin : smin;
    const len = alongChord ? cmax - cmin : smax - smin;
    const dt = len / slices;
    const pieces: { w: number; c: number; s: number }[] = [];
    let area = 0;
    for (let j = 0; j < slices; j++) {
      const t = lo + (j + 0.5) * dt;
      for (const [a, b] of intervalsAt(sf.polys, t, alongChord ? 0 : 1)) {
        const w = b - a;
        const m = (a + b) / 2;
        pieces.push(alongChord ? { w, c: t, s: m } : { w, c: m, s: t });
        area += w * dt;
      }
    }
    if (area <= 0) continue;
    const bOverA = Math.min(1, (4 * area) / (Math.PI * len * len));
    const kappa = 1 / ellipticE(Math.sqrt(1 - bOverA * bOverA));
    for (const p of pieces) {
      const m = kappa * Math.PI * (p.w / 2) ** 2 * dt;
      const r = L.toBody(sf, p.c, p.s);
      const J = [...sf.normal, ...cross(r, sf.normal as Vec3)];
      for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) M[i * 6 + k] += m * J[i] * J[k];
    }
  }
  return M;
}
