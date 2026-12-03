/**
 * Throw settings, and the comparisons built from them: sweeps of one setting, repeated throws
 * in gusty air, a map of throw speed x direction, and a fixed set of everyday situations.
 */
import { Environment, makeEnvironment } from '../physics/atmosphere';
import { Launch } from '../physics/flight';
import { FlightSummary } from './tasks';

/** Everything about one throw except the plane (the Fly tab's throw and air settings). */
export interface ThrowSettings {
  speed: number;
  angleDeg: number;
  height: number;
  rollDeg: number;
  pitchOffsetDeg: number;
  /** Toward the thrower (m/s, at 2 m height); negative = tailwind. */
  headwind: number;
  /** From the left (m/s, at 2 m height). */
  crosswind: number;
  altitude: number;
  temperatureC: number;
  /** Gust strength, standard deviation of horizontal gusts (m/s). 0 = steady wind. */
  gusts: number;
  /** Typical gust size (m). */
  gustSize: number;
  /** Which gust pattern. */
  gustSeed: number;
}

export function flightSetup(s: ThrowSettings): { launch: Launch; env: Environment } {
  return {
    launch: { speed: s.speed, angleDeg: s.angleDeg, height: s.height, rollDeg: s.rollDeg, pitchOffsetDeg: s.pitchOffsetDeg },
    env: makeEnvironment({
      altitude: s.altitude,
      temperatureC: s.temperatureC,
      wind: [-s.headwind, 0, s.crosswind],
      gusts: s.gusts > 0 ? { intensity: s.gusts, lengthScale: s.gustSize, seed: s.gustSeed } : undefined,
    }),
  };
}

/** Time step for comparisons: half the cost of the Fly tab's 1 ms; distances agree within 0.2 %. */
export const COMPARE_DT = 2e-3;

// ------------------------------------------------------------------ what is measured

export type Metric = 'distance' | 'time';

export const METRICS: Record<Metric, { label: string; unit: string; digits: number; get: (f: FlightSummary) => number }> = {
  distance: { label: 'Distance', unit: 'm', digits: 2, get: (f) => f.distance },
  time: { label: 'Flight time', unit: 's', digits: 2, get: (f) => f.time },
};

// ------------------------------------------------------------------ sweeps

export type SweepKey = 'speed' | 'angleDeg' | 'pitchOffsetDeg' | 'height' | 'headwind' | 'crosswind' | 'altitude';

const range = (a: number, b: number, step: number) => {
  const out: number[] = [];
  for (let v = a; v <= b + step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
};

export const SWEEPS: Record<SweepKey, { label: string; unit: string; digits: number; values: number[] }> = {
  speed: { label: 'Throw speed', unit: 'm/s', digits: 1, values: range(1, 14, 0.5) },
  angleDeg: { label: 'Throw direction', unit: '°', digits: 0, values: range(-20, 50, 2.5) },
  pitchOffsetDeg: { label: 'Nose tilt at release', unit: '°', digits: 0, values: range(-10, 20, 1) },
  height: { label: 'Release height', unit: 'm', digits: 1, values: range(0.5, 3, 0.1) },
  headwind: { label: 'Headwind (− = tailwind)', unit: 'm/s', digits: 1, values: range(-5, 5, 0.5) },
  crosswind: { label: 'Crosswind', unit: 'm/s', digits: 1, values: range(0, 5, 0.25) },
  altitude: { label: 'Altitude', unit: 'm', digits: 0, values: range(0, 4000, 250) },
};

export function sweepThrows(base: ThrowSettings, key: SweepKey): ThrowSettings[] {
  return SWEEPS[key].values.map((v) => ({ ...base, [key]: v }));
}

// ------------------------------------------------------------------ gusty air

/** The same n gust patterns for every plane (seeds 1..n), so planes meet the same air. */
export function gustThrows(base: ThrowSettings, gusts: number, n: number): ThrowSettings[] {
  return Array.from({ length: n }, (_, i) => ({ ...base, gusts, gustSeed: i + 1 }));
}

// ------------------------------------------------------------------ best throw

export const MAP_SPEEDS = range(2, 14, 1);
export const MAP_ANGLES = range(-15, 45, 5);

/** Row-major: one row per angle (MAP_ANGLES), one column per speed (MAP_SPEEDS). */
export function mapThrows(base: ThrowSettings): ThrowSettings[] {
  return MAP_ANGLES.flatMap((angleDeg) => MAP_SPEEDS.map((speed) => ({ ...base, speed, angleDeg })));
}

// ------------------------------------------------------------------ situations

export interface Situation {
  key: string;
  label: string;
  detail: string;
  set: Partial<ThrowSettings>;
}

/** Thrown with your Fly tab throw; the air is set by the situation. Gusts are 5 m across. */
export const SITUATIONS: Situation[] = [
  { key: 'indoors', label: 'Indoors', detail: 'still air, 20 °C', set: { headwind: 0, crosswind: 0, gusts: 0, altitude: 0, temperatureC: 20 } },
  { key: 'into', label: 'Light breeze, thrown into it', detail: '1.5 m/s headwind, 0.3 m/s gusts', set: { headwind: 1.5, crosswind: 0, gusts: 0.3 } },
  { key: 'with', label: 'Light breeze, thrown with it', detail: '1.5 m/s tailwind, 0.3 m/s gusts', set: { headwind: -1.5, crosswind: 0, gusts: 0.3 } },
  { key: 'side', label: 'Light breeze from the side', detail: '1.5 m/s from the left, 0.3 m/s gusts', set: { headwind: 0, crosswind: 1.5, gusts: 0.3 } },
  { key: 'windy', label: 'Windy day, thrown into it', detail: '4 m/s headwind, 0.8 m/s gusts', set: { headwind: 4, crosswind: 0, gusts: 0.8 } },
  { key: 'mountains', label: 'Hot day in the mountains', detail: '2,500 m, 30 °C, still air', set: { headwind: 0, crosswind: 0, gusts: 0, altitude: 2500, temperatureC: 30 } },
];

/** Throws per situation with gusts (each a different gust pattern). */
export const SITUATION_GUST_THROWS = 15;

export function situationThrows(base: ThrowSettings, s: Situation): ThrowSettings[] {
  const t: ThrowSettings = { ...base, altitude: 0, temperatureC: 20, gustSize: 5, ...s.set };
  return t.gusts > 0 ? gustThrows(t, t.gusts, SITUATION_GUST_THROWS) : [t];
}

// ------------------------------------------------------------------ statistics

export interface Spread {
  n: number;
  median: number;
  /** 10th and 90th percentiles: 8 throws in 10 land between them. */
  p10: number;
  p90: number;
  q1: number;
  q3: number;
  min: number;
  max: number;
}

/** Linear-interpolation quantile of sorted values. */
export function quantile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const i = p * (sorted.length - 1);
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

export function spread(values: number[]): Spread {
  const s = [...values].sort((a, b) => a - b);
  return {
    n: s.length, median: quantile(s, 0.5), p10: quantile(s, 0.1), p90: quantile(s, 0.9),
    q1: quantile(s, 0.25), q3: quantile(s, 0.75), min: s[0], max: s[s.length - 1],
  };
}
