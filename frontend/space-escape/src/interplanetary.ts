import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  SOLAR_SYSTEM,
  MINERAL_SAMPLES,
  celestialCapture,
  getActiveCosmosSeed,
  geodesicArcDistance,
  syncCosmosSeed,
  warpGateYaw,
  type CelestialBody,
  type SpaceshipKind,
  type FlightFlightMode,
} from "../shared/celestial";
import {
  buildAtmosphereMaterial,
  buildHorizonLimbMaterial,
  buildLandmark,
  buildPlanetCloudMaterial,
  buildPlanetaryRings,
  buildProceduralPlanetMaterial,
  buildWarpGate,
  hydratePlanetSurfaceTexture,
  planetBumpTexture,
  planetTexture,
} from "./celestial-visuals";
import {
  buildCloudSeaEyeLandmark,
  buildCloudSeaUpperDeckMaterial,
} from "./cloud-sea-visuals";
import { LocalTerrainPatch } from "./local-terrain-patch";
import { FrustumCullingEngine, LazyAssetScheduler, type FrustumPlane } from "../shared/lod-culling";
import {
  SphericalCdlodRenderer,
  type SphericalCdlodGenerator,
} from "./spherical-cdlod-renderer";
import { celestialFlightFrame } from "../shared/celestial-flight";
import { exoplanetRelief } from "../shared/cosmos-genesis";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE, homeSphereRadiusAt } from "../shared/home-planet";
import { MINERAL_OUTCROPS } from "../shared/colliders";
import { groundAt, isInHomeBasin } from "../shared/map";
import type { AdventureShip } from "../shared/types";
import {
  MINERALS_POS,
  SPAWN_FLEET,
} from "../shared/adventure-data";

type RenderShip = Pick<AdventureShip, "x" | "y" | "z" | "yaw" | "bank" | "seats"> & Partial<AdventureShip>;

export function normalizeModelContainer(
  obj: THREE.Object3D,
  targetSize: number,
  yawOffset = 0,
): THREE.Group {
  const container = new THREE.Group();
  obj.rotation.y += yawOffset;
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z);
  const scale = maxDim > 0.001 ? targetSize / maxDim : 1;
  obj.scale.multiplyScalar(scale);
  obj.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(obj);
  const center = new THREE.Vector3();
  scaledBox.getCenter(center);
  obj.position.sub(center);
  obj.updateMatrixWorld(true);

  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
      child.frustumCulled = true;
    }
  });

  container.add(obj);
  container.userData.chassisClearance = Math.max(0.82, scaledBox.getSize(new THREE.Vector3()).y / 2);
  return container;
}

/** Keep the authored crust on the same sphere used by landing physics; clouds retain their geometry. */
export function normalizePlanetModel(obj: THREE.Object3D, radius: number): THREE.Group {
  obj.updateMatrixWorld(true);
  const terrain: THREE.Mesh[] = [];
  obj.traverse(node => {
    if (node instanceof THREE.Mesh && (Array.isArray(node.material) ? node.material : [node.material])
      .some(material => material.name === "Planet")) terrain.push(node);
  });
  if (!terrain.length) return normalizeModelContainer(obj, radius * 2);
  const point = new THREE.Vector3();
  let radialSum = 0, vertices = 0;
  for (const mesh of terrain) {
    const positions = mesh.geometry.getAttribute("position");
    for (let index = 0; index < positions.count; index++) {
      radialSum += point.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld).length();
      vertices++;
    }
  }
  // Scale by the solid terrain, never by the asymmetric outer cloud envelope.
  obj.scale.multiplyScalar(radius / (radialSum / vertices));
  obj.updateMatrixWorld(true);
  for (const mesh of terrain) {
    mesh.geometry = mesh.geometry.clone();
    const rawPositions = mesh.geometry.getAttribute("position");
    const floatCoords = new Float32Array(rawPositions.count * 3);
    const inverse = mesh.matrixWorld.clone().invert();
    for (let index = 0; index < rawPositions.count; index++) {
      point.fromBufferAttribute(rawPositions, index).applyMatrix4(mesh.matrixWorld)
        .normalize().multiplyScalar(radius).applyMatrix4(inverse);
      floatCoords[index * 3] = point.x;
      floatCoords[index * 3 + 1] = point.y;
      floatCoords[index * 3 + 2] = point.z;
    }
    // Always promote to Float32Array so KHR_mesh_quantization Uint16 buffers never truncate or wrap
    mesh.geometry.setAttribute("position", new THREE.BufferAttribute(floatCoords, 3));
    const rawNormals = mesh.geometry.getAttribute("normal");
    if (rawNormals && (!(rawNormals instanceof THREE.BufferAttribute) || !(rawNormals.array instanceof Float32Array))) {
      mesh.geometry.deleteAttribute("normal");
    }
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }
  const container = new THREE.Group();
  container.add(obj);
  return container;
}

export function clean3DEntityText(root: THREE.Object3D) {
  // Authored node names, sprites and canvas textures can all be model content.
  // Retain this compatibility hook without removing or hiding any asset nodes.
  return root;
}

export interface ChassisGroundAlignment {
  position: THREE.Vector3;
  pitch: number;
  roll: number;
  groundHeight: number;
}

/**
 * Calculates ground contact height and terrain inclination angles based on the model's chassis footprint.
 * Samples multiple perimeter corners to prevent clipping into sloped terrain.
 */
