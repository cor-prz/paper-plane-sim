# Checking the model against real throws

The simulator's paper corrections (flow separation at sharp edges, vortex lift, stall, surface
drag) come from wind-tunnel studies of flat plates, not from paper planes. This page explains how to
film real throws, compare them with the model, and calibrate those corrections. Everything happens
in the **Validate** tab, and the videos never leave your computer.

## What you need

- A4 paper (80 g/m²), folded into the planes you want to test (see below).
- A phone on a tripod, or propped on a shelf or a stack of books.
- A tape measure (3 m or longer) on the floor, or two pieces of tape a measured distance apart.
- A room with still air: a hallway, a gym or a living room. Close the windows and turn off fans.

## Which planes to throw

Set each plane up in the app to match the one you fold: the wing angle (dihedral), the elevator bend
and any paper clip. Then save it in the Compare tab with a clear name. In the Validate tab, pick the
saved plane as **Plane thrown** for each of its throws.

The model makes clear predictions that real throws can confirm or refute
([physics-model.md](physics-model.md), last section). A good first set of planes:

| Plane | Set up as | Tests |
|---|---|---|
| Classic dart | 10° wings, 5° elevator | Glide ratio about 4 (prediction 3); the main calibration plane |
| Classic dart, Y-shape | 30° wings, 5° elevator | Whether more dihedral steadies the flight (prediction 2) |
| Classic dart + paper clip | 10° wings, nose clip | A different weight and balance, at the same shape |
| Flat rectangle wing | fold the nose down twice, fold in half, open flat | Whether it tumbles (prediction 5) |

Measure the real wing angle with a protractor, or from a photo taken from behind the plane.
A plane set up with 10° when its wings really sit at 25° will not match, whatever the model.

## Filming

1. **Camera to the side**, square on to the flight line, 4 to 8 m away and about 1 m up, in
   landscape. The further away, the less the plane's distance from the camera changes its size.
   Zoom in so the whole flight, from the hand to the landing, fills the picture.
2. **Lay the tape measure on the floor under the flight line**, in view. In the app you will click
   two of its marks (for example 0 and 5 m): that sets the scale, the floor level and which way is
   level. The marks must lie under the flight, not nearer or further from the camera.
3. **Use the highest frame rate** the phone offers: 60 fps, or slow motion at 120 or 240 fps. Lock
   the exposure and focus (on an iPhone, press and hold on the screen) so the picture does not
   change mid-flight.
4. **Plain background** behind the flight: a wall, not a window. The auto-tracker finds the plane
   by what changes from frame to frame.
5. **Throw across the picture**, straight along the tape and level with it. Throws at different
   speeds (gentle, normal, hard) and directions (level, upward) help the calibration tell the
   corrections apart. Throw each plane 5 to 10 times.
6. **Note what each throw did**: flew straight, turned, rolled over, looped, or dived. Also note
   where it landed, measured with the tape, if you like.

A throw that turns toward or away from the camera looks shorter than it was. Keep it in the list,
because how often each plane turns is worth knowing. The app leaves it out of the calibration once
you mark it as *Turned* or *Rolled*.

## In the app

1. **Validate → Add a throw video**, then choose the clip. The app reads the frame rate. For a
   slow-motion clip, enter the rate it was filmed at under *filmed at* (240 fps, say). Do this
   especially if the video plays at 30 fps.
2. **Mark the tape**: click two marks on the tape and enter the distance between them. The dashed
   line should run along the floor. Drag a mark to adjust it. Later throws filmed with the same
   camera reuse these marks.
3. **Track the plane**: step to the first frame where the plane has left the hand (arrow keys move
   one frame, Shift + arrow ten). Click the middle of the plane, then click it again in the next
   frame. **Auto-track** then follows it to the floor. Check the white dots, and click to fix any
   that went astray. *Another throw in this video* adds the next throw from the same clip.
4. **Model vs video** draws the model's flight over the tracked points. The model is thrown the way
   the first 0.3 s of the video show (speed and direction), then flies on its own. Its landing
   point is a real prediction.
5. **Calibrate** once a few throws are tracked: ten or more, of at least two planes. Tick *Fly
   every tab with the calibrated model* to use the result in the Fly and Compare tabs.
6. **Save to a file** keeps the throws and the calibration (not the videos). Load the file on
   another computer, or share it. `npm run calibrate -- file.json` runs the same calibration from
   the command line.

## How the comparison works

- **From pixels to metres.** The two tape marks set the pixels per metre, the floor line and the
  level. Each frame is numbered and timed from the frame rate. For slow motion, each video frame
  lasts 1/(filmed-at rate) of real time.
- **Auto-tracking.** The camera does not move, so the scene without the plane is the median of
  seven frames spread across the clip. In each frame the plane is the blob that differs from that
  background near where the last points say it will be. Its position is the midpoint between its
  two ends along its long axis. That point does not shift when part of the plane blends into the
  background, and it lies within about a centimetre of the centre of gravity for a dart. On a test
  clip rendered from the model, with a tilted camera, image noise and compression, it tracked the
  centre of gravity to about 1 cm.
- **The throw itself is fitted.** Speed, direction and nose tilt at release can't be read well from
  a few frames, so they are fitted for every throw. Nose tilt is hard to see in a track, because the
  plane swings to its balance angle within a tenth of a second. It is held near 0 (±5°) unless the
  track clearly says otherwise.
- **The corrections are fitted to all throws at once** by least squares (Levenberg–Marquardt). Each
  tracked point counts, at the time it was filmed, so a speed error counts as much as a path error.
  Each correction starts at its published value with a stated uncertainty (a prior), so the
  throws only move it as far as they can justify.

| Correction | Published value | Prior uncertainty | What it changes |
|---|---|---|---|
| Surface drag | 1× smooth laminar friction | a factor of 2 | Drag at any angle: how far it glides |
| Vortex lift | 1× Polhamus | ±0.35 | Lift of swept edges: glide speed and balance angle |
| Stall angle | 20° | ±5° | Steep throws, loops, stalls |
| Edge suction (off by default) | 0 | ±0.35 | Drag that grows with lift; trades off against surface drag |

- **What the result means.** For each correction the Calibration view shows a likely range (one
  standard deviation, about two chances in three). The range is widened when the model can't fit the
  throws as closely as the tracking allows. *Set by the throws?* compares that range with the prior:
  "hardly" means the throws say little, and the value is still close to the published one.
- **A fair test.** Untick a few throws before calibrating. They show up as *not used* in the
  Calibration view, and how close the calibrated model gets to them is an honest measure of what it
  can predict.

## Known limits

- The camera sees the flight from one side only. Sideways drift and turns are not measured, apart
  from what you note about each throw.
- The model plane is rigid. Real paper flexes, and wings spread or fold in flight; that shows up as
  model error, not as a correction.
- The model's elevator and wing angles are exactly what you set. Real folds are rarely that exact,
  so measure them.
- Ground effect in the last few centimetres, and the hand's push in the first frames, are not
  modelled. Start tracking after the plane has left the hand.
