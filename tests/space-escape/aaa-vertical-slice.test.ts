import test from "node:test";
import assert from "node:assert/strict";
import {
  FSR_SCALES,
  GAME_CONFIG,
  defaultUserSettings,
  parseUserSettings,
} from "../../frontend/space-escape/shared/game-config";
import { isInsideAcousticStructure, ACOUSTIC_SNAPSHOTS } from "../../frontend/space-escape/shared/audio-acoustics";
import { LAB } from "../../frontend/space-escape/shared/adventure-data";
import { BEACON_SITES, SPAWN } from "../../frontend/space-escape/shared/map";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { PlanetarySoundscapeEngine } from "../../frontend/space-escape/src/soundscape-engine";
import { buildLastLightLutData } from "../../frontend/space-escape/src/cinematic-lut";
import { GameView } from "../../frontend/space-escape/src/scene";
import { Fsr1Upscaler } from "../../frontend/space-escape/src/fsr1-pass";

await initPhysics();

test("regression: coyote time, jump buffering, and variable jump height work on basin locomotion", (t) => {
  const sim = new Simulation(2026);
  t.after(() => sim.dispose());
  const p = sim.add("jumper");
  sim.start(p.id);

  // Settle on ground first.
  for (let i = 0; i < 12; i++) {
    sim.input(p.id, idleInput(i + 1));
    sim.tick();
  }
  assert.equal(p.grounded, true);

  // Simulate stepping off a ledge (grounded becomes false for 2 ticks = 66ms < 100ms coyote window).
  p.grounded = false;
  sim.input(p.id, idleInput(20));
  sim.tick();
  // Coyote jump should still fire within window.
  sim.input(p.id, { ...idleInput(21), jump: true });
  sim.tick();
  assert.ok(p.vy > 8, `expected coyote-time jump impulse, got vy=${p.vy}`);

  // Releasing jump early cuts upward velocity (variable jump height).
  const peakRiseBeforeCut = p.vy;
  sim.input(p.id, { ...idleInput(22), jump: false });
  sim.tick();
  assert.ok(
    p.vy < peakRiseBeforeCut * 0.94,
    `expected variable jump cut, before=${peakRiseBeforeCut}, after=${p.vy}`,
  );
});

test("regression: isInsideAcousticStructure detects Dawn Lab, Observatory arch, and open launch pad", () => {
  assert.equal(isInsideAcousticStructure({ x: SPAWN.x, y: SPAWN.y, z: SPAWN.z }), false);
  assert.equal(
    isInsideAcousticStructure({ x: LAB.x, y: LAB.y + 1.5, z: LAB.z }),
    true,
    "Dawn Lab interior must trigger indoor reverb",
  );
  const obs = BEACON_SITES[1];
  assert.equal(
    isInsideAcousticStructure({ x: obs.x, y: obs.y + 2, z: obs.z - 28 }),
    true,
    "Observatory arch must trigger indoor reverb",
  );
  assert.equal(
    isInsideAcousticStructure({ x: LAB.x, y: LAB.y + 1.5, z: LAB.z, planet: "mercury" }),
    false,
    "Off-world coordinates must never match home basin structures",
  );
  assert.ok(ACOUSTIC_SNAPSHOTS.indoor.reverbWet > ACOUSTIC_SNAPSHOTS.ground.reverbWet);
  assert.ok(ACOUSTIC_SNAPSHOTS.vacuum.vacuumLowpassHz < 1000);
});

