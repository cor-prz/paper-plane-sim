/**
 * App: a Fold tab (flat folding, then 3D shaping) and a Fly tab (controls -> physics -> 3D playback).
 * In the Fly tab any change re-folds (if the design changed), re-analyses and re-throws immediately;
 * the previous throw stays as a grey ghost and every stat shows its change.
 */
import { PAPERS } from '../geometry/paper';
import { buildPlane, PlaneModel } from '../physics/plane';
import { analyzeGlide, GlideAnalysis } from '../physics/analysis';
import { FlightResult, simulate } from '../physics/flight';
import { describeFlight } from '../physics/insights';
import { planeKey, planeShape } from '../designs/planeSpec';
import { flightSetup } from '../sim/scenarios';
import {
  AppState, DEFAULT_STATE, DesignSpec, PaperKey, SLIDERS,
  decodeDesign, emptyDesign, encodeDesign, flownPlane, stateFromHash, stateToHash,
} from './state';
import { CameraMode, Viewer, sampleAt } from './viewer';
import { createFoldTab } from './foldTab';
import { createCompareTab } from './compare';
import { createValidateTab } from './validate';
import { SimPool } from './simPool';
import { activeAero, modelNote, onModelChange } from './paperModel';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
let state: AppState = stateFromHash(location.hash);
let design: DesignSpec = decodeDesign(hashParams.get('d') ?? '') ?? emptyDesign();
type Tab = 'fold' | 'fly' | 'compare' | 'validate';
const hashTab = hashParams.get('tab');
let tab: Tab = hashTab === 'fly' || hashTab === 'compare' || hashTab === 'validate' ? hashTab : 'fold';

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

// The Compare and Validate tabs (and their workers) start the first time they are opened.
let compare: ReturnType<typeof createCompareTab> | undefined;
let validate: ReturnType<typeof createValidateTab> | undefined;

function setTab(t: Tab) {
  tab = t;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tabs button')) {
    const on = b.dataset.tab === t;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('#fold-panel').hidden = t !== 'fold';
  $('#fly-panel').hidden = t !== 'fly';
  $('#compare-panel').hidden = t !== 'compare';
  $('#validate-panel').hidden = t !== 'validate';
  $('#fold-stage').hidden = t !== 'fold';
  $('#compare-stage').hidden = t !== 'compare';
  $('#validate-stage').hidden = t !== 'validate';
  $('#hud-top').hidden = t !== 'fly';
  $('#hud-bottom').hidden = t !== 'fly';
  viewer.setActive(t === 'fly');
  foldTab.setActive(t === 'fold');
  if (t === 'compare') {
    compare ??= createCompareTab({ pool: new SimPool(), fly: () => ({ state, design }), goFly: () => setTab('fly') });
  }
  compare?.setActive(t === 'compare');
  if (t === 'validate') validate ??= createValidateTab({ fly: () => ({ state, design }) });
  validate?.setActive(t === 'validate');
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
  $('#new-gusts').hidden = state.gusts <= 0;
  sliderEls.get('gustSize')!.input.closest('.ctl')!.toggleAttribute('hidden', state.gusts <= 0);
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
$('#new-gusts').addEventListener('click', () => { state = { ...state, gustSeed: state.gustSeed + 1 }; scheduleRun(); });

// ------------------------------------------------------------------ physics

interface Run { flight: FlightResult; glide: GlideAnalysis; plane: PlaneModel }
let builtKey = '';
let runKey = '';
let plane: PlaneModel | undefined;
let current: Run | undefined;
let previous: Run | undefined;

let runTimer = 0;
function scheduleRun() {
  clearTimeout(runTimer);
  runTimer = window.setTimeout(run, 90);
}

/** Fold, analyse and throw. Skips the work if nothing changed since the last run. */
function run() {
  writeHash();
  try {
    const spec = flownPlane(state, design);
    const aero = activeAero();
    const key = JSON.stringify([planeKey(spec), aero ?? null]);
    const fullKey = JSON.stringify([key, state]);
    if (fullKey === runKey && current) return;
    runKey = fullKey;
    const designChanged = key !== builtKey || !plane;
    if (designChanged) {
      plane = buildPlane(planeShape(spec), { aero });
      builtKey = key;
    }
    const { launch, env } = flightSetup(state);
    const glide = analyzeGlide(plane!, env);
    const flight = simulate(plane!, launch, env);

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
    `neutral point ${mm(g.neutralPointFromNose)} · steady glide at ${Number.isFinite(g.alphaDeg) ? g.alphaDeg.toFixed(1) : '—'}° angle of attack` +
    (modelNote() ? ` · ${modelNote()}` : '');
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
    const wind = Math.hypot(s.air[0], s.air[1], s.air[2]);
    $('#readout').textContent =
      `height ${pos.y.toFixed(2)} m · airspeed ${s.airspeed.toFixed(1)} m/s · angle of attack ${s.alphaDeg.toFixed(1)}° · ` +
      `distance ${Math.hypot(pos.x, pos.z).toFixed(2)} m${wind > 0.05 ? ` · wind here ${wind.toFixed(1)} m/s` : ''}`;
  }
  requestAnimationFrame(frame);
}

// A new calibration (Validate tab) changes how every plane flies.
onModelChange(() => { if (tab === 'fly') run(); });

syncControls();
setTab(tab);
requestAnimationFrame(frame);
