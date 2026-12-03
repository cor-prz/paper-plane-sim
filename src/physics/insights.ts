/** Plain-language verdict on a flight, shared by the report and the viewer. */
import { GlideAnalysis } from './analysis';
import { FlightResult } from './flight';

export type VerdictLevel = 'good' | 'warning' | 'critical';

export interface Verdict {
  level: VerdictLevel;
  title: string;
  detail?: string;
}

export function describeFlight(glide: GlideAnalysis, flight: FlightResult): Verdict {
  if (!glide.trimmed) {
    const pitchesUp = glide.note?.includes('nose-up');
    return pitchesUp
      ? { level: 'critical', title: 'Pitches up and tumbles', detail: 'The CG is too far back or the elevator is bent up too much.' }
      : { level: 'critical', title: 'Dives', detail: 'Nothing holds the nose up. Bend the elevator up a few degrees.' };
  }
  if (glide.deepStall) {
    return flight.wentInverted
      ? { level: 'critical', title: 'Pitches up and tumbles', detail: 'It only balances past the stall. Move the CG forward or bend the elevator less.' }
      : { level: 'critical', title: 'Stalls and drops', detail: 'It only balances past the stall, so it sinks nose-high. Move the CG forward or bend the elevator less.' };
  }
  if (glide.glideAngleDeg > 40) {
    return { level: 'critical', title: 'Dives', detail: 'It trims at almost zero lift. Bend the elevator up a few degrees.' };
  }
  if (flight.wentInverted) {
    return { level: 'warning', title: 'Loops or tumbles', detail: 'Too much speed or elevator for this throw: the extra lift flips it over.' };
  }
  if (Math.abs(flight.drift) > 0.5) {
    const side = flight.drift > 0 ? 'right' : 'left';
    return { level: 'warning', title: `Veers ${side} ${Math.abs(flight.drift).toFixed(1)} m`, detail: 'Sideways motion is not damped out. More dihedral helps.' };
  }
  if (glide.staticMargin < 0.05) {
    return { level: 'warning', title: 'Barely stable', detail: 'The CG is close to the neutral point: small bumps upset it.' };
  }
  return { level: 'good', title: 'Steady flight' };
}
