/**
 * The 3D scene. Physics world axes map straight onto three.js (both right-handed, Y up):
 * X = downrange, Y = up, Z = to the thrower's right.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { FlightResult, Sample } from '../physics/flight';
import { Facet } from '../geometry/shape';
import { Vec3 } from '../math/vec';
import { COLORS, buildPlaneObject, pathLine, textSprite } from './meshes';

export type CameraMode = 'follow' | 'side' | 'plane' | 'free';

interface FlightView {
  flight: FlightResult;
  full: Line2;
  traveled: Line2;
  track: Line2;
  landing: THREE.Group;
  landingLabel: THREE.Sprite;
}

const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();

/** Interpolated state at time t (samples are ~10 ms apart). */
export function sampleAt(samples: Sample[], t: number): { pos: THREE.Vector3; q: THREE.Quaternion; s: Sample; index: number } {
  let lo = 0, hi = samples.length - 1;
  if (t <= samples[0].t) hi = 0;
  else if (t >= samples[hi].t) lo = hi;
  else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t <= t) lo = mid; else hi = mid;
    }
  }
  const a = samples[lo], b = samples[hi];
  const u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  const pos = new THREE.Vector3(...a.pos).lerp(new THREE.Vector3(...b.pos), u);
  tmpQ.set(a.q[1], a.q[2], a.q[3], a.q[0]);
  tmpQ2.set(b.q[1], b.q[2], b.q[3], b.q[0]);
  const q = tmpQ.clone().slerp(tmpQ2, u);
  return { pos, q, s: u < 0.5 ? a : b, index: lo };
}

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(45, 1, 0.01, 600);
  private controls: OrbitControls;
  private mode: CameraMode = 'follow';
  private active = true;
  private plane?: ReturnType<typeof buildPlaneObject>;
  private markers = new THREE.Group();
  private current?: FlightView;
  private ghost?: Line2;
  private release = new THREE.Group();
  private lookAt = new THREE.Vector3(0, 1.5, 0);
  private lastPlanePos = new THREE.Vector3();
  private flatten = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 0, 0.003, 0, 0, 1, 0, 0, 0, 0, 1);

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.enabled = false;
    this.buildWorld();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement ?? canvas);
  }

  private buildWorld() {
    const s = this.scene;
    // Sky: vertical gradient, fog fades the ground into the horizon colour.
    const sky = document.createElement('canvas');
    sky.width = 2; sky.height = 256;
    const g = sky.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#8fbbe3');
    grad.addColorStop(0.65, '#d6e5f1');
    grad.addColorStop(1, '#eef2f4');
    g.fillStyle = grad; g.fillRect(0, 0, 2, 256);
    const skyTex = new THREE.CanvasTexture(sky);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    s.background = skyTex;
    s.fog = new THREE.Fog(0xeef2f4, 30, 160);

    s.add(new THREE.HemisphereLight(0xffffff, 0xb5b8a8, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(4, 10, 6);
    s.add(sun);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshLambertMaterial({ color: COLORS.ground }));
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);

    // 1 m grid downrange, heavier every 5 m, with distance labels.
    const minor: number[] = [], major: number[] = [];
    const X0 = -5, X1 = 40, Z = 12;
    for (let x = X0; x <= X1; x++) (x % 5 === 0 ? major : minor).push(x, 0.001, -Z, x, 0.001, Z);
    for (let z = -Z; z <= Z; z++) (z % 5 === 0 ? major : minor).push(X0, 0.001, z, X1, 0.001, z);
    const seg = (pts: number[], color: number) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color }));
    };
    s.add(seg(minor, COLORS.gridMinor), seg(major, COLORS.gridMajor));
    for (let x = 1; x <= X1; x++) {
      const big = x % 5 === 0;
      const label = textSprite(`${x} m`, { height: big ? 0.22 : 0.14, color: big ? '#3d3d3d' : '#6b6b6b', weight: big ? 650 : 500 });
      label.position.set(x, big ? 0.13 : 0.09, 1.6); // in front of the ground track, seen from the side
      s.add(label);
    }

    // A 1.7 m person for scale, standing just left of the release point.
    const person = new THREE.Group();
    const skin = new THREE.MeshLambertMaterial({ color: 0xc4c8bd });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 1.08, 6, 16), skin);
    body.position.y = 0.7;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 20, 16), skin);
    head.position.y = 1.57;
    person.add(body, head);
    person.position.set(-0.25, 0, -0.35);
    s.add(person);
    s.add(this.release);
    this.camera.position.set(-2.2, 2.2, 3.2);
    this.camera.lookAt(this.lookAt);
  }

  /** Thin pole marking the release point. */
  setRelease(height: number) {
    this.release.clear();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, height, 8), new THREE.MeshBasicMaterial({ color: 0x9aa093 }));
    pole.position.y = height / 2;
    this.release.add(pole);
  }

  /** Replace the plane model. `npOffset` = neutral point x relative to the CG (m, + = forward). */
  setPlane(facets: Facet[], cg: Vec3, npOffset: number, xray: boolean) {
    if (this.plane) {
      this.scene.remove(this.plane.group, this.plane.shadow);
      this.plane.dispose();
    }
    this.plane = buildPlaneObject(facets, cg);
    this.plane.setXray(xray);
    this.scene.add(this.plane.group, this.plane.shadow);

    // CG and neutral-point markers, drawn on top so they show through the paper in X-ray.
    this.markers = new THREE.Group();
    const dot = (color: number) =>
      new THREE.Mesh(new THREE.SphereGeometry(0.0055, 16, 12), new THREE.MeshBasicMaterial({ color, depthTest: false }));
    const cgDot = dot(COLORS.marker);
    const npDot = dot(COLORS.path);
    npDot.position.set(Number.isFinite(npOffset) ? npOffset : 0, 0, 0);
    npDot.visible = Number.isFinite(npOffset);
    const cgLabel = textSprite('CG', { height: 0.022, color: '#191919' });
    cgLabel.position.set(0, 0.022, 0);
    const npLabel = textSprite('NP', { height: 0.022, color: '#1c5fae' });
    npLabel.position.set(npDot.position.x, 0.022, 0);
    npLabel.visible = npDot.visible;
    for (const o of [cgDot, npDot, cgLabel, npLabel]) {
      o.renderOrder = 10;
      (o.material as THREE.Material).depthTest = false;
      this.markers.add(o);
    }
    this.markers.visible = xray;
    this.plane.group.add(this.markers);
  }

  setXray(on: boolean) {
    this.plane?.setXray(on);
    this.markers.visible = on;
  }

  /** Show a new flight; the previous one stays as a grey ghost for comparison. */
  setFlight(flight: FlightResult, keepGhost: boolean) {
    if (this.ghost) { this.scene.remove(this.ghost); this.ghost.geometry.dispose(); this.ghost = undefined; }
    if (this.current) {
      const c = this.current;
      this.scene.remove(c.full, c.traveled, c.track, c.landing);
      if (keepGhost) {
        this.ghost = pathLine(this.points(c.flight), COLORS.pathGhost, 2, { opacity: 0.75 });
        this.scene.add(this.ghost);
      }
      for (const l of [c.full, c.traveled, c.track]) l.geometry.dispose();
    }
    const pts = this.points(flight);
    const full = pathLine(pts, COLORS.path, 2, { opacity: 0.3 });
    const traveled = pathLine(pts, COLORS.path, 3);
    const trackPts: number[] = [];
    for (const s of flight.samples) trackPts.push(s.pos[0], 0.004, s.pos[2]);
    const track = pathLine(trackPts, 0x7d8275, 1.5, { dashed: true, opacity: 0.8 });

    const end = flight.samples[flight.samples.length - 1].pos;
    const landing = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.09, 0.12, 40), new THREE.MeshBasicMaterial({ color: COLORS.marker, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.005;
    const label = textSprite(`${flight.distance.toFixed(2)} m`, { height: 0.2, color: '#ffffff', background: 'rgba(25,25,25,0.85)' });
    label.position.y = 0.32;
    landing.add(ring, label);
    landing.position.set(end[0], 0, end[2]);
    landing.visible = flight.landed;

    this.scene.add(full, traveled, track, landing);
    this.current = { flight, full, traveled, track, landing, landingLabel: label };
  }

  private points(f: FlightResult): number[] {
    const pts: number[] = [];
    for (const s of f.samples) pts.push(...s.pos);
    return pts;
  }

  /** The canvas is shared with the Fold tab: release mouse control while that tab is open. */
  setActive(on: boolean) {
    this.active = on;
    this.controls.enabled = on && (this.mode === 'plane' || this.mode === 'free');
  }

  setMode(mode: CameraMode) {
    this.mode = mode;
    this.controls.enabled = this.active && (mode === 'plane' || mode === 'free');
    if (!this.plane) return;
    const p = this.plane.group.position;
    if (mode === 'plane') {
      this.controls.target.copy(p);
      this.camera.position.copy(p).add(new THREE.Vector3(-0.32, 0.2, 0.4));
      this.lastPlanePos.copy(p);
    } else if (mode === 'free') {
      const { center } = this.flightFrame();
      this.controls.target.copy(center);
    }
    this.controls.update();
  }

  /** Bounding frame of the current flight, for the side camera. */
  private flightFrame() {
    const box = new THREE.Box3();
    box.expandByPoint(new THREE.Vector3(0, 0, 0));
    for (const s of this.current?.flight.samples ?? []) box.expandByPoint(new THREE.Vector3(...s.pos));
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    return { center, size };
  }

  /** Place the plane at time t and update camera; call once per frame. */
  update(t: number, frameDt: number) {
    if (!this.plane || !this.current) return;
    const { pos, q, index } = sampleAt(this.current.flight.samples, t);
    const g = this.plane.group;
    g.position.copy(pos);
    g.quaternion.copy(q);
    g.updateMatrix();
    this.plane.shadow.matrix.multiplyMatrices(this.flatten, g.matrix);
    this.current.traveled.geometry.instanceCount = Math.max(0, index);

    const k = 1 - Math.exp(-frameDt * 5);
    if (this.mode === 'follow') {
      const goal = pos.clone().add(new THREE.Vector3(-0.75, 0.3, 0.62));
      this.camera.position.lerp(goal, k);
      this.lookAt.lerp(pos, Math.min(1, k * 2));
      this.camera.lookAt(this.lookAt);
    } else if (this.mode === 'side') {
      const { center, size } = this.flightFrame();
      const vfov = THREE.MathUtils.degToRad(this.camera.fov);
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
      const dist = Math.max((size.x / 2 + 0.6) / Math.tan(hfov / 2), (size.y / 2 + 0.4) / Math.tan(vfov / 2), 3);
      const goal = new THREE.Vector3(center.x, center.y, center.z + dist);
      this.camera.position.lerp(goal, k);
      this.lookAt.lerp(new THREE.Vector3(center.x, center.y, center.z), k);
      this.camera.lookAt(this.lookAt);
    } else if (this.mode === 'plane') {
      const delta = pos.clone().sub(this.lastPlanePos);
      this.camera.position.add(delta);
      this.controls.target.copy(pos);
      this.lastPlanePos.copy(pos);
      this.controls.update();
    } else {
      this.controls.update();
    }
    // The landing label would fill the screen when the follow camera arrives next to it: fade it out up close.
    const lbl = this.current.landingLabel;
    const near = this.camera.position.distanceTo(lbl.getWorldPosition(new THREE.Vector3()));
    lbl.material.opacity = THREE.MathUtils.clamp((near - 1.5) / 1.5, 0, 1);
    this.renderer.render(this.scene, this.camera);
  }

  private resize() {
    const el = this.canvas.parentElement ?? this.canvas;
    const w = el.clientWidth, h = el.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
