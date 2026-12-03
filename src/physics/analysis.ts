/**
 * Steady-glide ("trim") analysis of a symmetric plane.
 *
 * A glider in steady flight has zero net force and moment:
 *  - Pitch moment about the CG = 0  -> fixes the angle of attack alpha*.
 *  - Aerodynamic force = weight     -> fixes the speed (forces scale ~ V^2).
 *  - The glide angle gamma satisfies tan(gamma) = D / L, glide ratio = L / D.
 * Static stability: dM/dalpha < 0. The neutral point is where the CG would make dM/dalpha = 0;
 * static margin = (x_cg - x_np) / reference chord.
 */
import { Environment } from './atmosphere';
import { AeroBreakdown, evaluateAero } from './aero/forces';
import { PlaneModel } from './plane';
import { Vec3, deg, rad } from '../math/vec';

export interface GlideAnalysis {
  trimmed: boolean;
  /** Why no trim was found, if not trimmed; or a caveat about the trim found. */
  note?: string;
  /**
   * The only balance point is past the stall (most of the wing in separated flow): the plane
   * mushes down nose-high instead of gliding, and the static margin there says little about
   * how it behaves when thrown.
   */
  deepStall: boolean;
  alphaDeg: number;
  speed: number;
  glideRatio: number;
  glideAngleDeg: number;
  sinkRate: number;
  CL: number;
  CD: number;
  /** (x_cg - x_np) / refChord. Positive = statically stable. */
  staticMargin: number;
  /** Neutral point and CG, measured back from the nose (m). */
  neutralPointFromNose: number;
  cgFromNose: number;
  /** Reynolds number on the reference chord. */
  reynolds: number;
}

function loadsAt(plane: PlaneModel, env: Environment, alpha: number, V: number) {
  const u: Vec3 = [V * Math.cos(alpha), -V * Math.sin(alpha), 0];
  const { force, moment } = evaluateAero(plane.aero, u, [0, 0, 0], env.air);
  // Lift perpendicular to the flight path (up), drag opposite to motion.
  const L = force[0] * Math.sin(alpha) + force[1] * Math.cos(alpha);
  const D = -(force[0] * Math.cos(alpha) - force[1] * Math.sin(alpha));
  return { L, D, M: moment[2], F: Math.hypot(force[0], force[1]) };
}

export function analyzeGlide(plane: PlaneModel, env: Environment): GlideAnalysis {
  const W = plane.mass.mass * env.g;
  const lat = plane.aero.lattice;
  const noseX = Math.max(...plane.shape.facets.flatMap((f) => f.vertices.map((v) => v[0])));
  const cgFromNose = noseX - plane.mass.cg[0];

  let V = 5;
  let alpha = NaN;
  let note: string | undefined;
  for (let iter = 0; iter < 4; iter++) {
    // Find where the pitch moment crosses zero going from nose-up to nose-down (stable trim).
    alpha = NaN;
    let prev = loadsAt(plane, env, rad(-10), V).M;
    for (let a = -9.5; a <= 45; a += 0.5) {
      const M = loadsAt(plane, env, rad(a), V).M;
      if (prev > 0 && M <= 0) {
        let lo = rad(a - 0.5), hi = rad(a);
        for (let k = 0; k < 40; k++) {
          const midA = (lo + hi) / 2;
          if (loadsAt(plane, env, midA, V).M > 0) lo = midA; else hi = midA;
        }
        alpha = (lo + hi) / 2;
        break;
      }
      prev = M;
    }
    if (Number.isNaN(alpha)) {
      note = loadsAt(plane, env, rad(5), V).M > 0
        ? 'Always pitches nose-up: CG too far back, or too much elevator. It will stall and tumble.'
        : 'Always pitches nose-down: no positive-lift trim. It will dive. Try bending the elevator up.';
      break;
    }
    const { F } = loadsAt(plane, env, alpha, V);
    V = V * Math.sqrt(W / F);
  }

  const qS = (v: number) => 0.5 * env.air.rho * v * v * lat.refArea;
  const reynolds = (V * lat.refChord) / env.air.nu;
  if (Number.isNaN(alpha)) {
    return {
      trimmed: false, note, deepStall: false, alphaDeg: NaN, speed: NaN, glideRatio: NaN, glideAngleDeg: NaN, sinkRate: NaN,
      CL: NaN, CD: NaN, staticMargin: NaN, neutralPointFromNose: NaN, cgFromNose, reynolds,
    };
  }

  const { L, D } = loadsAt(plane, env, alpha, V);
  const glideAngle = Math.atan2(D, L);
  if (L <= 0) note = 'Trims at zero or negative lift: it will dive.';
  const flow: AeroBreakdown = { friction: [0, 0, 0], vortexLift: [0, 0, 0], attachedFraction: 1 };
  evaluateAero(plane.aero, [V * Math.cos(alpha), -V * Math.sin(alpha), 0], [0, 0, 0], env.air, flow);
  const deepStall = flow.attachedFraction < 0.5;
  if (deepStall) {
    note = `Only balances past the stall, nose up at ${deg(alpha).toFixed(0)}°: it will drop instead of gliding. ` +
      'Move the weight forward (fold more paper into the nose) or bend the elevator less.';
  }

  // Static margin from small perturbations of alpha.
  const da = rad(0.5);
  const up = loadsAt(plane, env, alpha + da, V);
  const dn = loadsAt(plane, env, alpha - da, V);
  const dMda = (up.M - dn.M) / (2 * da);
  const dLda = (up.L - dn.L) / (2 * da);
  const xnpMinusXcg = dMda / dLda; // M = (x_np - x_cg) L for a force acting at the neutral point
  return {
    trimmed: L > 0,
    note,
    deepStall,
    alphaDeg: deg(alpha),
    speed: V,
    glideRatio: L / D,
    glideAngleDeg: deg(glideAngle),
    sinkRate: V * Math.sin(glideAngle),
    CL: L / qS(V),
    CD: D / qS(V),
    staticMargin: -xnpMinusXcg / lat.refChord,
    neutralPointFromNose: cgFromNose - xnpMinusXcg,
    cgFromNose,
    reynolds,
  };
}
