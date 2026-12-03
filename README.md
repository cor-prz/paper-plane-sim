# Paper Plane Simulator

Fold a sheet of paper into a plane, throw it, and find out how well it really flies. The physics
is computed from the folded shape itself (weight distribution, aerodynamics, flight dynamics),
not hand-tuned per plane.

## Status

**Step 2 of 5: 3D viewer.** The physics core (step 1) is tested against theory.

```bash
npm install
npm run dev       # 3D viewer at http://localhost:5173
npm test          # 22 validation tests
npm run report    # command-line version: fold, analyse and throw the classic dart
```

### The viewer

- Change the fold, the throw or the air on the left. The plane is re-folded and re-thrown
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
| `src/geometry/` | Paper specs, the folding kernel, and the folded-shape format |
| `src/designs/` | Fold sequences (the classic dart so far) |
| `src/physics/` | Mass properties, atmosphere, aerodynamics, added mass, flight, glide analysis |
| `tests/` | Validation against analytic results |
| `src/app/` | The 3D viewer (Three.js + Vite) |
| `scripts/report.ts` | Command-line report |

## Roadmap

1. ~~**Physics core**: mass, vortex lattice and paper corrections, 6-DOF flight, glide analysis~~
2. ~~**3D viewer**: Three.js scene; launch the plane and replay its trajectory with metrics~~
3. **Interactive folding**: draw fold lines on the sheet, then shape wings and elevators
4. **Scenarios and comparisons**: launch sweeps, wind and turbulence, side-by-side designs, charts
5. **Real-world validation**: film real throws and calibrate the paper corrections
