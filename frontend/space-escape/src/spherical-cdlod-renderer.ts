/**
 * Spherical Quadtree CDLOD Three.js Renderer.
 *
 * Streams cube-sphere quadtree terrain patches around any procedural exoplanet from
 * orbital approach through atmospheric descent to ground-level exploration.
 * Offloads vertex/normal synthesis to an async `SphericalCdlodGenerator` (such as
 * `ComputeWorkerClient` backed by `world_kernel.wasm`) with a synchronous fallback,
 * LRU geometry caching, shared static CCW skirt indices, and ancestor fallback so
 * fast orbital dives never show visual holes or popping.
 */

import * as THREE from "three";
import { celestialSurfaceRadiusAt, type CelestialBody } from "../shared/celestial";
import type { Vec } from "../shared/map";
import {
  biomeNameToCode,
  buildCdlodGridIndices,
  cubeFaceUvToUnitSphere,
  getParentCdlodNodeKey,
  selectSphericalCdlodNodes,
  type CubeFace,
  type SphericalCdlodNode,
} from "../shared/spherical-cdlod";

export interface SphericalCdlodNodeRequest {
  gridN: number;
  face: CubeFace;
  uMin: number;
  vMin: number;
  uMax: number;
  vMax: number;
  planetRadius: number;
  biomeCode: number;
  seed: number;
  skirtDepth: number;
  liftBias?: number;
}

export interface SphericalCdlodGenerator {
  generateSphericalCdlodNode(
    params: SphericalCdlodNodeRequest,
  ): Promise<{ positions: Float32Array; normals: Float32Array }>;
  getBackend?: () => Promise<string>;
}

export interface SphericalCdlodStats {
  activePlanetId: string | null;
  backend: string;
  activeNodes: number;
  visibleNodes: number;
  maxLevel: number;
  cachedNodes: number;
  pendingJobs: number;
  vertexCount: number;
  active: boolean;
}

export interface SphericalCdlodRendererOptions {
  gridN?: number;
  maxLevel?: number;
  maxCacheNodes?: number;
  activateAltitudeRatio?: number;
}

interface CachedNodeEntry {
  key: string;
  level: number;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
}

const DEFAULT_GRID_N = 16;
const DEFAULT_MAX_LEVEL = 5;
const DEFAULT_MAX_CACHE_NODES = 96;
const DEFAULT_ACTIVATE_ALTITUDE_RATIO = 3.2;
const MIN_ACTIVATE_ALTITUDE_M = 1200;
const MAX_CONCURRENT_JOBS = 6;
const BASE_LIFT_BIAS_M = 0.06;
const LEVEL_LIFT_STEP_M = 0.012;

export class SphericalCdlodRenderer {
  readonly group: THREE.Group;

  private readonly gridN: number;
  private readonly vertsPerSide: number;
  private readonly vertsPerNode: number;
  private readonly expectedFloatCount: number;
  private readonly maxLevel: number;
  private readonly maxCacheNodes: number;
  private readonly activateAltitudeRatio: number;

  private readonly sharedIndex: THREE.BufferAttribute;
  private readonly placeholderMat: THREE.MeshBasicMaterial;

  // Insertion-ordered LRU map: oldest entries first, most recently used last.
  private readonly cache = new Map<string, CachedNodeEntry>();
  private readonly inFlight = new Set<string>();
  private readonly lastSelectedKeys = new Set<string>();
  private readonly lastVisibleKeys = new Set<string>();

  private generator: SphericalCdlodGenerator | null = null;
  private backend = "ts-fallback";
  private backendQueryToken = 0;

  private active = false;
  private activePlanetId: string | null = null;
  private activeCosmosSeed = -1;
  private activePlanetRadius = 0;
  private activeNodesCount = 0;
  private visibleNodesCount = 0;
  private visibleMaxLevel = 0;
  private lastMaterial: THREE.Material | null = null;
  private epoch = 0;
  private disposed = false;

