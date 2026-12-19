import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifySurfaceMaterial,
  computeAcousticMix,
  type AcousticEnvironmentState,
  type SurfaceMaterial,
} from "../../frontend/space-escape/shared/audio-acoustics";
import {
  createSyntheticReverbIR,
  PlanetarySoundscapeEngine,
  resolvePreferredAudioUrl,
} from "../../frontend/space-escape/src/soundscape-engine";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(TEST_DIR, "../..");
const ASSETS_DIR = path.join(ROOT_DIR, "frontend/space-escape/public/assets");
const REPORT_PATH = path.join(ROOT_DIR, "docs/architecture/asset-compression-report.json");

function collectFiles(dir: string, suffix: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, suffix));
    } else if (entry.name.toLowerCase().endsWith(suffix)) {
      results.push(full);
    }
  }
  return results.sort();
}

function makeEnv(
  overrides: Partial<AcousticEnvironmentState> = {},
): AcousticEnvironmentState {
  return {
    windSpeed: 5,
    rainIntensity: 0,
    snowIntensity: 0.2,
    nightFactor: 0.2,
    atmoFactor: 1,
    campfireProximity: 0,
    waterfallProximity: 0,
    speed: 4,
    insideStructure: false,
    ...overrides,
  };
}

test("classifySurfaceMaterial accurately classifies all six surface materials", () => {
  // Explicit structural / ecological flags
  assert.equal(
    classifySurfaceMaterial({ x: 0, y: 12, z: 300 }, { insideLab: true }),
    "metal",
  );
  assert.equal(
    classifySurfaceMaterial({ x: 0, y: 12, z: 300 }, { onBridge: true }),
    "timber",
  );
  assert.equal(
    classifySurfaceMaterial({ x: 0, y: 12, z: 300 }, { onBoardwalk: true }),
    "timber",
  );
  assert.equal(
    classifySurfaceMaterial({ x: 0, y: 12, z: 300 }, { inWater: true }),
    "water",
  );
  assert.equal(
    classifySurfaceMaterial({ x: 0, y: 12, z: 300 }, { snowCover: 0.85 }),
    "snow",
  );
  assert.equal(
    classifySurfaceMaterial({ x: 520, y: 40, z: 80 }, { snowCover: 0.05 }),
    "ice",
  );
  assert.equal(
    classifySurfaceMaterial({ x: -120, y: 18, z: 40 }, { slopeY: 0.45 }),
    "rock",
  );

  // World-position biome classification without explicit flags
  assert.equal(classifySurfaceMaterial({ x: 12, y: 17, z: 192 }), "metal");
  assert.equal(classifySurfaceMaterial({ x: 0, y: 0.4, z: 40 }), "water");
  assert.equal(classifySurfaceMaterial({ x: 640, y: 45, z: 120 }), "ice");
  assert.equal(classifySurfaceMaterial({ x: 0, y: 72, z: 620 }), "snow");
  assert.equal(classifySurfaceMaterial({ x: -560, y: 20, z: -120 }), "rock");
});

