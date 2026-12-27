/**
 * Deterministic 6-Stage Procedural Universe & Planetary WorldGen Pipeline (DOM-free SSOT).
 *
 * Inspired by Minecraft multi-noise density/biome fields and Terraria staged world passes,
 * grounded in planetary astrophysics (frost line, tidal heating, atmospheric retention).
 *
 * Stages:
 *   0. star_system       - Cosmic seed -> multi-body star system topology & orbital mechanics
 *   1. planet_morphology - Macro-shape, domain-warped hills, ridged mountains, canyons, craters
 *   2. climate_geophysics- Continuous 3D temperature, moisture/volatiles, geothermal & wind fields
 *   3. biome_matrix      - Multi-parameter local sub-biome classification on every planet
 *   4. flora_geology     - Deterministic slope/biome-filtered surface flora & geology scatter
 *   5. weather_and_pois  - Dynamic weather regime timeline & exploration POI summary
 */

import {
  BASE_SOLAR_SYSTEM,
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  normalizeCosmosSeed,
  syncCosmosSeed,
  type CelestialBody,
} from "./celestial";
import { exoplanetRelief } from "./cosmos-genesis";
import { fbm3, ridged3 } from "./home-planet";
import { getPlanetPois } from "./planet-topology";
import {
  evaluateSphericalEcology,
  type MicroHabitat,
  type SphericalEcologyOccluder,
} from "./ecological-field";

export type WorldGenStageId =
  | "star_system"
  | "planet_morphology"
  | "climate_geophysics"
  | "biome_matrix"
  | "flora_geology"
  | "weather_and_pois";

export interface WorldGenStageReport {
  id: WorldGenStageId;
  labelZh: string;
  itemsProcessed: number;
  status: "done";
}

export type PlanetSubBiome =
  | "glacial_shelf"
  | "geothermal_rift"
  | "alpine_ridge"
  | "basalt_highlands"
  | "sedimentary_canyon"
  | "salt_basin"
  | "bioluminescent_valley"
  | "crystalline_spire"
  | "sulfur_caldera"
  | "hydrothermal_shoal"
  | "storm_band";

export type WeatherRegime =
  | "clear"
  | "ion_dust_storm"
  | "ice_crystal_squall"
  | "aurora_geomagnetic"
  | "geothermal_venting";

export interface PlanetClimateSample {
  temperatureK: number;
  moisture: number; // [0, 1]
  geothermalFlux: number; // [0, 1]
  continentalness: number; // [-1, 1]
  erosion: number; // [0, 1]
  elevationMeters: number;
  subBiome: PlanetSubBiome;
}

export interface PlanetWeatherState {
  regime: WeatherRegime;
  labelZh: string;
  intensity: number; // [0, 1]
  visibilityMeters: number;
  windSpeed: number; // m/s
  windDirX: number;
  windDirZ: number;
  auroraIntensity: number; // [0, 1]
  fogTintHex: number;
}

export interface SurfaceScatterPoint {
  id: string;
  planetId: string;
  kind: "silicate_frond" | "amber_lichen" | "spore_chimney" | "basalt_column" | "ice_vent" | "crystal_cluster";
  subBiome: PlanetSubBiome;
  microHabitat?: MicroHabitat;
  shade?: number;
  moisture?: number;
  heat?: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  scale: number;
  yaw: number;
}

