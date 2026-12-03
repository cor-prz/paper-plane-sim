/**
 * One unit of simulation work, as plain data, so it can run in a worker or in place.
 * Planes are built once per key and cached.
 */
import { Environment, makeEnvironment } from '../physics/atmosphere';
import { Launch, simulate } from '../physics/flight';
import { PlaneModel, buildPlane } from '../physics/plane';
import { analyzeGlide } from '../physics/analysis';
import { PlaneSpec, planeKey, planeShape } from '../designs/planeSpec';

export type Task =
  | { kind: 'throw'; plane: PlaneSpec; launch: Launch; env: Environment; dt: number }
  | { kind: 'analyze'; plane: PlaneSpec };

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

export type TaskResult = FlightSummary | PlaneStats;

export class PlaneCache {
  private planes = new Map<string, PlaneModel>();
  constructor(private max = 12) {}
  get(spec: PlaneSpec): PlaneModel {
    const key = planeKey(spec);
    let p = this.planes.get(key);
    if (!p) {
      p = buildPlane(planeShape(spec));
      this.planes.set(key, p);
      if (this.planes.size > this.max) this.planes.delete(this.planes.keys().next().value!);
    }
    return p;
  }
}

export function executeTask(task: Task, cache: PlaneCache): TaskResult {
  const plane = cache.get(task.plane);
  if (task.kind === 'analyze') {
    const g = analyzeGlide(plane, makeEnvironment());
    const L = plane.aero.lattice;
    return {
      mass: plane.mass.mass, span: L.refSpan, wingArea: L.refArea,
      cgFromNose: g.cgFromNose, neutralPointFromNose: g.neutralPointFromNose, staticMargin: g.staticMargin,
      glideRatio: g.glideRatio, glideSpeed: g.speed, trimmed: g.trimmed, deepStall: g.deepStall, note: g.note,
    };
  }
  const f = simulate(plane, task.launch, task.env, { dt: task.dt, sampleInterval: 1e9 });
  return { distance: f.distance, time: f.time, drift: f.drift, maxHeight: f.maxHeight, landed: f.landed, flipped: f.wentInverted };
}
