/**
 * AAA Atmosphere & Weather Director (DOM-free SSOT).
 *
 * Evaluates physically-grounded 24-hour solar elevation/azimuth arcs, cinematic
 * multi-keyframe sky/light/fog color grading, and weather-reactive surface snow,
 * wetness, wind, aurora, and localized night-lamp intensity curves.
 */

import type { PlanetWeatherState } from "./worldgen-pipeline";

export type DirectorWeatherPreset =
  | "auto"
  | "clear"
  | "rain"
  | "snow"
  | "fog"
  | "storm"
  | "aurora";

export interface AtmosphereDirectorState {
  timeOfDay: number;
  autoCycle: boolean;
  preset: DirectorWeatherPreset;
  windStrength: number;
  fogDensity: number;
  snowCoverOverride: number | null;
  wetnessOverride: number | null;
}

export interface EvaluatedAtmosphere {
  timeOfDay: number;
  sunElevationRad: number;
  sunAzimuthRad: number;
  sunDirection: { x: number; y: number; z: number };
  sunColorHex: number;
  sunIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  fogColorHex: number;
  fogDensity: number;
  skyZenithHex: number;
  skyHorizonHex: number;
  exposure: number;
  bloomStrength: number;
  snowCover: number;
  surfaceWetness: number;
  rainIntensity: number;
  snowIntensity: number;
  windSpeed: number;
  auroraIntensity: number;
  nightFactor: number;
  nightLampIntensity: number;
}

export type AtmosphereBookmarkId =
  | "dawn"
  | "sunny_valley"
  | "winter_harbor"
  | "midnight_campfire"
  | "tempest_fog";

export interface AtmosphereBookmark {
  id: AtmosphereBookmarkId;
  labelZh: string;
  labelEn: string;
  state: AtmosphereDirectorState;
}

export const DEFAULT_ATMOSPHERE_DIRECTOR_STATE: AtmosphereDirectorState = {
  timeOfDay: 15.5,
  autoCycle: false,
  preset: "auto",
  windStrength: 0.35,
  fogDensity: 0.24,
  snowCoverOverride: null,
  wetnessOverride: null,
};

