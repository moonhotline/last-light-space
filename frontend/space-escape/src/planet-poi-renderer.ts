/**
 * 3D Spherical Ecological POI Renderer.
 *
 * Streams and mounts ONLY real authored GLB/GLTF assets (`minerals`, `obelisk.glb`,
 * `observatory.glb`, `beacon.glb`, `core.glb`) along exact 3D spherical normals generated
 * by `shared/planet-topology.ts` — ZERO synthetic primitive placeholder meshes.
 * Keeps draw calls minimal by mounting only planets near the explorer's active sphere.
 */

import * as THREE from "three";
import { SOLAR_SYSTEM, normalizeCosmosSeed, syncCosmosSeed } from "../shared/celestial";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE } from "../shared/home-planet";
import { getPlanetPois, type PlanetPoi, type PlanetPoiKind } from "../shared/planet-topology";
import type { Vec } from "../shared/map";

interface MountedPoi {
  poi: PlanetPoi;
  root: THREE.Group;
  visual: THREE.Object3D | null;
  baseOffsetY: number;
  hydrated: boolean;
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
  private mountedSeed = -1;

  constructor(scene: THREE.Scene) {
    this.group.name = "planet-ecological-pois";
    scene.add(this.group);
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
    for (const planetId of desiredPlanets) {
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
  }

  clear() {
    for (const entry of this.mounted.values()) {
      entry.root.removeFromParent();
    }
    this.mounted.clear();
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }
}
