/**
 * 3D Spherical Ecological POI Renderer.
 *
 * Streams and mounts ONLY real authored GLB/GLTF assets (`minerals`, `obelisk.glb`,
 * `observatory.glb`, `beacon.glb`, `core.glb`) along exact 3D spherical normals generated
 * by `shared/planet-topology.ts` — ZERO synthetic primitive placeholder meshes.
 * Keeps draw calls minimal by mounting only planets near the explorer's active sphere.
 */

import * as THREE from "three";
import {
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  normalizeCosmosSeed,
  syncCosmosSeed,
  type CelestialBody,
} from "../shared/celestial";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE } from "../shared/home-planet";
import { getPlanetPois, type PlanetPoi, type PlanetPoiKind } from "../shared/planet-topology";
import { createSeededRng } from "../shared/procedural-cosmos";
import type { Vec } from "../shared/map";

interface MountedPoi {
  poi: PlanetPoi;
  root: THREE.Group;
  visual: THREE.Object3D | null;
  baseOffsetY: number;
  hydrated: boolean;
}

interface MountedScatter {
  planetId: string;
  group: THREE.Group;
  hydrated: boolean;
}

const SCATTER_PER_PLANET = 18;
const ATMO_PARTICLE_COUNT = 120;

const _scatterDir = new THREE.Vector3();
const _poleUp = new THREE.Vector3();
const _poleEast = new THREE.Vector3();
const _poleNorth = new THREE.Vector3();

function makeRadialGlowTexture(): THREE.DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const d = Math.hypot(dx, dy);
      const a = Math.max(0, 1 - d);
      const falloff = a * a;
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(falloff * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

const POI_TARGET_HEIGHT: Record<PlanetPoiKind, number> = {
  mineral_grove: 4.2,
  ancient_obelisk: 9.5,
  ruin_observatory: 10.5,
  energy_core: 3.4,
  survey_beacon: 7.5,
};

const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _bounds = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();

function orientOnNormal(
  nx: number,
  ny: number,
  nz: number,
  yaw: number,
  outQuat: THREE.Quaternion,
) {
  _up.set(nx, ny, nz).normalize();
  const rx = Math.abs(_up.y) < 0.92 ? 0 : 1;
  const ry = Math.abs(_up.y) < 0.92 ? 1 : 0;
  _east.set(ry * _up.z, -rx * _up.z, rx * _up.y - ry * _up.x);
  if (_east.lengthSq() > 1e-8) _east.normalize();
  else _east.set(1, 0, 0);
  _north.crossVectors(_up, _east).normalize();

  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);
  _forward
    .set(0, 0, 0)
    .addScaledVector(_east, sinY)
    .addScaledVector(_north, cosY)
    .normalize();
  _right.crossVectors(_up, _forward).normalize();
  _basis.makeBasis(_right, _up, _forward);
  outQuat.setFromRotationMatrix(_basis);
}

export class PlanetPoiRenderer {
  readonly group = new THREE.Group();
  readonly mounted = new Map<string, MountedPoi>();
  readonly scatter = new Map<string, MountedScatter>();
  readonly atmoParticles: THREE.Points;
  private readonly atmoGeo: THREE.BufferGeometry;
  private readonly atmoMat: THREE.PointsMaterial;
  private readonly atmoTex: THREE.DataTexture;
  private readonly atmoSeeds: Float32Array;
  private mountedSeed = -1;

