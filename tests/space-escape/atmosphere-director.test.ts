import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  ATMOSPHERE_PRESETS,
  DEFAULT_ATMOSPHERE_DIRECTOR_STATE,
  evaluateAtmosphereLighting,
  formatTimeOfDay,
  type AtmosphereDirectorState,
  type DirectorWeatherPreset,
} from "../../frontend/space-escape/shared/atmosphere-director";
import { evaluatePlanetWeather } from "../../frontend/space-escape/shared/worldgen-pipeline";
import {
  createWeatherSurfaceUniforms,
  enhanceTerrainWeatherShader,
} from "../../frontend/space-escape/src/weather-surface-shader";
import { NightCampLightingSystem } from "../../frontend/space-escape/src/night-camp-lighting";

const ALL_WEATHER_PRESETS: readonly DirectorWeatherPreset[] = [
  "auto",
  "clear",
  "rain",
  "snow",
  "fog",
  "storm",
  "aurora",
];

function assertValidHexColor(hex: number, label: string): void {
  assert.ok(Number.isInteger(hex), `${label} must be an integer hex color, got ${hex}`);
  assert.ok(hex >= 0 && hex <= 0xffffff, `${label} out of 24-bit RGB range: ${hex}`);
}

function assertBoundedAtmosphere(
  res: ReturnType<typeof evaluateAtmosphereLighting>,
  label: string,
): void {
  assert.ok(Number.isFinite(res.timeOfDay) && res.timeOfDay >= 0 && res.timeOfDay < 24, `${label}.timeOfDay`);
  assert.ok(Number.isFinite(res.sunElevationRad), `${label}.sunElevationRad`);
  assert.ok(Number.isFinite(res.sunAzimuthRad), `${label}.sunAzimuthRad`);

  const dirLen = Math.hypot(res.sunDirection.x, res.sunDirection.y, res.sunDirection.z);
  assert.ok(Math.abs(dirLen - 1) < 1e-5, `${label}.sunDirection must be unit length, got ${dirLen}`);

  assertValidHexColor(res.sunColorHex, `${label}.sunColorHex`);
  assertValidHexColor(res.hemiSkyHex, `${label}.hemiSkyHex`);
  assertValidHexColor(res.hemiGroundHex, `${label}.hemiGroundHex`);
  assertValidHexColor(res.fogColorHex, `${label}.fogColorHex`);
  assertValidHexColor(res.skyZenithHex, `${label}.skyZenithHex`);
  assertValidHexColor(res.skyHorizonHex, `${label}.skyHorizonHex`);

  assert.ok(res.sunIntensity >= 0.15 && res.sunIntensity <= 4.0, `${label}.sunIntensity=${res.sunIntensity}`);
  assert.ok(res.hemiIntensity >= 0.2 && res.hemiIntensity <= 2.6, `${label}.hemiIntensity=${res.hemiIntensity}`);
  assert.ok(res.fogDensity > 0 && res.fogDensity <= 0.005, `${label}.fogDensity=${res.fogDensity}`);
  assert.ok(res.exposure >= 0.6 && res.exposure <= 1.5, `${label}.exposure=${res.exposure}`);
  assert.ok(res.bloomStrength >= 0.1 && res.bloomStrength <= 1.0, `${label}.bloomStrength=${res.bloomStrength}`);
  assert.ok(res.snowCover >= 0 && res.snowCover <= 1, `${label}.snowCover=${res.snowCover}`);
  assert.ok(res.surfaceWetness >= 0 && res.surfaceWetness <= 1, `${label}.surfaceWetness=${res.surfaceWetness}`);
  assert.ok(res.rainIntensity >= 0 && res.rainIntensity <= 1, `${label}.rainIntensity=${res.rainIntensity}`);
  assert.ok(res.snowIntensity >= 0 && res.snowIntensity <= 1, `${label}.snowIntensity=${res.snowIntensity}`);
  assert.ok(res.windSpeed > 0 && res.windSpeed <= 40, `${label}.windSpeed=${res.windSpeed}`);
  assert.ok(res.auroraIntensity >= 0 && res.auroraIntensity <= 1, `${label}.auroraIntensity=${res.auroraIntensity}`);
  assert.ok(res.nightFactor >= 0 && res.nightFactor <= 1, `${label}.nightFactor=${res.nightFactor}`);
  assert.ok(res.nightLampIntensity >= 0 && res.nightLampIntensity <= 1, `${label}.nightLampIntensity=${res.nightLampIntensity}`);
}

