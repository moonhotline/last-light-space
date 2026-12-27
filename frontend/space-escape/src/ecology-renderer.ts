/**
 * Non-Hostile Ecological Flora Scatter & Bioluminescent Bio-Drifter Renderer.
 *
 * Mounts Stage 4 deterministic surface scatter (`generatePlanetSurfaceScatter`) using ONLY
 * real authored GLTF templates (zero synthetic primitive cone/box/sphere placeholders) plus
 * organic shader-driven non-hostile atmospheric bio-drifters that gently float above active
 * worlds and fade cleanly to zero at orbital altitudes.
 */

import * as THREE from "three";
import { SOLAR_SYSTEM, normalizeCosmosSeed, syncCosmosSeed } from "../shared/celestial";
import { HOME_PLANET_SPHERE } from "../shared/home-planet";
import { generatePlanetSurfaceScatter, type SurfaceScatterPoint } from "../shared/worldgen-pipeline";
import type { Vec } from "../shared/map";

const _worldUp = new THREE.Vector3(0, 1, 0);
const _localUp = new THREE.Vector3(0, 1, 0);

interface MountedScatter {
  point: SurfaceScatterPoint;
  root: THREE.Group;
  hydrated: boolean;
}

const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _basis = new THREE.Matrix4();

function orientToNormal(nx: number, ny: number, nz: number, yaw: number, out: THREE.Quaternion) {
  _up.set(nx, ny, nz).normalize();
  const rx = Math.abs(_up.y) < 0.92 ? 0 : 1;
  const ry = Math.abs(_up.y) < 0.92 ? 1 : 0;
  _east.set(ry * _up.z, -rx * _up.z, rx * _up.y - ry * _up.x);
  if (_east.lengthSq() > 1e-8) _east.normalize();
  else _east.set(1, 0, 0);
  _north.crossVectors(_up, _east).normalize();
  _forward.set(0, 0, 0).addScaledVector(_east, Math.sin(yaw)).addScaledVector(_north, Math.cos(yaw)).normalize();
  _right.crossVectors(_up, _forward).normalize();
  _basis.makeBasis(_right, _up, _forward);
  out.setFromRotationMatrix(_basis);
}

