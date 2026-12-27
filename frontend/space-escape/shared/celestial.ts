/**
 * Celestial Bodies, Spherical Gravity, Interplanetary Spaceflight & Mineral Samples.
 * Pure mathematical and behavioral definitions, fully decoupled from DOM & WebGL.
 */
import { celestialSurfaceRadiusAt } from "./cosmos-genesis";
import {
  DEFAULT_COSMOS_SEED,
  DEFAULT_PROCEDURAL_PLANET_COUNT,
  generateSeededPlanets,
  normalizeCosmosSeed,
  type CelestialBody,
  type CelestialLandmark,
  type PlanetMatterState,
  type ProceduralBiome,
  type Vec3,
} from "./procedural-cosmos";

export {
  DEFAULT_COSMOS_SEED,
  DEFAULT_PROCEDURAL_PLANET_COUNT,
  celestialSurfaceRadiusAt,
  generateSeededPlanets,
  normalizeCosmosSeed,
  type CelestialBody,
  type CelestialLandmark,
  type PlanetMatterState,
  type ProceduralBiome,
  type Vec3,
};

/**
 * Canonical horizon warp gate IDs in clockwise traversal order.
 * Order is load-bearing: `tickWarpGates` maps each gate to the next entry in this tuple.
 */
export const WARP_GATE_IDS = [
  "warpgate",
  "warpgate_east",
  "warpgate_south",
  "warpgate_west",
] as const;

export type WarpGateId = (typeof WARP_GATE_IDS)[number];

const WARP_GATE_YAW: Record<WarpGateId, number> = {
  warpgate: 0,
  warpgate_east: -Math.PI / 2,
  warpgate_south: Math.PI,
  warpgate_west: Math.PI / 2,
};

/** Canonical Y-axis rotation for each horizon warp gate frame. */
export function warpGateYaw(id: string): number {
  return Object.hasOwn(WARP_GATE_YAW, id) ? WARP_GATE_YAW[id as WarpGateId] : 0;
}

