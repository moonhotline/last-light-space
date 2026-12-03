import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import {
  HOME_GLOBE_ID,
  HOME_PLANET_SPHERE,
  homeSphereRadiusAt,
  isOnHomeNorthCap,
} from "../../frontend/space-escape/shared/home-planet";
import {
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import { groundAt } from "../../frontend/space-escape/shared/map";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { computeCelestialAlignment } from "../../frontend/space-escape/src/interplanetary";

await initPhysics();

test("landing, disembarking, walking, reboarding, and Space takeoff work cleanly at equator and south pole of home planet", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const p = sim.add("explorer");
  sim.start(p.id);
  const ship = sim.s.adventure.ship;
  const hc = HOME_PLANET_SPHERE.center;

  for (const normal of [
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, -1, 0),
    new THREE.Vector3(-0.6, -0.5, 0.62).normalize(),
  ]) {
    const surfaceR = homeSphereRadiusAt(normal.x, normal.y, normal.z);
    Object.assign(ship, {
      x: hc.x + normal.x * (surfaceR + 2.0),
      y: hc.y + normal.y * (surfaceR + 2.0),
      z: hc.z + normal.z * (surfaceR + 2.0),
      vx: 0,
      vy: 0,
      vz: 0,
      grounded: true,
      repaired: true,
      flightRotation: undefined,
    });
    ship.seats[0] = p.id;
    p.seat = 0;
    p.interactHeld = false;
    const beforeRespawns = p.respawns;

    // 1. Disembark via E
    sim.input(p.id, { ...idleInput(p.ack + 1), interact: true });
    sim.tick();
    assert.equal(p.seat, -1, "player must cleanly disembark outside north cap");
    assert.equal(p.planet, HOME_GLOBE_ID, "player must enter spherical home_globe mode");
    assert.equal(p.respawns, beforeRespawns, "must NOT teleport player back to spawn");

    // 2. Walk around on the curved 3D home surface for 30 ticks
    for (let k = 0; k < 30; k++) {
      sim.input(p.id, { ...idleInput(p.ack + 1), forward: 1 });
      sim.tick();
    }
    assert.equal(p.respawns, beforeRespawns, "walking on southern/equatorial home globe must never respawn");
    assert.equal(p.planet, HOME_GLOBE_ID);
    const pDist = Math.hypot(p.x - hc.x, p.y - hc.y, p.z - hc.z);
    const pNorm = new THREE.Vector3(p.x - hc.x, p.y - hc.y, p.z - hc.z).normalize();
    const expectedR = homeSphereRadiusAt(pNorm.x, pNorm.y, pNorm.z) + 0.825;
    assert.ok(
      Math.abs(pDist - expectedR) < 0.25,
      `player on home globe must track 3D relief: got dist=${pDist}, expected=${expectedR}`,
    );

    // 3. Reboard the parked ship and verify Space climbs radially OUTWARD + hull aligns with radial up
    Object.assign(p, {
      x: ship.x + 2,
      y: ship.y,
      z: ship.z,
      interactHeld: false,
    });
    sim.input(p.id, { ...idleInput(p.ack + 1), interact: true });
    sim.tick();
    assert.equal(p.seat, 0, "player must reboard parked ship on outer home globe");

    const align = computeCelestialAlignment(ship, ship.yaw, ship.bank);
    assert.ok(align.captureWeight > 0.9, "home globe must provide spherical alignment for ship & camera");
    assert.ok(align.up.dot(normal) > 0.95, "ship local up must point radially outward at equator & south pole");

    const startR = Math.hypot(ship.x - hc.x, ship.y - hc.y, ship.z - hc.z);
    for (let k = 0; k < 35; k++) {
      sim.input(p.id, { ...idleInput(p.ack + 1), jump: true });
      sim.tick();
    }
    const afterR = Math.hypot(ship.x - hc.x, ship.y - hc.y, ship.z - hc.z);
    assert.equal(ship.grounded, false, "Space takeoff must lift ship off equator/south pole");
    assert.ok(
      afterR > startR + 12,
      `Space must lift radially outward from home globe (startR=${startR}, afterR=${afterR})`,
    );
  }
});

test("outer Kepler basin (groundAt < -250) stays stable with zero ping-pong and north collar disembark stays on terrain", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const p = sim.add("walker");
  sim.start(p.id);

  const bx = 1550;
  const bz = 1550;
  const by = groundAt(bx, bz);
  assert.ok(by < -250, `expected curved basin height < -250 at (1550, 1550), got ${by}`);
  Object.assign(p, { planet: null, x: bx, y: by + 0.85, z: bz, grounded: true });
  sim.physics.reset(p.id, p);

  for (let i = 0; i < 40; i++) {
    sim.input(p.id, { ...idleInput(p.ack + 1), forward: 0.4 });
    sim.tick();
    assert.equal(p.planet, null, "outer basin must never ping-pong into home_globe");
    assert.equal(p.respawns, 0, "outer basin must never respawn");
  }

  // North-polar collar spot (r = 2500 m, inside HOME_COLLAR_RADIUS = 3530 m)
  const ship = sim.s.adventure.ship;
  const cx = 2500;
  const cz = 0;
  const collarY = groundAt(cx, cz);
  assert.equal(isOnHomeNorthCap({ x: cx, y: collarY, z: cz }, 16), true);
  Object.assign(ship, {
    x: cx,
    y: collarY + 0.2,
    z: cz,
    vx: 0,
    vy: 0,
    vz: 0,
    grounded: true,
    repaired: true,
  });
  ship.seats[0] = p.id;
  p.seat = 0;
  p.interactHeld = false;
  sim.input(p.id, { ...idleInput(p.ack + 1), interact: true });
  sim.tick();
  assert.equal(p.seat, -1, "disembark on north-polar collar must succeed");
  assert.equal(p.planet, null, "north-polar collar stays on terrain collider instead of dropping to R=3800");
  assert.ok(
    Math.abs(p.y - (groundAt(p.x, p.z) + 0.85)) < 2.0,
    "disembarked player must stand on top of collar terrain, not underground",
  );
});