export const ATMOSPHERE_PRESETS: Record<AtmosphereBookmarkId, AtmosphereBookmark> = {
  dawn: {
    id: "dawn",
    labelZh: "晨曦",
    labelEn: "Dawn",
    state: {
      timeOfDay: 6.25,
      autoCycle: false,
      preset: "clear",
      windStrength: 0.22,
      fogDensity: 0.36,
      snowCoverOverride: 0.18,
      wetnessOverride: 0.16,
    },
  },
  sunny_valley: {
    id: "sunny_valley",
    labelZh: "晴谷",
    labelEn: "Sunny Valley",
    state: {
      timeOfDay: 13.5,
      autoCycle: false,
      preset: "clear",
      windStrength: 0.25,
      fogDensity: 0.14,
      snowCoverOverride: 0.12,
      wetnessOverride: 0.04,
    },
  },
  winter_harbor: {
    id: "winter_harbor",
    labelZh: "冬港",
    labelEn: "Winter Harbor",
    state: {
      timeOfDay: 10.4,
      autoCycle: false,
      preset: "snow",
      windStrength: 0.52,
      fogDensity: 0.44,
      snowCoverOverride: 0.88,
      wetnessOverride: 0.12,
    },
  },
  midnight_campfire: {
    id: "midnight_campfire",
    labelZh: "深夜篝火",
    labelEn: "Midnight Campfire",
    state: {
      timeOfDay: 23.2,
      autoCycle: false,
      preset: "aurora",
      windStrength: 0.28,
      fogDensity: 0.26,
      snowCoverOverride: 0.24,
      wetnessOverride: 0.18,
    },
  },
  tempest_fog: {
    id: "tempest_fog",
    labelZh: "狂风骤雨",
    labelEn: "Tempest Fog",
    state: {
      timeOfDay: 16.8,
      autoCycle: false,
      preset: "storm",
      windStrength: 0.92,
      fogDensity: 0.72,
      snowCoverOverride: 0.04,
      wetnessOverride: 0.92,
    },
  },
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function wrapHours(hours: number): number {
  if (!Number.isFinite(hours)) return 12;
  const wrapped = ((hours % 24) + 24) % 24;
  return wrapped >= 24 ? 0 : wrapped;
}

function lerpHex(hexA: number, hexB: number, t: number): number {
  const k = clamp(t, 0, 1);
  const rA = (hexA >> 16) & 0xff;
  const gA = (hexA >> 8) & 0xff;
  const bA = hexA & 0xff;
  const rB = (hexB >> 16) & 0xff;
  const gB = (hexB >> 8) & 0xff;
  const bB = hexB & 0xff;
  const r = Math.round(rA + (rB - rA) * k);
  const g = Math.round(gA + (gB - gA) * k);
  const b = Math.round(bA + (bB - bA) * k);
  return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
}

interface WeatherModifiers {
  sunMult: number;
  hemiMult: number;
  fogBoost: number;
  fogTintHex: number;
  fogTintWeight: number;
  skyTintHex: number;
  skyTintWeight: number;
  snowCover: number;
  surfaceWetness: number;
  rainIntensity: number;
  snowIntensity: number;
  windBoost: number;
  auroraBase: number;
  bloomDelta: number;
  exposureDelta: number;
  groundSnowBounce: number;
}

function resolveWeatherModifiers(
  preset: DirectorWeatherPreset,
  nightFactor: number,
  autoWeather?: Partial<PlanetWeatherState> | null,
): WeatherModifiers {
  if (preset === "auto") {
    const regime = autoWeather?.regime ?? "clear";
    const intensity = clamp(autoWeather?.intensity ?? 0, 0, 1);
    const autoAurora = clamp(autoWeather?.auroraIntensity ?? 0.22, 0, 1);

    if (regime === "ice_crystal_squall") {
      return {
        sunMult: lerp(1.0, 0.72, intensity),
        hemiMult: lerp(1.0, 1.08, intensity),
        fogBoost: 0.22 * intensity,
        fogTintHex: autoWeather?.fogTintHex ?? 0x8bb8d4,
        fogTintWeight: 0.45 * intensity,
        skyTintHex: 0x9ec0d9,
        skyTintWeight: 0.35 * intensity,
        snowCover: lerp(0.22, 0.86, intensity),
        surfaceWetness: lerp(0.08, 0.16, intensity),
        rainIntensity: 0,
        snowIntensity: clamp(0.18 + intensity * 0.72, 0, 1),
        windBoost: 9 * intensity,
        auroraBase: Math.max(autoAurora, nightFactor * 0.45),
        bloomDelta: 0.05 * intensity,
        exposureDelta: -0.02 * intensity,
        groundSnowBounce: 0.32 * intensity,
      };
    }

    if (regime === "aurora_geomagnetic") {
      return {
        sunMult: 0.9,
        hemiMult: 1.06,
        fogBoost: 0.08 * intensity,
        fogTintHex: autoWeather?.fogTintHex ?? 0x1d4f63,
        fogTintWeight: 0.36 * intensity,
        skyTintHex: 0x1f5f6d,
        skyTintWeight: 0.42 * intensity,
        snowCover: 0.28,
        surfaceWetness: 0.12,
        rainIntensity: 0,
        snowIntensity: 0.08 * intensity,
        windBoost: 4 * intensity,
        auroraBase: clamp(Math.max(0.62, autoAurora), 0, 1),
        bloomDelta: 0.11 * intensity,
        exposureDelta: 0.02,
        groundSnowBounce: 0.1,
      };
    }

    if (regime === "ion_dust_storm" || regime === "geothermal_venting") {
      return {
        sunMult: lerp(1.0, 0.58, intensity),
        hemiMult: lerp(1.0, 0.86, intensity),
        fogBoost: 0.38 * intensity,
        fogTintHex: autoWeather?.fogTintHex ?? 0x9e7450,
        fogTintWeight: 0.55 * intensity,
        skyTintHex: 0x7d644f,
        skyTintWeight: 0.4 * intensity,
        snowCover: 0.08,
        surfaceWetness: 0.14,
        rainIntensity: 0,
        snowIntensity: 0,
        windBoost: 13 * intensity,
        auroraBase: autoAurora * 0.4,
        bloomDelta: 0.04 * intensity,
        exposureDelta: -0.04 * intensity,
        groundSnowBounce: 0,
      };
    }

    return {
      sunMult: 1.0,
      hemiMult: 1.0,
      fogBoost: 0,
      fogTintHex: 0x8db3cc,
      fogTintWeight: 0,
      skyTintHex: 0x8db3cc,
      skyTintWeight: 0,
      snowCover: 0.16,
      surfaceWetness: 0.06,
      rainIntensity: 0,
      snowIntensity: 0,
      windBoost: 0,
      auroraBase: clamp(autoAurora * (0.35 + 0.65 * nightFactor), 0, 1),
      bloomDelta: 0,
      exposureDelta: 0,
      groundSnowBounce: 0.04,
    };
  }

  switch (preset) {
    case "clear":
      return {
        sunMult: 1.06,
        hemiMult: 1.02,
        fogBoost: -0.06,
        fogTintHex: 0x95c2df,
        fogTintWeight: 0.1,
        skyTintHex: 0x89bee6,
        skyTintWeight: 0.08,
        snowCover: 0.14,
        surfaceWetness: 0.04,
        rainIntensity: 0,
        snowIntensity: 0,
        windBoost: 0,
        auroraBase: nightFactor * 0.24,
        bloomDelta: 0,
        exposureDelta: 0.03,
        groundSnowBounce: 0.04,
      };
    case "rain":
      return {
        sunMult: 0.56,
        hemiMult: 0.88,
        fogBoost: 0.26,
        fogTintHex: 0x3b5266,
        fogTintWeight: 0.58,
        skyTintHex: 0x394d60,
        skyTintWeight: 0.55,
        snowCover: 0.05,
        surfaceWetness: 0.82,
        rainIntensity: 0.78,
        snowIntensity: 0,
        windBoost: 8.5,
        auroraBase: nightFactor * 0.08,
        bloomDelta: 0.08,
        exposureDelta: -0.05,
        groundSnowBounce: 0,
      };
    case "snow":
      return {
        sunMult: 0.76,
        hemiMult: 1.14,
        fogBoost: 0.28,
        fogTintHex: 0xb9d1e3,
        fogTintWeight: 0.56,
        skyTintHex: 0xadc8de,
        skyTintWeight: 0.48,
        snowCover: 0.88,
        surfaceWetness: 0.14,
        rainIntensity: 0,
        snowIntensity: 0.84,
        windBoost: 6.5,
        auroraBase: nightFactor * 0.34,
        bloomDelta: 0.06,
        exposureDelta: 0.01,
        groundSnowBounce: 0.48,
      };
    case "fog":
      return {
        sunMult: 0.48,
        hemiMult: 0.94,
        fogBoost: 0.54,
        fogTintHex: 0x8ea2b2,
        fogTintWeight: 0.72,
        skyTintHex: 0x7e92a3,
        skyTintWeight: 0.64,
        snowCover: 0.18,
        surfaceWetness: 0.36,
        rainIntensity: 0.08,
        snowIntensity: 0,
        windBoost: 1.5,
        auroraBase: nightFactor * 0.12,
        bloomDelta: 0.07,
        exposureDelta: -0.04,
        groundSnowBounce: 0.08,
      };
    case "storm":
      return {
        sunMult: 0.36,
        hemiMult: 0.72,
        fogBoost: 0.44,
        fogTintHex: 0x223345,
        fogTintWeight: 0.76,
        skyTintHex: 0x1e2c3c,
        skyTintWeight: 0.74,
        snowCover: 0.03,
        surfaceWetness: 0.92,
        rainIntensity: 0.96,
        snowIntensity: 0,
        windBoost: 18.0,
        auroraBase: nightFactor * 0.05,
        bloomDelta: 0.12,
        exposureDelta: -0.1,
        groundSnowBounce: 0,
      };
    case "aurora":
      return {
        sunMult: 0.86,
        hemiMult: 1.06,
        fogBoost: 0.06,
        fogTintHex: 0x1c4a5e,
        fogTintWeight: 0.42,
        skyTintHex: 0x1a5a68,
        skyTintWeight: 0.48,
        snowCover: 0.32,
        surfaceWetness: 0.14,
        rainIntensity: 0,
        snowIntensity: 0.12,
        windBoost: 3.0,
        auroraBase: clamp(0.68 + nightFactor * 0.32, 0.65, 1.0),
        bloomDelta: 0.14,
        exposureDelta: 0.02,
        groundSnowBounce: 0.14,
      };
  }
}

/** Format fractional hours `[0, 24)` into zero-padded `"HH:MM"` clock readout. */
export function formatTimeOfDay(hours: number): string {
  const norm = wrapHours(hours);
  const totalMinutes = Math.floor(norm * 60 + 1e-6) % 1440;
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/**
 * Deterministically evaluate complete atmospheric lighting, sky palette, fog,
 * post-processing exposure/bloom, and weather-reactive terrain parameters.
 */
export function evaluateAtmosphereLighting(
  state: AtmosphereDirectorState,
  autoWeather?: Partial<PlanetWeatherState> | null,
): EvaluatedAtmosphere {
  const timeOfDay = wrapHours(state.timeOfDay);
  const windStrength = clamp(state.windStrength, 0, 1);
  const fogSlider = clamp(state.fogDensity, 0, 1);

  // 24h solar arc: sunrise ~06:00, solar noon peak at 12:00, sunset ~18:00, nadir at 00:00
  const solarPhase = ((timeOfDay - 6) / 24) * Math.PI * 2;
  const sinArc = Math.sin(solarPhase);
  const sunElevationRad = sinArc >= 0 ? sinArc * 1.08 : sinArc * 0.87;
  // Sweep East (-PI/2) -> South (0) -> West (+PI/2) -> North (PI) with a subtle basin rake angle
  const sunAzimuthRad = ((timeOfDay - 12) / 24) * Math.PI * 2 - 0.32;

  const cosEl = Math.cos(sunElevationRad);
  const rawX = Math.sin(sunAzimuthRad) * cosEl;
  const rawY = Math.sin(sunElevationRad);
  const rawZ = -Math.cos(sunAzimuthRad) * cosEl;
  const len = Math.hypot(rawX, rawY, rawZ) || 1;
  const sunDirection = { x: rawX / len, y: rawY / len, z: rawZ / len };

  // Smooth diurnal blend factors
  const dayFactor = smoothstep(-0.06, 0.28, sunElevationRad);
  const highNoonFactor = smoothstep(0.28, 0.92, sunElevationRad);
  const goldenFactor = Math.exp(-Math.pow((sunElevationRad - 0.08) / 0.16, 2));
  const twilightFactor = Math.exp(-Math.pow((sunElevationRad + 0.06) / 0.15, 2));
  const nightFactor = smoothstep(0.1, -0.18, sunElevationRad);

  const weather = resolveWeatherModifiers(state.preset, nightFactor, autoWeather);

  // Base diurnal color palettes: Midnight Indigo -> Twilight Violet -> Golden Hour -> Crisp Glacial Noon
  const nightSunHex = 0x6f94cc;
  const goldenSunHex = 0xff984e;
  const daySunHex = 0xfff1d6;

  let sunColorHex = lerpHex(nightSunHex, daySunHex, dayFactor);
  sunColorHex = lerpHex(sunColorHex, goldenSunHex, goldenFactor * 0.9);
  sunColorHex = lerpHex(sunColorHex, weather.skyTintHex, weather.skyTintWeight * 0.25);

  let hemiSkyHex = lerpHex(0x162544, 0x8cc3eb, dayFactor);
  hemiSkyHex = lerpHex(hemiSkyHex, 0x3b3564, twilightFactor * 0.55);
  hemiSkyHex = lerpHex(hemiSkyHex, 0x7a88ba, goldenFactor * 0.45);
  hemiSkyHex = lerpHex(hemiSkyHex, weather.skyTintHex, weather.skyTintWeight * 0.55);

  let hemiGroundHex = lerpHex(0x0b1220, 0x344656, dayFactor);
  hemiGroundHex = lerpHex(hemiGroundHex, 0x3f2d28, goldenFactor * 0.48);
  hemiGroundHex = lerpHex(hemiGroundHex, 0x7b93a8, weather.groundSnowBounce * (0.25 + 0.75 * dayFactor));

  let fogColorHex = lerpHex(0x0a1426, 0x8ab2cc, dayFactor);
  fogColorHex = lerpHex(fogColorHex, 0x342b4c, twilightFactor * 0.52);
  fogColorHex = lerpHex(fogColorHex, 0x996b59, goldenFactor * 0.65);
  const weatherFogTarget = lerpHex(0x0d1828, weather.fogTintHex, 0.22 + 0.78 * dayFactor);
  fogColorHex = lerpHex(fogColorHex, weatherFogTarget, weather.fogTintWeight);

  let skyZenithHex = lerpHex(0x050a18, 0x184b8a, dayFactor);
  skyZenithHex = lerpHex(skyZenithHex, 0x14193a, twilightFactor * 0.5);
  skyZenithHex = lerpHex(skyZenithHex, 0x22366b, goldenFactor * 0.35);
  const weatherZenithTarget = lerpHex(0x07101f, weather.skyTintHex, 0.28 + 0.72 * dayFactor);
  skyZenithHex = lerpHex(skyZenithHex, weatherZenithTarget, weather.skyTintWeight * 0.65);

  let skyHorizonHex = lerpHex(0x13223b, 0x9ac6e0, dayFactor);
  skyHorizonHex = lerpHex(skyHorizonHex, 0x4b355c, twilightFactor * 0.58);
  skyHorizonHex = lerpHex(skyHorizonHex, 0xeb8d56, goldenFactor * 0.88);
  const weatherHorizonTarget = lerpHex(0x132336, weather.fogTintHex, 0.25 + 0.75 * dayFactor);
  skyHorizonHex = lerpHex(skyHorizonHex, weatherHorizonTarget, weather.fogTintWeight * 0.7);

  // Light intensities (warm golden/daylight contrast vs sculptural moonlight at night)
  const baseSunIntensity =
    lerp(0.62, 2.75, dayFactor) + highNoonFactor * 0.55 + goldenFactor * 0.32;
  const sunIntensity = clamp(baseSunIntensity * weather.sunMult, 0.18, 3.8);

  const baseHemiIntensity = lerp(0.58, 1.72, dayFactor) + goldenFactor * 0.18;
  const hemiIntensity = clamp(baseHemiIntensity * weather.hemiMult, 0.28, 2.4);

  // Exponential fog density mapped smoothly to visible mountain scale
  const effectiveFogFactor = clamp(fogSlider * 0.72 + weather.fogBoost + goldenFactor * 0.05, 0, 1);
  const fogDensity = Number(
    clamp(0.000035 + Math.pow(effectiveFogFactor, 1.65) * 0.0034, 0.00003, 0.0038).toFixed(6),
  );

  // Exposure & bloom tuned so campfires, aurora, and wet specular highlights glow cinematically
  const baseExposure = lerp(0.94, 1.12, dayFactor) + goldenFactor * 0.04;
  const exposure = Number(clamp(baseExposure + weather.exposureDelta, 0.72, 1.35).toFixed(3));

  const baseBloom = lerp(0.62, 0.34, dayFactor) + goldenFactor * 0.16;
  const bloomStrength = Number(clamp(baseBloom + weather.bloomDelta, 0.18, 0.95).toFixed(3));

  // Surface snow & wetness (explicit overrides take priority)
  const snowCover = clamp(
    state.snowCoverOverride !== null && Number.isFinite(state.snowCoverOverride)
      ? state.snowCoverOverride
      : weather.snowCover,
    0,
    1,
  );
  const surfaceWetness = clamp(
    state.wetnessOverride !== null && Number.isFinite(state.wetnessOverride)
      ? state.wetnessOverride
      : weather.surfaceWetness,
    0,
    1,
  );

  const autoWindBonus = state.preset === "auto" && autoWeather?.windSpeed ? clamp(autoWeather.windSpeed * 0.25, 0, 6) : 0;
  const windSpeed = Number(
    clamp(0.8 + windStrength * 16.5 + weather.windBoost + autoWindBonus, 0.5, 36).toFixed(2),
  );

  const auroraIntensity = clamp(weather.auroraBase, 0, 1);

  // Localized 2700K campfires & outpost lanterns ramp smoothly from dusk through midnight
  const baseNightLamp = smoothstep(0.16, -0.1, sunElevationRad);
  const stormLampGlow = state.preset === "storm" || state.preset === "fog" ? 0.06 : 0;
  const nightLampIntensity = clamp(baseNightLamp + stormLampGlow * (1 - baseNightLamp), 0, 1);

  return {
    timeOfDay,
    sunElevationRad,
    sunAzimuthRad,
    sunDirection,
    sunColorHex,
    sunIntensity: Number(sunIntensity.toFixed(3)),
    hemiSkyHex,
    hemiGroundHex,
    hemiIntensity: Number(hemiIntensity.toFixed(3)),
    fogColorHex,
    fogDensity,
    skyZenithHex,
    skyHorizonHex,
    exposure,
    bloomStrength,
    snowCover: Number(snowCover.toFixed(3)),
    surfaceWetness: Number(surfaceWetness.toFixed(3)),
    rainIntensity: Number(clamp(weather.rainIntensity, 0, 1).toFixed(3)),
    snowIntensity: Number(clamp(weather.snowIntensity, 0, 1).toFixed(3)),
    windSpeed,
    auroraIntensity: Number(auroraIntensity.toFixed(3)),
    nightFactor: Number(nightFactor.toFixed(3)),
    nightLampIntensity: Number(nightLampIntensity.toFixed(3)),
  };
}
