import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE } from "../../frontend/space-escape/shared/home-planet";
import { resolveNpcGenome, synthesizeNpcGenome } from "../../frontend/space-escape/shared/npc-genome";
import { getPlanetPois } from "../../frontend/space-escape/shared/planet-topology";
import { BEACON_SITES, groundAt } from "../../frontend/space-escape/shared/map";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { computeInteractionPrompt } from "../../frontend/space-escape/src/hud-controller";
import { NpcRenderer } from "../../frontend/space-escape/src/npc-renderer";

await initPhysics();

test("synthesizeNpcGenome adapts morphology to surface gravity, pigments/emissive to biome/seed, and keeps explorer astronauts out of predator/grazer niches", () => {
  const lowG = synthesizeNpcGenome({
    seed: 2026,
    planetId: "exo_1",
    species: "alien1",
    disposition: "skittish",
    biome: "bioluminescent_jungle",
    gravity: 2.8,
    temperatureK: 285,
  });
  const highG = synthesizeNpcGenome({
    seed: 2026,
    planetId: "exo_1",
    species: "alien1",
    disposition: "skittish",
    biome: "ringed_giant",
    gravity: 17.5,
    temperatureK: 165,
  });
  const diffSeed = synthesizeNpcGenome({
    seed: 9999,
    planetId: "exo_1",
    species: "alien1",
    disposition: "skittish",
    biome: "bioluminescent_jungle",
    gravity: 2.8,
    temperatureK: 285,
  });
  const humanExplorer = synthesizeNpcGenome({
    seed: 2026,
    planetId: "exo_1",
    species: "explorer",
    disposition: "hostile",
    biome: "emerald_biosphere",
    gravity: 7.5,
    temperatureK: 280,
  });

  assert.equal(lowG.niche, "grazer");
  assert.notEqual(humanExplorer.niche, "predator", "human explorer must never become a carnivorous predator");
  assert.notEqual(humanExplorer.niche, "grazer", "human explorer must never become a herbivorous grazer");
  assert.ok(lowG.scaleY > highG.scaleY, `low-g creature (${lowG.scaleY}) must be taller than high-g (${highG.scaleY})`);
  assert.ok(highG.scaleX > lowG.scaleX, `high-g creature (${highG.scaleX}) must be stockier than low-g (${lowG.scaleX})`);
  assert.ok(lowG.emissiveIntensity >= 0.35, "bioluminescent jungle species must exhibit strong emissive glow");
  assert.ok(lowG.adaptationNote.includes("低重力"));
  assert.ok(highG.adaptationNote.includes("高重力"));
  assert.notEqual(lowG.tintHex, diffSeed.tintHex, "different cosmos seeds must vary exoplanet species pigment");
});

