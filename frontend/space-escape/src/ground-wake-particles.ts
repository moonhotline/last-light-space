/**
 * Single-Draw-Call `InstancedMesh` Ground-Wake Debris, Leaves & Spore System.
 *
 * Scatters resting leaves, spores, dust flecks, snow puffs, and mineral glints
 * flush across the active surface. Low-altitude ship flybys, hoverboard wakes,
 * footsteps, and landings sweep nearby particles airborne with swirl curl,
 * tumbling rotation, and surface-material-driven lift/drag/color before they
 * settle back to rest on the ground.
 */

import * as THREE from "three";
import {
  SURFACE_MATERIAL_PHYSICS,
  type SurfaceMaterial,
} from "../shared/audio-acoustics";

export interface GroundWakeStats {
  totalParticles: number;
  airborneCount: number;
  restingCount: number;
  activeMaterial: SurfaceMaterial;
  totalLaunchedEvents: number;
}

export interface GroundWakeUpdateParams {
  dt: number;
  time: number;
  focusPos: { x: number; y: number; z: number };
  up?: { x: number; y: number; z: number };
  windX: number;
  windZ: number;
  material: SurfaceMaterial;
  active: boolean;
  sampleGroundY: (x: number, z: number) => number;
  shipPos?: { x: number; y: number; z: number } | null;
  shipVel?: { x: number; y: number; z: number } | null;
  shipAlt?: number;
  playerPos?: { x: number; y: number; z: number } | null;
  playerVel?: { x: number; y: number; z: number } | null;
  playerGrounded?: boolean;
  playerSkating?: boolean;
}

interface WakeParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  scale: number;
  resting: boolean;
  phase: number;
  tintMix: number;
}

const DEFAULT_PARTICLE_COUNT = 320;
const FIELD_RADIUS_M = 46;
const RECENTER_DIST_M = 28;
const MAX_WAKE_SPEED = 14;
const MAX_CONTINUOUS_ALT_ABOVE_GROUND = 5.5;

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _colA = new THREE.Color();
const _colB = new THREE.Color();
const _colOut = new THREE.Color();

function hash01(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/**
 * Builds a sleek curved diamond botanical leaf / mineral flake blade (4 tris, double-sided).
 */
function createFlakeGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    0, 0, 0.24,
    -0.11, 0.025, 0.02,
    0.11, 0.025, 0.02,
    0, 0.01, -0.22,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    -0.15, 0.98, 0,
    0.15, 0.98, 0,
    0, 1, 0,
  ]);
  // Strict CCW +Y outward winding: (2 - 0) x (1 - 0) = +Y
  const indices = [0, 2, 1, 2, 3, 1];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

export class GroundWakeParticleSystem {
  readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly particles: WakeParticle[] = [];
  private readonly count: number;
  private anchorX = NaN;
  private anchorZ = NaN;
  private activeMaterial: SurfaceMaterial = "rock";
  private totalLaunchedEvents = 0;
  private disposed = false;

  constructor(parent: THREE.Object3D, count = DEFAULT_PARTICLE_COUNT) {
    this.count = Math.max(32, Math.min(1024, Math.floor(count)));
    const geo = createFlakeGeometry();
    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.material, this.count);
    this.mesh.name = "surface-ground-wake-particles";
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;

    for (let i = 0; i < this.count; i++) {
      this.particles.push({
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: hash01(i, 1.3) * Math.PI * 2,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        scale: 0.7 + hash01(i, 2.9) * 0.9,
        resting: true,
        phase: hash01(i, 4.7) * Math.PI * 2,
        tintMix: hash01(i, 6.1),
      });
    }

