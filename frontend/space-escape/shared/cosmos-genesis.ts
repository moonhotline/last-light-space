/**
 * Cosmological Singularity Genesis & 3D Exoplanet Morphology (DOM-free SSOT).
 *
 * Models universe evolution from an inflationary singularity through nebula accretion,
 * planetesimal bombardment, radiative cooling, and biosphere emergence, plus deterministic
 * 3D spherical topographic relief shared by both physics and rendering.
 */

import { fbm3, ridged3 } from "./home-planet";

export type CosmicEpoch =
  | "singularity"
  | "nebula"
  | "protoplanets"
  | "cooling"
  | "biosphere";

export interface GenesisState {
  progress: number; // [0, 1]
  epoch: CosmicEpoch;
  epochLabel: string;
  cosmicAgeText: string;
  formulaText: string;
  temperatureK: number;
  scaleFactor: number; // Normalized cosmic expansion a(t) in [0.02, 1]
  ringEmergence: number; // [0, 1]
  biosphereMaturity: number; // [0, 1]
  done: boolean;
}

export interface WorldGrowthState {
  growth: number; // [0, 1] continuous evolution over gameplay time
  biosphereVitality: number; // [0.35, 1] ecological liveliness
  tectonicPulse: number; // [-1, 1] gentle geological respiration
  epochLabel: string;
}

/** Structural shape needed to evaluate 3D spherical surface relief without cyclic imports. */
export interface ProceduralBodyShape {
  radius: number;
  biome?: string;
  seed?: number;
  procedural?: boolean;
}

export const DEFAULT_GENESIS_DURATION_SEC = 5.5;

/** Hard relief amplitude bounds as fractions of base radius (guarantees zero atmosphere/cloud clipping). */
export const EXOPLANET_MIN_RELIEF_FRAC = -0.06;
export const EXOPLANET_MAX_RELIEF_FRAC = 0.078;

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v >= 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (e1 === e0) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Evaluate deterministic Singularity Big Bang evolution state at `elapsedSec`.
 */
export function evaluateGenesisProgress(
  elapsedSec: number,
  durationSec = DEFAULT_GENESIS_DURATION_SEC,
): GenesisState {
  const safeDuration = Number.isFinite(durationSec) ? Math.max(0.5, durationSec) : DEFAULT_GENESIS_DURATION_SEC;
  const safeElapsed = Number.isFinite(elapsedSec) ? Math.max(0, elapsedSec) : 0;
  const progress = clamp01(safeElapsed / safeDuration);

  // Inflationary expansion a(t) and radiation-era cooling T(t) ~ T0 * a(t)^-1
  const scaleFactor = 0.02 + 0.98 * (1 - Math.exp(-4.8 * progress)) / (1 - Math.exp(-4.8));
  const temperatureK = Math.round(2.73 + 1.4e6 * Math.pow(1 - progress, 4.2) + 260 * (1 - progress * 0.5));
  const ringEmergence = smoothstep(0.42, 0.78, progress);
  const biosphereMaturity = smoothstep(0.76, 1.0, progress);

  let epoch: CosmicEpoch;
  let epochLabel: string;
  let cosmicAgeText: string;
  let formulaText: string;

  if (progress < 0.18) {
    epoch = "singularity";
    epochLabel = "I · 奇点暴胀 // INFLATIONARY SINGULARITY";
    cosmicAgeText = "t = 10^-32 s";
    formulaText = "a(t) ∝ exp(H·t) · ρ → ∞";
  } else if (progress < 0.44) {
    epoch = "nebula";
    epochLabel = "II · 星云吸积 // JEANS NEBULA COLLAPSE";
    cosmicAgeText = "t = 3.8 × 10^8 yr";
    formulaText = "M_J = (5kT / Gμ)^3/2 · (3 / 4πρ)^1/2";
  } else if (progress < 0.7) {
    epoch = "protoplanets";
    epochLabel = "III · 原行星吸积与星环 // ROCHE ACCRETION";
    cosmicAgeText = "t = 4.6 × 10^9 yr";
    formulaText = "d_Roche = 2.44 · R_p · (ρ_p / ρ_s)^1/3";
  } else if (progress < 0.88) {
    epoch = "cooling";
    epochLabel = "IV · 地壳冷却与大气凝结 // RADIATIVE EQUILIBRIUM";
    cosmicAgeText = "t = 8.2 × 10^9 yr";
    formulaText = "T_eq = T_* · √(R_* / 2d) · (1 - A)^1/4";
  } else {
    epoch = "biosphere";
    epochLabel = "V · 万物生长 // LIVING BIOSPHERE";
    cosmicAgeText = "t = 13.8 × 10^9 yr";
    formulaText = "g(r) = GM / r² · v_esc = √(2GM / r)";
  }

  return {
    progress,
    epoch,
    epochLabel,
    cosmicAgeText,
    formulaText,
    temperatureK,
    scaleFactor,
    ringEmergence,
    biosphereMaturity,
    done: progress >= 1,
  };
}

