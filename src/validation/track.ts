/**
 * From clicks on a video to a measured flight: image pixels -> metres in the plane of the flight,
 * frame numbers -> seconds, and a first estimate of how the plane was thrown.
 *
 * The camera looks straight at the flight from the side, far enough away that the plane stays at
 * about the same distance from it. Two marks on the floor along the flight line (a tape measure)
 * give the scale, the floor level and which way is level, so a tilted camera does not matter.
 */
import { luFactor, luSolve } from '../math/linalg';

/** A point in the video's own pixels (x right, y down). */
export type Px = [number, number];

/** Two marks on the floor under the flight line, a known distance apart. */
export interface ScaleRef {
  a: Px;
  b: Px;
  meters: number;
}

/** The plane's position in one frame (video pixels). */
export interface TrackPoint {
  frame: number;
  x: number;
  y: number;
}

export interface VideoTiming {
  /** Frames per second of the file (how frames are numbered). */
  fileFps: number;
  /** Frames per second the camera captured: higher than fileFps for a slowed-down clip. */
  recordedFps: number;
}

/** A measured flight: time since the first point, distance travelled and height above the floor (m). */
export interface WorldTrack {
  t: number[];
  x: number[];
  h: number[];
}

export interface Frame2D {
  /** Pixels per metre. */
  scale: number;
  /** Unit vector along the floor line, from a to b (image axes). */
  along: Px;
  /** Unit vector pointing up, perpendicular to the floor line (image axes). */
  up: Px;
  origin: Px;
}

export function frameOf(s: ScaleRef): Frame2D | undefined {
  const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
  const len = Math.hypot(dx, dy);
  if (!(len > 1) || !(s.meters > 0)) return undefined;
  const along: Px = [dx / len, dy / len];
  // Perpendicular, pointing to the top of the image.
  let up: Px = [along[1], -along[0]];
  if (up[1] > 0) up = [-up[0], -up[1]];
  return { scale: len / s.meters, along, up, origin: s.a };
}

/** Metres along the floor line from mark a, and height above the floor. */
export function toMeters(f: Frame2D, p: Px): [number, number] {
  const dx = p[0] - f.origin[0], dy = p[1] - f.origin[1];
  return [(dx * f.along[0] + dy * f.along[1]) / f.scale, (dx * f.up[0] + dy * f.up[1]) / f.scale];
}

export function toPixels(f: Frame2D, along: number, height: number): Px {
  return [
    f.origin[0] + (along * f.along[0] + height * f.up[0]) * f.scale,
    f.origin[1] + (along * f.along[1] + height * f.up[1]) * f.scale,
  ];
}

/** The tracked flight in metres and seconds, starting at the first point (the release). */
export interface MeasuredFlight extends WorldTrack {
  /** +1 if the plane flew from mark a toward mark b, -1 the other way. */
  direction: 1 | -1;
  /** Along-the-floor position of the release (m from mark a). */
  releaseAlong: number;
  /** Frame of the first point. */
  frame0: number;
}

export function measure(points: TrackPoint[], scale: ScaleRef, timing: VideoTiming): MeasuredFlight | undefined {
  const f = frameOf(scale);
  if (!f || points.length < 2 || !(timing.recordedFps > 0)) return undefined;
  const pts = [...points].sort((p, q) => p.frame - q.frame);
  const m = pts.map((p) => toMeters(f, [p.x, p.y]));
  const direction = m[m.length - 1][0] >= m[0][0] ? 1 : -1;
  return {
    t: pts.map((p) => (p.frame - pts[0].frame) / timing.recordedFps),
    x: m.map((q) => direction * (q[0] - m[0][0])),
    h: m.map((q) => q[1]),
    direction,
    releaseAlong: m[0][0],
    frame0: pts[0].frame,
  };
}

/** Back from flight coordinates to video pixels (to draw the model over the video). */
export function flightToPixels(scale: ScaleRef, mf: Pick<MeasuredFlight, 'direction' | 'releaseAlong'>, x: number, h: number): Px | undefined {
  const f = frameOf(scale);
  return f ? toPixels(f, mf.releaseAlong + mf.direction * x, h) : undefined;
}

// ------------------------------------------------------------------ launch estimate

/** Least-squares quadratic a + b t + c t^2; returns [a, b, c]. */
export function quadFit(t: number[], y: number[]): [number, number, number] {
  const n = t.length;
  if (n < 3) {
    const b = n === 2 ? (y[1] - y[0]) / (t[1] - t[0] || 1) : 0;
    return [y[0] - b * t[0], b, 0];
  }
  const A = new Float64Array(9), r = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const row = [1, t[i], t[i] * t[i]];
    for (let j = 0; j < 3; j++) {
      r[j] += row[j] * y[i];
      for (let k = 0; k < 3; k++) A[j * 3 + k] += row[j] * row[k];
    }
  }
  const c = luSolve(luFactor(A, 3), r);
  return [c[0], c[1], c[2]];
}

export interface LaunchEstimate {
  speed: number;
  angleDeg: number;
  height: number;
}

/** Speed and direction at release, from a quadratic through the first 0.15 s of the track. */
export function estimateLaunch(track: WorldTrack, window = 0.15): LaunchEstimate {
  let n = track.t.findIndex((t) => t > window);
  if (n < 0) n = track.t.length;
  n = Math.min(track.t.length, Math.max(n, 4));
  const t = track.t.slice(0, n);
  const [, vx] = quadFit(t, track.x.slice(0, n));
  const [h0, vh] = quadFit(t, track.h.slice(0, n));
  return { speed: Math.hypot(vx, vh), angleDeg: (Math.atan2(vh, vx) * 180) / Math.PI, height: n >= 3 ? h0 : track.h[0] };
}

/**
 * Distance flown and time in the air, if the track ends at the floor. The plane's middle is still a
 * little above the floor when its nose or a wing tip touches down (the model's landing too).
 */
export function landing(track: WorldTrack, floor = 0.2): { distance: number; time: number; landed: boolean } {
  const i = track.t.length - 1;
  return { distance: track.x[i], time: track.t[i], landed: track.h[i] <= floor };
}
