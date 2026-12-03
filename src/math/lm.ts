/**
 * Levenberg-Marquardt least squares with box bounds: minimise 1/2 |r(x)|^2.
 * Residuals and Jacobian may be computed asynchronously (in a worker pool), so the solver is async.
 */
import { luFactor, luSolve } from './linalg';

type MaybePromise<T> = T | Promise<T>;

export interface LMProblem {
  x0: ArrayLike<number>;
  lo?: ArrayLike<number>;
  hi?: ArrayLike<number>;
  residuals(x: Float64Array): MaybePromise<Float64Array>;
  /** Columns of dr/dx at x (one array per parameter), given r = residuals(x). */
  jacobian(x: Float64Array, r: Float64Array): MaybePromise<Float64Array[]>;
  maxIter?: number;
  /** Stop when an accepted step lowers the cost by less than this fraction. */
  tol?: number;
  onIter?(iteration: number, cost: number): void;
  /** Checked between evaluations; true abandons the fit. */
  cancelled?(): boolean;
}

export interface LMResult {
  x: Float64Array;
  r: Float64Array;
  cost: number;
  iterations: number;
  converged: boolean;
  cancelled: boolean;
}

const sumSq = (r: Float64Array) => { let s = 0; for (const v of r) s += v * v; return s; };

export async function levenbergMarquardt(p: LMProblem): Promise<LMResult> {
  const n = p.x0.length;
  const lo = p.lo ?? new Array(n).fill(-Infinity), hi = p.hi ?? new Array(n).fill(Infinity);
  const clampX = (x: Float64Array) => { for (let i = 0; i < n; i++) x[i] = Math.min(hi[i], Math.max(lo[i], x[i])); return x; };
  let x = clampX(Float64Array.from(p.x0));
  let r = await p.residuals(x);
  let cost = 0.5 * sumSq(r);
  let lambda = 1e-3;
  let converged = false;
  let it = 0;
  const maxIter = p.maxIter ?? 30, tol = p.tol ?? 1e-6;
  for (; it < maxIter; it++) {
    if (p.cancelled?.()) return { x, r, cost, iterations: it, converged: false, cancelled: true };
    const J = await p.jacobian(x, r);
    const A = new Float64Array(n * n), g = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const ci = J[i];
      let s = 0;
      for (let k = 0; k < r.length; k++) s += ci[k] * r[k];
      g[i] = s;
      for (let j = i; j < n; j++) {
        const cj = J[j];
        let t = 0;
        for (let k = 0; k < r.length; k++) t += ci[k] * cj[k];
        A[i * n + j] = t;
        A[j * n + i] = t;
      }
    }
    let maxDiag = 0;
    for (let i = 0; i < n; i++) maxDiag = Math.max(maxDiag, A[i * n + i]);
    let accepted = false;
    while (lambda < 1e10) {
      if (p.cancelled?.()) return { x, r, cost, iterations: it, converged: false, cancelled: true };
      const M = new Float64Array(A);
      for (let i = 0; i < n; i++) M[i * n + i] += lambda * Math.max(A[i * n + i], 1e-12 * maxDiag, 1e-30);
      let step: Float64Array;
      try {
        step = luSolve(luFactor(M, n), g.map((v) => -v));
      } catch {
        lambda *= 10;
        continue;
      }
      const xn = clampX(x.map((v, i) => v + step[i]));
      const rn = await p.residuals(xn);
      const cn = 0.5 * sumSq(rn);
      if (Number.isFinite(cn) && cn < cost) {
        const gain = (cost - cn) / Math.max(cost, 1e-300);
        x = xn; r = rn; cost = cn;
        lambda = Math.max(lambda / 3, 1e-9);
        accepted = true;
        if (gain < tol) converged = true;
        break;
      }
      lambda *= 4;
    }
    p.onIter?.(it + 1, cost);
    if (!accepted) { converged = true; it++; break; }
    if (converged) { it++; break; }
  }
  return { x, r, cost, iterations: it, converged, cancelled: false };
}

/** Forward-difference Jacobian columns of a vector function. */
export async function fdJacobian(
  f: (x: Float64Array) => MaybePromise<Float64Array>, x: Float64Array, r: Float64Array, steps: ArrayLike<number>,
): Promise<Float64Array[]> {
  const cols: Float64Array[] = [];
  for (let i = 0; i < x.length; i++) {
    const xp = Float64Array.from(x);
    xp[i] += steps[i];
    const rp = await f(xp);
    cols.push(rp.map((v, k) => (v - r[k]) / steps[i]));
  }
  return cols;
}

/** (J^T J)^-1 from Jacobian columns: the covariance of the parameters for unit-variance residuals. */
export function normalInverse(J: Float64Array[], extraDiag?: ArrayLike<number>): Float64Array {
  const n = J.length;
  const A = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let t = 0;
      for (let k = 0; k < J[i].length; k++) t += J[i][k] * J[j][k];
      A[i * n + j] = t;
      A[j * n + i] = t;
    }
    if (extraDiag) A[i * n + i] += extraDiag[i];
  }
  const f = luFactor(A, n);
  const inv = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    const e = new Float64Array(n);
    e[j] = 1;
    const col = luSolve(f, e);
    for (let i = 0; i < n; i++) inv[i * n + j] = col[i];
  }
  return inv;
}
