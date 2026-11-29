import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  BASE_SOLAR_SYSTEM,
  DEFAULT_COSMOS_SEED,
  DEFAULT_PROCEDURAL_PLANET_COUNT,
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  generateSeededPlanets,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import {
  EXOPLANET_MAX_RELIEF_FRAC,
  EXOPLANET_MIN_RELIEF_FRAC,
  exoplanetRelief,
} from "../../frontend/space-escape/shared/cosmos-genesis";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE, homeSphereRadiusAt } from "../../frontend/space-escape/shared/home-planet";
import {
  findNearestPlanetPoi,
  generateHomeGlobePois,
  generatePlanetPois,
  getPlanetPois,
  planetDiscoveryStats,
  type PlanetPoiKind,
} from "../../frontend/space-escape/shared/planet-topology";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { resolveNpcGenome } from "../../frontend/space-escape/shared/npc-genome";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { buildProceduralPlanetMaterial } from "../../frontend/space-escape/src/celestial-visuals";
import { computeInteractionPrompt } from "../../frontend/space-escape/src/hud-controller";
import { PlanetPoiRenderer } from "../../frontend/space-escape/src/planet-poi-renderer";

await initPhysics();

test("expanded procedural cosmos generates 18 bodies covering all 9 biomes plus Roche-safe natural moons", () => {
  const core = Object.values(BASE_SOLAR_SYSTEM);
  const generated = generateSeededPlanets(2026, core);
  const bodies = Object.values(generated);
  assert.equal(bodies.length, DEFAULT_PROCEDURAL_PLANET_COUNT);
  assert.ok(bodies.length >= 16, `expected rich cosmos (>=16 procedural bodies), got ${bodies.length}`);

  const primaries = bodies.filter((b) => !b.isMoon);
  const moons = bodies.filter((b) => b.isMoon);
  assert.ok(primaries.length >= 12, `expected >=12 primary exoplanets, got ${primaries.length}`);
  assert.ok(moons.length >= 4, `expected >=4 natural moons, got ${moons.length}`);

  const biomes = new Set(primaries.map((b) => b.biome));
  for (const required of [
    "oceanic",
    "arid_canyon",
    "cryo_ice",
    "volcanic",
    "emerald_biosphere",
    "ringed_giant",
    "bioluminescent_jungle",
    "crystalline_tundra",
    "sulfuric_geyser",
  ] as const) {
    assert.ok(biomes.has(required), `missing biome ${required} in primary exoplanets`);
  }

  // Verify every moon orbits outside its parent body's Roche limit & footprint
  for (const moon of moons) {
    assert.ok(moon.parentBodyId && generated[moon.parentBodyId], `moon ${moon.id} must reference a valid parent`);
    const parent = generated[moon.parentBodyId!];
    const dist = Math.hypot(
      moon.position.x - parent.position.x,
      moon.position.y - parent.position.y,
      moon.position.z - parent.position.z,
    );
    assert.ok(
      dist > (parent.rocheOuterRadius ?? parent.radius * 2.4) + moon.atmosphereRadius,
      `moon ${moon.id} must orbit outside parent Roche limit`,
    );
  }

  // Verify all 3 new biomes produce bounded 3D relief and valid monotonic GLSL shaders
  for (const biome of ["bioluminescent_jungle", "crystalline_tundra", "sulfuric_geyser"] as const) {
    const sample = primaries.find((b) => b.biome === biome)!;
    const mat = buildProceduralPlanetMaterial(sample);
    assert.ok(mat.uniforms.biome.value >= 6, `shader must assign dedicated biome id for ${biome}`);
    // Ensure zero inverted smoothstep(a, b, ...) calls with literal a >= b (GLSL ES undefined behavior)
    for (const m of mat.fragmentShader.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g)) {
      const e0 = Number(m[1]);
      const e1 = Number(m[2]);
      assert.ok(e0 < e1, `GLSL smoothstep must have monotonic edges (e0 < e1), found smoothstep(${e0}, ${e1}, ...)`);
    }
    let minD = Infinity;
    let maxD = -Infinity;
    for (let i = 0; i < 24; i++) {
      const phi = -1.2 + (i / 23) * 2.4;
      const lam = i * 1.1;
      const d = exoplanetRelief(sample, Math.cos(phi) * Math.cos(lam), Math.sin(phi), Math.cos(phi) * Math.sin(lam));
      assert.ok(d >= sample.radius * EXOPLANET_MIN_RELIEF_FRAC - 1e-6);
      assert.ok(d <= sample.radius * EXOPLANET_MAX_RELIEF_FRAC + 1e-6);
      minD = Math.min(minD, d);
      maxD = Math.max(maxD, d);
    }
    assert.ok(maxD - minD > sample.radius * 0.03, `${biome} must exhibit real 3D spherical relief`);
  }
});

