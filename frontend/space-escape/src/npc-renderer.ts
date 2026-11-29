/**
 * 3D Ecosystem NPC Renderer (Canonical Implementation).
 *
 * Mounts ONLY real authored GLTF/GLB assets (`blerk`, `alien1`, `alien2`, `explorer`)
 * hydrated by `InterplanetarySystem.speciesTemplates` / `GameView.astronaut` — never
 * synthesizes primitive placeholder geometry. Streams nearby planets on demand to avoid
 * hydrating distant worlds, applies each organism's procedural genome (gravity-adapted
 * morphological proportions + biome-adapted pigment tint & calibrated bioluminescent
 * emissive accents), computes exact bounding-box grounding lift so feet sit flush on
 * terrain and 3D spherical planet crusts, fires hit/kill bursts and attack tracers, and
 * disposes both cloned GPU skeletons and deduplicated cloned materials cleanly on despawn.
 */

import * as THREE from "three";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { SOLAR_SYSTEM, getActiveCosmosSeed, normalizeCosmosSeed } from "../shared/celestial";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE } from "../shared/home-planet";
import { resolveNpcGenome } from "../shared/npc-genome";
import type { Vec } from "../shared/map";
import type { EcosystemNpc, EcosystemSpecies, NpcGenome } from "../shared/types";

export interface NpcRenderContext {
  cosmosSeed?: number;
  viewer?: { pos: Vec; planet: string | null };
}

interface RenderedNpcEntry {
  id: string;
  species: EcosystemSpecies;
  phenotypeKey: string;
  root: THREE.Group;
  visual: THREE.Object3D | null;
  baseOffsetY: number;
  hydrated: boolean;
  phase: number;
  lastHitId: number;
  lastAttackId: number;
  clonedMaterials: THREE.Material[];
}

const _worldY = new THREE.Vector3(0, 1, 0);
const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _targetQuat = new THREE.Quaternion();
const _targetPos = new THREE.Vector3();
const _bounds = new THREE.Box3();
const _tintColor = new THREE.Color();
const _emissiveColor = new THREE.Color();

function planetCenterFor(planetId: string | null): Vec | null {
  if (!planetId) return null;
  if (planetId === HOME_GLOBE_ID) return HOME_PLANET_SPHERE.center;
  return SOLAR_SYSTEM[planetId]?.position ?? null;
}

