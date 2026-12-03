/**
 * 6-degree-of-freedom flight of a rigid paper plane.
 *
 * State: CG position & velocity (world), attitude quaternion (body -> world), body rates.
 * Equations (body axes, a_b = inertial acceleration of the CG):
 *     [ m 1 + Ma_vv   Ma_vw     ] [ a_b   ]   [ F_aero + F_gravity      ]
 *     [ Ma_wv         I + Ma_ww ] [ dw/dt ] = [ M_aero - w x (I w)      ]
 * The 6x6 generalized mass (rigid body + added air mass) is constant in body axes, so it is
 * inverted once per flight. Integrated with classic RK4 at a fixed step (default 1 ms).
 * The air can move (wind.ts): the aerodynamics see the velocity relative to the local air, and
 * body rates relative to the rotation of the air the shape feels.
 */
import { Environment } from './atmosphere';
import { evaluateAero } from './aero/forces';
import { PlaneModel } from './plane';
import { makeWindField, newAirSample } from './wind';
import { invert } from '../math/linalg';
import {
  Quat, Vec3, deg, mat3MulVec, mat3TransposeMulVec, quatFromAxisAngle, quatMul, quatNormalize, quatToMat3, rad,
} from '../math/vec';

export interface Launch {
  /** Release speed (m/s). */
  speed: number;
  /** Direction of the throw above horizontal (deg). */
  angleDeg: number;
  /** Release height of the CG (m). */
  height: number;
  /** Nose above the throw direction at release, i.e. initial angle of attack (deg). */
  pitchOffsetDeg?: number;
  /** Bank angle at release (deg, positive = right wing down). */
  rollDeg?: number;
  /** Initial body rotation rates (rad/s). */
  omega?: Vec3;
}

export interface SimOptions {
  dt: number;
  maxTime: number;
  /** Seconds between recorded samples. */
  sampleInterval: number;
  /** Stop at the ground. Without it the flight runs to maxTime through the floor (smooth in every
   *  parameter, for fitting a model to a measured track). */
  ground: boolean;
}

export const DEFAULT_SIM: SimOptions = { dt: 1e-3, maxTime: 30, sampleInterval: 0.01, ground: true };

export interface Sample {
  t: number;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  omega: Vec3;
  alphaDeg: number;
  betaDeg: number;
  airspeed: number;
  /** Air velocity at the CG (wind + gust), world frame (m/s). */
  air: Vec3;
}

export interface FlightResult {
  samples: Sample[];
  landed: boolean;
  time: number;
  /** Horizontal distance from the release point to touchdown (m). */
  distance: number;
  /** Sideways drift at touchdown (m, + = right). */
  drift: number;
  maxHeight: number;
  maxAlphaDeg: number;
  /** True if the plane ever ended up upside down (looped or tumbled). */
  wentInverted: boolean;
}

const STATE = 13; // pos 0-2, vel 3-5, quat 6-9, omega 10-12

