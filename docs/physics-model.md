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

### Folding in the editor (`src/geometry/flat.ts`, `src/geometry/shaping.ts`): Exact geometry, simplified rules

- **Flat folding.** Every fold made in the editor is a flat (180°) fold on the table. Each face
  keeps a 2D placement (a mirror when it lies back side up) and a stacking order. A valley fold
  lays the moving paper on top of the stack, reversed; a mountain fold tucks it underneath. Turning
  the paper over mirrors it and reverses the stack.
- **Which paper moves.** "All layers" moves everything on the chosen side of the line. "Just the
  flap I click" starts from the clicked layer and adds any piece joined to it by uncut paper, plus
  any layer lying in its path (above it for a valley fold, below for a mountain fold). Layers tucked
  inside a flap therefore travel with it, as they do in real paper.
- **Opening folds in 3D.** Each fold remembers its crease. Reopened in step order, a fold rotates
  every face it moved about that crease. A fold is **locked** when a later fold moved part of its
  paper but not all of it: opening it would tear the paper, so it stays flat. For the dart, the
  half fold and both wing folds can open; the nose folds are locked.
- **Which way it flies.** Up is the normal of the largest surface, flipped so the CG hangs below the
  wings. The nose is along the axis of least inertia, at the end that puts the CG ahead of the
  middle of the wing area. Both can be overridden ("Turn around", "Upside down").
- **Elevators.** The rear strip of each wing is bent about a hinge across the wing.
- Not modelled: curved or rolled folds, squash and reverse folds, paper springing back, slots and
  tabs that lock layers together.
- Tested: folding the dart step by step in the editor gives exactly the same mass, CG, neutral
  point, glide ratio and trim speed as the parametric dart. Reopening a fold fully gives back the
  flat sheet.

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

**Paper-specific corrections** (`forces.ts`): Unvalidated. Sources are given. Each correction can
be calibrated against real throws in the Validate tab (section 9); the published values below are
the defaults.

| Effect | Model | Source | Parameter |
|---|---|---|---|
| No leading-edge suction (sharp paper edges, flow separates) | Force kept normal to each plate | Thin flat-plate behaviour at Re ~ 10⁴–10⁵ (Pelletier & Mueller 2000; Torres & Mueller 2004) | — |
| Leading-edge vortex lift | Lost suction rotated to the normal (suction analogy) | Polhamus 1966 (NASA TN D-3767); Lamar 1974 | faded in between 30° and 60° leading-edge sweep |
| Stall | Per strip, blend to flat-plate C_N = C_N90 sin α | Hoerner, *Fluid-Dynamic Drag* | stall 20° ± 4°, C_N90 = 1.17 |
| Skin friction | Laminar Blasius C_f = 1.328/√Re on both faces | Blasius / Schlichting | surface drag factor, 1 |
| Leading-edge suction | None survives on a sharp edge | as above | edge suction, 0 (0 to 1) |

Calibration factors (published values in brackets): **surface drag** multiplies the skin friction
(1). It stands in for what smooth laminar friction leaves out: blunt and layered edges, crease
bumps, flutter. **Vortex lift** multiplies the Polhamus lift (1). **Stall angle** (20°).
**Edge suction** keeps a share of the leading-edge suction (0). Suction that survives is not
available to roll up into a vortex, so it reduces the vortex lift by the same share.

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

**Steady-glide analysis** (`analysis.ts`) finds the angle of attack where the pitch moment about
the CG is zero and nose-down for any increase (a stable balance point). It then finds the speed at
which the aerodynamic force equals the weight. If that balance point has more than half the wing in
separated flow, it is flagged as **deep stall**. The plane only balances while sinking nose-high,
and the static margin there does not describe how it behaves when thrown.

## 6. Atmosphere (`src/physics/atmosphere.ts`): Exact (standard models)

- ISA pressure versus altitude, ideal-gas density, Sutherland viscosity. Humidity is ignored
  (< 1 % effect).

## 7. Wind and gusts (`src/physics/wind.ts`)

**Mean wind: Exact (standard model).** The wind is set at head height (2 m) and follows the log law
of the surface layer, U(h) = U_ref ln(h/z0) / ln(2 m / z0), with roughness z0 = 3 cm (short grass).
It is calm at the ground and stronger above head height. A plane gliding down into a headwind
therefore loses airspeed as the wind weakens (wind gradient): 1.5 m/s of headwind costs the dart
3 % more distance than the same wind at every height would.

**Gusts: Validated statistics, unvalidated response.**