/**
 * Continuous living-world growth curve evaluated during active exploration.
 * Drives deterministic ecosystem awakening and population maturity from pioneer to flourishing epochs.
 */
export function evaluateWorldGrowth(worldTimeSec: number, seed: number): WorldGrowthState {
  const t = Math.max(0, Number.isFinite(worldTimeSec) ? worldTimeSec : 0);
  const cleanSeed = Number.isFinite(seed) ? Math.abs(Math.floor(seed)) : 2026;
  const seedPhase = ((cleanSeed % 997) / 997) * Math.PI * 2;
  // Asymptotic logistic-like growth over the first several minutes of an expedition
  const growth = clamp01(1 - Math.exp(-t / 150));
  const biosphereVitality = 0.35 + 0.65 * growth;
  const tectonicPulse = Math.sin(t * 0.25 + seedPhase);
  const epochLabel =
    growth < 0.25
      ? "萌芽期 // EMERGENT"
      : growth < 0.65
        ? "演化期 // BLOOMING"
        : "繁盛期 // FLOURISHING";
  return { growth, biosphereVitality, tectonicPulse, epochLabel };
}

/**
 * Deterministic 3D spherical topographic relief (meters) for any procedural exoplanet.
 * Clamped to [EXOPLANET_MIN_RELIEF_FRAC, EXOPLANET_MAX_RELIEF_FRAC] * radius so
 * displaced peaks never pierce atmosphere or cloud layers.
 */
