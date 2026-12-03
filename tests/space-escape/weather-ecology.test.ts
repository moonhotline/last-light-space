import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { groundAt } from "../../frontend/space-escape/shared/map";
import { EcologyRenderer } from "../../frontend/space-escape/src/ecology-renderer";
import { PlanetaryWeatherSystem } from "../../frontend/space-escape/src/weather-system";

await initPhysics();

test("PlanetaryWeatherSystem renders atmosphere weather cleanly and hides completely in orbit", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(2026);
  const scene = new THREE.Scene();
  const weatherSys = new PlanetaryWeatherSystem(scene);
  const exo = Object.values(SOLAR_SYSTEM).find(
    (b) => b.procedural && b.landable !== false && b.biome !== "ringed_giant",
  )!;

  // Inside atmosphere on equatorial +X side: weather group aligns local +Y to radial normal (+X)
  const eqPos = { x: exo.position.x + exo.radius + 15, y: exo.position.y, z: exo.position.z };
  const surfaceState = weatherSys.update(eqPos, exo, 1.0, 95, 2026);
  assert.equal(weatherSys.group.visible, true);
  assert.equal(weatherSys.group.position.x, eqPos.x);
  const weatherUp = new THREE.Vector3(0, 1, 0).applyQuaternion(weatherSys.group.quaternion);
  assert.ok(weatherUp.x > 0.99, `expected weather +Y aligned with equatorial radial +X, got (${weatherUp.toArray()})`);
  assert.ok(surfaceState.windSpeed > 0);
  assert.ok(surfaceState.visibilityMeters >= 400);

  // In orbit / deep space (atmoFactor = 0): completely hidden, zero orbital point leakage
  weatherSys.update({ x: 10, y: 2000, z: 30 }, exo, 0, 95, 2026);
  assert.equal(weatherSys.group.visible, false);

  weatherSys.dispose();
  assert.equal(weatherSys.group.parent, null);
});

test("EcologyRenderer mounts Stage 4 scatter strictly from authored templates with zero primitive placeholders", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(2026);
  const scene = new THREE.Scene();
  const ecology = new EcologyRenderer(scene);
  const exo = Object.values(SOLAR_SYSTEM).find(
    (b) => b.procedural && b.landable !== false && b.biome !== "ringed_giant",
  )!;

  // Before authored template loads: containers exist, zero synthetic Mesh children
  ecology.update(exo.landingSite, exo.id, 2026, null, 1.0, 10);
  assert.equal(ecology.mounted.size, 32);
  let meshCount = 0;
  ecology.group.traverse((n) => {
    if (n instanceof THREE.Mesh) meshCount++;
  });
  assert.equal(meshCount, 0, "EcologyRenderer must never synthesize primitive placeholder meshes");

  // Once authored GLTF template arrives: hydrates cleanly along spherical normals
  const template = new THREE.Group();
  template.add(new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshStandardMaterial()));
  ecology.update(exo.landingSite, exo.id, 2026, template, 1.0, 12);
  let hydratedCount = 0;
  for (const entry of ecology.mounted.values()) {
    if (entry.hydrated) hydratedCount++;
  }
  assert.equal(hydratedCount, 32);

  // Leaving planet unmounts scatter cleanly and hides orbital bio-drifters
  ecology.update({ x: 0, y: 5000, z: 0 }, null, 2026, template, 0, 14);
  assert.equal(ecology.mounted.size, 0);
  ecology.dispose();
});

test("atmospheric storm wind drag affects airborne ship gently without ever draining player health", () => {
  const sim = new Simulation(2026);
  const p = sim.add("pilot", "Pilot");
  sim.start(p.id);
  const ship = sim.s.adventure.ship;
  ship.repaired = true;
  ship.seats[0] = p.id;
  p.seat = 0;
  ship.grounded = false;
  ship.y = groundAt(ship.x, ship.z) + 140;
  sim.s.time = 110; // storm window

  for (let i = 0; i < 60; i++) {
    sim.input(p.id, { ...idleInput(p.ack + 1), forward: 0.4 });
    sim.tick();
  }
  assert.equal(p.health, 100, "weather must never drain player HP");
  assert.ok(Number.isFinite(ship.vx) && Number.isFinite(ship.vz));

  // Verify exoplanet atmosphere wind drag also runs cleanly without draining player HP
  const exo = Object.values(SOLAR_SYSTEM).find(
    (b) => b.procedural && b.landable !== false && b.biome !== "ringed_giant",
  )!;
  ship.x = exo.position.x;
  ship.y = exo.position.y + exo.radius + 45;
  ship.z = exo.position.z;
  ship.vx = 0;
  ship.vy = 0;
  ship.vz = 0;
  for (let i = 0; i < 40; i++) {
    sim.input(p.id, { ...idleInput(p.ack + 1), forward: 0.3 });
    sim.tick();
  }
  assert.equal(p.health, 100, "exoplanet storm wind must never drain player HP");
  assert.ok(Number.isFinite(ship.vx) && Number.isFinite(ship.vz));
  sim.dispose();
});
