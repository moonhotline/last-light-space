/**
 * Living World Renderer (Slice B — Houdini-Style Procedural Rule Graph).
 *
 * Brings the procedural rule systems from `shared/procedural-rules.ts` to life
 * in the Kepler valley right in front of SPAWN without blocking launch pads or
 * existing colliders:
 * - Hydraulic-erosion-informed Glacial River Valley + Stepped Waterfall Shader + Mist
 * - Interactive SDF Auto-Rerouting Road with Stone Bridge Arches & Timber Boardwalks
 * - Single-Draw-Call Wind-Driven Botanical Flora Colonies (`InstancedMesh`)
 * - Single-Draw-Call Surface-Aligned Micro-Fauna Swarm (`InstancedMesh`)
 */

import * as THREE from "three";
import { geothermalRiftInfo, groundAt } from "../shared/map";
import {
  buildEcologyFieldGrid,
  sampleEcologyField,
  type EcologyFieldGrid,
  type EcologyOccluder,
  type MicroHabitat,
} from "../shared/ecological-field";
import {
  applyRoadEarthworksToHeight,
  buildRoadEarthworkProfile,
  generateRoadsideFixtures,
  sampleCorridorClearance,
  sampleRoadEarthwork,
  type RoadEarthworkProfile,
  type RoadsideFixture,
} from "../shared/road-earthworks";
import {
  createMicroFaunaSwarm,
  propagateFloraColony,
  runHydraulicErosion,
  solveSdfConstrainedRoad,
  stepMicroFaunaSwarm,
  type ColonyInstance,
  type ColonySeed,
  type ErosionResult,
  type FloraSpecies,
  type LightAttractor,
  type MicroFaunaAgent,
  type RoadNode,
  type RoadObstacle,
  type RoadSolution,
  type SurfaceSample,
} from "../shared/procedural-rules";

export interface LivingWorldEnv {
  windX: number;
  windZ: number;
  sunDir: THREE.Vector3;
  skyColor: THREE.Color;
  snowCover: number;
  wetness: number;
  nightLampIntensity: number;
  lightAttractors: LightAttractor[];
}

export interface LivingWorldStats {
  erodedVolume: number;
  maxWaterFlow: number;
  roadNodes: number;
  bridgeSpans: number;
  boardwalkSpans: number;
  reroutedObstacles: number;
  obstacleCount: number;
  colonySeeds: number;
  floraInstances: number;
  microFaunaCount: number;
  flyingCount: number;
  perchedCount: number;
  crawlingCount: number;
  earthworkCutFillCells: number;
  roadsideFixtures: number;
  shadeFernCount: number;
  thermalFungiCount: number;
  dryScreeCount: number;
  sunMeadowCount: number;
  drawCallsEstimate: number;
}

export interface LivingWorldOptions {
  obstacleTemplate?: THREE.Object3D | null;
  extraOccluders?: ReadonlyArray<EcologyOccluder>;
}

const MAX_FLORA_INSTANCES = 512;
const MICRO_FAUNA_COUNT = 48;

// Valley layout centered north of SPAWN (0, 355), clear of pads and lore stones
const ROAD_START = { x: 5.5, z: 323 };
const ROAD_END = { x: -2.0, z: 271 };
const PLUNGE_POOL = { x: 20.5, z: 298.5, radius: 6.2 };

interface SplinePoint {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  halfWidth: number;
}

// Reusable scratch math objects (zero per-frame heap churn)
const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();

function orientToNormal(
  nx: number,
  ny: number,
  nz: number,
  yaw: number,
  out: THREE.Quaternion,
): void {
  _up.set(nx, ny, nz);
  if (_up.lengthSq() > 1e-8) _up.normalize();
  else _up.set(0, 1, 0);

  const rx = Math.abs(_up.y) < 0.92 ? 0 : 1;
  const ry = Math.abs(_up.y) < 0.92 ? 1 : 0;
  _east.set(ry * _up.z, -rx * _up.z, rx * _up.y - ry * _up.x);
  if (_east.lengthSq() > 1e-8) _east.normalize();
  else _east.set(1, 0, 0);
  _north.crossVectors(_up, _east).normalize();
  _forward
    .set(0, 0, 0)
    .addScaledVector(_east, Math.sin(yaw))
    .addScaledVector(_north, Math.cos(yaw))
    .normalize();
  _right.crossVectors(_up, _forward).normalize();
  _basis.makeBasis(_right, _up, _forward);
  out.setFromRotationMatrix(_basis);
}