  constructor(parent: THREE.Object3D, options?: SphericalCdlodRendererOptions) {
    const rawGridN = options?.gridN ?? DEFAULT_GRID_N;
    this.gridN = Math.min(128, Math.max(2, Math.floor(Number.isFinite(rawGridN) ? rawGridN : DEFAULT_GRID_N)));
    this.vertsPerSide = this.gridN + 3;
    this.vertsPerNode = this.vertsPerSide * this.vertsPerSide;
    this.expectedFloatCount = this.vertsPerNode * 3;

    const rawMaxLevel = options?.maxLevel ?? DEFAULT_MAX_LEVEL;
    this.maxLevel = Math.min(8, Math.max(0, Math.floor(Number.isFinite(rawMaxLevel) ? rawMaxLevel : DEFAULT_MAX_LEVEL)));

    const rawMaxCache = options?.maxCacheNodes ?? DEFAULT_MAX_CACHE_NODES;
    this.maxCacheNodes = Math.max(16, Math.floor(Number.isFinite(rawMaxCache) ? rawMaxCache : DEFAULT_MAX_CACHE_NODES));

    const rawRatio = options?.activateAltitudeRatio ?? DEFAULT_ACTIVATE_ALTITUDE_RATIO;
    this.activateAltitudeRatio = Math.max(
      0.5,
      Number.isFinite(rawRatio) ? rawRatio : DEFAULT_ACTIVATE_ALTITUDE_RATIO,
    );

    this.sharedIndex = new THREE.BufferAttribute(buildCdlodGridIndices(this.gridN), 1);
    this.placeholderMat = new THREE.MeshBasicMaterial({ visible: false });

    this.group = new THREE.Group();
    this.group.name = "spherical-cdlod-surface";
    this.group.visible = false;
    parent.add(this.group);
  }

  /**
   * Attaches an async node generator (e.g. `ComputeWorkerClient` backed by `world_kernel.wasm`)
   * or detaches it (`null`) to use the built-in synchronous TypeScript fallback.
   */
  setGenerator(generator: SphericalCdlodGenerator | null): void {
    this.generator = generator;
    const token = ++this.backendQueryToken;

    if (!generator) {
      this.backend = "ts-fallback";
      return;
    }

    this.backend = "worker";
    if (typeof generator.getBackend === "function") {
      generator
        .getBackend()
        .then((name) => {
          if (this.disposed || this.backendQueryToken !== token) return;
          if (typeof name === "string" && name.length > 0) {
            this.backend = name;
          }
        })
        .catch(() => {
          if (this.disposed || this.backendQueryToken !== token) return;
          this.backend = "ts-fallback";
        });
    }
  }

