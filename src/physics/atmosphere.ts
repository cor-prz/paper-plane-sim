/**
 * Air properties.
 *  - Pressure: International Standard Atmosphere (troposphere), p = p0 (1 - L h / T0)^(g M / R L).
 *  - Density: ideal gas, rho = p / (R_specific T).
 *  - Viscosity: Sutherland's law.
 * Humidity is ignored (it changes density by < 1 % at room temperature).
 */
import { Vec3 } from '../math/vec';

export interface Air {
  /** Density (kg/m^3). */
  rho: number;
  /** Kinematic viscosity (m^2/s). */
  nu: number;
  /** Temperature (K). */
  temperature: number;
  /** Pressure (Pa). */
  pressure: number;
}

/** How the wind slows toward the ground (log law of the surface layer). */
export interface WindProfile {
  /** Height at which `wind` is measured (m). */
  refHeight: number;
  /** Aerodynamic roughness length z0 (m): 0.0002 water, 0.03 short grass, 0.1 crops, 0.5+ suburbs. */
  roughness: number;
}

/** Random gusts (see wind.ts). Plain data, so a flight can be repeated exactly from its seed. */
export interface GustSpec {
  /** Standard deviation of the horizontal gust speed (m/s). */
  intensity: number;
  /** Integral length scale: the typical size of a gust (m). */
  lengthScale: number;
  /** Which random gust pattern. */
  seed: number;
}

/** Everything about the air a flight happens in. Plain data (safe to send to a worker). */
export interface Environment {
  air: Air;
  /** Mean wind at the profile's reference height, world frame (m/s). */
  wind: Vec3;
  /** Omitted: the wind is the same at every height. */
  windProfile?: WindProfile;
  gusts?: GustSpec;
  /** Gravitational acceleration (m/s^2). */
  g: number;
}

/** Wind is given at head height; short grass. */
export const DEFAULT_WIND_PROFILE: WindProfile = { refHeight: 2, roughness: 0.03 };

const T0 = 288.15;
const P0 = 101325;
const LAPSE = 0.0065;
const R_AIR = 287.05;
const G0 = 9.80665;

export function standardAir(altitude = 0, temperatureC?: number): Air {
  const isaT = T0 - LAPSE * altitude;
  const pressure = P0 * Math.pow(isaT / T0, 5.25588);
  const temperature = temperatureC === undefined ? isaT : temperatureC + 273.15;
  const rho = pressure / (R_AIR * temperature);
  // Sutherland: mu = mu_ref (T/T_ref)^1.5 (T_ref + S)/(T + S)
  const mu = 1.716e-5 * Math.pow(temperature / 273.15, 1.5) * (273.15 + 110.4) / (temperature + 110.4);
  return { rho, nu: mu / rho, temperature, pressure };
}

export function makeEnvironment(opts: {
  altitude?: number;
  temperatureC?: number;
  wind?: Vec3;
  /** null = the same wind at every height. */
  windProfile?: WindProfile | null;
  gusts?: GustSpec;
} = {}): Environment {
  const env: Environment = {
    air: standardAir(opts.altitude ?? 0, opts.temperatureC ?? 20),
    wind: opts.wind ?? [0, 0, 0],
    g: G0,
  };
  if (opts.windProfile !== null) env.windProfile = opts.windProfile ?? DEFAULT_WIND_PROFILE;
  if (opts.gusts && opts.gusts.intensity > 0) env.gusts = opts.gusts;
  return env;
}
