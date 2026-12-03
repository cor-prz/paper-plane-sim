/**
 * Model against measurement.
 *
 * A measured throw is a list of (time, distance, height) points from the video. The model throws
 * the same plane from the same height and is compared point by point at the same times, so speed
 * errors count as much as path errors.
 *
 * How the plane left the hand (speed, direction, nose tilt) is measured only roughly, so it is fitted
 * for every throw. The paper corrections are fitted once for all throws together (calibrate): they
 * must explain every throw of every plane at once. Each correction has a prior (its published value
 * and how far off it might be), so a correction the throws cannot pin down stays where it was.
 */
import { Environment } from '../physics/atmosphere';
import { Launch, simulate } from '../physics/flight';
import { PlaneModel } from '../physics/plane';
import { WorldTrack, estimateLaunch } from './track';
import { PARAM, PaperModel, ParamKey, fromFit, toFit } from './model';
import { fdJacobian, levenbergMarquardt, normalInverse } from '../math/lm';

/** Time step for fitting (as in comparisons: within 0.2 % of the 1 ms flight). */
export const FIT_DT = 2e-3;
/** Typical tracking error of one point (m): sets how residuals are weighted against the priors. */
export const POINT_SIGMA = 0.02;
/**
 * Nose tilt at release (deg): unknown, and hard to see in a track because the plane swings to its
 * trim angle within a tenth of a second. A tilt and a slightly different throw direction give
 * almost the same path, so the tilt is held near 0 unless the track clearly says otherwise.
 */
const TILT_SIGMA = 5;

const LAUNCH_LO = [0.3, -60, -25], LAUNCH_HI = [30, 80, 35];
const LAUNCH_STEP = [0.01, 0.05, 0.05];

/** Model positions at the given times, flying through the floor if it gets there first (smooth to fit). */
export function simTrack(plane: PlaneModel, launch: Launch, env: Environment, times: ArrayLike<number>, dt = FIT_DT): { x: Float64Array; h: Float64Array } {
  const n = times.length;
  const x = new Float64Array(n), h = new Float64Array(n);
  if (!n) return { x, h };
  const f = simulate(plane, launch, env, { dt, maxTime: times[n - 1] + 1.5 * dt, sampleInterval: dt, ground: false });
  const S = f.samples;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = times[i];
    while (j < S.length - 2 && S[j + 1].t < t) j++;
    const a = S[j], b = S[Math.min(j + 1, S.length - 1)];
    const u = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    x[i] = a.pos[0] + (b.pos[0] - a.pos[0]) * u;
    h[i] = a.pos[1] + (b.pos[1] - a.pos[1]) * u;
  }
  return { x, h };
}

/**
 * Residual weight of one throw: points are weighted as if tracked 30 times a second, so a
 * slow-motion clip with eight times as many points does not count eight times as much.
 */
export function throwWeight(track: WorldTrack): number {
  const n = track.t.length;
  if (n < 2) return 0;
  const spacing = (track.t[n - 1] - track.t[0]) / (n - 1);
  return Math.sqrt(Math.min(1, 30 * spacing)) / POINT_SIGMA;
}

/** Residual rows of one throw (x and height for every point after the first). */
export function throwResiduals(track: WorldTrack, pos: { x: ArrayLike<number>; h: ArrayLike<number> }, w = throwWeight(track)): Float64Array {
  const n = track.t.length;
  const r = new Float64Array(2 * (n - 1));
  for (let i = 1; i < n; i++) {
    r[2 * (i - 1)] = w * (pos.x[i] - track.x[i]);
    r[2 * (i - 1) + 1] = w * (pos.h[i] - track.h[i]);
  }
  return r;
}

/** Root-mean-square distance between model and measured points (m). */
export function rmsError(track: WorldTrack, pos: { x: ArrayLike<number>; h: ArrayLike<number> }): number {
  const n = track.t.length;
  let s = 0;
  for (let i = 1; i < n; i++) s += (pos.x[i] - track.x[i]) ** 2 + (pos.h[i] - track.h[i]) ** 2;
  return n > 1 ? Math.sqrt(s / (n - 1)) : NaN;
}

const launchOf = (u: ArrayLike<number>, height: number): Launch => ({ speed: u[0], angleDeg: u[1], pitchOffsetDeg: u[2], height });

