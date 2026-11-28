import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  EXOPLANET_MAX_RELIEF_FRAC,
  EXOPLANET_MIN_RELIEF_FRAC,
  celestialSurfaceRadiusAt,
  evaluateGenesisProgress,
  exoplanetRelief,
  exoplanetSurfaceRadiusAt,
} from "../../frontend/space-escape/shared/cosmos-genesis";
import {
  BASE_SOLAR_SYSTEM,
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  generateSeededPlanets,
  projectToSphere,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import { tickShip } from "../../frontend/space-escape/shared/adventure";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { idleInput } from "../../frontend/space-escape/shared/types";
import { InterplanetarySystem } from "../../frontend/space-escape/src/interplanetary";

await initPhysics();

test("evaluateGenesisProgress advances monotonically through all 5 cosmological epochs and guards non-finite inputs", () => {
  const samples = [0, 1.5, 3.0, 4.3, 5.2, 6.0].map((t) => evaluateGenesisProgress(t, 5.5));
  assert.equal(samples[0].epoch, "singularity");
  assert.equal(samples[1].epoch, "nebula");
  assert.equal(samples[2].epoch, "protoplanets");
  assert.equal(samples[3].epoch, "cooling");
  assert.equal(samples[4].epoch, "biosphere");
  assert.equal(samples[5].done, true);
  assert.equal(samples[5].progress, 1);

  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i].progress >= samples[i - 1].progress);
    assert.ok(samples[i].scaleFactor >= samples[i - 1].scaleFactor);
    assert.ok(samples[i].temperatureK <= samples[i - 1].temperatureK);
    assert.ok(samples[i].formulaText.length > 0);
  }

  // Non-finite inputs must clamp safely without producing NaN
  const nanState = evaluateGenesisProgress(Number.NaN, Number.NaN);
  assert.equal(nanState.progress, 0);
  assert.equal(nanState.done, false);
  assert.ok(Number.isFinite(nanState.scaleFactor) && Number.isFinite(nanState.temperatureK));
});

test("seeded procedural exoplanets expose physics-derived equilibrium temperature, orbital period, and Roche-bounded rings", () => {
  const planets = Object.values(generateSeededPlanets(4242, Object.values(BASE_SOLAR_SYSTEM), 8));
  assert.equal(planets.length, 8);
  for (const p of planets) {
    assert.ok(
      typeof p.equilibriumTempK === "number" && p.equilibriumTempK >= 40 && p.equilibriumTempK <= 1500,
      `invalid equilibriumTempK for ${p.id}: ${p.equilibriumTempK}`,
    );
    assert.ok(
      typeof p.orbitalPeriodSec === "number" && p.orbitalPeriodSec > 0,
      `invalid orbitalPeriodSec for ${p.id}: ${p.orbitalPeriodSec}`,
    );
    assert.ok(
      typeof p.rocheOuterRadius === "number" && p.rocheOuterRadius > p.radius * 1.5,
      `invalid rocheOuterRadius for ${p.id}: ${p.rocheOuterRadius}`,
    );
    if (p.hasRings) {
      assert.ok(
        p.ringOuterRadius! <= p.rocheOuterRadius! + 1e-6,
        `${p.id} ring outer radius (${p.ringOuterRadius}) must stay within Roche limit (${p.rocheOuterRadius})`,
      );
    }
  }
});

