/**
 * A real throw as recorded in the Validate tab: the plane, the air, the video's timing and scale,
 * and the plane's position clicked or tracked in each frame. Plain JSON, saved in the browser and
 * to a file (the video itself never leaves the computer).
 */
import { Environment, makeEnvironment } from '../physics/atmosphere';
import { PlaneSpec } from '../designs/planeSpec';
import { PAPERS } from '../geometry/paper';
import { MeasuredFlight, ScaleRef, TrackPoint, measure } from './track';
import { FittedParam } from './fit';
import { PARAMS, PaperModel, ParamKey } from './model';

export type Outcome = 'straight' | 'turned' | 'rolled' | 'looped' | 'dived';

export const OUTCOMES: { v: Outcome; label: string; hint: string }[] = [
  { v: 'straight', label: 'Straight', hint: 'Flew more or less straight ahead' },
  { v: 'turned', label: 'Turned', hint: 'Curved clearly to one side' },
  { v: 'rolled', label: 'Rolled', hint: 'Banked over: a spiral, or it flipped onto its back' },
  { v: 'looped', label: 'Looped', hint: 'Pitched up and over' },
  { v: 'dived', label: 'Dived', hint: 'Nosed straight into the floor' },
];

export interface ThrowRecord {
  id: string;
  name: string;
  /** ISO date. */
  created: string;
  plane: { name: string; spec: PlaneSpec };
  air: { temperatureC: number; altitude: number; headwind: number };
  video?: { name: string; width: number; height: number; fileFps: number; recordedFps: number; frames: number };
  scale?: ScaleRef;
  points: TrackPoint[];
  outcome?: Outcome;
  /** Landing distance measured with the tape (m), if noted. */
  tapeDistance?: number;
  /** Used for calibration. */
  use: boolean;
}

/** A calibration as kept by the app and in files. */
export interface StoredCalibration {
  model: PaperModel;
  fitted: ParamKey[];
  params: FittedParam[];
  /** Between the fitted corrections, in the order of params. */
  correlation?: number[][];
  throwIds: string[];
  date: string;
  rmsBefore: number;
  rmsAfter: number;
}

export interface ThrowFile {
  kind: 'paper-plane-throws';
  version: 1;
  throws: ThrowRecord[];
  calibration?: StoredCalibration;
}

/** Fewest tracked points for a throw to be compared with the model. */
export const MIN_POINTS = 8;

export function measuredFlight(r: ThrowRecord): MeasuredFlight | undefined {
  if (!r.scale || !r.video || r.points.length < 2) return undefined;
  return measure(r.points, r.scale, r.video);
}

/** Ready to compare with the model: scale set and enough points. */
export const isMeasured = (r: ThrowRecord) => r.points.length >= MIN_POINTS && measuredFlight(r) !== undefined;

export function envOf(r: ThrowRecord): Environment {
  return makeEnvironment({ altitude: r.air.altitude, temperatureC: r.air.temperatureC, wind: [-r.air.headwind, 0, 0] });
}

export function throwFile(throws: ThrowRecord[], calibration?: StoredCalibration): ThrowFile {
  return { kind: 'paper-plane-throws', version: 1, throws, ...(calibration ? { calibration } : {}) };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPx = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(isNum);

function validPlane(s: unknown): s is PlaneSpec {
  const p = s as PlaneSpec;
  if (!p || typeof p !== 'object' || typeof p.noseClip !== 'boolean') return false;
  if (p.kind === 'dart') return !!p.dart && p.dart.paper in PAPERS && ['dihedralDeg', 'elevatorDeg', 'elevatorChordMm', 'keelDepthMm'].every((k) => isNum((p.dart as unknown as Record<string, unknown>)[k]));
  if (p.kind === 'custom') return !!p.design && p.design.paper in PAPERS && Array.isArray(p.design.steps);
  return false;
}

/** Throws from a saved file (or the browser's storage); anything malformed is skipped. */
export function parseThrows(data: unknown): { throws: ThrowRecord[]; skipped: number; calibration?: StoredCalibration } {
  const d = data as Partial<ThrowFile>;
  const list = Array.isArray(d?.throws) ? d.throws : [];
  const throws: ThrowRecord[] = [];
  for (const raw of list) {
    const r = raw as ThrowRecord;
    const ok = r && typeof r.id === 'string' && typeof r.name === 'string' && r.plane && typeof r.plane.name === 'string' && validPlane(r.plane.spec)
      && r.air && isNum(r.air.temperatureC) && isNum(r.air.altitude) && isNum(r.air.headwind)
      && Array.isArray(r.points) && r.points.every((p) => p && isNum(p.frame) && isNum(p.x) && isNum(p.y))
      && (!r.scale || (isPx(r.scale.a) && isPx(r.scale.b) && isNum(r.scale.meters)))
      && (!r.video || (isNum(r.video.fileFps) && isNum(r.video.recordedFps) && isNum(r.video.width) && isNum(r.video.height)));
    if (!ok) continue;
    throws.push({
      id: r.id, name: r.name.slice(0, 60), created: typeof r.created === 'string' ? r.created : new Date().toISOString(),
      plane: { name: r.plane.name.slice(0, 60), spec: r.plane.spec }, air: { ...r.air },
      ...(r.video ? { video: { ...r.video, name: String(r.video.name ?? '').slice(0, 120), frames: isNum(r.video.frames) ? r.video.frames : 0 } } : {}),
      ...(r.scale ? { scale: r.scale } : {}),
      points: r.points.map((p) => ({ frame: p.frame, x: p.x, y: p.y })),
      ...(OUTCOMES.some((o) => o.v === r.outcome) ? { outcome: r.outcome } : {}),
      ...(isNum(r.tapeDistance) ? { tapeDistance: r.tapeDistance } : {}),
      use: r.use !== false,
    });
  }
  const c = d?.calibration;
  const calOk = c && c.model && PARAMS.every((p) => isNum(c.model[p.key])) && Array.isArray(c.fitted) && Array.isArray(c.params);
  return { throws, skipped: list.length - throws.length, ...(calOk ? { calibration: c } : {}) };
}