export interface LaunchFit {
  launch: Launch;
  /** RMS distance between model and measured points (m). */
  rms: number;
  converged: boolean;
}

/** Fit how the plane was thrown (speed, direction, nose tilt) to one measured track. */
export async function fitLaunch(plane: PlaneModel, track: WorldTrack, env: Environment, start?: Launch, dt = FIT_DT): Promise<LaunchFit> {
  const est = estimateLaunch(track);
  const height = start?.height ?? est.height;
  const x0 = start ? [start.speed, start.angleDeg, start.pitchOffsetDeg ?? 0] : [est.speed, est.angleDeg, 0];
  const w = throwWeight(track);
  const residuals = (u: Float64Array) => {
    const r = throwResiduals(track, simTrack(plane, launchOf(u, height), env, track.t, dt), w);
    const out = new Float64Array(r.length + 1);
    out.set(r);
    out[r.length] = u[2] / TILT_SIGMA;
    return out;
  };
  const res = await levenbergMarquardt({
    x0, lo: LAUNCH_LO, hi: LAUNCH_HI, residuals, maxIter: 25, tol: 1e-7,
    jacobian: (u, r) => fdJacobian(residuals, u, r, LAUNCH_STEP),
  });
  const launch = launchOf(res.x, height);
  return { launch, rms: rmsError(track, simTrack(plane, launch, env, track.t, dt)), converged: res.converged };
}

export interface ModelFlight {
  t: number[];
  x: number[];
  h: number[];
  distance: number;
  time: number;
  landed: boolean;
  flipped: boolean;
}

/** The model's own flight from a launch, to the floor: for drawing next to the measured points. */
export function modelFlight(plane: PlaneModel, launch: Launch, env: Environment, dt = FIT_DT): ModelFlight {
  const f = simulate(plane, launch, env, { dt, sampleInterval: 0.01 });
  return {
    t: f.samples.map((s) => s.t), x: f.samples.map((s) => s.pos[0]), h: f.samples.map((s) => s.pos[1]),
    distance: f.distance, time: f.time, landed: f.landed, flipped: f.wentInverted,
  };
}

/** Seconds at the start of a track used to measure how the plane was thrown. */
export const START_WINDOW = 0.3;

/** The first part of a track: up to START_WINDOW, and at most half the flight. */
export function trackStart(track: WorldTrack): WorldTrack {
  const end = Math.min(START_WINDOW, 0.5 * track.t[track.t.length - 1]);
  let n = track.t.findIndex((t) => t > end + 1e-9);
  if (n < 0) n = track.t.length;
  n = Math.min(track.t.length, Math.max(n, 4));
  return { t: track.t.slice(0, n), x: track.x.slice(0, n), h: track.h.slice(0, n) };
}

/** How the model does on one measured throw. */
export interface ThrowCheck {
  /** Launch fitted to the start of the track. */
  start: Launch;
  /** The model's flight from that launch, to the floor: a prediction of the rest of the throw. */
  predicted: ModelFlight;
  /** Launch fitted to the whole track, and how close the model then gets. */
  fit: LaunchFit;
}

export async function checkThrow(plane: PlaneModel, track: WorldTrack, env: Environment, dt = FIT_DT): Promise<ThrowCheck> {
  const head = await fitLaunch(plane, trackStart(track), env, undefined, dt);
  const predicted = modelFlight(plane, head.launch, env, dt);
  const fit = await fitLaunch(plane, track, env, head.launch, dt);
  return { start: head.launch, predicted, fit };
}

// ------------------------------------------------------------------ calibration

export interface SimJob {
  throwIndex: number;
  model: PaperModel;
  launch: Launch;
}

/** Where the simulations run: in place (tests, scripts) or in a pool of workers (the app). */
export interface CalibrationBackend {
  /** Model positions at the measured times of each job's throw. */
  evaluate(jobs: SimJob[]): Promise<{ x: ArrayLike<number>; h: ArrayLike<number> }[]>;
  /** Every throw checked against a given model. */
  checkThrows(model: PaperModel): Promise<ThrowCheck[]>;
}

