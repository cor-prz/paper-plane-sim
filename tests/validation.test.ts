import { describe, expect, it } from 'vitest';
import { ScaleRef, TrackPoint, estimateLaunch, flightToPixels, frameOf, landing, measure, quadFit, toMeters, toPixels } from '../src/validation/track';
import { calibrate, fitLaunch, rmsError, simTrack, trackStart } from '../src/validation/fit';
import { localBackend } from '../src/validation/local';
import { PUBLISHED_MODEL, aeroOf } from '../src/validation/model';
import { parseThrows, throwFile, ThrowRecord } from '../src/validation/records';
import { levenbergMarquardt, fdJacobian } from '../src/math/lm';
import { buildPlane, withAero } from '../src/physics/plane';
import { simulate } from '../src/physics/flight';
import { makeEnvironment } from '../src/physics/atmosphere';
import { PlaneSpec, planeShape } from '../src/designs/planeSpec';

const DART: PlaneSpec = { kind: 'dart', dart: { paper: 'a4', dihedralDeg: 10, elevatorDeg: 5, elevatorChordMm: 15, keelDepthMm: 25 }, noseClip: false };
const env = makeEnvironment();
const dart = buildPlane(planeShape(DART));

/** A model flight sampled like a video (CG positions), with optional Gaussian noise. */
function videoTrack(plane: typeof dart, launch: Parameters<typeof simulate>[1], fps = 60, noise = 0, seed = 1, dt = 2e-3) {
  const f = simulate(plane, launch, env, { dt, sampleInterval: 1 / fps });
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const g = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const S = f.samples.filter((q) => q.pos[1] > 0.05);
  return { t: S.map((q) => q.t), x: S.map((q) => q.pos[0] + noise * g()), h: S.map((q) => q.pos[1] + noise * g()) };
}

describe('from video pixels to metres', () => {
  // A camera rolled by 3 degrees, 140 px per metre; marks 0 and 5 m along the floor.
  const roll = (3 * Math.PI) / 180;
  const cam = (x: number, h: number): [number, number] => {
    const u = 200 + 140 * x, v = 650 - 140 * h;
    return [640 + Math.cos(roll) * (u - 640) - Math.sin(roll) * (v - 360), 360 + Math.sin(roll) * (u - 640) + Math.cos(roll) * (v - 360)];
  };
  const scale: ScaleRef = { a: cam(0, 0), b: cam(5, 0), meters: 5 };

  it('undoes the camera tilt and scale, and maps back', () => {
    const f = frameOf(scale)!;
    expect(f.scale).toBeCloseTo(140, 9);
    const [x, h] = toMeters(f, cam(2.3, 1.7));
    expect(x).toBeCloseTo(2.3, 9);
    expect(h).toBeCloseTo(1.7, 9);
    const p = toPixels(f, 2.3, 1.7);
    expect(p[0]).toBeCloseTo(cam(2.3, 1.7)[0], 9);
    expect(frameOf({ ...scale, b: scale.a })).toBeUndefined();
  });

  it('measures time from the first point, distance along the flight in either direction', () => {
    const pts: TrackPoint[] = [0, 1, 2, 3].map((k) => ({ frame: 40 + 2 * k, x: cam(1 + 0.2 * k, 1.5 - 0.01 * k)[0], y: cam(1 + 0.2 * k, 1.5 - 0.01 * k)[1] }));
    const m = measure(pts, scale, { fileFps: 30, recordedFps: 240 })!;
    expect(m.t[3]).toBeCloseTo(6 / 240, 12); // slow motion: each file frame is 1/240 s
    expect(m.x[3]).toBeCloseTo(0.6, 9);
    expect(m.h[3]).toBeCloseTo(1.47, 9);
    // Flying the other way (marks clicked in the same order): still positive distances.
    const back = measure(pts.map((p, i) => ({ ...p, x: cam(4 - 0.2 * i, 1.5)[0], y: cam(4 - 0.2 * i, 1.5)[1] })), scale, { fileFps: 30, recordedFps: 30 })!;
    expect(back.direction).toBe(-1);
    expect(back.x[3]).toBeCloseTo(0.6, 9);
    const q = flightToPixels(scale, back, 0.6, 1.5)!;
    expect(q[0]).toBeCloseTo(cam(3.4, 1.5)[0], 9);
  });

  it('fits a quadratic exactly, and reads the launch of a parabola', () => {
    const t = [0, 0.1, 0.25, 0.4, 0.7];
    const [a, b, c] = quadFit(t, t.map((x) => 2 - 3 * x + 0.5 * x * x));
    expect([a, b, c].map((v) => +v.toFixed(9))).toEqual([2, -3, 0.5]);
    const tt = Array.from({ length: 10 }, (_, i) => i / 60);
    const est = estimateLaunch({ t: tt, x: tt.map((x) => 6 * x), h: tt.map((x) => 1.7 + 2 * x - 4.9 * x * x) });
    expect(est.speed).toBeCloseTo(Math.hypot(6, 2), 9);
    expect(est.angleDeg).toBeCloseTo((Math.atan2(2, 6) * 180) / Math.PI, 9);
    expect(est.height).toBeCloseTo(1.7, 9);
  });

  it('a track ends on the floor if its last point is near it', () => {
    expect(landing({ t: [0, 1], x: [0, 5], h: [1.7, 0.1] })).toEqual({ distance: 5, time: 1, landed: true });
    expect(landing({ t: [0, 1], x: [0, 5], h: [1.7, 0.6] }).landed).toBe(false);
  });
});

