# Paper Plane Simulator

Fold a sheet of paper into a plane, throw it, and find out how well it really flies. The physics
is computed from the folded shape itself (weight distribution, aerodynamics, flight dynamics),
not hand-tuned per plane.

## Status

**Step 4 of 5: scenarios and comparisons.** Fold a design, throw it, and compare planes side by
side in everyday situations, across throw settings and through random gusts.

```bash
npm install
npm run dev       # the app at http://localhost:5173
npm test          # 50 validation tests
npm run report    # command-line version: fold, analyse and throw the classic dart
```

### 1 · Fold

- Drag across the sheet to draw a fold line. It snaps to corners, midpoints and edges. Hold Shift
  to snap the angle to 15° steps; the end then slides onto the nearest edge.
- Hover to preview which paper moves (dashed) and where it lands (solid), then click that side.
  Choose **Valley** or **Mountain**, and **All layers** or **Just the flap I click**. **Turn over**
  flips the paper. Undo and redo with the buttons or Ctrl/⌘ Z.
- Switch to **3D** to shape it: open each fold that can open (wings, keel), and set the elevator
  bend. The panel shows the mass, glide ratio and static margin live, and warns when the shape
  cannot glide.
- **Classic dart example** loads the eight steps of the dart, so you can step through them with
  Undo and Redo.
- **Fly it →** throws your design in the Fly tab. The URL stores the folds, so a design can be
  shared as a link.

### 2 · Fly

- Fly **My design** from the Fold tab, or the **Classic dart** with its own sliders (wing angle,
  elevator, keel depth). Change the throw or the air on the left. The plane is re-folded and re-thrown
  instantly, and the previous throw stays as a grey line for comparison.
- The stat tiles show each result and its change from the previous throw. The verdict explains
  what the plane did (steady, dives, loops, veers).
- Cameras: **Follow** (chase), **Side** (whole trajectory), **Plane** (orbit the dart in flight),
  **Free**.
- **X-ray** shows the stacked paper layers (darker = more layers), the centre of gravity (CG) and
  the neutral point (NP).
- **Gusts** add random wind changes of realistic sizes; **New gust pattern** throws again through
  different gusts. The wind is set at head height and slows near the ground.
- Keys: space plays or pauses, Enter replays. The URL stores the current setup, so any
  configuration can be shared as a link.

### 3 · Compare

- Tick up to four planes: the dart as set in the Fly tab, your design from the Fold tab, and up to
  six saved copies (**Save the dart**, **Save my design**). Saved planes stay in your browser.
- Choose a test:
  - **Everyday situations**: your throw indoors, in a light breeze (into it, with it, from the
    side), on a windy day and in the mountains. With gusts, each plane is thrown 15 times through
    the same gusts; the chart shows the median and the range of 8 throws in 10.
  - **Vary one thing**: distance or flight time as one setting changes, such as throw speed,
    direction, nose tilt, release height, headwind, crosswind or altitude.
  - **Gusty air**: 10 to 50 throws per plane through random gusts, one dot per throw. It shows how
    consistent each design is.
  - **Best throw**: a map of every throw speed and direction for one plane, marking the longest
    steady flight.
- Every chart has a table view, and a table compares the planes' mass, size, stability and glide.
- Throws run in parallel in background workers (the 128 throws of the situations test take about a
  second), and results are kept, so going back to a test is instant.

## How it works

```
fold sequence ─► folded facets ─┬─► mass, CG, inertia (exact)
                                ├─► vortex lattice (solved once) + paper corrections
                                └─► added air mass
                                           │
launch + air + wind ─► 6-DOF flight (RK4) ◄┘ ─► distance, time, glide ratio, stability
```

See [docs/physics-model.md](docs/physics-model.md) for every equation, source and assumption.

| Folder | Contents |
|---|---|
| `src/geometry/` | Paper specs, the 3D folding kernel, flat folding for the editor, and 3D shaping |
| `src/designs/` | The classic dart (parametric and as editor fold steps), and the plain-data plane spec |
| `src/physics/` | Mass properties, atmosphere, wind and gusts, aerodynamics, added mass, flight, glide analysis |
| `src/sim/` | Throw settings, comparison scenarios and the task runner shared by the app's workers and the report |
| `tests/` | Validation against analytic results |
| `src/app/` | The app: fold editor (SVG), shape preview and flight viewer (Three.js), comparison charts (SVG), worker pool; built with Vite |
| `scripts/report.ts` | Command-line report |

## Roadmap

1. ~~**Physics core**: mass, vortex lattice and paper corrections, 6-DOF flight, glide analysis~~
2. ~~**3D viewer**: Three.js scene; launch the plane and replay its trajectory with metrics~~
3. ~~**Interactive folding**: draw fold lines on the sheet, then shape wings and elevators~~
4. ~~**Scenarios and comparisons**: launch sweeps, wind and turbulence, side-by-side designs, charts~~
5. **Real-world validation**: film real throws and calibrate the paper corrections