export function computeChassisAlignment(
  model: THREE.Object3D,
  cx: number,
  cz: number,
  yaw: number,
  halfWidth = 4,
  halfLength = 7,
  groundOffset = 0.08,
): ChassisGroundAlignment {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  // 4 corners of the chassis footprint
  const corners = [
    { x: -halfWidth, z: -halfLength }, // front-left
    { x: halfWidth, z: -halfLength },  // front-right
    { x: -halfWidth, z: halfLength },  // rear-left
    { x: halfWidth, z: halfLength },   // rear-right
  ];

  const heights = corners.map((c) => {
    const wx = cx + c.x * cosY - c.z * sinY;
    const wz = cz + c.x * sinY + c.z * cosY;
    return groundAt(wx, wz);
  });

  const centerH = groundAt(cx, cz);
  const maxH = Math.max(...heights, centerH);

  const frontAvg = (heights[0] + heights[1]) * 0.5;
  const rearAvg = (heights[2] + heights[3]) * 0.5;
  const leftAvg = (heights[0] + heights[2]) * 0.5;
  const rightAvg = (heights[1] + heights[3]) * 0.5;

  const pitch = THREE.MathUtils.clamp(Math.atan2(frontAvg - rearAvg, halfLength * 2), -0.15, 0.15);
  const roll = THREE.MathUtils.clamp(Math.atan2(leftAvg - rightAvg, halfWidth * 2), -0.15, 0.15);

  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const bottomClearance = model.userData.chassisClearance ?? (!box.isEmpty()
    ? Math.max(0.82, model.position.y - box.min.y)
    : 0.82);
  if (!box.isEmpty()) model.userData.chassisClearance = bottomClearance;
  const targetY = maxH + bottomClearance + groundOffset;

  return {
    position: new THREE.Vector3(cx, targetY, cz),
    pitch,
    roll,
    groundHeight: maxH,
  };
}

/** Smooth authoritative flight positions; terrain alignment is only for a resting hull. */
export function updateShipTransform(
  model: THREE.Group,
  ship: RenderShip,
  dt: number,
  rotationDt?: number,
) {
  const spawn = SPAWN_FLEET[ship.kind ?? "light_fighter"];
  const position = new THREE.Vector3(ship.x, ship.y, ship.z);
  const alignment = computeCelestialAlignment(position, ship.yaw, ship.bank, undefined, ship.pitch ?? 0);
  const quaternion = alignment.quaternion;
  const overBasin = isInHomeBasin(ship);
  const clearance = model.userData.chassisClearance ?? 0.82;
  if (alignment.captureWeight > 0.05) {
    position.addScaledVector(alignment.up, clearance);
  } else if (overBasin) {
    const resting = ship.grounded && Math.hypot(ship.vx ?? 0, ship.vz ?? 0) < 3;
    if (resting) {
      const ground = computeChassisAlignment(model, ship.x, ship.z, ship.yaw,
        spawn.halfWidth, spawn.halfLength, spawn.clearance);
      // Save the pad clearance once; airborne Y never resamples the terrain.
      model.userData.launchOffset ??= Math.max(clearance + spawn.clearance, ground.position.y - ship.y);
      position.y = Math.max(ground.position.y, ship.y + model.userData.launchOffset);
      quaternion.setFromEuler(new THREE.Euler(ground.pitch, ship.yaw, -ground.roll));
    } else {
      position.y += model.userData.launchOffset ?? clearance + spawn.clearance;
    }
  }
  const shipSpeed = Math.hypot(ship.vx ?? 0, ship.vy ?? 0, ship.vz ?? 0);
  const snapThreshold = Math.max(600, shipSpeed * (Number.isFinite(dt) ? dt : 0) * 4);
  const quatDt = rotationDt ?? dt;
  if (dt === Infinity || model.position.distanceTo(position) > snapThreshold) {
    model.position.copy(position);
    if (quatDt === Infinity || !Number.isFinite(quatDt)) {
      model.quaternion.copy(quaternion);
    } else {
      model.quaternion.slerp(quaternion, 1 - Math.exp(-quatDt * 12));
    }
  } else {
    if (!ship.grounded && Number.isFinite(dt)) {
      model.position.x += (ship.vx ?? 0) * dt;
      model.position.y += (ship.vy ?? 0) * dt;
      model.position.z += (ship.vz ?? 0) * dt;
    }
    model.position.lerp(position, 1 - Math.exp(-dt * 16));
    model.quaternion.slerp(quaternion, 1 - Math.exp(-quatDt * 12));
  }
}

/**
 * Aligns a spaceship model to the local ground height and terrain inclination angle.
 * Preserves authored nodes and enables frustum culling on all submeshes.
 */
export function alignShipToGround(
  shipObj: THREE.Object3D,
  cx: number,
  cz: number,
  yaw: number,
  halfWidth = 4,
  halfLength = 7,
  groundOffset = 0.08,
) {
  clean3DEntityText(shipObj);
  const alignment = computeChassisAlignment(
    shipObj,
    cx,
    cz,
    yaw,
    halfWidth,
    halfLength,
    groundOffset,
  );
  shipObj.position.copy(alignment.position);
  shipObj.rotation.set(alignment.pitch, yaw, -alignment.roll);

  shipObj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.frustumCulled = true;
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });

  return alignment;
}

/**
 * Computes smooth Up-vector alignment to Mercury's radial normal vector:
 * n_hat = normalize(P_ship - P_mercury)
 * Supports stable arbitrary landing on Mercury's 320m spherical surface.
 */
export function computeMercuryAlignment(
  shipPos: { x: number; y: number; z: number },
  shipYaw: number,
  shipBank: number,
): {
  up: THREE.Vector3;
  quaternion: THREE.Quaternion;
  captureWeight: number;
  altitude: number;
  isLanded: boolean;
} {
  return computeCelestialAlignment(shipPos, shipYaw, shipBank, SOLAR_SYSTEM.mercury);
}

