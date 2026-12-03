/**
 * Moving air near the ground: a mean wind that slows toward the ground, plus random gusts.
 *
 * Mean wind: log law of the neutral surface layer,
 *     U(h) = U_ref ln(h / z0) / ln(h_ref / z0),
 * with z0 the roughness length (zero wind at h <= z0).
 *
 * Gusts: a frozen random velocity field carried along by the mean wind (Taylor's hypothesis).
 * It is a sum of Fourier modes with random directions, each divergence-free (Kraichnan 1970),
 * whose wavenumbers are drawn from the von Kármán energy spectrum
 *     E(k) ∝ (a k)^4 / (1 + (a k)^2)^(17/6),   a = 1.339 L,
 * so the gusts have the size distribution of real atmospheric turbulence (Kolmogorov -5/3 range
 * included). Close to the ground vertical gusts are weaker than horizontal ones: they are scaled
 * to sigma_w = 0.5 sigma_u (Dryden low-altitude model, MIL-HDBK-1797, at about 2 m).
 *
 * The aerodynamic model is quasi-steady, but a wing does not feel a gust much shorter than a few
 * chords at full strength. Each mode is therefore weakened by the magnitude of the Sears function
 * at its reduced frequency k c / 2 (Liepmann's approximation). For a gust frozen in the air, the
 * reduced frequency depends only on wavelength and chord, not on speed.
 *
 * The plane is small next to most gusts. The field is applied as:
 *  - the air velocity at the CG;
 *  - an equivalent rotation of the air: the rigid rotation that best matches how the gust's
 *    normal velocity varies over the plane's own panels (weighted least squares). For a flat
 *    wing this gives Etkin's gust rates (spanwise gradient = roll, chordwise = pitch); for a
 *    keel, the yaw and roll it feels. Directions the shape cannot feel fall back to half the curl.
 */
import { Environment, GustSpec } from './atmosphere';
import { Lattice } from './aero/lattice';
import { Vec3 } from '../math/vec';
import { invert } from '../math/linalg';

/** Air velocity and its gradient at a point, world frame. */
export interface AirSample {
  v: Float64Array; // 3
  /** grad[i*3+j] = d v_i / d x_j (1/s). */
  grad: Float64Array; // 9
}

export const newAirSample = (): AirSample => ({ v: new Float64Array(3), grad: new Float64Array(9) });

export interface WindField {
  /** True when the air moves the same way everywhere, all the time (no gradient to compute). */
  uniform: boolean;
  at(pos: ArrayLike<number>, t: number, out: AirSample): void;
}

// ------------------------------------------------------------------ gust modes

const MODES = 64;
/** Gusts shorter than this are left out: far below the size of a paper plane. */
const MIN_WAVELENGTH = 0.15;
const VERTICAL_RATIO = 0.5;

/** Small, fast, seedable PRNG (mulberry32). */
function rng(seed: number) {
  let a = (seed * 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cumulative von Kármán energy spectrum in x = a k, on a log grid (computed once). */
let spectrumTable: { x: Float64Array; cdf: Float64Array } | undefined;
function spectrum() {
  if (spectrumTable) return spectrumTable;
  const n = 4000, lo = Math.log(1e-3), hi = Math.log(1e4);
  const x = new Float64Array(n), cdf = new Float64Array(n);
  const e = (v: number) => v ** 4 / (1 + v * v) ** (17 / 6);
  for (let i = 0; i < n; i++) {
    x[i] = Math.exp(lo + ((hi - lo) * i) / (n - 1));
    if (i > 0) {
      const d = Math.log(x[i] / x[i - 1]);
      cdf[i] = cdf[i - 1] + 0.5 * d * (e(x[i]) * x[i] + e(x[i - 1]) * x[i - 1]); // ∫ e dx = ∫ e x dln x
    }
  }
  const total = cdf[n - 1];
  for (let i = 0; i < n; i++) cdf[i] /= total;
  return (spectrumTable = { x, cdf });
}

function invCdf(u: number): number {
  const { x, cdf } = spectrum();
  let lo = 0, hi = cdf.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < u) lo = mid; else hi = mid;
  }
  const f = (u - cdf[lo]) / (cdf[hi] - cdf[lo] || 1);
  return Math.exp(Math.log(x[lo]) + f * Math.log(x[hi] / x[lo]));
}

