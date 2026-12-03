/**
 * One unit of simulation work, as plain data, so it can run in a worker or in place.
 * Planes are built once per key and cached; other aerodynamic parameters (a calibrated paper
 * model) reuse the cached vortex-lattice solution.
 */
import { Environment, makeEnvironment } from '../physics/atmosphere';
import { AeroParams } from '../physics/aero/forces';
import { Launch, simulate } from '../physics/flight';
import { PlaneModel, buildPlane, withAero } from '../physics/plane';
import { analyzeGlide } from '../physics/analysis';
import { PlaneSpec, planeKey, planeShape } from '../designs/planeSpec';
import { WorldTrack } from '../validation/track';
import { ThrowCheck, checkThrow, simTrack } from '../validation/fit';

export type Task =
  | { kind: 'throw'; plane: PlaneSpec; aero?: Partial<AeroParams>; launch: Launch; env: Environment; dt: number }
  | { kind: 'analyze'; plane: PlaneSpec; aero?: Partial<AeroParams> }
  /** Model positions at measured times (for calibration). */
  | { kind: 'trackSim'; plane: PlaneSpec; aero?: Partial<AeroParams>; launch: Launch; env: Environment; times: number[]; dt: number }
  /** Check the model against one measured throw. */
  | { kind: 'checkThrow'; plane: PlaneSpec; aero?: Partial<AeroParams>; track: WorldTrack; env: Environment; dt: number };

/** What a comparison needs from one flight (no trajectory). */
export interface FlightSummary {
  distance: number;
  time: number;
  drift: number;
  maxHeight: number;
  landed: boolean;
  /** Turned upside down at some point: flipped, looped or tumbled. */
  flipped: boolean;
}

export interface PlaneStats {
  mass: number;
  span: number;
  wingArea: number;
  cgFromNose: number;
  neutralPointFromNose: number;
  staticMargin: number;
  glideRatio: number;
  glideSpeed: number;
  trimmed: boolean;
  deepStall: boolean;
  note?: string;
}

export interface TrackPositions { x: Float64Array; h: Float64Array }

export type TaskResult = FlightSummary | PlaneStats | TrackPositions | ThrowCheck;

export class PlaneCache {
  private planes = new Map<string, PlaneModel>();
  constructor(private max = 12) {}
  get(spec: PlaneSpec, aero?: Partial<AeroParams>): PlaneModel {
    const key = planeKey(spec);
    let p = this.planes.get(key);
    if (!p) {
      p = buildPlane(planeShape(spec));
      this.planes.set(key, p);
      if (this.planes.size > this.max) this.planes.delete(this.planes.keys().next().value!);
    }
    return aero ? withAero(p, aero) : p;
  }
}

export function executeTask(task: Task, cache: PlaneCache): TaskResult | Promise<TaskResult> {
  const plane = cache.get(task.plane, task.aero);
  switch (task.kind) {
    case 'analyze': {
      const g = analyzeGlide(plane, makeEnvironment());
      const L = plane.aero.lattice;
      return {
        mass: plane.mass.mass, span: L.refSpan, wingArea: L.refArea,
        cgFromNose: g.cgFromNose, neutralPointFromNose: g.neutralPointFromNose, staticMargin: g.staticMargin,
        glideRatio: g.glideRatio, glideSpeed: g.speed, trimmed: g.trimmed, deepStall: g.deepStall, note: g.note,
      };
    }
    case 'throw': {
      const f = simulate(plane, task.launch, task.env, { dt: task.dt, sampleInterval: 1e9 });
      return { distance: f.distance, time: f.time, drift: f.drift, maxHeight: f.maxHeight, landed: f.landed, flipped: f.wentInverted };
    }
    case 'trackSim':
      return simTrack(plane, task.launch, task.env, task.times, task.dt);
    case 'checkThrow':
      return checkThrow(plane, task.track, task.env, task.dt);
  }
}

/** Short, stable key for a task (53-bit string hash), for caching results. */
export function taskKey(task: Task): string {
  const str = JSON.stringify(task);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