/** Authored core solar system catalog (immutable baseline). */
export const BASE_SOLAR_SYSTEM: Record<string, CelestialBody> = {
  kepler: {
    id: "kepler",
    name: "开普勒-07 (母星)",
    subtitle: "KEPLER / HOME BASIN",
    radius: 420,
    atmosphereRadius: 650,
    gravity: 7.5,
    position: { x: 2600, y: 4600, z: -8200 },
    color: 0x243b55,
    atmosphereColor: 0x38bdf8,
    unlocked: true,
    landingSite: { x: 2600, y: 5021, z: -8200 },
    rotationSpeed: 0.05,
    hasRings: true,
    ringInnerRadius: 680,
    ringOuterRadius: 1250,
    ringColor: 0x8ecae6,
    landmarks: [{ id: "home-basin", name: "Home Basin", kind: "basin", latitude: 58, longitude: 20, size: 65, color: 0x47758c }],
  },
  mercury: {
    id: "mercury",
    name: "水星 (替换月球)",
    subtitle: "MERCURY BASIN",
    radius: 320,
    atmosphereRadius: 480,
    gravity: 3.7,
    position: { x: -3200, y: 1200, z: -5400 },
    color: 0x8a929a,
    atmosphereColor: 0x475569,
    unlocked: true,
    landingSite: { x: -3200, y: 1525, z: -5400 },
    rotationSpeed: 0.04,
    landmarks: [{ id: "caloris-basin", name: "Caloris Basin", kind: "basin", latitude: 31, longitude: 48, size: 64, color: 0x666a70 }],
  },
  earth: {
    id: "earth",
    name: "蓝星地球",
    subtitle: "TERRA / CRADLE OF MANKIND",
    radius: 680,
    atmosphereRadius: 1050,
    gravity: 9.8,
    position: { x: 4200, y: 2600, z: -7200 },
    color: 0x1d4ed8,
    atmosphereColor: 0x60a5fa,
    unlocked: true,
    landingSite: { x: 4200, y: 3285, z: -7200 },
    landmarks: [{ id: "himalayas", name: "Himalayas", kind: "mountain", latitude: 28, longitude: 86, size: 65, color: 0xdce5eb }],
  },
  venus: {
    id: "venus", name: "金星", subtitle: "VENUS / SULFURIC CLOUDS",
    radius: 640, atmosphereRadius: 920, gravity: 8.87,
    position: { x: -1800, y: 2100, z: -8400 },
    color: 0xd9a441, atmosphereColor: 0xf5c76b, unlocked: true,
    landingSite: { x: -1800, y: 2745, z: -8400 },
    rotationSpeed: -0.025,
    landmarks: [{ id: "ishtar-terra", name: "Ishtar Terra", kind: "plateau", latitude: 65, longitude: 20, size: 145, color: 0xf2cf82 }],
  },
  mars: {
    id: "mars", name: "火星", subtitle: "MARS / IRON OXIDE FRONTIER",
    radius: 380, atmosphereRadius: 550, gravity: 3.72,
    position: { x: 6400, y: 3200, z: -3800 },
    color: 0xb74f30, atmosphereColor: 0xe88a58, unlocked: true,
    landingSite: { x: 6400, y: 3585, z: -3800 },
    rotationSpeed: 0.035,
    landmarks: [
      { id: "olympus-mons", name: "Olympus Mons", kind: "mountain", latitude: 19, longitude: -35, size: 78, color: 0xd78654 },
      { id: "valles-marineris", name: "Valles Marineris", kind: "canyon", latitude: -14, longitude: 24, size: 145, color: 0x612d24 },
    ],
  },
  jupiter: {
    id: "jupiter", name: "木星", subtitle: "JUPITER / GREAT RED SPOT",
    radius: 1350, atmosphereRadius: 1750, gravity: 24.79,
    position: { x: -9200, y: 4800, z: -11800 },
    color: 0xd8ac83, atmosphereColor: 0xf0cba0, unlocked: true,
    landingSite: { x: -9200, y: 6155, z: -11800 },
    rotationSpeed: 0.065,
    landmarks: [{ id: "great-red-spot", name: "Great Red Spot", kind: "storm", latitude: -22, longitude: 25, size: 340, color: 0xb94128 }],
  },
  saturn: {
    id: "saturn", name: "土星", subtitle: "SATURN / RINGED GIANT",
    radius: 1080, atmosphereRadius: 1420, gravity: 10.44,
    position: { x: 12200, y: 5400, z: -14800 },
    color: 0xdcca96, atmosphereColor: 0xf2ddb0, unlocked: true,
    landingSite: { x: 12200, y: 6485, z: -14800 },
    rotationSpeed: 0.055,
    hasRings: true, ringInnerRadius: 1600, ringOuterRadius: 2800, ringColor: 0xe2d9b8,
    landmarks: [{ id: "polar-hexagon", name: "Polar Hexagon", kind: "storm", latitude: 86, longitude: 0, size: 210, color: 0x9e9467 }],
  },
  warpgate: {
    id: "warpgate", name: "古代跃迁星门·北", subtitle: "ANCIENT GATE / NORTH HORIZON",
    radius: 350, atmosphereRadius: 350, gravity: 0, landable: false,
    position: { x: 0, y: 3900, z: -8800 },
    color: 0x748494, atmosphereColor: 0x38bdf8, unlocked: true,
    landingSite: { x: 0, y: 3900, z: -8400 },
    rotationSpeed: 0,
    landmarks: [{ id: "azure-horizon", name: "Azure Horizon", kind: "portal", latitude: 0, longitude: 0, size: 290, color: 0x38bdf8 }],
  },
  warpgate_south: {
    id: "warpgate_south", name: "古代跃迁星门·南", subtitle: "ANCIENT GATE / SOUTH HORIZON",
    radius: 350, atmosphereRadius: 350, gravity: 0, landable: false,
    position: { x: 0, y: 3900, z: 8800 },
    color: 0x748494, atmosphereColor: 0x38bdf8, unlocked: true,
    landingSite: { x: 0, y: 3900, z: 8400 },
    rotationSpeed: 0,
    landmarks: [{ id: "azure-horizon-south", name: "Azure Horizon South", kind: "portal", latitude: 0, longitude: 0, size: 290, color: 0x38bdf8 }],
  },
  warpgate_east: {
    id: "warpgate_east", name: "古代跃迁星门·东", subtitle: "ANCIENT GATE / EAST HORIZON",
    radius: 350, atmosphereRadius: 350, gravity: 0, landable: false,
    position: { x: 8800, y: 3900, z: 0 },
    color: 0x748494, atmosphereColor: 0x38bdf8, unlocked: true,
    landingSite: { x: 8400, y: 3900, z: 0 },
    rotationSpeed: 0,
    landmarks: [{ id: "azure-horizon-east", name: "Azure Horizon East", kind: "portal", latitude: 0, longitude: 0, size: 290, color: 0x38bdf8 }],
  },
  warpgate_west: {
    id: "warpgate_west", name: "古代跃迁星门·西", subtitle: "ANCIENT GATE / WEST HORIZON",
    radius: 350, atmosphereRadius: 350, gravity: 0, landable: false,
    position: { x: -8800, y: 3900, z: 0 },
    color: 0x748494, atmosphereColor: 0x38bdf8, unlocked: true,
    landingSite: { x: -8400, y: 3900, z: 0 },
    rotationSpeed: 0,
    landmarks: [{ id: "azure-horizon-west", name: "Azure Horizon West", kind: "portal", latitude: 0, longitude: 0, size: 290, color: 0x38bdf8 }],
  },
  stylized: {
    id: "stylized",
    name: "绿意新星",
    subtitle: "VERDANT EDEN",
    radius: 360,
    atmosphereRadius: 560,
    gravity: 6.2,
    position: { x: -4800, y: 3100, z: 4200 },
    color: 0x10b981,
    atmosphereColor: 0x34d399,
    unlocked: false,
    landingSite: { x: -4800, y: 3465, z: 4200 },
    landmarks: [{ id: "emerald-basin", name: "Emerald Basin", kind: "basin", latitude: 35, longitude: -40, size: 72, color: 0x046c4e }],
  },
  cloud_sea: {
    id: "cloud_sea",
    name: "云海星",
    subtitle: "CLOUD SEA / GILDED JADE NEBULA WORLD",
    radius: 540,
    atmosphereRadius: 760,
    gravity: 6.8,
    position: { x: -800, y: 2900, z: 4600 },
    color: 0x104c52,
    accentColor: 0xeab65b,
    atmosphereColor: 0x7ae7cf,
    unlocked: true,
    landable: true,
    procedural: true,
    seed: 8191,
    biome: "cloud_sea",
    matterState: "solid",
    hasClouds: true,
    rotationSpeed: 0.018,
    landingSite: {
      x: -800,
      y:
        2900 +
        celestialSurfaceRadiusAt(
          { radius: 540, biome: "cloud_sea", seed: 8191, procedural: true },
          0,
          1,
          0,
        ) +
        5,
      z: 4600,
    },
    landmarks: [
      { id: "gilded-eye-storm", name: "Gilded Eye", kind: "storm", latitude: 22, longitude: -34, size: 112, color: 0x2ea89c },
    ],
  },
  diamond_dust: {
    id: "diamond_dust",
    name: "流麻星",
    subtitle: "DIAMOND DUST / MINERAL GLINT WORLD",
    radius: 520,
    atmosphereRadius: 720,
    gravity: 6.4,
    position: { x: 3400, y: 2400, z: 3800 },
    color: 0x0d3f3c,
    accentColor: 0xe6a83c,
    atmosphereColor: 0x56f0c8,
    unlocked: true,
    landable: true,
    procedural: true,
    seed: 7077,
    biome: "diamond_dust",
    matterState: "solid",
    hasClouds: false,
    rotationSpeed: 0.025,
    landingSite: {
      x: 3400,
      y:
        2400 +
        celestialSurfaceRadiusAt(
          { radius: 520, biome: "diamond_dust", seed: 7077, procedural: true },
          0,
          1,
          0,
        ) +
        5,
      z: 3800,
    },
    landmarks: [
      { id: "jade-swirl-basin", name: "Jade Swirl Basin", kind: "basin", latitude: 18, longitude: -22, size: 84, color: 0x20a888 },
    ],
  },
  salt_plateau: {
    id: "salt_plateau",
    name: "盐湖高原星",
    subtitle: "SALT PLATEAU / HIGHLAND SALINE BASIN",
    radius: 500,
    atmosphereRadius: 710,
    gravity: 7.4,
    position: { x: -3400, y: 2300, z: 1400 },
    color: 0x9b6b43,
    accentColor: 0xdfcdb2,
    atmosphereColor: 0x9bd2e8,
    unlocked: true,
    landable: true,
    procedural: true,
    seed: 9241,
    biome: "salt_plateau",
    matterState: "solid",
    hasClouds: false,
    rotationSpeed: 0.012,
    landingSite: {
      x: -3400,
      y:
        2300 +
        celestialSurfaceRadiusAt(
          { radius: 500, biome: "salt_plateau", seed: 9241, procedural: true },
          0,
          1,
          0,
        ) +
        5,
      z: 1400,
    },
    landmarks: [
      { id: "saline-survey-pass", name: "Survey Relay Pass", kind: "plateau", latitude: 24, longitude: -126, size: 72, color: 0xd8c3a5 },
      { id: "alkali-basin-north", name: "Alkali Basin", kind: "basin", latitude: 12, longitude: -120, size: 96, color: 0x2c8a86 },
    ],
  },
};