test("exoplanet herds keep compact snapshots, assign alien fauna to food-web roles, cluster near POIs, and chase/flee even with observer at 28m", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const p = sim.add("bio", "Biologist");
  sim.start(p.id);

  // Compact snapshot invariant: NPCs carry tiny `niche` instead of bloated full genome JSON
  const snap = sim.snapshot();
  for (const npc of snap.npcs) {
    assert.equal("genome" in npc, false, "Snapshot.npcs must stay compact (resolve genome via resolveNpcGenome)");
    assert.ok(npc.niche, `${npc.id} must carry compact ecological niche`);
    if (npc.species === "explorer") {
      assert.ok(
        npc.niche !== "predator" && npc.niche !== "grazer",
        `human explorer ${npc.id} must never spawn as predator/grazer`,
      );
    }
  }

  // Home globe NPCs must stay strictly south of the north-polar collar seam (ny <= 0.34)
  const hc = HOME_PLANET_SPHERE.center;
  for (const npc of snap.npcs.filter((n) => n.planet === HOME_GLOBE_ID)) {
    const r = Math.hypot(npc.x - hc.x, npc.y - hc.y, npc.z - hc.z);
    const ny = (npc.y - hc.y) / r;
    assert.ok(ny <= 0.34 + 1e-4, `home_globe NPC ${npc.id} must stay south of north collar, got ny=${ny}`);
  }

  const exo = Object.values(SOLAR_SYSTEM).find(
    (b) => b.procedural && !b.isMoon && (b.biome === "emerald_biosphere" || b.biome === "bioluminescent_jungle" || b.biome === "oceanic"),
  )!;
  assert.ok(exo, "expected a thriving procedural biosphere exoplanet");
  const pois = getPlanetPois(exo.id, 2026);
  const planetNpcs = snap.npcs.filter((n) => n.planet === exo.id);
  assert.ok(planetNpcs.length >= 3, `expected visible pioneer herd (>=3) on ${exo.id}, got ${planetNpcs.length}`);

  for (const npc of planetNpcs) {
    assert.ok(npc.habitatPoiId, `${npc.id} must be anchored to an ecological habitat POI`);
    const anchor = pois.find((poi) => poi.id === npc.habitatPoiId)!;
    assert.ok(anchor, `anchor POI ${npc.habitatPoiId} must exist`);
    const distToPoi = Math.hypot(npc.x - anchor.x, npc.y - anchor.y, npc.z - anchor.z);
    assert.ok(distToPoi < 45, `habitat herd member ${npc.id} must gather near POI (${distToPoi.toFixed(1)}m)`);
  }

  // Real food-web chase: predator 15m from grazer AND player observing from 28m (25-34m band)
  // Grazer must still flee the predator instead of freezing in `alert`!
  const grazer = sim.s.npcs.find((n) => n.planet === exo.id && n.niche === "grazer")!;
  const predator = sim.s.npcs.find((n) => n.planet === exo.id && n.niche === "predator")!;
  assert.ok(grazer && predator, `expected alien1 grazer and alien2 predator on ${exo.id}`);
  assert.equal(grazer.species, "alien1");
  assert.equal(predator.species, "alien2");

  const gNorm = new THREE.Vector3(grazer.x - exo.position.x, grazer.y - exo.position.y, grazer.z - exo.position.z).normalize();
  const tang = new THREE.Vector3(0, 1, 0).cross(gNorm);
  if (tang.lengthSq() < 1e-4) tang.set(1, 0, 0);
  tang.normalize();
  const pPos = new THREE.Vector3(grazer.x, grazer.y, grazer.z).addScaledVector(tang, 15);
  predator.x = pPos.x;
  predator.y = pPos.y;
  predator.z = pPos.z;
  predator.state = "patrol";
  grazer.state = "wander";

  // Place observing player at 28m tangent to grazer (> 25m food-web guard, < 34m alert radius)
  const obsPos = new THREE.Vector3(grazer.x, grazer.y, grazer.z).addScaledVector(tang, -28);
  p.planet = exo.id;
  p.seat = -1;
  p.x = obsPos.x;
  p.y = obsPos.y;
  p.z = obsPos.z;

  for (let tick = 0; tick < 8; tick++) sim.tick();

  const grazerAfter = sim.s.npcs.find((n) => n.id === grazer.id)!;
  const predAfter = sim.s.npcs.find((n) => n.id === predator.id)!;
  assert.equal(grazerAfter.state, "flee", "grazer must flee immediate predator even when player observes from 28m");
  assert.equal(predAfter.state, "combat", "predator must pursue nearby grazer");
});

test("already-scanned POI does not shadow nearby NPC bio-scan, and scanned friendly follower does not hijack Home Basin beacon prompt", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const p = sim.add("ranger", "Ranger");
  sim.start(p.id);

  // 1. Place player right next to BOTH an already-scanned POI AND an unscanned herd NPC on exo_1
  const exo = SOLAR_SYSTEM.exo_1;
  const pois = getPlanetPois(exo.id, 2026);
  const firstPoi = pois[0];
  const targetNpc = sim.s.npcs.find((n) => n.planet === exo.id && n.habitatPoiId === firstPoi.id) ??
    sim.s.npcs.find((n) => n.planet === exo.id)!;
  // Place NPC 6m from POI and mark POI already discovered
  sim.s.discoveries.push(firstPoi.id);
  targetNpc.x = firstPoi.x + 4;
  targetNpc.y = firstPoi.y;
  targetNpc.z = firstPoi.z;

  p.planet = exo.id;
  p.seat = -1;
  p.fuel = 50;
  p.x = firstPoi.x + 2;
  p.y = firstPoi.y + 1;
  p.z = firstPoi.z;
  p.interactHeld = false;
  sim.physics.reset(p.id, p);

  const promptBefore = computeInteractionPrompt(sim.snapshot(), p);
  assert.ok(
    promptBefore.label.includes("扫描生物"),
    `unscanned NPC must take priority over already-scanned POI, got "${promptBefore.label}"`,
  );

  sim.input(p.id, { ...idleInput(p.ack + 1), interact: true });
  sim.tick();

  const genome = resolveNpcGenome(targetNpc, 2026);
  const bioKey = `bio:${genome.taxonId}`;
  assert.ok(sim.snapshot().discoveries.includes(bioKey), "bio-scan must succeed right next to an already-scanned POI");
  assert.ok(p.fuel >= 60, "bio-scanning a new species must award jetpack fuel");

  // 2. On Home Basin, an already-scanned friendly follower within 7m must NOT hijack an active Beacon prompt
  const beacon0 = BEACON_SITES[0];
  const friendlyNpc = sim.s.npcs.find((n) => n.planet === null && n.disposition === "friendly")!;
  assert.ok(friendlyNpc);
  const friendlyGenome = resolveNpcGenome(friendlyNpc, 2026);
  sim.s.discoveries.push(`bio:${friendlyGenome.taxonId}`);
  friendlyNpc.x = beacon0.x + 3;
  friendlyNpc.z = beacon0.z;
  friendlyNpc.y = groundAt(friendlyNpc.x, friendlyNpc.z);

  p.planet = null;
  p.x = beacon0.x + 1;
  p.z = beacon0.z;
  p.y = groundAt(p.x, p.z) + 0.85;
  const beaconPrompt = computeInteractionPrompt(sim.snapshot(), p);
  assert.ok(
    beaconPrompt.label.includes("信标"),
    `already-scanned follower must not hide Home Basin beacon prompt, got "${beaconPrompt.label}"`,
  );

  // 3. Seed switch clears exo bio discoveries cleanly
  sim.setCosmosSeed(4321);
  assert.equal(sim.snapshot().discoveries.includes(bioKey), false, "removed exoplanet bio discoveries must clear on seed change");
});