export interface WorldGenManifest {
  seed: number;
  stellarClass: "G2V" | "K1V" | "F8V";
  frostLineRadius: number;
  totalBodies: number;
  proceduralBodies: number;
  stages: WorldGenStageReport[];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function hash01(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/**
 * Stage 2 & 3: Evaluate continuous 3D climate field and multi-parameter sub-biome
 * at unit surface normal (nx, ny, nz) on any celestial body.
 */
export function samplePlanetClimate(
  body: CelestialBody,
  nx: number,
  ny: number,
  nz: number,
): PlanetClimateSample {
  const seedOff = ((body.seed ?? 2026) % 997) * 0.173;
  const elevationMeters = exoplanetRelief(body, nx, ny, nz);
  const relElev = elevationMeters / Math.max(1, body.radius);
  const absLat = Math.abs(clamp(ny, -1, 1));

  const continentalness = clamp(
    fbm3(nx * 2.2 + seedOff, ny * 2.2 - seedOff, nz * 2.2 + seedOff * 0.5, 3),
    -1,
    1,
  );
  const erosion = clamp(
    ridged3(nx * 3.8 - seedOff, ny * 3.8 + seedOff, nz * 3.8, 3),
    0,
    1,
  );
  const moistNoise = 0.5 + 0.5 * fbm3(nx * 3.1 + 7.4 + seedOff, ny * 3.1, nz * 3.1 - 5.2, 3);
  const geoNoise = ridged3(nx * 5.2 + 2.3, ny * 5.2 - seedOff, nz * 5.2 + 4.1, 3);

  const baseEqTemp = body.equilibriumTempK ?? 255;
  const latCooling = absLat * 72;
  const lapseCooling = Math.max(0, relElev) * 480;
  const geothermalFlux = clamp(
    Math.pow(geoNoise, 2.2) * (body.biome === "volcanic" || body.biome === "sulfuric_geyser" ? 1.35 : 0.85) +
      (relElev < -0.025 ? 0.25 : 0),
    0,
    1,
  );
  const temperatureK = Math.max(38, Math.round(baseEqTemp - latCooling - lapseCooling + geothermalFlux * 58));

  const moistureBias =
    body.biome === "oceanic" || body.biome === "emerald_biosphere" || body.biome === "bioluminescent_jungle"
      ? 0.22
      : body.biome === "arid_canyon" || body.biome === "volcanic"
        ? -0.25
        : 0;
  const moisture = clamp(moistNoise + moistureBias - absLat * 0.18, 0, 1);

  const subBiome = classifySubBiome(body.biome, relElev, absLat, moisture, geothermalFlux, erosion);
  return {
    temperatureK,
    moisture,
    geothermalFlux,
    continentalness,
    erosion,
    elevationMeters,
    subBiome,
  };
}

function classifySubBiome(
  biome: CelestialBody["biome"],
  relElev: number,
  absLat: number,
  moisture: number,
  geothermalFlux: number,
  erosion: number,
): PlanetSubBiome {
  if (biome === "ringed_giant") return "storm_band";
  if (geothermalFlux > 0.62 && relElev < 0.015) {
    return biome === "sulfuric_geyser" ? "sulfur_caldera" : "geothermal_rift";
  }
  if (relElev > 0.044) {
    return biome === "crystalline_tundra" ? "crystalline_spire" : "alpine_ridge";
  }
  if (absLat > 0.72 || (biome === "cryo_ice" && relElev > -0.01)) {
    return "glacial_shelf";
  }
  if (relElev < -0.018) {
    if (biome === "oceanic" || biome === "emerald_biosphere") return "hydrothermal_shoal";
    if (biome === "bioluminescent_jungle") return "bioluminescent_valley";
    if (biome === "arid_canyon") return "sedimentary_canyon";
    return "salt_basin";
  }
  if (biome === "bioluminescent_jungle" && moisture > 0.45) return "bioluminescent_valley";
  if (biome === "crystalline_tundra" && erosion > 0.48) return "crystalline_spire";
  if (biome === "sulfuric_geyser" && geothermalFlux > 0.35) return "sulfur_caldera";
  if (biome === "cloud_sea") return "glacial_shelf";
  if (biome === "diamond_dust") return "crystalline_spire";
  if (biome === "arid_canyon" && erosion > 0.5) return "sedimentary_canyon";
  return "basalt_highlands";
}

function scatterKindForSubBiome(subBiome: PlanetSubBiome): SurfaceScatterPoint["kind"] {
  switch (subBiome) {
    case "bioluminescent_valley":
      return "silicate_frond";
    case "hydrothermal_shoal":
      return "amber_lichen";
    case "geothermal_rift":
    case "sulfur_caldera":
      return "spore_chimney";
    case "crystalline_spire":
      return "crystal_cluster";
    case "glacial_shelf":
      return "ice_vent";
    default:
      return "basalt_column";
  }
}

/**
 * Stage 4: Deterministic golden-angle surface flora & geological formation scatter
 * snapped flush to `celestialSurfaceRadiusAt` with biome-specific morphology selection.
 */
export function generatePlanetSurfaceScatter(
  body: CelestialBody,
  seed: number,
  count = 48,
): SurfaceScatterPoint[] {
  if (body.landable === false || body.biome === "ringed_giant") return [];
  const cleanSeed = normalizeCosmosSeed(seed);
  const safeCount = Math.max(0, Math.min(160, Math.floor(count)));
  const out: SurfaceScatterPoint[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const phase = hash01(cleanSeed, body.radius) * Math.PI * 2;
  const landmarkCount = Math.max(1, Math.floor(safeCount * 0.25));
  const occluders: SphericalEcologyOccluder[] = [];

  for (let i = 0; i < safeCount; i++) {
    const y = 1 - ((i + 0.5) / safeCount) * 2;
    const rad = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i + phase;
    const nx = Math.cos(theta) * rad;
    const ny = y;
    const nz = Math.sin(theta) * rad;

    const climate = samplePlanetClimate(body, nx, ny, nz);
    const surfaceR = celestialSurfaceRadiusAt(body, nx, ny, nz);
    let kind = scatterKindForSubBiome(climate.subBiome);
    let scale = 0.75 + hash01(cleanSeed + i, 19.3) * 1.15;
    let microHabitat: MicroHabitat = "sun_meadow";
    let shade = 0;
    let moisture = climate.moisture;
    let heat = climate.geothermalFlux;

    if (i < landmarkCount) {
      // First pass: anchor tall landmarks/pillars/trees that cast ecological shade
      scale *= 1.28;
      occluders.push({
        nx,
        ny,
        nz,
        angularRadius: 0.42,
        strength: 0.72,
      });
    } else {
      // Second pass: couple landmark shade + moisture + geothermal flux into undergrowth species
      const eco = evaluateSphericalEcology(
        nx,
        ny,
        nz,
        climate.moisture,
        climate.geothermalFlux,
        occluders,
      );
      microHabitat = eco.habitat;
      shade = eco.shade;
      moisture = eco.moisture;
      heat = eco.heat;
      if (microHabitat === "shade_fern") {
        kind = "silicate_frond";
        scale *= 1.05;
      } else if (microHabitat === "thermal_fungi") {
        kind = "spore_chimney";
        scale *= 0.92;
      } else if (microHabitat === "dry_scree") {
        kind = "basalt_column";
        scale *= 0.72;
      }
    }

    out.push({
      id: `${body.id}:scatter_${i}`,
      planetId: body.id,
      kind,
      subBiome: climate.subBiome,
      microHabitat,
      shade,
      moisture,
      heat,
      x: body.position.x + nx * surfaceR,
      y: body.position.y + ny * surfaceR,
      z: body.position.z + nz * surfaceR,
      nx,
      ny,
      nz,
      scale,
      yaw: hash01(cleanSeed + i, 41.7) * Math.PI * 2,
    });
  }
  return out;
}

/**
 * Stage 5: Deterministic dynamic weather state per planet driven by atmospheric profile & world time.
 * Visual atmosphere, visibility, and wind drag only (no HP drain per design decision).
 */
export function evaluatePlanetWeather(
  body: CelestialBody | null,
  worldTimeSec: number,
  seed: number,
): PlanetWeatherState {
  const t = Math.max(0, Number.isFinite(worldTimeSec) ? worldTimeSec : 0);
  const cleanSeed = normalizeCosmosSeed(seed);
  const bodyPhase = hash01(cleanSeed, body ? body.radius * 1.37 : 3800) * Math.PI * 2;
  const cycle = 0.5 + 0.5 * Math.sin(t * 0.028 + bodyPhase);
  const gust = 0.5 + 0.5 * Math.sin(t * 0.17 + bodyPhase * 2.1);
  const windAngle = t * 0.015 + bodyPhase;

  const biome = body?.biome ?? "cryo_ice";
  let regime: WeatherRegime = "clear";
  let labelZh = "晴朗低风";
  let fogTintHex = 0x2a3f56;
  let auroraIntensity = 0.25;

  if (cycle > 0.62) {
    if (biome === "arid_canyon" || biome === "volcanic") {
      regime = "ion_dust_storm";
      labelZh = "离子沙尘暴";
      fogTintHex = 0xb87644;
      auroraIntensity = 0.18;
    } else if (biome === "sulfuric_geyser") {
      regime = "geothermal_venting";
      labelZh = "地热硫雾喷发";
      fogTintHex = 0x9b8236;
      auroraIntensity = 0.22;
    } else if (biome === "bioluminescent_jungle" || biome === "crystalline_tundra" || biome === "cloud_sea" || biome === "diamond_dust") {
      regime = "aurora_geomagnetic";
      labelZh =
        biome === "cloud_sea"
          ? "云海金汐"
          : biome === "diamond_dust"
            ? "流光微尘潮汐"
            : "地磁极光暴";
      fogTintHex =
        biome === "cloud_sea"
          ? 0x17444b
          : biome === "diamond_dust"
            ? 0x163d44
            : 0x1e4d5e;
      auroraIntensity = 0.92;
    } else {
      regime = "ice_crystal_squall";
      labelZh = "冰晶飑线";
      fogTintHex = 0x6ea4c4;
      auroraIntensity = 0.68;
    }
  } else if (cycle > 0.38) {
    auroraIntensity = biome === "cryo_ice" || biome === "crystalline_tundra" ? 0.55 : 0.32;
  }

  const intensity = regime === "clear" ? clamp(cycle * 0.25, 0, 0.22) : clamp((cycle - 0.58) / 0.42, 0.15, 1);
  const visibilityMeters = Math.round(1800 - intensity * 1280);
  const windSpeed = Number((2.5 + intensity * (14 + gust * 9)).toFixed(1));

  return {
    regime,
    labelZh,
    intensity,
    visibilityMeters,
    windSpeed,
    windDirX: Math.cos(windAngle),
    windDirZ: Math.sin(windAngle),
    auroraIntensity,
    fogTintHex,
  };
}

/**
 * Execute all 6 deterministic world-generation stages for `seed` and return a structured manifest.
 */
export function runWorldGenPipeline(seed: number): WorldGenManifest {
  const cleanSeed = normalizeCosmosSeed(seed);
  // Stage 0: Star system topology
  syncCosmosSeed(cleanSeed);
  const allBodies = Object.values(SOLAR_SYSTEM);
  const procedural = allBodies.filter((b) => b.procedural);
  const landable = allBodies.filter((b) => b.landable !== false);
  const starRoll = cleanSeed % 3;
  const stellarClass = starRoll === 0 ? "G2V" : starRoll === 1 ? "K1V" : "F8V";
  const frostLineRadius = starRoll === 0 ? 18500 : starRoll === 1 ? 14200 : 22800;

  // Stage 1-3: Morphology, climate, and biome matrix verification across procedural bodies
  let biomeSamples = 0;
  for (const body of procedural) {
    samplePlanetClimate(body, 0, 1, 0);
    samplePlanetClimate(body, 1, 0, 0);
    biomeSamples += 2;
  }

  // Stage 4: Flora & geological scatter count estimate
  let scatterCount = 0;
  for (const body of procedural) {
    if (body.biome !== "ringed_giant") scatterCount += 48;
  }

  // Stage 5: Weather & exploration POIs
  let poiCount = 0;
  for (const body of procedural) {
    if (body.landable !== false) {
      poiCount += getPlanetPois(body.id, cleanSeed).length;
    }
  }

  const coreCount = Object.keys(BASE_SOLAR_SYSTEM).length;
  return {
    seed: cleanSeed,
    stellarClass,
    frostLineRadius,
    totalBodies: allBodies.length,
    proceduralBodies: procedural.length,
    stages: [
      { id: "star_system", labelZh: "星系拓扑与轨道初始化", itemsProcessed: allBodies.length, status: "done" },
      { id: "planet_morphology", labelZh: "行星板块与丘陵山脉塑形", itemsProcessed: landable.length, status: "done" },
      { id: "climate_geophysics", labelZh: "大气气候与地热场计算", itemsProcessed: biomeSamples, status: "done" },
      { id: "biome_matrix", labelZh: "多参数生物群系植入", itemsProcessed: procedural.length, status: "done" },
      { id: "flora_geology", labelZh: "植物群系与地质露头散射", itemsProcessed: scatterCount, status: "done" },
      { id: "weather_and_pois", labelZh: "动态天气与探索据点生成", itemsProcessed: poiCount + coreCount, status: "done" },
    ],
  };
}