  constructor(scene: THREE.Scene) {
    this.group.name = "planet-ecological-pois";
    scene.add(this.group);

    this.atmoGeo = new THREE.BufferGeometry();
    this.atmoGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(ATMO_PARTICLE_COUNT * 3), 3),
    );
    this.atmoSeeds = new Float32Array(ATMO_PARTICLE_COUNT * 3);
    const rng = createSeededRng(4096);
    for (let i = 0; i < ATMO_PARTICLE_COUNT; i++) {
      this.atmoSeeds[i * 3] = rng() * Math.PI * 2;
      this.atmoSeeds[i * 3 + 1] = 6 + rng() * 58;
      this.atmoSeeds[i * 3 + 2] = rng();
    }
    this.atmoTex = makeRadialGlowTexture();
    this.atmoMat = new THREE.PointsMaterial({
      size: 1.35,
      map: this.atmoTex,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      color: 0x9de6ff,
    });
    this.atmoParticles = new THREE.Points(this.atmoGeo, this.atmoMat);
    this.atmoParticles.name = "biome-atmosphere-particles";
    this.atmoParticles.visible = false;
    this.atmoParticles.frustumCulled = false;
    this.group.add(this.atmoParticles);
  }

  private tryHydrateScatter(
    entry: MountedScatter,
    body: CelestialBody,
    cleanSeed: number,
    mineralTemplate: THREE.Object3D | undefined,
  ) {
    if (entry.hydrated || !mineralTemplate) return;

    const rng = createSeededRng((body.seed ?? cleanSeed) ^ 0x5c477e1);
    const poleX = body.landingSite.x - body.position.x;
    const poleY = body.landingSite.y - body.position.y;
    const poleZ = body.landingSite.z - body.position.z;
    const pLen = Math.hypot(poleX, poleY, poleZ) || 1;
    // Use dedicated pole-frame scratch vectors so orientOnNormal() never overwrites the anchor basis
    _poleUp.set(poleX / pLen, poleY / pLen, poleZ / pLen);
    if (Math.abs(_poleUp.y) < 0.92) {
      _poleEast.set(0, 1, 0).cross(_poleUp).normalize();
    } else {
      _poleEast.set(1, 0, 0).cross(_poleUp).normalize();
    }
    _poleNorth.crossVectors(_poleUp, _poleEast).normalize();

    const baseR = Math.max(1, body.radius);
    for (let i = 0; i < SCATTER_PER_PLANET; i++) {
      const bearing = (i / SCATTER_PER_PLANET) * Math.PI * 2 + (rng() - 0.5) * 0.42;
      const arcMeters = 18 + Math.pow(rng(), 0.75) * 115;
      const theta = Math.min(0.45, arcMeters / baseR);
      const tx = Math.sin(bearing) * _poleEast.x + Math.cos(bearing) * _poleNorth.x;
      const ty = Math.sin(bearing) * _poleEast.y + Math.cos(bearing) * _poleNorth.y;
      const tz = Math.sin(bearing) * _poleEast.z + Math.cos(bearing) * _poleNorth.z;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      _scatterDir
        .set(_poleUp.x * cosT + tx * sinT, _poleUp.y * cosT + ty * sinT, _poleUp.z * cosT + tz * sinT)
        .normalize();

      const surfR = celestialSurfaceRadiusAt(body, _scatterDir.x, _scatterDir.y, _scatterDir.z);
      const pivot = new THREE.Group();
      pivot.position.set(
        body.position.x + _scatterDir.x * surfR,
        body.position.y + _scatterDir.y * surfR,
        body.position.z + _scatterDir.z * surfR,
      );
      orientOnNormal(_scatterDir.x, _scatterDir.y, _scatterDir.z, rng() * Math.PI * 2, pivot.quaternion);

      const clone = mineralTemplate.clone(true);
      clone.position.set(0, 0, 0);
      clone.rotation.set(0, 0, 0);
      clone.scale.set(1, 1, 1);
      clone.updateMatrixWorld(true);
      _bounds.makeEmpty();
      try {
        _bounds.setFromObject(clone);
      } catch {
        _bounds.makeEmpty();
      }
      if (!_bounds.isEmpty()) {
        _bounds.getSize(_size);
        const maxDim = Math.max(_size.x, _size.y, _size.z);
        const targetH = 1.6 + rng() * 3.6;
        if (maxDim > 0.01) {
          clone.scale.setScalar(targetH / maxDim);
          clone.updateMatrixWorld(true);
          _bounds.setFromObject(clone);
        }
        _bounds.getCenter(_center);
        // Embed base 35cm into spherical relief so rock outcrops never hover on steep slopes
        clone.position.set(-_center.x, -_bounds.min.y - 0.35, -_center.z);
      }
      clone.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          node.castShadow = false;
          node.receiveShadow = true;
          node.frustumCulled = true;
        }
      });
      pivot.add(clone);
      entry.group.add(pivot);
    }

    entry.hydrated = true;
  }

  private updateAtmoParticles(viewerPos: Vec, body: CelestialBody | null, worldTime: number) {
    if (!body || !body.procedural) {
      this.atmoParticles.visible = false;
      return;
    }
    const dx = viewerPos.x - body.position.x;
    const dy = viewerPos.y - body.position.y;
    const dz = viewerPos.z - body.position.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    if (dist - body.radius > 280) {
      this.atmoParticles.visible = false;
      return;
    }

    _up.set(dx / dist, dy / dist, dz / dist);
    if (Math.abs(_up.y) < 0.92) {
      _east.set(0, 1, 0).cross(_up).normalize();
    } else {
      _east.set(1, 0, 0).cross(_up).normalize();
    }
    _north.crossVectors(_up, _east).normalize();

    const falling = body.matterState === "glacial" || body.biome === "cryo_ice";
    const driftSpeed = falling ? -0.14 : 0.09;
    this.atmoMat.color.setHex(body.accentColor ?? body.atmosphereColor);
    this.atmoMat.size = falling ? 1.15 : 1.45;

    const posAttr = this.atmoGeo.getAttribute("position") as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    for (let i = 0; i < ATMO_PARTICLE_COUNT; i++) {
      const ang = this.atmoSeeds[i * 3] + worldTime * (falling ? 0.08 : 0.05);
      const rad = this.atmoSeeds[i * 3 + 1];
      const phase = ((this.atmoSeeds[i * 3 + 2] + worldTime * driftSpeed) % 1 + 1) % 1;
      const heightOff = -4 + phase * 26;
      const ox = Math.cos(ang) * rad;
      const oz = Math.sin(ang) * rad;
      arr[i * 3] = viewerPos.x + _east.x * ox + _north.x * oz + _up.x * heightOff;
      arr[i * 3 + 1] = viewerPos.y + _east.y * ox + _north.y * oz + _up.y * heightOff;
      arr[i * 3 + 2] = viewerPos.z + _east.z * ox + _north.z * oz + _up.z * heightOff;
    }
    posAttr.needsUpdate = true;
    this.atmoParticles.visible = true;
  }

  private tryHydrate(
    entry: MountedPoi,
    templates: ReadonlyMap<PlanetPoiKind, THREE.Object3D>,
  ) {
    if (entry.hydrated) return;
    const template = templates.get(entry.poi.kind);
    if (!template) return;

    const pivot = new THREE.Group();
    const clone = template.clone(true);
    clone.position.set(0, 0, 0);
    clone.rotation.set(0, 0, 0);
    clone.scale.set(1, 1, 1);
    clone.updateMatrixWorld(true);

    _bounds.makeEmpty();
    try {
      _bounds.setFromObject(clone);
    } catch {
      _bounds.makeEmpty();
    }

    let offsetX = 0;
    let offsetY = 0;
    let offsetZ = 0;
    if (!_bounds.isEmpty()) {
      _bounds.getSize(_size);
      const maxDim = Math.max(_size.x, _size.y, _size.z);
      const targetHeight = POI_TARGET_HEIGHT[entry.poi.kind];
      if (maxDim > 0.01) {
        const scale = targetHeight / maxDim;
        clone.scale.setScalar(scale);
        clone.updateMatrixWorld(true);
        _bounds.setFromObject(clone);
      }
      _bounds.getCenter(_center);
      offsetX = -_center.x;
      offsetZ = -_center.z;
      // Hover energy_core slightly above the crust so its sinusoidal bob never clips;
      // sink ground-mounted structures 12cm into sloped spherical relief regardless of pivot origin.
      offsetY = entry.poi.kind === "energy_core" ? -_bounds.min.y + 0.28 : -_bounds.min.y - 0.12;
    }

    clone.position.set(offsetX, offsetY, offsetZ);
    clone.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
        node.receiveShadow = true;
        node.frustumCulled = true;
      }
    });

    pivot.add(clone);
    entry.root.add(pivot);
    entry.visual = pivot;
    entry.baseOffsetY = 0;
    entry.hydrated = true;
  }

  update(
    viewerPos: Vec,
    activePlanetId: string | null,
    cosmosSeed: number,
    templates: ReadonlyMap<PlanetPoiKind, THREE.Object3D>,
    worldTime: number,
  ) {
    const cleanSeed = normalizeCosmosSeed(cosmosSeed);
    syncCosmosSeed(cleanSeed);
    if (this.mountedSeed !== cleanSeed) {
      this.clear();
      this.mountedSeed = cleanSeed;
    }

    // Stream POIs for active planet + nearby spherical bodies + home_globe when outside north basin
    const desiredPlanets = new Set<string>();
    if (activePlanetId) desiredPlanets.add(activePlanetId);
    const hc = HOME_PLANET_SPHERE.center;
    const homeDist = Math.hypot(viewerPos.x - hc.x, viewerPos.y - hc.y, viewerPos.z - hc.z);
    if (homeDist < HOME_PLANET_SPHERE.atmosphereRadius + 2400) {
      desiredPlanets.add(HOME_GLOBE_ID);
    }
    for (const body of Object.values(SOLAR_SYSTEM)) {
      if (body.landable === false || body.gravity <= 0) continue;
      const d = Math.hypot(
        viewerPos.x - body.position.x,
        viewerPos.y - body.position.y,
        viewerPos.z - body.position.z,
      );
      if (d < body.atmosphereRadius * 5 + 1600) {
        desiredPlanets.add(body.id);
      }
    }

    const activeIds = new Set<string>();
    const activeScatterPlanets = new Set<string>();
    let closestProcedural: CelestialBody | null = null;
    let closestProceduralDist = Infinity;
    for (const planetId of desiredPlanets) {
      const body = SOLAR_SYSTEM[planetId];
      if (body?.procedural) {
        const d = Math.hypot(
          viewerPos.x - body.position.x,
          viewerPos.y - body.position.y,
          viewerPos.z - body.position.z,
        );
        if (d < closestProceduralDist) {
          closestProceduralDist = d;
          closestProcedural = body;
        }
        if (d < body.radius + 680) {
          activeScatterPlanets.add(planetId);
          let sc = this.scatter.get(planetId);
          if (!sc) {
            const grp = new THREE.Group();
            grp.name = `biome-scatter-${planetId}`;
            this.group.add(grp);
            sc = { planetId, group: grp, hydrated: false };
            this.scatter.set(planetId, sc);
          }
          if (!sc.hydrated) {
            this.tryHydrateScatter(sc, body, cleanSeed, templates.get("mineral_grove"));
          }
        }
      }
      const pois = getPlanetPois(planetId, cleanSeed);
      for (const poi of pois) {
        activeIds.add(poi.id);
        let entry = this.mounted.get(poi.id);
        if (!entry) {
          const root = new THREE.Group();
          root.name = `poi-${poi.id}`;
          root.position.set(poi.x, poi.y, poi.z);
          orientOnNormal(poi.nx, poi.ny, poi.nz, poi.yaw, root.quaternion);
          this.group.add(root);
          entry = {
            poi,
            root,
            visual: null,
            baseOffsetY: 0,
            hydrated: false,
          };
          this.mounted.set(poi.id, entry);
        }
        if (!entry.hydrated) {
          this.tryHydrate(entry, templates);
        }
        if (entry.visual && poi.kind === "energy_core") {
          entry.visual.rotation.y = worldTime * 0.65;
          entry.visual.position.y = entry.baseOffsetY + Math.sin(worldTime * 2.1) * 0.22;
        }
      }
    }

    for (const [id, entry] of this.mounted) {
      if (!activeIds.has(id)) {
        entry.root.removeFromParent();
        this.mounted.delete(id);
      }
    }
    for (const [planetId, sc] of this.scatter) {
      if (!activeScatterPlanets.has(planetId)) {
        sc.group.removeFromParent();
        this.scatter.delete(planetId);
      }
    }
    this.updateAtmoParticles(viewerPos, closestProcedural, worldTime);
  }

  clear() {
    for (const entry of this.mounted.values()) {
      entry.root.removeFromParent();
    }
    this.mounted.clear();
    for (const sc of this.scatter.values()) {
      sc.group.removeFromParent();
    }
    this.scatter.clear();
    this.atmoParticles.visible = false;
  }

  dispose() {
    this.clear();
    this.atmoGeo.dispose();
    this.atmoMat.dispose();
    this.atmoTex.dispose();
    this.group.removeFromParent();
  }
}
