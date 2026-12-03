# Physics model

Every number the simulator produces comes from the folded geometry and published physical models.
Nothing is tuned per plane. This page lists each modelling choice, where it comes from, and how far
it has been checked.

Status key: **Exact**: follows directly from geometry or first principles. **Validated**: checked
against theory in `tests/`. **Unvalidated**: from the literature, not yet checked against real
paper-plane throws.

## Conventions

- World axes: X downrange, Y up, Z right. Body axes: x to the nose, y up, z right wing.
- SI units throughout. Attitude is a quaternion (body to world).

## 1. Folding (`src/geometry/fold.ts`): Exact

- The sheet is a set of convex faces, each one paper layer thick. Each face has its own rigid
  transform from paper coordinates to 3D.
- A fold cuts every selected face along a plane through the fold line and rigidly rotates the pieces
  on one side. 180° is a flat fold; smaller angles open wings and bend elevators.
- Stacked layers are coincident faces, so layer counts are never estimated.
- Tested: paper area is conserved through the whole dart sequence, and folding twice about the same
  line returns the original sheet.

## 2. Mass properties (`src/physics/mass.ts`): Exact

- mass = area × layers × grammage (A4 at 80 g/m² = 4.99 g).
- The CG and inertia tensor come from exact triangle second moments, with the parallel-axis theorem.
  Point masses (clips) are added exactly.
- Paper thickness (0.1 mm) is ignored for inertia.

## 3. Aerodynamics (`src/physics/aero/`)

**Surfaces.** Coplanar facets (within 0.5° and 1.5 mm) merge into one thin plate. The plate is cut
into spanwise strips that follow the exact paper outline, then into chordwise panels.

**Vortex Lattice Method** (Katz & Plotkin, *Low-Speed Aerodynamics*, ch. 12): **Validated**

- Each panel has a horseshoe vortex: bound segment at 1/4 chord, control point at 3/4 chord, and
  trailing legs along −x.
- Kutta–Joukowski force on every bound segment, using the full local velocity (including rotation
  and induced flow).
- The system is linear in the six motion variables (u, v, w, p, q, r). It is solved once per plane,
  so each evaluation during flight costs O(panels). Damping in pitch, roll and yaw comes out
  automatically.
- Checked against theory:
  - Rectangular wings, AR 1–8: lift slope within 6 % of Helmbold's formula.
  - Slender delta, AR 0.5: within 5 % of slender-wing theory (πAR/2).
  - Halving the panel size changes results by less than 2 %.

**Paper-specific corrections** (`forces.ts`): Unvalidated. Sources are given; each correction needs
calibrating against real throws.

| Effect | Model | Source | Parameter |
|---|---|---|---|
| No leading-edge suction (sharp paper edges, flow separates) | Force kept normal to each plate | Thin flat-plate behaviour at Re ~ 10⁴–10⁵ (Pelletier & Mueller 2000; Torres & Mueller 2004) | — |
| Leading-edge vortex lift | Lost suction rotated to the normal (suction analogy) | Polhamus 1966 (NASA TN D-3767); Lamar 1974 | faded in between 30° and 60° leading-edge sweep |
| Stall | Per strip, blend to flat-plate C_N = C_N90 sin α | Hoerner, *Fluid-Dynamic Drag* | stall 20° ± 4°, C_N90 = 1.17 |
| Skin friction | Laminar Blasius C_f = 1.328/√Re on both faces | Blasius / Schlichting | — |

**Not modelled yet:** unsteady wake lag (Theodorsen/Wagner), paper flex, drag from blunt edges and
crease bumps, ground effect, turbulence.

## 4. Added mass (`src/physics/addedMass.ts`)

- When the plane accelerates, it must also accelerate nearby air: about 1 g for a 5 g dart.
- Strip theory: ρπ(w/2)² per unit length across each surface's long axis, multiplied by 1/E(e).
  E(e) is the elliptic-integral correction that is exact for elliptic plates, giving 2/π for a disc
  and 1 for a slender plate.
- The result is assembled into a full 6×6 matrix about the CG. Only the acceleration terms are
  included, because the VLM already supplies the steady circulatory loads.
- Status: **Exact for an elliptic plate in isolation.** Interference between surfaces is ignored.

## 5. Flight (`src/physics/flight.ts`): Validated

- Rigid body free to move and rotate in all directions. The rigid-body mass plus the added air mass
  form a constant 6×6 matrix in body axes, inverted once per flight.
- Classic RK4 with a fixed 1 ms step. Changing the step from 2 ms to 0.5 ms changes the distance
  by less than 0.5 %.
- With air removed, the flight matches the analytic projectile.
- Touchdown is detected when any vertex of the plane reaches the ground.

## 6. Atmosphere (`src/physics/atmosphere.ts`): Exact (standard models)

- ISA pressure versus altitude, ideal-gas density, Sutherland viscosity. Humidity is ignored
  (< 1 % effect).
- Wind is constant and uniform for now.

## What the model currently predicts (to check against real throws)

1. **A perfectly flat dart dives.** With the CG ahead of the neutral point and no camber, it trims
   at zero lift. It needs a few degrees of up-elevator, as folders know.
2. **The classic dart has weak weathervane (directional) stability.** On a slender keel, the
   sideways air load concentrates at the front, where the keel deepens (slender-wing theory). That
   puts it ahead of the CG. Dihedral counteracts this, and around 30° the side-to-side swinging
   dies out instead of growing. **Validate this first.**
3. **Glide ratio about 4 at about 4.7 m/s** for the default dart. Adding a nose clip trades glide
   ratio for stability and speed.
