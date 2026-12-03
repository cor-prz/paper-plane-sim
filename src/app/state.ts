/** Everything the user can change, with defaults, ranges, and URL-hash persistence. */
import { PAPERS } from '../geometry/paper';
import { DartSpec, DesignSpec, PaperKey, PlaneSpec, emptyDesign } from '../designs/planeSpec';
import { ThrowSettings } from '../sim/scenarios';

export type { DesignSpec, PaperKey };
export { emptyDesign };

export interface AppState extends ThrowSettings {
  /** Fly the parametric classic dart, or the design from the Fold tab. */
  design: 'dart' | 'custom';
  // plane
  paper: PaperKey;
  dihedralDeg: number;
  elevatorDeg: number;
  elevatorChordMm: number;
  keelDepthMm: number;
  noseClip: boolean;
}

export const DEFAULT_STATE: AppState = {
  design: 'dart',
  paper: 'a4',
  dihedralDeg: 10,
  elevatorDeg: 5,
  elevatorChordMm: 15,
  keelDepthMm: 25,
  noseClip: false,
  speed: 6,
  angleDeg: 5,
  height: 1.8,
  rollDeg: 0,
  pitchOffsetDeg: 0,
  headwind: 0,
  crosswind: 0,
  altitude: 0,
  temperatureC: 20,
  gusts: 0,
  gustSize: 5,
  gustSeed: 1,
};

export const dartOf = (s: AppState): DartSpec => ({
  paper: s.paper, dihedralDeg: s.dihedralDeg, elevatorDeg: s.elevatorDeg, elevatorChordMm: s.elevatorChordMm, keelDepthMm: s.keelDepthMm,
});

/** The plane the Fly tab is throwing. */
export function flownPlane(s: AppState, design: DesignSpec): PlaneSpec {
  return s.design === 'custom'
    ? { kind: 'custom', design, noseClip: s.noseClip }
    : { kind: 'dart', dart: dartOf(s), noseClip: s.noseClip };
}

export type Group = 'plane' | 'throw' | 'air';

export interface SliderDef {
  key: Exclude<keyof AppState, 'paper' | 'noseClip' | 'design' | 'gustSeed'>;
  group: Group;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  digits: number;
}

export const SLIDERS: SliderDef[] = [
  { key: 'dihedralDeg', group: 'plane', label: 'Wing angle (dihedral)', hint: 'How far each wing tilts up from flat. A Y shape steadies it.', min: -10, max: 40, step: 1, unit: '°', digits: 0 },
  { key: 'elevatorDeg', group: 'plane', label: 'Elevator bend', hint: 'Upward bend of the strip along the back edge of each wing.', min: -10, max: 25, step: 1, unit: '°', digits: 0 },
  { key: 'elevatorChordMm', group: 'plane', label: 'Elevator strip width', hint: 'How much of the back edge is bent.', min: 5, max: 30, step: 1, unit: 'mm', digits: 0 },
  { key: 'keelDepthMm', group: 'plane', label: 'Keel depth', hint: 'Height of the body below the wings.', min: 12, max: 45, step: 1, unit: 'mm', digits: 0 },
  { key: 'speed', group: 'throw', label: 'Speed', hint: 'Release speed.', min: 1, max: 15, step: 0.1, unit: 'm/s', digits: 1 },
  { key: 'angleDeg', group: 'throw', label: 'Direction', hint: 'Angle of the throw above horizontal.', min: -20, max: 60, step: 1, unit: '°', digits: 0 },
  { key: 'pitchOffsetDeg', group: 'throw', label: 'Nose tilt', hint: 'Nose above (+) or below (−) the throw direction at release.', min: -10, max: 20, step: 1, unit: '°', digits: 0 },
  { key: 'rollDeg', group: 'throw', label: 'Bank at release', hint: 'Positive = right wing down.', min: -30, max: 30, step: 1, unit: '°', digits: 0 },
  { key: 'height', group: 'throw', label: 'Release height', hint: 'Height of the plane when it leaves your hand.', min: 0.5, max: 3, step: 0.05, unit: 'm', digits: 2 },
  { key: 'headwind', group: 'air', label: 'Headwind', hint: 'Wind blowing toward you, at head height (2 m); it is slower near the ground. Negative = tailwind.', min: -5, max: 5, step: 0.1, unit: 'm/s', digits: 1 },
  { key: 'crosswind', group: 'air', label: 'Crosswind', hint: 'Wind from the left (+) or right (−), at head height.', min: -5, max: 5, step: 0.1, unit: 'm/s', digits: 1 },
  { key: 'gusts', group: 'air', label: 'Gusts', hint: 'How much the wind varies (standard deviation). Outdoors it is often about a fifth of the wind speed; indoors, 0.', min: 0, max: 1.5, step: 0.05, unit: 'm/s', digits: 2 },
  { key: 'gustSize', group: 'air', label: 'Gust size', hint: 'Typical size of a gust. A few metres near the ground.', min: 1, max: 20, step: 0.5, unit: 'm', digits: 1 },
  { key: 'altitude', group: 'air', label: 'Altitude', hint: 'Height above sea level: thinner air.', min: 0, max: 4000, step: 50, unit: 'm', digits: 0 },
  { key: 'temperatureC', group: 'air', label: 'Temperature', hint: 'Warmer air is thinner.', min: -10, max: 40, step: 1, unit: '°C', digits: 0 },
];

export function stateToHash(s: AppState): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(s)) {
    if (v !== DEFAULT_STATE[k as keyof AppState]) p.set(k, String(v));
  }
  return p.toString();
}

export function stateFromHash(hash: string): AppState {
  const s: AppState = { ...DEFAULT_STATE };
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  for (const [k, v] of p) {
    if (!(k in s)) continue;
    const key = k as keyof AppState;
    if (key === 'paper') {
      if (v in PAPERS) s.paper = v as PaperKey;
    } else if (key === 'design') {
      if (v === 'dart' || v === 'custom') s.design = v;
    } else if (key === 'noseClip') {
      s.noseClip = v === 'true';
    } else {
      const n = Number(v);
      if (Number.isFinite(n)) s[key] = n;
    }
  }
  return s;
}

// ------------------------------------------------------------------ folded designs

const round = (_k: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);

export function encodeDesign(d: DesignSpec): string {
  return btoa(JSON.stringify(d, round)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeDesign(s: string): DesignSpec | undefined {
  try {
    const d = JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/'))) as DesignSpec;
    if (!Array.isArray(d.steps) || !(d.paper in PAPERS)) return undefined;
    return { ...emptyDesign(d.paper), ...d };
  } catch {
    return undefined;
  }
}
