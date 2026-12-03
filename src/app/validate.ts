/**
 * The Validate tab: real throws on video against the model.
 *
 *  1. Video: open a clip, mark two points of a tape measure on the floor, then click or auto-track
 *     the plane frame by frame.
 *  2. Model vs video: the model throws the same plane the way the start of the video shows, and its
 *     flight is drawn over the measured points.
 *  3. Calibration: the paper corrections fitted to every ticked throw at once, with how firmly the
 *     throws pin each one down. The result can be used in every tab.
 */
import { PlaneSpec } from '../designs/planeSpec';
import { Task, TaskResult, TrackPositions, taskKey } from '../sim/tasks';
import { CalibrationBackend, FIT_DT, START_WINDOW, ThrowCheck, calibrate } from '../validation/fit';
import { DEFAULT_FIT, PARAM, PARAMS, PUBLISHED_MODEL, PaperModel, ParamKey, aeroOf } from '../validation/model';
import {
  MIN_POINTS, OUTCOMES, StoredCalibration, ThrowRecord, envOf, isMeasured, measuredFlight, parseThrows, throwFile,
} from '../validation/records';
import { Px, flightToPixels, landing } from '../validation/track';
import { AppState, DesignSpec, dartOf } from './state';
import { SimPool } from './simPool';
import { VideoTracker } from './videoTracker';
import { Axis, SERIES_COLORS, dumbbellChart, fmt, pathChart } from './charts';
import { describeSpec, savedPlanes } from './compare';
import { getCalibration, setCalibration, usingCalibration } from './paperModel';

type View = 'video' | 'model' | 'calibration';