function cdfAt(v: number): number {
  const { x, cdf } = spectrum();
  if (v >= x[x.length - 1]) return 1;
  let lo = 0, hi = x.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (x[mid] < v) lo = mid; else hi = mid;
  }
  return cdf[lo] + ((cdf[hi] - cdf[lo]) * Math.log(v / x[lo])) / Math.log(x[hi] / x[lo]);
}

/** |Sears function| at reduced frequency k (Liepmann 1955 approximation). */
export function searsMagnitude(k: number): number {
  const a = 0.1811;
  return Math.sqrt((a + k) / (a + (Math.PI * a + 1) * k + 2 * Math.PI * k * k));
}

/** Share of the gust energy in gusts longer than MIN_WAVELENGTH, for a given gust size. */
export function resolvedFraction(lengthScale: number): number {
  return cdfAt((1.339 * lengthScale * 2 * Math.PI) / MIN_WAVELENGTH);
}

export interface GustModes {
  k: Float64Array; // 3 per mode, rad/m
  b: Float64Array; // 3 per mode: amplitude * direction (m/s), vertical already scaled
  phase: Float64Array;
}

/**
 * The random modes of a gust field. `chord` > 0 applies the Sears attenuation for that chord;
 * 0 gives the raw field (used by tests to check the statistics).
 */
export function gustModes(g: GustSpec, chord: number, modes = MODES): GustModes {
  const r = rng(g.seed + 1);
  const a = 1.339 * g.lengthScale;
  const resolved = resolvedFraction(g.lengthScale);
  const amp = g.intensity * Math.sqrt((6 * resolved) / modes);
  const k = new Float64Array(3 * modes), b = new Float64Array(3 * modes), phase = new Float64Array(modes);
  for (let n = 0; n < modes; n++) {
    const kk = invCdf(((n + r()) / modes) * resolved) / a; // stratified in energy
    // Random direction on the sphere, then a random unit vector perpendicular to it.
    const cz = 2 * r() - 1, az = 2 * Math.PI * r(), sz = Math.sqrt(1 - cz * cz);
    const d: Vec3 = [sz * Math.cos(az), sz * Math.sin(az), cz];
    const ref: Vec3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    let e1: Vec3 = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const l1 = Math.hypot(...e1);
    e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
    const e2: Vec3 = [d[1] * e1[2] - d[2] * e1[1], d[2] * e1[0] - d[0] * e1[2], d[0] * e1[1] - d[1] * e1[0]];
    const psi = 2 * Math.PI * r();
    const att = chord > 0 ? searsMagnitude((kk * chord) / 2) : 1;
    for (let i = 0; i < 3; i++) {
      k[3 * n + i] = kk * d[i];
      b[3 * n + i] = amp * att * (Math.cos(psi) * e1[i] + Math.sin(psi) * e2[i]) * (i === 1 ? VERTICAL_RATIO : 1);
    }
    phase[n] = 2 * Math.PI * r();
  }
  return { k, b, phase };
}

// ------------------------------------------------------------------ the field

