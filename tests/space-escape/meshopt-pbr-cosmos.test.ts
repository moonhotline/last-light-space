import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { authoredModel } from "./helpers/authored-model";
import {
  BASE_SOLAR_SYSTEM,
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  celestialCapture,
  generateSeededPlanets,
  getActiveCosmosSeed,
  normalizeCosmosSeed,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import { HOME_PLANET_SPHERE } from "../../frontend/space-escape/shared/home-planet";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { tickShip } from "../../frontend/space-escape/shared/adventure";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { optimizeModel } from "../../frontend/space-escape/src/adventure-view";
import {
  PBR_TEXTURE_PATHS,
  buildHorizonLimbMaterial,
  buildPlanetCloudMaterial,
  buildProceduralPlanetMaterial,
} from "../../frontend/space-escape/src/celestial-visuals";
import { InterplanetarySystem, normalizePlanetModel } from "../../frontend/space-escape/src/interplanetary";

await initPhysics();

const PUBLIC_ROOT = path.resolve(process.cwd(), "frontend/space-escape/public");

function hasMeshoptExtension(assetUrl: string): boolean {
  const fullPath = path.join(PUBLIC_ROOT, assetUrl.replace(/^\//, ""));
  const buf = fs.readFileSync(fullPath);
  if (fullPath.endsWith(".gltf")) {
    const json = JSON.parse(buf.toString("utf8"));
    return Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes("EXT_meshopt_compression");
  }
  // GLB binary container: 12-byte header, then JSON chunk (length uint32, type uint32)
  assert.equal(buf.subarray(0, 4).toString("ascii"), "glTF", `${assetUrl} must have glTF magic`);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  return Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes("EXT_meshopt_compression");
}

test("meshoptimizer compressed GLB and GLTF assets declare EXT_meshopt_compression and decode intact", async () => {
  const checkedModels = [
    "/assets/explorer-v4.glb",
    "/assets/portal-gun.glb",
    "/assets/models/fighter/scene.gltf",
    "/assets/models/intergalactic/scene.gltf",
    "/assets/models/stylized_planet/scene.gltf",
    "/assets/models/earth/scene.gltf",
  ];
  for (const url of checkedModels) {
    assert.equal(hasMeshoptExtension(url), true, `${url} must carry EXT_meshopt_compression`);
  }

  const avatarStats = fs.statSync(path.join(PUBLIC_ROOT, "assets/explorer-v4.glb"));
  assert.ok(avatarStats.size < 2.5 * 1024 * 1024, `explorer-v4.glb should stay compact (<2.5MB), got ${avatarStats.size}`);

  const avatar = await authoredModel("/assets/explorer-v4.glb");
  let avatarMeshes = 0;
  let avatarBones = 0;
  let avatarVertices = 0;
  avatar.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      avatarMeshes++;
      avatarVertices += mesh.geometry.attributes.position?.count ?? 0;
    }
    if ((obj as THREE.Bone).isBone) avatarBones++;
  });
  assert.ok(avatarMeshes >= 1, "explorer-v4.glb must decode meshes");
  assert.ok(avatarVertices > 1000, "explorer-v4.glb must preserve vertex geometry");
  assert.equal(avatarBones, 49, "explorer-v4.glb must preserve full 49-bone rig");
  assert.equal(avatar.animations.length, 4, "explorer-v4.glb must preserve all 4 animation clips");

  const fighter = await authoredModel("/assets/models/fighter/scene.gltf");
  let fighterVertices = 0;
  fighter.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      fighterVertices += mesh.geometry.attributes.position?.count ?? 0;
    }
  });
  assert.ok(fighterVertices > 2000, "fighter GLTF must decode geometry after meshopt compression");
});

