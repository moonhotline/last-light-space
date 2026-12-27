/**
 * Deterministic Seeded Procedural Exoplanet & Moon Generator.
 * Pure mathematical catalog generation with zero DOM/WebGL coupling so simulation,
 * physics gravity capture, landing/disembark, topology POIs, and Three.js rendering stay 100% aligned.
 */
import { HOME_PLANET_SPHERE } from "./home-planet";
import { celestialSurfaceRadiusAt } from "./cosmos-genesis";
import { equilibriumTemperatureK, keplerOrbitalPeriod, rocheLimit } from "./physics-laws";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Body-local spherical coordinates in degrees; longitude zero faces +Z. */
export interface CelestialLandmark {
  id: string;
  name: string;
  kind: "basin" | "mountain" | "canyon" | "storm" | "plateau" | "portal";
  latitude: number;
  longitude: number;
  size: number; // Visual footprint in meters
  color: number;
}

export type ProceduralBiome =
  | "oceanic"
  | "arid_canyon"
  | "cryo_ice"
  | "volcanic"
  | "emerald_biosphere"
  | "ringed_giant"
  | "bioluminescent_jungle"
  | "crystalline_tundra"
  | "sulfuric_geyser"
  | "verdant_meadow"
  | "cloud_sea"
  | "diamond_dust"
  | "salt_plateau";

/** Physical dominant phase / landform archetype of a procedural world. */
export type PlanetMatterState =
  | "gaseous"
  | "liquid"
  | "solid"
  | "meadow"
  | "sulfur_lava"
  | "glacial";

export interface CelestialBody {
  id: string;
  name: string;
  subtitle: string;
  radius: number; // Base spherical radius in meters
  atmosphereRadius: number; // Karman line / atmospheric limit
  gravity: number; // Surface gravity m/s^2
  position: Vec3; // Global space coordinates in solar system
  color: number;
  atmosphereColor: number;
  unlocked: boolean;
  landingSite: Vec3; // Default spherical surface coordinate
  landmarks: readonly CelestialLandmark[];
  rotationSpeed?: number; // Radians/second; negative means retrograde rotation
  landable?: boolean; // Megastructures have no spherical collision surface
  hasRings?: boolean;
  ringInnerRadius?: number;
  ringOuterRadius?: number;
  ringColor?: number;
  procedural?: boolean;
  seed?: number;
  biome?: ProceduralBiome;
  matterState?: PlanetMatterState;
  accentColor?: number;
  hasClouds?: boolean;
  equilibriumTempK?: number;
  orbitalPeriodSec?: number;
  rocheOuterRadius?: number;
  parentBodyId?: string;
  isMoon?: boolean;
}

export const DEFAULT_COSMOS_SEED = 2026;
export const DEFAULT_PROCEDURAL_PLANET_COUNT = 18;

interface BiomePreset {
  biome: ProceduralBiome;
  matterState: PlanetMatterState;
  labelZh: string;
  subtitle: string;
  radiusRange: [number, number];
  gravityRange: [number, number];
  color: number;
  accentColor: number;
  atmosphereColor: number;
  hasClouds: boolean;
  ringChance: number;
  ringColor: number;
  landmarkKinds: readonly CelestialLandmark["kind"][];
  albedo: number;
  greenhouse: number;
}

