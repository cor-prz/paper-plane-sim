/** The Fold tab: flat folding with undo/redo, then 3D shaping with live flight numbers. */
import * as THREE from 'three';
import { PAPERS } from '../geometry/paper';
import { FlatState, FoldStep, replay } from '../geometry/flat';
import { ShapedDesign, shapeDesign } from '../geometry/shaping';
import { dartFoldSteps, dartShape } from '../designs/dartSteps';
import { buildPlane } from '../physics/plane';
import { computeMassProperties } from '../physics/mass';
import { analyzeGlide } from '../physics/analysis';
import { makeEnvironment } from '../physics/atmosphere';
import { DesignSpec, PaperKey, emptyDesign } from './state';
import { FoldEditor } from './foldEditor';
import { ShapePreview } from './shapePreview';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

export function shapeParamsOf(d: DesignSpec) {
  return { angles: d.angles, elevatorDeg: d.elevatorDeg, elevatorChord: d.elevatorChordMm / 1000, turnAround: d.turnAround, upsideDown: d.upsideDown };
}

/** Fold and shape a design spec; `steps` beyond the first invalid one are dropped. */
export function buildDesign(d: DesignSpec): { flat: FlatState; shaped: ShapedDesign; validSteps: number; error?: string } {
  const r = replay(PAPERS[d.paper], d.steps);
  const validSteps = r.error ? r.error.step : d.steps.length;
  return { flat: r.state, shaped: shapeDesign(r.state, shapeParamsOf(d)), validSteps, error: r.error?.message };
}

export function describeStep(s: FoldStep): string {
  if (s.kind === 'flip') return 'Turn over';
  return `${s.valley ? 'Valley' : 'Mountain'} fold · ${s.flapAt ? 'one flap' : 'all layers'}`;
}

export interface FoldTab {
  design(): DesignSpec;
  setActive(on: boolean): void;
  render(): void;
}