test("computeAcousticMix sweeps vacuum lowpass, weather layers, indoor reverb, and 4-stem music gains", () => {
  const fullAtmo = computeAcousticMix(makeEnv({ atmoFactor: 1 }));
  const midAtmo = computeAcousticMix(makeEnv({ atmoFactor: 0.5 }));
  const vacuum = computeAcousticMix(
    makeEnv({ atmoFactor: 0, windSpeed: 26, rainIntensity: 1, waterfallProximity: 1 }),
  );

  // Vacuum cutoff attenuation
  assert.ok(
    vacuum.vacuumLowpassHz < 400,
    `expected vacuum cutoff < 400 Hz, got ${vacuum.vacuumLowpassHz}`,
  );
  assert.ok(
    fullAtmo.vacuumLowpassHz > 12000,
    `expected full-atmosphere cutoff > 12000 Hz, got ${fullAtmo.vacuumLowpassHz}`,
  );
  assert.ok(
    midAtmo.vacuumLowpassHz > vacuum.vacuumLowpassHz &&
      midAtmo.vacuumLowpassHz < fullAtmo.vacuumLowpassHz,
    "intermediate atmosphere cutoff must interpolate smoothly between vacuum and surface",
  );

  // Exterior weather dies completely in vacuum
  assert.equal(vacuum.windGain, 0);
  assert.equal(vacuum.rainGain, 0);
  assert.equal(vacuum.waterfallGain, 0);

  // Storm scaling vs calm conditions
  const calm = computeAcousticMix(
    makeEnv({ windSpeed: 1, rainIntensity: 0, snowIntensity: 0 }),
  );
  const storm = computeAcousticMix(
    makeEnv({ windSpeed: 26, rainIntensity: 0.95, snowIntensity: 0.4 }),
  );
  assert.ok(storm.windGain > calm.windGain * 4);
  assert.ok(storm.windCutoffHz > calm.windCutoffHz * 2);
  assert.ok(storm.rainGain > 0.35 && calm.rainGain === 0);

  // Indoor cavern/lab reverb spikes well above open snow and vacuum
  const openSnow = computeAcousticMix(
    makeEnv({ insideStructure: false, snowIntensity: 0.9, atmoFactor: 1 }),
  );
  const insideLab = computeAcousticMix(
    makeEnv({ insideStructure: true, snowIntensity: 0.9, atmoFactor: 1 }),
  );
  assert.ok(insideLab.reverbWet > openSnow.reverbWet * 4);
  assert.ok(insideLab.reverbWet > vacuum.reverbWet * 10);
  assert.ok(insideLab.windGain < openSnow.windGain);

  // Campfire and waterfall proximity
  const nearCampfire = computeAcousticMix(makeEnv({ campfireProximity: 0.9 }));
  const nearWaterfall = computeAcousticMix(makeEnv({ waterfallProximity: 0.9 }));
  assert.ok(nearCampfire.campfireGain > 0.35);
  assert.ok(nearWaterfall.waterfallGain > 0.35);

  // Bounded 4-stem vertical music remixing gains across diverse states
  const fastOrbit = computeAcousticMix(
    makeEnv({ atmoFactor: 0, speed: 32, nightFactor: 0.8 }),
  );
  const restingHearth = computeAcousticMix(
    makeEnv({ atmoFactor: 1, speed: 0, campfireProximity: 1, rainIntensity: 0 }),
  );
  for (const mix of [fullAtmo, vacuum, storm, insideLab, fastOrbit, restingHearth]) {
    assert.equal(mix.musicLayerGains.length, 4);
    for (const gain of mix.musicLayerGains) {
      assert.ok(Number.isFinite(gain) && gain >= 0 && gain <= 1);
    }
    assert.ok(
      Number.isFinite(mix.duckingGain) && mix.duckingGain > 0 && mix.duckingGain <= 1,
    );
  }
  assert.ok(
    fastOrbit.musicLayerGains[3] > restingHearth.musicLayerGains[3] + 0.4,
    "soaringLead stem should rise strongly during fast orbital ascent",
  );
  assert.ok(
    storm.musicLayerGains[1] > restingHearth.musicLayerGains[1],
    "pulseRhythm stem should intensify under storm conditions",
  );
});

