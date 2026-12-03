/**
 * npm run report
 * Folds the classic dart, analyses its glide and throws it in a few situations.
 */
import { DEFAULT_DART, DartParams, makeDart, noseClip } from '../src/designs/dart';
import { buildPlane } from '../src/physics/plane';
import { analyzeGlide, GlideAnalysis } from '../src/physics/analysis';
import { Launch, simulate } from '../src/physics/flight';
import { Environment, makeEnvironment } from '../src/physics/atmosphere';

const env = makeEnvironment();
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pad = (s: string, n: number) => s.padEnd(n);

function behaviour(g: GlideAnalysis, r: ReturnType<typeof simulate>): string {
  if (!g.trimmed) return g.note ?? 'no steady glide';
  if (g.glideAngleDeg > 40) return 'dives: trims at almost zero lift';
  if (r.wentInverted) return 'loops / tumbles';
  if (Math.abs(r.drift) > 0.5) return `veers ${r.drift > 0 ? 'right' : 'left'} ${f(Math.abs(r.drift))} m`;
  return 'steady';
}

const NORMAL: Launch = { speed: 6, angleDeg: 5, height: 1.8 };

// ------------------------------------------------------------------ the plane
const plane = buildPlane(makeDart());
const g = analyzeGlide(plane, env);
const lat = plane.aero.lattice;
console.log(`\n${plane.shape.name} — ${plane.shape.paper.name}`);
console.log(`  mass ${f(plane.mass.mass * 1000, 2)} g, span ${f(lat.refSpan * 1000, 0)} mm, wing area ${f(lat.refArea * 1e4, 0)} cm², ${lat.n} vortex panels`);
console.log(`  CG ${f(g.cgFromNose * 1000, 0)} mm behind the nose, neutral point ${f(g.neutralPointFromNose * 1000, 0)} mm -> static margin ${f(g.staticMargin * 100, 0)} %`);
console.log(`  air: ${f(env.air.rho, 3)} kg/m³, ${f(env.air.temperature - 273.15, 0)} °C`);

console.log('\nSteady glide (after the throw has worn off)');
console.log(`  angle of attack ${f(g.alphaDeg)}°, speed ${f(g.speed, 2)} m/s, sink ${f(g.sinkRate, 2)} m/s`);
console.log(`  glide ratio ${f(g.glideRatio, 2)} : 1 (descends ${f(g.glideAngleDeg)}°), CL ${f(g.CL, 3)}, CD ${f(g.CD, 3)}, Reynolds ${f(g.reynolds / 1000, 0)}k`);

// ------------------------------------------------------------------ throws
console.log('\nThrows from shoulder height (1.8 m)');
const throws: [string, Launch][] = [
  ['gentle push, 3 m/s level', { speed: 3, angleDeg: 0, height: 1.8 }],
  ['normal throw, 6 m/s, +5°', NORMAL],
  ['hard throw, 10 m/s, +10°', { speed: 10, angleDeg: 10, height: 1.8 }],
  ['lob, 7 m/s, +35°', { speed: 7, angleDeg: 35, height: 1.8 }],
  ['sloppy: 6 m/s, banked 15°', { ...NORMAL, rollDeg: 15 }],
];
for (const [label, launch] of throws) {
  const r = simulate(plane, launch, env);
  console.log(`  ${pad(label, 28)} ${f(r.distance, 2).padStart(5)} m  ${f(r.time, 2).padStart(4)} s  peak ${f(r.maxHeight, 2)} m  ${behaviour(g, r)}`);
}

// ------------------------------------------------------------------ design variants
console.log('\nDesign variants (normal throw)');
console.log('  ' + pad('variant', 30) + pad('mass', 8) + pad('margin', 8) + pad('speed', 9) + pad('glide', 7) + pad('distance', 10) + 'behaviour');
const variants: [string, Partial<DartParams>][] = [
  ['default (10° dih., 5° elev.)', {}],
  ['flat: no elevator bend', { elevatorDeg: 0 }],
  ['elevator 10°', { elevatorDeg: 10 }],
  ['no dihedral', { dihedralDeg: 0 }],
  ['Y-shape, 30° dihedral', { dihedralDeg: 30 }],
  ['deeper keel (35 mm)', { keelDepth: 0.035 }],
  ['+ paper clip on nose', { pointMasses: [noseClip()] }],
  ['+ clip, elevator 10°', { pointMasses: [noseClip()], elevatorDeg: 10 }],
];
for (const [label, p] of variants) {
  const pl = buildPlane(makeDart({ ...DEFAULT_DART, ...p }));
  const ga = analyzeGlide(pl, env);
  const r = simulate(pl, NORMAL, env);
  console.log(
    '  ' + pad(label, 30) + pad(`${f(pl.mass.mass * 1000, 2)} g`, 8) + pad(`${f(ga.staticMargin * 100, 0)} %`, 8) +
      pad(`${f(ga.speed, 1)} m/s`, 9) + pad(f(ga.glideRatio, 1), 7) + pad(`${f(r.distance, 2)} m`, 10) + behaviour(ga, r),
  );
}

// ------------------------------------------------------------------ situations
console.log('\nSituations (default dart, normal throw)');
const situations: [string, Environment][] = [
  ['sea level, 20 °C, still air', env],
  ['hot day, 35 °C', makeEnvironment({ temperatureC: 35 })],
  ['mountains, 2500 m, 5 °C', makeEnvironment({ altitude: 2500, temperatureC: 5 })],
  ['1.5 m/s headwind', makeEnvironment({ wind: [-1.5, 0, 0] })],
  ['1.5 m/s tailwind', makeEnvironment({ wind: [1.5, 0, 0] })],
  ['1 m/s crosswind from the left', makeEnvironment({ wind: [0, 0, 1] })],
];
for (const [label, e] of situations) {
  const r = simulate(plane, NORMAL, e);
  console.log(`  ${pad(label, 32)} ${f(r.distance, 2).padStart(5)} m  ${f(r.time, 2)} s  drift ${f(r.drift, 2)} m  (air ${f(e.air.rho, 3)} kg/m³)`);
}
console.log('');
