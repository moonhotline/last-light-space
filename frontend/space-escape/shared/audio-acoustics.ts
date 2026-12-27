/**
 * Deterministic acoustic environment math and surface material classification (SSOT).
 * Strictly DOM-free so simulation, client audio, and headless regression tests share one model.
 */

export type SurfaceMaterial =
  | "snow"
  | "ice"
  | "rock"
  | "timber"
  | "water"
  | "metal"
  | "sand"
  | "mud"
  | "crystal";

export interface SurfaceMaterialProperties {
  traction: number;
  skateDrag: number;
  landingDamping: number;
  landingBounce: number;
  wakeColorHex: number;
  wakeSecondaryHex: number;
  wakeLift: number;
  wakeDrag: number;
  wakeScale: number;
  labelZh: string;
}

export const SURFACE_MATERIAL_PHYSICS: Readonly<Record<SurfaceMaterial, SurfaceMaterialProperties>> = {
  snow: {
    traction: 8.2,
    skateDrag: 2.8,
    landingDamping: 0.78,
    landingBounce: 0.0,
    wakeColorHex: 0xe6f2ff,
    wakeSecondaryHex: 0xb7d4ea,
    wakeLift: 1.05,
    wakeDrag: 1.65,
    wakeScale: 1.05,
    labelZh: "积雪",
  },
  ice: {
    traction: 4.1,
    skateDrag: 0.95,
    landingDamping: 0.94,
    landingBounce: 0.08,
    wakeColorHex: 0xc2eeff,
    wakeSecondaryHex: 0x7fd1f5,
    wakeLift: 1.25,
    wakeDrag: 1.05,
    wakeScale: 0.72,
    labelZh: "冰壳",
  },
  rock: {
    traction: 10.5,
    skateDrag: 3.5,
    landingDamping: 0.95,
    landingBounce: 0.04,
    wakeColorHex: 0x8a929b,
    wakeSecondaryHex: 0x5f6770,
    wakeLift: 0.75,
    wakeDrag: 2.3,
    wakeScale: 0.82,
    labelZh: "岩板",
  },
  timber: {
    traction: 10.2,
    skateDrag: 2.9,
    landingDamping: 0.88,
    landingBounce: 0.02,
    wakeColorHex: 0x9e7a56,
    wakeSecondaryHex: 0x628052,
    wakeLift: 1.15,
    wakeDrag: 1.55,
    wakeScale: 0.95,
    labelZh: "木栈道",
  },
  water: {
    traction: 6.4,
    skateDrag: 4.4,
    landingDamping: 0.65,
    landingBounce: 0.0,
    wakeColorHex: 0x92d8f0,
    wakeSecondaryHex: 0xdff6ff,
    wakeLift: 1.35,
    wakeDrag: 1.8,
    wakeScale: 1.1,
    labelZh: "浅水",
  },
  metal: {
    traction: 11.4,
    skateDrag: 2.3,
    landingDamping: 0.98,
    landingBounce: 0.06,
    wakeColorHex: 0xb0c2d4,
    wakeSecondaryHex: 0x6d8296,
    wakeLift: 0.6,
    wakeDrag: 2.4,
    wakeScale: 0.58,
    labelZh: "金属甲板",
  },
  sand: {
    traction: 7.4,
    skateDrag: 4.6,
    landingDamping: 0.68,
    landingBounce: 0.0,
    wakeColorHex: 0xd4aa6b,
    wakeSecondaryHex: 0xa67c46,
    wakeLift: 1.3,
    wakeDrag: 1.5,
    wakeScale: 1.25,
    labelZh: "流沙",
  },
  mud: {
    traction: 6.1,
    skateDrag: 5.4,
    landingDamping: 0.56,
    landingBounce: 0.0,
    wakeColorHex: 0x5c4b3a,
    wakeSecondaryHex: 0x4b5c42,
    wakeLift: 0.65,
    wakeDrag: 2.6,
    wakeScale: 0.95,
    labelZh: "湿泥",
  },
  crystal: {
    traction: 9.2,
    skateDrag: 1.45,
    landingDamping: 0.92,
    landingBounce: 0.12,
    wakeColorHex: 0x7ff5d4,
    wakeSecondaryHex: 0xf4c76b,
    wakeLift: 1.4,
    wakeDrag: 1.2,
    wakeScale: 0.85,
    labelZh: "晶簇",
  },
};

export interface SurfaceInfo {
  material: SurfaceMaterial;
  props: SurfaceMaterialProperties;
  wetness: number;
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
  onRoad?: boolean;
  onSand?: boolean;
  onMud?: boolean;
  onCrystal?: boolean;
  inWater?: boolean;
  snowCover?: number;
  wetness?: number;
  insideLab?: boolean;
  slopeY?: number;
  biome?: string;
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
  if (options?.onCrystal) return "crystal";
  if (options?.onMud) return "mud";
  if (options?.onSand) return "sand";
  if (options?.onRoad) return "rock";

  if (options?.biome) {
    if (options.biome === "arid_canyon") return "sand";
    if (options.biome === "crystalline_tundra" || options.biome === "diamond_dust") return "crystal";
    if (options.biome === "cryo_ice") return "ice";
    if (
      (options.biome === "emerald_biosphere" ||
        options.biome === "bioluminescent_jungle" ||
        options.biome === "verdant_meadow") &&
      finite(options.wetness ?? 0) > 0.42
    ) {
      return "mud";
    }
  }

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
 * Unified surface sampling contract shared across physics (traction, skate drag, landing feel),
 * footstep foley audio, and `InstancedMesh` ground-wake debris particles.
 */
export function sampleSurfaceInfo(
  pos: { x: number; y: number; z: number },
  options?: SurfaceClassificationOptions,
): SurfaceInfo {
  const material = classifySurfaceMaterial(pos, options);
  return {
    material,
    props: SURFACE_MATERIAL_PHYSICS[material],
    wetness: clamp(options?.wetness ?? 0, 0, 1),
  };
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
  const vacuumLowpassHz =
    MIN_VACUUM_CUTOFF_HZ * Math.pow(MAX_ATMO_CUTOFF_HZ / MIN_VACUUM_CUTOFF_HZ, atmo);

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