const BIOME_PRESETS: readonly BiomePreset[] = [
  {
    biome: "oceanic",
    matterState: "liquid",
    labelZh: "蔚蓝水世界",
    subtitle: "OCEANIC ARCHIPELAGO",
    radiusRange: [440, 650],
    gravityRange: [6.8, 9.6],
    color: 0x165b8a,
    accentColor: 0xc29b61,
    atmosphereColor: 0x4be3ff,
    hasClouds: true,
    ringChance: 0.18,
    ringColor: 0x99d9ea,
    landmarkKinds: ["basin", "mountain"],
    albedo: 0.31,
    greenhouse: 32,
  },
  {
    biome: "arid_canyon",
    matterState: "solid",
    labelZh: "赤漠裂谷星",
    subtitle: "ARID CANYON FRONTIER",
    radiusRange: [380, 560],
    gravityRange: [3.8, 6.4],
    color: 0xb86b3a,
    accentColor: 0xe3b176,
    atmosphereColor: 0xf4a261,
    hasClouds: false,
    ringChance: 0.22,
    ringColor: 0xd9b892,
    landmarkKinds: ["canyon", "plateau"],
    albedo: 0.26,
    greenhouse: 12,
  },
  {
    biome: "cryo_ice",
    matterState: "glacial",
    labelZh: "极光冰川星",
    subtitle: "CRYO GLACIAL ALPINE",
    radiusRange: [360, 540],
    gravityRange: [3.4, 6.0],
    color: 0x8fbcd8,
    accentColor: 0xe8f6ff,
    atmosphereColor: 0x7dd3fc,
    hasClouds: true,
    ringChance: 0.65,
    ringColor: 0xcbe8ff,
    landmarkKinds: ["basin", "canyon"],
    albedo: 0.68,
    greenhouse: 6,
  },
  {
    biome: "volcanic",
    matterState: "sulfur_lava",
    labelZh: "熔岩炼狱星",
    subtitle: "TECTONIC MAGMA WORLD",
    radiusRange: [360, 520],
    gravityRange: [7.2, 11.4],
    color: 0x3b2a26,
    accentColor: 0xff6b2b,
    atmosphereColor: 0xff7849,
    hasClouds: false,
    ringChance: 0.12,
    ringColor: 0x8b6e63,
    landmarkKinds: ["mountain", "canyon"],
    albedo: 0.14,
    greenhouse: 360,
  },
  {
    biome: "emerald_biosphere",
    matterState: "meadow",
    labelZh: "翡翠生命星",
    subtitle: "EMERALD BIOSPHERE",
    radiusRange: [460, 660],
    gravityRange: [6.4, 9.2],
    color: 0x1e6b52,
    accentColor: 0x6fd4a0,
    atmosphereColor: 0x45e3b5,
    hasClouds: true,
    ringChance: 0.25,
    ringColor: 0x9ae6c9,
    landmarkKinds: ["plateau", "mountain"],
    albedo: 0.29,
    greenhouse: 36,
  },
  {
    biome: "ringed_giant",
    matterState: "gaseous",
    labelZh: "光环气巨星",
    subtitle: "RINGED GAS GIANT",
    radiusRange: [680, 920],
    gravityRange: [12.5, 19.5],
    color: 0xc29e70,
    accentColor: 0x7f628a,
    atmosphereColor: 0xc8a4ff,
    hasClouds: true,
    ringChance: 1.0,
    ringColor: 0xdfd1b8,
    landmarkKinds: ["storm"],
    albedo: 0.45,
    greenhouse: 18,
  },
  {
    biome: "bioluminescent_jungle",
    matterState: "meadow",
    labelZh: "荧光丛林星",
    subtitle: "BIOLUMINESCENT CANOPY",
    radiusRange: [420, 620],
    gravityRange: [5.4, 8.4],
    color: 0x143d4c,
    accentColor: 0x34f5c5,
    atmosphereColor: 0x38f2c8,
    hasClouds: true,
    ringChance: 0.3,
    ringColor: 0x79f2da,
    landmarkKinds: ["basin", "plateau"],
    albedo: 0.24,
    greenhouse: 44,
  },
  {
    biome: "crystalline_tundra",
    matterState: "solid",
    labelZh: "晶簇苔原星",
    subtitle: "CRYSTALLINE TUNDRA",
    radiusRange: [370, 550],
    gravityRange: [4.0, 6.8],
    color: 0x475587,
    accentColor: 0xc4b5fd,
    atmosphereColor: 0xa78bfa,
    hasClouds: true,
    ringChance: 0.55,
    ringColor: 0xd8b4fe,
    landmarkKinds: ["mountain", "plateau"],
    albedo: 0.58,
    greenhouse: 14,
  },
  {
    biome: "sulfuric_geyser",
    matterState: "sulfur_lava",
    labelZh: "硫磺熔岩星",
    subtitle: "PYRO SULFUR CALDERA",
    radiusRange: [360, 530],
    gravityRange: [5.2, 8.8],
    color: 0x785a28,
    accentColor: 0xfacc15,
    atmosphereColor: 0xfbbf24,
    hasClouds: true,
    ringChance: 0.16,
    ringColor: 0xe6cb88,
    landmarkKinds: ["canyon", "basin"],
    albedo: 0.34,
    greenhouse: 165,
  },
  {
    biome: "verdant_meadow",
    matterState: "meadow",
    labelZh: "植物草甸星",
    subtitle: "VERDANT MEADOW HIGHLANDS",
    radiusRange: [430, 610],
    gravityRange: [6.0, 8.9],
    color: 0x3a7a42,
    accentColor: 0xc6db68,
    atmosphereColor: 0x7be0b4,
    hasClouds: true,
    ringChance: 0.2,
    ringColor: 0xbce6c2,
    landmarkKinds: ["plateau", "basin"],
    albedo: 0.32,
    greenhouse: 28,
  },
  {
    biome: "cloud_sea",
    matterState: "solid",
    labelZh: "云海星",
    subtitle: "GILDED JADE CLOUD SEA",
    radiusRange: [480, 620],
    gravityRange: [5.8, 8.2],
    color: 0x104c52,
    accentColor: 0xeab65b,
    atmosphereColor: 0x7ae7cf,
    hasClouds: true,
    ringChance: 0.0,
    ringColor: 0xdcf4eb,
    landmarkKinds: ["basin", "storm"],
    albedo: 0.46,
    greenhouse: 38,
  },
  {
    biome: "diamond_dust",
    matterState: "solid",
    labelZh: "流麻星",
    subtitle: "DIAMOND DUST MINERAL WORLD",
    radiusRange: [440, 580],
    gravityRange: [5.4, 7.6],
    color: 0x0d3f3c,
    accentColor: 0xe6a83c,
    atmosphereColor: 0x56f0c8,
    hasClouds: false,
    ringChance: 0.0,
    ringColor: 0xa6f0dc,
    landmarkKinds: ["basin", "plateau"],
    albedo: 0.36,
    greenhouse: 16,
  },
  {
    biome: "salt_plateau",
    matterState: "solid",
    labelZh: "盐湖高原星",
    subtitle: "SALT PLATEAU / HIGHLAND SALINE BASIN",
    radiusRange: [440, 580],
    gravityRange: [5.6, 8.4],
    color: 0x9b6b43,
    accentColor: 0xdfcdb2,
    atmosphereColor: 0x9bd2e8,
    hasClouds: false,
    ringChance: 0.0,
    ringColor: 0xd6e6ec,
    landmarkKinds: ["basin", "plateau"],
    albedo: 0.34,
    greenhouse: 14,
  },
];