/** Universal gravitational capture frame for every spherical celestial body. */
export function computeCelestialAlignment(
  shipPos: { x: number; y: number; z: number },
  shipYaw: number,
  shipBank: number,
  preferredBody?: CelestialBody,
  shipPitch = 0,
): {
  body: CelestialBody | null;
  up: THREE.Vector3;
  quaternion: THREE.Quaternion;
  captureWeight: number;
  altitude: number;
  isLanded: boolean;
} {
  const frame = celestialFlightFrame(shipPos, shipYaw, preferredBody ? [preferredBody] : undefined);
  // Local pitch (X) then bank/roll (Z), independent of the planet's orientation in world space.
  const quaternion = frame.quaternion
    .clone()
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), shipPitch))
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -shipBank));
  return {
    body: frame.capture?.body ?? null,
    up: frame.up,
    quaternion,
    captureWeight: frame.captureWeight,
    altitude: frame.capture
      ? Math.max(0, frame.capture.altitude)
      : frame.homeCapture
        ? Math.max(0, frame.homeCapture.altitude)
        : Infinity,
    isLanded:
      (!!frame.capture && frame.capture.altitude <= 0.35) ||
      (!!frame.homeCapture && frame.homeCapture.altitude <= 2.35),
  };
}

/**
 * Calculates spherical geodesic arc distance (R * DeltaTheta) between two points on Mercury's 320m spherical surface.
 */
export function mercuryGeodesicDistance(
  p1: { x: number; y: number; z: number },
  p2: { x: number; y: number; z: number },
): { geodesicArc: number; altDiff: number; totalDistance: number; valueOf: () => number } {
  const { arcDistance: geodesicArc, heightDiff: altDiff } = geodesicArcDistance(p1, p2, SOLAR_SYSTEM.mercury);
  const totalDistance = altDiff > 12 ? geodesicArc + (altDiff - 12) : geodesicArc;

  return {
    geodesicArc,
    altDiff,
    totalDistance,
    valueOf: () => geodesicArc,
  };
}

export interface PlanetMeshEntry {
  body: CelestialBody;
  group: THREE.Group;
  surfaceMesh: THREE.Mesh;
  atmosphereMesh?: THREE.Mesh;
  rayleighMesh?: THREE.Mesh;
  cloudMesh?: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  orbitRing?: THREE.Mesh;
  highDetail?: THREE.Group;
  rings?: THREE.Group;
  portal?: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  portalParticles?: THREE.Points;
}

/**
 * Interplanetary Navigation & Solar System Cruise Module.
 * Modular, decoupled and pluggable into GameView.
 */
export class InterplanetarySystem {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;

  // Space cruise group containing solar system planets & flight waypoints
  systemGroup = new THREE.Group();
  planets: Map<string, PlanetMeshEntry> = new Map();

  // Flight Cruise State
  flightMode: FlightFlightMode = "surface";
  activeShip: SpaceshipKind = "light_fighter";
  private shipState: RenderShip | null = null;
  currentPlanet = "kepler";
  targetPlanet = "mercury";

  warpSpeed = 0; // Current warp velocity
  warpCharge = 100; // 0..100
  flightAltitude = 0;

  // Spaceship models in flight
  shipMeshes: Map<SpaceshipKind, THREE.Group> = new Map();
  fighterModel: THREE.Group | null = null;
  intergalacticModel: THREE.Group | null = null;
  mineralsModel: THREE.Group | null = null;
  private adventureShip: THREE.Group | null = null;

  setShipReference(shipGroup: THREE.Group) {
    const previous = this.shipMeshes.get("light_fighter");
    if (previous && previous !== shipGroup) this.scene.remove(previous);
    this.adventureShip = shipGroup;
    this.fighterModel = shipGroup;
    this.shipMeshes.set("light_fighter", shipGroup);
  }

  // Mineral specimens placed in world
  mineralNodes: THREE.Group = new THREE.Group();
  assetLibrary: THREE.Group = new THREE.Group();
  downloadedAssets = new Map<string, THREE.Group>();
  /** Pristine mineral cluster clone reserved for planetary ecological POI rendering. */
  mineralTemplate: THREE.Group | null = null;
  assetErrors: string[] = [];
  mercuryOrbitEntered = false; // Legacy status for Mercury-specific consumers
  private capturedPlanet: string | null = null;
  private renderedCosmosSeed = getActiveCosmosSeed();
  private elapsedTime = 0;
  readonly localTerrainPatch: LocalTerrainPatch;
  readonly sphericalCdlod: SphericalCdlodRenderer;
  readonly assetScheduler = new LazyAssetScheduler(2);
  lastLodStats = { high: 0, medium: 0, low: 0, culled: 0 };
  private readonly frustumMatrix = new THREE.Matrix4();
  private readonly frustumPlanes: FrustumPlane[] = Array.from({ length: 6 }, () => ({
    normal: { x: 0, y: 0, z: 0 },
    constant: 0,
  }));
  private readonly viewFrustum = new THREE.Frustum();

  onModelLoaded?: () => void;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
    this.scene.add(this.systemGroup);
    this.localTerrainPatch = new LocalTerrainPatch(this.systemGroup);
    this.sphericalCdlod = new SphericalCdlodRenderer(this.systemGroup);
    this.scene.add(this.mineralNodes);
    this.assetLibrary.visible = false;
    this.scene.add(this.assetLibrary);

    // Stable flight containers receive authored assets when their files load.
    for (const kind of Object.keys(SPAWN_FLEET) as SpaceshipKind[]) {
      const ship = new THREE.Group();
      ship.name = `${kind}-ship`;
      this.parkShip(kind, ship);
      this.shipMeshes.set(kind, ship);
      this.scene.add(ship);
    }
    this.fighterModel = this.shipMeshes.get("light_fighter")!;
    this.intergalacticModel = this.shipMeshes.get("intergalactic")!;

