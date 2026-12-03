# Paper Plane Simulator

Fold a sheet of paper into a plane, throw it, and find out how well it really flies. The physics
is computed from the folded shape itself (weight distribution, aerodynamics, flight dynamics),
not hand-tuned per plane.

## Status

**Step 3 of 5: interactive folding.** The physics core (step 1) is tested against theory, and the
3D viewer (step 2) throws any design.

```bash
npm install
npm run dev       # the app at http://localhost:5173
npm test          # 32 validation tests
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
- Keys: space plays or pauses, Enter replays. The URL stores the current setup, so any
  configuration can be shared as a link.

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
| `src/designs/` | The classic dart, as a parametric model and as editor fold steps |
| `src/physics/` | Mass properties, atmosphere, aerodynamics, added mass, flight, glide analysis |
| `tests/` | Validation against analytic results |
| `src/app/` | The app: fold editor (SVG), shape preview and flight viewer (Three.js), with Vite |
| `scripts/report.ts` | Command-line report |

## Roadmap

1. ~~**Physics core**: mass, vortex lattice and paper corrections, 6-DOF flight, glide analysis~~
2. ~~**3D viewer**: Three.js scene; launch the plane and replay its trajectory with metrics~~
3. ~~**Interactive folding**: draw fold lines on the sheet, then shape wings and elevators~~
4. **Scenarios and comparisons**: launch sweeps, wind and turbulence, side-by-side designs, charts
5. **Real-world validation**: film real throws and calibrate the paper corrections
