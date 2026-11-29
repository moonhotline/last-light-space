/**
 * 3D Ecosystem NPC Renderer (Canonical Implementation).
 *
 * Mounts ONLY real authored GLTF/GLB assets (`blerk`, `alien1`, `alien2`, `explorer`)
 * hydrated by `InterplanetarySystem.speciesTemplates` / `GameView.astronaut` — never
 * synthesizes primitive placeholder geometry. Computes exact bounding-box grounding lift
 * so feet sit flush on terrain and 3D spherical planet crusts (including `home_globe`),
 * fires hit/kill bursts and attack tracers, and disposes cloned GPU skeletons on despawn.
 */

import * as THREE from "three";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { SOLAR_SYSTEM } from "../shared/celestial";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE } from "../shared/home-planet";
import type { Vec } from "../shared/map";
import type { EcosystemNpc, EcosystemSpecies } from "../shared/types";

interface RenderedNpcEntry {
  id: string;
  species: EcosystemSpecies;
  root: THREE.Group;
  visual: THREE.Object3D | null;
  baseOffsetY: number;
  hydrated: boolean;
  phase: number;
  lastHitId: number;
  lastAttackId: number;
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

  private tryHydrate(
    entry: RenderedNpcEntry,
    templates: ReadonlyMap<string, THREE.Group>,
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

    clone.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
        node.receiveShadow = true;
        node.frustumCulled = true;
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
    // Dispose cloned GPU skeleton bone textures without touching shared template geometries/materials
    entry.root.traverse((node) => {
      if (node instanceof THREE.SkinnedMesh && node.skeleton) {
        node.skeleton.dispose();
      }
    });
    entry.root.removeFromParent();
  }

  update(
    npcs: readonly EcosystemNpc[] | undefined,
    templates: ReadonlyMap<string, THREE.Group>,
    dt: number,
    worldTime: number,
  ) {
    const activeIds = new Set<string>();
    const list = npcs ?? [];
    const validDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.25, dt) : 0;
    const safeTime = Number.isFinite(worldTime) ? worldTime : 0;

    for (const npc of list) {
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
      let entry = this.entries.get(npc.id);
      const newlyCreated = !entry;
      if (!entry || entry.species !== npc.species) {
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
          root,
          visual: null,
          baseOffsetY: 0,
          hydrated: false,
          phase: (Math.abs(hash) % 628) / 100,
          lastHitId: npc.hitId ?? 0,
          lastAttackId: npc.attackId ?? 0,
        };
        this.entries.set(npc.id, entry);
      }

      if (!entry.hydrated) {
        this.tryHydrate(entry, templates);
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

      // Scale smoothly by organism biological maturity (living growth from emergence to adult)
      const scale = 0.45 + 0.55 * Math.max(0.35, Math.min(1, npc.maturity));
      entry.root.scale.setScalar(scale);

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

    // Remove despawned, dead, or seed-replaced NPCs cleanly and free cloned GPU skeletons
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