test("all baked PBR texture maps exist with valid JPEG payloads and orbital shaders expose required uniforms", () => {
  const texturePaths = Object.values(PBR_TEXTURE_PATHS);
  assert.equal(texturePaths.length, 11, "expected 11 baked PBR texture maps");
  for (const relUrl of texturePaths) {
    const filePath = path.join(PUBLIC_ROOT, relUrl.replace(/^\//, ""));
    assert.equal(fs.existsSync(filePath), true, `missing baked PBR texture ${relUrl}`);
    const bytes = fs.readFileSync(filePath);
    assert.ok(bytes.length > 10_000, `${relUrl} must contain real baked image data (${bytes.length} bytes)`);
    assert.equal(bytes[0], 0xff, `${relUrl} must have JPEG SOI byte 0`);
    assert.equal(bytes[1], 0xd8, `${relUrl} must have JPEG SOI byte 1`);
  }

  const limb = buildHorizonLimbMaterial(0x4be3ff, 0.9);
  assert.equal(limb.side, THREE.FrontSide);
  assert.equal(limb.blending, THREE.AdditiveBlending);
  assert.equal(limb.uniforms.intensity.value, 0.9);

  const cloud = buildPlanetCloudMaterial({ opacity: 0.72, polarClear: true });
  assert.equal(cloud.transparent, true);
  assert.equal(cloud.uniforms.opacity.value, 0.72);
  assert.equal(cloud.uniforms.polarClear.value, 1.0);

  const sampleExo = Object.values(generateSeededPlanets(4242, Object.values(BASE_SOLAR_SYSTEM), 1))[0]!;
  const procMat = buildProceduralPlanetMaterial(sampleExo);
  assert.ok(typeof procMat.uniforms.biome.value === "number");
  assert.ok(Number.isFinite(procMat.uniforms.seed.value));
});

test("seeded procedural cosmos is deterministic, biome-complete, clear of all bodies, and syncs live visuals + landing", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));

  const core = Object.values(BASE_SOLAR_SYSTEM);
  const runA = generateSeededPlanets(4242, core, 8);
  const runB = generateSeededPlanets(4242, core, 8);
  const runC = generateSeededPlanets(9001, core, 8);

  assert.deepEqual(runA, runB, "identical seeds must generate identical exoplanets");
  assert.notDeepEqual(runA, runC, "different seeds must generate distinct exoplanet catalogs");

  const planetsA = Object.values(runA);
  assert.equal(planetsA.length, 8);
  const biomes = new Set(planetsA.map((p) => p.biome));
  assert.ok(biomes.size >= 6, `8 seeded planets must cover at least 6 procedural biome archetypes, got ${biomes.size}`);

  // Clearance against HOME_PLANET_SPHERE, every core body, and every sibling exoplanet
  const allBodies = [...core, ...planetsA];
  for (const exo of planetsA) {
    const exoFootprint = exo.hasRings
      ? Math.max(exo.atmosphereRadius, exo.ringOuterRadius ?? exo.atmosphereRadius)
      : exo.atmosphereRadius;
    const homeDist = Math.hypot(
      exo.position.x - HOME_PLANET_SPHERE.center.x,
      exo.position.y - HOME_PLANET_SPHERE.center.y,
      exo.position.z - HOME_PLANET_SPHERE.center.z,
    );
    assert.ok(
      homeDist >= HOME_PLANET_SPHERE.atmosphereRadius + exoFootprint + 2400,
      `${exo.id} must clear HOME_PLANET_SPHERE`,
    );
    for (const other of allBodies) {
      if (other.id === exo.id) continue;
      const otherFootprint = other.hasRings
        ? Math.max(other.atmosphereRadius, other.ringOuterRadius ?? other.atmosphereRadius)
        : other.atmosphereRadius;
      const dist = Math.hypot(
        exo.position.x - other.position.x,
        exo.position.y - other.position.y,
        exo.position.z - other.position.z,
      );
      assert.ok(
        dist >= otherFootprint + exoFootprint + 1650,
        `${exo.id} must clear ${other.id} (dist=${dist.toFixed(1)})`,
      );
    }
  }

  // InterplanetarySystem dynamically rebuilds procedural meshes on seed change while keeping core bodies
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const system = new InterplanetarySystem(scene, camera);
  system.syncCosmosSeed(4242);
  assert.equal(getActiveCosmosSeed(), 4242);
  const firstExoPos = system.planets.get("exo_1")!.group.position.clone();
  const coreKeys = Object.keys(BASE_SOLAR_SYSTEM);
  for (const id of coreKeys) {
    assert.ok(system.planets.has(id), `core body ${id} must remain mounted`);
  }

  system.syncCosmosSeed(7777);
  assert.equal(getActiveCosmosSeed(), 7777);
  const secondExoPos = system.planets.get("exo_1")!.group.position.clone();
  assert.ok(firstExoPos.distanceTo(secondExoPos) > 100, "changing cosmos seed must reposition procedural exoplanets");

  // Full simulation gravity capture and landing on a seeded procedural exoplanet under seed 7777
  const sim = new Simulation(7777);
  t.after(() => sim.dispose());
  const pilot = sim.add("explorer");
  sim.start(pilot.id);
  const target = SOLAR_SYSTEM.exo_3;
  assert.ok(target?.procedural, "exo_3 must exist in live SOLAR_SYSTEM");
  const ship = sim.s.adventure.ship;
  Object.assign(ship, {
    x: target.position.x,
    y: target.position.y + target.radius + 3,
    z: target.position.z,
    vx: 0,
    vy: -2,
    vz: 0,
    repaired: true,
    grounded: false,
  });
  ship.seats[0] = pilot.id;
  pilot.seat = 0;
  const inputs = new Map([[pilot.id, idleInput()]]);
  for (let tick = 0; tick < 180; tick++) tickShip(sim, inputs);
  assert.equal(ship.grounded, true, "ship must land cleanly on seeded procedural exoplanet");
  assert.equal(celestialCapture(ship)?.body.id, target.id);
  assert.equal(pilot.planet, target.id);
});

