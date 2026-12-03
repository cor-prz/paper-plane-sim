/**
 * App: a Fold tab (flat folding, then 3D shaping) and a Fly tab (controls -> physics -> 3D playback).
 * In the Fly tab any change re-folds (if the design changed), re-analyses and re-throws immediately;
 * the previous throw stays as a grey ghost and every stat shows its change.
 */
import { PAPERS } from '../geometry/paper';
import { makeDart, noseClip } from '../designs/dart';
import { buildPlane, PlaneModel } from '../physics/plane';
import { analyzeGlide, GlideAnalysis } from '../physics/analysis';
import { FlightResult, simulate } from '../physics/flight';
import { makeEnvironment } from '../physics/atmosphere';
import { describeFlight } from '../physics/insights';
import { FoldedShape } from '../geometry/shape';
import {
  AppState, DEFAULT_STATE, DesignSpec, PaperKey, SLIDERS,
  decodeDesign, emptyDesign, encodeDesign, stateFromHash, stateToHash,
} from './state';
import { CameraMode, Viewer, sampleAt } from './viewer';
import { buildDesign, createFoldTab } from './foldTab';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
let state: AppState = stateFromHash(location.hash);
let design: DesignSpec = decodeDesign(hashParams.get('d') ?? '') ?? emptyDesign();
type Tab = 'fold' | 'fly';
let tab: Tab = hashParams.get('tab') === 'fly' ? 'fly' : 'fold';

const viewer = new Viewer($('#view'));
const foldTab = createFoldTab({
  renderer: viewer.renderer,
  canvas: $('#view'),
  initial: design,
  onChange: (d) => { design = d; writeHash(); },
  onFly: () => {
    state = { ...state, design: 'custom' };
    syncControls();
    setTab('fly');
  },
});

function writeHash() {
  const p = new URLSearchParams(stateToHash(state));
  if (tab !== 'fold') p.set('tab', tab);
  if (design.steps.length || design.paper !== 'a4') p.set('d', encodeDesign(design));
  history.replaceState(null, '', `#${p.toString()}`);
}

// ------------------------------------------------------------------ tabs

function setTab(t: Tab) {
  tab = t;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tabs button')) {
    const on = b.dataset.tab === t;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('#fold-panel').hidden = t !== 'fold';
  $('#fly-panel').hidden = t !== 'fly';
  $('#fold-stage').hidden = t !== 'fold';
  $('#hud-top').hidden = t !== 'fly';
  $('#hud-bottom').hidden = t !== 'fly';
  viewer.setActive(t === 'fly');
  foldTab.setActive(t === 'fold');
  if (t === 'fly') run();
  writeHash();
}
for (const b of document.querySelectorAll<HTMLButtonElement>('.tabs button')) {
  b.addEventListener('click', () => setTab(b.dataset.tab as Tab));
}
$('#edit-design').addEventListener('click', (e) => { e.preventDefault(); setTab('fold'); });

// ------------------------------------------------------------------ controls

const paperSelect = $<HTMLSelectElement>('#paper');
for (const [key, p] of Object.entries(PAPERS)) paperSelect.add(new Option(p.name, key));
const clipBox = $<HTMLInputElement>('#noseClip');

const sliderEls = new Map<string, { input: HTMLInputElement; output: HTMLOutputElement }>();
for (const def of SLIDERS) {
  const wrap = document.createElement('div');
  wrap.className = 'ctl';
  wrap.innerHTML = `
    <div class="ctl-head"><label for="s-${def.key}" title="${def.hint}">${def.label}</label><output></output></div>
    <input type="range" id="s-${def.key}" min="${def.min}" max="${def.max}" step="${def.step}" />`;
  $(`.group[data-group="${def.group}"] .sliders`).append(wrap);
  const input = wrap.querySelector('input')!;
  const output = wrap.querySelector('output')!;
  input.addEventListener('input', () => {
    state = { ...state, [def.key]: Number(input.value) };
    syncControls();
    scheduleRun();
  });
  sliderEls.set(def.key, { input, output });
}

function syncControls() {
  const custom = state.design === 'custom';
  document.querySelectorAll<HTMLButtonElement>('#fly-design button').forEach((b) => b.classList.toggle('on', b.dataset.v === state.design));
  $('#dart-ctls').hidden = custom;
  $('#custom-note').hidden = !custom;
  paperSelect.value = state.paper;
  clipBox.checked = state.noseClip;
  for (const def of SLIDERS) {
    const el = sliderEls.get(def.key)!;
    el.input.value = String(state[def.key]);
    const v = state[def.key];
    el.output.textContent = `${v > 0 && (def.key === 'rollDeg' || def.key === 'headwind' || def.key === 'crosswind' || def.key === 'pitchOffsetDeg') ? '+' : ''}${v.toFixed(def.digits)} ${def.unit}`;
  }
}

