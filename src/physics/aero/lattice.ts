/**
 * Turns folded facets into aerodynamic surfaces and a vortex lattice.
 *
 * 1. Facets lying in the same plane (within a fraction of a millimetre) are merged into one
 *    aerodynamic surface: 8 stacked layers of paper are aerodynamically one thin plate.
 * 2. Each surface is cut into spanwise strips. In each strip the region covered by paper is found
 *    exactly from the facet polygons, so swept or curved leading edges are followed, not rasterised.
 * 3. Each strip is divided chordwise into panels, each carrying a horseshoe vortex: bound segment
 *    at the panel's 1/4 chord, control point at its 3/4 chord (standard VLM layout).
 *
 * All positions are relative to the centre of gravity, in body axes.
 */
import { Facet } from '../../geometry/shape';
import { Vec2, Vec3, add, clamp, cross, dot, norm, normalize, rad, scale, sub } from '../../math/vec';

export interface LatticeOptions {
  /** Target spanwise strip width (m). */
  stripWidth: number;
  /** Target chordwise panel length (m). */
  chordPanelLength: number;
  minChordPanels: number;
  maxChordPanels: number;
  /** Facets whose planes differ by less than this are merged (rad). */
  planeAngleTol: number;
  /** ... and whose planes are closer than this (m). Covers paper thickness. */
  planeOffsetTol: number;
}

export const DEFAULT_LATTICE: LatticeOptions = {
  stripWidth: 0.008,
  chordPanelLength: 0.02,
  minChordPanels: 2,
  maxChordPanels: 12,
  planeAngleTol: rad(0.5),
  planeOffsetTol: 0.0015,
};

export interface Surface {
  normal: Vec3; // unit
  chordDir: Vec3; // unit, in plane, toward the nose
  spanDir: Vec3; // unit, in plane, normal x chordDir
  offset: number; // plane: dot(normal, X) = offset (design frame)
  /** Facet polygons projected to (chord, span) coordinates. */
  polys: Vec2[][];
  area: number;
  stripStart: number;
  stripEnd: number;
}

export interface Strip {
  surface: number;
  panelStart: number;
  panelEnd: number;
  chord: number;
  area: number;
  centroid: Vec3;
  normal: Vec3;
  chordDir: Vec3;
  /** Leading-edge sweep angle of this strip (rad). */
  sweep: number;
}

export interface Lattice {
  n: number;
  A: Float64Array; // bound vortex start, 3n
  B: Float64Array; // bound vortex end, 3n
  mid: Float64Array; // bound vortex midpoint, 3n
  ctrl: Float64Array; // control point, 3n
  normal: Float64Array; // 3n
  area: Float64Array; // n
  strips: Strip[];
  surfaces: Surface[];
  /** Planform area projected on the horizontal (x-z) plane (m^2). */
  refArea: number;
  /** Tip-to-tip span (m). */
  refSpan: number;
  /** refArea / refSpan (m). */
  refChord: number;
  /** Map a surface's (chord, span) point to body coordinates relative to the CG. */
  toBody: (surface: Surface, c: number, s: number) => Vec3;
}

/** Intervals along one axis where the line {other axis = value} crosses the convex polygons. */
export function intervalsAt(polys: Vec2[][], value: number, fixedAxis: 0 | 1): [number, number][] {
  const along = fixedAxis === 1 ? 0 : 1;
  const raw: [number, number][] = [];
  for (const poly of polys) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const dp = p[fixedAxis] - value;
      const dq = q[fixedAxis] - value;
      if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
        const x = p[along] + (q[along] - p[along]) * (dp / (dp - dq));
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    }
    if (hi > lo) raw.push([lo, hi]);
  }
  raw.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const iv of raw) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + 1e-5) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  return merged;
}

function groupFacets(facets: Facet[], opt: LatticeOptions) {
  const groups: { normal: Vec3; offset: number; facets: Facet[] }[] = [];
  const cosTol = Math.cos(opt.planeAngleTol);
  for (const f of facets) {
    const n = f.normal;
    const d = dot(n, f.vertices[0]);
    const g = groups.find((g) => {
      const c = dot(g.normal, n);
      return Math.abs(c) > cosTol && Math.abs(g.offset - Math.sign(c) * d) < opt.planeOffsetTol;
    });
    if (g) g.facets.push(f);
    else {
      // Canonical orientation: normal points up, else right, else forward.
      const flip = Math.abs(n[1]) > 1e-6 ? n[1] < 0 : Math.abs(n[2]) > 1e-6 ? n[2] < 0 : n[0] < 0;
      groups.push({ normal: flip ? scale(n, -1) : n, offset: flip ? -d : d, facets: [f] });
    }
  }
  return groups;
}