function hash01(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function sampleTerrainNormal(x: number, z: number): SurfaceSample {
  const eps = 0.7;
  const y = groundAt(x, z);
  const hx = groundAt(x + eps, z) - groundAt(x - eps, z);
  const hz = groundAt(x, z + eps) - groundAt(x, z - eps);
  const nx = -hx / (2 * eps);
  const ny = 1;
  const nz = -hz / (2 * eps);
  const len = Math.hypot(nx, ny, nz) || 1;
  return { y, nx: nx / len, ny: ny / len, nz: nz / len };
}

function sampleTerrainSlope(x: number, z: number): number {
  const eps = 0.8;
  const gx = (groundAt(x + eps, z) - groundAt(x - eps, z)) / (2 * eps);
  const gz = (groundAt(x, z + eps) - groundAt(x, z - eps)) / (2 * eps);
  return Math.hypot(gx, gz);
}

/**
 * Builds a sleek multi-blade arched botanical frond rosette (zero spheres/cones)
 * with per-vertex wind bend weight (`aBendWeight`) and blade phase (`aBladePhase`).
 */
function createBotanicalFrondGeometry(): THREE.BufferGeometry {
  const bladeCount = 7;
  const segs = 5;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const bendWeights: number[] = [];
  const bladePhases: number[] = [];
  const indices: number[] = [];

  for (let b = 0; b < bladeCount; b++) {
    const az = (b / bladeCount) * Math.PI * 2 + (b % 2) * 0.22;
    const cosA = Math.cos(az);
    const sinA = Math.sin(az);
    const bladeLen = 1.05 + (b % 3) * 0.26;
    const bladeWidth = 0.17 + (b % 2) * 0.04;
    const droop = 0.42 + (b % 3) * 0.14;
    const baseIdx = positions.length / 3;

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const reach = t * bladeLen * (0.55 + droop * t * 0.65);
      const height = Math.sin(t * Math.PI * 0.78) * bladeLen * 0.92;
      const halfW = bladeWidth * Math.sin(Math.pow(t, 0.75) * Math.PI) * 0.95 + (1 - t) * 0.03;

      const cx = cosA * reach;
      const cz = sinA * reach;
      const sideX = -sinA * halfW;
      const sideZ = cosA * halfW;

      // Left edge vertex, Right edge vertex
      positions.push(cx - sideX, height, cz - sideZ);
      positions.push(cx + sideX, height, cz + sideZ);

      // Upward-and-outward curved leaf normal
      const nx = cosA * 0.35;
      const ny = 0.92;
      const nz = sinA * 0.35;
      normals.push(nx, ny, nz, nx, ny, nz);

      uvs.push(0, t, 1, t);
      const w = t * t;
      bendWeights.push(w, w);
      const ph = b * 0.91;
      bladePhases.push(ph, ph);
    }

    for (let s = 0; s < segs; s++) {
      const row0 = baseIdx + s * 2;
      const row1 = row0 + 2;
      indices.push(row0, row0 + 1, row1);
      indices.push(row0 + 1, row1 + 1, row1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute("aBendWeight", new THREE.Float32BufferAttribute(bendWeights, 1));
  geo.setAttribute("aBladePhase", new THREE.Float32BufferAttribute(bladePhases, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a sleek gossamer winged micro-fauna silhouette (body + forewings + hindwings)
 * with `aWingSide` (-1 left, +1 right, 0 body) and `aWingSpan` (0..1) attributes.
 */
function createMicroFaunaGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const wingSides: number[] = [];
  const wingSpans: number[] = [];
  const indices: number[] = [];

  const pushTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    side: number,
    spanA: number,
    spanB: number,
    spanC: number,
  ) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c);
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    wingSides.push(side, side, side);
    wingSpans.push(spanA, spanB, spanC);
    indices.push(base, base + 1, base + 2);
  };

  // Slender tapered diamond body along +Z forward
  pushTri([0, 0.02, 0.24], [-0.045, 0, 0.04], [0.045, 0, 0.04], 0, 0, 0, 0);
  pushTri([-0.045, 0, 0.04], [0, 0.01, -0.30], [0.045, 0, 0.04], 0, 0, 0, 0);

  // Swept gossamer left & right forewings
  pushTri([-0.03, 0.02, 0.08], [-0.42, 0.04, 0.14], [-0.34, 0.03, -0.04], -1, 0.05, 1.0, 0.85);
  pushTri([-0.03, 0.02, 0.08], [-0.34, 0.03, -0.04], [-0.03, 0.01, -0.03], -1, 0.05, 0.85, 0.05);

  pushTri([0.03, 0.02, 0.08], [0.34, 0.03, -0.04], [0.42, 0.04, 0.14], 1, 0.05, 0.85, 1.0);
  pushTri([0.03, 0.02, 0.08], [0.03, 0.01, -0.03], [0.34, 0.03, -0.04], 1, 0.05, 0.05, 0.85);

  // Swept hindwings
  pushTri([-0.03, 0.015, -0.02], [-0.32, 0.03, -0.06], [-0.22, 0.02, -0.20], -1, 0.05, 0.8, 0.65);
  pushTri([-0.03, 0.015, -0.02], [-0.22, 0.02, -0.20], [-0.02, 0.01, -0.14], -1, 0.05, 0.65, 0.05);

  pushTri([0.03, 0.015, -0.02], [0.22, 0.02, -0.20], [0.32, 0.03, -0.06], 1, 0.05, 0.65, 0.8);
  pushTri([0.03, 0.015, -0.02], [0.02, 0.01, -0.14], [0.22, 0.02, -0.20], 1, 0.05, 0.05, 0.65);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("aWingSide", new THREE.Float32BufferAttribute(wingSides, 1));
  geo.setAttribute("aWingSpan", new THREE.Float32BufferAttribute(wingSpans, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Creates a weathered geological basalt monolith/boulder outcrop (angular rock
 * facets with deterministic rock cleavage) for obstacles when no GLTF template
 * is supplied.
 */
function createGeologicalBoulderGeometry(radius: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius * 0.92, 2);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;
    const ridge =
      0.78 +
      0.18 * Math.sin(nx * 4.3 + seed) * Math.cos(nz * 3.7 - seed * 0.5) +
      0.12 * Math.cos(ny * 5.1 + nx * 2.9 + seed * 1.3);
    const ySquash = ny < 0 ? 0.55 : 0.88;
    pos.setXYZ(i, vx * ridge, vy * ridge * ySquash, vz * ridge);
  }
  geo.computeVertexNormals();
  return geo;
}

export class LivingWorldRenderer {
  readonly group = new THREE.Group();
  readonly erosion: ErosionResult;

  private readonly riverSpline: SplinePoint[] = [];
  private readonly riverMesh: THREE.Mesh;
  private readonly waterfallMesh: THREE.Mesh;
  private readonly waterMaterials: THREE.ShaderMaterial[] = [];
  private readonly mistPoints: THREE.Points;
  private readonly mistMaterial: THREE.ShaderMaterial;

  private readonly roadGroup = new THREE.Group();
  private readonly roadPathMaterial: THREE.ShaderMaterial;
  private readonly earthworkMaterial: THREE.ShaderMaterial;
  private readonly fixturePostMaterial: THREE.MeshStandardMaterial;
  private readonly fixtureLanternMaterial: THREE.MeshStandardMaterial;
  private readonly bridgeStoneMaterial: THREE.MeshStandardMaterial;
  private readonly timberMaterial: THREE.MeshStandardMaterial;
  private readonly boulderMaterial: THREE.MeshStandardMaterial;
  private obstacleTemplate: THREE.Object3D | null;
  private readonly obstacles: RoadObstacle[] = [];
  private readonly extraOccluders: EcologyOccluder[];
  private roadSolution: RoadSolution;
  private roadEarthworks: RoadEarthworkProfile;
  private roadsideFixtures: RoadsideFixture[] = [];
  private earthworkCutFillCells = 0;
  private ecologyField: EcologyFieldGrid;
  private habitatCounts: Record<MicroHabitat, number> = {
    shade_fern: 0,
    thermal_fungi: 0,
    dry_scree: 0,
    sun_meadow: 0,
  };

  private readonly colonySeeds: ColonySeed[] = [];
  private floraInstances: ColonyInstance[] = [];
  private readonly floraMesh: THREE.InstancedMesh;
  private readonly floraMaterial: THREE.ShaderMaterial;
  private readonly floraMetaAttr: THREE.InstancedBufferAttribute;

  private readonly fauna: MicroFaunaAgent[];
  private readonly faunaMesh: THREE.InstancedMesh;
  private readonly faunaMaterial: THREE.ShaderMaterial;
  private readonly faunaStateAttr: THREE.InstancedBufferAttribute;

  private readonly maxWaterFlow: number;
  private disposed = false;

  constructor(scene: THREE.Scene, options?: LivingWorldOptions) {
    this.group.name = "living-world-procedural-valley";
    this.obstacleTemplate = options?.obstacleTemplate ?? null;

    // 1. Run genuine hydraulic & thermal erosion on a local valley heightfield patch
    this.erosion = this.computeValleyErosion();
    let maxFlux = 0;
    for (let i = 0; i < this.erosion.waterFlow.length; i++) {
      if (this.erosion.waterFlow[i] > maxFlux) maxFlux = this.erosion.waterFlow[i];
    }
    this.maxWaterFlow = maxFlux;

    // 2. Build glacial river valley spline, water ribbon, waterfall cascade, and plunge mist
    this.buildRiverSpline();
    this.riverMesh = this.buildWaterRibbonMesh(false);
    this.riverMesh.name = "glacial-valley-river";
    this.group.add(this.riverMesh);

    this.waterfallMesh = this.buildWaterfallCascadeMesh();
    this.waterfallMesh.name = "glacial-cliff-waterfall";
    this.group.add(this.waterfallMesh);

    const mist = this.buildWaterfallMist();
    this.mistPoints = mist.points;
    this.mistMaterial = mist.material;
    this.group.add(this.mistPoints);

    // 3. Shared structural materials for SDF roads, earthworks, fixtures, bridges, and boardwalks
    this.extraOccluders = options?.extraOccluders ? [...options.extraOccluders] : [];
    this.roadPathMaterial = this.createRoadShaderMaterial();
    this.earthworkMaterial = this.createEarthworkShaderMaterial();
    this.fixturePostMaterial = new THREE.MeshStandardMaterial({
      color: 0x3b4248,
      roughness: 0.65,
      metalness: 0.48,
    });
    this.fixtureLanternMaterial = new THREE.MeshStandardMaterial({
      color: 0xffd28a,
      emissive: 0xffa642,
      emissiveIntensity: 0.85,
      roughness: 0.35,
      metalness: 0.1,
    });
    this.bridgeStoneMaterial = new THREE.MeshStandardMaterial({
      color: 0x8d959e,
      roughness: 0.84,
      metalness: 0.08,
    });
    this.timberMaterial = new THREE.MeshStandardMaterial({
      color: 0x7b5b43,
      roughness: 0.88,
      metalness: 0.04,
    });
    this.boulderMaterial = new THREE.MeshStandardMaterial({
      color: 0x5c6672,
      roughness: 0.9,
      metalness: 0.06,
      flatShading: true,
    });

    this.roadGroup.name = "sdf-road-bridge-boardwalk";
    this.group.add(this.roadGroup);

    // Seed 1 natural boulder near the southern approach bank
    this.obstacles.push({
      id: "valley_boulder_0",
      x: 9.8,
      z: 311.5,
      radius: 1.85,
      kind: "boulder",
    });
    this.roadSolution = this.solveRoad();
    this.roadEarthworks = this.buildEarthworks();
    this.ecologyField = this.buildEcologyField();
    this.rebuildRoadMeshes();

    // 4. Wind-driven botanical flora colonies (1 draw call InstancedMesh)
    const floraGeo = createBotanicalFrondGeometry();
    this.floraMetaAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(MAX_FLORA_INSTANCES * 4),
      4,
    );
    floraGeo.setAttribute("aInstanceMeta", this.floraMetaAttr);
    this.floraMaterial = this.createFloraShaderMaterial();
    this.floraMesh = new THREE.InstancedMesh(
      floraGeo,
      this.floraMaterial,
      MAX_FLORA_INSTANCES,
    );
    this.floraMesh.name = "wind-driven-flora-colonies";
    this.floraMesh.frustumCulled = false;
    this.group.add(this.floraMesh);

    // Start with 2 scenic colonies framing the valley stream & stone bridge
    this.colonySeeds.push(
      { x: 11.5, z: 308.5, species: "sun_frond", age: 1.25 },
      { x: -10.5, z: 289.5, species: "frost_fern", age: 1.15 },
    );
    this.rebuildFloraColonies();

    // 5. Surface-aligned micro-fauna swarm (1 draw call InstancedMesh)
    const faunaGeo = createMicroFaunaGeometry();
    this.faunaStateAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(MICRO_FAUNA_COUNT * 4),
      4,
    );
    faunaGeo.setAttribute("aFaunaState", this.faunaStateAttr);
    this.faunaMaterial = this.createMicroFaunaShaderMaterial();
    this.faunaMesh = new THREE.InstancedMesh(
      faunaGeo,
      this.faunaMaterial,
      MICRO_FAUNA_COUNT,
    );
    this.faunaMesh.name = "surface-aligned-micro-fauna";
    this.faunaMesh.frustumCulled = false;
    this.group.add(this.faunaMesh);

    this.fauna = createMicroFaunaSwarm(
      { x: 4, z: 298 },
      MICRO_FAUNA_COUNT,
      this.sampleSurface,
      2026,
    );
    this.syncMicroFaunaInstances(0);

    scene.add(this.group);
  }

  private computeValleyErosion(): ErosionResult {
    const gridW = 48;
    const gridH = 48;
    const initial = new Float32Array(gridW * gridH);
    for (let gy = 0; gy < gridH; gy++) {
      const worldZ = 266 + (gy / (gridH - 1)) * 68;
      for (let gx = 0; gx < gridW; gx++) {
        const worldX = -46 + (gx / (gridW - 1)) * 92;
        initial[gy * gridW + gx] = groundAt(worldX, worldZ);
      }
    }
    return runHydraulicErosion(initial, gridW, gridH, {
      seed: 2026,
      droplets: 900,
      maxLifetime: 44,
      erosionRadius: 2,
      thermalIterations: 4,
    });
  }

  private buildRiverSpline(): void {
    const controlPts = [
      new THREE.Vector3(21.5, 0, 298.8),
      new THREE.Vector3(14.5, 0, 297.5),
      new THREE.Vector3(5.5, 0, 296.4),
      new THREE.Vector3(-4.0, 0, 297.6),
      new THREE.Vector3(-13.5, 0, 299.2),
      new THREE.Vector3(-22.5, 0, 293.0),
      new THREE.Vector3(-31.0, 0, 280.0),
    ];
    const curve = new THREE.CatmullRomCurve3(controlPts, false, "centripetal", 0.5);
    const steps = 48;
    const rawPts = curve.getPoints(steps);

    let prevY = groundAt(rawPts[0].x, rawPts[0].z) + 0.55;
    for (let i = 0; i <= steps; i++) {
      const p = rawPts[i];
      const prev = rawPts[Math.max(0, i - 1)];
      const next = rawPts[Math.min(steps, i + 1)];
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      const gy = groundAt(p.x, p.z);
      // Smooth gentle water surface slightly above terrain bed
      const targetY = Math.max(gy + 0.34, Math.min(prevY, gy + 0.65));
      prevY = targetY;
      const u = i / steps;
      const plungeFlare = Math.exp(-u * u * 18) * 1.9;
      this.riverSpline.push({
        x: p.x,
        y: targetY,
        z: p.z,
        tx: dx / len,
        tz: dz / len,
        halfWidth: 4.8 + Math.sin(u * Math.PI) * 1.1 + plungeFlare,
      });
    }
  }

  readonly sampleWaterDepth = (x: number, z: number): number => {
    let bestDist = Infinity;
    let bestHalfWidth = 5.0;

    for (let i = 0; i < this.riverSpline.length; i++) {
      const sp = this.riverSpline[i];
      const d = Math.hypot(x - sp.x, z - sp.z);
      if (d < bestDist) {
        bestDist = d;
        bestHalfWidth = sp.halfWidth;
      }
    }

    const poolDist = Math.hypot(x - PLUNGE_POOL.x, z - PLUNGE_POOL.z);
    let depth = 0;
    if (poolDist < PLUNGE_POOL.radius) {
      const t = 1 - poolDist / PLUNGE_POOL.radius;
      depth = Math.max(depth, 0.95 * t * t);
    }

    if (bestDist < bestHalfWidth) {
      const norm = bestDist / bestHalfWidth;
      // Deep central channel (>0.35m) for stone bridge + shallow wet banks (0.05..0.35m) for boardwalk
      if (norm < 0.52) {
        const c = 1 - (norm / 0.52) * 0.48;
        depth = Math.max(depth, 0.88 * c);
      } else {
        const bankT = 1 - (norm - 0.52) / 0.48;
        depth = Math.max(depth, 0.34 * bankT);
      }
    }
    return depth;
  };

  readonly sampleSurface = (x: number, z: number): SurfaceSample => {
    // Check if near an elevated bridge or boardwalk deck so micro-fauna can perch on them
    if (this.roadSolution) {
      const nodes = this.roadSolution.nodes;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.kind === "path") continue;
        const d = Math.hypot(x - n.x, z - n.z);
        if (d < n.width * 0.52) {
          return { y: n.y + 0.04, nx: 0, ny: 1, nz: 0 };
        }
      }
    }
    return sampleTerrainNormal(x, z);
  };

  private createWaterShaderMaterial(isWaterfall: boolean): THREE.ShaderMaterial {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.45, 0.72, -0.52).normalize() },
        uSkyColor: { value: new THREE.Color(0x8bc3ea) },
        uWetness: { value: 0.35 },
        uSnowCover: { value: 0.1 },
        uNightFactor: { value: 0.0 },
        uIsWaterfall: { value: isWaterfall ? 1.0 : 0.0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: `
        attribute float aBankFade;
        uniform float uTime;
        uniform float uIsWaterfall;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vBankFade;

        void main() {
          vUv = uv;
          vBankFade = aBankFade;
          vec3 p = position;
          float speed = mix(1.4, 4.8, uIsWaterfall);
          float amp = mix(0.055, 0.14, uIsWaterfall);
          float wave1 = sin(uv.y * 14.0 - uTime * speed + uv.x * 5.0);
          float wave2 = cos(uv.y * 23.0 - uTime * speed * 1.45 - uv.x * 9.0);
          p.y += (wave1 * 0.6 + wave2 * 0.4) * amp * aBankFade;

          vec4 worldPos = modelMatrix * vec4(p, 1.0);
          vWorldPos = worldPos.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSkyColor;
        uniform float uWetness;
        uniform float uSnowCover;
        uniform float uNightFactor;
        uniform float uIsWaterfall;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vBankFade;

        float waveNoise(vec2 p) {
          return sin(p.x * 3.7 + cos(p.y * 2.9)) * 0.5 + 0.5;
        }

        void main() {
          float flowSpeed = mix(0.95, 3.6, uIsWaterfall);
          float flowTileY = mix(72.0, 12.0, uIsWaterfall);
          vec2 flowA = vec2(vUv.x * 4.5, vUv.y * flowTileY - uTime * flowSpeed);
          vec2 flowB = vec2(vUv.x * 7.5 + 1.3, vUv.y * (flowTileY * 1.58) - uTime * flowSpeed * 1.35);

          float nA = waveNoise(flowA);
          float nB = waveNoise(flowB);
          float ripple = (nA * 0.55 + nB * 0.45) * 2.0 - 1.0;

          vec3 N = normalize(vWorldNormal + vec3(ripple * 0.18, 0.0, (nB - nA) * 0.22));
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          // Schlick Fresnel sky reflection
          float ndotv = clamp(dot(N, V), 0.0, 1.0);
          float fresnel = 0.04 + 0.96 * pow(max(1e-5, 1.0 - ndotv), 4.2);

          vec3 deepCol = mix(vec3(0.015, 0.11, 0.20), vec3(0.03, 0.22, 0.34), vBankFade);
          vec3 shallowCol = vec3(0.05, 0.30, 0.42);
          vec3 baseWater = mix(shallowCol, deepCol, smoothstep(0.14, 0.78, vBankFade));

          vec3 skyReflect = mix(uSkyColor * 0.72, vec3(0.32, 0.56, 0.74), 0.18);
          vec3 col = mix(baseWater, skyReflect, fresnel * (0.58 + uWetness * 0.22));

          // Sun specular glints
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 1e-5), mix(128.0, 48.0, uIsWaterfall));
          col += vec3(1.0, 0.95, 0.84) * spec * 1.25;

          // Crisp shoreline foam & waterfall whitewater streaks
          float bankDist = min(vUv.x, 1.0 - vUv.x);
          float shoreEdge = (1.0 - smoothstep(0.02, 0.16, bankDist)) * smoothstep(0.0, 0.05, bankDist);
          float foamPattern = smoothstep(0.48, 0.84, nA * 0.6 + nB * 0.55);
          float shoreFoam = shoreEdge * (0.28 + 0.55 * foamPattern);

          float cascadeFoam = uIsWaterfall * (
            0.22 +
            0.48 * smoothstep(0.38, 0.78, nA * 0.55 + nB * 0.55) +
            0.35 * smoothstep(0.76, 1.0, vUv.y)
          );
          float foam = clamp(shoreFoam + cascadeFoam + uSnowCover * shoreEdge * 0.18, 0.0, 1.0);
          vec3 foamCol = mix(vec3(0.88, 0.95, 1.0), vec3(0.24, 0.36, 0.52), uNightFactor);
          col = mix(col, foamCol, foam * 0.78);
          col *= mix(1.0, 0.28, uNightFactor);

          // Seamless bank and stream-end alpha feathering (eliminates hard polygon edges)
          float bankFeather = smoothstep(0.0, 0.18, bankDist);
          float endFeather = smoothstep(0.0, 0.08, vUv.y) * smoothstep(0.0, 0.08, 1.0 - vUv.y);
          float alpha = mix(0.68, 0.93, vBankFade) * bankFeather * endFeather;
          alpha = clamp(alpha + foam * 0.22 * bankFeather * endFeather, 0.0, 0.96);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.waterMaterials.push(mat);
    return mat;
  }

  private buildWaterRibbonMesh(isWaterfall: boolean): THREE.Mesh {
    const crossSegs = 8;
    const lenSegs = this.riverSpline.length - 1;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const bankFade: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= lenSegs; i++) {
      const sp = this.riverSpline[i];
      const rx = -sp.tz;
      const rz = sp.tx;
      const vCoord = i / lenSegs;

      for (let j = 0; j <= crossSegs; j++) {
        const uCoord = j / crossSegs;
        const offset = (uCoord * 2 - 1) * sp.halfWidth;
        const wx = sp.x + rx * offset;
        const wz = sp.z + rz * offset;
        const centerFade = 1 - Math.abs(uCoord * 2 - 1);
        const wy = sp.y - (1 - centerFade) * 0.12;

        positions.push(wx, wy, wz);
        normals.push(0, 1, 0);
        uvs.push(uCoord, vCoord);
        bankFade.push(centerFade);
      }
    }

    const rowStride = crossSegs + 1;
    for (let i = 0; i < lenSegs; i++) {
      for (let j = 0; j < crossSegs; j++) {
        const a = i * rowStride + j;
        const b = a + 1;
        const c = a + rowStride;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute("aBankFade", new THREE.Float32BufferAttribute(bankFade, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    return new THREE.Mesh(geo, this.createWaterShaderMaterial(isWaterfall));
  }

  private buildWaterfallCascadeMesh(): THREE.Mesh {
    const steps = 26;
    const crossSegs = 6;
    const startX = 43.0;
    const startZ = 302.0;
    const endX = PLUNGE_POOL.x;
    const endZ = PLUNGE_POOL.z;
    const poolY = this.riverSpline[0].y;

    const positions: number[] = [];
    const uvs: number[] = [];
    const bankFade: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const cx = startX + (endX - startX) * t;
      const cz = startZ + (endZ - startZ) * t + Math.sin(t * Math.PI) * 1.3;
      const gy = groundAt(cx, cz);
      // Stepped cascade ledges pouring smoothly into the plunge pool
      const ledgePulse = Math.sin(t * Math.PI * 3.0) * 0.35 * (1 - t);
      const cy = Math.max(poolY - 0.1, gy + 0.55 + ledgePulse);
      const halfW = 2.6 + t * 2.4;

      const tx = endX - startX;
      const tz = endZ - startZ;
      const tLen = Math.hypot(tx, tz) || 1;
      const rx = -tz / tLen;
      const rz = tx / tLen;

      for (let j = 0; j <= crossSegs; j++) {
        const u = j / crossSegs;
        const offset = (u * 2 - 1) * halfW;
        const fade = 1 - Math.abs(u * 2 - 1);
        positions.push(cx + rx * offset, cy, cz + rz * offset);
        uvs.push(u, t);
        bankFade.push(fade);
      }
    }

    const rowStride = crossSegs + 1;
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < crossSegs; j++) {
        const a = i * rowStride + j;
        const b = a + 1;
        const c = a + rowStride;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute("aBankFade", new THREE.Float32BufferAttribute(bankFade, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    return new THREE.Mesh(geo, this.createWaterShaderMaterial(true));
  }

  private buildWaterfallMist(): {
    points: THREE.Points;
    material: THREE.ShaderMaterial;
  } {
    const count = 110;
    const poolY = this.riverSpline[0].y;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const a = hash01(i, 1.9) * Math.PI * 2;
      const r = hash01(i, 3.7) * 4.8;
      positions[i * 3] = PLUNGE_POOL.x + Math.cos(a) * r;
      positions[i * 3 + 1] = poolY + 0.3 + hash01(i, 5.1) * 1.6;
      positions[i * 3 + 2] = PLUNGE_POOL.z + Math.sin(a) * r;
      seeds[i] = hash01(i, 8.3);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uWindVec: { value: new THREE.Vector2(1.0, 0.3) },
        uSkyColor: { value: new THREE.Color(0xdaf0ff) },
      },
      transparent: true,
      depthWrite: false,
      vertexShader: `
        attribute float aSeed;
        uniform float uTime;
        uniform vec2 uWindVec;
        varying float vAlpha;

        void main() {
          float life = fract(uTime * (0.28 + aSeed * 0.22) + aSeed);
          vec3 p = position;
          p.y += life * (4.8 + aSeed * 3.2);
          p.x += uWindVec.x * life * 3.2 + sin(uTime * 1.5 + aSeed * 12.0) * 0.9 * life;
          p.z += uWindVec.y * life * 3.2 + cos(uTime * 1.3 + aSeed * 15.0) * 0.9 * life;

          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(1.0, -mv.z);
          float fade = sin(life * 3.14159265) * (1.0 - smoothstep(85.0, 180.0, dist));
          vAlpha = fade * 0.42;
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((280.0 / dist) * (0.7 + life * 1.35), 2.0, 34.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uSkyColor;
        varying float vAlpha;

        void main() {
          if (vAlpha <= 0.005) discard;
          vec2 uv = (gl_PointCoord - 0.5) * 2.0;
          float d = length(uv);
          if (d >= 1.0) discard;
          float soft = pow(max(1e-5, 1.0 - d), 2.1);
          vec3 col = mix(vec3(0.92, 0.97, 1.0), uSkyColor, 0.3);
          gl_FragColor = vec4(col, soft * vAlpha);
        }
      `,
    });

    const points = new THREE.Points(geo, material);
    points.name = "waterfall-plunge-mist";
    points.frustumCulled = false;
    return { points, material };
  }

  private createRoadShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.45, 0.72, -0.52).normalize() },
        uWetness: { value: 0.25 },
        uSnowCover: { value: 0.1 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform float uWetness;
        uniform float uSnowCover;
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;

        void main() {
          // Procedural weathered flagstone pattern with subtle mortar seams
          vec2 tile = vec2(vUv.x * 3.0, vUv.y * 18.0);
          vec2 cell = floor(tile);
          vec2 f = fract(tile);
          float seam = smoothstep(0.04, 0.09, min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)));
          float tone = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);

          vec3 stoneA = vec3(0.42, 0.45, 0.49);
          vec3 stoneB = vec3(0.55, 0.56, 0.58);
          vec3 mortar = vec3(0.24, 0.26, 0.29);
          vec3 albedo = mix(mortar, mix(stoneA, stoneB, tone), seam);

          // Curb edge trim
          float edge = 1.0 - smoothstep(0.0, 0.12, min(vUv.x, 1.0 - vUv.x));
          albedo = mix(albedo, vec3(0.62, 0.65, 0.68), edge * 0.45);

          // Snow dusting along road shoulders and surface
          float snowMask = clamp(uSnowCover * (0.45 + edge * 0.7), 0.0, 0.92);
          albedo = mix(albedo, vec3(0.90, 0.95, 0.99), snowMask);

          // Wetness darkens stone and adds specular sheen
          albedo *= mix(1.0, 0.68, uWetness * (1.0 - snowMask));

          vec3 N = length(vWorldNormal) > 1e-5 ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
          vec3 L = normalize(uSunDir);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float ndotl = max(dot(N, L), 0.0);
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 1e-5), 48.0) * uWetness * 0.45;

          vec3 col = albedo * (0.38 + ndotl * 0.72) + vec3(0.85, 0.92, 1.0) * spec;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  private solveRoad(): RoadSolution {
    return solveSdfConstrainedRoad(
      ROAD_START,
      ROAD_END,
      this.obstacles,
      groundAt,
      this.sampleWaterDepth,
      { samples: 44, iterations: 96, roadWidth: 3.4, margin: 1.25 },
    );
  }

  private buildEarthworks(): RoadEarthworkProfile {
    const profile = buildRoadEarthworkProfile(this.roadSolution.nodes, {
      shoulderWidth: 1.45,
      cutSlopeWidth: 3.8,
      fillSlopeWidth: 4.8,
      clearancePadding: 1.25,
      gradeSmoothPasses: 4,
    });
    this.roadsideFixtures = generateRoadsideFixtures(profile, {
      gap: 7.5,
      startOffset: 3.2,
      endOffset: 3.2,
      lateralInset: 0.72,
      paired: false,
      obstacles: this.obstacles,
      sampleGroundY: groundAt,
      sampleWaterDepth: this.sampleWaterDepth,
    });
    return profile;
  }

  private buildEcologyField(): EcologyFieldGrid {
    const occluders: EcologyOccluder[] = [
      ...this.extraOccluders,
      ...this.obstacles.map((o) => ({
        x: o.x,
        z: o.z,
        radius: o.radius,
        kind: o.kind === "tree" ? ("tree" as const) : ("boulder" as const),
      })),
    ];
    return buildEcologyFieldGrid({
      width: 48,
      height: 48,
      minX: -46,
      minZ: 266,
      maxX: 46,
      maxZ: 334,
      occluders,
      waterFlow: this.erosion.waterFlow,
      waterFlowWidth: this.erosion.width,
      waterFlowHeight: this.erosion.height,
      sampleWaterDepth: this.sampleWaterDepth,
      sampleGeothermalHeat: (x, z) => geothermalRiftInfo(x, z).intensity,
      sampleCorridorClearance: (x, z) => sampleCorridorClearance(this.roadEarthworks, x, z),
      seed: 2026,
    });
  }

  private createEarthworkShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.45, 0.72, -0.52).normalize() },
        uSnowCover: { value: 0.1 },
        uWetness: { value: 0.25 },
        uNightFactor: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      vertexShader: `
        attribute float aEdgeAlpha;
        attribute float aCutFill; // -1 cut rock, 0 verge, +1 fill berm
        varying float vEdgeAlpha;
        varying float vCutFill;
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        void main() {
          vEdgeAlpha = aEdgeAlpha;
          vCutFill = aCutFill;
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform float uSnowCover;
        uniform float uWetness;
        uniform float uNightFactor;
        varying float vEdgeAlpha;
        varying float vCutFill;
        varying vec2 vUv;
        varying vec3 vWorldNormal;

        float ewHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        void main() {
          float grain = ewHash(floor(vUv * vec2(16.0, 64.0)));
          vec3 verge = vec3(0.32, 0.36, 0.34);
          vec3 cutRock = vec3(0.40, 0.44, 0.49);
          vec3 fillEarth = vec3(0.38, 0.34, 0.29);
          vec3 albedo = mix(verge, fillEarth, clamp(vCutFill, 0.0, 1.0));
          albedo = mix(albedo, cutRock, clamp(-vCutFill, 0.0, 1.0));
          albedo *= 0.88 + grain * 0.22;

          // Subtle gravel curb band hugging road edges
          float snowMask = clamp(uSnowCover * (0.68 + 0.22 * grain), 0.0, 0.90);
          albedo = mix(albedo, vec3(0.86, 0.92, 0.98), snowMask);
          albedo *= mix(1.0, 0.68, uWetness * (1.0 - snowMask));

          vec3 N = length(vWorldNormal) > 1e-5 ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
          vec3 L = normalize(uSunDir);
          float ndotl = max(dot(N, L), 0.0);
          float dayScale = mix(1.0, 0.24, clamp(uNightFactor, 0.0, 1.0));
          vec3 col = albedo * (0.42 + ndotl * 0.68) * dayScale;
          float alpha = smoothstep(0.0, 0.42, vEdgeAlpha);
          if (alpha < 0.02) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }

  private buildEarthworkCorridorMesh(): void {
    const stations = this.roadEarthworks.stations;
    if (stations.length < 2) {
      this.earthworkCutFillCells = 0;
      return;
    }

    const positions: number[] = [];
    const uvs: number[] = [];
    const edgeAlphas: number[] = [];
    const cutFills: number[] = [];
    const indices: number[] = [];

    // 7-point smooth spline-aligned cross-section: outer toe -> shoulder -> roadbed -> center -> roadbed -> shoulder -> outer toe
    const profileOffsets = [-1.0, -0.58, -0.34, 0.0, 0.34, 0.58, 1.0];
    const profileAlphas = [0.0, 0.72, 1.0, 1.0, 1.0, 0.72, 0.0];
    const rowStride = profileOffsets.length;
    let modifiedCells = 0;

    let i = 0;
    while (i < stations.length) {
      if (stations[i].kind !== "path") {
        i++;
        continue;
      }
      const runStart = i;
      while (i < stations.length && stations[i].kind === "path") {
        i++;
      }
      const runEnd = i - 1;
      if (runEnd <= runStart) continue;

      const baseVert = positions.length / 3;
      const runCount = runEnd - runStart + 1;

      for (let k = runStart; k <= runEnd; k++) {
        const st = stations[k];
        const halfW = st.width * 0.5;
        const maxSpan = halfW + this.roadEarthworks.shoulderWidth + Math.max(this.roadEarthworks.cutSlopeWidth, this.roadEarthworks.fillSlopeWidth);
        const endFade = Math.min(
          1,
          Math.min((k - runStart) / 2, (runEnd - k) / 2),
        );

        for (let c = 0; c < rowStride; c++) {
          const lat = profileOffsets[c] * maxSpan;
          const wx = st.x + st.normalX * lat;
          const wz = st.z + st.normalZ * lat;
          const baseY = groundAt(wx, wz);
          const ew = applyRoadEarthworksToHeight(this.roadEarthworks, wx, wz, baseY);
          // Seat roadbed slightly inside flagstone base (designY - 0.06) to prevent any gap; tuck outer toe below raw terrain
          const toeSink = c === 0 || c === rowStride - 1 ? -0.14 : -0.01;
          const wy = ew.height + toeSink;
          positions.push(wx, wy, wz);
          uvs.push(profileOffsets[c] * 0.5 + 0.5, st.s * 0.08);
          edgeAlphas.push(profileAlphas[c] * endFade);
          cutFills.push(THREE.MathUtils.clamp(ew.cutFillDelta / 1.1, -1, 1));
          if (Math.abs(ew.cutFillDelta) > 0.01) modifiedCells++;
        }
      }

      for (let r = 0; r < runCount - 1; r++) {
        const r0 = baseVert + r * rowStride;
        const r1 = r0 + rowStride;
        for (let c = 0; c < rowStride - 1; c++) {
          const a = r0 + c;
          const b = a + 1;
          const d0 = r1 + c;
          const d1 = d0 + 1;
          // Outward +Y winding: (b - a) x (d0 - a) = normal x tangent = +Y
          indices.push(a, b, d0, b, d1, d0);
        }
      }
    }

    this.earthworkCutFillCells = modifiedCells;
    if (indices.length === 0) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute("aEdgeAlpha", new THREE.Float32BufferAttribute(edgeAlphas, 1));
    geo.setAttribute("aCutFill", new THREE.Float32BufferAttribute(cutFills, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, this.earthworkMaterial);
    mesh.name = "road-earthwork-cut-fill-berm";
    mesh.receiveShadow = true;
    this.roadGroup.add(mesh);
  }

  private buildRoadsideFixtureMeshes(): void {
    const fixtures = this.roadsideFixtures;
    if (fixtures.length === 0) return;

    const postGeo = new THREE.CylinderGeometry(0.08, 0.11, 1.45, 8);
    const lanternGeo = new THREE.BoxGeometry(0.22, 0.28, 0.22);

    const postMesh = new THREE.InstancedMesh(postGeo, this.fixturePostMaterial, fixtures.length);
    const lanternMesh = new THREE.InstancedMesh(lanternGeo, this.fixtureLanternMaterial, fixtures.length);
    postMesh.name = "roadside-fixture-posts";
    lanternMesh.name = "roadside-fixture-lanterns";
    postMesh.castShadow = true;
    postMesh.receiveShadow = true;

    const upAxis = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < fixtures.length; i++) {
      const f = fixtures[i];
      const hScale = f.kind === "bridge_lamp" ? 1.25 : f.kind === "trail_beacon" ? 1.05 : 0.78;
      _quat.setFromAxisAngle(upAxis, f.yaw);
      _pos.set(f.x, f.y + 0.72 * hScale, f.z);
      _scale.set(1, hScale, 1);
      _mat.compose(_pos, _quat, _scale);
      postMesh.setMatrixAt(i, _mat);

      const lanternScale = f.kind === "timber_bollard" ? 0.55 : 1.0;
      _pos.set(f.x, f.y + 1.48 * hScale, f.z);
      _scale.set(lanternScale, lanternScale, lanternScale);
      _mat.compose(_pos, _quat, _scale);
      lanternMesh.setMatrixAt(i, _mat);
    }

    postMesh.instanceMatrix.needsUpdate = true;
    lanternMesh.instanceMatrix.needsUpdate = true;
    this.roadGroup.add(postMesh, lanternMesh);
  }

  private rebuildRoadMeshes(): void {
    // Cleanly dispose previously built dynamic geometries (keep shared materials & external GLTF templates)
    while (this.roadGroup.children.length > 0) {
      const child = this.roadGroup.children[0];
      this.roadGroup.remove(child);
      if (child.userData?.sharedTemplate) continue;
      child.traverse((obj) => {
        if (obj.userData?.sharedTemplate) return;
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
        }
      });
    }

    const nodes = this.roadSolution.nodes;
    if (nodes.length < 2) return;

    // 0. Graded cut / fill / shoulder earthwork corridor blending road smoothly into valley terrain
    this.buildEarthworkCorridorMesh();

    // 1. Stone-flagged path ribbon segments seated proudly atop the smooth earthwork design grade
    const gradedNodes = nodes.map((n, idx) => {
      const st = this.roadEarthworks.stations[idx];
      return n.kind === "path" && st ? { ...n, y: st.designY + 0.08 } : n;
    });
    this.buildRibbonSubmesh(gradedNodes, "path", this.roadPathMaterial, 0.14, "sdf-road-path");

    // 2. Arched Stone Bridge deck + parapets + masonry piers
    const bridgeNodes = gradedNodes.filter((n) => n.kind === "stone_bridge");
    if (bridgeNodes.length >= 2) {
      this.buildRibbonSubmesh(
        gradedNodes,
        "stone_bridge",
        this.bridgeStoneMaterial,
        0.34,
        "sdf-stone-bridge-deck",
      );
      this.buildBridgeParapetsAndPiers(gradedNodes);
    }

    // 3. Elevated Timber Boardwalk planks + stringers + pilings
    this.buildTimberBoardwalk(gradedNodes);

    // 4. Parametric (s, side, gap) roadside bollards, trail beacons, and bridge lamps
    this.buildRoadsideFixtureMeshes();

    // 5. Obstacle outcrops (authored template clone or geological boulder)
    for (let i = 0; i < this.obstacles.length; i++) {
      const obs = this.obstacles[i];
      const gy = groundAt(obs.x, obs.z);
      if (this.obstacleTemplate) {
        const clone = this.obstacleTemplate.clone(true);
        clone.userData.sharedTemplate = true;
        clone.position.set(obs.x, gy, obs.z);
        clone.scale.multiplyScalar(obs.radius * 0.55);
        clone.name = `road-obstacle-${obs.id}`;
        this.roadGroup.add(clone);
      } else {
        const bGeo = createGeologicalBoulderGeometry(obs.radius, i * 2.71 + 0.9);
        const mesh = new THREE.Mesh(bGeo, this.boulderMaterial);
        mesh.position.set(obs.x, gy + obs.radius * 0.42, obs.z);
        mesh.rotation.y = hash01(obs.x, obs.z) * Math.PI * 2;
        mesh.name = `road-obstacle-${obs.id}`;
        this.roadGroup.add(mesh);
      }
    }
  }

  private buildRibbonSubmesh(
    nodes: RoadNode[],
    targetKind: RoadNode["kind"],
    material: THREE.Material,
    thickness: number,
    name: string,
  ): void {
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    let vAccum = 0;
    let i = 0;
    while (i < nodes.length) {
      if (nodes[i].kind !== targetKind) {
        i++;
        continue;
      }
      const runStart = Math.max(0, i - 1);
      let runEnd = i;
      while (runEnd + 1 < nodes.length && nodes[runEnd + 1].kind === targetKind) {
        runEnd++;
      }
      const runStop = Math.min(nodes.length - 1, runEnd + 1);
      if (runStop <= runStart) {
        i = runEnd + 1;
        continue;
      }

      const baseVertex = positions.length / 3;
      const runCount = runStop - runStart + 1;

      for (let k = runStart; k <= runStop; k++) {
        const n = nodes[k];
        if (k > runStart) {
          vAccum += Math.hypot(n.x - nodes[k - 1].x, n.z - nodes[k - 1].z) * 0.18;
        }
        const rx = -n.tangentZ;
        const rz = n.tangentX;
        const hw = n.width * 0.5;

        // Top left, top right, bottom left, bottom right for solid deck slab
        positions.push(n.x - rx * hw, n.y, n.z - rz * hw);
        positions.push(n.x + rx * hw, n.y, n.z + rz * hw);
        positions.push(n.x - rx * hw, n.y - thickness, n.z - rz * hw);
        positions.push(n.x + rx * hw, n.y - thickness, n.z + rz * hw);

        uvs.push(0, vAccum, 1, vAccum, 0, vAccum, 1, vAccum);
      }

      for (let s = 0; s < runCount - 1; s++) {
        const r0 = baseVertex + s * 4;
        const r1 = r0 + 4;
        // Top deck (CCW outward +Y normal)
        indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
        // Left side skirt (CCW outward -right normal)
        indices.push(r0 + 2, r0, r1 + 2, r0, r1, r1 + 2);
        // Right side skirt (CCW outward +right normal)
        indices.push(r0 + 1, r0 + 3, r1 + 1, r0 + 3, r1 + 3, r1 + 1);
      }

      i = runEnd + 1;
    }

    if (indices.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name;
    this.roadGroup.add(mesh);
  }

  private buildBridgeParapetsAndPiers(nodes: RoadNode[]): void {
    const parapetGeo = new THREE.BoxGeometry(0.28, 0.72, 1.0);
    const pierGeo = new THREE.BoxGeometry(0.75, 1.0, 0.75);

    const parapetMatrices: THREE.Matrix4[] = [];
    const pierMatrices: THREE.Matrix4[] = [];

    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      if (a.kind !== "stone_bridge" && b.kind !== "stone_bridge") continue;

      const mx = 0.5 * (a.x + b.x);
      const my = 0.5 * (a.y + b.y);
      const mz = 0.5 * (a.z + b.z);
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx, dz);
      const rx = -dz / segLen;
      const rz = dx / segLen;
      const hw = a.width * 0.5 - 0.14;

      for (const side of [-1, 1]) {
        const m = new THREE.Matrix4();
        _quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        _pos.set(mx + rx * hw * side, my + 0.32, mz + rz * hw * side);
        _scale.set(1, 1, segLen + 0.12);
        m.compose(_pos, _quat, _scale);
        parapetMatrices.push(m);
      }

      if (i % 3 === 0) {
        const bedY = groundAt(a.x, a.z) - 0.8;
        const pierH = Math.max(0.8, a.y - 0.25 - bedY);
        for (const side of [-1, 1]) {
          const m = new THREE.Matrix4();
          _quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
          _pos.set(
            a.x + rx * (hw - 0.15) * side,
            bedY + pierH * 0.5,
            a.z + rz * (hw - 0.15) * side,
          );
          _scale.set(1, pierH, 1);
          m.compose(_pos, _quat, _scale);
          pierMatrices.push(m);
        }
      }
    }

    if (parapetMatrices.length > 0) {
      const parapetMesh = new THREE.InstancedMesh(
        parapetGeo,
        this.bridgeStoneMaterial,
        parapetMatrices.length,
      );
      for (let k = 0; k < parapetMatrices.length; k++) {
        parapetMesh.setMatrixAt(k, parapetMatrices[k]);
      }
      parapetMesh.instanceMatrix.needsUpdate = true;
      parapetMesh.name = "sdf-stone-bridge-parapets";
      this.roadGroup.add(parapetMesh);
    } else {
      parapetGeo.dispose();
    }

    if (pierMatrices.length > 0) {
      const pierMesh = new THREE.InstancedMesh(
        pierGeo,
        this.bridgeStoneMaterial,
        pierMatrices.length,
      );
      for (let k = 0; k < pierMatrices.length; k++) {
        pierMesh.setMatrixAt(k, pierMatrices[k]);
      }
      pierMesh.instanceMatrix.needsUpdate = true;
      pierMesh.name = "sdf-stone-bridge-piers";
      this.roadGroup.add(pierMesh);
    } else {
      pierGeo.dispose();
    }
  }

  private buildTimberBoardwalk(nodes: RoadNode[]): void {
    const plankGeo = new THREE.BoxGeometry(1.0, 0.1, 0.34);
    const pilingGeo = new THREE.CylinderGeometry(0.11, 0.13, 1.0, 6);

    const plankMatrices: THREE.Matrix4[] = [];
    const pilingMatrices: THREE.Matrix4[] = [];
    const upAxis = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      if (a.kind !== "timber_boardwalk") continue;

      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx, dz);
      const rx = -dz / segLen;
      const rz = dx / segLen;
      const planksPerSeg = Math.max(2, Math.round(segLen / 0.44));

      for (let p = 0; p < planksPerSeg; p++) {
        const t = (p + 0.5) / planksPerSeg;
        const px = a.x + dx * t;
        const py = a.y + (b.y - a.y) * t;
        const pz = a.z + dz * t;
        const m = new THREE.Matrix4();
        _quat.setFromAxisAngle(upAxis, yaw + (hash01(px, pz) - 0.5) * 0.03);
        _pos.set(px, py, pz);
        _scale.set(a.width, 1, 1);
        m.compose(_pos, _quat, _scale);
        plankMatrices.push(m);
      }

      const groundY = groundAt(a.x, a.z) - 0.5;
      const pilingH = Math.max(0.6, a.y - groundY);
      const hw = a.width * 0.44;
      for (const side of [-1, 1]) {
        const m = new THREE.Matrix4();
        _quat.identity();
        _pos.set(a.x + rx * hw * side, groundY + pilingH * 0.5, a.z + rz * hw * side);
        _scale.set(1, pilingH, 1);
        m.compose(_pos, _quat, _scale);
        pilingMatrices.push(m);
      }
    }

    if (plankMatrices.length > 0) {
      const plankMesh = new THREE.InstancedMesh(
        plankGeo,
        this.timberMaterial,
        plankMatrices.length,
      );
      for (let k = 0; k < plankMatrices.length; k++) {
        plankMesh.setMatrixAt(k, plankMatrices[k]);
      }
      plankMesh.instanceMatrix.needsUpdate = true;
      plankMesh.name = "sdf-timber-boardwalk-planks";
      this.roadGroup.add(plankMesh);
    } else {
      plankGeo.dispose();
    }

    if (pilingMatrices.length > 0) {
      const pilingMesh = new THREE.InstancedMesh(
        pilingGeo,
        this.timberMaterial,
        pilingMatrices.length,
      );
      for (let k = 0; k < pilingMatrices.length; k++) {
        pilingMesh.setMatrixAt(k, pilingMatrices[k]);
      }
      pilingMesh.instanceMatrix.needsUpdate = true;
      pilingMesh.name = "sdf-timber-boardwalk-pilings";
      this.roadGroup.add(pilingMesh);
    } else {
      pilingGeo.dispose();
    }
  }

  private createFloraShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uWindVec: { value: new THREE.Vector2(1.2, 0.35) },
        uSnowCover: { value: 0.1 },
        uSunDir: { value: new THREE.Vector3(0.45, 0.72, -0.52).normalize() },
        uNightGlow: { value: 0.0 },
      },
      side: THREE.DoubleSide,
      vertexShader: `
        attribute float aBendWeight;
        attribute float aBladePhase;
        attribute vec4 aInstanceMeta; // x=species(0..2), y=phase, z=generation, w=scale

        uniform float uTime;
        uniform vec2 uWindVec;

        varying float vBend;
        varying float vSpecies;
        varying float vGen;
        varying vec3 vWorldNormal;

        void main() {
          vBend = aBendWeight;
          vSpecies = aInstanceMeta.x;
          vGen = aInstanceMeta.z;

          vec3 p = position;
          // Stretch ember_reed taller and frost_fern slightly wider
          if (vSpecies > 1.5) {
            p.y *= 1.45;
            p.xz *= 0.68;
          } else if (vSpecies > 0.5) {
            p.y *= 0.85;
            p.xz *= 1.15;
          }

          vec4 instOrigin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float windSpeed = length(uWindVec);
          float gust = sin(uTime * (1.8 + windSpeed * 0.35) + instOrigin.x * 0.25 + instOrigin.z * 0.21 + aInstanceMeta.y + aBladePhase);
          float flutter = cos(uTime * 3.4 + aBladePhase * 2.1 + aInstanceMeta.y) * 0.12;

          vec2 swayDir = windSpeed > 0.01 ? normalize(uWindVec) : vec2(1.0, 0.25);
          float bendAmt = aBendWeight * (0.28 + windSpeed * 0.22) * (0.65 + 0.55 * gust + flutter);

          vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
          worldPos.x += swayDir.x * bendAmt;
          worldPos.z += swayDir.y * bendAmt;
          worldPos.y -= abs(bendAmt) * 0.18;

          vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uSnowCover;
        uniform vec3 uSunDir;
        uniform float uNightGlow;

        varying float vBend;
        varying float vSpecies;
        varying float vGen;
        varying vec3 vWorldNormal;

        void main() {
          vec3 rootCol;
          vec3 tipCol;
          vec3 glowCol;

          if (vSpecies < 0.5) {
            // sun_frond: emerald base to sunlit golden-amber tips
            rootCol = vec3(0.11, 0.34, 0.21);
            tipCol = vec3(0.86, 0.72, 0.26);
            glowCol = vec3(0.95, 0.76, 0.28) * 0.25;
          } else if (vSpecies < 1.5) {
            // frost_fern: glacial teal base to silver-cyan frost fronds
            rootCol = vec3(0.09, 0.29, 0.38);
            tipCol = vec3(0.56, 0.88, 0.96);
            glowCol = vec3(0.32, 0.85, 0.98) * 0.4;
          } else {
            // ember_reed: warm bronze stalk to coral-amber bioluminescent tips
            rootCol = vec3(0.26, 0.14, 0.11);
            tipCol = vec3(0.96, 0.46, 0.24);
            glowCol = vec3(1.0, 0.52, 0.22) * 0.85;
          }

          vec3 baseCol = mix(rootCol, tipCol, smoothstep(0.08, 0.95, vBend));
          // Slightly fresher saturation on younger offspring generations
          baseCol = mix(baseCol, baseCol * 1.12, clamp(vGen * 0.35, 0.0, 0.5));

          // Snow dusting on upper blade curves
          float snow = clamp(uSnowCover * smoothstep(0.25, 0.95, vBend) * 0.85, 0.0, 0.88);
          baseCol = mix(baseCol, vec3(0.91, 0.96, 1.0), snow);

          vec3 N = length(vWorldNormal) > 1e-5 ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
          vec3 L = normalize(uSunDir);
          float dayScale = mix(1.0, 0.24, clamp(uNightGlow, 0.0, 1.0));
          float diffuse = (0.42 + max(dot(N, L), 0.0) * 0.58) * dayScale;
          float translucency = pow(max(1e-5, dot(-N, L)), 2.0) * 0.25 * vBend * dayScale;

          vec3 col = baseCol * (diffuse + translucency) + glowCol * uNightGlow * smoothstep(0.3, 1.0, vBend);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  private rebuildFloraColonies(): void {
    const rawColonies = propagateFloraColony(
      this.colonySeeds,
      groundAt,
      sampleTerrainSlope,
      {
        maxInstances: MAX_FLORA_INSTANCES,
        radius: 13.5,
        minSpacing: 1.15,
        seed: 2026 + this.colonySeeds.length * 17,
      },
    );

    // Enforce road corridor keepout clearance and modulate species/scale via baked shade/moisture/heat field
    const counts: Record<MicroHabitat, number> = {
      shade_fern: 0,
      thermal_fungi: 0,
      dry_scree: 0,
      sun_meadow: 0,
    };
    const filtered: ColonyInstance[] = [];
    for (let i = 0; i < rawColonies.length; i++) {
      const inst = rawColonies[i];
      const eco = sampleEcologyField(this.ecologyField, inst.x, inst.z);
      if (eco.clearance < 0) continue;

      let species: FloraSpecies = inst.species;
      let scale = inst.scale;
      if (eco.habitat === "shade_fern") {
        species = "frost_fern";
        scale *= 1.14;
      } else if (eco.habitat === "thermal_fungi") {
        species = "ember_reed";
        scale *= 1.08;
      } else if (eco.habitat === "dry_scree") {
        scale *= 0.72;
      } else {
        species = "sun_frond";
      }
      counts[eco.habitat]++;
      filtered.push({ ...inst, species, scale });
    }
    this.floraInstances = filtered;
    this.habitatCounts = counts;

    const count = Math.min(MAX_FLORA_INSTANCES, this.floraInstances.length);
    const metaArr = this.floraMetaAttr.array as Float32Array;

    for (let i = 0; i < count; i++) {
      const inst = this.floraInstances[i];
      const surf = sampleTerrainNormal(inst.x, inst.z);
      const ew = applyRoadEarthworksToHeight(this.roadEarthworks, inst.x, inst.z, inst.y);
      orientToNormal(surf.nx, surf.ny, surf.nz, inst.yaw, _quat);
      _pos.set(inst.x, ew.height - 0.04, inst.z);
      _scale.set(inst.scale, inst.scale, inst.scale);
      _mat.compose(_pos, _quat, _scale);
      this.floraMesh.setMatrixAt(i, _mat);

      const speciesIdx =
        inst.species === "sun_frond" ? 0 : inst.species === "frost_fern" ? 1 : 2;
      metaArr[i * 4] = speciesIdx;
      metaArr[i * 4 + 1] = inst.phase;
      metaArr[i * 4 + 2] = inst.generation;
      metaArr[i * 4 + 3] = inst.scale;
    }

    this.floraMesh.count = count;
    this.floraMesh.instanceMatrix.needsUpdate = true;
    this.floraMetaAttr.needsUpdate = true;
  }

  private createMicroFaunaShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uNightLampIntensity: { value: 0.0 },
      },
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: true,
      vertexShader: `
        attribute float aWingSide;
        attribute float aWingSpan;
        attribute vec4 aFaunaState; // x=wingPhase, y=kind(0=df,1=moth,2=spider), z=surfaceMode, w=glow

        varying float vKind;
        varying float vSpan;
        varying float vGlow;

        void main() {
          vKind = aFaunaState.y;
          vSpan = aWingSpan;
          vGlow = aFaunaState.w;

          vec3 p = position;
          float phase = aFaunaState.x;

          if (vKind > 1.5) {
            // Crystal spider: fold wings downward/outward into compact articulated legs
            p.x *= 0.65;
            p.z *= 0.85;
            if (abs(aWingSide) > 0.5) {
              p.y += sin(phase + aWingSide * 1.5 + p.z * 8.0) * 0.035 * aWingSpan;
            }
          } else if (abs(aWingSide) > 0.5) {
            // Dragonfly & moth dynamic wing flutter
            float amp = mix(0.62, 0.14, aFaunaState.z);
            float flap = sin(phase) * amp;
            float c = cos(flap * aWingSide);
            float s = sin(flap * aWingSide);
            float rx = p.x * c - p.y * s;
            float ry = p.x * s + p.y * c;
            p.x = rx;
            p.y = ry;
          }

          vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uNightLampIntensity;
        varying float vKind;
        varying float vSpan;
        varying float vGlow;

        void main() {
          vec3 bodyCol;
          vec3 wingCol;
          float emissive = 0.25;

          if (vKind < 0.5) {
            // Dragonfly: iridescent cyan-sapphire gossamer wings
            bodyCol = vec3(0.14, 0.58, 0.72);
            wingCol = vec3(0.55, 0.92, 1.0);
            emissive = 0.35 + uNightLampIntensity * 0.25;
          } else if (vKind < 1.5) {
            // Luminous moth: warm amber-gold bioluminescent wings
            bodyCol = vec3(0.75, 0.56, 0.28);
            wingCol = vec3(1.0, 0.86, 0.45);
            emissive = 0.55 + uNightLampIntensity * 1.15 + vGlow * 0.45;
          } else {
            // Crystal spider: silver-violet chitin
            bodyCol = vec3(0.46, 0.42, 0.68);
            wingCol = vec3(0.74, 0.78, 0.96);
            emissive = 0.28 + uNightLampIntensity * 0.35;
          }

          vec3 col = mix(bodyCol, wingCol, smoothstep(0.05, 0.85, vSpan));
          col *= (0.75 + emissive);
          float alpha = vSpan > 0.1 ? 0.88 : 1.0;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }

  private syncMicroFaunaInstances(nightGlow: number): void {
    const stateArr = this.faunaStateAttr.array as Float32Array;
    for (let i = 0; i < this.fauna.length; i++) {
      const a = this.fauna[i];
      orientToNormal(a.nx, a.ny, a.nz, a.yaw, _quat);
      _pos.set(a.x, a.y, a.z);
      const sz = a.kind === "dragonfly" ? 0.92 : a.kind === "moth" ? 0.85 : 0.72;
      _scale.set(sz, sz, sz);
      _mat.compose(_pos, _quat, _scale);
      this.faunaMesh.setMatrixAt(i, _mat);

      const kindIdx = a.kind === "dragonfly" ? 0 : a.kind === "moth" ? 1 : 2;
      const surfaceMode = a.state === "flying" ? 0 : 1;
      stateArr[i * 4] = a.wingPhase;
      stateArr[i * 4 + 1] = kindIdx;
      stateArr[i * 4 + 2] = surfaceMode;
      stateArr[i * 4 + 3] = nightGlow;
    }
    this.faunaMesh.instanceMatrix.needsUpdate = true;
    this.faunaStateAttr.needsUpdate = true;
  }

  setObstacleTemplate(template: THREE.Object3D | null): void {
    this.obstacleTemplate = template;
    this.rebuildRoadMeshes();
  }

  /**
   * Registers external canopy/structure occluders (such as EZ-Tree forest stands),
   * rebaking the shade/moisture/heat field and updating undergrowth flora species.
   */
  setExternalOccluders(occluders: ReadonlyArray<EcologyOccluder>): void {
    this.extraOccluders.length = 0;
    for (let i = 0; i < occluders.length; i++) {
      this.extraOccluders.push(occluders[i]);
    }
    this.ecologyField = this.buildEcologyField();
    this.rebuildFloraColonies();
  }

  /**
   * Returns signed clearance outside the active roadbed + shoulder keepout corridor.
   */
  sampleCorridorClearance(x: number, z: number): number {
    return sampleCorridorClearance(this.roadEarthworks, x, z);
  }

  /**
   * Returns physical surface classification flags at `(x, z)` for physics, audio, and wake FX.
   * Evaluates `sampleRoadEarthwork` once per query to halve segment-distance work for wake particles.
   */
  sampleSurfaceKind(x: number, z: number): {
    onBridge: boolean;
    onBoardwalk: boolean;
    onRoad: boolean;
    inWater: boolean;
    gradedHeight: number;
  } {
    const waterDepth = this.sampleWaterDepth(x, z);
    const ew = sampleRoadEarthwork(this.roadEarthworks, x, z);
    const halfW = ew.width * 0.5;
    const onSpan = ew.dist <= halfW + 0.15;
    const onBridge = onSpan && ew.kind === "stone_bridge";
    const onBoardwalk = onSpan && ew.kind === "timber_boardwalk";
    const onRoad = onSpan && ew.kind === "path";
    const baseY = groundAt(x, z);
    let gradedHeight = baseY;
    if (onBridge || onBoardwalk) {
      gradedHeight = ew.designY;
    } else if (ew.kind === "path") {
      const gradeTarget = ew.designY - 0.05;
      const slopeSpan =
        baseY > gradeTarget
          ? this.roadEarthworks.cutSlopeWidth
          : this.roadEarthworks.fillSlopeWidth;
      const flatEnd = halfW + this.roadEarthworks.shoulderWidth * 0.65;
      const outerEnd = halfW + this.roadEarthworks.shoulderWidth + slopeSpan;
      if (ew.dist <= flatEnd) {
        gradedHeight = gradeTarget;
      } else if (ew.dist < outerEnd) {
        const u = Math.max(0, Math.min(1, (ew.dist - flatEnd) / Math.max(1e-6, outerEnd - flatEnd)));
        const blend = 1 - u * u * (3 - 2 * u);
        gradedHeight = baseY + (gradeTarget - baseY) * blend;
      }
    }
    return {
      onBridge,
      onBoardwalk,
      onRoad,
      inWater: !onBridge && !onBoardwalk && waterDepth > 0.06,
      gradedHeight,
    };
  }

  getRoadEarthworkProfile(): RoadEarthworkProfile {
    return this.roadEarthworks;
  }

  getRoadsideFixtures(): ReadonlyArray<RoadsideFixture> {
    return this.roadsideFixtures;
  }

  getEcologyField(): EcologyFieldGrid {
    return this.ecologyField;
  }

  /**
   * Drops a real obstacle at `(x, z)` (or onto the road) and immediately solves
   * and rebuilds the SDF-rerouted road, earthworks, fixtures, ecology field, and flora.
   */
  placeObstacleAndReroute(
    x: number,
    z: number,
    radius = 2.4,
    kind: RoadObstacle["kind"] = "boulder",
  ): RoadSolution {
    this.obstacles.push({
      id: `placed_${this.obstacles.length}`,
      x,
      z,
      radius: Math.max(0.6, radius),
      kind,
    });
    this.roadSolution = this.solveRoad();
    this.roadEarthworks = this.buildEarthworks();
    this.ecologyField = this.buildEcologyField();
    this.rebuildRoadMeshes();
    this.rebuildFloraColonies();
    return this.roadSolution;
  }

  /**
   * Plants a new botanical mother seed at `(x, z)` and propagates a full
   * multi-generation wind-driven colony immediately inside the single draw call.
   */
  plantColonyAt(
    x: number,
    z: number,
    species: FloraSpecies = "sun_frond",
  ): number {
    this.colonySeeds.push({ x, z, species, age: 1.15 });
    this.rebuildFloraColonies();
    return this.floraInstances.length;
  }

  getRoadSolution(): RoadSolution {
    return this.roadSolution;
  }

  getRoadMidpoint(): { x: number; y: number; z: number } {
    const nodes = this.roadSolution.nodes;
    const mid = nodes[Math.floor(nodes.length * 0.5)] ?? {
      x: (ROAD_START.x + ROAD_END.x) * 0.5,
      y: groundAt((ROAD_START.x + ROAD_END.x) * 0.5, (ROAD_START.z + ROAD_END.z) * 0.5),
      z: (ROAD_START.z + ROAD_END.z) * 0.5,
    };
    return { x: mid.x, y: mid.y, z: mid.z };
  }

  update(dt: number, time: number, env: LivingWorldEnv): void {
    if (this.disposed) return;

    // 1. Update river & waterfall water shaders
    for (let i = 0; i < this.waterMaterials.length; i++) {
      const u = this.waterMaterials[i].uniforms;
      u.uTime.value = time;
      u.uSunDir.value.copy(env.sunDir).normalize();
      u.uSkyColor.value.copy(env.skyColor);
      u.uWetness.value = env.wetness;
      u.uSnowCover.value = env.snowCover;
      u.uNightFactor.value = env.nightLampIntensity;
    }

    // 2. Update waterfall splash mist
    this.mistMaterial.uniforms.uTime.value = time;
    this.mistMaterial.uniforms.uWindVec.value.set(env.windX, env.windZ);
    this.mistMaterial.uniforms.uSkyColor.value.copy(env.skyColor);

    // 3. Update road weathering, smooth earthworks shader & roadside fixture lantern glow
    this.roadPathMaterial.uniforms.uSunDir.value.copy(env.sunDir).normalize();
    this.roadPathMaterial.uniforms.uWetness.value = env.wetness;
    this.roadPathMaterial.uniforms.uSnowCover.value = env.snowCover;
    this.earthworkMaterial.uniforms.uSunDir.value.copy(env.sunDir).normalize();
    this.earthworkMaterial.uniforms.uWetness.value = env.wetness;
    this.earthworkMaterial.uniforms.uSnowCover.value = env.snowCover;
    this.earthworkMaterial.uniforms.uNightFactor.value = env.nightLampIntensity;
    this.fixtureLanternMaterial.emissiveIntensity = 0.25 + env.nightLampIntensity * 2.15;

    // 4. Update single-draw-call flora colony shader
    this.floraMaterial.uniforms.uTime.value = time;
    this.floraMaterial.uniforms.uWindVec.value.set(env.windX, env.windZ);
    this.floraMaterial.uniforms.uSnowCover.value = env.snowCover;
    this.floraMaterial.uniforms.uSunDir.value.copy(env.sunDir).normalize();
    this.floraMaterial.uniforms.uNightGlow.value = env.nightLampIntensity;

    // 5. Step & sync single-draw-call surface-aligned micro-fauna swarm
    stepMicroFaunaSwarm(
      this.fauna,
      dt,
      time,
      this.sampleSurface,
      env.lightAttractors,
      { x: env.windX, z: env.windZ },
    );
    this.faunaMaterial.uniforms.uNightLampIntensity.value = env.nightLampIntensity;
    this.syncMicroFaunaInstances(env.nightLampIntensity);
  }

  getStats(): LivingWorldStats {
    let flyingCount = 0;
    let perchedCount = 0;
    let crawlingCount = 0;
    for (let i = 0; i < this.fauna.length; i++) {
      const s = this.fauna[i].state;
      if (s === "flying") flyingCount++;
      else if (s === "perched") perchedCount++;
      else crawlingCount++;
    }

    return {
      erodedVolume: this.erosion.erodedVolume,
      maxWaterFlow: this.maxWaterFlow,
      roadNodes: this.roadSolution.nodes.length,
      bridgeSpans: this.roadSolution.bridgeSpans,
      boardwalkSpans: this.roadSolution.boardwalkSpans,
      reroutedObstacles: this.roadSolution.reroutedAroundIds.length,
      obstacleCount: this.obstacles.length,
      colonySeeds: this.colonySeeds.length,
      floraInstances: this.floraInstances.length,
      microFaunaCount: this.fauna.length,
      flyingCount,
      perchedCount,
      crawlingCount,
      earthworkCutFillCells: this.earthworkCutFillCells,
      roadsideFixtures: this.roadsideFixtures.length,
      shadeFernCount: this.habitatCounts.shade_fern,
      thermalFungiCount: this.habitatCounts.thermal_fungi,
      dryScreeCount: this.habitatCounts.dry_scree,
      sunMeadowCount: this.habitatCounts.sun_meadow,
      drawCallsEstimate: 5 + this.roadGroup.children.length,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Dispose roadGroup meshes without touching shared materials or external GLTF templates
    while (this.roadGroup.children.length > 0) {
      const child = this.roadGroup.children[0];
      this.roadGroup.remove(child);
      if (child.userData?.sharedTemplate) continue;
      child.traverse((obj) => {
        if (obj.userData?.sharedTemplate) return;
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
    }

    this.riverMesh.geometry.dispose();
    this.waterfallMesh.geometry.dispose();
    for (const mat of this.waterMaterials) mat.dispose();

    this.roadPathMaterial.dispose();
    this.earthworkMaterial.dispose();
    this.fixturePostMaterial.dispose();
    this.fixtureLanternMaterial.dispose();
    this.bridgeStoneMaterial.dispose();
    this.timberMaterial.dispose();
    this.boulderMaterial.dispose();

    this.floraMesh.geometry.dispose();
    this.floraMaterial.dispose();

    this.faunaMesh.geometry.dispose();
    this.faunaMaterial.dispose();

    this.mistPoints.geometry.dispose();
    this.mistMaterial.dispose();

    this.group.removeFromParent();
  }
}