const MOON_BIOMES: readonly ProceduralBiome[] = [
  "cryo_ice",
  "crystalline_tundra",
  "bioluminescent_jungle",
  "arid_canyon",
  "sulfuric_geyser",
  "verdant_meadow",
  "oceanic",
];

const STAR_PREFIXES = [
  "Aurelia",
  "Vespera",
  "Helios",
  "Nereid",
  "Caldera",
  "Hyperion",
  "Lyra",
  "Caelum",
  "Zephyr",
  "Solis",
  "Orion",
  "Thalassa",
  "Erebus",
  "Valkyra",
  "Astrid",
  "Calypso",
  "Draco",
  "Siren",
] as const;

const ROMAN = [
  "I",
  "II",
  "III",
  "IV",
  "V",
  "VI",
  "VII",
  "VIII",
  "IX",
  "X",
  "XI",
  "XII",
] as const;

const MOON_SUFFIX = ["a", "b", "c", "d", "e", "f"] as const;

/** Normalize arbitrary user input into a stable positive 32-bit cosmos seed. */
export function normalizeCosmosSeed(seed?: number): number {
  if (typeof seed !== "number" || !Number.isFinite(seed)) return DEFAULT_COSMOS_SEED;
  const n = Math.floor(Math.abs(seed)) >>> 0;
  return n > 0 ? n : DEFAULT_COSMOS_SEED;
}

/** Deterministic Mulberry32 PRNG for reproducible universe generation. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function range(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function isClear(pos: Vec3, footprint: number, existing: readonly CelestialBody[]): boolean {
  const homeDist = Math.hypot(
    pos.x - HOME_PLANET_SPHERE.center.x,
    pos.y - HOME_PLANET_SPHERE.center.y,
    pos.z - HOME_PLANET_SPHERE.center.z,
  );
  if (homeDist < HOME_PLANET_SPHERE.atmosphereRadius + footprint + 2600) return false;

  for (const other of existing) {
    const otherFoot = other.hasRings
      ? Math.max(other.atmosphereRadius, other.ringOuterRadius ?? other.atmosphereRadius)
      : other.atmosphereRadius;
    const minClearance = footprint + otherFoot + 1800;
    const dist = Math.hypot(
      pos.x - other.position.x,
      pos.y - other.position.y,
      pos.z - other.position.z,
    );
    if (dist < minClearance) return false;
  }
  return true;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** Pure deterministic HSL color harmonizer so each cosmos seed produces distinct world palettes. */