test("all weather presets and director scene bookmarks produce valid bounded atmospheric lighting", () => {
  const sampleAutoWeather = evaluatePlanetWeather(null, 120, 2026);

  for (const preset of ALL_WEATHER_PRESETS) {
    for (const hour of [0, 6.2, 12, 18.2, 23.5]) {
      const state: AtmosphereDirectorState = {
        ...DEFAULT_ATMOSPHERE_DIRECTOR_STATE,
        timeOfDay: hour,
        preset,
      };
      const evaluated = evaluateAtmosphereLighting(state, sampleAutoWeather);
      assertBoundedAtmosphere(evaluated, `${preset}@${hour}h`);
    }
  }

  const bookmarkKeys = Object.keys(ATMOSPHERE_PRESETS) as Array<keyof typeof ATMOSPHERE_PRESETS>;
  assert.deepEqual(
    bookmarkKeys.sort(),
    ["dawn", "midnight_campfire", "sunny_valley", "tempest_fog", "winter_harbor"],
  );
  for (const key of bookmarkKeys) {
    const bookmark = ATMOSPHERE_PRESETS[key];
    const evaluated = evaluateAtmosphereLighting(bookmark.state, sampleAutoWeather);
    assertBoundedAtmosphere(evaluated, `bookmark:${key}`);
  }
});

test("24-hour solar elevation arc peaks at noon, dips below horizon at midnight, and drives nightLampIntensity", () => {
  const evalAt = (hour: number) =>
    evaluateAtmosphereLighting({
      ...DEFAULT_ATMOSPHERE_DIRECTOR_STATE,
      preset: "clear",
      timeOfDay: hour,
    });

  const midnight = evalAt(0);
  const dawn = evalAt(6);
  const morning = evalAt(9);
  const noon = evalAt(12);
  const afternoon = evalAt(15);
  const dusk = evalAt(18);
  const lateNight = evalAt(23.5);

  assert.ok(noon.sunElevationRad > 0.9, `noon sunElevationRad should exceed 0.9 rad, got ${noon.sunElevationRad}`);
  assert.ok(noon.sunDirection.y > 0.75, `noon sunDirection.y should be high, got ${noon.sunDirection.y}`);
  assert.ok(midnight.sunElevationRad < -0.7, `midnight sunElevationRad should be well below horizon, got ${midnight.sunElevationRad}`);
  assert.ok(midnight.sunDirection.y < -0.6, `midnight sunDirection.y should be negative, got ${midnight.sunDirection.y}`);

  // Monotonic climb 0 -> 6 -> 9 -> 12 and descent 12 -> 15 -> 18 -> 23.5
  assert.ok(midnight.sunElevationRad < dawn.sunElevationRad);
  assert.ok(dawn.sunElevationRad < morning.sunElevationRad);
  assert.ok(morning.sunElevationRad < noon.sunElevationRad);
  assert.ok(noon.sunElevationRad > afternoon.sunElevationRad);
  assert.ok(afternoon.sunElevationRad > dusk.sunElevationRad);
  assert.ok(dusk.sunElevationRad > lateNight.sunElevationRad);

  // Night factor & warm camp lamp curve
  assert.ok(midnight.nightFactor > 0.95, `midnight nightFactor=${midnight.nightFactor}`);
  assert.ok(midnight.nightLampIntensity > 0.85, `midnight nightLampIntensity=${midnight.nightLampIntensity}`);
  assert.ok(lateNight.nightLampIntensity > 0.85, `lateNight nightLampIntensity=${lateNight.nightLampIntensity}`);
  assert.ok(noon.nightFactor < 0.05, `noon nightFactor=${noon.nightFactor}`);
  assert.ok(noon.nightLampIntensity < 0.1, `noon nightLampIntensity=${noon.nightLampIntensity}`);

  // Golden hour sun is warmer (higher red/blue ratio) than crisp midday sun
  const redBlueRatio = (hex: number) => ((hex >> 16) & 0xff) / Math.max(1, hex & 0xff);
  const goldenHour = evalAt(6.4);
  assert.ok(
    redBlueRatio(goldenHour.sunColorHex) > redBlueRatio(noon.sunColorHex) * 1.4,
    "golden hour sun should be noticeably warmer than midday sun",
  );
});

test("weather presets drive surfaceWetness, snowCover, precipitation, and overrides cleanly", () => {
  const base: AtmosphereDirectorState = {
    ...DEFAULT_ATMOSPHERE_DIRECTOR_STATE,
    timeOfDay: 13,
    snowCoverOverride: null,
    wetnessOverride: null,
  };

  const clear = evaluateAtmosphereLighting({ ...base, preset: "clear" });
  const rain = evaluateAtmosphereLighting({ ...base, preset: "rain" });
  const storm = evaluateAtmosphereLighting({ ...base, preset: "storm" });
  const snow = evaluateAtmosphereLighting({ ...base, preset: "snow" });
  const fog = evaluateAtmosphereLighting({ ...base, preset: "fog" });
  const aurora = evaluateAtmosphereLighting({ ...base, timeOfDay: 23, preset: "aurora" });

  assert.equal(clear.rainIntensity, 0);
  assert.equal(clear.snowIntensity, 0);
  assert.ok(clear.surfaceWetness < 0.15);

  assert.ok(rain.surfaceWetness >= 0.75, `rain surfaceWetness=${rain.surfaceWetness}`);
  assert.ok(rain.rainIntensity >= 0.7, `rain rainIntensity=${rain.rainIntensity}`);
  assert.ok(storm.surfaceWetness >= 0.88, `storm surfaceWetness=${storm.surfaceWetness}`);
  assert.ok(storm.rainIntensity >= 0.9, `storm rainIntensity=${storm.rainIntensity}`);
  assert.ok(storm.windSpeed > clear.windSpeed);

  assert.ok(snow.snowCover >= 0.8, `snow snowCover=${snow.snowCover}`);
  assert.ok(snow.snowIntensity >= 0.75, `snow snowIntensity=${snow.snowIntensity}`);
  assert.equal(snow.rainIntensity, 0);

  assert.ok(fog.fogDensity > clear.fogDensity * 3, "fog preset should raise fogDensity dramatically");
  assert.ok(aurora.auroraIntensity >= 0.85, `midnight auroraIntensity=${aurora.auroraIntensity}`);

  // Explicit overrides take precedence over weather defaults
  const overridden = evaluateAtmosphereLighting({
    ...base,
    preset: "clear",
    snowCoverOverride: 0.95,
    wetnessOverride: 0.85,
  });
  assert.equal(overridden.snowCover, 0.95);
  assert.equal(overridden.surfaceWetness, 0.85);
});

