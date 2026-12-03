/**
 * npm run calibrate -- throws.json [--fit frictionFactor,vortexLift,stallDeg,suction]
 *
 * The Validate tab's calibration, from a file saved there ("Save to a file"). Prints each throw
 * against the published and the calibrated model, and the fitted corrections, so a calibration
 * can be checked and then made the default (src/physics/aero/forces.ts, DEFAULT_AERO).
 */
import { readFileSync } from 'node:fs';
import { calibrate } from '../src/validation/fit';
import { localBackend } from '../src/validation/local';
import { DEFAULT_FIT, PARAM, PARAMS, PUBLISHED_MODEL, ParamKey } from '../src/validation/model';
import { envOf, isMeasured, measuredFlight, parseThrows } from '../src/validation/records';
import { landing } from '../src/validation/track';

const USAGE = 'Usage: npm run calibrate -- throws.json [--fit frictionFactor,vortexLift,stallDeg,suction] [--all]';
const args = process.argv.slice(2);
const fitAt = args.indexOf('--fit');
const fitArg = args.find((a) => a.startsWith('--fit='))?.slice(6) ?? (fitAt >= 0 ? args[fitAt + 1] : undefined);
const file = args.find((a, i) => !a.startsWith('--') && !(fitAt >= 0 && i === fitAt + 1));
if (!file || ((fitAt >= 0 || args.some((a) => a.startsWith('--fit='))) && !fitArg)) {
  console.error(USAGE);
  process.exit(1);
}
const fit = (fitArg ? fitArg.split(',') : DEFAULT_FIT) as ParamKey[];
for (const k of fit) if (!(k in PARAM)) { console.error(`Unknown correction "${k}". Choose from ${PARAMS.map((p) => p.key).join(', ')}.`); process.exit(1); }

const { throws, skipped } = parseThrows(JSON.parse(readFileSync(file, 'utf8')));
// --all: every tracked throw, even those unticked in the app.
const used = throws.filter((r) => isMeasured(r) && (r.use || args.includes('--all')));
console.log(`${throws.length} throws in ${file}${skipped ? ` (${skipped} unreadable)` : ''}; calibrating on ${used.length}, fitting ${fit.join(', ')}.`);
if (!used.length) process.exit(0);

const data = used.map((r) => ({ plane: r.plane.spec, env: envOf(r), track: measuredFlight(r)! }));
const t0 = performance.now();
let last = '';
const res = await calibrate({
  tracks: data.map((d) => d.track), fit, start: PUBLISHED_MODEL, prior: PUBLISHED_MODEL,
  onProgress: (stage) => { if (stage !== last) { process.stdout.write(`  ${stage}…\n`); last = stage; } },
}, localBackend(data));
console.log(`  done in ${((performance.now() - t0) / 1000).toFixed(0)} s, ${res.iterations} iterations${res.converged ? '' : ' (stopped before settling)'}\n`);

const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const sg = (v: number) => `${v >= 0 ? '+' : ''}${f(v)}`;
console.log(`${'Throw'.padEnd(26)}${'plane'.padEnd(22)}${'video'.padEnd(11)}${'published model'.padEnd(32)}calibrated model`);
used.forEach((r, j) => {
  const land = landing(data[j].track);
  const dist = land.landed ? land.distance : r.tapeDistance;
  const b = res.before[j], a = res.after[j];
  const cell = (c: typeof b) => `${f(c.predicted.distance)} m (${dist !== undefined ? sg(c.predicted.distance - dist) : '?'}), fit ${f(c.fit.rms * 100, 1)} cm`;
  console.log(`  ${r.name.padEnd(24)}${r.plane.name.padEnd(22)}${(dist !== undefined ? `${f(dist)} m` : '—').padEnd(11)}${cell(b).padEnd(32)}${cell(a)}`);
});
console.log(`\nTypical miss between model and video points: ${f(res.rmsBefore * 100, 1)} cm published, ${f(res.rmsAfter * 100, 1)} cm calibrated.\n`);
console.log('Correction            published   calibrated   likely range (1 sd)    set by the throws?');
for (const p of res.params) {
  const d = PARAM[p.key];
  const verdict = p.sigmaRatio < 0.35 ? 'yes' : p.sigmaRatio < 0.75 ? 'partly' : 'hardly';
  console.log(`  ${d.label.padEnd(20)}${f(p.prior, d.digits).padEnd(12)}${f(p.value, d.digits).padEnd(13)}${`${f(p.lo, d.digits)} – ${f(p.hi, d.digits)}`.padEnd(23)}${verdict}`);
}
if (res.params.length > 1) {
  console.log('\nCorrelation between fitted corrections:');
  res.params.forEach((p, a) => console.log(`  ${PARAM[p.key].label.padEnd(20)}${res.correlation[a].map((c) => f(c).padStart(7)).join('')}`));
}
console.log('\nTo make it the default, in DEFAULT_AERO (src/physics/aero/forces.ts):');
console.log(`  stallAngle: rad(${f(res.model.stallDeg, 1)}),\n  frictionFactor: ${f(res.model.frictionFactor, 3)},\n  vortexLift: ${f(res.model.vortexLift, 3)},\n  suction: ${f(res.model.suction, 3)},`);
