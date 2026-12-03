# Paper Plane Simulator

Fold a sheet of paper into a plane, throw it, and find out how well it really flies. The physics
is computed from the folded shape itself (weight distribution, aerodynamics, flight dynamics),
not hand-tuned per plane.

## Status

**Step 1 of 5: physics core.** It runs headless and is tested against theory.

```bash
npm install
npm test          # 22 validation tests
npm run report    # fold the classic dart, analyse it, throw it in different situations
```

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
| `scripts/report.ts` | Command-line report |

## Roadmap

1. ~~**Physics core**: mass, vortex lattice and paper corrections, 6-DOF flight, glide analysis~~
2. **3D viewer**: Three.js scene; launch the plane and replay its trajectory with metrics
3. **Interactive folding**: draw fold lines on the sheet, then shape wings and elevators
4. **Scenarios and comparisons**: launch sweeps, wind and turbulence, side-by-side designs, charts
5. **Real-world validation**: film real throws and calibrate the paper corrections
