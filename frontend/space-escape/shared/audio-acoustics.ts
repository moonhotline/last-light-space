/**
 * Deterministic acoustic environment math and surface material classification (SSOT).
 * Strictly DOM-free so simulation, client audio, and headless regression tests share one model.
 */

import { LAB } from "./adventure-data";
import { BEACON_SITES, geothermalRiftInfo, groundAt } from "./map";

export type SurfaceMaterial = "snow" | "ice" | "rock" | "timber" | "water" | "metal";

export const ACOUSTIC_SNAPSHOTS = {
  ground: { vacuumLowpassHz: 18000, reverbWet: 0.06, musicTrim: 0.26 },
  indoor: { vacuumLowpassHz: 10000, reverbWet: 0.52, musicTrim: 0.22 },
  vacuum: { vacuumLowpassHz: 420, reverbWet: 0.015, musicTrim: 0.20 },
} as const;

/**
 * Authoritative indoor/cavity acoustic zone check shared by runtime audio and tests.
 * Covers Dawn Laboratory (`LAB_BOXES`), Observatory arch (`BEACON_SITES[1]` north),
 * and the deep geothermal rift canyon.
 */
export function isInsideAcousticStructure(pos: {
  x: number;
  y: number;
  z: number;
  planet?: string | null;
}): boolean {
  if (pos.planet) return false;
  // 1. Dawn Laboratory interior volume (matches LAB_BOXES 20x7.3x26m footprint)
  if (
    Math.abs(pos.x - LAB.x) <= 9.6 &&
    Math.abs(pos.z - LAB.z) <= 12.6 &&
    pos.y >= LAB.y - 0.5 &&
    pos.y <= LAB.y + 7.6
  ) {
    return true;
  }
  // 2. Observatory arch at Beacon 1 north (-28m Z offset in scene.ts)
  const obs = BEACON_SITES[1];
  if (obs) {
    const dx = pos.x - obs.x;
    const dz = pos.z - (obs.z - 28);
    if (dx * dx + dz * dz <= 10 * 10 && pos.y >= obs.y - 1 && pos.y <= obs.y + 13) {
      return true;
    }
  }
  // 3. Geothermal rift canyon trench cavity (warm echoing rock walls)
  const rift = geothermalRiftInfo(pos.x, pos.z);
  if (rift.intensity > 0.68 && pos.y - groundAt(pos.x, pos.z) <= 14) {
    return true;
  }
  return false;
}

export interface AcousticEnvironmentState {
  windSpeed: number;
  rainIntensity: number;
  snowIntensity: number;
  nightFactor: number;
  atmoFactor: number;
  campfireProximity: number;
  waterfallProximity: number;
  speed: number;
  insideStructure: boolean;
}

export interface AcousticMixTargets {
  windGain: number;
  windCutoffHz: number;
  rainGain: number;
  campfireGain: number;
  waterfallGain: number;
  vacuumLowpassHz: number;
  reverbWet: number;
  /** 4-stem vertical remixing gains: [ambientPad, pulseRhythm, harmonicBass, soaringLead] */
  musicLayerGains: [number, number, number, number];
  duckingGain: number;
}

export interface SurfaceClassificationOptions {
  onBridge?: boolean;
  onBoardwalk?: boolean;
  inWater?: boolean;
  snowCover?: number;
  insideLab?: boolean;
  slopeY?: number;
}

const MIN_VACUUM_CUTOFF_HZ = 260;
const MAX_ATMO_CUTOFF_HZ = 18000;

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min = 0, max = 1): number {
  const safe = finite(value, min);
  return Math.max(min, Math.min(max, safe));
}

/**
 * Classifies the physical ground material beneath a world position for foley synthesis.
 * Explicit structural or ecological overrides take precedence over biome coordinate cues.
 */
export function classifySurfaceMaterial(
  pos: { x: number; y: number; z: number },
  options?: SurfaceClassificationOptions,
): SurfaceMaterial {
  if (options?.insideLab) return "metal";
  if (options?.onBridge || options?.onBoardwalk) return "timber";
  if (options?.inWater) return "water";

  const x = finite(pos.x);
  const y = finite(pos.y);
  const z = finite(pos.z);

  if (options?.slopeY !== undefined && finite(options.slopeY, 1) < 0.72) {
    return "rock";
  }

  // Known pressurized / metallic structures in the Kepler north-polar basin
  const nearDawnLab = Math.abs(x - 12) <= 18 && Math.abs(z - 192) <= 18;
  const nearOutpostPad = Math.hypot(x - 176, z + 68) <= 16;
  if (nearDawnLab || nearOutpostPad) {
    return "metal";
  }

  const inEastIceShelf = x > 420 && z > -220;
  const inHighGlacier = y > 165;

  if (options?.snowCover !== undefined) {
    const cover = clamp(options.snowCover, 0, 1);
    if (cover >= 0.55) return "snow";
    if (cover <= 0.15) {
      return inEastIceShelf || inHighGlacier ? "ice" : "rock";
    }
  }

  // Shallow basin lagoon and meltwater creeks
  if (y <= 1.2 && y >= -6 && Math.hypot(x, z) < 900) {
    return "water";
  }

  // Glacial east ice sheet and high-altitude blue ice shelves
  if (inEastIceShelf || inHighGlacier) {
    return "ice";
  }

  // North snowfield and mid-elevation snowpack
  if (z > 460 || (y > 58 && y <= 165)) {
    return "snow";
  }

  // Western volcanic/red rock canyons and exposed regolith
  if (x < -380 && z < 120) {
    return "rock";
  }

  return y > 32 ? "snow" : "rock";
}