describe('least squares', () => {
  it('Levenberg-Marquardt fits an exponential and respects bounds', async () => {
    const t = Array.from({ length: 20 }, (_, i) => i * 0.2);
    const y = t.map((x) => 3 * Math.exp(-0.7 * x));
    const residuals = (p: Float64Array) => Float64Array.from(t.map((x, i) => p[0] * Math.exp(-p[1] * x) - y[i]));
    const res = await levenbergMarquardt({ x0: [1, 0.1], residuals, jacobian: (p, r) => fdJacobian(residuals, p, r, [1e-6, 1e-6]) });
    expect(res.x[0]).toBeCloseTo(3, 4);
    expect(res.x[1]).toBeCloseTo(0.7, 4);
    const bounded = await levenbergMarquardt({ x0: [1, 0.1], hi: [2, 5], residuals, jacobian: (p, r) => fdJacobian(residuals, p, r, [1e-6, 1e-6]) });
    expect(bounded.x[0]).toBeLessThanOrEqual(2);
  });
});

describe('model against a measured throw', () => {
  it('the calibration factors at their published values change nothing', () => {
    const launch = { speed: 6, angleDeg: 5, height: 1.8 };
    expect(simulate(withAero(dart, aeroOf(PUBLISHED_MODEL)), launch, env).distance).toBe(simulate(dart, launch, env).distance);
  });

  it('positions at measured times match the flight, also past the floor', () => {
    const launch = { speed: 6, angleDeg: 5, height: 1.8 };
    const f = simulate(dart, launch, env, { dt: 2e-3, sampleInterval: 2e-3 });
    const s = f.samples[300];
    const p = simTrack(dart, launch, env, [0, s.t, f.time + 0.3]);
    expect(p.x[1]).toBeCloseTo(s.pos[0], 9);
    expect(p.h[1]).toBeCloseTo(s.pos[1], 9);
    expect(p.h[2]).toBeLessThan(0); // carries on through the floor, so a fit stays smooth
  });

  it('recovers how a plane was thrown from its track', async () => {
    const launch = { speed: 7, angleDeg: 8, height: 1.7, pitchOffsetDeg: 0 };
    const track = videoTrack(dart, launch);
    const fit = await fitLaunch(dart, track, env);
    expect(fit.launch.speed).toBeCloseTo(7, 1);
    expect(fit.launch.angleDeg).toBeCloseTo(8, 0);
    expect(fit.rms).toBeLessThan(0.005);
    // The first 0.3 s alone already gives speed and direction closely.
    const head = await fitLaunch(dart, trackStart(track), env);
    expect(Math.abs(head.launch.speed - 7)).toBeLessThan(0.15);
    expect(Math.abs(head.launch.angleDeg - 8)).toBeLessThan(1.5);
  });

  it('calibration finds the surface drag that made the throws, from noisy tracks', async () => {
    const truth = { ...PUBLISHED_MODEL, frictionFactor: 1.8 };
    const real = withAero(dart, aeroOf(truth));
    const dt = 4e-3;
    const throws = [
      { speed: 6, angleDeg: 5, height: 1.7, pitchOffsetDeg: 2 },
      { speed: 9, angleDeg: 12, height: 1.8, pitchOffsetDeg: -1 },
    ].map((launch, i) => ({ plane: DART, env, track: videoTrack(real, launch, 60, 0.01, 11 + i, dt) }));
    const res = await calibrate({ tracks: throws.map((d) => d.track), fit: ['frictionFactor'], start: PUBLISHED_MODEL, prior: PUBLISHED_MODEL }, localBackend(throws, dt));
    const ff = res.params[0];
    expect(ff.value).toBeGreaterThan(1.7);
    expect(ff.value).toBeLessThan(1.9);
    expect(ff.lo).toBeLessThan(1.8 + 0.05);
    expect(ff.hi).toBeGreaterThan(1.8 - 0.05);
    expect(ff.sigmaRatio).toBeLessThan(0.2); // set by the throws, not the prior
    expect(res.rmsAfter).toBeLessThan(0.02); // down to the 1 cm noise (x and height)
    expect(res.rmsBefore).toBeGreaterThan(3 * res.rmsAfter);
    // Predictions from the first 0.3 s: the calibrated model lands where the throws did.
    res.after.forEach((c, j) => {
      const tr = throws[j].track;
      expect(Math.abs(c.predicted.distance - tr.x[tr.x.length - 1])).toBeLessThan(0.25);
    });
    expect(rmsError(throws[0].track, simTrack(real, res.after[0].fit.launch, env, throws[0].track.t, dt))).toBeLessThan(0.02);
  }, 120_000);
});

describe('throw records', () => {
  const good: ThrowRecord = {
    id: 't1', name: 'Throw 1', created: '2026-12-03T10:00:00Z', plane: { name: 'Classic dart', spec: DART },
    air: { temperatureC: 20, altitude: 0, headwind: 0 }, video: { name: 'a.mp4', width: 1920, height: 1080, fileFps: 60, recordedFps: 60, frames: 300 },
    scale: { a: [100, 900], b: [1100, 910], meters: 5 }, points: [{ frame: 10, x: 120, y: 500 }], outcome: 'straight', use: true,
  };

  it('a saved file reads back the same, and anything malformed is skipped', () => {
    const file = JSON.parse(JSON.stringify(throwFile([good])));
    expect(parseThrows(file).throws).toEqual([good]);
    const bad = [{ ...good, id: 't2', points: [{ frame: 'x' }] }, { ...good, id: 't3', plane: { name: 'x', spec: { kind: 'jet' } } }, null];
    const got = parseThrows({ ...file, throws: [...file.throws, ...bad] });
    expect(got.throws.map((t) => t.id)).toEqual(['t1']);
    expect(got.skipped).toBe(3);
    expect(parseThrows('nonsense').throws).toEqual([]);
  });
});