/** Live solar system catalog: authored core bodies + deterministic seeded procedural exoplanets. */
export const SOLAR_SYSTEM: Record<string, CelestialBody> = { ...BASE_SOLAR_SYSTEM };

let activeCosmosSeed = -1;
let activeCosmosKey = "";
const cosmosSeedCache = new Map<string, Record<string, CelestialBody>>();

export function getActiveCosmosSeed(): number {
  return activeCosmosSeed;
}

/**
 * Synchronize procedural exoplanets in `SOLAR_SYSTEM` to a deterministic numeric seed.
 * Authored core bodies remain untouched; returns true if procedural entries changed.
 */
export function syncCosmosSeed(
  seed: number = DEFAULT_COSMOS_SEED,
  count: number = DEFAULT_PROCEDURAL_PLANET_COUNT,
): boolean {
  const normalized = normalizeCosmosSeed(seed);
  const clampedCount = Math.max(0, Math.min(24, Math.floor(count)));
  const cacheKey = `${normalized}:${clampedCount}`;
  if (cacheKey === activeCosmosKey) return false;
  for (const key of Object.keys(SOLAR_SYSTEM)) {
    if (SOLAR_SYSTEM[key]?.procedural && !Object.hasOwn(BASE_SOLAR_SYSTEM, key)) {
      delete SOLAR_SYSTEM[key];
    }
  }
  let generated = cosmosSeedCache.get(cacheKey);
  if (!generated) {
    generated = generateSeededPlanets(
      normalized,
      Object.values(BASE_SOLAR_SYSTEM),
      clampedCount,
    );
    if (cosmosSeedCache.size >= 16) {
      const oldest = cosmosSeedCache.keys().next().value;
      if (oldest !== undefined) cosmosSeedCache.delete(oldest);
    }
    cosmosSeedCache.set(cacheKey, generated);
  }
  Object.assign(SOLAR_SYSTEM, generated);
  activeCosmosSeed = normalized;
  activeCosmosKey = cacheKey;
  return true;
}