/**
 * Computes deterministic Web Audio mix targets from planetary atmosphere, weather,
 * proximity landmarks, traversal speed, and architectural enclosure.
 */
export function computeAcousticMix(env: AcousticEnvironmentState): AcousticMixTargets {
  const atmo = clamp(env.atmoFactor, 0, 1);
  const windNorm = clamp(finite(env.windSpeed) / 28, 0, 1);
  const rain = clamp(env.rainIntensity, 0, 1);
  const snow = clamp(env.snowIntensity, 0, 1);
  const night = clamp(env.nightFactor, 0, 1);
  const campfire = clamp(env.campfireProximity, 0, 1);
  const waterfall = clamp(env.waterfallProximity, 0, 1);
  const speedNorm = clamp(finite(env.speed) / 35, 0, 1);
  const indoor = Boolean(env.insideStructure);

  // Perceptually smooth logarithmic sweep: 260 Hz (vacuum) -> 18000 Hz (full atmosphere)
  const rawVacuumLowpassHz =
    MIN_VACUUM_CUTOFF_HZ * Math.pow(MAX_ATMO_CUTOFF_HZ / MIN_VACUUM_CUTOFF_HZ, atmo);
  const vacuumLowpassHz = indoor
    ? Math.min(rawVacuumLowpassHz, ACOUSTIC_SNAPSHOTS.indoor.vacuumLowpassHz)
    : rawVacuumLowpassHz;

  const exteriorTransmission = indoor ? 0.28 : 1.0;

  const windGain = clamp(
    (0.04 + windNorm * 0.46 + snow * 0.08) * atmo * exteriorTransmission,
    0,
    0.72,
  );
  const windCutoffHz = clamp(
    (240 + windNorm * 1450 + snow * 180) * (indoor ? 0.55 : 1.0),
    160,
    2400,
  );

  const rainGain = clamp(rain * 0.5 * atmo * (indoor ? 0.34 : 1.0), 0, 0.65);

  // Campfires burn in atmosphere or inside pressurized shelter habitats
  const hearthMedium = indoor ? 1.0 : atmo;
  const campfireGain = clamp(Math.pow(campfire, 1.25) * 0.52 * hearthMedium, 0, 0.6);

  const waterfallGain = clamp(
    Math.pow(waterfall, 1.3) * 0.5 * atmo * exteriorTransmission,
    0,
    0.6,
  );

  // Cavern/lab interiors spike wet reflections; snow-dampened plains and vacuum stay dry
  const openAirReverb = (0.04 + (1 - snow) * 0.05) * atmo + 0.015;
  const indoorReverb = 0.52 - campfire * 0.06;
  const reverbWet = clamp(indoor ? indoorReverb : openAirReverb, 0.015, 0.72);

  // 4-stem vertical remixing: [ambientPad, pulseRhythm, harmonicBass, soaringLead]
  const weatherDrama = Math.max(windNorm, rain);
  const ambientPad = clamp(
    0.34 + night * 0.22 + (1 - atmo) * 0.16 - rain * 0.06,
    0.16,
    0.82,
  );
  const pulseRhythm = clamp(
    0.05 + speedNorm * 0.46 + weatherDrama * 0.24 - campfire * 0.1,
    0,
    0.85,
  );
  const harmonicBass = clamp(
    0.14 + night * 0.2 + windNorm * 0.24 + rain * 0.16 + speedNorm * 0.12,
    0.06,
    0.85,
  );
  const soaringLead = clamp(
    (1 - atmo) * 0.52 + speedNorm * 0.28 + (1 - rain) * 0.08 - campfire * 0.18,
    0,
    0.88,
  );

  const duckingGain = clamp(
    1.0 - campfire * 0.14 - rain * 0.1 - windNorm * 0.08,
    0.55,
    1.0,
  );

  return {
    windGain,
    windCutoffHz,
    rainGain,
    campfireGain,
    waterfallGain,
    vacuumLowpassHz,
    reverbWet,
    musicLayerGains: [ambientPad, pulseRhythm, harmonicBass, soaringLead],
    duckingGain,
  };
}
