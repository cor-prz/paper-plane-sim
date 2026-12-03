/** Calibration simulations run in place (tests and scripts; the app uses its worker pool). */
import { Environment } from '../physics/atmosphere';
import { PlaneSpec } from '../designs/planeSpec';
import { PlaneCache } from '../sim/tasks';
import { CalibrationBackend, FIT_DT, checkThrow, simTrack } from './fit';
import { aeroOf } from './model';
import { WorldTrack } from './track';

export interface ThrowData {
  plane: PlaneSpec;
  env: Environment;
  track: WorldTrack;
}

export function localBackend(throws: ThrowData[], dt = FIT_DT, cache = new PlaneCache()): CalibrationBackend {
  return {
    evaluate: async (jobs) => jobs.map((j) => {
      const d = throws[j.throwIndex];
      return simTrack(cache.get(d.plane, aeroOf(j.model)), j.launch, d.env, d.track.t, dt);
    }),
    checkThrows: async (model) => {
      const out = [];
      for (const d of throws) out.push(await checkThrow(cache.get(d.plane, aeroOf(model)), d.track, d.env, dt));
      return out;
    },
  };
}