    this.mineralsModel = new THREE.Group();
    this.mineralsModel.position.set(MINERALS_POS.x, MINERALS_POS.y, MINERALS_POS.z);
    this.mineralsModel.rotation.set(0, 0.3, 0);
    this.mineralsModel.visible = true;
    this.scene.add(this.mineralsModel);
    this.mineralNodes.add(this.mineralsModel);

    this.buildSolarSystem();
    this.buildMineralSpecimens();
  }

  /** Build 3D planetary celestial bodies and orbits */
  private buildSolarSystem() {
    for (const [id, body] of Object.entries(SOLAR_SYSTEM)) {
      this.mountCelestialBody(id, body);
    }
    this.renderedCosmosSeed = getActiveCosmosSeed();
  }

  setComputeGenerator(generator: SphericalCdlodGenerator | null) {
    this.sphericalCdlod.setGenerator(generator);
  }

  /** Synchronize procedural exoplanet meshes when simulation seed changes. */
  syncCosmosSeed(seed: number) {
    const changed = syncCosmosSeed(seed);
    const activeSeed = getActiveCosmosSeed();
    if (!changed && this.renderedCosmosSeed === activeSeed) return;

    // Detach local high-density patch & spherical CDLOD before disposing outgoing procedural planet materials
    this.localTerrainPatch.reset();
    this.sphericalCdlod.reset();

    for (const [id, entry] of [...this.planets.entries()]) {
      if (!entry.body.procedural) continue;
      this.systemGroup.remove(entry.group);
      if (entry.orbitRing) {
        this.systemGroup.remove(entry.orbitRing);
        entry.orbitRing.geometry.dispose();
        (entry.orbitRing.material as THREE.Material).dispose();
      }
      const ownedTextures = new Set<THREE.Texture>();
      const disposedMaterials = new Set<THREE.Material>();
      entry.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
            if (disposedMaterials.has(m)) continue;
            disposedMaterials.add(m);
            const matRecord = m as unknown as Record<string, unknown>;
            for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "alphaMap", "bumpMap", "aoMap"]) {
              const tex = matRecord[key];
              if (tex instanceof THREE.Texture) ownedTextures.add(tex);
            }
            m.dispose();
          }
        }
      });
      for (const tex of ownedTextures) tex.dispose();
      this.planets.delete(id);
    }

    for (const [id, body] of Object.entries(SOLAR_SYSTEM)) {
      if (body.procedural && !this.planets.has(id)) {
        this.mountCelestialBody(id, body);
      }
    }
    this.renderedCosmosSeed = activeSeed;
    this.onModelLoaded?.();
  }

  private mountCelestialBody(id: string, body: CelestialBody) {
    const pGroup = new THREE.Group();
    pGroup.position.set(body.position.x, body.position.y, body.position.z);
    pGroup.frustumCulled = true;

    if (id.startsWith("warpgate")) {
      const gate = buildWarpGate(body);
      pGroup.rotation.y = warpGateYaw(id);
      // Keep the entry shape shared, but never give a portal a spherical shell.
      pGroup.add(...gate.group.children.slice());
      this.systemGroup.add(pGroup);
      this.planets.set(id, {
        body,
        group: pGroup,
        surfaceMesh: gate.frame,
        portal: gate.portal,
        portalParticles: gate.portalParticles,
      });
      return;
    }

    let mat: THREE.Material;
    if (body.procedural) {
      mat = buildProceduralPlanetMaterial(body);
    } else if (id === "earth") {
      mat = new THREE.MeshStandardMaterial({
        color: 0x1e3a8a,
        roughness: 0.35,
        metalness: 0.1,
        emissive: 0x0c4a6e,
        emissiveIntensity: 0.25,
        fog: false,
      });
    } else if (id === "mercury") {
      mat = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.85,
        metalness: 0.2,
        emissive: 0x475569,
        emissiveIntensity: 0.25,
        fog: false,
      });
    } else if (id === "stylized") {
      mat = new THREE.MeshStandardMaterial({
        color: 0x059669,
        roughness: 0.5,
        metalness: 0.1,
        emissive: 0x065f46,
        emissiveIntensity: 0.3,
        fog: false,
      });
    } else if (id === "venus") {
      mat = new THREE.MeshStandardMaterial({
        color: 0xd9a441, roughness: 0.52, metalness: 0.02,
        emissive: 0x8a4f16, emissiveIntensity: 0.18,
        fog: false,
      });
    } else if (id === "mars") {
      mat = new THREE.MeshStandardMaterial({
        color: 0xb74f30, roughness: 0.94, metalness: 0.03,
        emissive: 0x4a160d, emissiveIntensity: 0.22,
        fog: false,
      });
    } else if (id === "jupiter") {
      mat = new THREE.MeshStandardMaterial({
        color: 0xd8ac83, roughness: 0.7, metalness: 0,
        emissive: 0x6c3f2c, emissiveIntensity: 0.16,
        fog: false,
      });
    } else if (id === "saturn") {
      mat = new THREE.MeshStandardMaterial({
        color: 0xdcca96, roughness: 0.62, metalness: 0,
        emissive: 0x725d2d, emissiveIntensity: 0.14,
        fog: false,
      });
    } else {
      // Kepler home planet
      mat = new THREE.MeshStandardMaterial({
        color: 0x47758c,
        roughness: 0.78,
        metalness: 0.05,
        emissive: 0x102b3a,
        emissiveIntensity: 0.32,
        transparent: id !== "kepler",
        opacity: id === "kepler" ? 1 : 0.38,
        fog: false,
      });
    }

    if (!body.procedural && ["venus", "mars", "jupiter", "saturn"].includes(id) && mat instanceof THREE.MeshStandardMaterial) {
      mat.color.set(0xffffff);
      mat.map = planetTexture(body);
      mat.bumpMap = planetBumpTexture(body);
      mat.bumpScale = id === "mars" ? 2.6 : id === "venus" ? 0.9 : 0.65;
      hydratePlanetSurfaceTexture(id, mat, () => this.onModelLoaded?.());
    } else if (!body.procedural && ["mercury", "earth"].includes(id) && mat instanceof THREE.MeshStandardMaterial) {
      hydratePlanetSurfaceTexture(id, mat, () => this.onModelLoaded?.());
    }

    // High-poly planetary sphere (80x60 for moons, 128x96 for procedural exoplanets with hills, ridges & craters)
    const segW = body.procedural ? (body.isMoon ? 80 : 128) : 128;
    const segH = body.procedural ? (body.isMoon ? 60 : 96) : 96;
    const geo = new THREE.SphereGeometry(body.radius, segW, segH);
    if (body.procedural) {
      const posAttr = geo.getAttribute("position");
      for (let i = 0; i < posAttr.count; i++) {
        const px = posAttr.getX(i);
        const py = posAttr.getY(i);
        const pz = posAttr.getZ(i);
        const len = Math.hypot(px, py, pz) || 1;
        const nx = px / len;
        const ny = py / len;
        const nz = pz / len;
        const displacedR = body.radius + exoplanetRelief(body, nx, ny, nz);
        posAttr.setXYZ(i, nx * displacedR, ny * displacedR, nz * displacedR);
      }
      posAttr.needsUpdate = true;
      geo.computeVertexNormals();
    }
    const surfaceMesh = new THREE.Mesh(geo, mat);
    // The GLTF includes clouds beyond its terrain: keep the backup under the crust.
    if (id === "kepler") surfaceMesh.scale.setScalar(0.98);
    surfaceMesh.castShadow = !body.procedural;
    surfaceMesh.receiveShadow = !body.procedural;
    surfaceMesh.frustumCulled = true;

    // Atmospheric Rayleigh scattering blending shell (omitted on cloud_sea and diamond_dust,
    // which render surface-hugging Fresnel limbs directly on planetary curvature)
    const isCloudSea = body.biome === "cloud_sea";
    const isDiamondDust = body.biome === "diamond_dust";
    let rayleighMesh: THREE.Mesh | undefined;
    if (!isCloudSea && !isDiamondDust) {
      const rayleighGeo = new THREE.SphereGeometry(body.radius * (body.procedural ? 1.095 : 1.035), 72, 48);
      const rayleighMat = buildHorizonLimbMaterial(
        id === "kepler" ? 0x62b4e6 : body.atmosphereColor,
        body.procedural ? 0.8 : id === "kepler" ? 0.16 : 0.42,
      );
      rayleighMesh = new THREE.Mesh(rayleighGeo, rayleighMat);
      rayleighMesh.renderOrder = 2;
      rayleighMesh.frustumCulled = true;
    }

    // Fresnel atmospheric limb scattering halo (soft BackSide glow feathered to zero)
    const atmoGeo = new THREE.SphereGeometry(body.atmosphereRadius, 72, 48);
    const atmoMat = buildAtmosphereMaterial(
      body.atmosphereColor,
      id === "kepler" ? 0.35 : isDiamondDust ? 0.24 : isCloudSea ? 0.26 : 0.68,
      id !== "kepler",
    );
    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    if (id === "kepler") atmoMesh.scale.setScalar((body.radius * 1.06) / body.atmosphereRadius);
    atmoMesh.frustumCulled = true;

    let cloudMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> | undefined;
    if (body.hasClouds) {
      cloudMesh = new THREE.Mesh(
        new THREE.SphereGeometry(
          body.radius * (isCloudSea ? 1.052 : body.procedural ? 1.105 : 1.024),
          isCloudSea ? 96 : 72,
          isCloudSea ? 72 : 48,
        ),
        isCloudSea
          ? buildCloudSeaUpperDeckMaterial({
              seed: body.seed,
              opacity: 0.32,
              tint: 0xd8f0ea,
            })
          : buildPlanetCloudMaterial({
              seed: body.seed,
              opacity: body.biome === "ringed_giant" ? 0.42 : 0.72,
              tint: body.biome === "cryo_ice" ? 0xe0f5ff : 0xf4f9ff,
            }),
      );
      cloudMesh.name = `${id}-clouds`;
      cloudMesh.frustumCulled = true;
      pGroup.add(cloudMesh);
    }

    const rings = body.hasRings ? buildPlanetaryRings(body) : undefined;
    if (rings) pGroup.add(rings);
    for (const landmark of body.landmarks) {
      pGroup.add(
        isCloudSea && landmark.kind === "storm"
          ? buildCloudSeaEyeLandmark(body, landmark)
          : buildLandmark(body, landmark),
      );
    }

    // The fallback must exist from frame zero, before downloaded detail arrives.
    if (rayleighMesh) pGroup.add(surfaceMesh, rayleighMesh, atmoMesh);
    else pGroup.add(surfaceMesh, atmoMesh);

    // Planetary orbital ring line
    let orbitRing: THREE.Mesh | undefined;
    const orbitDist = Math.hypot(body.position.x, body.position.z);
    if (orbitDist > 100) {
      const ringGeo = new THREE.RingGeometry(orbitDist - 4, orbitDist + 4, 96);
      const ringMat = new THREE.MeshBasicMaterial({
        color: body.atmosphereColor,
        transparent: true,
        opacity: body.procedural ? 0.08 : 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      orbitRing = new THREE.Mesh(ringGeo, ringMat);
      orbitRing.rotation.x = Math.PI / 2;
      orbitRing.frustumCulled = true;
      this.systemGroup.add(orbitRing);
    }

    this.systemGroup.add(pGroup);
    this.planets.set(id, {
      body,
      group: pGroup,
      surfaceMesh,
      atmosphereMesh: atmoMesh,
      rayleighMesh,
      cloudMesh,
      orbitRing,
      rings,
    });
  }

  /**
   * Mineral Specimen Outcrops:
   * Empty site containers receive clones of the downloaded mineral asset.
   */
  private buildMineralSpecimens() {
    for (const site of MINERAL_OUTCROPS) {
      if (site.id === "spawn_mineral") continue;
      const spec = MINERAL_SAMPLES[site.id];
      if (!spec) continue;

      const cluster = new THREE.Group();
      cluster.position.set(site.x, site.y, site.z);
      cluster.userData = { mineralId: spec.id, mineral: spec };

      this.mineralNodes.add(cluster);
    }
  }

  /** Switch between Spaceship models */
  switchShip(kind: SpaceshipKind) {
    this.activeShip = this.shipState ? this.shipState.kind ?? "light_fighter" : kind;
  }
  private parkShip(kind: SpaceshipKind, model: THREE.Group) {
    const spawn = SPAWN_FLEET[kind];
    alignShipToGround(model, spawn.position.x, spawn.position.z,
      spawn.yaw,
      spawn.halfWidth, spawn.halfLength, spawn.clearance);
  }

  setShipState(ship: RenderShip | null, dt = Infinity, rotationDt?: number) {
    const changed = this.activeShip !== (ship?.kind ?? "light_fighter");
    this.shipState = ship;
    this.activeShip = ship?.kind ?? "light_fighter";
    for (const [kind, model] of this.shipMeshes) {
      if (model === this.adventureShip) continue;
      if (ship && kind === this.activeShip) {
        updateShipTransform(
          model,
          ship,
          changed ? Infinity : dt,
          changed ? Infinity : rotationDt,
        );
      } else {
        this.parkShip(kind, model);
      }
    }
  }

  /** Trigger a Star Citizen-style holographic radar scan wave across the active procedural planet. */
  triggerScanPulse(origin: { x: number; y: number; z: number }, planetId?: string | null): string | null {
    let targetEntry = planetId ? this.planets.get(planetId) : undefined;
    if (!targetEntry || !targetEntry.body.procedural) {
      let bestDist = Infinity;
      for (const entry of this.planets.values()) {
        if (!entry.body.procedural) continue;
        const d = Math.hypot(
          origin.x - entry.body.position.x,
          origin.y - entry.body.position.y,
          origin.z - entry.body.position.z,
        );
        if (d < bestDist) {
          bestDist = d;
          targetEntry = entry;
        }
      }
    }
    if (!targetEntry || !(targetEntry.surfaceMesh.material instanceof THREE.ShaderMaterial)) {
      return null;
    }
    const uniforms = targetEntry.surfaceMesh.material.uniforms;
    if (uniforms.uScanTime && uniforms.uScanOrigin) {
      uniforms.uScanTime.value = this.elapsedTime;
      (uniforms.uScanOrigin.value as THREE.Vector3).set(origin.x, origin.y, origin.z);
    }
    return targetEntry.body.id;
  }

  /** Step solar system rotation & flight physics */
  step(dt: number, shipPos: { x: number; y: number; z: number; planet?: string | null }) {
    this.elapsedTime += Number.isFinite(dt) && dt > 0 ? dt : 0;
    const capture = celestialCapture(shipPos);
    const requested =
      shipPos.planet && shipPos.planet !== HOME_GLOBE_ID ? SOLAR_SYSTEM[shipPos.planet] : null;
    const current = capture?.body ?? (requested?.landable !== false ? requested : null);
    let altitude: number;
    if (current) {
      altitude = Math.max(
        0,
        Math.hypot(
          shipPos.x - current.position.x,
          shipPos.y - current.position.y,
          shipPos.z - current.position.z,
        ) - current.radius,
      );
    } else if (shipPos.planet === HOME_GLOBE_ID) {
      const hc = HOME_PLANET_SPHERE.center;
      const dx = shipPos.x - hc.x;
      const dy = shipPos.y - hc.y;
      const dz = shipPos.z - hc.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      altitude = Math.max(0, d - homeSphereRadiusAt(dx / d, dy / d, dz / d));
    } else {
      altitude = Math.max(0, shipPos.y - groundAt(shipPos.x, shipPos.z));
    }
    this.flightAltitude = altitude;
    this.currentPlanet = current?.id ?? "kepler";
    if (altitude > 350 && this.flightMode === "surface") this.flightMode = "cruise";
    else if (altitude <= 300 && this.flightMode === "cruise") this.flightMode = "surface";
    const captured = capture?.body.id ?? null;
    if (captured !== this.capturedPlanet) this.onModelLoaded?.();
    this.capturedPlanet = captured;
    this.mercuryOrbitEntered = captured === "mercury";

    // Extract camera frustum planes once per frame for shared LOD culling
    this.camera.updateMatrixWorld();
    const isPerspective = this.camera.projectionMatrix.elements[15] === 0;
    if (isPerspective) {
      this.frustumMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this.viewFrustum.setFromProjectionMatrix(this.frustumMatrix);
      for (let i = 0; i < 6; i++) {
        const p = this.viewFrustum.planes[i];
        this.frustumPlanes[i].normal.x = p.normal.x;
        this.frustumPlanes[i].normal.y = p.normal.y;
        this.frustumPlanes[i].normal.z = p.normal.z;
        this.frustumPlanes[i].constant = p.constant;
      }
    }
    const lodStats = { high: 0, medium: 0, low: 0, culled: 0 };

    // Altitude factor: 0 on ground, 1 in deep space cruise via smoothstep
    const groundLevel = 15;
    const orbitAltitude = 450;
    const tAtmo = THREE.MathUtils.clamp((shipPos.y - groundLevel) / (orbitAltitude - groundLevel), 0, 1);
    const spaceFactor = tAtmo * tAtmo * (3 - 2 * tAtmo); // smoothstep
    const rayleighBlend = 1.0 - spaceFactor;
    // Update ALL planets:
    // STRICT RULE: NEVER set visible = false in surface mode! All planets remain visible and rely on frustum culling.
    for (const [id, entry] of this.planets) {
      const rotationStep = (entry.body.rotationSpeed ?? 0.08) * dt;
      // Keep displaced 3D procedural crusts & landmarks aligned with world-space physics relief;
      // clouds continue rotating overhead.
      if (!entry.body.procedural) {
        entry.surfaceMesh.rotation.y += rotationStep;
        if (entry.highDetail) entry.highDetail.rotation.y += rotationStep;
        for (const child of entry.group.children) {
          // Landmarks rotate about the same center as the textured crust.
          if (child.name.startsWith("landmark-")) child.rotation.y += rotationStep;
        }
      } else if (entry.surfaceMesh.material instanceof THREE.ShaderMaterial && entry.surfaceMesh.material.uniforms?.uTime) {
        entry.surfaceMesh.material.uniforms.uTime.value = this.elapsedTime;
      }
      if (entry.body.biome === "cloud_sea") {
        for (const child of entry.group.children) {
          if (child.name.startsWith("landmark-") && child instanceof THREE.Mesh && child.material instanceof THREE.ShaderMaterial && child.material.uniforms?.time) {
            child.material.uniforms.time.value = this.elapsedTime;
          }
        }
      }
      // Keep body container, fallback crust, highDetail & rings mounted with native frustumCulled=true
      // (prevents 1-frame pop-in on rapid camera turns); use shared LOD evaluation to cull orbit rings
      // and pause off-screen cloud/portal shader updates.
      const lod = FrustumCullingEngine.evaluateLOD(
        {
          center: entry.body.position,
          radius: entry.body.atmosphereRadius * (entry.body.hasRings ? 2.4 : 1.15),
        },
        this.camera.position,
        this.frustumPlanes,
        entry.body.radius * 4.5,
        entry.body.radius * 12,
        28000,
      );
      lodStats[lod]++;
      if (entry.portal && lod !== "culled") entry.portal.material.uniforms.time.value += dt;
      if (entry.portalParticles && lod !== "culled") entry.portalParticles.rotation.z -= dt * 0.35;
      if (entry.cloudMesh && lod !== "culled") {
        entry.cloudMesh.material.uniforms.time.value += dt;
        entry.cloudMesh.rotation.y +=
          entry.body.biome === "cloud_sea" ? -rotationStep * 0.85 : rotationStep * 1.25;
      }
      entry.group.visible = true; // All planets must remain visible through frustum culling
      entry.group.frustumCulled = true;
      entry.surfaceMesh.visible = true;
      entry.surfaceMesh.frustumCulled = true;
      if (entry.highDetail) {
        entry.highDetail.visible = true;
        entry.highDetail.frustumCulled = true;
      }
      if (entry.cloudMesh) {
        entry.cloudMesh.visible = true;
        entry.cloudMesh.frustumCulled = true;
      }
      if (entry.orbitRing) {
        entry.orbitRing.visible = this.flightMode === "cruise" || lod !== "culled";
      }

      // Atmospheric Rayleigh scattering blending:
      if (entry.rayleighMesh) {
        entry.rayleighMesh.visible = true;
        entry.rayleighMesh.frustumCulled = true;
        if (entry.rayleighMesh.material instanceof THREE.ShaderMaterial && entry.rayleighMesh.material.uniforms?.intensity) {
          entry.rayleighMesh.material.uniforms.intensity.value =
            entry.body.procedural
              ? THREE.MathUtils.lerp(0.68, 0.92, rayleighBlend)
              : id === "kepler"
                ? 0.16 * rayleighBlend
                : THREE.MathUtils.lerp(0.32, 0.44, rayleighBlend);
        } else {
          const mat = entry.rayleighMesh.material as THREE.MeshBasicMaterial;
          mat.opacity = (id === "kepler" ? 0.04 : 0.14) * rayleighBlend;
        }
      }
      if (entry.atmosphereMesh) {
        entry.atmosphereMesh.visible = true;
        entry.atmosphereMesh.frustumCulled = true;
        const atmoMat = entry.atmosphereMesh.material as THREE.ShaderMaterial;
        if (atmoMat.uniforms?.intensity) {
          atmoMat.uniforms.intensity.value =
            id === "kepler"
              ? 0.38
              : entry.body.biome === "diamond_dust"
                ? THREE.MathUtils.lerp(0.05, 0.11, rayleighBlend)
                : entry.body.biome === "cloud_sea"
                  ? THREE.MathUtils.lerp(0.18, 0.28, rayleighBlend)
                  : THREE.MathUtils.lerp(0.58, 0.85, rayleighBlend);
        }
      }
    }
    this.lastLodStats = lodStats;
    // Update local high-density 2.5 m terrain patch and orbital-to-surface spherical quadtree CDLOD
    const patchEntry =
      current?.procedural ? this.planets.get(current.id) : null;
    this.localTerrainPatch.update(
      shipPos,
      patchEntry?.body ?? null,
      (patchEntry?.surfaceMesh.material as THREE.Material | undefined) ?? null,
      this.renderedCosmosSeed,
    );

    let cdlodEntry = patchEntry ?? null;
    if (!cdlodEntry) {
      let bestAlt = Infinity;
      for (const entry of this.planets.values()) {
        if (!entry.body.procedural) continue;
        const dx = shipPos.x - entry.body.position.x;
        const dy = shipPos.y - entry.body.position.y;
        const dz = shipPos.z - entry.body.position.z;
        const alt = Math.hypot(dx, dy, dz) - entry.body.radius;
        const maxRange = Math.max(1200, entry.body.radius * 3.2);
        if (alt <= maxRange && alt < bestAlt) {
          bestAlt = alt;
          cdlodEntry = entry;
        }
      }
    }
    this.sphericalCdlod.update(
      shipPos,
      cdlodEntry?.body ?? null,
      (cdlodEntry?.surfaceMesh.material as THREE.Material | undefined) ?? null,
      this.renderedCosmosSeed,
    );

    // Mineral clusters crystal oscillation
    this.mineralNodes.children.forEach((c, idx) => {
      c.rotation.y += 0.4 * dt * (idx % 2 === 0 ? 1 : -1);
    });
  }


  /**
   * Asynchronously load real downloaded Sketchfab models with anti-clipping normalization.
   * Runs progressively in background so game boot is instantaneous and never blocked.
   */
  async loadAssets(loader: GLTFLoader) {
    const loadSafe = async (url: string) => {
      try {
        return await loader.loadAsync(url);
      } catch {
        this.assetErrors.push(url);
        return null;
      }
    };

    const loadModel = async (key: string, url: string, targetSize = 1) => {
      const gltf = await loadSafe(url);
      if (!gltf) return null;
      const model = key === "kepler_surface"
        ? normalizePlanetModel(gltf.scene, targetSize / 2)
        : normalizeModelContainer(gltf.scene, targetSize,
          key === "fighter" || key === "intergalactic" ? Math.PI : 0);
      this.downloadedAssets.set(key, model);
      this.assetLibrary.add(model);
      return model;
    };

    // Enqueue all tiered hydration tasks together into LazyAssetScheduler (max 2 concurrent)
    // so priority ordering (fleet 100 -> nearest planets 80..65 -> hoverboard 45 -> minerals 25) applies cross-tier.
    const schedule = (id: string, priority: number, load: () => Promise<unknown>) =>
      this.assetScheduler.requestAsset({ id, priority, load }).catch(() => null);

    const tasks: Promise<unknown>[] = [];

    for (const spawn of Object.values(SPAWN_FLEET)) {
      if (spawn.kind === "light_fighter" && this.adventureShip) continue;
      const container = this.shipMeshes.get(spawn.kind)!;
      tasks.push(schedule(`ship:${spawn.kind}`, 100, async () => {
        const model = await loadModel(spawn.assetKey, spawn.asset, spawn.modelSize);
        if (!model) return null;
        container.add(model);
        container.userData.chassisClearance = model.userData.chassisClearance;
        this.setShipState(this.shipState);
        this.onModelLoaded?.();
        return model;
      }));
    }

    const replacePlanet = async (id: string, key: string, url: string) => {
      const model = await loadModel(key, url, this.planets.get(id)!.body.radius * 2);
      const entry = this.planets.get(id);
      if (!model || !entry) return;
      clean3DEntityText(model);
      model.visible = true;
      model.frustumCulled = true;
      if (id === "kepler") {
        model.traverse((node) => {
          if (!(node instanceof THREE.Mesh)) return;
          // Preserve the authored colors, ocean and clouds at sky distances.
          node.castShadow = false;
          node.receiveShadow = false;
          for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
            material.fog = false;
          }
        });
      }
      entry.highDetail = model;
      entry.group.add(model);
      this.onModelLoaded?.();
    };

    const planetLoads: Array<readonly [string, string, string, number]> = [
      ["mercury", "mercury", "/assets/models/mercury/scene.gltf", 80],
      ["kepler", "kepler_surface", "/assets/models/stylized_planet/scene.gltf", 75],
      ["earth", "earth", "/assets/models/earth/scene.gltf", 65],
    ];
    const camPos = this.camera.position;
    planetLoads.sort((a, b) => {
      const pa = this.planets.get(a[0])?.body.position;
      const pb = this.planets.get(b[0])?.body.position;
      const da = pa ? Math.hypot(pa.x - camPos.x, pa.y - camPos.y, pa.z - camPos.z) : Infinity;
      const db = pb ? Math.hypot(pb.x - camPos.x, pb.y - camPos.y, pb.z - camPos.z) : Infinity;
      return da - db;
    });
    for (const [id, key, url, pri] of planetLoads) {
      tasks.push(schedule(`planet:${id}`, pri, () => replacePlanet(id, key, url)));
    }

    tasks.push(schedule("equip:hoverboard", 45, () =>
      loadModel("hoverboard", "/assets/models/hoverboard/scene.gltf", 1.35),
    ));
    tasks.push(schedule("env:minerals", 25, () =>
      loadModel("minerals", "/assets/models/minerals/scene.gltf", 2.5).then((model) => {
        if (model) {
          clean3DEntityText(model);
          this.mineralTemplate = model.clone(true);
          if (this.mineralsModel) {
            this.mineralsModel.add(model);
            for (const cluster of this.mineralNodes.children) {
              if (cluster.userData.mineralId && cluster.children.length === 0) cluster.add(model.clone(true));
            }
          }
        }
        return model;
      }),
    ));
    await Promise.all(tasks);
    this.onModelLoaded?.();
  }
}
