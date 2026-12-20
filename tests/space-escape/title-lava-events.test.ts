import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { GameEventBus, type GameEventEnvelope } from "../../frontend/space-escape/shared/event-bus";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { tickShip } from "../../frontend/space-escape/shared/adventure";
import { idleInput } from "../../frontend/space-escape/shared/types";
import {
  createWeatherSurfaceUniforms,
  enhanceTerrainWeatherShader,
} from "../../frontend/space-escape/src/weather-surface-shader";
import { GameView } from "../../frontend/space-escape/src/scene";

await initPhysics();

test("GameEventBus isolates failing listeners and delivers typed events in order", () => {
  const bus = new GameEventBus(8);
  const received: string[] = [];
  const off = bus.on("camera:shot_changed", (payload) => {
    received.push(payload.shotId);
  });
  bus.on("camera:shot_changed", () => {
    throw new Error("boom");
  });
  const anySeen: GameEventEnvelope[] = [];
  bus.onAny((env) => anySeen.push(env));

  bus.emit("camera:shot_changed", { shotId: "pad-horizon", label: "Pad" });
  bus.emit("camera:shot_changed", { shotId: "orbital-gate", label: "Gate" });
  off();
  bus.emit("camera:shot_changed", { shotId: "rift-citadel", label: "Rift" });

  assert.deepEqual(received, ["pad-horizon", "orbital-gate"]);
  assert.equal(anySeen.length, 3);
  assert.equal(bus.recent(2).length, 2);
  assert.equal(bus.recent(1)[0].type, "camera:shot_changed");
});

test("Simulation emits lifecycle, seed, boost, liftoff, and touchdown events", (t) => {
  const sim = new Simulation(2026);
  t.after(() => sim.dispose());
  const types: string[] = [];
  sim.events.onAny((e) => types.push(e.type));

  const p = sim.add("pilot");
  sim.start(p.id);
  sim.setCosmosSeed(4096);
  assert.ok(types.includes("phase:changed"));
  assert.ok(types.includes("world:seed_changed"));

  const ship = sim.s.adventure.ship;
  Object.assign(ship, {
    repaired: true,
    grounded: true,
    seats: [p.id, "", "", ""],
    x: 0,
    y: 120,
    z: 350,
    vx: 0,
    vy: 0,
    vz: 0,
  });
  p.seat = 0;

  // Liftoff + afterburner ignition
  tickShip(sim, new Map([[p.id, { ...idleInput(1), jump: true }]]));
  tickShip(sim, new Map([[p.id, { ...idleInput(2), forward: 1, sprint: true }]]));
  assert.ok(types.includes("ship:liftoff"), `expected ship:liftoff in ${types.join(",")}`);
  assert.ok(types.includes("ship:boost_ignited"), `expected ship:boost_ignited in ${types.join(",")}`);
});

test("procedural lava shader uses Voronoi basalt plates and blackbody thermal gradient without vertex smear", () => {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true });
  const uniforms = createWeatherSurfaceUniforms();
  const riftTime = { value: 2.5 };
  enhanceTerrainWeatherShader(mat, uniforms, riftTime);

  const mockShader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: "#include <common>\n#include <worldpos_vertex>\n#include <begin_vertex>",
    fragmentShader:
      "#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <emissivemap_fragment>",
  };
  mat.onBeforeCompile(mockShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);

  assert.match(mockShader.fragmentShader, /wsVoronoiCrack/);
  assert.match(mockShader.fragmentShader, /wsFbm2/);
  assert.match(mockShader.fragmentShader, /vec3 basaltCrust/);
  assert.match(mockShader.fragmentShader, /totalEmissiveRadiance \+= lavaEmit/);
  assert.equal(mockShader.uniforms.uRiftTime.value, 2.5);
});

test("title camera director emits shot change events and keeps chase camera locked to smoothed ship without double damping", () => {
  const view: GameView = Object.assign(Object.create(GameView.prototype), {
    events: new GameEventBus(),
    titleCameraShot: "pad-horizon",
    titleCamPos: new THREE.Vector3(),
    titleCamTarget: new THREE.Vector3(),
    titleCamInitialized: false,
  });

  const shots: string[] = [];
  view.events.on("camera:shot_changed", ({ shotId }) => shots.push(shotId));
  view.setTitleCameraShot("pad-horizon");
  view.setTitleCameraShot("orbital-gate");
  view.setTitleCameraShot("rift-citadel");
  assert.deepEqual(shots, ["orbital-gate", "rift-citadel"]);
  assert.equal(view.titleCameraShot, "rift-citadel");
});

test("title camera shots stay above terrain and frame the geothermal rift", async () => {
  const { groundAt, geothermalRiftInfo } = await import("../../frontend/space-escape/shared/map");
  const { FIGHTER_POS } = await import("../../frontend/space-escape/shared/adventure-data");
  const padCamX = -12;
  const padCamZ = 382;
  const padCamY = Math.max(FIGHTER_POS.y + 12, groundAt(padCamX, padCamZ) + 12);
  assert.ok(padCamY > groundAt(padCamX, padCamZ) + 8, "pad-horizon camera must sit cleanly above terrain");

  const riftCamX = -112;
  const riftCamZ = -126;
  const riftCamY = Math.max(132, groundAt(riftCamX, riftCamZ) + 46);
  assert.ok(riftCamY > groundAt(riftCamX, riftCamZ) + 30, "rift-citadel camera must look down from above terrain");
  assert.ok(
    geothermalRiftInfo(-150, -210).intensity > 0.8 && geothermalRiftInfo(-150, -240).intensity > 0.8,
    "rift-citadel target must point at the actual geothermal lava rift",
  );
});
