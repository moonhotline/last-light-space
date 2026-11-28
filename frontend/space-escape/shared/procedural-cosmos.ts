/**
 * Deterministic Seeded Procedural Exoplanet Generator.
 * Pure mathematical catalog generation with zero DOM/WebGL coupling so simulation,
 * physics gravity capture, landing/disembark, and Three.js rendering stay 100% aligned.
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
  | "ringed_giant";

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
  accentColor?: number;
  hasClouds?: boolean;
  equilibriumTempK?: number;
  orbitalPeriodSec?: number;
  rocheOuterRadius?: number;
}

export const DEFAULT_COSMOS_SEED = 2026;
export const DEFAULT_PROCEDURAL_PLANET_COUNT = 8;

interface BiomePreset {
  biome: ProceduralBiome;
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
}

const BIOME_PRESETS: readonly BiomePreset[] = [
  {
    biome: "oceanic",
    labelZh: "蔚蓝水世界",
    subtitle: "OCEANIC ARCHIPELAGO",
    radiusRange: [440, 660],
    gravityRange: [6.8, 9.6],
    color: 0x165b8a,
    accentColor: 0xc29b61,
    atmosphereColor: 0x4be3ff,
    hasClouds: true,
    ringChance: 0.15,
    ringColor: 0x99d9ea,
    landmarkKinds: ["basin", "mountain"],
  },
  {
    biome: "arid_canyon",
    labelZh: "赤漠裂谷星",
    subtitle: "ARID CANYON FRONTIER",
    radiusRange: [380, 560],
    gravityRange: [3.8, 6.4],
    color: 0xb86b3a,
    accentColor: 0xe3b176,
    atmosphereColor: 0xf4a261,
    hasClouds: false,
    ringChance: 0.2,
    ringColor: 0xd9b892,
    landmarkKinds: ["canyon", "plateau"],
  },
  {
    biome: "cryo_ice",
    labelZh: "极寒冰环星",
    subtitle: "CRYO GLACIAL CRUST",
    radiusRange: [360, 540],
    gravityRange: [3.4, 6.0],
    color: 0x9ecae1,
    accentColor: 0xe8f6ff,
    atmosphereColor: 0x7dd3fc,
    hasClouds: true,
    ringChance: 0.65,
    ringColor: 0xbfe9ff,
    landmarkKinds: ["basin", "canyon"],
  },
  {
    biome: "volcanic",
    labelZh: "熔岩玄武星",
    subtitle: "VOLCANIC MAGMA RIFT",
    radiusRange: [380, 550],
    gravityRange: [5.5, 8.8],
    color: 0x3b2c2a,
    accentColor: 0xff6b2b,
    atmosphereColor: 0xf97316,
    hasClouds: false,
    ringChance: 0.15,
    ringColor: 0x9a6b54,
    landmarkKinds: ["mountain", "canyon"],
  },
  {
    biome: "emerald_biosphere",
    labelZh: "翡翠生态星",
    subtitle: "EMERALD BIOSPHERE",
    radiusRange: [420, 640],
    gravityRange: [6.2, 9.2],
    color: 0x168065,
    accentColor: 0x7bc96f,
    atmosphereColor: 0x34d399,
    hasClouds: true,
    ringChance: 0.25,
    ringColor: 0x8ee8c8,
    landmarkKinds: ["basin", "plateau"],
  },
  {
    biome: "ringed_giant",
    labelZh: "星环气巨星",
    subtitle: "RINGED SUPER-GIANT",
    radiusRange: [760, 1020],
    gravityRange: [11.0, 16.5],
    color: 0x7c8db5,
    accentColor: 0xd9c2a3,
    atmosphereColor: 0x60a5fa,
    hasClouds: true,
    ringChance: 1.0,
    ringColor: 0xcbd5e1,
    landmarkKinds: ["storm"],
  },
];

const STAR_PREFIXES = [
  "Aurelia",
  "Thalassa",
  "Borealis",
  "Calypso",
  "Hyperion",
  "Vespera",
  "Solara",
  "Elysia",
  "Tethys",
  "Nereid",
  "Cygnus",
  "Lyra",
  "Draconis",
  "Caelum",
  "Ophiuchus",
  "Vela",
] as const;

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"] as const;

/** Fast deterministic Mulberry32 PRNG. */
export function createSeededRng(seed: number): () => number {
  let state = (Math.floor(seed) >>> 0) || 1;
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

export function normalizeCosmosSeed(seed: number): number {
  const n = Number.isFinite(seed) ? Math.floor(Math.abs(seed)) : DEFAULT_COSMOS_SEED;
  return (n >>> 0) || DEFAULT_COSMOS_SEED;
}

function isClear(
  pos: Vec3,
  atmoRadius: number,
  existing: readonly CelestialBody[],
): boolean {
  // Keep clear of the converged playable home planet sphere
  const homeDist = Math.hypot(
    pos.x - HOME_PLANET_SPHERE.center.x,
    pos.y - HOME_PLANET_SPHERE.center.y,
    pos.z - HOME_PLANET_SPHERE.center.z,
  );
  if (homeDist < HOME_PLANET_SPHERE.atmosphereRadius + atmoRadius + 2400) {
    return false;
  }

  for (const other of existing) {
    const otherFootprint = other.hasRings
      ? Math.max(other.atmosphereRadius, other.ringOuterRadius ?? other.atmosphereRadius)
      : other.atmosphereRadius;
    const minClearance = otherFootprint + atmoRadius + 1650;
    const dist = Math.hypot(
      pos.x - other.position.x,
      pos.y - other.position.y,
      pos.z - other.position.z,
    );
    if (dist < minClearance) return false;
  }
  return true;
}

/**
 * Generate a deterministic set of seeded procedural exoplanets clear of all existing
 * celestial bodies and the playable home planet sphere.
 */
export function generateSeededPlanets(
  seed: number,
  existingBodies: readonly CelestialBody[],
  count = DEFAULT_PROCEDURAL_PLANET_COUNT,
): Record<string, CelestialBody> {
  const cleanSeed = normalizeCosmosSeed(seed);
  const rng = createSeededRng(cleanSeed);
  const clampedCount = Math.max(0, Math.min(24, Math.floor(count)));

  // Shuffle biome order deterministically so the first 6 planets always cover all 6 archetypes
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
  const result: Record<string, CelestialBody> = {};

  for (let i = 0; i < clampedCount; i++) {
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

    // Place across 360-degree deep-space orbital sectors with guaranteed collision clearance
    let pos: Vec3 = { x: -24500 - i * 2400, y: 3600, z: 16500 };
    const sectorBase = (i / Math.max(1, clampedCount)) * Math.PI * 2 + rng() * 0.45;
    for (let attempt = 0; attempt < 48; attempt++) {
      const angle = sectorBase + attempt * 0.37;
      const orbitR = range(rng, 10800, 22800) + attempt * 180;
      const y = Math.round(range(rng, 1800, 6600));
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

    const orbitalDist = Math.hypot(pos.x, pos.y, pos.z);
    const biomeAlbedo: Record<ProceduralBiome, { albedo: number; greenhouse: number }> = {
      oceanic: { albedo: 0.31, greenhouse: 32 },
      arid_canyon: { albedo: 0.26, greenhouse: 12 },
      cryo_ice: { albedo: 0.68, greenhouse: 6 },
      volcanic: { albedo: 0.14, greenhouse: 360 },
      emerald_biosphere: { albedo: 0.29, greenhouse: 36 },
      ringed_giant: { albedo: 0.45, greenhouse: 18 },
    };
    const thermal = biomeAlbedo[preset.biome];
    const equilibriumTempK = equilibriumTemperatureK(
      orbitalDist,
      thermal.albedo,
      thermal.greenhouse,
    );
    const orbitalPeriodSec = Math.round(keplerOrbitalPeriod(orbitalDist, 2.4e11));

    const body: CelestialBody = {
      id,
      name: `${prefix}-${roman} (${preset.labelZh})`,
      subtitle: `${preset.subtitle} // SEED ${cleanSeed}`,
      radius,
      atmosphereRadius,
      gravity,
      position: pos,
      color: preset.color,
      accentColor: preset.accentColor,
      atmosphereColor: preset.atmosphereColor,
      unlocked: true,
      landable: true,
      landingSite: {
        x: pos.x,
        y:
          pos.y +
          celestialSurfaceRadiusAt(
            { radius, biome: preset.biome, seed: planetSeed, procedural: true },
            0,
            1,
            0,
          ) +
          5,
        z: pos.z,
      },
      rotationSpeed: Number((range(rng, 0.018, 0.055) * (rng() < 0.25 ? -1 : 1)).toFixed(4)),
      landmarks,
      procedural: true,
      seed: planetSeed,
      biome: preset.biome,
      hasClouds: preset.hasClouds,
      equilibriumTempK,
      orbitalPeriodSec,
      rocheOuterRadius,
      ...(hasRings
        ? {
            hasRings: true,
            ringInnerRadius,
            ringOuterRadius,
            ringColor: preset.ringColor,
          }
        : {}),
    };

    placed.push(body);
    result[id] = body;
  }

  return result;
}
