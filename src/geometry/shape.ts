/**
 * The contract between the folding side and the physics side: a folded plane is a list of flat
 * facets in the body frame, each one paper layer thick, plus optional point masses (clips, tape).
 */
import { PaperSpec } from './paper';
import { Sheet, faceVertices } from './fold';
import { Vec3, add, cross, norm, scale, sub } from '../math/vec';

export interface Facet {
  /** Planar convex polygon, body frame (m). */
  vertices: Vec3[];
  /** Unit normal (orientation arbitrary but consistent with vertex winding). */
  normal: Vec3;
  /** Area (m^2). */
  area: number;
  /** Number of paper layers this facet represents (1 for folded sheets). */
  layers: number;
}

export interface PointMass {
  label: string;
  mass: number; // kg
  position: Vec3; // body frame (m)
}

export interface FoldedShape {
  name: string;
  paper: PaperSpec;
  facets: Facet[];
  pointMasses: PointMass[];
}

/** Build a facet from a planar polygon (Newell's method for normal and area). */
export function makeFacet(vertices: Vec3[], layers = 1): Facet {
  let n: Vec3 = [0, 0, 0];
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    n = add(n, cross(a, b));
  }
  const twiceArea = norm(n);
  return { vertices, normal: twiceArea > 0 ? scale(n, 1 / twiceArea) : [0, 1, 0], area: twiceArea / 2, layers };
}

export function sheetToFacets(sheet: Sheet): Facet[] {
  return sheet.faces.map((f) => makeFacet(faceVertices(f))).filter((f) => f.area > 1e-10);
}

export function facetCentroid(f: Facet): Vec3 {
  // Area-weighted centroid via fan triangulation.
  const v0 = f.vertices[0];
  let c: Vec3 = [0, 0, 0];
  let a = 0;
  for (let i = 1; i + 1 < f.vertices.length; i++) {
    const v1 = f.vertices[i];
    const v2 = f.vertices[i + 1];
    const ta = norm(cross(sub(v1, v0), sub(v2, v0))) / 2;
    c = add(c, scale(add(add(v0, v1), v2), ta / 3));
    a += ta;
  }
  return a > 0 ? scale(c, 1 / a) : v0;
}