export interface CalibrationInput {
  tracks: WorldTrack[];
  /** Which corrections to fit; the others keep their value from `start`. */
  fit: ParamKey[];
  start: PaperModel;
  /** Prior centre (the published model). */
  prior: PaperModel;
  maxIter?: number;
  onProgress?(stage: string, fraction: number): void;
  cancelled?(): boolean;
}

export interface FittedParam {
  key: ParamKey;
  value: number;
  /** 68 % interval (one standard deviation). */
  lo: number;
  hi: number;
  prior: number;
  /** Posterior over prior uncertainty: near 0 = set by the throws, near 1 = still the published value. */
  sigmaRatio: number;
}

export interface CalibrationResult {
  model: PaperModel;
  params: FittedParam[];
  /** Correlation between fitted parameters (same order as params). */
  correlation: number[][];
  /** Every throw checked against the starting model and against the calibrated one. */
  before: ThrowCheck[];
  after: ThrowCheck[];
  rmsBefore: number;
  rmsAfter: number;
  iterations: number;
  converged: boolean;
  cancelled: boolean;
}

const pooledRms = (tracks: WorldTrack[], rms: number[]) => {
  let s = 0, n = 0;
  tracks.forEach((t, i) => { const k = t.t.length - 1; s += rms[i] ** 2 * k; n += k; });
  return n ? Math.sqrt(s / n) : NaN;
};