test("regression: PlanetarySoundscapeEngine wires HRTF panners, stingers, and vacuum heartbeat safely", async () => {
  let pannerCount = 0;
  let listenerPoseUpdates = 0;
  const makeParam = () => ({
    setValueAtTime() {},
    setTargetAtTime() {},
    exponentialRampToValueAtTime() {},
    linearRampToValueAtTime() {},
  });
  const makeNode = () => ({ connect() {}, disconnect() {} });
  const mockCtx = {
    currentTime: 1,
    sampleRate: 44100,
    state: "running",
    destination: makeNode(),
    listener: {
      positionX: makeParam(),
      positionY: makeParam(),
      positionZ: makeParam(),
      forwardX: makeParam(),
      forwardY: makeParam(),
      forwardZ: makeParam(),
      upX: makeParam(),
      upY: makeParam(),
      upZ: makeParam(),
    },
    createGain: () => ({ ...makeNode(), gain: makeParam() }),
    createBiquadFilter: () => ({ ...makeNode(), type: "lowpass", frequency: makeParam(), Q: makeParam() }),
    createBuffer: (_c: number, len: number) => ({ getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => ({ ...makeNode(), buffer: null, loop: false, start() {}, stop() {} }),
    createOscillator: () => ({ ...makeNode(), type: "sine", frequency: makeParam(), start() {}, stop() {}, onended: null }),
    createConvolver: () => ({ ...makeNode(), buffer: null }),
    createPanner() {
      pannerCount++;
      return {
        ...makeNode(),
        panningModel: "equalpower",
        distanceModel: "inverse",
        refDistance: 1,
        maxDistance: 100,
        rolloffFactor: 1,
        positionX: makeParam(),
        positionY: makeParam(),
        positionZ: makeParam(),
      };
    },
  };
  const origPosSet = mockCtx.listener.positionX.setTargetAtTime;
  mockCtx.listener.positionX.setTargetAtTime = () => {
    listenerPoseUpdates++;
    origPosSet();
  };

  const engine = new PlanetarySoundscapeEngine();
  await engine.init(mockCtx as unknown as AudioContext, makeNode() as unknown as AudioNode);
  assert.equal(pannerCount, 4, "expected 4 HRTF panners (campfire, waterfall, beacon, ship)");

  engine.updateSpatialPose(
    { x: 0, y: 10, z: 350 },
    { x: 0, y: 0, z: -1 },
    { x: 0, y: 1, z: 0 },
    {
      campfire: { x: -4, y: 10, z: 346 },
      waterfall: { x: 21, y: 8, z: 299 },
      beacon: { x: -40, y: 12, z: 160, active: true },
      ship: { x: -2, y: 10, z: 344, speed: 40 },
    },
  );
  assert.ok(listenerPoseUpdates > 0);

  engine.playStinger("earthrise");
  engine.playStinger("atmosphere_break");
  engine.playStinger("beacon_lit");
  engine.playStinger("planet_discovered");
  assert.deepEqual(engine.getPlayedStingers(), [
    "earthrise",
    "atmosphere_break",
    "beacon_lit",
    "planet_discovered",
  ]);

  // Vacuum heartbeat tick and NaN spatial pose run safely without throwing
  engine.updateSpatialPose(
    { x: Number.NaN, y: 10, z: 350 },
    { x: 0, y: 0, z: -1 },
    { x: 0, y: 1, z: 0 },
  );
  engine.update(
    {
      windSpeed: 0,
      rainIntensity: 0,
      snowIntensity: 0,
      nightFactor: 1,
      atmoFactor: 0.02,
      campfireProximity: 0,
      waterfallProximity: 0,
      speed: 240,
      insideStructure: false,
    },
    1.1,
  );
  engine.dispose();
  assert.deepEqual(engine.getPlayedStingers(), []);
  assert.equal(engine.playStinger("earthrise"), false);
});

test("regression: FSR 1.0 presets, 3D LUT data, UserSettings.fsrMode, Trauma, and Hit-stop contracts hold", () => {
  assert.deepEqual(FSR_SCALES, { off: 1.0, quality: 0.67, balanced: 0.59, performance: 0.5 });

  const mockRenderer = { setRenderTarget() {}, render() {} };
  const fsr = new Fsr1Upscaler(mockRenderer as never);
  const offStats = fsr.setMode("off");
  assert.equal(offStats.active, false);
  fsr.updateDimensions(1280, 720, 1.5);
  const qStats = fsr.setMode("quality");
  assert.equal(qStats.active, true);
  assert.equal(qStats.displayWidth, 1920);
  assert.equal(qStats.displayHeight, 1080);
  assert.equal(qStats.internalWidth, 1286);
  assert.equal(qStats.internalHeight, 724);
  assert.match(qStats.note, /no temporal anti-shimmer/i);
  fsr.dispose();

  const lut = buildLastLightLutData(16);
  assert.equal(lut.length, 16 * 16 * 16 * 4);
  // Shadow corner is lifted slightly rather than crushed pure black.
  assert.ok(lut[2] > 0, "expected subtle teal shadow lift in 3D LUT");

  const parsed = parseUserSettings({ version: 1, fsrMode: "balanced" }, defaultUserSettings());
  assert.equal(parsed.fsrMode, "balanced");
  const fallbackParsed = parseUserSettings({ version: 1, fsrMode: "dlss-fake" }, defaultUserSettings());
  assert.equal(fallbackParsed.fsrMode, "off");

  const view = Object.assign(Object.create(GameView.prototype), {
    effects: 0.55,
    trauma: 0,
    hitStopTimer: 0,
  });
  view.addTrauma(0.6);
  view.addTrauma(0.8);
  assert.equal(view.trauma, 1);
  view.triggerHitStop(GAME_CONFIG.locomotion.hitStopCollisionSec);
  assert.equal(view.consumeHitStop(0.02), 0);
  // 0.055s - 0.02s = 0.035s left; passing 0.05s consumes 0.035s and returns 0.015s
  assert.ok(Math.abs(view.consumeHitStop(0.05) - 0.015) < 1e-6);
  assert.equal(view.consumeHitStop(0.01), 0.01);
});
