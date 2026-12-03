import { describe, expect, it } from 'vitest';
import { gustModes, makeWindField, newAirSample, resolvedFraction, searsMagnitude } from '../src/physics/wind';
import { makeEnvironment } from '../src/physics/atmosphere';
import { makeDart } from '../src/designs/dart';
import { buildPlane } from '../src/physics/plane';
import { simulate } from '../src/physics/flight';

const throwIt = { speed: 6, angleDeg: 5, height: 1.8 };

describe('mean wind near the ground', () => {
  it('follows the log law: full speed at 2 m, slower below, calm at the roughness height', () => {
    const f = makeWindField(makeEnvironment({ wind: [-3, 0, 0] }), 0.1);
    const s = newAirSample();
    f.at([0, 2, 0], 0, s);
    expect(s.v[0]).toBeCloseTo(-3, 12);
    f.at([0, 0.5, 0], 0, s);
    expect(s.v[0]).toBeCloseTo(-3 * Math.log(0.5 / 0.03) / Math.log(2 / 0.03), 12);
    f.at([0, 0.02, 0], 0, s);
    expect(s.v[0]).toBe(-0);
    expect(makeWindField(makeEnvironment({ wind: [-3, 0, 0], windProfile: null }), 0.1).uniform).toBe(true);
  });
});

describe('gusts', () => {
  const spec = { intensity: 0.5, lengthScale: 4, seed: 7 };

  it('have the requested strength (horizontal) and half of it vertically', () => {
    // Spatial variance of one realization is sum(b^2)/2; average it over many realizations.
    const acc = [0, 0, 0];
    const seeds = 400;
    for (let s = 0; s < seeds; s++) {
      const { b } = gustModes({ ...spec, seed: s }, 0);
      for (let i = 0; i < b.length; i++) acc[i % 3] += (b[i] * b[i]) / 2 / seeds;
    }
    // A small share of the energy lies in gusts shorter than 15 cm and is left out.
    expect(Math.sqrt(acc[0])).toBeGreaterThan(0.95 * 0.5);
    expect(Math.sqrt(acc[0])).toBeLessThan(1.02 * 0.5);
    expect(Math.sqrt(acc[2]) / Math.sqrt(acc[0])).toBeCloseTo(1, 1);
    expect(Math.sqrt(acc[1]) / Math.sqrt(acc[0])).toBeCloseTo(0.5, 1);
  });

  it('have the requested size: von Kármán integral length scale', () => {
    // Isotropic turbulence: L = (3 pi / 4) E[1/k] over the energy spectrum (Hinze). Modes are drawn
    // from the resolved band only, which holds a fraction F of the energy: L = (3 pi / 4) F E_band[1/k].
    let sum = 0, count = 0;
    for (let s = 0; s < 300; s++) {
      const { k } = gustModes({ ...spec, seed: s }, 0);
      for (let i = 0; i < k.length; i += 3) { sum += 1 / Math.hypot(k[i], k[i + 1], k[i + 2]); count++; }
    }
    const F = resolvedFraction(spec.lengthScale);
    expect(F).toBeGreaterThan(0.9);
    expect(Math.abs(((3 * Math.PI) / 4) * F * (sum / count) / spec.lengthScale - 1)).toBeLessThan(0.02);
  });

  it('report the exact velocity gradient', () => {
    const f = makeWindField(makeEnvironment({ wind: [-2, 0, 1], gusts: spec }), 0.2);
    const s = newAirSample(), a = newAirSample(), b = newAirSample();
    const p = [3.1, 1.2, -0.4], t = 0.7, h = 1e-6;
    f.at(p, t, s);
    for (let j = 0; j < 3; j++) {
      const p1 = [...p], p2 = [...p];
      p1[j] += h; p2[j] -= h;
      f.at(p1, t, a);
      f.at(p2, t, b);
      for (let i = 0; i < 3; i++) expect(s.grad[i * 3 + j]).toBeCloseTo((a.v[i] - b.v[i]) / (2 * h), 5);
    }
  });

  it('are weakened for gusts much shorter than the chord (Sears)', () => {
    expect(searsMagnitude(0)).toBeCloseTo(1, 12);
    expect(searsMagnitude(0.1)).toBeLessThan(1);
    expect(searsMagnitude(10) * Math.sqrt(2 * Math.PI * 10)).toBeCloseTo(1, 1);
  });

  it('a plane feels a turning airflow as an exact rotation', () => {
    const P = buildPlane(makeDart()).gustRotation;
    const om = [0.3, -0.7, 1.1];
    // v = om x r  ->  G = [om]x
    const G = [0, -om[2], om[1], om[2], 0, -om[0], -om[1], om[0], 0];
    for (let a = 0; a < 3; a++) {
      let s = 0;
      for (let q = 0; q < 9; q++) s += P[a * 9 + q] * G[q];
      expect(s).toBeCloseTo(om[a], 6);
    }
  });
});

describe('flying in moving air', () => {
  const plane = buildPlane(makeDart());

  it('repeats exactly with the same gusts, and differs with other gusts', () => {
    const env = (seed: number) => makeEnvironment({ wind: [-1, 0, 0], gusts: { intensity: 0.6, lengthScale: 4, seed } });
    const a = simulate(plane, throwIt, env(3)), b = simulate(plane, throwIt, env(3)), c = simulate(plane, throwIt, env(4));
    expect(b.distance).toBe(a.distance);
    expect(Math.abs(c.distance - a.distance)).toBeGreaterThan(1e-3);
  });

  it('zero gusts and no wind is the same as still air', () => {
    const calm = simulate(plane, throwIt, makeEnvironment());
    const zero = simulate(plane, throwIt, makeEnvironment({ gusts: { intensity: 0, lengthScale: 4, seed: 1 } }));
    expect(zero.distance).toBe(calm.distance);
  });

  it('gusty air spreads the landing points out', () => {
    const d: number[] = [];
    for (let seed = 1; seed <= 8; seed++) {
      d.push(simulate(plane, throwIt, makeEnvironment({ gusts: { intensity: 0.8, lengthScale: 3, seed } }), { dt: 2e-3 }).distance);
    }
    const mean = d.reduce((a, b) => a + b) / d.length;
    const sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / d.length);
    expect(sd).toBeGreaterThan(0.1);
  });
});