test("formatTimeOfDay and evaluateAtmosphereLighting are deterministic and wrap edge hours safely", () => {
  assert.equal(formatTimeOfDay(0), "00:00");
  assert.equal(formatTimeOfDay(6.25), "06:15");
  assert.equal(formatTimeOfDay(15.5), "15:30");
  assert.equal(formatTimeOfDay(24), "00:00");
  assert.equal(formatTimeOfDay(-1.5), "22:30");
  assert.equal(formatTimeOfDay(25.75), "01:45");
  assert.equal(formatTimeOfDay(Number.NaN), "12:00");

  const state = ATMOSPHERE_PRESETS.midnight_campfire.state;
  const first = evaluateAtmosphereLighting(state);
  const second = evaluateAtmosphereLighting(state);
  assert.deepEqual(first, second);
});

test("enhanceTerrainWeatherShader injects snow, wetness, ripples, triplanar breakup, and preserves rift glow", () => {
  const uniforms = createWeatherSurfaceUniforms();
  const riftTime = { value: 0 };
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84 });
  enhanceTerrainWeatherShader(mat, uniforms, riftTime);

  const mockShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  };
  mat.onBeforeCompile(mockShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);

  assert.equal(mockShader.uniforms.uSnowCover, uniforms.uSnowCover);
  assert.equal(mockShader.uniforms.uWetness, uniforms.uWetness);
  assert.equal(mockShader.uniforms.uRiftTime, riftTime);

  assert.match(mockShader.vertexShader, /attribute float aRiftGlow;/);
  assert.match(mockShader.vertexShader, /varying vec3 vWeatherWorldPos;/);
  assert.match(mockShader.vertexShader, /varying vec3 vWeatherWorldNormal;/);
  assert.match(mockShader.fragmentShader, /wsTriplanarDetail/);
  assert.match(mockShader.fragmentShader, /wsRainRipples/);
  assert.match(mockShader.fragmentShader, /wsSnowMask/);
  assert.match(mockShader.fragmentShader, /wsPuddleMask/);
  assert.match(mockShader.fragmentShader, /totalEmissiveRadiance \+= lavaEmit/);

  // Non-rift material should omit aRiftGlow declarations cleanly
  const rockMat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  enhanceTerrainWeatherShader(rockMat, uniforms);
  const rockShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  };
  rockMat.onBeforeCompile(rockShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  assert.doesNotMatch(rockShader.vertexShader, /aRiftGlow/);
  assert.match(rockShader.fragmentShader, /wsSnowMask/);
});

test("NightCampLightingSystem pools max 4 nearest lights, responds to nightLampIntensity, and disposes cleanly", () => {
  const scene = new THREE.Scene();
  const campLights = new NightCampLightingSystem(scene);

  // Midday (nightLampIntensity = 0): hidden and zero live anchor intensity
  campLights.update({ x: 0, y: 12, z: 350 }, 0, { x: 1, z: 0 }, 10);
  assert.equal(campLights.group.visible, false);
  const dayAnchors = campLights.getLightPositions();
  assert.ok(dayAnchors.length >= 6);
  assert.ok(dayAnchors.every((a) => a.intensity === 0));

  // Midnight (nightLampIntensity = 1): visible, max 4 pooled PointLights active near viewer
  campLights.update({ x: 8, y: 12, z: 345 }, 1.0, { x: 0.8, z: -0.4 }, 25.5);
  assert.equal(campLights.group.visible, true);

  let pointLightCount = 0;
  let activePointLights = 0;
  campLights.group.traverse((obj) => {
    if (obj instanceof THREE.PointLight) {
      pointLightCount++;
      if (obj.intensity > 0) activePointLights++;
    }
  });
  assert.equal(pointLightCount, 4, "must maintain compact pool of max 4 PointLights");
  assert.equal(activePointLights, 4, "all 4 pooled PointLights should illuminate nearest camp landmarks");

  const nightAnchors = campLights.getLightPositions();
  assert.ok(nightAnchors.every((a) => a.intensity > 0.5 && Number.isFinite(a.y)));

  campLights.dispose();
  assert.equal(campLights.group.parent, null);
});