export function simulate(plane: PlaneModel, launch: Launch, env: Environment, opts: Partial<SimOptions> = {}): FlightResult {
  const o = { ...DEFAULT_SIM, ...opts };
  const { mass: mp } = plane;
  const m = mp.mass;
  const I = mp.inertia;
  const rho = env.air.rho;

  // Generalized mass matrix and its inverse.
  const M6 = new Float64Array(36);
  for (let i = 0; i < 36; i++) M6[i] = plane.addedMassPerRho[i] * rho;
  for (let i = 0; i < 3; i++) {
    M6[i * 6 + i] += m;
    for (let j = 0; j < 3; j++) M6[(i + 3) * 6 + (j + 3)] += I[i * 3 + j];
  }
  const Minv = invert(M6, 6);

  const field = makeWindField(env, plane.aero.lattice.refChord);
  const airAt = newAirSample();
  const P = plane.gustRotation;
  const Gb = new Float64Array(9);

  const derivs = (t: number, y: Float64Array, d: Float64Array) => {
    const q: Quat = [y[6], y[7], y[8], y[9]];
    const R = quatToMat3(q);
    const w: Vec3 = [y[10], y[11], y[12]];
    field.at(y, t, airAt);
    const va = airAt.v;
    const vb = mat3TransposeMulVec(R, [y[3] - va[0], y[4] - va[1], y[5] - va[2]]);
    let wr = w;
    if (!field.uniform) {
      // Air-velocity gradient in body axes, Gb = R^T G R, then the air rotation the shape feels.
      const G = airAt.grad;
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          let sum = 0;
          for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) sum += R[k * 3 + i] * G[k * 3 + l] * R[l * 3 + j];
          Gb[i * 3 + j] = sum;
        }
      }
      const om = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        let sum = 0;
        for (let q9 = 0; q9 < 9; q9++) sum += P[a * 9 + q9] * Gb[q9];
        om[a] = sum;
      }
      wr = [w[0] - om[0], w[1] - om[1], w[2] - om[2]];
    }
    const aero = evaluateAero(plane.aero, vb, wr, env.air);
    const gb = mat3TransposeMulVec(R, [0, -env.g * m, 0]);
    const Iw = mat3MulVec(I, w);
    const rhs = [
      aero.force[0] + gb[0], aero.force[1] + gb[1], aero.force[2] + gb[2],
      aero.moment[0] - (w[1] * Iw[2] - w[2] * Iw[1]),
      aero.moment[1] - (w[2] * Iw[0] - w[0] * Iw[2]),
      aero.moment[2] - (w[0] * Iw[1] - w[1] * Iw[0]),
    ];
    const acc = new Float64Array(6);
    for (let i = 0; i < 6; i++) {
      let s = 0;
      for (let j = 0; j < 6; j++) s += Minv[i * 6 + j] * rhs[j];
      acc[i] = s;
    }
    const aw = mat3MulVec(R, [acc[0], acc[1], acc[2]]);
    const dq = quatMul(q, [0, w[0], w[1], w[2]]);
    d[0] = y[3]; d[1] = y[4]; d[2] = y[5];
    d[3] = aw[0]; d[4] = aw[1]; d[5] = aw[2];
    d[6] = 0.5 * dq[0]; d[7] = 0.5 * dq[1]; d[8] = 0.5 * dq[2]; d[9] = 0.5 * dq[3];
    d[10] = acc[3]; d[11] = acc[4]; d[12] = acc[5];
  };

  // Initial state: velocity along the throw direction, nose pitched up by angle + offset, then rolled.
  const gamma = rad(launch.angleDeg);
  const theta = gamma + rad(launch.pitchOffsetDeg ?? 0);
  const q0 = quatMul(quatFromAxisAngle([0, 0, 1], theta), quatFromAxisAngle([1, 0, 0], rad(launch.rollDeg ?? 0)));
  let y = new Float64Array(STATE);
  y.set([0, launch.height, 0, launch.speed * Math.cos(gamma), launch.speed * Math.sin(gamma), 0, ...q0, ...(launch.omega ?? [0, 0, 0])]);

  const k1 = new Float64Array(STATE), k2 = new Float64Array(STATE), k3 = new Float64Array(STATE), k4 = new Float64Array(STATE);
  const tmp = new Float64Array(STATE);
  const step = (t0: number, h: number) => {
    derivs(t0, y, k1);
    for (let i = 0; i < STATE; i++) tmp[i] = y[i] + 0.5 * h * k1[i];
    derivs(t0 + 0.5 * h, tmp, k2);
    for (let i = 0; i < STATE; i++) tmp[i] = y[i] + 0.5 * h * k2[i];
    derivs(t0 + 0.5 * h, tmp, k3);
    for (let i = 0; i < STATE; i++) tmp[i] = y[i] + h * k3[i];
    derivs(t0 + h, tmp, k4);
    const next = new Float64Array(STATE);
    for (let i = 0; i < STATE; i++) next[i] = y[i] + (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    const qn = quatNormalize([next[6], next[7], next[8], next[9]]);
    next.set(qn, 6);
    y = next;
  };

  const lowestPoint = (s: Float64Array) => {
    const R = quatToMat3([s[6], s[7], s[8], s[9]]);
    let min = Infinity;
    const H = plane.hull;
    for (let i = 0; i < H.length; i += 3) min = Math.min(min, s[1] + R[3] * H[i] + R[4] * H[i + 1] + R[5] * H[i + 2]);
    return min;
  };

  const samples: Sample[] = [];
  let maxHeight = y[1], maxAlpha = 0, wentInverted = false, t = 0, nextSample = 0;
  const record = () => {
    const q: Quat = [y[6], y[7], y[8], y[9]];
    const R = quatToMat3(q);
    field.at(y, t, airAt);
    const va = airAt.v;
    const vb = mat3TransposeMulVec(R, [y[3] - va[0], y[4] - va[1], y[5] - va[2]]);
    const V = Math.hypot(vb[0], vb[1], vb[2]);
    samples.push({
      t,
      pos: [y[0], y[1], y[2]],
      vel: [y[3], y[4], y[5]],
      q,
      omega: [y[10], y[11], y[12]],
      alphaDeg: deg(Math.atan2(-vb[1], vb[0])),
      betaDeg: V > 0 ? deg(Math.asin(vb[2] / V)) : 0,
      airspeed: V,
      air: [va[0], va[1], va[2]],
    });
  };

  let landed = false;
  while (t < o.maxTime) {
    if (t >= nextSample - 1e-12) {
      record();
      nextSample += o.sampleInterval;
    }
    step(t, o.dt);
    t += o.dt;
    maxHeight = Math.max(maxHeight, y[1]);
    const R = quatToMat3([y[6], y[7], y[8], y[9]]);
    if (t > 0.2 && R[4] < 0) wentInverted = true; // body up-axis pointing down
    field.at(y, t, airAt);
    const va = airAt.v;
    const vb = mat3TransposeMulVec(R, [y[3] - va[0], y[4] - va[1], y[5] - va[2]]);
    maxAlpha = Math.max(maxAlpha, Math.abs(deg(Math.atan2(-vb[1], vb[0]))));
    if (o.ground && lowestPoint(y) <= 0) {
      landed = true;
      break;
    }
  }
  record();
  return {
    samples,
    landed,
    time: t,
    distance: Math.hypot(y[0], y[2]),
    drift: y[2],
    maxHeight,
    maxAlphaDeg: maxAlpha,
    wentInverted,
  };
}