test("quantized meshopt assets survive optimizeModel and normalizePlanetModel without Uint16 truncation", async () => {
  // 1. Real quantized stylized_planet GLTF reprojected by normalizePlanetModel
  const stylized = await authoredModel("/assets/models/stylized_planet/scene.gltf");
  const normalized = normalizePlanetModel(stylized.scene, 360);
  normalized.updateMatrixWorld(true);
  let checkedPlanetVerts = 0;
  const v = new THREE.Vector3();
  normalized.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    if (!mats.some((m) => m.name === "Planet")) return;
    const pos = obj.geometry.getAttribute("position");
    assert.ok(pos.array instanceof Float32Array, "normalizePlanetModel must promote quantized positions to Float32Array");
    for (let i = 0; i < Math.min(pos.count, 500); i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
      assert.ok(Math.abs(v.length() - 360) < 0.25, `reprojected radius must stay ~360m, got ${v.length()}`);
      checkedPlanetVerts++;
    }
  });
  assert.ok(checkedPlanetVerts > 100, "expected Planet mesh vertices to be validated");

  // 2. Synthetic sibling meshes with Uint16 quantized positions + negative translation merged via optimizeModel
  const root = new THREE.Group();
  const sharedMat = new THREE.MeshStandardMaterial({ color: 0x8899aa });
  for (const offset of [-12.5, 4.25]) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Uint16Array([0, 0, 0, 100, 0, 0, 0, 100, 0]), 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(new Int8Array([0, 0, 127, 0, 0, 127, 0, 0, 127]), 3, true));
    const mesh = new THREE.Mesh(geo, sharedMat);
    mesh.scale.setScalar(0.01);
    mesh.position.set(offset, -3.5, 0);
    root.add(mesh);
  }
  optimizeModel(root);
  assert.equal(root.children.length, 1, "sibling static meshes with shared material should merge");
  const merged = root.children[0] as THREE.Mesh;
  const mergedPos = merged.geometry.getAttribute("position");
  assert.ok(mergedPos.array instanceof Float32Array, "optimizeModel must promote quantized positions to Float32Array");
  assert.ok(Math.abs(mergedPos.getX(0) - (-12.5)) < 1e-4, "negative translated vertex must not wrap around Uint16");
  assert.ok(Math.abs(mergedPos.getY(0) - (-3.5)) < 1e-4, "fractional negative Y must not truncate");
  assert.ok(Math.abs(mergedPos.getX(3) - 4.25) < 1e-4, "second sibling vertex must retain exact fractional X");
  merged.geometry.dispose();
  sharedMat.dispose();
});

