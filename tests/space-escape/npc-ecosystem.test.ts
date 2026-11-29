import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { evaluateWorldGrowth } from "../../frontend/space-escape/shared/cosmos-genesis";
import {
  EcosystemController,
  evaluatePlanetHabitability,
} from "../../frontend/space-escape/shared/npc-ecosystem";
import { resolveNpcGenome } from "../../frontend/space-escape/shared/npc-genome";
import {
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import {
  HOME_GLOBE_ID,
  HOME_PLANET_SPHERE,
  homeSphereRadiusAt,
} from "../../frontend/space-escape/shared/home-planet";
import { SPAWN, groundAt } from "../../frontend/space-escape/shared/map";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { RoomSession } from "../../frontend/space-escape/shared/room-session";
import { NpcRenderer } from "../../frontend/space-escape/src/npc-renderer";

await initPhysics();

test("evaluateWorldGrowth and EcosystemController scale deterministically over time", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  const g0 = evaluateWorldGrowth(0, 2026);
  const g1 = evaluateWorldGrowth(90, 2026);
  const g2 = evaluateWorldGrowth(600, 2026);
  assert.ok(g0.growth === 0 && g1.growth > 0.3 && g2.growth > 0.95);
  assert.ok(g2.biosphereVitality > g1.biosphereVitality && g1.biosphereVitality > g0.biosphereVitality);

  const simA = new Simulation(4096);
  const simB = new Simulation(4096);
  t.after(() => {
    simA.dispose();
    simB.dispose();
  });
  simA.add("p1", "Alice");
  simB.add("p1", "Alice");
  simA.start("p1");
  simB.start("p1");

  const initialCount = simA.snapshot().npcs.length;
  assert.ok(initialCount >= 8, `expected pioneer ecosystem on home + planets, got ${initialCount}`);

  for (let i = 0; i < 60; i++) {
    simA.tick();
    simB.tick();
  }
  assert.deepEqual(
    simA.snapshot().npcs,
    simB.snapshot().npcs,
    "ecosystem ticks must be bit-for-bit deterministic for identical seeds and inputs",
  );

  // Advance virtual world time to verify dynamic ecological awakening ("万物生长")
  const controller = new EcosystemController(4096);
  const pioneerCount = controller.tick(1 / 30, 0, []).length;
  const flourishingCount = controller.tick(1 / 30, 420, []).length;
  assert.ok(
    flourishingCount > pioneerCount,
    `flourishing population (${flourishingCount}) must grow beyond pioneer count (${pioneerCount})`,
  );
});

test("home basin NPCs stay grounded on terrain, clear of spawn camp, and react to players", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const player = sim.add("p1", "Explorer");
  sim.start("p1");

  for (let i = 0; i < 45; i++) sim.tick();
  const homeNpcs = sim.snapshot().npcs.filter((n) => n.planet === null);
  assert.ok(homeNpcs.length >= 5, "expected at least 5 pioneer home basin NPCs");

  for (const npc of homeNpcs) {
    const terrainY = groundAt(npc.x, npc.z);
    assert.ok(
      Math.abs(npc.y - terrainY) < 1e-4,
      `${npc.id} must stay strictly grounded on terrain (y=${npc.y}, ground=${terrainY})`,
    );
    const spawnDist = Math.hypot(npc.x - SPAWN.x, npc.z - SPAWN.z);
    assert.ok(spawnDist >= 50, `${npc.id} must remain clear of spawn basecamp (dist=${spawnDist.toFixed(1)})`);
  }

  // Test player proximity reactions for each species
  const blerk = sim.s.npcs.find((n) => n.planet === null && n.species === "blerk")!;
  const alien1 = sim.s.npcs.find((n) => n.planet === null && n.species === "alien1")!;
  const alien2 = sim.s.npcs.find((n) => n.planet === null && n.species === "alien2")!;
  assert.ok(blerk && alien1 && alien2, "expected blerk, alien1, and alien2 on home basin");

  // Move player near blerk -> curious
  player.x = blerk.x + 12;
  player.z = blerk.z;
  player.y = groundAt(player.x, player.z) + 0.85;
  sim.physics.reset(player.id, player);
  for (let i = 0; i < 10; i++) sim.tick();
  assert.equal(sim.s.npcs.find((n) => n.id === blerk.id)?.state, "curious");

  // Move player close to alien1 -> flee
  player.x = alien1.x + 6;
  player.z = alien1.z;
  player.y = groundAt(player.x, player.z) + 0.85;
  sim.physics.reset(player.id, player);
  for (let i = 0; i < 10; i++) sim.tick();
  assert.equal(sim.s.npcs.find((n) => n.id === alien1.id)?.state, "flee");

  // Move player near alien2 -> alert
  player.x = alien2.x + 12;
  player.z = alien2.z;
  player.y = groundAt(player.x, player.z) + 0.85;
  sim.physics.reset(player.id, player);
  for (let i = 0; i < 10; i++) sim.tick();
  assert.equal(sim.s.npcs.find((n) => n.id === alien2.id)?.state, "alert");

  // High-altitude orbiting/flying player directly overhead must NOT startle ground fauna
  player.x = alien1.x;
  player.z = alien1.z;
  player.y = groundAt(player.x, player.z) + 450;
  sim.physics.reset(player.id, player);
  for (let i = 0; i < 5; i++) sim.tick();
  const alien1AfterFlyover = sim.s.npcs.find((n) => n.id === alien1.id)!;
  assert.notEqual(alien1AfterFlyover.state, "flee", "high-altitude flyover must not trigger ground flee");
  assert.notEqual(alien1AfterFlyover.state, "alert", "high-altitude flyover must not trigger ground alert");
});