syncCosmosSeed(DEFAULT_COSMOS_SEED);

/** Local position on the spherical crust, shared by scenic geometry and navigation. */
export function landmarkPosition(body: CelestialBody, landmark: CelestialLandmark, height = 0): Vec3 {
  const latitude = landmark.latitude * Math.PI / 180;
  const longitude = landmark.longitude * Math.PI / 180;
  const radius = body.radius + height;
  return {
    x: radius * Math.cos(latitude) * Math.sin(longitude),
    y: radius * Math.sin(latitude),
    z: radius * Math.cos(latitude) * Math.cos(longitude),
  };
}

/** The same capture boundary is used by ships, avatars, rendering and cameras. */
export function celestialCapture(pos: Vec3, bodies: readonly CelestialBody[] = Object.values(SOLAR_SYSTEM)) {
  let nearest: CelestialBody | null = null;
  let nearestDistance = Infinity;
  let bestRelativeDistance = Infinity;
  for (const body of bodies) {
    if (body.landable === false || body.gravity <= 0) continue;
    const distance = Math.hypot(pos.x - body.position.x, pos.y - body.position.y, pos.z - body.position.z);
    const captureRadius = body.atmosphereRadius + 220;
    if (distance < captureRadius && distance / captureRadius < bestRelativeDistance) {
      nearest = body;
      nearestDistance = distance;
      bestRelativeDistance = distance / captureRadius;
    }
  }
  if (!nearest) return null;
  const normal =
    nearestDistance > 0.0001
      ? {
          x: (pos.x - nearest.position.x) / nearestDistance,
          y: (pos.y - nearest.position.y) / nearestDistance,
          z: (pos.z - nearest.position.z) / nearestDistance,
        }
      : { x: 0, y: 1, z: 0 };
  const surfaceR = celestialSurfaceRadiusAt(nearest, normal.x, normal.y, normal.z);
  const denom = Math.max(1, nearest.atmosphereRadius + 220 - surfaceR - 2);
  const t = Math.max(0, Math.min(1, (nearest.atmosphereRadius + 220 - nearestDistance) / denom));
  return {
    body: nearest,
    altitude: nearestDistance - surfaceR,
    weight: t * t * (3 - 2 * t),
    normal,
  };
}