  /**
   * Updates the active quadtree surface around `viewerPos` for a procedural celestial body.
   * Smoothly activates on orbital approach (`altitude <= max(1200, radius * activateAltitudeRatio)`),
   * streams missing patches asynchronously, and preserves cached ancestors while children generate.
   */
  update(
    viewerPos: Vec,
    body: CelestialBody | null,
    sharedMaterial: THREE.Material | null,
    cosmosSeed: number,
  ): void {
    if (this.disposed || !body || !body.procedural || !sharedMaterial) {
      this.deactivate();
      return;
    }

    const lx = viewerPos.x - body.position.x;
    const ly = viewerPos.y - body.position.y;
    const lz = viewerPos.z - body.position.z;
    const dist = Math.hypot(lx, ly, lz);
    const altitude = dist - body.radius;
    const activateAltitude = Math.max(
      MIN_ACTIVATE_ALTITUDE_M,
      body.radius * this.activateAltitudeRatio,
    );

    if (!Number.isFinite(altitude) || altitude > activateAltitude) {
      this.deactivate();
      return;
    }

    if (
      this.activePlanetId !== body.id ||
      this.activeCosmosSeed !== cosmosSeed ||
      this.activePlanetRadius !== body.radius
    ) {
      this.clearCacheAndJobs();
      this.activePlanetId = body.id;
      this.activeCosmosSeed = cosmosSeed;
      this.activePlanetRadius = body.radius;
    }

    this.active = true;
    this.lastMaterial = sharedMaterial;
    this.group.position.set(body.position.x, body.position.y, body.position.z);
    this.group.visible = true;

    const selected = selectSphericalCdlodNodes(
      { x: lx, y: ly, z: lz },
      body.radius,
      { maxLevel: this.maxLevel, maxNodes: Math.min(44, this.maxCacheNodes) },
    );

    this.activeNodesCount = selected.length;
    this.lastSelectedKeys.clear();
    for (let i = 0; i < selected.length; i++) {
      this.lastSelectedKeys.add(selected[i].key);
    }

    const wantedVisible = new Set<string>();
    const fallbackAncestors = new Set<string>();
    const biomeCode = biomeNameToCode(body.biome);
    const planetSeed = Math.floor(body.seed ?? cosmosSeed);
    let dispatchedThisFrame = 0;

    for (let i = 0; i < selected.length; i++) {
      const node = selected[i];
      if (this.cache.has(node.key)) {
        this.touchLru(node.key);
        wantedVisible.add(node.key);
        continue;
      }

      // Keep nearest cached ancestor visible until ALL selected descendants under it finish generating
      const ancestorKey = this.findNearestCachedAncestor(node.key);
      if (ancestorKey !== null) {
        this.touchLru(ancestorKey);
        fallbackAncestors.add(ancestorKey);
      }

      if (this.inFlight.has(node.key)) {
        continue;
      }

      if (dispatchedThisFrame >= MAX_CONCURRENT_JOBS) {
        continue;
      }

      const request: SphericalCdlodNodeRequest = {
        gridN: this.gridN,
        face: node.face,
        uMin: node.uMin,
        vMin: node.vMin,
        uMax: node.uMax,
        vMax: node.vMax,
        planetRadius: body.radius,
        biomeCode,
        seed: planetSeed,
        skirtDepth: node.skirtDepth,
        liftBias: BASE_LIFT_BIAS_M + node.level * LEVEL_LIFT_STEP_M,
      };

      if (this.generator) {
        if (this.inFlight.size >= MAX_CONCURRENT_JOBS) {
          continue;
        }
        dispatchedThisFrame++;
        this.dispatchAsyncNode(node, request, body);
      } else {
        dispatchedThisFrame++;
        const fallback = this.buildFallbackNodeData(body, request);
        this.mountNodeMesh(node, fallback.positions, fallback.normals, sharedMaterial);
        this.touchLru(node.key);
        wantedVisible.add(node.key);
      }
    }

    // Atomic sibling promotion: if an ancestor is acting as fallback for any pending descendant,
    // hide partial sibling children underneath it to prevent parent/child Z-fighting overlap.
    if (fallbackAncestors.size > 0) {
      for (const ancestorKey of fallbackAncestors) {
        const prefix = `${ancestorKey}/`;
        for (const key of [...wantedVisible]) {
          if (key.startsWith(prefix)) {
            wantedVisible.delete(key);
          }
        }
        wantedVisible.add(ancestorKey);
      }
    }

    this.lastVisibleKeys.clear();
    let visibleCount = 0;
    let maxVisibleLvl = 0;

    for (const [key, entry] of this.cache) {
      const shouldShow = wantedVisible.has(key);
      if (shouldShow) {
        if (entry.mesh.material !== sharedMaterial) {
          entry.mesh.material = sharedMaterial;
        }
        entry.mesh.visible = true;
        this.lastVisibleKeys.add(key);
        visibleCount++;
        if (entry.level > maxVisibleLvl) {
          maxVisibleLvl = entry.level;
        }
      } else {
        entry.mesh.visible = false;
      }
    }

    this.visibleNodesCount = visibleCount;
    this.visibleMaxLevel = maxVisibleLvl;
    this.evictLruIfNeeded();
  }

  /**
   * Detaches the shared material and clears all cached meshes & pending jobs.
   * Call before cosmos seed swaps dispose shared planet materials.
   */
  reset(): void {
    this.clearCacheAndJobs();
    this.deactivate();
    this.activePlanetId = null;
    this.activeCosmosSeed = -1;
    this.activePlanetRadius = 0;
    this.lastMaterial = null;
  }

  getStats(): SphericalCdlodStats {
    const visibleNodes = this.active ? this.visibleNodesCount : 0;
    return {
      activePlanetId: this.active ? this.activePlanetId : null,
      backend: this.backend,
      activeNodes: this.active ? this.activeNodesCount : 0,
      visibleNodes,
      maxLevel: this.active ? this.visibleMaxLevel : 0,
      cachedNodes: this.cache.size,
      pendingJobs: this.inFlight.size,
      vertexCount: visibleNodes * this.vertsPerNode,
      active: this.active,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.backendQueryToken++;
    this.epoch++;
    this.inFlight.clear();
    // Release the shared GPU index VBO via the final cached geometry (already registered with WebGLGeometries).
    const entries = [...this.cache.values()];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      entry.mesh.visible = false;
      entry.mesh.material = this.placeholderMat;
      this.group.remove(entry.mesh);
      if (i < entries.length - 1) {
        entry.geometry.setIndex(null);
      }
      entry.geometry.dispose();
    }
    this.cache.clear();
    this.lastSelectedKeys.clear();
    this.lastVisibleKeys.clear();
    this.deactivate();
    this.activePlanetId = null;
    this.activeCosmosSeed = -1;
    this.activePlanetRadius = 0;
    this.lastMaterial = null;
    this.placeholderMat.dispose();
    this.group.removeFromParent();
  }

