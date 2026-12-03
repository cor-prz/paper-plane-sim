import { describe, expect, it } from 'vitest';
import {
  COMPARE_DT, SITUATIONS, SITUATION_GUST_THROWS, SWEEPS, ThrowSettings, flightSetup, gustThrows, mapThrows,
  MAP_ANGLES, MAP_SPEEDS, quantile, situationThrows, spread, sweepThrows,
} from '../src/sim/scenarios';
import { FlightSummary, PlaneCache, executeTask } from '../src/sim/tasks';
import { PlaneSpec, planeShape } from '../src/designs/planeSpec';
import { makeDart } from '../src/designs/dart';
import { buildPlane } from '../src/physics/plane';
import { simulate } from '../src/physics/flight';
import { makeEnvironment } from '../src/physics/atmosphere';

const BASE: ThrowSettings = {
  speed: 6, angleDeg: 5, height: 1.8, rollDeg: 0, pitchOffsetDeg: 0, headwind: 0, crosswind: 0,
  altitude: 0, temperatureC: 20, gusts: 0, gustSize: 5, gustSeed: 1,
};
const DART: PlaneSpec = { kind: 'dart', dart: { paper: 'a4', dihedralDeg: 10, elevatorDeg: 5, elevatorChordMm: 15, keelDepthMm: 25 }, noseClip: false };

describe('throw settings', () => {
  it('a headwind blows toward the thrower, and no gusts means a steady wind', () => {
    const { launch, env } = flightSetup({ ...BASE, headwind: 2, crosswind: 1 });
    expect(env.wind).toEqual([-2, 0, 1]);
    expect(env.gusts).toBeUndefined();
    expect(launch).toMatchObject({ speed: 6, angleDeg: 5, height: 1.8 });
    expect(flightSetup({ ...BASE, gusts: 0.4, gustSeed: 9 }).env.gusts).toEqual({ intensity: 0.4, lengthScale: 5, seed: 9 });
  });

  it('the plane spec folds the same dart as the parametric model', () => {
    const a = buildPlane(planeShape(DART)), b = buildPlane(makeDart());
    expect(a.mass.mass).toBe(b.mass.mass);
    expect(a.mass.cg).toEqual(b.mass.cg);
  });

  it('a task gives exactly the flight the Fly tab shows', () => {
    const f = executeTask({ kind: 'throw', plane: DART, ...flightSetup(BASE), dt: 1e-3 }, new PlaneCache()) as FlightSummary;
    const direct = simulate(buildPlane(makeDart()), { speed: 6, angleDeg: 5, height: 1.8, rollDeg: 0, pitchOffsetDeg: 0 }, makeEnvironment());
    expect(f.distance).toBe(direct.distance);
    expect(f.flipped).toBe(direct.wentInverted);
  });

  it('the faster comparison step changes distances by under 0.2 %', () => {
    const cache = new PlaneCache();
    for (const t of [BASE, { ...BASE, speed: 10, angleDeg: 20 }, { ...BASE, headwind: 1.5, gusts: 0.5 }]) {
      const fine = executeTask({ kind: 'throw', plane: DART, ...flightSetup(t), dt: 1e-3 }, cache) as FlightSummary;
      const fast = executeTask({ kind: 'throw', plane: DART, ...flightSetup(t), dt: COMPARE_DT }, cache) as FlightSummary;
      expect(Math.abs(fast.distance / fine.distance - 1)).toBeLessThan(0.002);
    }
  });
});

describe('scenarios', () => {
  it('sweeps change one setting and keep the rest', () => {
    const t = sweepThrows({ ...BASE, height: 2.2 }, 'speed');
    expect(t.map((x) => x.speed)).toEqual(SWEEPS.speed.values);
    expect(t.every((x) => x.height === 2.2 && x.angleDeg === 5)).toBe(true);
  });

  it('every plane meets the same gusts', () => {
    const t = gustThrows(BASE, 0.6, 5);
    expect(t.map((x) => x.gustSeed)).toEqual([1, 2, 3, 4, 5]);
    expect(t.every((x) => x.gusts === 0.6)).toBe(true);
  });

  it('situations: one throw in steady air, several through gusts', () => {
    for (const s of SITUATIONS) {
      const t = situationThrows({ ...BASE, headwind: 3, altitude: 1000 }, s);
      expect(t).toHaveLength((s.set.gusts ?? 0) > 0 ? SITUATION_GUST_THROWS : 1);
      for (const x of t) {
        expect(x.speed).toBe(6); // the user's throw...
        expect(x.headwind).toBe(s.set.headwind ?? 3); // ...in the situation's air
        expect(x.altitude).toBe(s.set.altitude ?? 0);
      }
    }
  });

  it('the throw map covers every speed and direction once', () => {
    const t = mapThrows(BASE);
    expect(t).toHaveLength(MAP_SPEEDS.length * MAP_ANGLES.length);
    expect(t[MAP_SPEEDS.length + 2]).toMatchObject({ angleDeg: MAP_ANGLES[1], speed: MAP_SPEEDS[2] });
  });

  it('spread statistics', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    const s = spread([5, 1, 4, 2, 3]);
    expect(s).toMatchObject({ n: 5, median: 3, min: 1, max: 5, q1: 2, q3: 4 });
    expect(s.p10).toBeCloseTo(1.4, 12);
  });
});
