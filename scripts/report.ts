/**
 * npm run report
 * Folds the classic dart, analyses its glide and throws it in everyday situations.
 */
import { DEFAULT_DART, DartParams, makeDart, noseClip } from '../src/designs/dart';
import { buildPlane } from '../src/physics/plane';
import { analyzeGlide, GlideAnalysis } from '../src/physics/analysis';
import { Launch, simulate } from '../src/physics/flight';
import { Environment, makeEnvironment } from '../src/physics/atmosphere';
import { describeFlight } from '../src/physics/insights';
import { PlaneSpec } from '../src/designs/planeSpec';
import { FlightSummary, PlaneCache, executeTask } from '../src/sim/tasks';
import { COMPARE_DT, SITUATIONS, SITUATION_GUST_THROWS, ThrowSettings, flightSetup, situationThrows, spread } from '../src/sim/scenarios';

const env = makeEnvironment();
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pad = (s: string, n: number) => s.padEnd(n);

const behaviour = (g: GlideAnalysis, r: ReturnType<typeof simulate>): string => describeFlight(g, r).title.toLowerCase();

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
// The Compare tab's everyday situations, with the same throws (gusty ones: median of several gust patterns).
console.log(`\nEveryday situations, normal throw (gusty air: median of ${SITUATION_GUST_THROWS} throws, 8 in 10 between)`);
const cache = new PlaneCache();
const BASE: ThrowSettings = {
  speed: 6, angleDeg: 5, height: 1.8, rollDeg: 0, pitchOffsetDeg: 0, headwind: 0, crosswind: 0,
  altitude: 0, temperatureC: 20, gusts: 0, gustSize: 5, gustSeed: 1,
};
const contenders: [string, PlaneSpec][] = [
  ['default dart', { kind: 'dart', dart: { paper: 'a4', dihedralDeg: 10, elevatorDeg: 5, elevatorChordMm: 15, keelDepthMm: 25 }, noseClip: false }],
  ['30° dihedral', { kind: 'dart', dart: { paper: 'a4', dihedralDeg: 30, elevatorDeg: 5, elevatorChordMm: 15, keelDepthMm: 25 }, noseClip: false }],
];
console.log('  ' + pad('', 34) + contenders.map(([n]) => pad(n, 30)).join(''));
for (const sit of SITUATIONS) {
  const cells = contenders.map(([, spec]) => {
    const runs = situationThrows(BASE, sit).map((t) => executeTask({ kind: 'throw', plane: spec, ...flightSetup(t), dt: COMPARE_DT }, cache) as FlightSummary);
    const sp = spread(runs.map((r) => r.distance));
    const flips = runs.filter((r) => r.flipped).length;
    return sp.n > 1
      ? `${f(sp.median, 2)} m (${f(sp.p10, 1)}–${f(sp.p90, 1)}), ${flips} flipped`
      : `${f(sp.median, 2)} m${flips ? ', flipped' : ''}`;
  });
  console.log('  ' + pad(sit.label, 34) + cells.map((c) => pad(c, 30)).join(''));
}
console.log('');
