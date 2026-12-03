/**
 * The classic dart as an editable fold sequence for the fold editor (same folds as dart.ts,
 * but done flat on the table and then opened up, as you would with real paper).
 */
import { PaperSpec } from '../geometry/paper';
import { FoldStep, sideOf } from '../geometry/flat';
import { ShapeParams } from '../geometry/shaping';
import { Vec2, rad } from '../math/vec';

function foldTo(p: Vec2, d: Vec2, toward: Vec2, valley = true, flapAt?: Vec2): FoldStep {
  const side = sideOf(p, d, toward);
  if (side === 0) throw new Error('foldTo: `toward` lies on the fold line');
  return { kind: 'fold', p, d, side, valley, flapAt };
}

export function dartFoldSteps(paper: PaperSpec, keelDepth = 0.025): FoldStep[] {
  const W = paper.width, H = paper.height;
  const nose: Vec2 = [0, H / 2];
  const a = rad(22.5);
  const h = keelDepth;
  return [
    foldTo(nose, [-1, -1], [-W / 2, H / 2]), // 1. top-left corner to the centre line
    foldTo(nose, [1, -1], [W / 2, H / 2]), // 2. top-right corner
    foldTo(nose, [-Math.sin(a), -Math.cos(a)], [-W / 2, 0]), // 3. left edge to the centre line
    foldTo(nose, [Math.sin(a), -Math.cos(a)], [W / 2, 0]), // 4. right edge
    foldTo([0, 0], [0, 1], [-W / 2, 0]), // 5. fold in half, flaps inside
    foldTo([h, 0], [0, 1], [W / 2, 0], true, [h + 0.02, 0]), // 6. fold the top wing down
    { kind: 'flip' }, // 7. turn over
    foldTo([-h, 0], [0, 1], [-W / 2, 0], true, [-h - 0.02, 0]), // 8. fold the other wing down
  ];
}

/** Wing folds opened to horizontal (minus dihedral), centre fold kept flat. */
export function dartShape(dihedralDeg = 10, elevatorDeg = 5, elevatorChord = 0.015): ShapeParams {
  return {
    angles: { 5: 90 - dihedralDeg, 7: 90 - dihedralDeg },
    elevatorDeg,
    elevatorChord,
    turnAround: false,
    upsideDown: false,
  };
}