function hash01(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export class EcologyRenderer {
  readonly group = new THREE.Group();
  readonly mounted = new Map<string, MountedScatter>();
  private readonly habitatMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private mountedPlanetId: string | null = null;
  private mountedSeed = -1;
  private drifters: THREE.Points;
  private drifterMat: THREE.ShaderMaterial;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.group.name = "planetary-ecology-and-life";

    // Non-hostile bioluminescent atmospheric bio-drifters (graceful floating spores/sky-drifters)
    const count = 120;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const phase = new Float32Array(count);
    const cyan = new THREE.Color(0x38f2c8);
    const amber = new THREE.Color(0xfbbf24);
    const tmp = new THREE.Color();
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (hash01(i, 3.1) - 0.5) * 160;
      pos[i * 3 + 1] = 4 + hash01(i, 5.7) * 42;
      pos[i * 3 + 2] = (hash01(i, 8.3) - 0.5) * 160;
      tmp.copy(cyan).lerp(amber, hash01(i, 11.9) * 0.45);
      tmp.toArray(col, i * 3);
      phase[i] = hash01(i, 13.7) * Math.PI * 2;
    }
    const dGeo = new THREE.BufferGeometry();
    dGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    dGeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    dGeo.setAttribute("aPhase", new THREE.BufferAttribute(phase, 1));
    this.drifterMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uAtmoFactor: { value: 0 },
      },
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aPhase;
        uniform float uTime;
        uniform float uAtmoFactor;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          p.x += sin(uTime * 0.35 + aPhase) * 6.5;
          p.y += sin(uTime * 0.55 + aPhase * 1.7) * 3.2;
          p.z += cos(uTime * 0.31 + aPhase * 1.3) * 6.5;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(1.0, -mv.z);
          float pulse = 0.65 + 0.35 * sin(uTime * 1.8 + aPhase * 2.0);
          float fade = uAtmoFactor * (1.0 - smoothstep(65.0, 140.0, dist));
          vColor = color;
          vAlpha = pulse * fade * 0.72;
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(320.0 / dist, 0.0, 18.0) * step(0.01, fade);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.005) discard;
          vec2 uv = (gl_PointCoord - 0.5) * 2.0;
          float d = length(uv);
          if (d >= 0.999) discard;
          float core = exp(-d * d * 5.2);
          float halo = pow(max(1e-5, 1.0 - d), 2.2) * 0.55;
          gl_FragColor = vec4(vColor * (1.1 + core * 0.8), (core + halo) * vAlpha);
        }
      `,
    });
    this.drifters = new THREE.Points(dGeo, this.drifterMat);
    this.drifters.name = "non-hostile-bio-drifters";
    this.drifters.frustumCulled = false;
    this.group.add(this.drifters);
    scene.add(this.group);
  }

  private clearMounted() {
    for (const entry of this.mounted.values()) {
      this.group.remove(entry.root);
    }
    this.mounted.clear();
    for (const mat of this.habitatMaterials.values()) {
      mat.dispose();
    }
    this.habitatMaterials.clear();
    this.mountedPlanetId = null;
  }

  update(
    viewerPos: Vec,
    activePlanetId: string | null,
    seed: number,
    authoredTemplate: THREE.Object3D | null,
    atmoFactor: number,
    worldTime: number,
  ): void {
    const cleanSeed = normalizeCosmosSeed(seed);
    if (this.mountedSeed !== cleanSeed) {
      syncCosmosSeed(cleanSeed);
      this.clearMounted();
      this.mountedSeed = cleanSeed;
    }

    const clampedAtmo = Math.max(0, Math.min(1, Number.isFinite(atmoFactor) ? atmoFactor : 0));
    this.drifters.position.set(viewerPos.x, viewerPos.y, viewerPos.z);
    const activeBody = activePlanetId ? SOLAR_SYSTEM[activePlanetId] ?? null : null;
    const center = activeBody ? activeBody.position : HOME_PLANET_SPHERE.center;
    _localUp.set(viewerPos.x - center.x, viewerPos.y - center.y, viewerPos.z - center.z);
    if (_localUp.lengthSq() > 1e-6) _localUp.normalize();
    else _localUp.set(0, 1, 0);
    this.drifters.quaternion.setFromUnitVectors(_worldUp, _localUp);
    this.drifters.visible = clampedAtmo > 0.02;
    this.drifterMat.uniforms.uTime.value = worldTime;
    this.drifterMat.uniforms.uAtmoFactor.value = clampedAtmo;

    const targetBody =
      activePlanetId && SOLAR_SYSTEM[activePlanetId]?.procedural && SOLAR_SYSTEM[activePlanetId].biome !== "ringed_giant"
        ? SOLAR_SYSTEM[activePlanetId]
        : null;

    if (!targetBody) {
      if (this.mounted.size > 0) this.clearMounted();
      return;
    }

    if (this.mountedPlanetId !== targetBody.id) {
      this.clearMounted();
      this.mountedPlanetId = targetBody.id;
      const scatter = generatePlanetSurfaceScatter(targetBody, cleanSeed, 32);
      for (const pt of scatter) {
        const root = new THREE.Group();
        root.name = pt.id;
        root.position.set(pt.x, pt.y, pt.z);
        orientToNormal(pt.nx, pt.ny, pt.nz, pt.yaw, root.quaternion);
        this.group.add(root);
        this.mounted.set(pt.id, { point: pt, root, hydrated: false });
      }
    }

    if (authoredTemplate) {
      for (const entry of this.mounted.values()) {
        if (entry.hydrated) continue;
        const clone = authoredTemplate.clone(true);
        clone.scale.multiplyScalar(entry.point.scale * 0.72);
        const habitat = entry.point.microHabitat;
        if (habitat === "shade_fern" || habitat === "thermal_fungi" || habitat === "dry_scree") {
          const tintHex =
            habitat === "shade_fern"
              ? 0x76c79c
              : habitat === "thermal_fungi"
                ? 0xffb36b
                : 0xa89f94;
          const emissiveHex = habitat === "thermal_fungi" ? 0x5c2c0e : 0x000000;
          clone.traverse((node) => {
            if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) {
              const cacheKey = `${node.material.uuid}:${habitat}`;
              let mat = this.habitatMaterials.get(cacheKey);
              if (!mat) {
                mat = node.material.clone();
                mat.color.lerp(new THREE.Color(tintHex), 0.35);
                if (habitat === "thermal_fungi") {
                  mat.emissive.setHex(emissiveHex);
                  mat.emissiveIntensity = 0.42;
                }
                this.habitatMaterials.set(cacheKey, mat);
              }
              node.material = mat;
            }
          });
        }
        entry.root.add(clone);
        entry.hydrated = true;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearMounted();
    this.drifters.geometry.dispose();
    this.drifterMat.dispose();
    this.group.removeFromParent();
  }
}