export function createFoldTab(opts: {
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement;
  initial: DesignSpec;
  onChange: (d: DesignSpec) => void;
  onFly: () => void;
}): FoldTab {
  let design: DesignSpec = opts.initial;
  let redo: { step: FoldStep; angle?: number }[] = [];
  let view: 'flat' | '3d' = 'flat';
  let active = false;
  let built = buildDesign(design);
  if (built.validSteps < design.steps.length) design = { ...design, steps: design.steps.slice(0, built.validSteps) };

  const preview = new ShapePreview(opts.renderer, opts.canvas);
  const hintEl = $('#fold-hint');
  let editorHint = { text: '', kind: 'info' as 'info' | 'error' };
  const showHint = () => {
    const h = view === 'flat' ? editorHint : { text: 'Drag to turn the plane, scroll to zoom. Adjust it under Shape in the panel.', kind: 'info' };
    hintEl.textContent = h.text;
    hintEl.classList.toggle('error', h.kind === 'error');
  };
  const editor = new FoldEditor(
    $('#fold-svg'),
    (step) => {
      redo = [];
      update({ ...design, steps: [...design.steps, step] });
    },
    (text, kind) => {
      editorHint = { text, kind };
      showHint();
    },
  );

  // ---------------------------------------------------------------- panel

  const paperSel = $<HTMLSelectElement>('#fold-paper');
  for (const [key, p] of Object.entries(PAPERS)) paperSel.add(new Option(p.name, key));
  paperSel.addEventListener('change', () => {
    if (design.steps.length && !confirm('Changing the paper starts a new sheet. Continue?')) {
      paperSel.value = design.paper;
      return;
    }
    redo = [];
    update(emptyDesign(paperSel.value as PaperKey));
  });
  $('#fold-blank').addEventListener('click', () => {
    if (design.steps.length && !confirm('Start again with a blank sheet?')) return;
    redo = [];
    update(emptyDesign(design.paper));
    setView('flat');
  });
  $('#fold-example').addEventListener('click', () => {
    if (design.steps.length && !confirm('Replace your folds with the classic dart example?')) return;
    const paper = PAPERS[design.paper];
    const s = dartShape(10, 5, 0.015);
    redo = [];
    update({ ...emptyDesign(design.paper), steps: dartFoldSteps(paper), angles: s.angles, elevatorDeg: 5, elevatorChordMm: 15 });
    setView('3d');
  });

  $('#empty-example').addEventListener('click', () => $('#fold-example').click());

  const segment = (id: string, onPick: (v: string) => void) => {
    for (const b of document.querySelectorAll<HTMLButtonElement>(`#${id} button`)) {
      b.addEventListener('click', () => {
        document.querySelectorAll(`#${id} button`).forEach((x) => x.classList.toggle('on', x === b));
        onPick(b.dataset.v!);
      });
    }
  };
  let valley = true, flapOnly = false;
  segment('fold-type', (v) => { valley = v === 'valley'; editor.setOptions({ valley, flapOnly }); });
  segment('fold-layers', (v) => { flapOnly = v === 'flap'; editor.setOptions({ valley, flapOnly }); });
  segment('fold-view', (v) => setView(v as 'flat' | '3d'));

  $('#fold-flip').addEventListener('click', () => { redo = []; update({ ...design, steps: [...design.steps, { kind: 'flip' }] }); });
  $('#fold-undo').addEventListener('click', undo);
  $('#fold-redo').addEventListener('click', () => {
    const r = redo.pop();
    if (!r) return;
    const i = design.steps.length;
    update({ ...design, steps: [...design.steps, r.step], angles: r.angle === undefined ? design.angles : { ...design.angles, [i]: r.angle } });
  });
  function undo() {
    if (!design.steps.length) return;
    const i = design.steps.length - 1;
    redo.push({ step: design.steps[i], angle: design.angles[i] });
    const angles = { ...design.angles };
    delete angles[i];
    update({ ...design, steps: design.steps.slice(0, i), angles });
  }
  window.addEventListener('keydown', (e) => {
    if (!active) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) $('#fold-redo').click(); else undo();
    }
  });

  $('#shape-turn').addEventListener('click', () => { update({ ...design, turnAround: !design.turnAround }); setView('3d'); });
  $('#shape-flip').addEventListener('click', () => { update({ ...design, upsideDown: !design.upsideDown }); setView('3d'); });
  $('#fold-fly').addEventListener('click', () => opts.onFly());

  const slider = (label: string, value: number, min: number, max: number, unit: string, hint: string, onInput: (v: number) => void) => {
    const wrap = document.createElement('div');
    wrap.className = 'ctl';
    wrap.innerHTML = `<div class="ctl-head"><label title="${hint}">${label}</label><output>${value} ${unit}</output></div>
      <input type="range" min="${min}" max="${max}" step="1" value="${value}" />`;
    const input = wrap.querySelector('input')!;
    const out = wrap.querySelector('output')!;
    input.addEventListener('input', () => {
      out.textContent = `${input.value} ${unit}`;
      onInput(Number(input.value));
    });
    return wrap;
  };

  function renderPanel() {
    paperSel.value = design.paper;
    for (const [id, on] of [['#shape-turn', design.turnAround], ['#shape-flip', design.upsideDown]] as const) {
      $(id).classList.toggle('on', on);
      $(id).setAttribute('aria-pressed', String(on));
    }
    $<HTMLButtonElement>('#fold-undo').disabled = design.steps.length === 0;
    $<HTMLButtonElement>('#fold-redo').disabled = redo.length === 0;
    $('#fold-steps').innerHTML = design.steps.length
      ? design.steps.map((s) => `<li>${describeStep(s)}</li>`).join('')
      : '<li class="empty">No folds yet</li>';

    const folds = built.shaped.folds.filter((f) => f.openable);
    const locked = built.shaped.folds.filter((f) => !f.openable).map((f) => f.step + 1);
    const box = $('#shape-folds');
    box.replaceChildren();
    for (const f of folds) {
      const angle = design.angles[f.step] ?? 180;
      box.append(slider(`Fold ${f.step + 1} angle`, angle, 0, 180, '°',
        '180° = folded flat, 90° = square, 0° = opened out flat',
        (v) => { update({ ...design, angles: { ...design.angles, [f.step]: v } }, false); setView('3d'); }));
    }
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = folds.length
      ? `Open the wing folds to about 90° to spread the wings.${locked.length ? ` Folds ${locked.join(', ')} are locked inside later folds.` : ''}`
      : 'Folds you can open will appear here.';
    box.append(note);

    const sliders = $('#shape-sliders');
    sliders.replaceChildren(
      slider('Elevator bend', design.elevatorDeg, -10, 25, '°', 'Bend the rear strip of the wings up (+) or down (−)',
        (v) => { update({ ...design, elevatorDeg: v }, false); setView('3d'); }),
      slider('Elevator strip width', design.elevatorChordMm, 5, 30, 'mm', 'How much of the rear edge is bent',
        (v) => { update({ ...design, elevatorChordMm: v }, false); setView('3d'); }),
    );
  }

  // ---------------------------------------------------------------- state

  let statsTimer = 0;
  function update(next: DesignSpec, rerenderPanel = true) {
    design = next;
    built = buildDesign(design);
    editor.setState(built.flat, design.steps.length);
    const shape = built.shaped.shape;
    preview.setShape(shape.facets, computeMassProperties(shape).cg);
    if (rerenderPanel) renderPanel();
    $('#fold-empty').hidden = view !== 'flat' || design.steps.length > 0;
    opts.onChange(design);
    clearTimeout(statsTimer);
    statsTimer = window.setTimeout(updateStats, 60);
  }

  function updateStats() {
    const el = $('#shape-stats');
    try {
      const plane = buildPlane(built.shaped.shape);
      const g = analyzeGlide(plane, makeEnvironment());
      const mass = `${(plane.mass.mass * 1000).toFixed(2)} g`;
      el.textContent = g.trimmed && !g.deepStall
        ? `${mass} · glide ratio ${g.glideRatio.toFixed(1)} : 1 at ${g.speed.toFixed(1)} m/s · static margin ${(g.staticMargin * 100).toFixed(0)} %`
        : `${mass} · ${g.note ?? 'no steady glide'}`;
      el.classList.toggle('warn', !g.trimmed || g.deepStall || g.glideAngleDeg > 40);
    } catch (err) {
      el.textContent = `Cannot analyse this shape yet (${String(err)})`;
    }
  }

  function setView(v: 'flat' | '3d') {
    view = v;
    document.querySelectorAll('#fold-view button').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.v === v));
    $('#fold-svg').hidden = v !== 'flat';
    $('#fold-empty').hidden = v !== 'flat' || design.steps.length > 0;
    showHint();
    preview.setActive(active && v === '3d');
  }

  update(design);
  setView('flat');

  return {
    design: () => design,
    setActive(on: boolean) {
      active = on;
      preview.setActive(on && view === '3d');
    },
    render() {
      if (view === '3d') preview.render();
    },
  };
}