/** The air a plane with this reference chord flies through. */
export function makeWindField(env: Environment, chord: number): WindField {
  const W = env.wind;
  const prof = env.windProfile;
  const windy = W[0] !== 0 || W[1] !== 0 || W[2] !== 0;
  const modes = env.gusts ? gustModes(env.gusts, chord) : undefined;
  const logRef = prof ? Math.log(prof.refHeight / prof.roughness) : 1;
  const uniform = !modes && (!prof || !windy);
  const N = modes ? modes.phase.length : 0;

  return {
    uniform,
    at(p, t, out) {
      const v = out.v, G = out.grad;
      G.fill(0);
      let f = 1, df = 0;
      if (prof && windy) {
        const h = p[1];
        if (h > prof.roughness) {
          f = Math.log(h / prof.roughness) / logRef;
          df = 1 / (h * logRef);
        } else f = 0;
      }
      v[0] = W[0] * f; v[1] = W[1] * f; v[2] = W[2] * f;
      G[1] = W[0] * df; G[4] = W[1] * df; G[7] = W[2] * df; // d/dy of the mean wind
      if (!modes) return;
      // Frozen field, carried along by the reference wind.
      const x0 = p[0] - W[0] * t, x1 = p[1] - W[1] * t, x2 = p[2] - W[2] * t;
      const { k, b, phase } = modes;
      for (let n = 0; n < N; n++) {
        const i = 3 * n;
        const th = k[i] * x0 + k[i + 1] * x1 + k[i + 2] * x2 + phase[n];
        const c = Math.cos(th), s = -Math.sin(th);
        const b0 = b[i], b1 = b[i + 1], b2 = b[i + 2];
        v[0] += b0 * c; v[1] += b1 * c; v[2] += b2 * c;
        const k0 = s * k[i], k1 = s * k[i + 1], k2 = s * k[i + 2];
        G[0] += b0 * k0; G[1] += b0 * k1; G[2] += b0 * k2;
        G[3] += b1 * k0; G[4] += b1 * k1; G[5] += b1 * k2;
        G[6] += b2 * k0; G[7] += b2 * k1; G[8] += b2 * k2;
      }
    },
  };
}

// ------------------------------------------------------------------ gust rotation felt by a shape

/**
 * 3x9 matrix P with  Omega_air = P vec(G)  (body axes, G row-major): the rigid rotation of the air
 * that best reproduces the normal velocity a velocity gradient G induces at the panel control points.
 */
export function gustRotationMap(L: Lattice): Float64Array {
  const A = new Float64Array(9);
  const T = new Float64Array(27);
  for (let i = 0; i < L.n; i++) {
    const r = [L.ctrl[3 * i], L.ctrl[3 * i + 1], L.ctrl[3 * i + 2]];
    const n = [L.normal[3 * i], L.normal[3 * i + 1], L.normal[3 * i + 2]];
    const w = L.area[i];
    const m = [r[1] * n[2] - r[2] * n[1], r[2] * n[0] - r[0] * n[2], r[0] * n[1] - r[1] * n[0]];
    for (let a = 0; a < 3; a++) {
      for (let c = 0; c < 3; c++) A[a * 3 + c] += w * m[a] * m[c];
      // target = n^T G r = sum_jk G_jk n_j r_k
      for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) T[a * 9 + j * 3 + k] += w * m[a] * n[j] * r[k];
    }
  }
  // Half the curl, as a prior for directions the panels cannot sense.
  const C = new Float64Array(27);
  const set = (row: number, j: number, k: number, v: number) => { C[row * 9 + j * 3 + k] = v; };
  set(0, 2, 1, 0.5); set(0, 1, 2, -0.5); // (dvz/dy - dvy/dz)/2
  set(1, 0, 2, 0.5); set(1, 2, 0, -0.5); // (dvx/dz - dvz/dx)/2
  set(2, 1, 0, 0.5); set(2, 0, 1, -0.5); // (dvy/dx - dvx/dy)/2
  const lambda = 1e-3 * (A[0] + A[4] + A[8]);
  const Areg = Float64Array.from(A);
  for (let a = 0; a < 3; a++) Areg[a * 4] += lambda;
  const Ainv = invert(Areg, 3);
  const P = new Float64Array(27);
  for (let a = 0; a < 3; a++) {
    for (let q = 0; q < 9; q++) {
      let s = 0;
      for (let c = 0; c < 3; c++) s += Ainv[a * 3 + c] * (T[c * 9 + q] + lambda * C[c * 9 + q]);
      P[a * 9 + q] = s;
    }
  }
  return P;
}