const STORE = 'paper-plane-throws-v1';
const COLORS = { published: SERIES_COLORS[0], calibrated: SERIES_COLORS[1] };
const NAMES = { published: 'Published model', calibrated: 'Calibrated model' };

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const uid = () => `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
const signed = (v: number, d = 2) => fmt(v, { digits: d, signed: true });

interface Saved { throws: ThrowRecord[]; selected?: string; fit: ParamKey[]; view: View }

export function createValidateTab(opts: { fly: () => { state: AppState; design: DesignSpec } }) {
  const stored = (() => { try { return JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch { return {}; } })();
  const parsed = parseThrows(stored);
  let throws: ThrowRecord[] = parsed.throws;
  let selectedId: string | undefined = typeof stored.selected === 'string' && throws.some((t) => t.id === stored.selected) ? stored.selected : throws[0]?.id;
  let fit: ParamKey[] = Array.isArray(stored.fit) ? stored.fit.filter((k: string) => k in PARAM) : [...DEFAULT_FIT];
  let view: View = stored.view === 'model' || stored.view === 'calibration' ? stored.view : 'video';
  let active = false;
  const videos = new Map<string, File>();
  let loadedFile: File | undefined;
  const checks = new Map<string, ThrowCheck>();
  let pool: SimPool | undefined;
  let calPool: SimPool | undefined;
  let calibrating = false;
  let tracking = false;
  let stopTrack = false;
  let stopCal = false;

  let persistTimer = 0;
  const save = () => { clearTimeout(persistTimer); persistTimer = 0; localStorage.setItem(STORE, JSON.stringify({ throws, selected: selectedId, fit, view } satisfies Saved)); };
  window.addEventListener('pagehide', () => { if (persistTimer) save(); });
  const persist = () => {
    clearTimeout(persistTimer);
    persistTimer = window.setTimeout(save, 150);
  };

  const sel = () => throws.find((t) => t.id === selectedId);
  function update(patch: Partial<ThrowRecord>, opts2: { list?: boolean } = {}) {
    const r = sel();
    if (!r) return;
    Object.assign(r, patch);
    persist();
    if (opts2.list !== false) renderList();
  }

  // ---------------------------------------------------------------- the video

  const tracker = new VideoTracker($<HTMLCanvasElement>('#val-canvas'), {
    points: () => sel()?.points ?? [],
    scale: () => sel()?.scale,
    videoSize: () => sel()?.video,
    setPoints: (points) => { update({ points }); renderHint(); renderToolbar(); if (!tracking) refreshSoon(); },
    setScale: (scale) => {
      update({ scale: { ...scale, meters: Number($<HTMLInputElement>('#val-meters').value) || scale.meters } });
      renderHint();
      refreshSoon();
    },
    overlays: () => {
      const r = sel();
      const mf = r && measuredFlight(r);
      if (!r || !mf || !r.scale) return [];
      const out: { color: string; path: Px[] }[] = [];
      for (const which of models()) {
        const c = checks.get(taskKey(checkTask(r, which.model)));
        if (!c) continue;
        const path = c.predicted.x.map((x, i) => flightToPixels(r.scale!, mf, x, c.predicted.h[i])!).filter(Boolean);
        out.push({ color: COLORS[which.id], path });
      }
      return out;
    },
    onFrame: (f) => renderClock(f),
  });

  async function openVideo(file: File, r: ThrowRecord, fresh: boolean) {
    status(`Opening ${file.name}…`);
    try {
      const info = await tracker.load(file);
      loadedFile = file;
      videos.set(r.id, file);
      const prev = r.video;
      const fileFps = !info.detected && prev ? prev.fileFps : info.fps;
      tracker.setFileFps(fileFps);
      const recordedFps = prev && prev.fileFps === fileFps ? prev.recordedFps : fileFps;
      r.video = { name: info.name, width: info.width, height: info.height, fileFps, recordedFps, frames: tracker.frames };
      if (fresh) {
        // Same camera as the last throw? Keep its tape marks and slow-motion setting.
        const last = throws.filter((t) => t.id !== r.id && t.scale && t.video).at(-1);
        if (last && last.video!.width === info.width && last.video!.height === info.height) {
          r.scale = structuredClone(last.scale);
          if (last.video!.fileFps === fileFps) r.video.recordedFps = last.video!.recordedFps;
        }
      }
      persist();
      tracker.mode = r.scale ? 'track' : 'scale';
      status(info.detected ? '' : `Could not read the frame rate of ${info.name}: check it above.`);
      tracker.prepare().catch(() => {});
      const first = r.points.length ? Math.min(...r.points.map((p) => p.frame)) : 0;
      await tracker.seek(first);
    } catch (err) {
      status(String((err as Error).message ?? err));
    }
    renderAll();
  }

  $('#val-add').addEventListener('click', () => { $<HTMLInputElement>('#val-file').dataset.target = 'new'; $<HTMLInputElement>('#val-file').click(); });
  $('#val-reopen').addEventListener('click', () => { $<HTMLInputElement>('#val-file').dataset.target = 'reopen'; $<HTMLInputElement>('#val-file').click(); });
  $('#val-empty-open').addEventListener('click', () => { $<HTMLInputElement>('#val-file').dataset.target = 'new'; $<HTMLInputElement>('#val-file').click(); });
  $('#val-file').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (input.dataset.target === 'reopen' && sel()) {
      await openVideo(file, sel()!, false);
      return;
    }
    const r = newThrow();
    await openVideo(file, r, true);
  });
  $('#val-add-same').addEventListener('click', async () => {
    const cur = sel();
    if (!cur || !loadedFile) return;
    const r = newThrow();
    r.video = structuredClone(cur.video);
    r.scale = structuredClone(cur.scale);
    videos.set(r.id, loadedFile);
    tracker.mode = r.scale ? 'track' : 'scale';
    persist();
    renderAll();
  });

  function newThrow(): ThrowRecord {
    const prev = sel();
    const { state, design } = opts.fly();
    let n = throws.length + 1;
    while (throws.some((t) => t.name === `Throw ${n}`)) n++;
    const plane = prev?.plane ?? livePlane(state.design === 'custom' ? 'mine' : 'dart', state, design)!;
    const r: ThrowRecord = {
      id: uid(), name: `Throw ${n}`, created: new Date().toISOString(),
      plane: structuredClone(plane), air: prev ? { ...prev.air } : { temperatureC: 20, altitude: 0, headwind: 0 },
      points: [], use: true,
    };
    throws = [...throws, r];
    selectedId = r.id;
    view = 'video';
    persist();
    return r;
  }

  // ---------------------------------------------------------------- planes

  function livePlane(id: string, state: AppState, design: DesignSpec): { name: string; spec: PlaneSpec } | undefined {
    const clip = state.noseClip ? ' + clip' : '';
    if (id === 'dart') return { name: `Classic dart${clip}`, spec: { kind: 'dart', dart: dartOf(state), noseClip: state.noseClip } };
    if (id === 'mine') return { name: `My design${clip}`, spec: { kind: 'custom', design: structuredClone(design), noseClip: state.noseClip } };
    const s = savedPlanes().find((p) => p.id === id);
    return s ? { name: s.name, spec: structuredClone(s.spec) } : undefined;
  }

  const planeSel = $<HTMLSelectElement>('#val-plane');
  planeSel.addEventListener('change', () => {
    const r = sel();
    if (!r || planeSel.value === 'keep') return;
    const { state, design } = opts.fly();
    const p = livePlane(planeSel.value, state, design);
    if (p) update({ plane: p });
    renderThis();
    refresh();
  });

  // ---------------------------------------------------------------- this throw

  const outcomeSeg = $('#val-outcome');
  for (const o of OUTCOMES) {
    const b = document.createElement('button');
    b.dataset.v = o.v;
    b.textContent = o.label;
    b.title = o.hint;
    b.addEventListener('click', () => {
      const r = sel();
      if (!r) return;
      const outcome = r.outcome === o.v ? undefined : o.v;
      // A plane turning toward or away from the camera looks shorter than it flew: leave it out.
      update({ outcome, ...(outcome === 'turned' || outcome === 'rolled' ? { use: false } : {}) });
      renderThis();
    });
    outcomeSeg.append(b);
  }
  $<HTMLInputElement>('#val-name').addEventListener('change', (e) => update({ name: (e.target as HTMLInputElement).value.trim() || sel()?.name }));
  const num = (id: string) => $<HTMLInputElement>(id);
  const airInput = (id: string, key: keyof ThrowRecord['air']) => num(id).addEventListener('change', () => {
    const r = sel();
    const v = Number(num(id).value);
    if (!r || !Number.isFinite(v)) return;
    update({ air: { ...r.air, [key]: v } });
    refresh();
  });
  airInput('#val-temp', 'temperatureC');
  airInput('#val-alt', 'altitude');
  airInput('#val-wind', 'headwind');
  num('#val-tape').addEventListener('change', () => {
    const v = Number(num('#val-tape').value);
    update({ tapeDistance: num('#val-tape').value !== '' && Number.isFinite(v) && v > 0 ? v : undefined });
    refresh();
  });

  // ---------------------------------------------------------------- video toolbar

  for (const b of document.querySelectorAll<HTMLButtonElement>('#val-mode button')) {
    b.addEventListener('click', () => { tracker.mode = b.dataset.v as 'scale' | 'track'; renderToolbar(); renderHint(); tracker.render(); });
  }
  num('#val-meters').addEventListener('change', () => {
    const r = sel();
    const m = Number(num('#val-meters').value);
    if (r?.scale && m > 0) update({ scale: { ...r.scale, meters: m } });
    tracker.render();
    refresh();
  });
  $('#val-scale-clear').addEventListener('click', () => { update({ scale: undefined }); tracker.render(); renderHint(); });
  $<HTMLSelectElement>('#val-step').addEventListener('change', (e) => { tracker.step = Number((e.target as HTMLSelectElement).value); });
  $<HTMLInputElement>('#val-snap').addEventListener('change', (e) => { tracker.snap = (e.target as HTMLInputElement).checked; });
  $('#val-del').addEventListener('click', () => deletePoints((f) => f === tracker.frame));
  $('#val-del-after').addEventListener('click', () => deletePoints((f) => f >= tracker.frame));
  function deletePoints(which: (frame: number) => boolean) {
    const r = sel();
    if (!r) return;
    update({ points: r.points.filter((p) => !which(p.frame)) });
    tracker.render();
    renderHint();
  }
  num('#val-fps').addEventListener('change', () => {
    const r = sel();
    const fps = Number(num('#val-fps').value);
    if (!r?.video || !(fps > 0)) return;
    const same = r.video.recordedFps === r.video.fileFps;
    tracker.setFileFps(fps);
    update({ video: { ...r.video, fileFps: fps, recordedFps: same ? fps : r.video.recordedFps, frames: tracker.frames } });
    renderAll();
  });
  num('#val-rec-fps').addEventListener('change', () => {
    const r = sel();
    const fps = Number(num('#val-rec-fps').value);
    if (!r?.video || !(fps > 0)) return;
    update({ video: { ...r.video, recordedFps: fps } });
    renderAll();
  });
  $('#val-auto').addEventListener('click', async () => {
    if (tracking) { stopTrack = true; return; }
    tracking = true;
    stopTrack = false;
    renderToolbar();
    const msg = await tracker.autoTrack({ cancelled: () => stopTrack || !active, onPoint: (n) => status(`Tracking… ${n} frames`) });
    tracking = false;
    status(msg);
    renderAll();
    refresh();
  });
  const go = (f: number) => { tracker.seek(f); };
  $('#val-first').addEventListener('click', () => { const r = sel(); if (r?.points.length) go(Math.min(...r.points.map((p) => p.frame))); });
  $('#val-last').addEventListener('click', () => { const r = sel(); if (r?.points.length) go(Math.max(...r.points.map((p) => p.frame))); });
  $('#val-back').addEventListener('click', () => go(tracker.frame - 1));
  $('#val-fwd').addEventListener('click', () => go(tracker.frame + 1));
  $('#val-back10').addEventListener('click', () => go(tracker.frame - 10));
  $('#val-fwd10').addEventListener('click', () => go(tracker.frame + 10));
  $<HTMLInputElement>('#val-scrub').addEventListener('input', (e) => go(Number((e.target as HTMLInputElement).value)));
  window.addEventListener('keydown', (e) => {
    if (!active || view !== 'video' || !tracker.hasVideo) return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' && (t as HTMLInputElement).type !== 'checkbox') return;
    if (t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return;
    const n = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(tracker.frame - n); }
    if (e.key === 'ArrowRight') { e.preventDefault(); go(tracker.frame + n); }
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); deletePoints((f) => f === tracker.frame); }
  });

  // ---------------------------------------------------------------- the model

  /** The models to show: the published one, and the calibrated one if there is a calibration. */
  function models(): { id: 'published' | 'calibrated'; model: PaperModel }[] {
    const cal = getCalibration();
    return [{ id: 'published', model: PUBLISHED_MODEL }, ...(cal ? [{ id: 'calibrated' as const, model: cal.model }] : [])];
  }

  function checkTask(r: ThrowRecord, model: PaperModel): Task {
    const mf = measuredFlight(r)!;
    return { kind: 'checkThrow', plane: r.plane.spec, aero: aeroOf(model), track: { t: mf.t, x: mf.x, h: mf.h }, env: envOf(r), dt: FIT_DT };
  }

  let refreshTimer = 0;
  /** After edits: check again once the clicking has paused. */
  const refreshSoon = () => { clearTimeout(refreshTimer); refreshTimer = window.setTimeout(refresh, 700); };

  let checkRun = 0;
  /** Check the throws the current view needs, then draw it again. */
  function refresh() {
    if (!active) return;
    const want = view === 'calibration' ? throws.filter(isMeasured) : view === 'model' || view === 'video' ? [sel()].filter((r): r is ThrowRecord => !!r && isMeasured(r)) : [];
    const tasks = want.flatMap((r) => models().map((m) => checkTask(r, m.model)));
    const missing = tasks.filter((t) => !checks.has(taskKey(t)));
    const id = ++checkRun;
    if (missing.length) {
      pool ??= new SimPool();
      if (!calibrating && !tracking) progress(`Flying the model… 0 of ${missing.length}`);
      let done = 0;
      pool.run(missing, (i, res) => {
        if (res) checks.set(taskKey(missing[i]), res as ThrowCheck);
        done++;
        if (id === checkRun && !calibrating && !tracking) progress(done < missing.length ? `Flying the model… ${done} of ${missing.length}` : '');
        if (id === checkRun && (done === missing.length || view === 'video')) renderView();
      });
    } else if (!calibrating && !tracking) {
      progress('');
    }
    renderView();
  }

  // ---------------------------------------------------------------- calibration

  const paramBox = $('#val-params');
  for (const p of PARAMS) {
    const l = document.createElement('label');
    l.className = 'check';
    l.title = p.hint;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.key = p.key;
    box.addEventListener('change', () => {
      fit = PARAMS.filter((q) => (paramBox.querySelector(`input[data-key="${q.key}"]`) as HTMLInputElement).checked).map((q) => q.key);
      persist();
      renderCalibrate();
    });
    l.append(box, document.createTextNode(` ${p.label}`));
    paramBox.append(l);
  }

  $('#val-calibrate').addEventListener('click', runCalibration);
  $('#val-cancel').addEventListener('click', () => { stopCal = true; });
  $<HTMLInputElement>('#val-use').addEventListener('change', (e) => {
    setCalibration(getCalibration(), (e.target as HTMLInputElement).checked);
    renderCalibrate();
  });

  async function runCalibration() {
    const used = throws.filter((r) => r.use && isMeasured(r));
    if (!used.length || !fit.length || calibrating) return;
    calibrating = true;
    stopCal = false;
    renderCalibrate();
    view = 'calibration';
    renderAll();
    calPool = new SimPool();
    const p = calPool;
    const data = used.map((r) => ({ r, mf: measuredFlight(r)! }));
    let stage = '', fraction = 0, flown = 0;
    const show = () => status(`${stage}${fraction > 0 && fraction < 1 ? ` (${Math.round(fraction * 100)} %)` : ''}… ${flown} model flights so far`);
    const run = async (tasks: Task[]) => {
      const res = await p.run(tasks, () => { flown++; if (flown % 10 === 0) show(); });
      if (res.some((x) => !x)) throw new Error('A simulation failed during calibration.');
      return res as TaskResult[];
    };
    const backend: CalibrationBackend = {
      evaluate: async (jobs) => (await run(jobs.map((j) => {
        const { r, mf } = data[j.throwIndex];
        return { kind: 'trackSim', plane: r.plane.spec, aero: aeroOf(j.model), launch: j.launch, env: envOf(r), times: mf.t, dt: FIT_DT } as Task;
      }))) as TrackPositions[],
      checkThrows: async (model) => {
        const tasks = data.map(({ r }) => checkTask(r, model));
        const res = (await run(tasks)) as ThrowCheck[];
        tasks.forEach((t, i) => checks.set(taskKey(t), res[i]));
        return res;
      },
    };
    const t0 = performance.now();
    try {
      const res = await calibrate({
        tracks: data.map((d) => d.mf), fit, start: PUBLISHED_MODEL, prior: PUBLISHED_MODEL,
        cancelled: () => stopCal,
        onProgress: (st, f) => { stage = st; fraction = f; show(); },
      }, backend);
      if (res.cancelled) {
        status('Calibration stopped.');
      } else {
        const cal: StoredCalibration = {
          model: res.model, fitted: [...fit], params: res.params, correlation: res.correlation, throwIds: used.map((r) => r.id),
          date: new Date().toISOString(), rmsBefore: res.rmsBefore, rmsAfter: res.rmsAfter,
        };
        setCalibration(cal, $<HTMLInputElement>('#val-use').checked || !getCalibration());
        status(`Calibrated on ${used.length} throws in ${((performance.now() - t0) / 1000).toFixed(0)} s.`);
      }
    } catch (err) {
      status(String((err as Error).message ?? err));
    } finally {
      p.dispose();
      calPool = undefined;
      calibrating = false;
      renderAll();
      refresh();
    }
  }

  // ---------------------------------------------------------------- files

  $('#val-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(throwFile(throws, getCalibration()), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `paper-plane-throws-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#val-import').addEventListener('click', () => $<HTMLInputElement>('#val-import-file').click());
  $('#val-import-file').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const got = parseThrows(JSON.parse(await file.text()));
      const known = new Set(throws.map((t) => t.id));
      const fresh = got.throws.filter((t) => !known.has(t.id));
      throws = [...throws, ...fresh];
      selectedId ??= throws[0]?.id;
      if (got.calibration && !getCalibration()) setCalibration(got.calibration, false);
      $('#val-file-note').textContent = `Added ${fresh.length} throw${fresh.length === 1 ? '' : 's'}` +
        `${got.throws.length - fresh.length ? ` (${got.throws.length - fresh.length} already here)` : ''}${got.skipped ? `, skipped ${got.skipped} unreadable` : ''}.`;
      persist();
      renderAll();
      refresh();
    } catch {
      $('#val-file-note').textContent = 'That file is not a throws file saved from this app.';
    }
  });

  // ---------------------------------------------------------------- rendering

  /** The last message from something the user did (opening, tracking, calibrating); it stays until the next. */
  let note = '';
  function status(s: string) { note = s; $('#val-status').textContent = s; }
  /** Work in the background: shown while it runs, then the last message comes back. */
  function progress(s: string) { $('#val-status').textContent = s || note; }

  function renderAll() {
    renderList();
    renderThis();
    renderToolbar();
    renderHint();
    renderCalibrate();
    renderView();
  }

  function throwSummary(r: ThrowRecord): string {
    const mf = measuredFlight(r);
    const parts = [r.plane.name];
    if (!r.video) parts.push('no video yet');
    else if (!r.scale) parts.push('tape not marked');
    else if (r.points.length < MIN_POINTS) parts.push(`${r.points.length} point${r.points.length === 1 ? '' : 's'}`);
    else if (mf) {
      const l = landing(mf);
      parts.push(l.landed ? `${l.distance.toFixed(2)} m, ${l.time.toFixed(2)} s` : `${mf.t.length} points`);
    }
    if (r.outcome && r.outcome !== 'straight') parts.push(OUTCOMES.find((o) => o.v === r.outcome)!.label.toLowerCase());
    return parts.join(' · ');
  }

  function renderList() {
    const list = $('#val-throws');
    list.replaceChildren();
    for (const r of throws) {
      const li = document.createElement('li');
      li.classList.toggle('selected', r.id === selectedId);
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = r.use;
      box.disabled = !isMeasured(r);
      box.title = 'Use this throw to calibrate';
      box.setAttribute('aria-label', `Use ${r.name} to calibrate`);
      box.addEventListener('change', () => { r.use = box.checked; persist(); renderCalibrate(); });
      const body = document.createElement('button');
      body.className = 'plane-body throw-pick';
      body.innerHTML = '<div class="plane-name fixed"></div><div class="plane-detail"></div>';
      body.querySelector('.plane-name')!.textContent = r.name;
      body.querySelector('.plane-detail')!.textContent = throwSummary(r);
      body.addEventListener('click', () => select(r.id));
      const del = document.createElement('button');
      del.className = 'icon-small';
      del.textContent = '×';
      del.title = `Delete ${r.name}`;
      del.setAttribute('aria-label', `Delete ${r.name}`);
      del.addEventListener('click', () => {
        if (r.points.length > 3 && !confirm(`Delete ${r.name} and its ${r.points.length} tracked points?`)) return;
        throws = throws.filter((t) => t.id !== r.id);
        videos.delete(r.id);
        if (selectedId === r.id) select(throws.at(-1)?.id);
        persist();
        renderAll();
      });
      li.append(box, body, del);
      list.append(li);
    }
    $('#val-add-same').hidden = !loadedFile || !sel()?.video;
    $('#val-this').hidden = !sel();
  }

  async function select(id: string | undefined) {
    if (id !== selectedId) note = '';
    selectedId = id;
    persist();
    const r = sel();
    renderAll();
    if (!r) return;
    const file = videos.get(r.id);
    if (file && file !== loadedFile) {
      await openVideo(file, r, false);
    } else if (!file && loadedFile) {
      tracker.unload();
      loadedFile = undefined;
    }
    if (tracker.hasVideo && r.video) {
      tracker.setFileFps(r.video.fileFps);
      tracker.mode = r.scale ? 'track' : 'scale';
      const first = r.points.length ? Math.min(...r.points.map((p) => p.frame)) : 0;
      await tracker.seek(first);
    }
    renderAll();
    refresh();
  }

  function renderThis() {
    const r = sel();
    if (!r) return;
    $<HTMLInputElement>('#val-name').value = r.name;
    planeSel.replaceChildren(
      new Option(`${r.plane.name} (as thrown)`, 'keep'),
      new Option('Classic dart, as in the Fly tab now', 'dart'),
      new Option('My design, as folded now', 'mine'),
      ...savedPlanes().map((p) => new Option(`${p.name} (saved in Compare)`, p.id)),
    );
    planeSel.value = 'keep';
    $('#val-plane-detail').textContent = describeSpec(r.plane.spec);
    for (const b of outcomeSeg.querySelectorAll<HTMLButtonElement>('button')) b.classList.toggle('on', b.dataset.v === r.outcome);
    num('#val-temp').value = String(r.air.temperatureC);
    num('#val-alt').value = String(r.air.altitude);
    num('#val-wind').value = String(r.air.headwind);
    num('#val-tape').value = r.tapeDistance !== undefined ? String(r.tapeDistance) : '';
  }

  function renderToolbar() {
    const r = sel();
    for (const b of document.querySelectorAll<HTMLButtonElement>('#val-mode button')) b.classList.toggle('on', b.dataset.v === tracker.mode);
    for (const el of document.querySelectorAll<HTMLElement>('.val-tool')) el.hidden = el.dataset.mode !== tracker.mode;
    num('#val-meters').value = String(r?.scale?.meters ?? 5);
    num('#val-fps').value = r?.video ? String(r.video.fileFps) : '';
    num('#val-rec-fps').value = r?.video ? String(r.video.recordedFps) : '';
    num('#val-fps').disabled = !r?.video;
    num('#val-rec-fps').disabled = !r?.video;
    const auto = $<HTMLButtonElement>('#val-auto');
    auto.textContent = tracking ? 'Stop' : 'Auto-track';
    auto.disabled = !tracker.hasVideo || (!tracking && (r?.points.length ?? 0) < 2);
    for (const id of ['#val-del', '#val-del-after']) $<HTMLButtonElement>(id).disabled = !r?.points.length;
    const scrub = $<HTMLInputElement>('#val-scrub');
    scrub.max = String(Math.max(0, tracker.frames - 1));
    for (const id of ['#val-first', '#val-back10', '#val-back', '#val-fwd', '#val-fwd10', '#val-last']) $<HTMLButtonElement>(id).disabled = !tracker.hasVideo;
    scrub.disabled = !tracker.hasVideo;
    $('#val-empty').hidden = !!r?.video;
    $('.val-toolbar').hidden = !r?.video;
    $('.val-bar').hidden = !r?.video;
    $('#val-reopen-card').hidden = !r?.video || tracker.hasVideo;
    renderClock(tracker.frame);
  }

  function renderClock(f: number) {
    const r = sel();
    $<HTMLInputElement>('#val-scrub').value = String(f);
    if (!r?.video || !tracker.hasVideo) { $('#val-clock').textContent = ''; return; }
    const mf = measuredFlight(r);
    const t0 = mf ? mf.frame0 : undefined;
    const since = t0 !== undefined ? ` · ${signed((f - t0) / r.video.recordedFps)} s from release` : '';
    $('#val-clock').textContent = `frame ${f + 1} of ${tracker.frames}${since}`;
  }

  function renderHint() {
    const r = sel();
    const hint = $('#val-hint');
    if (!r?.video) { hint.textContent = ''; return; }
    if (tracker.mode === 'scale') {
      hint.textContent = !r.scale
        ? 'Click a mark on the tape measure on the floor under the flight line, then a second mark further along. Enter the distance between them above.'
        : Math.hypot(r.scale.a[0] - r.scale.b[0], r.scale.a[1] - r.scale.b[1]) < 1
          ? 'Now click the second mark on the tape.'
          : 'Drag a mark to adjust it. The dashed line is the floor. Then go to step 2.';
    } else if (!r.scale) {
      hint.textContent = 'Mark the tape first (step 1): without it the track has no scale.';
    } else if (r.points.length === 0) {
      hint.textContent = 'Find the first frame where the plane has left the hand (arrow keys step through frames), and click the middle of the plane.';
    } else if (r.points.length < 2) {
      hint.textContent = 'Click the plane again in this frame, then Auto-track follows it to the floor.';
    } else {
      hint.textContent = `${r.points.length} points. Auto-track carries on from the last one; click to add or move the point in this frame, Backspace deletes it.` +
        (r.points.length >= MIN_POINTS ? ' See how the model compares under "Model vs video".' : '');
    }
  }

  function renderCalibrate() {
    const used = throws.filter((r) => r.use && isMeasured(r));
    for (const box of paramBox.querySelectorAll<HTMLInputElement>('input')) {
      box.checked = fit.includes(box.dataset.key as ParamKey);
      box.disabled = calibrating;
    }
    const btn = $<HTMLButtonElement>('#val-calibrate');
    btn.textContent = calibrating ? 'Calibrating…' : `Calibrate on ${used.length} throw${used.length === 1 ? '' : 's'}`;
    btn.disabled = calibrating || !used.length || !fit.length;
    $('#val-cancel').hidden = !calibrating;
    const cal = getCalibration();
    const use = $<HTMLInputElement>('#val-use');
    use.disabled = !cal;
    use.checked = usingCalibration();
    $('#val-cal-note').textContent = !throws.some(isMeasured)
      ? `Track at least one throw (tape marked, ${MIN_POINTS} or more points) to calibrate. Ten or more, of two planes or more, give a sound calibration.`
      : used.length < 5
        ? `${used.length} throw${used.length === 1 ? '' : 's'} ticked. A few more (ten or more, of two planes or more) give a sound calibration.`
        : `Fits the ticked corrections to the ${used.length} ticked throws at once.`;
  }

  function setView(v: View) {
    view = v;
    persist();
    renderView();
    refresh();
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('#val-view button')) b.addEventListener('click', () => setView(b.dataset.v as View));

  function renderView() {
    for (const b of document.querySelectorAll<HTMLButtonElement>('#val-view button')) b.classList.toggle('on', b.dataset.v === view);
    $('#val-video-view').hidden = view !== 'video';
    $('#val-model-view').hidden = view !== 'model';
    $('#val-cal-view').hidden = view !== 'calibration';
    if (view === 'video') tracker.render();
    if (view === 'model') renderModelView();
    if (view === 'calibration') renderCalView();
  }

  // ---------------------------------------------------------------- model vs video

  let showPathTable = false;
  $('#val-path-toggle').addEventListener('click', () => { showPathTable = !showPathTable; renderModelView(); });

  function renderModelView() {
    const r = sel();
    const chart = $('#val-path'), table = $('#val-path-table'), legend = $('#val-model-legend'), numbers = $('#val-numbers');
    legend.replaceChildren();
    if (!r || !isMeasured(r)) {
      $('#val-model-title').textContent = r ? `${r.name}: not tracked yet` : 'No throw yet';
      $('#val-model-caption').textContent = r
        ? `Mark the tape and track the plane in at least ${MIN_POINTS} frames (Video view) to compare it with the model.`
        : 'Add a throw video in the panel on the left.';
      chart.replaceChildren(); table.replaceChildren(); numbers.replaceChildren();
      return;
    }
    const mf = measuredFlight(r)!;
    const land = landing(mf);
    const ms = models().map((m) => ({ ...m, check: checks.get(taskKey(checkTask(r, m.model))) }));
    $('#val-model-title').textContent = `${r.name}: the model against the video`;
    $('#val-model-caption').textContent = `Dots: the plane in the video. Lines: the model's ${r.plane.name.toLowerCase().startsWith('my') ? '' : `${r.plane.name} `}thrown the way the first ${START_WINDOW} s of the video show (speed and direction), then left to fly on its own.`;
    const mk = (cls: string, color: string | undefined, name: string) => {
      const s = document.createElement('span');
      const k = document.createElement('i');
      k.className = cls;
      if (color) k.style.setProperty('--c', color);
      s.append(k, document.createTextNode(name));
      legend.append(s);
    };
    mk('lg-dot', '#191919', 'Video');
    for (const m of ms) mk('lg-line', COLORS[m.id], NAMES[m.id]);
    $('#val-path-toggle').textContent = showPathTable ? 'Show as chart' : 'Show as table';
    chart.hidden = showPathTable;
    table.hidden = !showPathTable;
    pathChart(chart, {
      measured: mf,
      models: ms.filter((m) => m.check).map((m) => ({ id: m.id, name: NAMES[m.id], color: COLORS[m.id], t: m.check!.predicted.t, x: m.check!.predicted.x, h: m.check!.predicted.h })),
      startUntil: START_WINDOW, label: `Height against distance for ${r.name}: video and model`,
    });
    // Table view of the measured points.
    const t = document.createElement('table');
    t.className = 'data';
    t.innerHTML = '<thead><tr><th>Time (s)</th><th>Distance (m)</th><th>Height (m)</th></tr></thead>';
    const tb = t.createTBody();
    mf.t.forEach((tt, i) => { const row = tb.insertRow(); for (const v of [tt.toFixed(3), mf.x[i].toFixed(3), mf.h[i].toFixed(3)]) { const td = row.insertCell(); td.textContent = v; td.className = 'num'; } });
    table.replaceChildren(t);

    // Numbers.
    const nt = document.createElement('table');
    nt.className = 'data';
    const head = nt.createTHead().insertRow();
    for (const h of ['', 'Video', ...ms.map((m) => NAMES[m.id])]) { const th = document.createElement('th'); th.textContent = h; head.append(th); }
    const body = nt.createTBody();
    const row = (label: string, video: string, cells: (c: ThrowCheck) => string) => {
      const tr = body.insertRow();
      tr.insertCell().textContent = label;
      const v = tr.insertCell(); v.textContent = video; v.className = 'num';
      for (const m of ms) { const td = tr.insertCell(); td.textContent = m.check ? cells(m.check) : '…'; td.className = 'num'; }
    };
    const measuredDist = land.landed ? land.distance : r.tapeDistance;
    row('Lands at', land.landed ? `${land.distance.toFixed(2)} m${r.tapeDistance ? ` (tape ${r.tapeDistance.toFixed(2)} m)` : ''}` : r.tapeDistance ? `tape ${r.tapeDistance.toFixed(2)} m` : 'not tracked to the floor',
      (c) => `${c.predicted.distance.toFixed(2)} m${measuredDist !== undefined ? ` (${signed(c.predicted.distance - measuredDist)})` : ''}${c.predicted.flipped ? ', flips over' : ''}`);
    row('Time in the air', land.landed ? `${land.time.toFixed(2)} s` : '—', (c) => `${c.predicted.time.toFixed(2)} s${land.landed ? ` (${signed(c.predicted.time - land.time)})` : ''}`);
    row(`Thrown at (from the first ${START_WINDOW} s)`, '—', (c) => `${c.start.speed.toFixed(1)} m/s, ${signed(c.start.angleDeg, 0)}°`);
    row('Closest fit to the whole track', '—', (c) => `${(c.fit.rms * 100).toFixed(1)} cm typical miss`);
    row('… thrown at', '—', (c) => `${c.fit.launch.speed.toFixed(1)} m/s, ${signed(c.fit.launch.angleDeg, 0)}°, nose ${signed(c.fit.launch.pitchOffsetDeg ?? 0, 0)}°`);
    numbers.replaceChildren(nt);
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = `"Closest fit": the throw (speed, direction, nose tilt) that brings the model closest to every tracked point. A large nose tilt there means the model can only follow this flight with an odd throw. ${r.plane.name}: ${describeSpec(r.plane.spec)}.`;
    numbers.append(note);
  }

  // ---------------------------------------------------------------- calibration view

  let showCalTable = false;
  $('#val-cal-toggle').addEventListener('click', () => { showCalTable = !showCalTable; renderCalView(); });

  function renderCalView() {
    const cal = getCalibration();
    const measured = throws.filter(isMeasured);
    const paramsBox = $('#val-cal-params'), warn = $('#val-cal-warn'), chart = $('#val-cal-chart'), table = $('#val-cal-table'), legend = $('#val-cal-legend');
    warn.replaceChildren();
    legend.replaceChildren();
    if (!cal) {
      $('#val-cal-title').textContent = calibrating ? 'Calibrating…' : 'Not calibrated yet';
      $('#val-cal-caption').textContent = 'The model\'s paper corrections come from the literature (published values). Calibrating fits them to your tracked throws: every throw of every plane at once, each with its own throw speed and direction.';
      paramsBox.replaceChildren(paramTable(undefined));
    } else {
      const n = cal.throwIds.length;
      $('#val-cal-title').textContent = calibrating ? 'Calibrating…' : `Paper model calibrated on ${n} throw${n === 1 ? '' : 's'}`;
      $('#val-cal-caption').textContent = `Typical distance between model and video points: ${(cal.rmsBefore * 100).toFixed(1)} cm with the published values, ${(cal.rmsAfter * 100).toFixed(1)} cm calibrated (each throw's speed, direction and nose tilt fitted too). ${new Date(cal.date).toLocaleDateString()}.`;
      paramsBox.replaceChildren(paramTable(cal));
      for (const w of warnings(cal)) {
        const p = document.createElement('p');
        p.className = 'note warn';
        p.textContent = w;
        warn.append(p);
      }
    }
    // Landing distance: model minus video, per throw, before and after.
    const ms = models();
    const rows = measured.map((r) => {
      const mf = measuredFlight(r)!;
      const land = landing(mf);
      const dist = land.landed ? land.distance : r.tapeDistance;
      const vals = ms.map((m) => {
        const c = checks.get(taskKey(checkTask(r, m.model)));
        return c && dist !== undefined ? c.predicted.distance - dist : undefined;
      });
      const usedIn = cal?.throwIds.includes(r.id);
      return { r, dist, vals, label: `${r.name}${cal && !usedIn ? ' (not used)' : ''}`, detail: `${r.plane.name}, ${dist !== undefined ? `${dist.toFixed(2)} m` : 'not tracked to the floor'}` };
    });
    ms.forEach((m) => {
      const s = document.createElement('span');
      const k = document.createElement('i');
      k.className = 'lg-dot';
      k.style.setProperty('--c', COLORS[m.id]);
      s.append(k, document.createTextNode(NAMES[m.id]));
      legend.append(s);
    });
    const note = document.createElement('span');
    note.className = 'lg-note';
    note.textContent = `each thrown the way the first ${START_WINDOW} s of its video show`;
    legend.append(note);
    $('#val-cal-toggle').textContent = showCalTable ? 'Show as chart' : 'Show as table';
    chart.hidden = showCalTable;
    table.hidden = !showCalTable;
    const axis: Axis = { label: 'Model landing minus video', unit: 'm', digits: 2 };
    if (rows.length) {
      dumbbellChart(chart, { rows: rows.map((x) => ({ label: x.label, detail: x.detail, values: x.vals })), series: ms.map((m) => ({ name: NAMES[m.id], color: COLORS[m.id] })), axis, label: 'Landing distance error of the model for each throw' });
    } else {
      chart.replaceChildren();
    }
    const t = document.createElement('table');
    t.className = 'data';
    const head = t.createTHead().insertRow();
    for (const h of ['Throw', 'Plane', 'Video', ...ms.map((m) => NAMES[m.id])]) { const th = document.createElement('th'); th.textContent = h; head.append(th); }
    const tb = t.createTBody();
    for (const x of rows) {
      const tr = tb.insertRow();
      for (const [i, v] of [x.label, x.r.plane.name, x.dist !== undefined ? `${x.dist.toFixed(2)} m` : '—', ...x.vals.map((v) => (v === undefined ? '…' : `${signed(v)} m`))].entries()) {
        const td = tr.insertCell(); td.textContent = v; if (i >= 2) td.className = 'num';
      }
    }
    table.replaceChildren(t);
    const typical = ms.map((m, i) => {
      const v = rows.map((x) => x.vals[i]).filter((y): y is number => y !== undefined);
      return v.length ? `${NAMES[m.id]}: ±${Math.sqrt(v.reduce((s, y) => s + y * y, 0) / v.length).toFixed(2)} m` : undefined;
    }).filter(Boolean);
    if (typical.length) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = `Typical miss in landing distance (root mean square): ${typical.join(', ')}.${cal ? ' Throws marked "not used" were left out of the calibration: they are a fair test of it.' : ''}`;
      table.append(p.cloneNode(true));
      chart.append(p);
    }
  }

  function paramTable(cal: StoredCalibration | undefined): HTMLTableElement {
    const t = document.createElement('table');
    t.className = 'data';
    const head = t.createTHead().insertRow();
    for (const h of ['Correction', 'Published', 'Calibrated', 'Likely range', 'Set by the throws?']) { const th = document.createElement('th'); th.textContent = h; head.append(th); }
    const tb = t.createTBody();
    for (const d of PARAMS) {
      const p = cal?.params.find((x) => x.key === d.key);
      const f = (v: number) => `${v.toFixed(d.digits)}${d.unit === '°' ? '°' : d.unit ? ` ${d.unit}` : ''}`.replace(' ×', '×');
      const tr = tb.insertRow();
      const name = tr.insertCell();
      name.textContent = d.label;
      name.title = d.hint;
      const cells = [f(PUBLISHED_MODEL[d.key]),
        cal ? (p ? f(p.value) : `${f(cal.model[d.key])} (not fitted)`) : '—',
        p ? `${f(p.lo)} – ${f(p.hi)}` : '—',
        p ? (p.sigmaRatio < 0.35 ? 'Yes' : p.sigmaRatio < 0.75 ? 'Partly' : 'Hardly: still close to the published value') : '—'];
      cells.forEach((c, i) => { const td = tr.insertCell(); td.textContent = c; if (i < 3) td.className = 'num'; });
    }
    const cap = document.createElement('caption');
    cap.className = 'note';
    cap.textContent = 'Likely range: one standard deviation either side (about 2 chances in 3). Hover a correction for what it does.';
    t.append(cap);
    return t;
  }

  function warnings(cal: StoredCalibration): string[] {
    const out: string[] = [];
    const n = cal.throwIds.length;
    if (n < 5) out.push(`Only ${n} throw${n === 1 ? '' : 's'}: the calibration may follow their quirks. Ten or more, of at least two planes, make it sound.`);
    const ff = cal.params.find((p) => p.key === 'frictionFactor');
    if (ff && ff.hi < 0.95 && !cal.fitted.includes('suction')) {
      out.push('Less surface drag than smooth paper allows: the planes glide better than the model explains. Try fitting edge suction too.');
    }
    for (const p of cal.params) {
      const d = PARAM[p.key];
      if (Math.abs(p.value - d.lo) < 1e-6 * Math.max(1, d.hi) || Math.abs(p.value - d.hi) < 1e-6 * Math.max(1, d.hi)) out.push(`${d.label} ended at the edge of its allowed range (${d.lo}–${d.hi}): something the model leaves out is probably being pushed onto it.`);
    }
    const corr = cal.correlation;
    if (corr && corr.length === cal.params.length) {
      for (let a = 0; a < cal.params.length; a++) {
        for (let b = a + 1; b < cal.params.length; b++) {
          if (Math.abs(corr[a][b]) > 0.9) out.push(`${PARAM[cal.params[a].key].label} and ${PARAM[cal.params[b].key].label.toLowerCase()} trade off against each other in these throws. Throws at other speeds or angles would tell them apart.`);
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- public

  return {
    setActive(on: boolean) {
      active = on;
      // Leaving the tab stops auto-tracking; a calibration carries on.
      if (!on) { stopTrack = true; return; }
      renderAll();
      refresh();
    },
  };
}