test("2D->3D spherical topology generates closed exploration loops flush on 3D planet and home_globe crusts", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(5150);
  const exo = SOLAR_SYSTEM.exo_1;
  const poisA = generatePlanetPois(exo, 5150);
  const poisB = generatePlanetPois(exo, 5150);
  const poisOtherSeed = generatePlanetPois(exo, 9999);

  assert.equal(poisA.length, 5);
  assert.deepEqual(poisA, poisB, "topology must be deterministic for identical seeds");
  assert.notDeepEqual(poisA, poisOtherSeed, "different seeds must vary exploration loop topology");

  // Closed loop check: following nextPoiId visits every POI and returns to poi_0
  const byId = new Map(poisA.map((p) => [p.id, p]));
  let cursor = poisA[0].id;
  const visited = new Set<string>();
  for (let step = 0; step < poisA.length; step++) {
    visited.add(cursor);
    cursor = byId.get(cursor)!.nextPoiId;
  }
  assert.equal(visited.size, poisA.length);
  assert.equal(cursor, poisA[0].id, "POI graph must form a closed navigable exploration loop");

  // First POI must sit within visible sightline of landingSite (~40-75m)
  const firstDist = Math.hypot(
    poisA[0].x - exo.landingSite.x,
    poisA[0].y - exo.landingSite.y,
    poisA[0].z - exo.landingSite.z,
  );
  assert.ok(firstDist <= 75, `first POI should sit near landing hub for instant orientation, got ${firstDist.toFixed(1)}m`);

  // Every POI must sit exactly on 3D displaced celestialSurfaceRadiusAt
  for (const poi of poisA) {
    const dx = poi.x - exo.position.x;
    const dy = poi.y - exo.position.y;
    const dz = poi.z - exo.position.z;
    const dist = Math.hypot(dx, dy, dz);
    const expectedR = celestialSurfaceRadiusAt(exo, poi.nx, poi.ny, poi.nz);
    assert.ok(Math.abs(dist - expectedR) < 1e-4, `POI ${poi.id} must sit flush on displaced 3D crust`);
  }

  // Home globe POIs must sit exactly on homeSphereRadiusAt
  const homePois = generateHomeGlobePois(5150);
  assert.equal(homePois.length, 6);
  const hc = HOME_PLANET_SPHERE.center;
  for (const poi of homePois) {
    const dist = Math.hypot(poi.x - hc.x, poi.y - hc.y, poi.z - hc.z);
    const expectedR = homeSphereRadiusAt(poi.nx, poi.ny, poi.nz);
    assert.ok(Math.abs(dist - expectedR) < 1e-4, `home_globe POI ${poi.id} must sit flush on home sphere relief`);
  }
});

test("pressing E scans planetary ecological POIs, updates discoveries, refills fuel, and clears exo discoveries on seed switch", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const p = sim.add("scout", "Scout");
  sim.start(p.id);

  const exo = SOLAR_SYSTEM.exo_1;
  const pois = getPlanetPois(exo.id, 2026);
  assert.ok(pois.length >= 3);
  const target = pois[0];

  // Place player on foot right next to the first ecological POI on exo_1
  p.planet = exo.id;
  p.seat = -1;
  p.fuel = 40;
  p.x = target.x + target.nx * 1.2;
  p.y = target.y + target.ny * 1.2;
  p.z = target.z + target.nz * 1.2;
  p.interactHeld = false;
  sim.physics.reset(p.id, p);

  const promptBefore = computeInteractionPrompt(sim.snapshot(), p);
  assert.ok(promptBefore.label.includes("扫描"), `expected scan prompt, got "${promptBefore.label}"`);
  assert.ok(findNearestPlanetPoi(p, exo.id, 2026, 16)?.poi.id === target.id);

  sim.input(p.id, { ...idleInput(p.ack + 1), interact: true });
  sim.tick();

  const snap = sim.snapshot();
  assert.ok(snap.discoveries.includes(target.id), "POI id must be recorded in snapshot.discoveries");
  assert.ok(p.fuel >= 55, `scanning ecological POI should grant fuel boost, got ${p.fuel}`);
  assert.deepEqual(planetDiscoveryStats(exo.id, 2026, snap.discoveries), { found: 1, total: pois.length });

  // If an unscanned procedural wildlife herd member stands next to this POI, prompt prioritizes the bio-scan;
  // once local wildlife taxa are cataloged too, standing by the POI displays its "已收录" state.
  const promptAfter = computeInteractionPrompt(snap, p);
  if (promptAfter.label.includes("扫描生物")) {
    for (const npc of snap.npcs) {
      if (npc.planet === exo.id) {
        const bioKey = `bio:${resolveNpcGenome(npc, 2026).taxonId}`;
        if (!sim.s.discoveries.includes(bioKey)) sim.s.discoveries.push(bioKey);
      }
    }
    const promptAllScanned = computeInteractionPrompt(sim.snapshot(), p);
    assert.ok(promptAllScanned.label.includes("已收录"), `expected discovered label, got "${promptAllScanned.label}"`);
  } else {
    assert.ok(promptAfter.label.includes("已收录"), `expected discovered label, got "${promptAfter.label}"`);
  }

  // Also record a home_globe discovery and confirm setCosmosSeed clears exo_* but preserves home_globe
  const homePoi = getPlanetPois(HOME_GLOBE_ID, 2026)[0];
  sim.s.discoveries.push(homePoi.id);
  sim.setCosmosSeed(7777);
  assert.equal(sim.s.discoveries.includes(target.id), false, "removed exoplanet discoveries must clear on seed change");
  assert.equal(sim.s.discoveries.includes(homePoi.id), true, "home_globe discoveries must survive seed change");
});

