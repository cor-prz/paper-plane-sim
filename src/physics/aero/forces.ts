/**
 * Aerodynamic forces and moments on the folded plane.
 *
 * Base: quasi-steady vortex lattice (vlm.ts). Kutta-Joukowski on every bound vortex:
 *     F_i = rho * Gamma_i * (V_local_i x l_i)
 * with V_local including the plane's rotation and the induced velocity of all vortices.
 *
 * "paper" model adds what thin paper at low Reynolds number (~1e4 - 1e5) does differently:
 *  1. No leading-edge suction. Paper edges are sharp, so flow separates at the leading edge and the
 *     force stays normal to the plate (drag due to lift = L tan(alpha), not L^2/(pi e AR)).
 *  2. Leading-edge vortex lift (Polhamus 1966, Lamar 1974 suction analogy): on swept edges the
 *     separated flow rolls into a vortex that gives back the lost suction as extra NORMAL force.
 *     Faded in with leading-edge sweep: none below `vortexSweepStart`, full above `vortexSweepFull`.
 *  3. Stall: each strip blends from the attached model to flat-plate post-stall normal force
 *     C_N = C_N90 sin(alpha) (Hoerner, Fluid-Dynamic Drag) around `stallAngle`.
 *  4. Skin friction on both faces: laminar flat plate, Blasius Cf = 1.328 / sqrt(Re_chord).
 *
 * Calibration factors (validation/calibrate.ts fits them to real throws; the defaults leave the
 * published model exactly as described above):
 *  - frictionFactor: surface drag as a multiple of smooth laminar friction (edges, creases, flutter).
 *  - vortexLift: multiple of the Polhamus vortex lift.
 *  - suction: fraction of the leading-edge suction that survives (0 = sharp edge, 1 = potential flow).
 *    Suction that survives is not available to roll up into a leading-edge vortex.
 *
 * "potential" model = plain VLM (attached, inviscid, full suction): used to validate against theory.
 */
import { Air } from '../atmosphere';
import { Vec3, rad } from '../../math/vec';
import { Lattice } from './lattice';
import { VlmSolution } from './vlm';

export interface AeroParams {
  model: 'paper' | 'potential';
  vortexSweepStart: number; // rad
  vortexSweepFull: number; // rad
  stallAngle: number; // rad, local geometric angle of attack where stall blending is half-way
  stallWidth: number; // rad
  /** Flat-plate normal-force coefficient at 90 deg (Hoerner: ~1.17 for low aspect ratio plates). */
  cn90: number;
  skinFriction: boolean;
  /** Surface drag as a multiple of smooth laminar (Blasius) friction. */
  frictionFactor: number;
  /** Multiple of the Polhamus leading-edge vortex lift. */
  vortexLift: number;
  /** Fraction of the leading-edge suction kept (0..1). */
  suction: number;
}

export const DEFAULT_AERO: AeroParams = {
  model: 'paper',
  vortexSweepStart: rad(30),
  vortexSweepFull: rad(60),
  stallAngle: rad(20),
  stallWidth: rad(4),
  cn90: 1.17,
  skinFriction: true,
  frictionFactor: 1,
  vortexLift: 1,
  suction: 0,
};

export interface AeroModel {
  lattice: Lattice;
  vlm: VlmSolution;
  params: AeroParams;
  /** Per-strip vortex-lift fraction (0..1) from its leading-edge sweep. */
  vortexFraction: Float64Array;
}

/** Optional diagnostics, filled in when passed to evaluateAero. */
export interface AeroBreakdown {
  friction: Vec3;
  vortexLift: Vec3;
  /** Area-weighted fraction of strips in attached flow (1 = nothing stalled). */
  attachedFraction: number;
}