test("home_globe recessed ocean basin/crater preserves clear LOS and camera distance without flat-ball occlusion", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const hc = HOME_PLANET_SPHERE.center;

  let recessedNormal: THREE.Vector3 | null = null;
  let recessedR = 3800;
  for (let lat = -85; lat <= -25; lat += 10) {
    const phi = (lat * Math.PI) / 180;
    for (let lon = 0; lon < 360; lon += 20) {
      const lam = (lon * Math.PI) / 180;
      const n = new THREE.Vector3(
        Math.cos(phi) * Math.cos(lam),
        Math.sin(phi),
        Math.cos(phi) * Math.sin(lam),
      ).normalize();
      const r = homeSphereRadiusAt(n.x, n.y, n.z);
      if (r < 3775) {
        recessedNormal = n;
        recessedR = r;
        break;
      }
    }
    if (recessedNormal) break;
  }
  assert.ok(recessedNormal, "expected a recessed basin/crater below R=3775 on home globe");

  const eye = new THREE.Vector3(hc.x, hc.y, hc.z).addScaledVector(recessedNormal, recessedR + 1.8);
  const camTarget = eye.clone().addScaledVector(recessedNormal, 8);
  const camDist = sim.physics.cameraDistance(eye, camTarget);
  assert.ok(
    camDist > 6.5,
    `cameraDistance in recessed home_globe basin must not collapse to 0.4m (got ${camDist})`,
  );
  assert.equal(
    sim.physics.visible(eye, camTarget),
    true,
    "LOS in recessed home_globe basin must remain clear",
  );
});

test("fighter auto-recall (KeyY) works outside Kepler basin on home globe and on distant planets", (t) => {
  const sim = new Simulation(2026);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const p = sim.add("explorer");
  sim.start(p.id);
  const ship = sim.s.adventure.ship;
  const hc = HOME_PLANET_SPHERE.center;

  // 1. Recall from southern hemisphere of home planet while ship is still in north basin
  const southNorm = new THREE.Vector3(0.4, -0.82, 0.41).normalize();
  const southR = homeSphereRadiusAt(southNorm.x, southNorm.y, southNorm.z) + 0.825;
  Object.assign(p, {
    planet: HOME_GLOBE_ID,
    x: hc.x + southNorm.x * southR,
    y: hc.y + southNorm.y * southR,
    z: hc.z + southNorm.z * southR,
    grounded: true,
  });
  sim.physics.reset(p.id, p);

  sim.action(p.id, "recall-fighter");
  assert.ok(ship.recall, "fighter recall must activate outside Kepler basin");
  for (let i = 0; i < 400 && ship.recall; i++) sim.tick();
  assert.equal(ship.recall, undefined, "recall should finish cleanly");
  assert.equal(ship.grounded, true);
  assert.ok(
    Math.hypot(ship.x - p.x, ship.y - p.y, ship.z - p.z) < 40,
    "recalled fighter must park within reach on southern home globe",
  );

  // 2. Recall on a seeded procedural exoplanet
  const exo = SOLAR_SYSTEM.exo_1;
  assert.ok(exo, "expected exo_1 in SOLAR_SYSTEM");
  const exoR = celestialSurfaceRadiusAt(exo, 0, 1, 0) + 0.825;
  Object.assign(p, {
    planet: exo.id,
    x: exo.position.x,
    y: exo.position.y + exoR,
    z: exo.position.z,
    grounded: true,
  });
  sim.physics.reset(p.id, p);

  sim.action(p.id, "recall-fighter");
  assert.ok(ship.recall, "fighter recall must activate on procedural exoplanets");
  for (let i = 0; i < 400 && ship.recall; i++) sim.tick();
  assert.equal(ship.recall, undefined);
  assert.equal(ship.grounded, true);
  assert.ok(
    Math.hypot(ship.x - p.x, ship.y - p.y, ship.z - p.z) < 40,
    "recalled fighter must park within reach on procedural exoplanet",
  );
});

test("legacy enemy models, armed alien NPCs, and orphaned skybox/corridor bloat are permanently deleted", () => {
  const deletedPaths = [
    "frontend/space-escape/public/assets/drone.glb",
    "frontend/space-escape/public/assets/models/alien1",
    "frontend/space-escape/public/assets/models/alien2",
    "frontend/space-escape/public/assets/models/blerk",
    "frontend/space-escape/public/assets/models/corridor",
    "frontend/space-escape/public/assets/models/cave",
    "frontend/space-escape/public/assets/models/sky",
    "frontend/space-escape/shared/npc-ecosystem.ts",
    "frontend/space-escape/shared/npc-ai.ts",
    "frontend/space-escape/src/npc-renderer.ts",
  ];
  for (const rel of deletedPaths) {
    assert.equal(existsSync(resolve(rel)), false, `expected ${rel} to be deleted`);
  }
  const sim = new Simulation(2026);
  assert.equal("npcs" in sim.s, false, "Snapshot must not expose legacy enemy/NPC array");
  sim.dispose();
});