test("procedural exoplanets have bounded 3D spherical morphology matching exoplanetSurfaceRadiusAt and shader relief", () => {
  try {
    syncCosmosSeed(31415);
    const planets = Object.values(generateSeededPlanets(31415, Object.values(BASE_SOLAR_SYSTEM), 6));

    // Verify ringed_giant displays centrifugal oblate flattening (equator > poles)
    const giant = planets.find((p) => p.biome === "ringed_giant");
    assert.ok(giant, "expected ringed_giant biome among 6 archetypes");
    const eqRelief = exoplanetRelief(giant, 1, 0, 0);
    const poleRelief = exoplanetRelief(giant, 0, 1, 0);
    assert.ok(eqRelief > 0 && poleRelief < 0, "ringed_giant must bulge at equator and flatten at poles");

    // Verify volcanic world has sharp relief range within hard bounds
    const volcanic = planets.find((p) => p.biome === "volcanic");
    assert.ok(volcanic, "expected volcanic biome among 6 archetypes");
    let vMin = Infinity;
    let vMax = -Infinity;
    for (let lat = -80; lat <= 80; lat += 20) {
      const phi = (lat * Math.PI) / 180;
      for (let lon = 0; lon < 360; lon += 30) {
        const lam = (lon * Math.PI) / 180;
        const d = exoplanetRelief(
          volcanic,
          Math.cos(phi) * Math.cos(lam),
          Math.sin(phi),
          Math.cos(phi) * Math.sin(lam),
        );
        assert.ok(
          d >= volcanic.radius * EXOPLANET_MIN_RELIEF_FRAC - 1e-6 &&
            d <= volcanic.radius * EXOPLANET_MAX_RELIEF_FRAC + 1e-6,
          `relief ${d} exceeded hard bounds`,
        );
        vMin = Math.min(vMin, d);
        vMax = Math.max(vMax, d);
      }
    }
    assert.ok(
      vMax - vMin > volcanic.radius * 0.04,
      `volcanic exoplanet needs real 3D relief (>4% radius), got ${vMax - vMin}`,
    );

    // Verify InterplanetarySystem displaces procedural exoplanet sphere vertices and keeps crust static
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const sys = new InterplanetarySystem(scene, camera);
    sys.syncCosmosSeed(31415);
    const entry = sys.planets.get("exo_1");
    assert.ok(entry, "exo_1 must be mounted in InterplanetarySystem");
    const pos = entry.surfaceMesh.geometry.getAttribute("position");
    let minR = Infinity;
    let maxR = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, y, z);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
      const expected = exoplanetSurfaceRadiusAt(entry.body, x / r, y / r, z / r);
      assert.ok(Math.abs(r - expected) < 0.05, "rendered exoplanet vertex must match exoplanetSurfaceRadiusAt");
    }
    assert.ok(maxR - minR > entry.body.radius * 0.03, `rendered exo_1 must show real 3D vertex relief, got ${maxR - minR}`);
    assert.ok(maxR < entry.body.radius * 1.095, "displaced peaks must remain strictly below Rayleigh atmosphere shell");

    // Step renderer and confirm procedural displaced crust does not spin out from under static physics relief
    sys.step(0.5, { x: 0, y: 100, z: 0 });
    assert.equal(entry.surfaceMesh.rotation.y, 0, "procedural displaced crust must remain aligned with physics");
  } finally {
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  }
});

test("ship landing, projectToSphere, and on-foot moveOnSphere match 3D displaced surface on procedural exoplanets", (t) => {
  const sim = new Simulation(31415);
  t.after(() => {
    sim.dispose();
    syncCosmosSeed(DEFAULT_COSMOS_SEED);
  });
  const pilot = sim.add("pilot");
  sim.start(pilot.id);
  const ship = sim.s.adventure.ship;

  const giant = Object.values(SOLAR_SYSTEM).find((b) => b.procedural && b.biome === "ringed_giant");
  assert.ok(giant, "expected procedural ringed_giant in SOLAR_SYSTEM");
  const center = new THREE.Vector3().copy(giant.position);

  // Test both flattened pole (surfaceR < radius) and bulging equator (surfaceR > radius)
  for (const normal of [new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0)]) {
    const surfaceR = celestialSurfaceRadiusAt(giant, normal.x, normal.y, normal.z);
    assert.ok(
      Math.abs(surfaceR - giant.radius) > 10,
      `expected significant 3D displacement at ${normal.toArray()}, got ${surfaceR - giant.radius}`,
    );

    // 1. Ship descends onto displaced crust at exact surfaceR + 0.2
    const approach = center.clone().addScaledVector(normal, surfaceR + 4);
    Object.assign(ship, approach, {
      repaired: true,
      vx: -normal.x * 2,
      vy: -normal.y * 2,
      vz: -normal.z * 2,
      yaw: 0,
      bank: 0,
      grounded: false,
    });
    ship.seats[0] = pilot.id;
    pilot.seat = 0;
    const inputs = new Map([[pilot.id, idleInput()]]);
    for (let tick = 0; tick < 180; tick++) tickShip(sim, inputs);
    assert.equal(ship.grounded, true);
    const shipDist = new THREE.Vector3(ship.x, ship.y, ship.z).distanceTo(center);
    assert.ok(
      Math.abs(shipDist - (surfaceR + 0.2)) < 1e-4,
      `ship landed at ${shipDist}, expected displaced surface ${surfaceR + 0.2} (flat radius=${giant.radius})`,
    );

    // 2. projectToSphere and on-foot tick place player on exact displaced crust
    const projected = projectToSphere(approach, giant, 0.825);
    const projDist = new THREE.Vector3(projected.x, projected.y, projected.z).distanceTo(center);
    assert.ok(Math.abs(projDist - (surfaceR + 0.825)) < 1e-4);

    pilot.seat = -1;
    ship.seats[0] = "";
    Object.assign(pilot, projected, { planet: giant.id, vx: 0, vy: 0, vz: 0, grounded: true });
    sim.physics.reset(pilot.id, pilot);
    for (let tick = 0; tick < 20; tick++) sim.tick();
    const footPos = new THREE.Vector3(pilot.x, pilot.y, pilot.z);
    const footNorm = footPos.clone().sub(center).normalize();
    const footSurfaceR = celestialSurfaceRadiusAt(giant, footNorm.x, footNorm.y, footNorm.z);
    assert.equal(pilot.grounded, true);
    assert.ok(
      Math.abs(footPos.distanceTo(center) - (footSurfaceR + 0.825)) < 0.1,
      "on-foot player must stay on displaced procedural crust",
    );
  }
});
