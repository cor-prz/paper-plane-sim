/** Orbit view of the shaped plane in the Fold tab (shares the renderer with the flight viewer). */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Facet } from '../geometry/shape';
import { Vec3 } from '../math/vec';
import { buildPlaneObject, textSprite } from './meshes';

export class ShapePreview {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.005, 50);
  private controls: OrbitControls;
  private plane?: ReturnType<typeof buildPlaneObject>;
  private floor: THREE.GridHelper;
  private arrow = new THREE.Group();
  private framedRadius = 0;

  constructor(private renderer: THREE.WebGLRenderer, canvas: HTMLCanvasElement) {
    this.scene.background = new THREE.Color(0xeef1f3);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb5b8a8, 1.7));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(0.4, 1, 0.6);
    this.scene.add(sun);
    this.floor = new THREE.GridHelper(1, 20, 0xc4c8bd, 0xd9dcd4);
    this.scene.add(this.floor);

    // "Flies this way" arrow in front of the nose.
    const mat = new THREE.MeshBasicMaterial({ color: 0x257de0 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.0015, 0.0015, 0.05, 8), mat);
    shaft.rotation.z = -Math.PI / 2;
    shaft.position.x = 0.025;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.005, 0.014, 16), mat);
    head.rotation.z = -Math.PI / 2;
    head.position.x = 0.057;
    const label = textSprite('flies this way', { height: 0.012, color: '#1c5fae' });
    label.position.set(0.035, 0.012, 0);
    this.arrow.add(shaft, head, label);
    this.scene.add(this.arrow);

    this.camera.position.set(-0.28, 0.2, 0.34);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.enabled = false;
  }

  setActive(on: boolean) {
    this.controls.enabled = on;
  }

  /** Facets in flight axes; drawn around the centre of gravity. */
  setShape(facets: Facet[], cg: Vec3) {
    if (this.plane) {
      this.scene.remove(this.plane.group);
      this.plane.dispose();
    }
    this.plane = buildPlaneObject(facets, cg);
    this.scene.add(this.plane.group);
    let minY = Infinity, maxX = -Infinity, radius = 0.05;
    for (const f of facets) for (const v of f.vertices) {
      minY = Math.min(minY, v[1] - cg[1]);
      maxX = Math.max(maxX, v[0] - cg[0]);
      radius = Math.max(radius, Math.hypot(v[0] - cg[0], v[1] - cg[1], v[2] - cg[2]));
    }
    this.floor.position.y = minY - 0.04;
    this.arrow.position.set(maxX + 0.015, 0, 0);
    // Reframe only when the size changes a lot, so small shaping tweaks don't move the camera.
    if (Math.abs(radius - this.framedRadius) > 0.3 * this.framedRadius) {
      const dir = this.camera.position.clone().sub(this.controls.target).normalize();
      const fit = (radius + 0.04) / Math.sin(THREE.MathUtils.degToRad(this.camera.fov) / 2);
      this.controls.target.set(0, 0, 0);
      this.camera.position.copy(dir.multiplyScalar(fit));
      this.framedRadius = radius;
    }
  }

  render() {
    const canvas = this.renderer.domElement;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w > 0 && h > 0 && Math.abs(this.camera.aspect - w / h) > 1e-3) {
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