test("exoplanet NPCs navigate along 3D displaced spherical crusts and reset cleanly on seed switch", (t) => {
  const sim = new Simulation(31415);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const player = sim.add("p1", "Pioneer");
  sim.start("p1");

  // Verify habitability physics filter excludes non-landable warpgates and prefers temperate biospheres
  assert.equal(evaluatePlanetHabitability(SOLAR_SYSTEM.warpgate).carryingCapacity, 0);
  const exoNpcsBefore = sim.snapshot().npcs.filter((n) => n.planet?.startsWith("exo_"));
  assert.ok(exoNpcsBefore.length >= 6, `expected living NPCs across procedural exoplanets, got ${exoNpcsBefore.length}`);

  // Place player on exo_1 so spherical NPCs step at full 30 Hz rate
  const targetNpc = exoNpcsBefore[0];
  const body = SOLAR_SYSTEM[targetNpc.planet!];
  const startPos = { x: targetNpc.x, y: targetNpc.y, z: targetNpc.z };
  player.planet = body.id;
  player.x = targetNpc.x + 60;
  player.y = targetNpc.y;
  player.z = targetNpc.z;

  for (let i = 0; i < 60; i++) sim.tick();

  const updated = sim.snapshot().npcs.find((n) => n.id === targetNpc.id)!;
  const movedDist = Math.hypot(updated.x - startPos.x, updated.y - startPos.y, updated.z - startPos.z);
  assert.ok(movedDist > 1.0, `spherical exoplanet NPC must roam autonomously, moved ${movedDist.toFixed(3)}m`);

  const dx = updated.x - body.position.x;
  const dy = updated.y - body.position.y;
  const dz = updated.z - body.position.z;
  const dist = Math.hypot(dx, dy, dz);
  const expectedR = celestialSurfaceRadiusAt(body, dx / dist, dy / dist, dz / dist);
  assert.ok(
    Math.abs(dist - expectedR) < 1e-4,
    `exoplanet NPC must remain locked to 3D displaced surface (dist=${dist}, expected=${expectedR})`,
  );

  // Switch cosmos seed and confirm ecosystem resets cleanly to new planets
  sim.setCosmosSeed(88888);
  const afterSwitch = sim.snapshot().npcs;
  assert.ok(afterSwitch.length >= 8);
  for (const npc of afterSwitch) {
    if (npc.planet === HOME_GLOBE_ID) {
      const hc = HOME_PLANET_SPHERE.center;
      const r = Math.hypot(npc.x - hc.x, npc.y - hc.y, npc.z - hc.z);
      assert.ok(
        Math.abs(r - homeSphereRadiusAt((npc.x - hc.x) / r, (npc.y - hc.y) / r, (npc.z - hc.z) / r)) < 1e-4,
      );
    } else if (npc.planet) {
      const b = SOLAR_SYSTEM[npc.planet];
      assert.ok(b, `NPC references unknown planet ${npc.planet} after seed switch`);
      const r = Math.hypot(npc.x - b.position.x, npc.y - b.position.y, npc.z - b.position.z);
      const nx = (npc.x - b.position.x) / r;
      const ny = (npc.y - b.position.y) / r;
      const nz = (npc.z - b.position.z) / r;
      assert.ok(Math.abs(r - celestialSurfaceRadiusAt(b, nx, ny, nz)) < 1e-4);
    }
  }
});