paperSelect.addEventListener('change', () => { state = { ...state, paper: paperSelect.value as PaperKey }; scheduleRun(); });
clipBox.addEventListener('change', () => { state = { ...state, noseClip: clipBox.checked }; scheduleRun(); });
for (const b of document.querySelectorAll<HTMLButtonElement>('#fly-design button')) {
  b.addEventListener('click', () => { state = { ...state, design: b.dataset.v as AppState['design'] }; syncControls(); scheduleRun(); });
}
// "Reset all" resets the dart and the throw, not which design is being flown.
$('#reset').addEventListener('click', () => { state = { ...DEFAULT_STATE, design: state.design }; syncControls(); scheduleRun(); });
$('#replay').addEventListener('click', replay);

// ------------------------------------------------------------------ physics

interface Run { flight: FlightResult; glide: GlideAnalysis; plane: PlaneModel }
let planeKey = '';
let runKey = '';
let plane: PlaneModel | undefined;
let current: Run | undefined;
let previous: Run | undefined;

let runTimer = 0;
function scheduleRun() {
  clearTimeout(runTimer);
  runTimer = window.setTimeout(run, 90);
}

/** The folded design from the Fold tab, with the paper clip under its nose if asked. */
function customShape(d: DesignSpec, clip: boolean): FoldedShape {
  const shape = buildDesign(d).shaped.shape;
  if (!clip) return shape;
  // Flight axes: x points to the nose. Clip it 3 cm behind the tip, on the lowest paper there.
  const verts = shape.facets.flatMap((f) => f.vertices);
  const noseX = Math.max(...verts.map((v) => v[0]));
  const front = verts.filter((v) => v[0] > noseX - 0.05);
  const minY = Math.min(...front.map((v) => v[1]));
  const meanZ = front.reduce((sum, v) => sum + v[2], 0) / front.length;
  return { ...shape, pointMasses: [{ label: 'paper clip', mass: 0.0005, position: [noseX - 0.03, minY + 0.004, meanZ] }] };
}

/** Fold, analyse and throw. Skips the work if nothing changed since the last run. */
function run() {
  writeHash();
  try {
    const custom = state.design === 'custom';
    const key = custom
      ? JSON.stringify(['custom', encodeDesign(design), state.noseClip])
      : JSON.stringify([state.paper, state.dihedralDeg, state.elevatorDeg, state.elevatorChordMm, state.keelDepthMm, state.noseClip]);
    const fullKey = JSON.stringify([key, state]);
    if (fullKey === runKey && current) return;
    runKey = fullKey;
    const designChanged = key !== planeKey || !plane;
    if (designChanged) {
      const paper = PAPERS[state.paper];
      plane = buildPlane(custom ? customShape(design, state.noseClip) : makeDart({
        paper,
        dihedralDeg: state.dihedralDeg,
        elevatorDeg: state.elevatorDeg,
        elevatorChord: state.elevatorChordMm / 1000,
        keelDepth: state.keelDepthMm / 1000,
        pointMasses: state.noseClip ? [noseClip(paper)] : [],
      }));
      planeKey = key;
    }
    const env = makeEnvironment({
      altitude: state.altitude,
      temperatureC: state.temperatureC,
      wind: [-state.headwind, 0, state.crosswind],
    });
    const glide = analyzeGlide(plane!, env);
    const flight = simulate(plane!, {
      speed: state.speed, angleDeg: state.angleDeg, height: state.height,
      rollDeg: state.rollDeg, pitchOffsetDeg: state.pitchOffsetDeg,
    }, env);

    if (designChanged) viewer.setPlane(plane!.shape.facets, plane!.mass.cg, glide.cgFromNose - glide.neutralPointFromNose, xray);
    previous = current;
    current = { flight, glide, plane: plane! };
    viewer.setRelease(state.height);
    viewer.setFlight(flight, previous !== undefined);
    $('#legend-prev').hidden = previous === undefined;
    renderResults();
    replay();
  } catch (err) {
    console.error(err);
    $('#verdict').innerHTML = `<span class="badge critical">✕</span><div><div class="title">Could not simulate this setup</div><div class="detail">${String(err)}</div></div>`;
  }
}

// ------------------------------------------------------------------ results

interface TileDef {
  label: string;
  unit: string;
  digits: number;
  get: (r: Run) => number;
  /** Is a bigger number better? null = neither. */
  higherIsBetter: boolean | null;
}

const TILES: TileDef[] = [
  { label: 'Distance', unit: 'm', digits: 2, get: (r) => r.flight.distance, higherIsBetter: true },
  { label: 'Flight time', unit: 's', digits: 2, get: (r) => r.flight.time, higherIsBetter: true },
  { label: 'Peak height', unit: 'm', digits: 2, get: (r) => r.flight.maxHeight, higherIsBetter: null },
  { label: 'Glide ratio', unit: ': 1', digits: 1, get: (r) => r.glide.glideRatio, higherIsBetter: true },
  { label: 'Glide speed', unit: 'm/s', digits: 1, get: (r) => r.glide.speed, higherIsBetter: null },
  { label: 'Static margin', unit: '%', digits: 0, get: (r) => r.glide.staticMargin * 100, higherIsBetter: null },
];