- A frozen random velocity field carried along by the mean wind (Taylor's hypothesis): 64 Fourier
  modes with random directions, each divergence-free (Kraichnan 1970). Wavenumbers are drawn from
  the von Kármán energy spectrum E(k) ∝ (ak)⁴ / (1 + (ak)²)^(17/6), with a = 1.339 L. Gusts
  therefore come in realistic sizes, including the Kolmogorov −5/3 range.
- Near the ground vertical gusts are weaker than horizontal ones: σ_w = 0.5 σ_u, from the Dryden
  low-altitude model (MIL-HDBK-1797) at about 2 m. Horizontal and vertical gusts share one length
  scale here; in reality vertical gusts near the ground are also shorter.
- Gusts shorter than 15 cm are left out. They hold 3 % of the gust energy for the default 5 m gust
  size, and 10 % for the smallest setting (1 m).
- **Short gusts are weakened by the Sears function** (Liepmann's approximation of its magnitude),
  at reduced frequency k·c/2. The aerodynamic model is quasi-steady, but a wing barely feels a gust
  shorter than a few chords. For a gust frozen in the air, the reduced frequency depends only on
  wavelength and chord, not on flight speed. The phase lag is ignored.
- **How the plane feels a gust.** The aerodynamics use the air velocity at the CG and an equivalent
  rotation of the air. That rotation is the rigid rotation that best matches how the gust's normal
  velocity varies over the plane's own vortex-lattice control points (area-weighted least squares).
  For a flat wing this reproduces Etkin's gust rates: a spanwise gradient of vertical gust acts as
  roll, a chordwise one as pitch. For a keel, a lateral gust varying along it acts as yaw. Directions
  a shape cannot sense fall back to half the curl.
- Not modelled: gust-induced added-mass forces (the Sears function already contains the
  non-circulatory part for a thin wing), and the turbulence's own decay during a 2-second flight.
- Tested: the gust strength is right for the horizontal components and half of it for the vertical,
  averaged over 400 gust patterns. The integral length scale is within 2 % of the one asked for. The
  analytic velocity gradient matches finite differences. A turning airflow is felt as exactly that
  rotation. The same seed gives the same flight.

## 8. Comparisons (`src/sim/`)

- Comparisons use a 2 ms time step instead of 1 ms: distances agree within 0.2 % (tested), at half
  the cost.
- With gusts, every plane flies through the same gust patterns (common random numbers), so a
  difference between planes is not luck of the draw.
- "Flipped over" means the plane's up axis pointed below the horizon at some point after release:
  a loop, a tumble or a roll past vertical.

## 9. Validation against real throws (`src/validation/`)

The method is described for users in [validation.md](validation.md). In brief:

- **Measurement.** Throws are filmed square on from the side. Two marks on a tape measure on the
  floor give the scale, the floor line and the level. Time comes from the frame rate (the capture
  rate for slow motion). The tracked point is the midpoint between the plane's two ends along its
  long axis, which stays within about 1 cm of a dart's CG. Tested on clips rendered from the
  model, with a 1.5° camera tilt, pixel noise and VP8 compression: 1.2 cm mean distance from the
  true CG, 2 cm at most.
- **Comparison.** Model and video are compared at the same instants, so speed errors count as much
  as path errors. The model flies through the floor while fitting (no ground stop), which keeps
  every residual smooth in every parameter.
- **The throw.** Speed, direction and nose tilt at release are fitted for every throw
  (Levenberg–Marquardt, finite differences). Nose tilt has a prior of 0 ± 5°. A track hardly
  constrains it, because the plane swings to trim within about 0.1 s, and a tilt then looks like
  a slightly different throw direction. The *prediction* of a throw uses only its first 0.3 s.
- **Calibration.** The corrections and every throw's launch are fitted together. Each correction
  has a Gaussian prior on its published value (in log space for the surface drag factor).
  Residuals are weighted as if each throw were tracked at 30 Hz with 2 cm error. The reported
  uncertainty is the inverse Fisher information. Its data part is scaled by the reduced chi-square
  (when above 1), so model error widens the ranges rather than hiding.
- **Tested** (`tests/validation.test.ts`): two throws generated with 1.8× surface drag and tracked
  with 1 cm noise recover 1.8 ± 0.05. Path error falls to the noise level, and predicted landings
  fall within 25 cm.
- **Tested end to end in the browser.** Four videos were rendered from the model with 1.8× surface
  drag and 0.8× vortex lift: three darts and one with a nose clip, a 1.5° camera tilt, pixel noise
  and VP8 compression. Auto-tracked, they stayed 1.1 cm from the true CG on average. Calibrating
  surface drag, vortex lift and stall angle on them took 10 s and gave 1.81× (1.79–1.84), 0.71×
  (0.63–0.78) and 20.4° (20.0–20.8). Vortex lift lands 1.3 standard deviations below its true
  value. It is correlated with surface drag (0.84) and picks up the tracking's small offset from
  the CG. The typical miss falls from 11.3 cm to 0.6 cm. Landings predicted from each throw's first
  0.3 s go from 0.4–1.3 m too long to within 1 cm.

## What the model currently predicts (to check against real throws)

1. **A perfectly flat dart dives.** With the CG ahead of the neutral point and no camber, it trims
   at zero lift. It needs a few degrees of up-elevator, as folders know.
2. **The classic dart has weak weathervane (directional) stability.** On a slender keel, the
   sideways air load concentrates at the front, where the keel deepens (slender-wing theory). That
   puts it ahead of the CG. Dihedral counteracts this, and around 30° the side-to-side swinging
   dies out instead of growing. **Validate this first.**
3. **Glide ratio about 4 at about 4.7 m/s** for the default dart. Adding a nose clip trades glide
   ratio for stability and speed.
4. **Gusts cost distance, and dihedral buys consistency.** Through light gusts (0.3 m/s) the
   default dart's median distance drops about 12 %. Each disturbance pulls it off its best glide, and
   its weak lateral stability lets it bank and turn. With 30° of dihedral the loss is about 6 %, and
   the spread between short and long throws shrinks by a fifth. In a light crosswind with gusts most
   throws of either dart end up flipped. That follows from prediction 2 and is the first thing to
   check in step 5.
5. **A plain rectangular wing tumbles.** Fold the nose down twice, fold in half, open flat wings:
   the CG still sits near 40 % of the chord, behind the quarter-chord. The plane is unstable in
   normal flight, balances only in deep stall (about 23°), and flips over when thrown. A swept
   leading edge or much more paper in the nose should fix it.