function shiftColorHsl(hex: number, dH: number, dS: number, dL: number): number {
  const r = ((hex >>> 16) & 255) / 255;
  const g = ((hex >>> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) * 0.5;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  const nh = (((h + dH) % 1) + 1) % 1;
  const ns = clamp01(s + dS);
  const nl = clamp01(l + dL);
  if (ns === 0) {
    const c = Math.round(nl * 255);
    return (c << 16) | (c << 8) | c;
  }
  const q = nl < 0.5 ? nl * (1 + ns) : nl + ns - nl * ns;
  const p = 2 * nl - q;
  const hue2rgb = (t: number) => {
    const tt = ((t % 1) + 1) % 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const nr = Math.round(hue2rgb(nh + 1 / 3) * 255);
  const ng = Math.round(hue2rgb(nh) * 255);
  const nb = Math.round(hue2rgb(nh - 1 / 3) * 255);
  return (nr << 16) | (ng << 8) | nb;
}

function makeBody(params: {
  id: string;
  name: string;
  subtitle: string;
  preset: BiomePreset;
  radius: number;
  atmosphereRadius: number;
  gravity: number;
  pos: Vec3;
  planetSeed: number;
  hasRings: boolean;
  ringInnerRadius?: number;
  ringOuterRadius?: number;
  rocheOuterRadius: number;
  rotationSpeed: number;
  landmarks: CelestialLandmark[];
  parentBodyId?: string;
  isMoon?: boolean;
}): CelestialBody {
  const orbitalDist = Math.hypot(params.pos.x, params.pos.y, params.pos.z);
  const equilibriumTempK = equilibriumTemperatureK(
    orbitalDist,
    params.preset.albedo,
    params.preset.greenhouse,
  );
  const orbitalPeriodSec = Math.round(keplerOrbitalPeriod(orbitalDist, 2.4e11));
  const paletteRng = createSeededRng(params.planetSeed ^ 0x2f6e2b1);
  const dH = (paletteRng() - 0.5) * 0.12;
  const dS = (paletteRng() - 0.5) * 0.14;
  const dL = (paletteRng() - 0.5) * 0.1;
  const color = shiftColorHsl(params.preset.color, dH, dS, dL);
  const accentColor = shiftColorHsl(params.preset.accentColor, dH * 0.85, dS * 0.7, dL * 0.6);
  const atmosphereColor = shiftColorHsl(params.preset.atmosphereColor, dH * 0.7, dS * 0.5, dL * 0.4);
  const ringColor = shiftColorHsl(params.preset.ringColor, dH * 0.6, dS * 0.4, dL * 0.5);
  return {
    id: params.id,
    name: params.name,
    subtitle: params.subtitle,
    radius: params.radius,
    atmosphereRadius: params.atmosphereRadius,
    gravity: params.gravity,
    position: params.pos,
    color,
    accentColor,
    atmosphereColor,
    unlocked: true,
    landable: true,
    landingSite: {
      x: params.pos.x,
      y:
        params.pos.y +
        celestialSurfaceRadiusAt(
          {
            radius: params.radius,
            biome: params.preset.biome,
            seed: params.planetSeed,
            procedural: true,
          },
          0,
          1,
          0,
        ) +
        5,
      z: params.pos.z,
    },
    rotationSpeed: params.rotationSpeed,
    landmarks: params.landmarks.map((lm) =>
      lm.color === params.preset.accentColor ? { ...lm, color: accentColor } : lm,
    ),
    procedural: true,
    seed: params.planetSeed,
    biome: params.preset.biome,
    matterState: params.preset.matterState,
    hasClouds: params.preset.hasClouds,
    equilibriumTempK,
    orbitalPeriodSec,
    rocheOuterRadius: params.rocheOuterRadius,
    ...(params.parentBodyId ? { parentBodyId: params.parentBodyId } : {}),
    ...(params.isMoon ? { isMoon: true } : {}),
    ...(params.hasRings
      ? {
          hasRings: true,
          ringInnerRadius: params.ringInnerRadius,
          ringOuterRadius: params.ringOuterRadius,
          ringColor,
        }
      : {}),
  };
}

/**
 * Generate a deterministic set of seeded procedural exoplanets and natural moons
 * clear of all existing celestial bodies and the playable home planet sphere.
 */
export function generateSeededPlanets(
  seed: number,
  existingBodies: readonly CelestialBody[],
  count = DEFAULT_PROCEDURAL_PLANET_COUNT,
): Record<string, CelestialBody> {
  const cleanSeed = normalizeCosmosSeed(seed);
  const rng = createSeededRng(cleanSeed);
  const clampedCount = Math.max(0, Math.min(24, Math.floor(count)));

  // Reserve natural moons when generating a full star system while guaranteeing all 13 primary biomes for count >= 13
  const moonCount =
    clampedCount > BIOME_PRESETS.length
      ? Math.min(6, Math.max(0, clampedCount - BIOME_PRESETS.length), Math.floor((clampedCount - 6) / 2))
      : 0;
  const primaryCount = clampedCount - moonCount;

  // Shuffle biome order deterministically so the first 13 primary worlds cover all 13 archetypes across all 6 matter states
  const biomeOrder = [...BIOME_PRESETS];
  for (let i = biomeOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [biomeOrder[i], biomeOrder[j]] = [biomeOrder[j], biomeOrder[i]];
  }

  const namePool = [...STAR_PREFIXES];
  for (let i = namePool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [namePool[i], namePool[j]] = [namePool[j], namePool[i]];
  }

  const placed: CelestialBody[] = [...existingBodies];
  const primaries: CelestialBody[] = [];
  const result: Record<string, CelestialBody> = {};

  for (let i = 0; i < primaryCount; i++) {
    const preset = biomeOrder[i % biomeOrder.length];
    const radius = Math.round(range(rng, preset.radiusRange[0], preset.radiusRange[1]));
    const atmosphereRadius = Math.round(radius * range(rng, 1.32, 1.44));
    const gravity = Number(range(rng, preset.gravityRange[0], preset.gravityRange[1]).toFixed(2));
    const hasRings = rng() < preset.ringChance;
    // Roche limit bounds physically stable planetary ring disks: d_Roche = 2.44 * R * (rho_p / rho_s)^(1/3)
    const rocheOuterRadius = Math.round(
      rocheLimit(radius, preset.biome === "ringed_giant" ? 1.25 : 1.55, 0.9),
    );
    const ringInnerRadius = hasRings ? Math.round(radius * 1.48) : undefined;
    const ringOuterRadius = hasRings
      ? Math.round(Math.min(rocheOuterRadius, radius * range(rng, 2.15, 2.55)))
      : undefined;
    const footprint = ringOuterRadius ? Math.max(atmosphereRadius, ringOuterRadius) : atmosphereRadius;

    // Place across 360-degree deep-space orbital shells with guaranteed collision clearance
    let pos: Vec3 = { x: -26500 - i * 2600, y: 3600, z: 17500 };
    const sectorBase = (i / Math.max(1, primaryCount)) * Math.PI * 2 + rng() * 0.35;
    const innerShell = i % 2 === 0;
    for (let attempt = 0; attempt < 64; attempt++) {
      const angle = sectorBase + attempt * 0.31;
      const orbitR = (innerShell ? range(rng, 10200, 17800) : range(rng, 17800, 26500)) + attempt * 180;
      const y = Math.round(range(rng, 1600, 7400));
      const candidate: Vec3 = {
        x: Math.round(Math.cos(angle) * orbitR),
        y,
        z: Math.round(Math.sin(angle) * orbitR),
      };
      if (isClear(candidate, footprint, placed)) {
        pos = candidate;
        break;
      }
    }

    const planetSeed = (Math.imul(cleanSeed, 73856093) ^ Math.imul(i + 1, 19349663)) >>> 0;
    const prefix = namePool[i % namePool.length];
    const roman = ROMAN[i % ROMAN.length];
    const id = `exo_${i + 1}`;
    const landmarkKind = preset.landmarkKinds[Math.floor(rng() * preset.landmarkKinds.length)];
    const landmarks: CelestialLandmark[] = [
      {
        id: `${id}-landmark-0`,
        name: `${prefix} ${roman} ${landmarkKind.toUpperCase()}`,
        kind: landmarkKind,
        latitude: Math.round(range(rng, -52, 56)),
        longitude: Math.round(range(rng, -160, 160)),
        size: Math.round(radius * range(rng, 0.16, 0.25)),
        color: preset.accentColor,
      },
    ];

    const body = makeBody({
      id,
      name: `${prefix}-${roman} (${preset.labelZh})`,
      subtitle: `${preset.subtitle} // SEED ${cleanSeed}`,
      preset,
      radius,
      atmosphereRadius,
      gravity,
      pos,
      planetSeed,
      hasRings,
      ringInnerRadius,
      ringOuterRadius,
      rocheOuterRadius,
      rotationSpeed: Number((range(rng, 0.018, 0.055) * (rng() < 0.25 ? -1 : 1)).toFixed(4)),
      landmarks,
    });

    placed.push(body);
    primaries.push(body);
    result[id] = body;
  }

  // Generate natural moons orbiting the largest primary exoplanets outside their Roche limits
  const hostsBySize = [...primaries].sort((a, b) => b.radius - a.radius);
  for (let m = 0; m < moonCount; m++) {
    const host = hostsBySize[m % hostsBySize.length];
    if (!host) break;
    const moonBiome = MOON_BIOMES[Math.floor(rng() * MOON_BIOMES.length)];
    const preset = BIOME_PRESETS.find((b) => b.biome === moonBiome) ?? BIOME_PRESETS[2];
    const radius = Math.round(range(rng, 190, 275));
    const atmosphereRadius = Math.round(radius * range(rng, 1.32, 1.42));
    const gravity = Number(range(rng, 1.9, 3.6).toFixed(2));
    const rocheOuterRadius = Math.round(rocheLimit(radius, 1.4, 0.9));
    const hostFoot = host.hasRings
      ? Math.max(host.atmosphereRadius, host.ringOuterRadius ?? host.atmosphereRadius)
      : host.atmosphereRadius;
    const moonOrbitBase = Math.max(host.rocheOuterRadius ?? host.radius * 2.5, hostFoot) + atmosphereRadius + 1950;

    let pos: Vec3 = {
      x: Math.round(host.position.x + Math.sign(host.position.x || 1) * (moonOrbitBase + 4800 + m * 2200)),
      y: Math.round(host.position.y + 420),
      z: Math.round(host.position.z + Math.sign(host.position.z || 1) * (moonOrbitBase + 4800 + m * 2200)),
    };
    const startAngle = rng() * Math.PI * 2;
    for (let attempt = 0; attempt < 48; attempt++) {
      const ang = startAngle + attempt * 0.42;
      const dist = moonOrbitBase + attempt * 140;
      const candidate: Vec3 = {
        x: Math.round(host.position.x + Math.cos(ang) * dist),
        y: Math.round(host.position.y + range(rng, -680, 960)),
        z: Math.round(host.position.z + Math.sin(ang) * dist),
      };
      if (isClear(candidate, atmosphereRadius, placed)) {
        pos = candidate;
        break;
      }
    }

    const idx = primaryCount + m;
    const id = `exo_${idx + 1}`;
    const planetSeed = (Math.imul(cleanSeed, 73856093) ^ Math.imul(idx + 1, 19349663)) >>> 0;
    const hostShort = host.name.split(" ")[0];
    const suffix = MOON_SUFFIX[m % MOON_SUFFIX.length];
    const landmarkKind = preset.landmarkKinds[0];
    const landmarks: CelestialLandmark[] = [
      {
        id: `${id}-landmark-0`,
        name: `${hostShort}-${suffix} ${landmarkKind.toUpperCase()}`,
        kind: landmarkKind,
        latitude: Math.round(range(rng, -42, 48)),
        longitude: Math.round(range(rng, -150, 150)),
        size: Math.round(radius * 0.22),
        color: preset.accentColor,
      },
    ];

    const moon = makeBody({
      id,
      name: `${hostShort}-${suffix} (${preset.labelZh}卫星)`,
      subtitle: `NATURAL MOON OF ${hostShort} // SEED ${cleanSeed}`,
      preset,
      radius,
      atmosphereRadius,
      gravity,
      pos,
      planetSeed,
      hasRings: false,
      rocheOuterRadius,
      rotationSpeed: Number((range(rng, 0.012, 0.035)).toFixed(4)),
      landmarks,
      parentBodyId: host.id,
      isMoon: true,
    });

    placed.push(moon);
    result[id] = moon;
  }

  return result;
}
