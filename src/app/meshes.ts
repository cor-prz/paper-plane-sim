/** Three.js objects built from the physics data: the paper plane, text labels, path lines. */
import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { Facet } from '../geometry/shape';
import { Vec3 } from '../math/vec';

export const COLORS = {
  paper: 0xfbfaf6,
  crease: 0x8d8778,
  xray: 0x1f4f8f,
  path: 0x257de0, // categorical slot 1
  pathGhost: 0x9c9c9c, // de-emphasis gray
  ground: 0xe6e9e1,
  gridMinor: 0xd3d7cd,
  gridMajor: 0xb9beb2,
  marker: 0x191919,
};

/**
 * The folded plane, positioned relative to its centre of gravity (the physics origin).
 * Every facet is one paper layer; stacked layers are coincident, which the X-ray material
 * turns into a layer-density picture (each layer adds opacity).
 */
export function buildPlaneObject(facets: Facet[], cg: Vec3) {
  const pos: number[] = [];
  const nrm: number[] = [];
  const edges: number[] = [];
  for (const f of facets) {
    const v = f.vertices.map((p) => [p[0] - cg[0], p[1] - cg[1], p[2] - cg[2]]);
    for (let i = 1; i + 1 < v.length; i++) {
      pos.push(...v[0], ...v[i], ...v[i + 1]);
      for (let k = 0; k < 3; k++) nrm.push(...f.normal);
    }
    for (let i = 0; i < v.length; i++) edges.push(...v[i], ...v[(i + 1) % v.length]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));

  const solid = new THREE.MeshStandardMaterial({
    color: COLORS.paper, roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const xray = new THREE.MeshBasicMaterial({
    color: COLORS.xray, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false,
  });
  const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geo, solid);

  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
  const lines = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: COLORS.crease, transparent: true, opacity: 0.7 }));

  const group = new THREE.Group();
  group.add(mesh, lines);

  const shadow = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
  shadow.matrixAutoUpdate = false;
  shadow.renderOrder = 1;

  return {
    group,
    shadow,
    setXray(on: boolean) {
      mesh.material = on ? xray : solid;
      (lines.material as THREE.LineBasicMaterial).opacity = on ? 0.35 : 0.7;
    },
    dispose() {
      geo.dispose();
      edgeGeo.dispose();
      solid.dispose();
      xray.dispose();
    },
  };
}

/** A camera-facing text label, sized in metres. */
export function textSprite(text: string, opts: { height?: number; color?: string; weight?: number; background?: string } = {}) {
  const px = 64;
  const font = `${opts.weight ?? 600} ${px}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.font = font;
  const pad = opts.background ? px * 0.35 : 4;
  canvas.width = Math.ceil(ctx.measureText(text).width + pad * 2);
  canvas.height = Math.ceil(px * 1.35 + (opts.background ? pad : 0));
  ctx.font = font;
  if (opts.background) {
    ctx.fillStyle = opts.background;
    const r = canvas.height / 2;
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, r);
    ctx.fill();
  }
  ctx.fillStyle = opts.color ?? '#191919';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, pad, canvas.height / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  const h = opts.height ?? 0.25;
  sprite.scale.set((h * canvas.width) / canvas.height, h, 1);
  return sprite;
}

/** Thick, screen-space line (WebGL lines are otherwise always 1 px). */
export function pathLine(points: number[], color: number, widthPx: number, opts: { opacity?: number; dashed?: boolean } = {}) {
  const geo = new LineGeometry();
  geo.setPositions(points);
  const mat = new LineMaterial({
    color, linewidth: widthPx, transparent: (opts.opacity ?? 1) < 1, opacity: opts.opacity ?? 1,
    dashed: opts.dashed ?? false, dashSize: 0.12, gapSize: 0.08, worldUnits: false,
  });
  const line = new Line2(geo, mat);
  if (opts.dashed) line.computeLineDistances();
  return line;
}