  private deactivate(): void {
    this.active = false;
    this.group.visible = false;
    this.activeNodesCount = 0;
    this.visibleNodesCount = 0;
    this.visibleMaxLevel = 0;
    this.lastSelectedKeys.clear();
    this.lastVisibleKeys.clear();
  }

  private clearCacheAndJobs(): void {
    this.epoch++;
    this.inFlight.clear();
    this.lastSelectedKeys.clear();
    this.lastVisibleKeys.clear();

    for (const entry of this.cache.values()) {
      this.disposeEntry(entry);
    }
    this.cache.clear();
  }

  private disposeEntry(entry: CachedNodeEntry): void {
    entry.mesh.visible = false;
    entry.mesh.material = this.placeholderMat;
    this.group.remove(entry.mesh);
    // Detach shared static index before disposing so Three.js does not delete the live GPU index buffer.
    entry.geometry.setIndex(null);
    entry.geometry.dispose();
  }

  private touchLru(key: string): void {
    const entry = this.cache.get(key);
    if (!entry) return;
    this.cache.delete(key);
    this.cache.set(key, entry);
  }

  private findNearestCachedAncestor(key: string): string | null {
    let cursor = getParentCdlodNodeKey(key);
    while (cursor !== null) {
      if (this.cache.has(cursor)) {
        return cursor;
      }
      cursor = getParentCdlodNodeKey(cursor);
    }
    return null;
  }

  private evictLruIfNeeded(): void {
    if (this.cache.size <= this.maxCacheNodes) return;

    for (const [key, entry] of this.cache) {
      if (this.cache.size <= this.maxCacheNodes) break;
      if (this.lastVisibleKeys.has(key)) continue;
      this.disposeEntry(entry);
      this.cache.delete(key);
    }
  }

  private dispatchAsyncNode(
    node: SphericalCdlodNode,
    request: SphericalCdlodNodeRequest,
    body: CelestialBody,
  ): void {
    const generator = this.generator;
    if (!generator) return;

    const jobEpoch = this.epoch;
    const bodySnapshot: CelestialBody = {
      ...body,
      position: { ...body.position },
      landingSite: { ...body.landingSite },
    };

    this.inFlight.add(node.key);
    generator
      .generateSphericalCdlodNode(request)
      .then((result) => {
        if (this.disposed || this.epoch !== jobEpoch) return;
        this.inFlight.delete(node.key);
        if (
          !result ||
          !(result.positions instanceof Float32Array) ||
          !(result.normals instanceof Float32Array) ||
          result.positions.length !== this.expectedFloatCount ||
          result.normals.length !== this.expectedFloatCount
        ) {
          return;
        }
        this.mountNodeMesh(node, result.positions, result.normals, this.lastMaterial);
      })
      .catch(() => {
        if (this.disposed || this.epoch !== jobEpoch) return;
        this.inFlight.delete(node.key);
        const fallback = this.buildFallbackNodeData(bodySnapshot, request);
        this.mountNodeMesh(node, fallback.positions, fallback.normals, this.lastMaterial);
      });
  }

