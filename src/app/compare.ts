/**
 * The Compare tab: several planes side by side, thrown in everyday situations, with one throw
 * setting varied, through random gusts, or over every throw speed and direction.
 * Every throw runs in the worker pool; results are cached, so revisiting a test is instant.
 */
import { DesignSpec, PlaneSpec, planeKey } from '../designs/planeSpec';
import { FlightSummary, PlaneStats, Task, TaskResult, taskKey } from '../sim/tasks';
import {
  COMPARE_DT, MAP_ANGLES, MAP_SPEEDS, METRICS, Metric, SITUATIONS, SITUATION_GUST_THROWS, SWEEPS, SweepKey, ThrowSettings,
  flightSetup, gustThrows, mapThrows, situationThrows, spread, sweepThrows,
} from '../sim/scenarios';
import { AppState, dartOf } from './state';
import { SimPool } from './simPool';
import { Axis, SERIES_COLORS, barChart, fmt, heatmap, lineChart, stripChart } from './charts';
import { activeAero, modelNote } from './paperModel';

type Scenario = 'situations' | 'sweep' | 'gusty' | 'map';

export interface SavedPlane { id: string; name: string; slot: number; spec: PlaneSpec }

interface Settings {
  selected: string[];
  scenario: Scenario;
  metric: Metric;
  sweep: SweepKey;
  gustLevel: number;
  gustCount: number;
  mapPlane: string;
}

interface Entry { id: string; name: string; detail: string; color: string; spec: PlaneSpec }

const STORE = 'paper-plane-compare-v1';

/** The planes saved in the Compare tab (read by the Validate tab too). */
export function savedPlanes(): SavedPlane[] {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    return Array.isArray(s.saved) ? s.saved : [];
  } catch {
    return [];
  }
}
const MAX_SELECTED = 4;
const MAX_SAVED = 6;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** A throw with the paper model in use (published, or calibrated in the Validate tab). */
const throwTask = (plane: PlaneSpec, t: ThrowSettings, dt = COMPARE_DT): Task => ({ kind: 'throw', plane, aero: activeAero(), ...flightSetup(t), dt });

export function describeSpec(spec: PlaneSpec): string {
  const clip = spec.noseClip ? ', nose clip' : '';
  if (spec.kind === 'dart') return `${spec.dart.dihedralDeg}° wings, ${spec.dart.elevatorDeg}° elevator${clip}`;
  const folds = spec.design.steps.filter((s) => s.kind === 'fold').length;
  return folds ? `${folds} folds, ${spec.design.elevatorDeg}° elevator${clip}` : `flat sheet${clip}`;
}

function throwSettingsOf(s: AppState): ThrowSettings {
  const { speed, angleDeg, height, rollDeg, pitchOffsetDeg, headwind, crosswind, altitude, temperatureC, gusts, gustSize, gustSeed } = s;
  return { speed, angleDeg, height, rollDeg, pitchOffsetDeg, headwind, crosswind, altitude, temperatureC, gusts, gustSize, gustSeed };
}

export function describeThrow(t: ThrowSettings): string {
  const parts = [`${t.speed.toFixed(1)} m/s at ${fmt(t.angleDeg, { digits: 0, signed: true })}°, released at ${t.height.toFixed(2)} m`];
  if (t.pitchOffsetDeg) parts.push(`nose tilt ${fmt(t.pitchOffsetDeg, { digits: 0, signed: true })}°`);
  if (t.rollDeg) parts.push(`bank ${fmt(t.rollDeg, { digits: 0, signed: true })}°`);
  const air: string[] = [];
  if (t.headwind) air.push(t.headwind > 0 ? `${t.headwind.toFixed(1)} m/s headwind` : `${(-t.headwind).toFixed(1)} m/s tailwind`);
  if (t.crosswind) air.push(`${Math.abs(t.crosswind).toFixed(1)} m/s from the ${t.crosswind > 0 ? 'left' : 'right'}`);
  if (t.gusts) air.push(`${t.gusts.toFixed(2)} m/s gusts`);
  if (t.altitude) air.push(`${t.altitude.toLocaleString('en-US')} m up`);
  if (t.temperatureC !== 20) air.push(`${t.temperatureC} °C`);
  return `${parts.join(', ')}. ${air.length ? air.join(', ') : 'Still air'}.`;
}