test("PlanetarySoundscapeEngine runs cleanly in headless Node and with mock Web Audio context", async () => {
  // 1. Headless Node (no window / no AudioContext)
  const headless = new PlanetarySoundscapeEngine();
  await headless.init();
  assert.equal(headless.isInitialized(), false);

  const targets = headless.update(makeEnv({ windSpeed: 18, rainIntensity: 0.6 }), 0.016);
  assert.ok(targets.windGain > 0.2);
  assert.deepEqual(headless.getLastMixTargets(), targets);

  const allMaterials: SurfaceMaterial[] = [
    "snow",
    "ice",
    "rock",
    "timber",
    "water",
    "metal",
  ];
  for (const material of allMaterials) {
    headless.triggerFootstep(material, 5.2);
  }
  headless.setMuted(true);
  headless.setVolume(0.5);
  headless.dispose();
  headless.dispose();

  // 2. Opus-first resolver helper
  assert.equal(
    resolvePreferredAudioUrl("/assets/planet-ambient.wav", true),
    "/assets/planet-ambient.opus",
  );
  assert.equal(
    resolvePreferredAudioUrl("/assets/planet-ambient.wav?v=2", true),
    "/assets/planet-ambient.opus?v=2",
  );
  assert.equal(
    resolvePreferredAudioUrl("/assets/planet-ambient.wav", false),
    "/assets/planet-ambient.wav",
  );
  assert.equal(
    resolvePreferredAudioUrl("/assets/audio/engine-idle-loop.wav"),
    "/assets/audio/engine-idle-loop.wav",
  );

  // 3. Mock AudioContext verification of Web Audio graph, ConvolverNode IR, and all 6 foley paths
  let targetRampCalls = 0;
  let convolverCreated = false;
  let bufferSourcesStarted = 0;
  let oscillatorsStarted = 0;

  const makeParam = () => ({
    setValueAtTime() {},
    setTargetAtTime() {
      targetRampCalls++;
    },
    exponentialRampToValueAtTime() {},
    linearRampToValueAtTime() {},
  });

  const makeNode = () => ({
    connect() {},
    disconnect() {},
  });

  let mockTime = 1.0;
  const mockCtx = {
    get currentTime() {
      return mockTime;
    },
    sampleRate: 44100,
    state: "running",
    destination: makeNode(),
    createGain: () => ({ ...makeNode(), gain: makeParam() }),
    createBiquadFilter: () => ({
      ...makeNode(),
      type: "lowpass",
      frequency: makeParam(),
      Q: makeParam(),
    }),
    createConvolver: () => {
      convolverCreated = true;
      return { ...makeNode(), buffer: null as AudioBuffer | null };
    },
    createBuffer: (channels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        getChannelData: (ch: number) => data[ch],
      };
    },
    createBufferSource: () => ({
      ...makeNode(),
      buffer: null,
      loop: false,
      onended: null as (() => void) | null,
      start() {
        bufferSourcesStarted++;
      },
      stop() {},
    }),
    createOscillator: () => ({
      ...makeNode(),
      type: "sine",
      frequency: makeParam(),
      onended: null as (() => void) | null,
      start() {
        oscillatorsStarted++;
      },
      stop() {},
    }),
  } as unknown as AudioContext;

  const ir = createSyntheticReverbIR(mockCtx, 1.5, 2.5);
  assert.equal(ir.numberOfChannels, 2);
  assert.equal(ir.length, Math.floor(44100 * 1.5));

  const live = new PlanetarySoundscapeEngine();
  await live.init(mockCtx);
  assert.equal(live.isInitialized(), true);
  assert.equal(convolverCreated, true);

  live.update(
    makeEnv({
      windSpeed: 20,
      rainIntensity: 0.8,
      campfireProximity: 0.7,
      waterfallProximity: 0.4,
      insideStructure: true,
    }),
    0.1,
  );
  assert.ok(targetRampCalls >= 10, "update() should smoothly ramp AudioParams");

  const sourcesBeforeSteps = bufferSourcesStarted;
  const oscsBeforeSteps = oscillatorsStarted;
  for (const material of allMaterials) {
    mockTime += 0.25;
    live.triggerFootstep(material, 6.0);
  }
  assert.ok(bufferSourcesStarted > sourcesBeforeSteps);
  assert.ok(oscillatorsStarted > oscsBeforeSteps);

  live.setMuted(true);
  live.setVolume(0.6);
  live.dispose();
  assert.equal(live.isInitialized(), false);
});

test("generated Opus audio assets exist alongside WAV originals and achieve at least 5x compression", () => {
  const wavFiles = collectFiles(ASSETS_DIR, ".wav");
  assert.ok(wavFiles.length >= 10, `expected >= 10 wav assets, found ${wavFiles.length}`);

  let totalWavBytes = 0;
  let totalOpusBytes = 0;

  for (const wavPath of wavFiles) {
    const opusPath = wavPath.replace(/\.wav$/i, ".opus");
    assert.ok(
      fs.existsSync(opusPath),
      `missing compressed opus counterpart for ${path.relative(ROOT_DIR, wavPath)}`,
    );

    const wavBytes = fs.statSync(wavPath).size;
    const opusBytes = fs.statSync(opusPath).size;
    assert.ok(opusBytes > 0, `opus file is empty: ${opusPath}`);
    assert.ok(
      opusBytes < wavBytes,
      `opus file (${opusBytes} B) should be smaller than wav (${wavBytes} B): ${opusPath}`,
    );

    totalWavBytes += wavBytes;
    totalOpusBytes += opusBytes;
  }

  const compressionRatio = totalWavBytes / totalOpusBytes;
  assert.ok(
    compressionRatio >= 5,
    `expected total Opus compression ratio >= 5x, got ${compressionRatio.toFixed(2)}x (${totalWavBytes} B -> ${totalOpusBytes} B)`,
  );

  // Verify asset compression report exists and matches measured assets
  assert.ok(
    fs.existsSync(REPORT_PATH),
    "docs/architecture/asset-compression-report.json must exist",
  );
  const report = JSON.parse(fs.readFileSync(REPORT_PATH, "utf8"));
  assert.equal(report.audio.totals.fileCount, wavFiles.length);
  assert.equal(report.audio.totals.originalBytes, totalWavBytes);
  assert.equal(report.audio.totals.compressedBytes, totalOpusBytes);
  assert.ok(report.audio.totals.ratio >= 5);
  assert.ok(report.textures.totals.fileCount > 0);
  assert.ok(report.textures.totals.savedBytes > 0);
});