test("NpcRenderer applies exact calibrated emissiveIntensity, deduplicates cloned materials, streams nearby planets, and invalidates on seed switch", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(2026);
  const scene = new THREE.Scene();
  const renderer = new NpcRenderer(scene);

  const template = new THREE.Group();
  const sharedMat = new THREE.MeshStandardMaterial({ color: 0xffffff }); // default emissive=0x000000, emissiveIntensity=1!
  // Two sub-meshes sharing the same material to test deduplication
  template.add(new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.2, 1.2), sharedMat));
  template.add(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), sharedMat));
  const templates = new Map([["alien1", template]]);

  const exo1 = SOLAR_SYSTEM.exo_1;
  const exo2 = SOLAR_SYSTEM.exo_2;
  const nearNpc = {
    id: "exo_1_alien1_1",
    species: "alien1" as const,
    disposition: "skittish" as const,
    niche: "grazer" as const,
    planet: "exo_1",
    x: exo1.landingSite.x,
    y: exo1.landingSite.y,
    z: exo1.landingSite.z,
    vx: 1,
    vy: 0,
    vz: 0,
    yaw: 0,
    energy: 0.9,
    maturity: 1.0,
    state: "wander" as const,
  };
  const farNpc = {
    ...nearNpc,
    id: "exo_2_alien1_1",
    planet: "exo_2",
    x: exo2.landingSite.x,
    y: exo2.landingSite.y,
    z: exo2.landingSite.z,
  };

  // Proximity streaming: near exo_1 hydrates only nearNpc, NOT distant exo_2
  renderer.update([nearNpc, farNpc], templates, 1 / 30, 1, {
    cosmosSeed: 2026,
    viewer: { pos: exo1.landingSite, planet: "exo_1" },
  });
  assert.equal(renderer.entries.has(nearNpc.id), true);
  assert.equal(renderer.entries.has(farNpc.id), false, "distant planet NPCs must be streamed out to save GPU memory");

  const genome2026 = resolveNpcGenome(nearNpc, 2026);
  const entry = renderer.entries.get(nearNpc.id)!;
  assert.equal(entry.hydrated, true);
  assert.ok(Math.abs(entry.root.scale.x - genome2026.scaleX) < 1e-4);
  assert.ok(Math.abs(entry.root.scale.y - genome2026.scaleY) < 1e-4);

  // P0-1 & P1-2: exact calibrated emissiveIntensity (NOT 1.0!) and deduplicated single material clone across both sub-meshes
  const mats = new Set<THREE.MeshStandardMaterial>();
  entry.root.traverse((n) => {
    if (n instanceof THREE.Mesh && n.material instanceof THREE.MeshStandardMaterial) {
      mats.add(n.material);
    }
  });
  assert.equal(mats.size, 1, "shared source material across sub-meshes must be cloned only once per organism");
  const clonedMat = [...mats][0]!;
  assert.notEqual(clonedMat, sharedMat);
  assert.equal(sharedMat.color.getHex(), 0xffffff, "shared template material must stay unmutated");
  assert.ok(
    Math.abs(clonedMat.emissiveIntensity - genome2026.emissiveIntensity) < 1e-4,
    `expected exact genome emissiveIntensity=${genome2026.emissiveIntensity}, got ${clonedMat.emissiveIntensity}`,
  );

  // P1-5: Switching cosmos seed invalidates cached phenotype for same npc.id and disposes old cloned material
  let disposedMats = 0;
  const origDispose = clonedMat.dispose.bind(clonedMat);
  clonedMat.dispose = () => {
    disposedMats++;
    origDispose();
  };
  syncCosmosSeed(9999);
  const newExo1 = SOLAR_SYSTEM.exo_1;
  renderer.update(
    [{ ...nearNpc, x: newExo1.landingSite.x, y: newExo1.landingSite.y, z: newExo1.landingSite.z }],
    templates,
    1 / 30,
    2,
    { cosmosSeed: 9999, viewer: { pos: newExo1.landingSite, planet: "exo_1" } },
  );
  assert.equal(disposedMats, 1, "seed switch must invalidate stale phenotype and dispose previous cloned material");
  renderer.dispose();
});