/** Space flight cruise states */
export type FlightFlightMode =
  | "surface" // On spherical surface or walking
  | "ascent" // Breaking through atmosphere
  | "cruise" // Deep space solar system cruise
  | "reentry"; // Approaching planet & landing

/** Spaceship types */
export type SpaceshipKind =
  | "light_fighter" // High speed light fighter
  | "intergalactic"; // Long-range warp-drive starship

export interface FlightSystemState {
  mode: FlightFlightMode;
  shipKind: SpaceshipKind;
  currentPlanet: string;
  targetPlanet: string;
  warpPower: number; // 0..100 Warp charge
  throttle: number; // 0..1
  velocity: Vec3;
  altitude: number; // Distance above current planet surface
}

/** Mineral specimen classification (Based on Slovenian Natural History Museum) */
export interface MineralSpecimen {
  id: string;
  name: string;
  formula: string;
  crystalSystem: string;
  color: string;
  hardness: number; // Mohs scale
  rarity: "common" | "rare" | "epic" | "legendary";
  description: string;
  planetId: string;
  xpReward: number;
}

export const MINERAL_SAMPLES: Record<string, MineralSpecimen> = {
  calcite: {
    id: "calcite",
    name: "冰洲石 (方解石)",
    formula: "CaCO₃",
    crystalSystem: "三方晶系",
    color: "#e0f2fe",
    hardness: 3.0,
    rarity: "common",
    description: "具备极强双折射率的透明方解石晶体，常用于精密光学取景器透镜偏光校准。",
    planetId: "kepler",
    xpReward: 60,
  },
  pyrite: {
    id: "pyrite",
    name: "晶立方黄铁矿",
    formula: "FeS₂",
    crystalSystem: "等轴晶系",
    color: "#fef08a",
    hardness: 6.5,
    rarity: "rare",
    description: "具有完美立方体几何结晶与金属光泽的天然硫铁矿，是耐高温电磁线圈的优质超导掺杂剂。",
    planetId: "mercury",
    xpReward: 120,
  },
  amethyst: {
    id: "amethyst",
    name: "星核紫水晶",
    formula: "SiO₂:Fe³⁺",
    crystalSystem: "三方晶系 (六方柱)",
    color: "#c084fc",
    hardness: 7.0,
    rarity: "epic",
    description: "受外星高能宇宙射线激发着色的深紫石英晶簇，内部蕴含高密度离子共振腔。",
    planetId: "stylized",
    xpReward: 250,
  },
  celestite: {
    id: "celestite",
    name: "天青石能源核",
    formula: "SrSO₄",
    crystalSystem: "斜方晶系",
    color: "#38bdf8",
    hardness: 3.5,
    rarity: "legendary",
    description: "呈现梦幻天蓝色的板状重晶石族矿物，高纯度锶同位素可作为曲率引擎等离子催化剂。",
    planetId: "earth",
    xpReward: 500,
  },
};

/**
 * Mathematical Spherical Gravity calculation:
 * Returns the gravity acceleration vector pointing directly toward planet center.
 */