test("PlanetPoiRenderer mounts exclusively authored GLTF templates along exact spherical normals with zero primitives", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(2026);
  const scene = new THREE.Scene();
  const renderer = new PlanetPoiRenderer(scene);
  const exo = SOLAR_SYSTEM.exo_1;
  const pois = getPlanetPois(exo.id, 2026);
  const emptyTemplates = new Map<PlanetPoiKind, THREE.Object3D>();

  // Before templates load: containers mount, ZERO synthetic primitive meshes created
  renderer.update(exo.landingSite, exo.id, 2026, emptyTemplates, 1.0);
  assert.ok(renderer.mounted.size >= pois.length);
  let meshCount = 0;
  renderer.group.traverse((node) => {
    if (node instanceof THREE.Mesh) meshCount++;
  });
  assert.equal(meshCount, 0, "PlanetPoiRenderer must never synthesize primitive placeholder geometry");

  // Once real templates are provided (including bottom-pivoted, positive-min.y, and off-center geometry),
  // POIs hydrate, recenter horizontally, embed cleanly into crust, orient along (nx, ny, nz), and sync seeds automatically
  const templates = new Map<PlanetPoiKind, THREE.Object3D>();
  for (const kind of [
    "mineral_grove",
    "ancient_obelisk",
    "ruin_observatory",
    "energy_core",
    "survey_beacon",
  ] as const) {
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshStandardMaterial());
    // Shift mesh off-center (+3 on X) and positive min.y (+2 on Y -> min.y = 0, +4 -> min.y = +2)
    mesh.position.set(3, kind === "ancient_obelisk" ? 4 : 2, -2);
    g.add(mesh);
    templates.set(kind, g);
  }

  renderer.update(exo.landingSite, exo.id, 2026, templates, 2.0);
  const firstEntry = renderer.mounted.get(pois[0].id)!;
  assert.equal(firstEntry.hydrated, true);
  const worldUp = new THREE.Vector3(0, 1, 0).applyQuaternion(firstEntry.root.quaternion);
  const expectedNormal = new THREE.Vector3(pois[0].nx, pois[0].ny, pois[0].nz);
  assert.ok(worldUp.dot(expectedNormal) > 0.999, "mounted POI local +Y must align strictly with spherical normal");

  // Verify grounded bounding box in local root frame sits centered at (0, *, 0) and embedded/flush
  firstEntry.visual!.updateMatrixWorld(true);
  const localBox = new THREE.Box3().setFromObject(firstEntry.visual!);
  const localCenter = new THREE.Vector3();
  localBox.getCenter(localCenter);
  assert.ok(Math.abs(localCenter.x) < 1e-3 && Math.abs(localCenter.z) < 1e-3, "POI clone must be horizontally centered");
  if (pois[0].kind === "energy_core") {
    assert.ok(localBox.min.y >= 0.04, `energy_core must hover cleanly above crust, got min.y=${localBox.min.y}`);
  } else {
    assert.ok(localBox.min.y <= -0.1 && localBox.min.y >= -0.15, `ground POI must embed 12cm into crust, got min.y=${localBox.min.y}`);
  }

  // Calling update() with a NEW seed without external syncCosmosSeed must sync SOLAR_SYSTEM first and stream new POIs
  const newSeedBodies = generateSeededPlanets(9876, Object.values(BASE_SOLAR_SYSTEM));
  const newExo1 = newSeedBodies.exo_1;
  renderer.update(newExo1.landingSite, newExo1.id, 9876, templates, 2.5);
  assert.ok(renderer.mounted.has("exo_1:poi_0"), "PlanetPoiRenderer must sync new seed before proximity streaming");
  const syncedRoot = renderer.mounted.get("exo_1:poi_0")!.root;
  const distToNewExo = Math.hypot(
    syncedRoot.position.x - newExo1.position.x,
    syncedRoot.position.y - newExo1.position.y,
    syncedRoot.position.z - newExo1.position.z,
  );
  assert.ok(Math.abs(distToNewExo - newExo1.radius) < newExo1.radius * 0.1, "POI must mount on the new seed's exo_1");

  // Moving far away unmounts distant planet POIs cleanly
  renderer.update({ x: 999999, y: 999999, z: 999999 }, null, 9876, templates, 3.0);
  assert.equal(renderer.mounted.size, 0, "distant planet POIs must unmount cleanly to conserve draw calls");
  renderer.dispose();
});
