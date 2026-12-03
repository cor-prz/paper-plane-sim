import { describe, expect, it } from 'vitest';
import { makeDart, noseClip } from '../src/designs/dart';
import { buildPlane } from '../src/physics/plane';
import { simulate } from '../src/physics/flight';
import { analyzeGlide } from '../src/physics/analysis';
import { makeEnvironment } from '../src/physics/atmosphere';

const env = makeEnvironment();
const dart = buildPlane(makeDart());

describe('flight integrator', () => {
  it('reproduces the analytic projectile in (almost) no air', () => {
    const vacuum = { ...env, air: { ...env.air, rho: 1e-12 } };
    const v = 5, ang = (30 * Math.PI) / 180, h = 2;
    const r = simulate(dart, { speed: v, angleDeg: 30, height: h }, vacuum, { dt: 1e-3 });
    const vx = v * Math.cos(ang), vy = v * Math.sin(ang), g = env.g;
    const tLand = (vy + Math.sqrt(vy * vy + 2 * g * h)) / g; // CG reaches y = 0
    // Touchdown is detected at the lowest point of the plane (a few cm above the CG), so compare loosely.
    expect(r.distance).toBeGreaterThan(vx * tLand * 0.97);
    expect(r.distance).toBeLessThan(vx * tLand * 1.001);
    expect(r.maxHeight).toBeCloseTo(h + (vy * vy) / (2 * g), 3);
  });

  it('is converged in time step', () => {
    const launch = { speed: 6, angleDeg: 5, height: 1.8 };
    const a = simulate(dart, launch, env, { dt: 2e-3 });
    const b = simulate(dart, launch, env, { dt: 5e-4 });
    expect(Math.abs(a.distance / b.distance - 1)).toBeLessThan(0.005);
  });

  it('flies straight when thrown straight (symmetry)', () => {
    const r = simulate(dart, { speed: 6, angleDeg: 5, height: 1.8 }, env);
    expect(Math.abs(r.drift)).toBeLessThan(1e-6);
    expect(r.landed).toBe(true);
  });
});

describe('dart glide', () => {
  it('trims in a stable glide with plausible numbers', () => {
    const g = analyzeGlide(dart, env);
    expect(g.trimmed).toBe(true);
    expect(g.staticMargin).toBeGreaterThan(0);
    expect(g.glideRatio).toBeGreaterThan(2);
    expect(g.glideRatio).toBeLessThan(8);
    expect(g.speed).toBeGreaterThan(2);
    expect(g.speed).toBeLessThan(10);
  });

  it('a perfectly flat dart (no elevator) trims at ~zero lift and dives', () => {
    const g = analyzeGlide(buildPlane(makeDart({ elevatorDeg: 0 })), env);
    expect(Math.abs(g.alphaDeg)).toBeLessThan(1);
    expect(g.glideAngleDeg).toBeGreaterThan(45);
  });

  it('a nose clip adds stability and speed', () => {
    const base = analyzeGlide(dart, env);
    const clipped = analyzeGlide(buildPlane(makeDart({ pointMasses: [noseClip()] })), env);
    expect(clipped.cgFromNose).toBeLessThan(base.cgFromNose);
    expect(clipped.staticMargin).toBeGreaterThan(base.staticMargin);
    expect(clipped.speed).toBeGreaterThan(base.speed);
  });
});