export function makeAeroModel(lattice: Lattice, vlm: VlmSolution, params: AeroParams = DEFAULT_AERO): AeroModel {
  const vortexFraction = new Float64Array(lattice.strips.length);
  lattice.strips.forEach((st, k) => {
    const t = (st.sweep - params.vortexSweepStart) / (params.vortexSweepFull - params.vortexSweepStart);
    vortexFraction[k] = Math.min(1, Math.max(0, t));
  });
  return { lattice, vlm, params, vortexFraction };
}

/**
 * Force (N) and moment about the CG (N m), body axes.
 * @param u  velocity of the CG relative to the air, body axes (m/s)
 * @param w  body rotation rate (rad/s)
 */
export function evaluateAero(model: AeroModel, u: Vec3, w: Vec3, air: Air, out?: AeroBreakdown): { force: Vec3; moment: Vec3 } {
  const { lattice: L, vlm, params: P } = model;
  const { G, VI } = vlm;
  const rho = air.rho;
  const s0 = u[0], s1 = u[1], s2 = u[2], s3 = w[0], s4 = w[1], s5 = w[2];
  const potential = P.model === 'potential';
  const suction = potential ? 0 : P.suction;

  let Fx = 0, Fy = 0, Fz = 0, Mx = 0, My = 0, Mz = 0;
  let frX = 0, frY = 0, frZ = 0, vlX = 0, vlY = 0, vlZ = 0, attachedArea = 0, totalArea = 0;

  for (let k = 0; k < L.strips.length; k++) {
    const st = L.strips[k];
    const nx = st.normal[0], ny = st.normal[1], nz = st.normal[2];
    let fnSum = 0, ftx = 0, fty = 0, ftz = 0;
    let mnx = 0, mny = 0, mnz = 0, wsum = 0, cpx = 0, cpy = 0, cpz = 0, mtx = 0, mty = 0, mtz = 0;

    for (let i = st.panelStart; i < st.panelEnd; i++) {
      const i3 = 3 * i;
      const g = G[0][i] * s0 + G[1][i] * s1 + G[2][i] * s2 + G[3][i] * s3 + G[4][i] * s4 + G[5][i] * s5;
      const mx = L.mid[i3], my = L.mid[i3 + 1], mz = L.mid[i3 + 2];
      // Local air velocity relative to the plate: -(u + w x r) + induced
      let vx = -(s0 + (s4 * mz - s5 * my));
      let vy = -(s1 + (s5 * mx - s3 * mz));
      let vz = -(s2 + (s3 * my - s4 * mx));
      for (let m = 0; m < 6; m++) {
        const c = m === 0 ? s0 : m === 1 ? s1 : m === 2 ? s2 : m === 3 ? s3 : m === 4 ? s4 : s5;
        if (c === 0) continue;
        const vi = VI[m];
        vx += vi[i3] * c;
        vy += vi[i3 + 1] * c;
        vz += vi[i3 + 2] * c;
      }
      const lx = L.B[i3] - L.A[i3], ly = L.B[i3 + 1] - L.A[i3 + 1], lz = L.B[i3 + 2] - L.A[i3 + 2];
      const fx = rho * g * (vy * lz - vz * ly);
      const fy = rho * g * (vz * lx - vx * lz);
      const fz = rho * g * (vx * ly - vy * lx);

      if (potential) {
        Fx += fx; Fy += fy; Fz += fz;
        Mx += my * fz - mz * fy; My += mz * fx - mx * fz; Mz += mx * fy - my * fx;
        continue;
      }
      const fn = fx * nx + fy * ny + fz * nz;
      fnSum += fn;
      const tx = fx - fn * nx, ty = fy - fn * ny, tz = fz - fn * nz;
      ftx += tx; fty += ty; ftz += tz;
      if (suction > 0) { mtx += my * tz - mz * ty; mty += mz * tx - mx * tz; mtz += mx * ty - my * tx; }
      mnx += fn * (my * nz - mz * ny); mny += fn * (mz * nx - mx * nz); mnz += fn * (mx * ny - my * nx);
      const aw = Math.abs(fn);
      wsum += aw; cpx += aw * mx; cpy += aw * my; cpz += aw * mz;
    }
    if (potential) continue;

    // Free-stream flow at the strip centroid (no induced velocity) -> local angle of attack.
    const [cx, cy, cz] = st.centroid;
    const ax = -(s0 + (s4 * cz - s5 * cy));
    const ay = -(s1 + (s5 * cx - s3 * cz));
    const az = -(s2 + (s3 * cy - s4 * cx));
    const vn = ax * nx + ay * ny + az * nz;
    const vc = ax * st.chordDir[0] + ay * st.chordDir[1] + az * st.chordDir[2];
    const alpha = Math.atan2(vn, -vc);
    const f = 0.5 * (1 - Math.tanh((Math.abs(alpha) - P.stallAngle) / P.stallWidth));

    // Attached: normal force + Polhamus vortex lift (lost suction rotated to the normal).
    const sgn = fnSum !== 0 ? Math.sign(fnSum) : Math.sign(vn);
    const vortex = sgn * Math.hypot(ftx, fty, ftz) * model.vortexFraction[k] * P.vortexLift * (1 - suction);
    const nAtt = fnSum + vortex;
    const px = wsum > 0 ? cpx / wsum : cx, py = wsum > 0 ? cpy / wsum : cy, pz = wsum > 0 ? cpz / wsum : cz;
    // Post-stall flat plate: N = 1/2 rho V^2 A Cn90 sin(alpha), acting at the strip centroid.
    const nPs = 0.5 * rho * st.area * P.cn90 * vn * Math.sqrt(vn * vn + vc * vc);
    const nTot = f * nAtt + (1 - f) * nPs;

    Fx += nTot * nx; Fy += nTot * ny; Fz += nTot * nz;
    // Moments: attached part at panel locations, vortex part at the strip's centre of pressure,
    // post-stall part at the strip centroid.
    const vf = f * vortex, pf = (1 - f) * nPs;
    Mx += f * mnx + vf * (py * nz - pz * ny) + pf * (cy * nz - cz * ny);
    My += f * mny + vf * (pz * nx - px * nz) + pf * (cz * nx - cx * nz);
    Mz += f * mnz + vf * (px * ny - py * nx) + pf * (cx * ny - cy * nx);
    if (suction > 0) {
      // Surviving leading-edge suction: the in-plane part of the attached force, where it acts.
      const sf = f * suction;
      Fx += sf * ftx; Fy += sf * fty; Fz += sf * ftz;
      Mx += sf * mtx; My += sf * mty; Mz += sf * mtz;
    }
    vlX += vf * nx; vlY += vf * ny; vlZ += vf * nz;
    attachedArea += f * st.area; totalArea += st.area;

    if (P.skinFriction) {
      // In-plane flow drags the plate along with it; both faces wetted.
      const tx = ax - vn * nx, ty = ay - vn * ny, tz = az - vn * nz;
      const vt = Math.hypot(tx, ty, tz);
      if (vt > 1e-9) {
        const re = Math.max((vt * st.chord) / air.nu, 1e3);
        const k2 = rho * vt * (1.328 / Math.sqrt(re)) * st.area * P.frictionFactor; // = 1/2 rho V^2 Cf * 2 faces * A / V
        const ffx = k2 * tx, ffy = k2 * ty, ffz = k2 * tz;
        Fx += ffx; Fy += ffy; Fz += ffz;
        Mx += cy * ffz - cz * ffy; My += cz * ffx - cx * ffz; Mz += cx * ffy - cy * ffx;
        frX += ffx; frY += ffy; frZ += ffz;
      }
    }
  }

  if (out) {
    out.friction = [frX, frY, frZ];
    out.vortexLift = [vlX, vlY, vlZ];
    out.attachedFraction = totalArea > 0 ? attachedArea / totalArea : 1;
  }
  return { force: [Fx, Fy, Fz], moment: [Mx, My, Mz] };
}