    parent.add(this.mesh);
  }

  /**
   * Launches resting flakes within `radius` around `origin` into the air with
   * outward/upward vortex velocity scaled by the active `SurfaceMaterial` properties.
   */
  triggerImpulse(
    origin: { x: number; y: number; z: number },
    radius: number,
    strength: number,
    material: SurfaceMaterial = this.activeMaterial,
    pushX = 0,
    pushZ = 0,
  ): number {
    if (this.disposed || radius <= 0 || strength <= 0) return 0;
    const props = SURFACE_MATERIAL_PHYSICS[material];
    const rSq = radius * radius;
    let launched = 0;

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const dx = p.x - origin.x;
      const dz = p.z - origin.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > rSq) continue;

      const dist = Math.sqrt(dSq);
      const falloff = 1 - dist / radius;
      const invD = dist > 1e-4 ? 1 / dist : 0;
      const nx = dist > 1e-4 ? dx * invD : Math.cos(p.phase);
      const nz = dist > 1e-4 ? dz * invD : Math.sin(p.phase);
      const wasResting = p.resting;
      const altAtten = wasResting ? 1.0 : Math.max(0.1, 1 - Math.max(0, p.y - origin.y) / MAX_CONTINUOUS_ALT_ABOVE_GROUND);
      const impulse = strength * (0.35 + 0.65 * falloff) * altAtten;

      p.resting = false;
      p.vx += (nx * 4.8 + pushX * 0.32) * impulse * (0.7 + 0.5 * p.tintMix);
      p.vz += (nz * 4.8 + pushZ * 0.32) * impulse * (0.7 + 0.5 * p.tintMix);
      p.vy += (3.2 + 2.8 * falloff) * props.wakeLift * Math.min(2.0, impulse);
      const spd = Math.hypot(p.vx, p.vy, p.vz);
      if (spd > MAX_WAKE_SPEED) {
        const s = MAX_WAKE_SPEED / spd;
        p.vx *= s;
        p.vy *= s;
        p.vz *= s;
      }
      p.vrx = (hash01(i, p.phase + 1.1) - 0.5) * 9.5;
      p.vry = (hash01(i, p.phase + 2.3) - 0.5) * 11.0;
      p.vrz = (hash01(i, p.phase + 3.7) - 0.5) * 9.5;
      if (wasResting) launched++;
    }

    if (launched > 0) this.totalLaunchedEvents++;
    return launched;
  }

  private recenterPool(
    cx: number,
    cz: number,
    sampleGroundY: (x: number, z: number) => number,
    material: SurfaceMaterial,
  ): void {
    this.anchorX = cx;
    this.anchorZ = cz;
    this.activeMaterial = material;
    this.applyMaterialPalette(material);

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const ang = hash01(i, cx * 0.03 + 7.1) * Math.PI * 2;
      const rad = Math.sqrt(hash01(i, cz * 0.03 + 11.3)) * FIELD_RADIUS_M;
      p.x = cx + Math.cos(ang) * rad;
      p.z = cz + Math.sin(ang) * rad;
      p.y = sampleGroundY(p.x, p.z) + 0.06;
      p.vx = p.vy = p.vz = 0;
      p.rx = 0;
      p.rz = 0;
      p.ry = hash01(i, 9.7) * Math.PI * 2;
      p.vrx = p.vry = p.vrz = 0;
      p.resting = true;
    }
  }

  private applyMaterialPalette(material: SurfaceMaterial): void {
    const props = SURFACE_MATERIAL_PHYSICS[material];
    _colA.setHex(props.wakeColorHex);
    _colB.setHex(props.wakeSecondaryHex);
    for (let i = 0; i < this.particles.length; i++) {
      _colOut.copy(_colA).lerp(_colB, this.particles[i].tintMix);
      this.mesh.setColorAt(i, _colOut);
    }
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  update(params: GroundWakeUpdateParams): void {
    if (this.disposed) return;
    if (!params.active) {
      this.mesh.visible = false;
      return;
    }

    this.mesh.visible = true;
    const safeDt = Number.isFinite(params.dt) ? Math.max(0, Math.min(0.08, params.dt)) : 0;
    const props = SURFACE_MATERIAL_PHYSICS[params.material];

    if (
      !Number.isFinite(this.anchorX) ||
      Math.hypot(params.focusPos.x - this.anchorX, params.focusPos.z - this.anchorZ) > RECENTER_DIST_M
    ) {
      this.recenterPool(params.focusPos.x, params.focusPos.z, params.sampleGroundY, params.material);
    } else if (this.activeMaterial !== params.material) {
      this.activeMaterial = params.material;
      this.applyMaterialPalette(params.material);
    }

    // 1. Low-altitude ship downwash sweep (equivalent to roadLaunched, dt-scaled to prevent velocity runaway)
    const dtPulseScale = Math.min(1.0, Math.max(0.15, safeDt * 18));
    if (
      params.shipPos &&
      params.shipVel &&
      params.shipAlt !== undefined &&
      params.shipAlt < 24
    ) {
      const shipSpeed = Math.hypot(params.shipVel.x, params.shipVel.y, params.shipVel.z);
      if (shipSpeed > 5.5) {
        const wakeR = Math.min(34, 12 + shipSpeed * 0.35);
        const washStrength =
          (1 - Math.max(0, params.shipAlt) / 24) * Math.min(1.6, shipSpeed / 20) * dtPulseScale;
        if (washStrength > 0.04) {
          this.triggerImpulse(
            params.shipPos,
            wakeR,
            washStrength,
            params.material,
            params.shipVel.x,
            params.shipVel.z,
          );
        }
      }
    }

    // 2. Hoverboard / running ground wake
    if (params.playerPos && params.playerVel && params.playerGrounded) {
      const speed = Math.hypot(params.playerVel.x, params.playerVel.z);
      if (params.playerSkating && speed > 4) {
        this.triggerImpulse(
          params.playerPos,
          5.8,
          Math.min(1.2, speed / 22) * dtPulseScale,
          params.material,
          -params.playerVel.x * 0.45,
          -params.playerVel.z * 0.45,
        );
      } else if (speed > 10) {
        this.triggerImpulse(
          params.playerPos,
          3.4,
          Math.min(0.65, speed / 26) * dtPulseScale,
          params.material,
          -params.playerVel.x * 0.25,
          -params.playerVel.z * 0.25,
        );
      }
    }

    // 3. Step airborne physics + settle back onto ground
    const dragFactor = Math.exp(-props.wakeDrag * safeDt);
    const windSpeed = Math.hypot(params.windX, params.windZ);
    const sScale = props.wakeScale;

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.resting) {
        const swirlX = Math.sin(params.time * 2.1 + p.phase + p.y * 0.4) * (0.9 + windSpeed * 0.14);
        const swirlZ = Math.cos(params.time * 1.9 + p.phase * 1.3 + p.y * 0.4) * (0.9 + windSpeed * 0.14);
        p.vx = (p.vx + (params.windX * 0.16 + swirlX) * safeDt) * dragFactor;
        p.vz = (p.vz + (params.windZ * 0.16 + swirlZ) * safeDt) * dragFactor;
        p.vy -= 7.2 * safeDt;
        p.vy *= Math.exp(-0.55 * safeDt);

        p.x += p.vx * safeDt;
        p.y += p.vy * safeDt;
        p.z += p.vz * safeDt;
        p.rx += p.vrx * safeDt;
        p.ry += p.vry * safeDt;
        p.rz += p.vrz * safeDt;

        // Recycle particles that drift outside the field radius
        const dx = p.x - this.anchorX;
        const dz = p.z - this.anchorZ;
        if (dx * dx + dz * dz > FIELD_RADIUS_M * FIELD_RADIUS_M * 1.35) {
          p.x = this.anchorX - dx * 0.85;
          p.z = this.anchorZ - dz * 0.85;
        }

        const gy = params.sampleGroundY(p.x, p.z) + 0.06;
        if (p.y <= gy) {
          p.y = gy;
          if (Math.abs(p.vy) < 1.1) {
            p.resting = true;
            p.vx = p.vy = p.vz = 0;
            p.rx = 0;
            p.rz = 0;
            p.vrx = p.vry = p.vrz = 0;
          } else {
            p.vy = -p.vy * 0.18;
            p.vx *= 0.45;
            p.vz *= 0.45;
          }
        }
      }

      _pos.set(p.x, p.y, p.z);
      _euler.set(p.rx, p.ry, p.rz);
      _quat.setFromEuler(_euler);
      const sc = p.scale * sScale;
      _scale.set(sc, sc, sc);
      _mat.compose(_pos, _quat, _scale);
      this.mesh.setMatrixAt(i, _mat);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
  }

  getStats(): GroundWakeStats {
    let airborne = 0;
    for (let i = 0; i < this.particles.length; i++) {
      if (!this.particles[i].resting) airborne++;
    }
    return {
      totalParticles: this.particles.length,
      airborneCount: airborne,
      restingCount: this.particles.length - airborne,
      activeMaterial: this.activeMaterial,
      totalLaunchedEvents: this.totalLaunchedEvents,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
