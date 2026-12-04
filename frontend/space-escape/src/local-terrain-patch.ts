/**
 * Local High-Density Spherical Terrain Patch (Planet Tech v4 ground detail).
 *
 * Global procedural planet spheres use 64-96 longitudinal segments (~40-80 m triangles),
 * which look smooth at 1.7 m explorer eye height. When the explorer nears or lands on any
 * procedural exoplanet, this module projects a reusable 180 m curved tangent-plane cap
 * (~2.5 m vertex spacing) directly onto the canonical `celestialSurfaceRadiusAt()` field
 * and shares the planet's Triplanar PBR + Radar Scan shader material.
 */

import * as THREE from "three";
import { celestialSurfaceRadiusAt, type CelestialBody } from "../shared/celestial";
import type { Vec } from "../shared/map";

const PATCH_SEGMENTS = 72;
const PATCH_HALF_ARC_M = 90; // 180 m diameter -> ~2.5 m vertex spacing
const RECENTER_THRESHOLD_M = 24;
const ACTIVATE_ALTITUDE_M = 460;
const LIFT_BIAS_M = 0.2;

const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _dir = new THREE.Vector3();

export class LocalTerrainPatch {
  readonly mesh: THREE.Mesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly placeholderMat: THREE.MeshBasicMaterial;
  private activeBodyId: string | null = null;
  private activeSeed = -1;
  private anchorNormal = new THREE.Vector3(0, 1, 0);
  private anchorRadius = 0;

  constructor(parent: THREE.Object3D) {
    const gridCount = PATCH_SEGMENTS + 1;
    const vertCount = gridCount * gridCount;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const indices: number[] = [];
    for (let j = 0; j < PATCH_SEGMENTS; j++) {
      for (let i = 0; i < PATCH_SEGMENTS; i++) {
        const a = j * gridCount + i;
        const b = a + 1;
        const c = a + gridCount;
        const d = c + 1;
        // Right-handed basis (_east x _north = +_up): (b - a) x (c - a) points outward along +_up
        indices.push(a, b, c, b, d, c);
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    this.geo.setIndex(indices);

    this.placeholderMat = new THREE.MeshBasicMaterial({ visible: false });
    this.mesh = new THREE.Mesh(this.geo, this.placeholderMat);
    this.mesh.name = "local-highres-terrain-patch";
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    parent.add(this.mesh);
  }

  /** Detach shared material and clear active anchor (called before cosmos seed swaps dispose planet materials). */
  reset() {
    this.mesh.visible = false;
    this.mesh.material = this.placeholderMat;
    this.activeBodyId = null;
    this.activeSeed = -1;
    this.anchorRadius = 0;
  }

  /**
   * Align the local high-density patch beneath `viewerPos` when near a procedural exoplanet.
   * Re-projects vertices lazily only when changing planet/seed or moving > 24 m tangentially.
   */
  update(
    viewerPos: Vec,
    body: CelestialBody | null,
    sharedMaterial: THREE.Material | null,
    cosmosSeed: number,
  ) {
    if (!body || !body.procedural || !sharedMaterial) {
      this.mesh.visible = false;
      return;
    }

    const dx = viewerPos.x - body.position.x;
    const dy = viewerPos.y - body.position.y;
    const dz = viewerPos.z - body.position.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    const altitude = dist - body.radius;
    if (altitude > ACTIVATE_ALTITUDE_M) {
      this.mesh.visible = false;
      return;
    }

    const nx = dx / dist;
    const ny = dy / dist;
    const nz = dz / dist;

    if (this.mesh.material !== sharedMaterial) {
      this.mesh.material = sharedMaterial;
    }
    this.mesh.position.set(body.position.x, body.position.y, body.position.z);
    this.mesh.visible = true;

    const dot = nx * this.anchorNormal.x + ny * this.anchorNormal.y + nz * this.anchorNormal.z;
    const arcMoved = Math.acos(Math.min(1, Math.max(-1, dot))) * Math.max(1, body.radius);
    const needsRebuild =
      this.activeBodyId !== body.id ||
      this.activeSeed !== cosmosSeed ||
      this.anchorRadius !== body.radius ||
      arcMoved > RECENTER_THRESHOLD_M;

    if (!needsRebuild) return;

    this.activeBodyId = body.id;
    this.activeSeed = cosmosSeed;
    this.anchorRadius = body.radius;
    this.anchorNormal.set(nx, ny, nz);
    this.rebuildVertices(body, nx, ny, nz);
  }

  private rebuildVertices(body: CelestialBody, poleX: number, poleY: number, poleZ: number) {
    _up.set(poleX, poleY, poleZ).normalize();
    if (Math.abs(_up.y) < 0.92) {
      _east.set(0, 1, 0).cross(_up).normalize();
    } else {
      _east.set(1, 0, 0).cross(_up).normalize();
    }
    _north.crossVectors(_up, _east).normalize();

    const posAttr = this.geo.getAttribute("position") as THREE.BufferAttribute;
    const baseR = Math.max(1, body.radius);
    const maxAngle = Math.min(0.45, PATCH_HALF_ARC_M / baseR);
    const gridCount = PATCH_SEGMENTS + 1;

    let ptr = 0;
    for (let j = 0; j < gridCount; j++) {
      const v = (j / PATCH_SEGMENTS) * 2 - 1;
      for (let i = 0; i < gridCount; i++) {
        const u = (i / PATCH_SEGMENTS) * 2 - 1;
        const ax = u * maxAngle;
        const az = v * maxAngle;
        const theta = Math.hypot(ax, az);
        if (theta < 1e-6) {
          _dir.copy(_up);
        } else {
          const sinT = Math.sin(theta) / theta;
          const cosT = Math.cos(theta);
          _dir
            .set(0, 0, 0)
            .addScaledVector(_up, cosT)
            .addScaledVector(_east, ax * sinT)
            .addScaledVector(_north, az * sinT)
            .normalize();
        }
        // Taper outer skirt slightly down so patch blends seamlessly into the global planet crust
        const edgeFade = Math.max(0, Math.max(Math.abs(u), Math.abs(v)) - 0.86) / 0.14;
        const r =
          celestialSurfaceRadiusAt(body, _dir.x, _dir.y, _dir.z) +
          LIFT_BIAS_M -
          edgeFade * edgeFade * 0.45;
        posAttr.setXYZ(ptr, _dir.x * r, _dir.y * r, _dir.z * r);
        ptr++;
      }
    }

    posAttr.needsUpdate = true;
    this.geo.computeVertexNormals();
    this.geo.computeBoundingSphere();
  }

  get activePlanetId(): string | null {
    return this.mesh.visible ? this.activeBodyId : null;
  }

  dispose() {
    this.reset();
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.placeholderMat.dispose();
  }
}