function renderResults() {
  if (!current) return;
  const cur = current;
  $('#tiles').innerHTML = TILES.map((t) => {
    const v = t.get(cur);
    const value = Number.isFinite(v) ? v.toFixed(t.digits) : '—';
    let delta = '';
    if (previous) {
      const p = t.get(previous);
      const d = v - p;
      if (Number.isFinite(d) && Math.abs(d) >= 0.5 * 10 ** -t.digits) {
        const up = d > 0;
        const cls = t.higherIsBetter === null ? '' : up === t.higherIsBetter ? 'good' : 'bad';
        delta = `<span class="arrow ${cls}">${up ? '▲' : '▼'}</span>${up ? '+' : '−'}${Math.abs(d).toFixed(t.digits)} vs previous`;
      } else if (Number.isFinite(d)) {
        delta = 'same as previous';
      }
    }
    return `<div class="tile"><div class="label">${t.label}</div><div class="value">${value}<span class="unit">${t.unit}</span></div><div class="delta">${delta}</div></div>`;
  }).join('');

  const v = describeFlight(cur.glide, cur.flight);
  const icon = v.level === 'good' ? '✓' : v.level === 'warning' ? '!' : '✕';
  $('#verdict').innerHTML = `<span class="badge ${v.level}" aria-hidden="true">${icon}</span><div><div class="title">${v.title}</div>${v.detail ? `<div class="detail">${v.detail}</div>` : ''}</div>`;
  $('#verdict').setAttribute('aria-label', `${v.level}: ${v.title}`);

  const g = cur.glide;
  const mm = (x: number) => (Number.isFinite(x) ? `${(x * 1000).toFixed(0)} mm` : '—');
  $('#plane-info').textContent =
    `${(cur.plane.mass.mass * 1000).toFixed(2)} g · centre of gravity ${mm(g.cgFromNose)} behind the nose · ` +
    `neutral point ${mm(g.neutralPointFromNose)} · steady glide at ${Number.isFinite(g.alphaDeg) ? g.alphaDeg.toFixed(1) : '—'}° angle of attack`;
}

// ------------------------------------------------------------------ playback

let t = 0;
let playing = true;
let speed = 1;
let xray = false;
const scrub = $<HTMLInputElement>('#scrub');
const playBtn = $<HTMLButtonElement>('#play');

function duration() { return current?.flight.time ?? 0; }

function replay() {
  t = 0;
  playing = true;
}

function setPlaying(p: boolean) {
  if (p && t >= duration()) t = 0;
  playing = p;
}

playBtn.addEventListener('click', () => setPlaying(!playing));
scrub.addEventListener('input', () => { t = Number(scrub.value) * duration(); playing = false; });
for (const b of document.querySelectorAll<HTMLButtonElement>('#speeds button')) {
  b.addEventListener('click', () => {
    speed = Number(b.dataset.speed);
    document.querySelectorAll('#speeds button').forEach((x) => x.classList.toggle('on', x === b));
  });
}
for (const b of document.querySelectorAll<HTMLButtonElement>('#cams button')) {
  b.addEventListener('click', () => {
    viewer.setMode(b.dataset.cam as CameraMode);
    document.querySelectorAll('#cams button').forEach((x) => x.classList.toggle('on', x === b));
  });
}
$<HTMLInputElement>('#xray').addEventListener('change', (e) => {
  xray = (e.target as HTMLInputElement).checked;
  viewer.setXray(xray);
});
window.addEventListener('keydown', (e) => {
  if (tab !== 'fly') return;
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' && (e.target as HTMLInputElement).type !== 'range' && (e.target as HTMLInputElement).type !== 'checkbox') return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing); }
  if (e.code === 'Enter') { e.preventDefault(); replay(); }
});

let last = performance.now();
function frame(now: number) {
  // rAF timestamps can precede the module's first performance.now(): never step backwards.
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  if (tab === 'fold') {
    foldTab.render();
  } else if (current) {
    if (playing) {
      t += dt * speed;
      if (t >= duration()) { t = duration(); playing = false; }
    }
    viewer.update(t, dt);
    scrub.value = String(duration() > 0 ? t / duration() : 0);
    $('#clock').textContent = `${t.toFixed(2)} / ${duration().toFixed(2)} s`;
    playBtn.textContent = playing ? '⏸' : '▶';
    const { s, pos } = sampleAt(current.flight.samples, t);
    $('#readout').textContent =
      `height ${pos.y.toFixed(2)} m · airspeed ${s.airspeed.toFixed(1)} m/s · angle of attack ${s.alphaDeg.toFixed(1)}° · ` +
      `distance ${Math.hypot(pos.x, pos.z).toFixed(2)} m`;
  }
  requestAnimationFrame(frame);
}

syncControls();
setTab(tab);
requestAnimationFrame(frame);