test("RoomSession synchronizes ecosystem NPCs across multiplayer clients", (t) => {
  const broadcasts: Array<{ type: string; data: unknown }> = [];
  const direct: Array<{ id: string; type: string; data: unknown }> = [];
  const session = new RoomSession(
    {
      send: (id, type, data) => direct.push({ id, type, data }),
      broadcast: (type, data) => broadcasts.push({ type, data }),
    },
    { seed: 2026, snapshotStride: 1 },
  );
  t.after(() => {
    session.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  session.join("c1", "Alice", true);
  session.join("c2", "Bob", true);
  session.handleMessage("c1", "start", undefined);
  session.stepTick();

  const lastBroadcast = broadcasts.filter((m) => m.type === "snapshot").at(-1);
  assert.ok(lastBroadcast, "expected broadcast snapshot after tick");
  const snap = lastBroadcast.data as { npcs?: unknown[] };
  assert.ok(Array.isArray(snap.npcs) && snap.npcs.length >= 8);
  const directC2 = direct.filter((m) => m.id === "c2" && m.type === "snapshot").at(-1);
  assert.ok(directC2 && Array.isArray((directC2.data as { npcs?: unknown[] }).npcs));
});

test("NpcRenderer mounts exclusively downloaded GLTF templates with zero primitive fallback meshes", () => {
  const scene = new THREE.Scene();
  const renderer = new NpcRenderer(scene);
  const sampleNpcs = [
    {
      id: "home_blerk_0",
      species: "blerk" as const,
      planet: null,
      x: 120,
      y: 10,
      z: 120,
      vx: 2,
      vy: 0,
      vz: 0,
      yaw: 0.5,
      energy: 0.9,
      maturity: 0.6,
      state: "wander" as const,
    },
    {
      id: "mars_alien2_0",
      species: "alien2" as const,
      planet: "mars",
      x: SOLAR_SYSTEM.mars.position.x + SOLAR_SYSTEM.mars.radius,
      y: SOLAR_SYSTEM.mars.position.y,
      z: SOLAR_SYSTEM.mars.position.z,
      vx: 0,
      vy: 1,
      vz: 0,
      yaw: 0,
      energy: 0.8,
      maturity: 1,
      state: "patrol" as const,
    },
  ];

  // Before assets load: containers exist, zero synthetic primitive meshes created
  const emptyAssets = new Map<string, THREE.Group>();
  renderer.update(sampleNpcs, emptyAssets, 1 / 30, 1);
  assert.equal(renderer.entries.size, 2);
  let meshCount = 0;
  renderer.group.traverse((n) => {
    if (n instanceof THREE.Mesh) meshCount++;
  });
  assert.equal(meshCount, 0, "NpcRenderer must never synthesize primitive placeholder meshes");

  // Once real GLTF templates hydrate, NpcRenderer clones them, computes feet-grounding lift,
  // strips hoverboards, scales by maturity, aligns spherical up, and disposes cloned skeletons on despawn
  const blerkTemplate = new THREE.Group();
  const blerkGeo = new THREE.BoxGeometry(1.2, 2.2, 1.2); // centered: min.y = -1.1
  const vCount = blerkGeo.getAttribute("position").count;
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) skinWeights[i * 4] = 1;
  blerkGeo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
  blerkGeo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));
  const blerkBone = new THREE.Bone();
  const blerkMesh = new THREE.SkinnedMesh(blerkGeo, new THREE.MeshStandardMaterial());
  blerkMesh.add(blerkBone);
  blerkMesh.bind(new THREE.Skeleton([blerkBone]));
  blerkTemplate.add(blerkMesh);
  const strayBoard = new THREE.Group();
  strayBoard.name = "blerk-hoverboard";
  blerkTemplate.add(strayBoard);

  const alien2Template = new THREE.Group();
  alien2Template.add(new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.6, 1.4), new THREE.MeshStandardMaterial()));

  const hydratedAssets = new Map<string, THREE.Group>([
    ["blerk", blerkTemplate],
    ["alien2", alien2Template],
  ]);
  renderer.update(sampleNpcs, hydratedAssets, 1 / 30, 2);

  const blerkEntry = renderer.entries.get("home_blerk_0")!;
  assert.equal(blerkEntry.hydrated, true);
  assert.equal(blerkEntry.root.getObjectByName("blerk-hoverboard"), undefined, "stray hoverboard must be stripped");
  assert.ok(
    blerkEntry.visual && blerkEntry.visual.position.y >= 1.1 - 1e-4,
    `centered GLTF (min.y=-1.1) must be lifted flush onto ground, got visual.position.y=${blerkEntry.visual?.position.y}`,
  );
  const blerkGenome = resolveNpcGenome(sampleNpcs[0], DEFAULT_COSMOS_SEED);
  const expectedScaleX = (0.45 + 0.55 * 0.6) * blerkGenome.scaleX;
  assert.ok(
    Math.abs(blerkEntry.root.scale.x - expectedScaleX) < 1e-6,
    `scale must reflect biological maturity * genome proportion (got ${blerkEntry.root.scale.x}, expected ${expectedScaleX})`,
  );

  // Track skeleton.dispose() invocation on despawn
  let skeletonsDisposed = 0;
  blerkEntry.root.traverse((node) => {
    if (node instanceof THREE.SkinnedMesh && node.skeleton) {
      const origDispose = node.skeleton.dispose.bind(node.skeleton);
      node.skeleton.dispose = () => {
        skeletonsDisposed++;
        origDispose();
      };
    }
  });

  // Mars NPC at (+R, 0, 0) must orient its local +Y up-vector radially along (+1, 0, 0)
  const marsEntry = renderer.entries.get("mars_alien2_0")!;
  const worldUp = new THREE.Vector3(0, 1, 0).applyQuaternion(marsEntry.root.quaternion);
  assert.ok(worldUp.x > 0.999, `spherical NPC local +Y must align radially (+X on equator), got ${worldUp.toArray()}`);
  assert.ok(
    marsEntry.visual && marsEntry.visual.position.y >= 1.3 - 1e-4,
    `spherical NPC (min.y=-1.3) must be lifted flush onto crust, got visual.position.y=${marsEntry.visual?.position.y}`,
  );

  // Despawn removes stale roots cleanly and frees cloned GPU skeletons
  renderer.update([], hydratedAssets, Number.NaN, 3);
  assert.equal(renderer.entries.size, 0);
  assert.equal(renderer.group.children.length, 0);
  assert.equal(skeletonsDisposed, 1, "cloned SkinnedMesh skeleton must be disposed on despawn");
  renderer.dispose();
});

test("standalone EcosystemController syncs SOLAR_SYSTEM to its own seed before spawning and stepping", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(9999);
  const controller = new EcosystemController(12345);
  const npcs = controller.tick(1 / 30, 10, []);
  const exo = npcs.find((n) => n.planet === "exo_1")!;
  assert.ok(exo, "expected exo_1 NPC");
  syncCosmosSeed(12345);
  const body = SOLAR_SYSTEM.exo_1;
  const r = Math.hypot(exo.x - body.position.x, exo.y - body.position.y, exo.z - body.position.z);
  const expected = celestialSurfaceRadiusAt(
    body,
    (exo.x - body.position.x) / r,
    (exo.y - body.position.y) / r,
    (exo.z - body.position.z) / r,
  );
  assert.ok(Math.abs(r - expected) < 1e-4, "standalone controller must spawn on its own seed's planets");
});
