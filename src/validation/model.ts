/**
 * The part of the aerodynamic model that real throws can calibrate: the paper corrections
 * (forces.ts), each with its published value and how far it is believed to be off before any
 * throw is measured.
 */
import { AeroParams } from '../physics/aero/forces';
import { rad } from '../math/vec';

export interface PaperModel {
  /** Surface drag, multiple of smooth laminar friction. */
  frictionFactor: number;
  /** Multiple of the Polhamus leading-edge vortex lift. */
  vortexLift: number;
  /** Angle of attack where a strip of wing stalls (deg). */
  stallDeg: number;
  /** Fraction of the leading-edge suction that survives (0..1). */
  suction: number;
}

export type ParamKey = keyof PaperModel;

/** The model as published (docs/physics-model.md, section 3). */
export const PUBLISHED_MODEL: PaperModel = { frictionFactor: 1, vortexLift: 1, stallDeg: 20, suction: 0 };

export const aeroOf = (m: PaperModel): Partial<AeroParams> => ({
  frictionFactor: m.frictionFactor, vortexLift: m.vortexLift, stallAngle: rad(m.stallDeg), suction: m.suction,
});

export interface ParamDef {
  key: ParamKey;
  label: string;
  hint: string;
  unit: string;
  digits: number;
  /** Fitted as a logarithm (a multiplier: being off by 2x either way is equally likely). */
  log: boolean;
  /** Prior uncertainty, in the fitted coordinate (log units for log parameters). */
  sigma: number;
  lo: number;
  hi: number;
  /** Finite-difference step, in the fitted coordinate. */
  step: number;
}

export const PARAMS: ParamDef[] = [
  {
    key: 'frictionFactor', label: 'Surface drag', unit: '×', digits: 2, log: true, sigma: 0.7, lo: 0.3, hi: 6, step: 0.01,
    hint: 'Drag of the paper surface, its edges and creases, as a multiple of smooth laminar friction.',
  },
  {
    key: 'vortexLift', label: 'Vortex lift', unit: '×', digits: 2, log: false, sigma: 0.35, lo: 0, hi: 2, step: 0.01,
    hint: 'Lift from the vortex that rolls up along a swept leading edge, as a multiple of the Polhamus value.',
  },
  {
    key: 'stallDeg', label: 'Stall angle', unit: '°', digits: 1, log: false, sigma: 5, lo: 8, hi: 40, step: 0.1,
    hint: 'Angle of attack at which a strip of wing stalls.',
  },
  {
    key: 'suction', label: 'Edge suction', unit: '', digits: 2, log: false, sigma: 0.35, lo: 0, hi: 1, step: 0.01,
    hint: 'Share of the leading-edge suction that survives on a paper edge: 0 for a sharp edge, 1 for a rounded one.',
  },
];

export const PARAM: Record<ParamKey, ParamDef> = Object.fromEntries(PARAMS.map((p) => [p.key, p])) as Record<ParamKey, ParamDef>;

/** Fitted by default. Edge suction trades off against surface drag unless the throws vary a lot. */
export const DEFAULT_FIT: ParamKey[] = ['frictionFactor', 'vortexLift', 'stallDeg'];

export const toFit = (d: ParamDef, v: number) => (d.log ? Math.log(v) : v);
export const fromFit = (d: ParamDef, u: number) => (d.log ? Math.exp(u) : u);