  private mountNodeMesh(
    node: SphericalCdlodNode,
    positions: Float32Array,
    normals: Float32Array,
    material: THREE.Material | null,
  ): void {
    const existing = this.cache.get(node.key);
    if (existing) {
      existing.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      existing.geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      existing.geometry.computeBoundingSphere();
      if (material && existing.mesh.material !== material) {
        existing.mesh.material = material;
      }
      this.touchLru(node.key);
      return;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geometry.setIndex(this.sharedIndex);
    geometry.computeBoundingSphere();

    const mesh = new THREE.Mesh(geometry, material ?? this.placeholderMat);
    mesh.name = `cdlod-node-${node.key}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.frustumCulled = true;

    // Keep newly mounted async meshes hidden until the next update() atomically promotes sibling sets
    mesh.visible = false;

    this.group.add(mesh);
    this.cache.set(node.key, {
      key: node.key,
      level: node.level,
      mesh,
      geometry,
    });

    this.evictLruIfNeeded();
  }

  private recomputeVisibleStats(): void {
    let count = 0;
    let maxLvl = 0;
    for (const key of this.lastVisibleKeys) {
      const entry = this.cache.get(key);
      if (!entry || !entry.mesh.visible) continue;
      count++;
      if (entry.level > maxLvl) {
        maxLvl = entry.level;
      }
    }
    this.visibleNodesCount = count;
    this.visibleMaxLevel = maxLvl;
  }

  /**
   * Pure TypeScript fallback matching the exact skirted cube-sphere vertex layout and
   * outward normal convention of the WASM kernel contract.
   */
  private buildFallbackNodeData(
    body: CelestialBody,
    request: SphericalCdlodNodeRequest,
  ): { positions: Float32Array; normals: Float32Array } {
    const gridN = request.gridN;
    const vertsPerSide = gridN + 3;
    const vertCount = vertsPerSide * vertsPerSide;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);

    const uSpan = request.uMax - request.uMin;
    const vSpan = request.vMax - request.vMin;
    const liftBias = request.liftBias ?? 0;

    for (let row = 0; row < vertsPerSide; row++) {
      const isSkirtRow = row === 0 || row === gridN + 2;
      const vFrac = row <= 1 ? 0 : row >= gridN + 1 ? 1 : (row - 1) / gridN;
      const v = request.vMin + vFrac * vSpan;

      for (let col = 0; col < vertsPerSide; col++) {
        const isSkirtCol = col === 0 || col === gridN + 2;
        const uFrac = col <= 1 ? 0 : col >= gridN + 1 ? 1 : (col - 1) / gridN;
        const u = request.uMin + uFrac * uSpan;

        const dir = cubeFaceUvToUnitSphere(request.face, u, v);
        const surfaceR = celestialSurfaceRadiusAt(body, dir.x, dir.y, dir.z) + liftBias;
        const r =
          isSkirtRow || isSkirtCol
            ? Math.max(1, surfaceR - request.skirtDepth)
            : surfaceR;

        const out = (row * vertsPerSide + col) * 3;
        positions[out] = dir.x * r;
        positions[out + 1] = dir.y * r;
        positions[out + 2] = dir.z * r;
      }
    }

    // Compute smooth outward normals over interior grid vertices via finite differences
    for (let row = 1; row <= gridN + 1; row++) {
      const rowD = Math.max(1, row - 1);
      const rowU = Math.min(gridN + 1, row + 1);
      for (let col = 1; col <= gridN + 1; col++) {
        const colL = Math.max(1, col - 1);
        const colR = Math.min(gridN + 1, col + 1);

        const iL = (row * vertsPerSide + colL) * 3;
        const iR = (row * vertsPerSide + colR) * 3;
        const iD = (rowD * vertsPerSide + col) * 3;
        const iU = (rowU * vertsPerSide + col) * 3;

        const dux = positions[iR] - positions[iL];
        const duy = positions[iR + 1] - positions[iL + 1];
        const duz = positions[iR + 2] - positions[iL + 2];

        const dvx = positions[iU] - positions[iD];
        const dvy = positions[iU + 1] - positions[iD + 1];
        const dvz = positions[iU + 2] - positions[iD + 2];

        // du x dv points strictly outward on all 6 faces
        let nx = duy * dvz - duz * dvy;
        let ny = duz * dvx - dux * dvz;
        let nz = dux * dvy - duy * dvx;
        const len = Math.hypot(nx, ny, nz);

        const out = (row * vertsPerSide + col) * 3;
        if (len > 1e-8) {
          const inv = 1 / len;
          nx *= inv;
          ny *= inv;
          nz *= inv;
        } else {
          const px = positions[out];
          const py = positions[out + 1];
          const pz = positions[out + 2];
          const pInv = 1 / (Math.hypot(px, py, pz) || 1);
          nx = px * pInv;
          ny = py * pInv;
          nz = pz * pInv;
        }

        normals[out] = nx;
        normals[out + 1] = ny;
        normals[out + 2] = nz;
      }
    }

    // Copy adjacent interior normals onto the outer skirt ring to eliminate shading seams
    for (let row = 0; row < vertsPerSide; row++) {
      const clampedRow = Math.min(gridN + 1, Math.max(1, row));
      for (let col = 0; col < vertsPerSide; col++) {
        if (row >= 1 && row <= gridN + 1 && col >= 1 && col <= gridN + 1) continue;
        const clampedCol = Math.min(gridN + 1, Math.max(1, col));
        const src = (clampedRow * vertsPerSide + clampedCol) * 3;
        const dst = (row * vertsPerSide + col) * 3;
        normals[dst] = normals[src];
        normals[dst + 1] = normals[src + 1];
        normals[dst + 2] = normals[src + 2];
      }
    }

    return { positions, normals };
  }
}