export function buildLattice(facets: Facet[], cg: Vec3, opt: LatticeOptions = DEFAULT_LATTICE): Lattice {
  const groups = groupFacets(facets, opt);
  const surfaces: Surface[] = [];
  const strips: Strip[] = [];
  const A: number[] = [], B: number[] = [], mid: number[] = [], ctrl: number[] = [], nrm: number[] = [], area: number[] = [];

  const toBody = (sf: Surface, c: number, s: number): Vec3 =>
    sub(add(add(scale(sf.chordDir, c), scale(sf.spanDir, s)), scale(sf.normal, sf.offset)), cg);

  for (const g of groups) {
    const n = g.normal;
    let c = sub([1, 0, 0], scale(n, n[0]));
    if (norm(c) < 1e-6) c = sub([0, 1, 0], scale(n, n[1])); // surface facing forward: rare
    c = normalize(c);
    const s = cross(n, c);
    const polys = g.facets.map((f) => f.vertices.map((v): Vec2 => [dot(v, c), dot(v, s)]));
    const sf: Surface = { normal: n, chordDir: c, spanDir: s, offset: g.offset, polys, area: 0, stripStart: strips.length, stripEnd: 0 };

    let smin = Infinity, smax = -Infinity;
    for (const p of polys) for (const v of p) { smin = Math.min(smin, v[1]); smax = Math.max(smax, v[1]); }
    const nStrips = Math.max(1, Math.round((smax - smin) / opt.stripWidth));
    const ds = (smax - smin) / nStrips;
    const inset = ds * 1e-3;

    for (let k = 0; k < nStrips; k++) {
      const s0 = smin + k * ds;
      const s1 = s0 + ds;
      const midIv = intervalsAt(polys, (s0 + s1) / 2, 1);
      const iv0 = intervalsAt(polys, s0 + inset, 1);
      const iv1 = intervalsAt(polys, s1 - inset, 1);
      const match = (ivs: [number, number][], m: [number, number]) => {
        let best = m, bestOverlap = 0;
        for (const iv of ivs) {
          const o = Math.min(iv[1], m[1]) - Math.max(iv[0], m[0]);
          if (o > bestOverlap) { bestOverlap = o; best = iv; }
        }
        return best;
      };
      for (const m of midIv) {
        const e0 = match(iv0, m);
        const e1 = match(iv1, m);
        const ch0 = e0[1] - e0[0];
        const ch1 = e1[1] - e1[0];
        const chord = (ch0 + ch1) / 2;
        if (chord < 1e-4) continue;
        const nc = clamp(Math.round((m[1] - m[0]) / opt.chordPanelLength), opt.minChordPanels, opt.maxChordPanels);
        const p0 = (f: number) => toBody(sf, e0[1] - f * ch0, s0); // f = 0 at leading edge
        const p1 = (f: number) => toBody(sf, e1[1] - f * ch1, s1);
        const panelStart = area.length;
        for (let j = 0; j < nc; j++) {
          const fb = (j + 0.25) / nc;
          const fc = (j + 0.75) / nc;
          const a = p0(fb), b = p1(fb);
          const cp = scale(add(p0(fc), p1(fc)), 0.5);
          A.push(...a); B.push(...b); mid.push(...scale(add(a, b), 0.5)); ctrl.push(...cp); nrm.push(...n);
          area.push((chord / nc) * ds);
        }
        const le0 = toBody(sf, e0[1], s0), le1 = toBody(sf, e1[1], s1);
        const te0 = toBody(sf, e0[0], s0), te1 = toBody(sf, e1[0], s1);
        strips.push({
          surface: surfaces.length,
          panelStart,
          panelEnd: area.length,
          chord,
          area: chord * ds,
          centroid: scale(add(add(le0, le1), add(te0, te1)), 0.25),
          normal: n,
          chordDir: c,
          sweep: Math.atan2(Math.abs(e1[1] - e0[1]), ds),
        });
        sf.area += chord * ds;
      }
    }
    sf.stripEnd = strips.length;
    surfaces.push(sf);
  }

  let refArea = 0;
  for (const st of strips) refArea += st.area * Math.abs(st.normal[1]);
  let zmin = Infinity, zmax = -Infinity;
  for (const f of facets) for (const v of f.vertices) { zmin = Math.min(zmin, v[2]); zmax = Math.max(zmax, v[2]); }
  const refSpan = zmax - zmin;

  return {
    n: area.length,
    A: Float64Array.from(A), B: Float64Array.from(B), mid: Float64Array.from(mid),
    ctrl: Float64Array.from(ctrl), normal: Float64Array.from(nrm), area: Float64Array.from(area),
    strips, surfaces, refArea, refSpan, refChord: refArea / refSpan, toBody,
  };
}
