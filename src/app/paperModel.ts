/**
 * Which paper model the app flies with: the published one, or one calibrated on real throws in the
 * Validate tab. Kept in the browser; every tab asks here before building a plane.
 */
import { AeroParams } from '../physics/aero/forces';
import { StoredCalibration } from '../validation/records';
import { aeroOf } from '../validation/model';

const KEY = 'paper-plane-model-v1';

interface Store { calibration?: StoredCalibration; use: boolean }

let store: Store = (() => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { calibration: s.calibration, use: !!s.use && !!s.calibration };
  } catch {
    return { use: false };
  }
})();

const listeners = new Set<() => void>();

export const getCalibration = () => store.calibration;
export const usingCalibration = () => store.use && !!store.calibration;

export function setCalibration(calibration: StoredCalibration | undefined, use: boolean) {
  store = { calibration, use: use && !!calibration };
  localStorage.setItem(KEY, JSON.stringify(store));
  for (const f of listeners) f();
}

export function onModelChange(f: () => void) { listeners.add(f); }

/** Aerodynamic parameters to build planes with; undefined = the published model. */
export function activeAero(): Partial<AeroParams> | undefined {
  return usingCalibration() ? aeroOf(store.calibration!.model) : undefined;
}

/** One line for the other tabs, or undefined with the published model. */
export function modelNote(): string | undefined {
  if (!usingCalibration()) return undefined;
  const n = store.calibration!.throwIds.length;
  return `paper model calibrated on ${n} real throw${n === 1 ? '' : 's'}`;
}