test("cosmos seed switching disposes procedural ring textures, safely recalls stranded explorers, and isolates multi-room actions", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));

  // 1. Seed normalization handles 0 and uint32 overflow identically across simulation and catalog
  assert.equal(normalizeCosmosSeed(0), DEFAULT_COSMOS_SEED);
  assert.equal(normalizeCosmosSeed(4294967296), DEFAULT_COSMOS_SEED);
  assert.equal(normalizeCosmosSeed(7777.9), 7777);

  // 2. InterplanetarySystem disposes owned DataTextures on procedural rings when switching seeds
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const system = new InterplanetarySystem(scene, camera);
  system.syncCosmosSeed(2026);
  const trackedRingTextures = new Set<THREE.Texture>();
  let disposedCount = 0;
  for (const entry of system.planets.values()) {
    if (!entry.body.procedural) continue;
    entry.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        const tex = (m as unknown as { map?: unknown }).map;
        if (tex instanceof THREE.Texture && !trackedRingTextures.has(tex)) {
          trackedRingTextures.add(tex);
          const origDispose = tex.dispose.bind(tex);
          tex.dispose = () => {
            disposedCount++;
            origDispose();
          };
        }
      }
    });
  }
  assert.ok(trackedRingTextures.size >= 1, "seed 2026 must mount at least one ringed procedural exoplanet texture");
  system.syncCosmosSeed(9001);
  assert.equal(disposedCount, trackedRingTextures.size, "switching cosmos seed must dispose all owned procedural textures");

  // 3. Live setCosmosSeed recalls standing player, relocates ship, and clears procedural portals
  const simA = new Simulation(2026);
  const simB = new Simulation(9001);
  t.after(() => {
    simA.dispose();
    simB.dispose();
  });

  // Multi-room action isolation: simA action("ollie") must sync back to simA's seed (2026) even after simB ran (9001)
  const pilotA = simA.add("pilotA");
  simA.start(pilotA.id);
  syncCosmosSeed(2026);
  const exoA = SOLAR_SYSTEM.exo_1;
  pilotA.planet = exoA.id;
  pilotA.skate = true;
  pilotA.x = exoA.position.x;
  pilotA.y = exoA.position.y + exoA.radius + 1;
  pilotA.z = exoA.position.z;
  syncCosmosSeed(9001); // Simulate another room ticking with a different seed
  simA.action(pilotA.id, "ollie");
  assert.equal(getActiveCosmosSeed(), 2026, "Simulation.action must restore its own room's cosmos seed");
  assert.ok(pilotA.vy > 10, "ollie impulse must apply along simA's exo_1 radial up vector");

  // Live seed switch while player & ship & portal are on exo_1
  const shipA = simA.s.adventure.ship;
  Object.assign(shipA, {
    x: exoA.position.x,
    y: exoA.position.y + exoA.radius + 0.2,
    z: exoA.position.z,
    grounded: true,
    repaired: true,
  });
  simA.s.portals = {
    blue: {
      planet: exoA.id,
      center: { x: exoA.position.x, y: exoA.position.y + exoA.radius, z: exoA.position.z },
      normal: { x: 0, y: 1, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      right: { x: 1, y: 0, z: 0 },
      halfWidth: 1.5,
      halfHeight: 2.2,
    },
  };
  const nextClean = simA.setCosmosSeed(4242);
  assert.equal(nextClean, 4242);
  assert.equal(simA.s.seed, 4242);
  assert.equal(pilotA.planet, null, "standing player on replaced procedural planet must be recalled safely");
  assert.equal(shipA.grounded, false, "ship resting on replaced procedural planet must be relocated to safe orbit");
  assert.equal(simA.s.portals.blue, undefined, "portals anchored on replaced procedural planet must be cleared");
});