export function exoplanetRelief(
  body: ProceduralBodyShape,
  nx: number,
  ny: number,
  nz: number,
): number {
  if (!body.procedural) return 0;
  const r = Math.max(1, body.radius);
  const s = ((body.seed ?? 2026) % 997) * 0.137;
  const sx = nx * 2.4 + s;
  const sy = ny * 2.4 - s * 0.61;
  const sz = nz * 2.4 + s * 0.37;

  const base = fbm3(sx, sy, sz, 4); // [-1, 1]
  // Domain-warped rolling hills & local highland undulations so landed planets feel rich and explorable
  const warpX = sx * 1.9 + base * 0.65;
  const warpY = sy * 1.9 - base * 0.45;
  const warpZ = sz * 1.9 + base * 0.55;
  const hills = fbm3(warpX, warpY, warpZ, 3); // [-1, 1]
  const ridges = ridged3(sx * 1.7 + 4.1, sy * 1.7 - 2.9, sz * 1.7 + 1.3, 4); // [0, 1]
  const fine = fbm3(nx * 10.5 + s, ny * 10.5, nz * 10.5 - s, 2);
  // Local ground-scale micro-relief (~10-40 m ridges/dunes visible at explorer eye level on 2.5 m local terrain patches)
  const localMicro = fbm3(nx * 28.0 - s * 1.3, ny * 28.0 + s * 0.8, nz * 28.0 + s * 0.5, 2);
  const microFrac = localMicro * 0.0042;

  // Deterministic spherical impact crater bowls with raised ejecta rims
  const craterField = ridged3(nx * 3.1 - s * 0.7, ny * 3.1 + s * 0.4, nz * 3.1 + s * 0.9, 2);
  const craterBowl = smoothstep(0.86, 0.98, craterField);
  const craterRim = smoothstep(0.74, 0.85, craterField) * (1 - craterBowl);
  const craterDelta = body.biome === "ringed_giant" ? 0 : craterRim * 0.014 - craterBowl * 0.022;
  const hillDelta = body.biome === "ringed_giant" ? 0 : hills * 0.015;

  let rawFrac: number;
  switch (body.biome) {
    case "volcanic": {
      // Dramatic basaltic calderas, jagged peaks, and recessed magma rifts
      const rift = smoothstep(0.18, 0.0, Math.abs(base + 0.12));
      rawFrac = Math.pow(ridges, 1.8) * 0.068 + base * 0.016 - rift * 0.042 + fine * 0.006 + microFrac * 1.15;
      break;
    }
    case "arid_canyon": {
      // Smooth C1 terraced mesas and deep carved tectonic canyon networks
      const mesaRaw = base * 0.5 + 0.5;
      const terrace = mesaRaw - Math.sin(mesaRaw * Math.PI * 8) * 0.032;
      const canyon = smoothstep(0.14, 0.0, Math.abs(base));
      rawFrac = (terrace - 0.35) * 0.055 + ridges * 0.026 - canyon * 0.046 + fine * 0.005 + microFrac;
      break;
    }
    case "cryo_ice": {
      // MicroTech-style jagged alpine pressure ridges, glacial shelves, and carved crevasses
      const crack = smoothstep(0.1, 0.0, Math.abs(base - 0.18));
      rawFrac = Math.pow(ridges, 1.85) * 0.056 + base * 0.015 - crack * 0.036 + fine * 0.006 + microFrac * 1.2;
      break;
    }
    case "oceanic": {
      // Smooth recessed ocean basin with sharp volcanic island chains
      const land = smoothstep(0.08, 0.32, base);
      rawFrac = -0.018 * (1 - land) + land * (0.02 + Math.pow(ridges, 1.6) * 0.054 + microFrac) + fine * 0.004 * land;
      break;
    }
    case "emerald_biosphere": {
      // Rolling continents, highlands, and alpine mountain belts
      const land = smoothstep(-0.1, 0.22, base);
      rawFrac = -0.022 * (1 - land) + land * (0.02 + base * 0.018 + Math.pow(ridges, 1.7) * 0.048 + microFrac) + fine * 0.004;
      break;
    }
    case "verdant_meadow": {
      // Soft rolling terraced meadows, sunlit highland plateaus, and shallow meandering valleys
      const valley = smoothstep(0.15, 0.0, Math.abs(base + 0.04));
      const rolling = base * 0.024 + Math.pow(ridges, 1.45) * 0.034;
      rawFrac = rolling - valley * 0.018 + fine * 0.005 + microFrac * 0.85;
      break;
    }
    case "ringed_giant": {
      // Authentic centrifugal oblate spheroid flattening (equatorial bulge + polar compression)
      const equatorialBulge = (1 - ny * ny) * 0.048 - ny * ny * 0.042;
      const zonalBands = Math.sin(ny * 18 + s) * 0.004;
      rawFrac = equatorialBulge + zonalBands;
      break;
    }
    case "bioluminescent_jungle": {
      // Lush bioluminescent river basins ringed by towering stepped rainforest ridges
      const basin = smoothstep(0.16, 0.0, Math.abs(base + 0.06));
      rawFrac = -0.026 * basin + Math.pow(ridges, 1.55) * 0.056 + base * 0.018 + fine * 0.005 + microFrac;
      break;
    }
    case "crystalline_tundra": {
      // Faceted crystalline spires rising cleanly above glacial shelf terraces
      const spire = Math.pow(Math.max(0, ridges - 0.22), 2.0) * 0.085;
      const shelfRaw = base * 0.5 + 0.5;
      const shelf = shelfRaw - Math.sin(shelfRaw * Math.PI * 6) * 0.04 - 0.5;
      rawFrac = shelf * 0.028 + spire + fine * 0.004 + microFrac * 0.9;
      break;
    }
    case "sulfuric_geyser": {
      // Pyro-style recessed geothermal sulfur calderas and smooth terraced basalt rims
      const caldera = smoothstep(0.2, 0.0, Math.abs(base - 0.14));
      const rim = smoothstep(0.32, 0.16, Math.abs(base - 0.14)) * (1 - caldera);
      rawFrac = -caldera * 0.038 + rim * 0.044 + Math.pow(ridges, 1.5) * 0.032 + fine * 0.006 + microFrac * 1.1;
      break;
    }
    case "cloud_sea": {
      // Smooth billowing planetary cloud-sea swells (>0.04*R span; clears 1.052*R cirrus deck on all radii)
      const swell = fbm3(nx * 1.15 + s, ny * 1.15 - s * 0.53, nz * 1.15 + s * 0.41, 3);
      const billow = Math.sin(ny * 3.4 - nx * 1.9 + s) * 0.011;
      return r * clamp(swell * 0.042 + billow, -0.038, 0.038);
    }
    case "diamond_dust": {
      // Sleek broad-wavelength liquid-glass orb swells (low-order harmonics keep silhouette smooth
      // while preserving >0.04*R total planetary relief span)
      const orbSwell = fbm3(nx * 0.92 + s, ny * 0.92 - s * 0.61, nz * 0.92 + s * 0.37, 2);
      const gentleBand = Math.sin(ny * 2.6 + nx * 1.4 + s) * 0.012;
      return r * clamp(orbSwell * 0.046 + gentleBand, EXOPLANET_MIN_RELIEF_FRAC, EXOPLANET_MAX_RELIEF_FRAC);
    }
    case "salt_plateau": {
      // Recessed glassy saline lake basins (relief < -0.005*R), flat alkali shore flats,
      // C1 terraced sedimentary plateau mesas, and eroded alpine ridge rim.
      const basin = fbm3(nx * 1.65 + s, ny * 1.65 - s * 0.45, nz * 1.65 + s * 0.62, 3);
      const lakeMask = 1 - smoothstep(-0.34, -0.08, basin);
      const mesaRaw = clamp(basin * 0.5 + 0.5, 0, 1);
      const terrace = mesaRaw - Math.sin(mesaRaw * Math.PI * 10.0) * 0.022;
      const highland = Math.pow(ridges, 1.55) * 0.048 * smoothstep(-0.05, 0.36, basin);
      const shoreline = (terrace - 0.32) * 0.042 + highland + fine * 0.004 + microFrac * 0.65;
      const lakeFloor = -0.016 - Math.max(0, -0.34 - basin) * 0.026;
      const plateauFrac = shoreline * (1 - lakeMask) + lakeFloor * lakeMask;
      return r * clamp(plateauFrac, -0.036, 0.068);
    }
    default:
      rawFrac = base * 0.025 + ridges * 0.03 + microFrac;
  }

  return r * clamp(rawFrac + hillDelta + craterDelta, EXOPLANET_MIN_RELIEF_FRAC, EXOPLANET_MAX_RELIEF_FRAC);
}

/** Canonical physical surface radius (meters) along unit normal (nx, ny, nz) for any celestial body. */
export function celestialSurfaceRadiusAt(
  body: ProceduralBodyShape,
  nx: number,
  ny: number,
  nz: number,
): number {
  return body.procedural ? body.radius + exoplanetRelief(body, nx, ny, nz) : body.radius;
}

/** Alias for procedural exoplanet surface radius along unit normal (nx, ny, nz). */
export const exoplanetSurfaceRadiusAt = celestialSurfaceRadiusAt;
