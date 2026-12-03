/**
 * Validation of the aerodynamic core against classical theory.
 * The "potential" model (plain vortex lattice) must reproduce known lift slopes; the "paper"
 * model is then built on top of it.
 */
import { describe, expect, it } from 'vitest';
import { makeFacet } from '../src/geometry/shape';
import { DEFAULT_LATTICE, LatticeOptions, buildLattice } from '../src/physics/aero/lattice';
import { solveVlm } from '../src/physics/aero/vlm';
import { DEFAULT_AERO, evaluateAero, makeAeroModel } from '../src/physics/aero/forces';
import { standardAir } from '../src/physics/atmosphere';
import { makeDart } from '../src/designs/dart';
import { buildPlane } from '../src/physics/plane';
import { Vec3 } from '../src/math/vec';

const air = standardAir(0, 20);

function liftSlope(vertices: Vec3[], area: number, opts: Partial<LatticeOptions> = {}) {
  const L = buildLattice([makeFacet(vertices)], [0, 0, 0], { ...DEFAULT_LATTICE, ...opts });
  const model = makeAeroModel(L, solveVlm(L), { ...DEFAULT_AERO, model: 'potential' });
  const a = 0.02, V = 10;
  const { force } = evaluateAero(model, [V * Math.cos(a), -V * Math.sin(a), 0], [0, 0, 0], air);
  const lift = force[0] * Math.sin(a) + force[1] * Math.cos(a);
  return lift / (0.5 * air.rho * V * V * area) / a;
}

const rect = (AR: number, c = 0.1): Vec3[] => {
  const b = AR * c;
  return [[0, 0, -b / 2], [0, 0, b / 2], [c, 0, b / 2], [c, 0, -b / 2]];
};
const fine = (b: number, c: number): Partial<LatticeOptions> => ({ stripWidth: b / 40, chordPanelLength: c / 16, maxChordPanels: 16 });

describe('vortex lattice vs theory', () => {
  it.each([1, 2, 4, 8])('rectangular wing AR %d: lift slope within 6%% of Helmbold', (AR) => {
    const helmbold = (2 * Math.PI * AR) / (2 + Math.sqrt(AR * AR + 4));
    const cla = liftSlope(rect(AR), AR * 0.1 * 0.1, fine(AR * 0.1, 0.1));
    expect(Math.abs(cla / helmbold - 1)).toBeLessThan(0.06);
  });

  it('slender delta (AR 0.5): lift slope within 5% of slender-wing theory (pi AR / 2)', () => {
    const c = 0.2, b = 0.05; // AR = 2b/c = 0.5
    const cla = liftSlope([[0, 0, -b / 2], [0, 0, b / 2], [c, 0, 0]], (b * c) / 2, fine(b, c));
    expect(Math.abs(cla / (Math.PI * 0.25) - 1)).toBeLessThan(0.05);
  });

  it('is converged: halving panel size changes the lift slope by < 2%', () => {
    const coarse = liftSlope(rect(4), 0.04, { stripWidth: 0.02, chordPanelLength: 0.0125, maxChordPanels: 8 });
    const finer = liftSlope(rect(4), 0.04, { stripWidth: 0.01, chordPanelLength: 0.00625, maxChordPanels: 16 });
    expect(Math.abs(finer / coarse - 1)).toBeLessThan(0.02);
  });
});

describe('dart aerodynamics', () => {
  const plane = buildPlane(makeDart());
  const V = 5, a = 0.1;
  const u: Vec3 = [V * Math.cos(a), -V * Math.sin(a), 0];
  const base = evaluateAero(plane.aero, u, [0, 0, 0], air);

  it('has no side force, roll or yaw in symmetric flight', () => {
    expect(Math.abs(base.force[2])).toBeLessThan(1e-9);
    expect(Math.abs(base.moment[0])).toBeLessThan(1e-9);
    expect(Math.abs(base.moment[1])).toBeLessThan(1e-9);
    expect(base.force[1]).toBeGreaterThan(0); // positive angle of attack -> lift
  });

  it('damps rotation in roll, yaw and pitch', () => {
    for (let k = 0; k < 3; k++) {
      const w: Vec3 = [0, 0, 0];
      w[k] = 1;
      const r = evaluateAero(plane.aero, u, w, air);
      expect(r.moment[k] - base.moment[k]).toBeLessThan(0);
    }
  });

  it('resists sideslip with side force and dihedral roll-back', () => {
    const r = evaluateAero(plane.aero, [u[0], u[1], 0.2], [0, 0, 0], air); // drifting right
    expect(r.force[2]).toBeLessThan(0); // pushed back left
    expect(r.moment[0]).toBeLessThan(0); // right (windward) wing rises
  });

  it('gains weathervane stability as dihedral increases', () => {
    const yawPerSideslip = (dihedralDeg: number) => {
      const p = buildPlane(makeDart({ dihedralDeg }));
      const r0 = evaluateAero(p.aero, u, [0, 0, 0], air);
      const r1 = evaluateAero(p.aero, [u[0], u[1], 0.1], [0, 0, 0], air);
      return r1.moment[1] - r0.moment[1]; // negative = nose turns into the wind
    };
    const flat = yawPerSideslip(0), y30 = yawPerSideslip(30);
    expect(y30).toBeLessThan(flat);
    expect(y30).toBeLessThan(0);
  });
});