export async function calibrate(input: CalibrationInput, backend: CalibrationBackend): Promise<CalibrationResult> {
  const { tracks, fit, start, prior } = input;
  const T = tracks.length, K = fit.length;
  const defs = fit.map((k) => PARAM[k]);
  const progress = input.onProgress ?? (() => {});

  // 1. Each throw with the starting model: the "before" picture and the starting launches.
  progress('Checking each throw with the current model', 0);
  const before = await backend.checkThrows(start);
  const rmsBefore = pooledRms(tracks, before.map((b) => b.fit.rms));
  if (input.cancelled?.()) {
    return { model: start, params: [], correlation: [], before, after: [], rmsBefore, rmsAfter: NaN, iterations: 0, converged: false, cancelled: true };
  }

  // 2. All corrections and all launches together.
  const weights = tracks.map(throwWeight);
  const rowStart: number[] = [];
  let nData = 0;
  for (const t of tracks) { rowStart.push(nData); nData += 2 * (t.t.length - 1); }
  const nRows = nData + K + T;
  const P = K + 3 * T;
  const heights = before.map((b) => b.fit.launch.height);

  const modelOf = (u: ArrayLike<number>): PaperModel => {
    const m = { ...start };
    defs.forEach((d, k) => { m[d.key] = fromFit(d, u[k]); });
    return m;
  };
  const launchAt = (u: ArrayLike<number>, j: number) => launchOf([u[K + 3 * j], u[K + 3 * j + 1], u[K + 3 * j + 2]], heights[j]);

  const x0 = new Float64Array(P), lo = new Float64Array(P), hi = new Float64Array(P);
  defs.forEach((d, k) => { x0[k] = toFit(d, start[d.key]); lo[k] = toFit(d, d.lo); hi[k] = toFit(d, d.hi); });
  before.forEach((b, j) => {
    x0.set([b.fit.launch.speed, b.fit.launch.angleDeg, b.fit.launch.pitchOffsetDeg ?? 0], K + 3 * j);
    lo.set(LAUNCH_LO, K + 3 * j);
    hi.set(LAUNCH_HI, K + 3 * j);
  });

  const assemble = (u: ArrayLike<number>, pos: { x: ArrayLike<number>; h: ArrayLike<number> }[]) => {
    const r = new Float64Array(nRows);
    tracks.forEach((t, j) => r.set(throwResiduals(t, pos[j], weights[j]), rowStart[j]));
    defs.forEach((d, k) => { r[nData + k] = (u[k] - toFit(d, prior[d.key])) / d.sigma; });
    for (let j = 0; j < T; j++) r[nData + K + j] = u[K + 3 * j + 2] / TILT_SIGMA;
    return r;
  };

  const residuals = async (u: Float64Array) => {
    const model = modelOf(u);
    const pos = await backend.evaluate(tracks.map((_, j) => ({ throwIndex: j, model, launch: launchAt(u, j) })));
    return assemble(u, pos);
  };

  const jacobian = async (u: Float64Array, r: Float64Array): Promise<Float64Array[]> => {
    const model = modelOf(u);
    const jobs: SimJob[] = [];
    defs.forEach((d, k) => {
      const up = Float64Array.from(u);
      up[k] += d.step;
      const m = modelOf(up);
      for (let j = 0; j < T; j++) jobs.push({ throwIndex: j, model: m, launch: launchAt(u, j) });
    });
    for (let j = 0; j < T; j++) {
      for (let q = 0; q < 3; q++) {
        const up = Float64Array.from(u);
        up[K + 3 * j + q] += LAUNCH_STEP[q];
        jobs.push({ throwIndex: j, model, launch: launchAt(up, j) });
      }
    }
    const pos = await backend.evaluate(jobs);
    const cols: Float64Array[] = [];
    let n = 0;
    defs.forEach((d, k) => {
      const c = new Float64Array(nRows);
      for (let j = 0; j < T; j++) {
        const rj = throwResiduals(tracks[j], pos[n++], weights[j]);
        for (let i = 0; i < rj.length; i++) c[rowStart[j] + i] = (rj[i] - r[rowStart[j] + i]) / d.step;
      }
      c[nData + k] = 1 / d.sigma;
      cols.push(c);
    });
    for (let j = 0; j < T; j++) {
      for (let q = 0; q < 3; q++) {
        const c = new Float64Array(nRows);
        const rj = throwResiduals(tracks[j], pos[n++], weights[j]);
        for (let i = 0; i < rj.length; i++) c[rowStart[j] + i] = (rj[i] - r[rowStart[j] + i]) / LAUNCH_STEP[q];
        if (q === 2) c[nData + K + j] = 1 / TILT_SIGMA;
        cols.push(c);
      }
    }
    return cols;
  };

  const maxIter = input.maxIter ?? 30;
  progress('Calibrating', 0);
  const res = await levenbergMarquardt({
    // Settled once a step improves the fit by less than 0.01 %: far below what the tracking can tell apart.
    x0, lo, hi, residuals, jacobian, maxIter, tol: 1e-4, cancelled: input.cancelled,
    onIter: (it) => progress('Calibrating', it / maxIter),
  });
  const model = modelOf(res.x);

  // 3. Uncertainty: data information scaled by how well the model fits (reduced chi-square), plus the priors.
  progress('Working out the uncertainty', 1);
  const J = res.cancelled ? undefined : await jacobian(res.x, res.r);
  let ssData = 0, nEff = 0;
  for (let i = 0; i < nData; i++) ssData += res.r[i] ** 2;
  tracks.forEach((t, j) => { nEff += 2 * (t.t.length - 1) * (weights[j] * POINT_SIGMA) ** 2; });
  const s2 = Math.max(1, ssData / Math.max(1, nEff - P));
  const params: FittedParam[] = [];
  let correlation: number[][] = [];
  if (J) {
    // Split each column into its data and prior parts: information = Jd'Jd / s2 + Jp'Jp.
    const scaled = J.map((c) => {
      const out = Float64Array.from(c);
      for (let i = 0; i < nData; i++) out[i] /= Math.sqrt(s2);
      return out;
    });
    const C = normalInverse(scaled);
    defs.forEach((d, k) => {
      const sd = Math.sqrt(Math.max(0, C[k * P + k]));
      const u = res.x[k];
      params.push({
        key: d.key, value: model[d.key], prior: prior[d.key],
        lo: Math.max(d.lo, fromFit(d, u - sd)), hi: Math.min(d.hi, fromFit(d, u + sd)),
        sigmaRatio: sd / d.sigma,
      });
    });
    correlation = defs.map((_, a) => defs.map((__, b) => C[a * P + b] / Math.sqrt(C[a * P + a] * C[b * P + b])));
  }

  progress('Checking each throw with the calibrated model', 1);
  const after = res.cancelled ? [] : await backend.checkThrows(model);
  return {
    model, params, correlation, before, after,
    rmsBefore, rmsAfter: pooledRms(tracks, after.map((a) => a.fit.rms)),
    iterations: res.iterations, converged: res.converged, cancelled: res.cancelled,
  };
}