export function sphericalGravity(
  pos: Vec3,
  planet: CelestialBody,
): { gravityVec: Vec3; altitude: number; upNormal: Vec3 } {
  const dx = pos.x - planet.position.x;
  const dy = pos.y - planet.position.y;
  const dz = pos.z - planet.position.z;
  const dist = Math.hypot(dx, dy, dz) || 1;

  const nx = dx / dist;
  const ny = dy / dist;
  const nz = dz / dist;

  const surfaceR = celestialSurfaceRadiusAt(planet, nx, ny, nz);
  const altitude = dist - surfaceR;

  // Atmospheric falloff: inside atmosphere full gravity, outside tapers smoothly
  let factor = 1.0;
  if (dist > planet.atmosphereRadius) {
    const spaceDist = dist - planet.atmosphereRadius;
    factor = Math.max(0, 1.0 - spaceDist / (planet.atmosphereRadius * 0.8));
  }

  const g = planet.gravity * factor;

  return {
    gravityVec: { x: -nx * g, y: -ny * g, z: -nz * g },
    altitude,
    upNormal: { x: nx, y: ny, z: nz },
  };
}

/**
 * Spherical coordinate wrapping (Columbus "The world is round"):
 * When player moves around a sphere, wraps Great Circle coordinates seamlessly.
 */
export function projectToSphere(
  pos: Vec3,
  planet: CelestialBody,
  heightOffset = 0,
): Vec3 {
  const dx = pos.x - planet.position.x;
  const dy = pos.y - planet.position.y;
  const dz = pos.z - planet.position.z;
  const dist = Math.hypot(dx, dy, dz);
  const nx = dist > 1e-6 ? dx / dist : 0;
  const ny = dist > 1e-6 ? dy / dist : 1;
  const nz = dist > 1e-6 ? dz / dist : 0;
  const targetDist = celestialSurfaceRadiusAt(planet, nx, ny, nz) + heightOffset;

  return {
    x: planet.position.x + nx * targetDist,
    y: planet.position.y + ny * targetDist,
    z: planet.position.z + nz * targetDist,
  };
}

/**
 * Dynamic Atmospheric & Deep Cosmic Fog Parameters.
 * Smoothly interpolates between atmospheric boundary haze and vacuum blackness
 * so distant planets remain crisp while ground maintains atmospheric depth.
 */
export function computeAtmosphericFog(altitude: number): { color: number; density: number } {
  const clampedAlt = Math.max(0, altitude);
  if (clampedAlt < 200) {
    return { color: 0x0c141d, density: 0.000045 };
  } else if (clampedAlt < 850) {
    const t = (clampedAlt - 200) / 650;
    const density = 0.000045 * (1 - t * 0.8);
    return { color: 0x070c14, density };
  } else {
    return { color: 0x020408, density: 0.000008 };
  }
}

/**
 * Spherical Geodesic Arc Distance:
 * Calculates the great-circle surface distance across a high-curvature sphere (e.g. Mercury radius 320m):
 * d = R * arccos(clamp(u_player · u_ship, -1, 1))
 */
export function geodesicArcDistance(
  posA: Vec3,
  posB: Vec3,
  planet: CelestialBody,
): { arcDistance: number; heightDiff: number } {
  const dxA = posA.x - planet.position.x;
  const dyA = posA.y - planet.position.y;
  const dzA = posA.z - planet.position.z;
  const distA = Math.hypot(dxA, dyA, dzA) || 1;

  const dxB = posB.x - planet.position.x;
  const dyB = posB.y - planet.position.y;
  const dzB = posB.z - planet.position.z;
  const distB = Math.hypot(dxB, dyB, dzB) || 1;

  const uAx = dxA / distA, uAy = dyA / distA, uAz = dzA / distA;
  const uBx = dxB / distB, uBy = dyB / distB, uBz = dzB / distB;

  const dot = Math.max(-1, Math.min(1, uAx * uBx + uAy * uBy + uAz * uBz));
  const arcAngle = Math.acos(dot);
  const arcDistance = planet.radius * arcAngle;
  const heightDiff = Math.abs(distA - distB);

  return { arcDistance, heightDiff };
}