function computeSphericalOrientation(
  pos: { x: number; y: number; z: number },
  planetCenter: { x: number; y: number; z: number },
  yaw: number,
  outQuat: THREE.Quaternion,
) {
  _up.set(pos.x - planetCenter.x, pos.y - planetCenter.y, pos.z - planetCenter.z);
  const len = _up.length();
  if (len > 1e-5) _up.divideScalar(len);
  else _up.set(0, 1, 0);

  // Match `localTangentBasis` in shared/npc-ecosystem.ts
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

function applyGenomeToMaterial(
  source: THREE.Material,
  genome: NpcGenome,
  dedupMap: Map<THREE.Material, THREE.Material>,
  clonedBucket: THREE.Material[],
): THREE.Material {
  const existing = dedupMap.get(source);
  if (existing) return existing;

  const candidate = source as THREE.MeshStandardMaterial;
  const canTint = candidate.color instanceof THREE.Color;
  const canEmit = candidate.emissive instanceof THREE.Color;
  if (!canTint && !canEmit) return source;

  const mat = source.clone();
  dedupMap.set(source, mat);
  clonedBucket.push(mat);

  const tinted = mat as THREE.MeshStandardMaterial;
  if (canTint) {
    _tintColor.setHex(genome.tintHex);
    // Blend procedural biome pigment softly so authored GLTF textures & shading stay rich
    tinted.color.lerp(_tintColor, 0.38);
  }
  if (canEmit && genome.emissiveIntensity > 0.05) {
    const hasAuthoredEmissive =
      tinted.emissive.r + tinted.emissive.g + tinted.emissive.b > 1e-3;
    if (hasAuthoredEmissive) {
      _emissiveColor.setHex(genome.emissiveHex);
      tinted.emissive.lerp(_emissiveColor, 0.35);
      tinted.emissiveIntensity = Math.min(
        1.2,
        Math.max(tinted.emissiveIntensity ?? 0, genome.emissiveIntensity),
      );
    } else {
      // Three.js MeshStandardMaterial initializes emissive=0x000000 with emissiveIntensity=1;
      // assign genome.emissiveIntensity directly so non-emissive templates do not blow out bloom.
      tinted.emissive.setHex(genome.emissiveHex);
      tinted.emissiveIntensity = genome.emissiveIntensity;
    }
  }
  return mat;
}

function phenotypeSignature(genome: NpcGenome): string {
  return `${genome.taxonId}:${genome.tintHex}:${genome.emissiveHex}:${genome.emissiveIntensity}`;
}

export class NpcRenderer {
  readonly group = new THREE.Group();
  readonly entries = new Map<string, RenderedNpcEntry>();
  private scene: THREE.Scene;

  constructor(
    scene: THREE.Scene,
    private readonly onBurst?: (p: Vec, count: number, color: number, speed: number) => void,
    private readonly onAttack?: (origin: Vec, target: Vec) => void,
  ) {
    this.scene = scene;
    this.group.name = "ecosystem-npcs";
    this.scene.add(this.group);
  }

  private isPlanetInRenderRange(
    planetId: string | null,
    viewer?: { pos: Vec; planet: string | null },
  ): boolean {
    if (!viewer) return true;
    if ((planetId ?? null) === (viewer.planet ?? null)) return true;
    const hc = HOME_PLANET_SPHERE.center;
    if (!planetId || planetId === HOME_GLOBE_ID) {
      const homeDist = Math.hypot(
        viewer.pos.x - hc.x,
        viewer.pos.y - hc.y,
        viewer.pos.z - hc.z,
      );
      return homeDist < HOME_PLANET_SPHERE.atmosphereRadius + 2400;
    }
    const body = SOLAR_SYSTEM[planetId];
    if (!body) return false;
    const dist = Math.hypot(
      viewer.pos.x - body.position.x,
      viewer.pos.y - body.position.y,
      viewer.pos.z - body.position.z,
    );
    return dist < body.atmosphereRadius * 4 + 1400;
  }

  private tryHydrate(
    entry: RenderedNpcEntry,
    templates: ReadonlyMap<string, THREE.Group>,
    genome?: NpcGenome,
  ) {
    if (entry.hydrated) return;
    const template = templates.get(entry.species);
    if (!template || template.children.length === 0) return;

    const clone = SkeletonUtils.clone(template);
    clone.position.set(0, 0, 0);
    clone.rotation.set(0, 0, 0);
    clone.scale.set(1, 1, 1);

    // Strip any companion-only hoverboard attachment if present on a shared blerk template
    const strayBoard = clone.getObjectByName("blerk-hoverboard");
    if (strayBoard) strayBoard.removeFromParent();

    const dedupMaterials = new Map<THREE.Material, THREE.Material>();
    clone.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
        node.receiveShadow = true;
        node.frustumCulled = true;
        if (genome && node.material) {
          node.material = Array.isArray(node.material)
            ? node.material.map((m) =>
                applyGenomeToMaterial(m, genome, dedupMaterials, entry.clonedMaterials),
              )
            : applyGenomeToMaterial(node.material, genome, dedupMaterials, entry.clonedMaterials);
        }
      }
    });

    // Compute local grounding lift so center-normalized GLTF models rest feet-flush on surface
    clone.updateMatrixWorld(true);
    _bounds.makeEmpty();
    try {
      _bounds.setFromObject(clone);
    } catch {
      _bounds.makeEmpty();
    }
    const baseOffsetY = !_bounds.isEmpty()
      ? Math.max(0, -_bounds.min.y)
      : typeof template.userData.chassisClearance === "number"
        ? Math.max(0, template.userData.chassisClearance)
        : 0;
    clone.position.y = baseOffsetY;

    entry.root.add(clone);
    entry.visual = clone;
    entry.baseOffsetY = baseOffsetY;
    entry.hydrated = true;
  }

  private releaseEntry(entry: RenderedNpcEntry) {
    // Dispose cloned GPU skeleton bone textures and per-organism cloned materials
    // without touching shared template geometries or textures.
    entry.root.traverse((node) => {
      if (node instanceof THREE.SkinnedMesh && node.skeleton) {
        node.skeleton.dispose();
      }
    });
    for (const mat of entry.clonedMaterials) {
      mat.dispose();
    }
    entry.clonedMaterials.length = 0;
    entry.root.removeFromParent();
  }

  update(
    npcs: readonly EcosystemNpc[] | undefined,
    templates: ReadonlyMap<string, THREE.Group>,
    dt: number,
    worldTime: number,
    ctx?: NpcRenderContext,
  ) {
    const activeIds = new Set<string>();
    const list = npcs ?? [];
    const validDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.25, dt) : 0;
    const safeTime = Number.isFinite(worldTime) ? worldTime : 0;
    const seed = normalizeCosmosSeed(ctx?.cosmosSeed ?? getActiveCosmosSeed());
    const viewer = ctx?.viewer;

    for (const npc of list) {
      if (!this.isPlanetInRenderRange(npc.planet, viewer)) continue;

      const dead = (npc.hp !== undefined && npc.hp <= 0) || npc.state === "dead";
      const center = planetCenterFor(npc.planet);
      if (center) {
        _up.set(npc.x - center.x, npc.y - center.y, npc.z - center.z);
        if (_up.lengthSq() > 1e-6) _up.normalize();
        else _up.set(0, 1, 0);
      } else {
        _up.set(0, 1, 0);
      }

      if (dead) {
        const prev = this.entries.get(npc.id);
        const hitId = npc.hitId ?? 0;
        if (prev && hitId !== prev.lastHitId) {
          prev.lastHitId = hitId;
          this.onBurst?.(
            { x: npc.x + _up.x * 1.1, y: npc.y + _up.y * 1.1, z: npc.z + _up.z * 1.1 },
            36,
            0xff9857,
            14,
          );
        }
        continue;
      }

      activeIds.add(npc.id);
      const genome = resolveNpcGenome(npc, seed);
      const phenotypeKey = phenotypeSignature(genome);
      let entry = this.entries.get(npc.id);
      const newlyCreated = !entry;
      if (!entry || entry.species !== npc.species || entry.phenotypeKey !== phenotypeKey) {
        if (entry) {
          this.releaseEntry(entry);
          this.entries.delete(npc.id);
        }
        const root = new THREE.Group();
        root.name = `npc-${npc.id}`;
        root.position.set(npc.x, npc.y, npc.z);
        this.group.add(root);
        let hash = 0;
        for (let i = 0; i < npc.id.length; i++) hash = (hash * 31 + npc.id.charCodeAt(i)) | 0;
        entry = {
          id: npc.id,
          species: npc.species,
          phenotypeKey,
          root,
          visual: null,
          baseOffsetY: 0,
          hydrated: false,
          phase: (Math.abs(hash) % 628) / 100,
          lastHitId: npc.hitId ?? 0,
          lastAttackId: npc.attackId ?? 0,
          clonedMaterials: [],
        };
        this.entries.set(npc.id, entry);
      }

      if (!entry.hydrated) {
        this.tryHydrate(entry, templates, genome);
      }

      _targetPos.set(npc.x, npc.y, npc.z);
      if (center) {
        computeSphericalOrientation(npc, center, npc.yaw, _targetQuat);
      } else {
        _targetQuat.setFromAxisAngle(_worldY, npc.yaw);
      }

      const snap = newlyCreated || entry.root.position.distanceTo(_targetPos) > 40 || validDt <= 0;
      if (snap) {
        entry.root.position.copy(_targetPos);
        entry.root.quaternion.copy(_targetQuat);
      } else {
        const posAlpha = 1 - Math.exp(-validDt * 12);
        const rotAlpha = 1 - Math.exp(-validDt * 10);
        entry.root.position.lerp(_targetPos, posAlpha);
        entry.root.quaternion.slerp(_targetQuat, rotAlpha);
      }

      // Scale smoothly by organism biological maturity AND gravity-adapted genome proportions
      const baseScale = 0.45 + 0.55 * Math.max(0.35, Math.min(1, npc.maturity));
      entry.root.scale.set(
        baseScale * genome.scaleX,
        baseScale * genome.scaleY,
        baseScale * genome.scaleZ,
      );

      // Subtle locomotion cadence on top of exact feet-grounding lift
      if (entry.visual) {
        const speed = Math.hypot(npc.vx, npc.vy, npc.vz);
        const moving = speed > 0.4;
        const cadence = moving ? 6.5 : 1.8;
        const amp = moving ? 0.1 : 0.025;
        const t = safeTime * cadence + entry.phase;
        entry.visual.position.y = entry.baseOffsetY + Math.abs(Math.sin(t)) * amp;
        entry.visual.rotation.z =
          npc.state === "stunned"
            ? Math.sin(safeTime * 42) * 0.16
            : moving
              ? Math.sin(t) * 0.045
              : 0;
      }

      const hitId = npc.hitId ?? 0;
      if (hitId !== entry.lastHitId) {
        entry.lastHitId = hitId;
        this.onBurst?.(
          { x: npc.x + _up.x * 1.1, y: npc.y + _up.y * 1.1, z: npc.z + _up.z * 1.1 },
          14,
          npc.disposition === "friendly" ? 0x7dd3fc : 0xffaa66,
          6,
        );
      }
      const attackId = npc.attackId ?? 0;
      if (attackId !== entry.lastAttackId && npc.aim) {
        entry.lastAttackId = attackId;
        this.onAttack?.(
          { x: npc.x + _up.x * 1.35, y: npc.y + _up.y * 1.35, z: npc.z + _up.z * 1.35 },
          npc.aim,
        );
      }
    }

    // Remove out-of-range, despawned, dead, or seed-replaced NPCs cleanly and free cloned GPU resources
    for (const [id, entry] of this.entries) {
      if (!activeIds.has(id)) {
        this.releaseEntry(entry);
        this.entries.delete(id);
      }
    }
  }

  dispose() {
    for (const entry of this.entries.values()) {
      this.releaseEntry(entry);
    }
    this.entries.clear();
    this.group.removeFromParent();
  }
}