export function createCompareTab(opts: {
  pool: SimPool;
  fly: () => { state: AppState; design: DesignSpec };
  goFly: () => void;
}) {
  const stored = (() => { try { return JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch { return {}; } })();
  let saved: SavedPlane[] = Array.isArray(stored.saved) ? stored.saved : [];
  let settings: Settings = {
    selected: ['dart', 'mine'], scenario: 'situations', metric: 'distance', sweep: 'speed', gustLevel: 0.5, gustCount: 25, mapPlane: 'dart',
    ...(stored.settings ?? {}),
  };
  let active = false;
  let showTable = false;
  let hasRender = false;
  const cache = new Map<string, TaskResult>();
  const persist = () => localStorage.setItem(STORE, JSON.stringify({ saved, settings }));

  // ---------------------------------------------------------------- planes

  function entries(): Entry[] {
    const { state, design } = opts.fly();
    const dart: PlaneSpec = { kind: 'dart', dart: dartOf(state), noseClip: state.noseClip };
    const mine: PlaneSpec = { kind: 'custom', design, noseClip: state.noseClip };
    return [
      { id: 'dart', name: 'Classic dart', detail: `as in the Fly tab: ${describeSpec(dart)}`, color: SERIES_COLORS[0], spec: dart },
      { id: 'mine', name: 'My design', detail: `from the Fold tab: ${describeSpec(mine)}`, color: SERIES_COLORS[1], spec: mine },
      ...saved.map((p) => ({ id: p.id, name: p.name, detail: describeSpec(p.spec), color: SERIES_COLORS[p.slot], spec: p.spec })),
    ];
  }

  function chosen(): Entry[] {
    const all = entries();
    return all.filter((e) => settings.selected.includes(e.id));
  }

  function save(which: 'dart' | 'mine') {
    if (saved.length >= MAX_SAVED) return;
    const e = entries().find((x) => x.id === which)!;
    const used = new Set(saved.map((p) => p.slot));
    const slot = [2, 3, 4, 5, 6, 7].find((s) => !used.has(s))!;
    const base = which === 'dart' ? 'Dart' : 'Design';
    let n = 1;
    while (saved.some((p) => p.name === `${base} ${n}`)) n++;
    const p: SavedPlane = { id: `s${Date.now().toString(36)}`, name: `${base} ${n}`, slot, spec: structuredClone(e.spec) };
    saved = [...saved, p];
    if (settings.selected.length < MAX_SELECTED) settings = { ...settings, selected: [...settings.selected, p.id] };
    changed(true);
  }

  // ---------------------------------------------------------------- panel

  const list = $('#cmp-planes');
  function renderPlanes() {
    list.replaceChildren();
    const full = settings.selected.length >= MAX_SELECTED;
    for (const e of entries()) {
      const li = document.createElement('li');
      const on = settings.selected.includes(e.id);
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = on;
      box.disabled = !on && full;
      box.setAttribute('aria-label', `Compare ${e.name}`);
      box.addEventListener('change', () => {
        settings = { ...settings, selected: box.checked ? [...settings.selected, e.id] : settings.selected.filter((x) => x !== e.id) };
        changed(true);
      });
      const key = document.createElement('i');
      key.className = 'plane-key';
      key.style.background = e.color;
      const body = document.createElement('div');
      body.className = 'plane-body';
      const s = saved.find((p) => p.id === e.id);
      if (s) {
        const name = document.createElement('input');
        name.className = 'plane-name';
        name.value = s.name;
        name.maxLength = 40;
        name.setAttribute('aria-label', 'Name');
        name.addEventListener('change', () => {
          saved = saved.map((p) => (p.id === s.id ? { ...p, name: name.value.trim() || p.name } : p));
          changed(false);
        });
        body.append(name);
      } else {
        const name = document.createElement('div');
        name.className = 'plane-name fixed';
        name.textContent = e.name;
        body.append(name);
      }
      const detail = document.createElement('div');
      detail.className = 'plane-detail';
      detail.textContent = e.detail;
      body.append(detail);
      li.append(box, key, body);
      if (s) {
        const del = document.createElement('button');
        del.className = 'icon-small';
        del.textContent = '×';
        del.title = `Delete ${s.name}`;
        del.setAttribute('aria-label', `Delete ${s.name}`);
        del.addEventListener('click', () => {
          saved = saved.filter((p) => p.id !== s.id);
          settings = { ...settings, selected: settings.selected.filter((x) => x !== s.id) };
          changed(true);
        });
        li.append(del);
      }
      list.append(li);
    }
    const fullSaved = saved.length >= MAX_SAVED;
    $<HTMLButtonElement>('#cmp-save-dart').disabled = fullSaved;
    $<HTMLButtonElement>('#cmp-save-mine').disabled = fullSaved;
    $('#cmp-save-note').textContent = fullSaved
      ? `You can keep ${MAX_SAVED} saved planes. Delete one to save another.`
      : `Tick up to ${MAX_SELECTED} planes. A saved copy keeps its folds and settings while you change the original.`;
  }

  function renderOptions() {
    for (const r of document.querySelectorAll<HTMLInputElement>('input[name="cmp-scenario"]')) r.checked = r.value === settings.scenario;
    for (const el of document.querySelectorAll<HTMLElement>('[data-for]')) el.hidden = el.dataset.for !== settings.scenario;
    document.querySelectorAll<HTMLButtonElement>('#cmp-metric button').forEach((b) => b.classList.toggle('on', b.dataset.v === settings.metric));
    document.querySelectorAll<HTMLButtonElement>('#cmp-count button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === settings.gustCount));
    $<HTMLSelectElement>('#cmp-sweep').value = settings.sweep;
    const g = $<HTMLInputElement>('#cmp-gust');
    g.value = String(settings.gustLevel);
    $('#cmp-gust-out').textContent = `${settings.gustLevel.toFixed(2)} m/s`;
    const mp = $<HTMLSelectElement>('#cmp-map-plane');
    mp.replaceChildren(...chosen().map((e) => new Option(e.name, e.id)));
    if (!chosen().some((e) => e.id === settings.mapPlane) && chosen()[0]) settings.mapPlane = chosen()[0].id;
    mp.value = settings.mapPlane;
    $('#cmp-throw').textContent = describeThrow(throwSettingsOf(opts.fly().state));
  }

  const sweepSel = $<HTMLSelectElement>('#cmp-sweep');
  for (const [k, v] of Object.entries(SWEEPS)) sweepSel.add(new Option(v.label, k));
  sweepSel.addEventListener('change', () => { settings = { ...settings, sweep: sweepSel.value as SweepKey }; changed(false); });
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="cmp-scenario"]')) {
    r.addEventListener('change', () => { if (r.checked) { settings = { ...settings, scenario: r.value as Scenario }; changed(false); } });
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('#cmp-metric button')) {
    b.addEventListener('click', () => { settings = { ...settings, metric: b.dataset.v as Metric }; changed(false); });
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('#cmp-count button')) {
    b.addEventListener('click', () => { settings = { ...settings, gustCount: Number(b.dataset.v) }; changed(false); });
  }
  const gust = $<HTMLInputElement>('#cmp-gust');
  gust.addEventListener('input', () => { $('#cmp-gust-out').textContent = `${Number(gust.value).toFixed(2)} m/s`; });
  gust.addEventListener('change', () => { settings = { ...settings, gustLevel: Number(gust.value) }; changed(false); });
  $<HTMLSelectElement>('#cmp-map-plane').addEventListener('change', (e) => { settings = { ...settings, mapPlane: (e.target as HTMLSelectElement).value }; changed(false); });
  $('#cmp-save-dart').addEventListener('click', () => save('dart'));
  $('#cmp-save-mine').addEventListener('click', () => save('mine'));
  $('#cmp-edit-throw').addEventListener('click', (e) => { e.preventDefault(); opts.goFly(); });
  $('#cmp-toggle-table').addEventListener('click', () => { showTable = !showTable; render(); });

  function changed(planes: boolean) {
    persist();
    if (planes) renderPlanes();
    renderOptions();
    run();
  }

  // ---------------------------------------------------------------- work

  function scenarioTasks(planes: Entry[], base: ThrowSettings): Task[] {
    const s = settings;
    if (s.scenario === 'situations') return SITUATIONS.flatMap((sit) => planes.flatMap((p) => situationThrows(base, sit).map((t) => throwTask(p.spec, t))));
    if (s.scenario === 'sweep') return planes.flatMap((p) => sweepThrows(base, s.sweep).map((t) => throwTask(p.spec, t)));
    if (s.scenario === 'gusty') return planes.flatMap((p) => gustThrows(base, s.gustLevel, s.gustCount).map((t) => throwTask(p.spec, t)));
    const p = planes.find((e) => e.id === s.mapPlane) ?? planes[0];
    return p ? mapThrows(base).map((t) => throwTask(p.spec, t)) : [];
  }

  const statTasks = (planes: Entry[], base: ThrowSettings): Task[] =>
    planes.flatMap((p) => [{ kind: 'analyze', plane: p.spec, aero: activeAero() } as Task, throwTask(p.spec, base, 1e-3)]);

  let runId = 0;
  function run() {
    if (!active) return;
    const planes = chosen();
    const base = throwSettingsOf(opts.fly().state);
    const tasks = [...statTasks(planes, base), ...scenarioTasks(planes, base)];
    const keys = tasks.map(taskKey);
    const missing = tasks.map((t, i) => ({ t, k: keys[i] })).filter((x) => !cache.has(x.k));
    const id = ++runId;
    if (!missing.length) {
      status('');
      render();
      return;
    }
    const t0 = performance.now();
    $('#compare-stage').classList.add('busy');
    status(`Throwing… 0 of ${missing.length}`);
    let done = 0;
    opts.pool.run(missing.map((x) => x.t), (i, r) => {
      if (r) cache.set(missing[i].k, r);
      done++;
      if (id === runId && (done % 8 === 0 || done === missing.length)) status(`Throwing… ${done} of ${missing.length}`);
    }).then(() => {
      if (id !== runId) return;
      if (cache.size > 30000) for (const k of [...cache.keys()].slice(0, 10000)) cache.delete(k);
      status(`${missing.length} throws in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      render();
    });
  }

  function status(s: string) { $('#cmp-status').textContent = s; }

  const get = <T extends TaskResult>(t: Task) => cache.get(taskKey(t)) as T | undefined;

  // ---------------------------------------------------------------- results

  function render() {
    const stage = $('#compare-stage');
    stage.classList.remove('busy');
    const planes = chosen();
    const base = throwSettingsOf(opts.fly().state);
    const M = METRICS[settings.metric];
    const axis: Axis = { label: M.label, unit: M.unit, digits: M.digits };
    const chart = $('#cmp-chart');
    const table = $('#cmp-table-view');
    const legend = $('#cmp-legend');
    legend.replaceChildren();
    $('#cmp-toggle-table').textContent = showTable ? 'Show as chart' : 'Show as table';
    chart.hidden = showTable;
    table.hidden = !showTable;
    hasRender = true;

    if (!planes.length) {
      $('#cmp-title').textContent = 'Pick a plane to compare';
      $('#cmp-caption').textContent = 'Tick one or more planes in the list on the left.';
      chart.replaceChildren();
      table.replaceChildren();
      $('#cmp-stats').replaceChildren();
      return;
    }

    const legendItem = (color: string, name: string, kind: 'line' | 'rect' | 'dot') => {
      const s = document.createElement('span');
      const k = document.createElement('i');
      k.className = `lg-${kind}`;
      k.style.setProperty('--c', color);
      s.append(k, document.createTextNode(name));
      legend.append(s);
    };
    const note = (s: string) => {
      const n = document.createElement('span');
      n.className = 'lg-note';
      n.textContent = s;
      legend.append(n);
    };
    const value = (f: FlightSummary | undefined) => (f ? M.get(f) : undefined);
    const tbl = (head: string[], rows: string[][]) => {
      const t = document.createElement('table');
      t.className = 'data';
      const tr = t.createTHead().insertRow();
      for (const h of head) { const th = document.createElement('th'); th.textContent = h; tr.append(th); }
      const tb = t.createTBody();
      for (const r of rows) { const row = tb.insertRow(); r.forEach((c, i) => { const td = row.insertCell(); td.textContent = c; if (i) td.className = 'num'; }); }
      table.replaceChildren(t);
    };
    const u = (v: number | undefined) => (v === undefined ? '…' : `${fmt(v, axis)} ${axis.unit}`);

    if (settings.scenario === 'situations') {
      $('#cmp-title').textContent = `${M.label} in everyday situations`;
      $('#cmp-caption').textContent = `Your Fly tab throw in six kinds of air. Where there are gusts, each plane is thrown ${SITUATION_GUST_THROWS} times through the same gusts: the bar is the median, the whisker holds 8 throws in 10.`;
      planes.forEach((p) => legendItem(p.color, p.name, 'rect'));
      if (planes.length < 2) legend.replaceChildren();
      note('├┤ 8 throws in 10 · numbers: median');
      const groups = SITUATIONS.map((sit) => ({
        label: sit.label, detail: sit.detail,
        bars: planes.map((p) => {
          const res = situationThrows(base, sit).map((t) => get<FlightSummary>(throwTask(p.spec, t)));
          if (res.some((r) => !r)) return { seriesId: p.id };
          return { seriesId: p.id, spread: spread(res.map((r) => M.get(r!))), flips: res.filter((r) => r!.flipped).length };
        }),
      }));
      barChart(chart, { groups, series: planes, axis, label: `${M.label} of each plane in six situations` });
      tbl(['Situation', ...planes.map((p) => p.name)], groups.map((g) => [
        `${g.label} (${g.detail})`,
        ...g.bars.map((b) => !b.spread ? '…' : b.spread.n > 1
          ? `${u(b.spread.median)} (${fmt(b.spread.p10, axis)}–${fmt(b.spread.p90, axis)})${b.flips ? `, ${b.flips} flipped` : ''}`
          : `${u(b.spread.median)}${b.flips ? ', flipped' : ''}`),
      ]));
    } else if (settings.scenario === 'sweep') {
      const sw = SWEEPS[settings.sweep];
      const xAxis: Axis = { label: sw.label, unit: sw.unit, digits: sw.digits, signed: settings.sweep === 'angleDeg' || settings.sweep === 'pitchOffsetDeg' };
      $('#cmp-title').textContent = `${M.label} as the ${sw.label.toLowerCase().replace(/ \(.*\)$/, '')} changes`;
      $('#cmp-caption').textContent = `Everything else as in your Fly tab throw.${base.gusts > 0 ? ` Gusts: the same gust pattern (${base.gustSeed}) for every throw.` : ''}`;
      const series = planes.map((p) => ({
        id: p.id, name: p.name, color: p.color,
        points: sweepThrows(base, settings.sweep).map((t, i) => {
          const r = get<FlightSummary>(throwTask(p.spec, t));
          return { x: sw.values[i], y: value(r), flipped: r?.flipped };
        }),
      }));
      planes.forEach((p) => legendItem(p.color, p.name, 'line'));
      if (planes.length < 2) legend.replaceChildren();
      note('● best without flipping over');
      if (series.some((s) => s.points.some((p) => p.flipped))) note('○ flipped over');
      lineChart(chart, { series, x: xAxis, y: axis, marker: { x: base[settings.sweep], label: 'your throw' }, label: `${M.label} against ${sw.label}` });
      tbl([`${sw.label} (${sw.unit})`, ...planes.map((p) => p.name)], sw.values.map((v, i) => [
        fmt(v, xAxis), ...series.map((s) => `${u(s.points[i].y)}${s.points[i].flipped ? ', flipped' : ''}`),
      ]));
    } else if (settings.scenario === 'gusty') {
      $('#cmp-title').textContent = `${M.label} through random gusts`;
      $('#cmp-caption').textContent = `${settings.gustCount} throws each through different gusts (${settings.gustLevel.toFixed(2)} m/s, ${base.gustSize} m across); every plane meets the same ${settings.gustCount} gust patterns. Line: median. Shaded: the middle half of the throws.`;
      const rows = planes.map((p) => {
        const res = gustThrows(base, settings.gustLevel, settings.gustCount).map((t) => get<FlightSummary>(throwTask(p.spec, t)));
        return { id: p.id, name: p.name, color: p.color, values: res.map(value), flipped: res.map((r) => !!r?.flipped) };
      });
      planes.forEach((p) => legendItem(p.color, p.name, 'dot'));
      if (planes.length < 2) legend.replaceChildren();
      note('○ flipped over');
      stripChart(chart, { rows, axis, label: `${M.label} of ${settings.gustCount} throws per plane through gusts` });
      tbl(['Plane', 'Median', '8 in 10 between', 'Shortest', 'Longest', 'Flipped over'], rows.map((r) => {
        const v = r.values.filter((x): x is number => x !== undefined);
        if (v.length < r.values.length) return [r.name, '…', '…', '…', '…', '…'];
        const sp = spread(v);
        return [r.name, u(sp.median), `${fmt(sp.p10, axis)}–${u(sp.p90)}`, u(sp.min), u(sp.max), `${r.flipped.filter(Boolean).length} of ${v.length}`];
      }));
    } else {
      const p = planes.find((e) => e.id === settings.mapPlane) ?? planes[0];
      const res = mapThrows(base).map((t) => get<FlightSummary>(throwTask(p.spec, t)));
      const vals = res.map(value);
      const nx = MAP_SPEEDS.length;
      const argmax = (ok: (i: number) => boolean) => {
        let b = -1;
        vals.forEach((v, i) => { if (v !== undefined && ok(i) && (b < 0 || v > vals[b]!)) b = i; });
        return b;
      };
      const where = (i: number) => `${MAP_SPEEDS[i % nx]} m/s, ${fmt(MAP_ANGLES[Math.floor(i / nx)], { digits: 0, signed: true })}°`;
      const steady = argmax((i) => !res[i]?.flipped), any = argmax(() => true);
      let bestTxt = steady >= 0 ? ` Longest steady flight: ${u(vals[steady])} at ${where(steady)}.` : ' Every throw flips over.';
      if (any >= 0 && any !== steady && res[any]?.flipped) bestTxt += ` Throws that loop can go further: up to ${u(vals[any])} (${where(any)}).`;
      $('#cmp-title').textContent = `Best throw for ${p.name}`;
      $('#cmp-caption').textContent = `${M.label} for every throw speed and direction; nose tilt, bank, height and air as in your Fly tab throw.${bestTxt}`;
      heatmap(chart, {
        xs: MAP_SPEEDS, ys: MAP_ANGLES, values: vals, flipped: res.map((r) => !!r?.flipped),
        x: { label: 'Throw speed', unit: 'm/s', digits: 0 }, y: { label: 'Throw direction', unit: '°', digits: 0, signed: true },
        value: axis, label: `${M.label} of ${p.name} for each throw speed and direction`,
        best: steady >= 0 ? { index: steady, label: 'longest steady flight' } : undefined,
      });
      tbl(['Direction \\ speed (m/s)', ...MAP_SPEEDS.map(String)], [...MAP_ANGLES].reverse().map((a) => {
        const j = MAP_ANGLES.indexOf(a);
        return [`${fmt(a, { digits: 0, signed: true })}°`, ...MAP_SPEEDS.map((_, i) => {
          const v = vals[j * nx + i];
          return v === undefined ? '…' : `${fmt(v, axis)}${res[j * nx + i]?.flipped ? '*' : ''}`;
        })];
      }));
      const n = document.createElement('p');
      n.className = 'note';
      n.textContent = '* flipped over';
      table.append(n);
    }
    renderStats(planes, base);
  }

  function renderStats(planes: Entry[], base: ThrowSettings) {
    const box = $('#cmp-stats');
    const t = document.createElement('table');
    t.className = 'data stats-table';
    const head = ['Plane', 'Mass', 'Span', 'Wing area', 'CG from nose', 'Static margin', 'Glide ratio', 'Glide speed', 'Your throw'];
    const tr = t.createTHead().insertRow();
    for (const h of head) { const th = document.createElement('th'); th.textContent = h; tr.append(th); }
    const tb = t.createTBody();
    const notes: string[] = [];
    for (const p of planes) {
      const s = get<PlaneStats>({ kind: 'analyze', plane: p.spec, aero: activeAero() });
      const f = get<FlightSummary>(throwTask(p.spec, base, 1e-3));
      const row = tb.insertRow();
      const name = row.insertCell();
      const k = document.createElement('i');
      k.className = 'plane-key';
      k.style.background = p.color;
      name.append(k, document.createTextNode(p.name));
      let mark = '';
      if (s && (!s.trimmed || s.deepStall) && s.note) {
        notes.push(`${p.name}: ${s.note}`);
        mark = ` ${'*'.repeat(notes.length)}`;
      }
      const cells = !s ? Array(7).fill('…') : [
        `${(s.mass * 1000).toFixed(2)} g`, `${(s.span * 1000).toFixed(0)} mm`, `${(s.wingArea * 1e4).toFixed(0)} cm²`,
        `${(s.cgFromNose * 1000).toFixed(0)} mm`,
        s.trimmed && !s.deepStall ? `${(s.staticMargin * 100).toFixed(0)} %` : '—',
        s.trimmed && !s.deepStall ? `${s.glideRatio.toFixed(1)} : 1${mark}` : `no glide${mark}`,
        s.trimmed && !s.deepStall ? `${s.glideSpeed.toFixed(1)} m/s` : '—',
      ];
      const M = METRICS[settings.metric];
      cells.push(f ? `${M.get(f).toFixed(M.digits)} ${M.unit}${f.flipped ? ', flipped' : ''}` : '…');
      for (const c of cells) { const td = row.insertCell(); td.textContent = c; td.className = 'num'; }
    }
    box.replaceChildren(t);
    const model = modelNote();
    if (model) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = `Flown with the ${model} (Validate tab).`;
      box.append(p);
    }
    for (const [i, n] of notes.entries()) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = `${'*'.repeat(i + 1)} ${n}`;
      box.append(p);
    }
  }

  // Re-draw on resize (charts are sized to their box).
  let resizeTimer = 0;
  new ResizeObserver(() => {
    if (!active || !hasRender) return;
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(render, 120);
  }).observe($('#cmp-chart').parentElement!);

  return {
    setActive(on: boolean) {
      active = on;
      if (!on) return;
      // The live planes may have changed in the other tabs.
      const ids = new Set(entries().map((e) => e.id));
      settings = { ...settings, selected: settings.selected.filter((id) => ids.has(id)) };
      renderPlanes();
      renderOptions();
      run();
    },
    /** For the URL: which test is shown. */
    scenario: () => settings.scenario,
    planeKeys: () => chosen().map((e) => planeKey(e.spec)),
  };
}
