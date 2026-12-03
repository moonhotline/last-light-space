import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import {
  HOME_KARMAN_ALTITUDE,
  HOME_SCALE_HEIGHT,
  HOME_SURFACE_DENSITY,
  HOME_SURFACE_GRAVITY,
  aerodynamicDragAccel,
  atmosphericDensity,
  circularOrbitalVelocity,
  equilibriumTemperatureK,
  escapeVelocity,
  inverseSquareGravity,
  keplerOrbitalPeriod,
  reentryHeatFlux,
  rocheLimit,
  sampleAstrophysicsTelemetry,
} from "../../frontend/space-escape/shared/astrophysics";
import { SOLAR_SYSTEM } from "../../frontend/space-escape/shared/celestial";
import {
  HOME_COLLAR_RADIUS,
  HOME_PLANET_SPHERE,
  homeSphereRadiusAt,
  homeSphereRelief,
} from "../../frontend/space-escape/shared/home-planet";
import { buildBasinEnvironment } from "../../frontend/space-escape/src/world-environment";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { idleInput } from "../../frontend/space-escape/shared/types";

await initPhysics();

test("astrophysics formulas satisfy Newton gravity, orbital/escape velocities, barometric decay, and Kepler laws", () => {
  const gSurface = inverseSquareGravity(7.5, 3800, 3800);
  const gDouble = inverseSquareGravity(7.5, 3800, 7600);
  assert.ok(Math.abs(gSurface - 7.5) < 1e-9);
  assert.ok(Math.abs(gDouble - 7.5 / 4) < 1e-9, "gravity must follow inverse-square law");

  const vOrb = circularOrbitalVelocity(7.5, 3800, 3800);
  const vEsc = escapeVelocity(7.5, 3800, 3800);
  assert.ok(Math.abs(vEsc / vOrb - Math.SQRT2) < 1e-9, "v_esc must equal sqrt(2) * v_orb");

  const rho0 = atmosphericDensity(0, HOME_SURFACE_DENSITY, HOME_SCALE_HEIGHT, HOME_KARMAN_ALTITUDE);
  const rhoH = atmosphericDensity(HOME_SCALE_HEIGHT, HOME_SURFACE_DENSITY, HOME_SCALE_HEIGHT, HOME_KARMAN_ALTITUDE);
  const rhoVac = atmosphericDensity(HOME_KARMAN_ALTITUDE, HOME_SURFACE_DENSITY, HOME_SCALE_HEIGHT, HOME_KARMAN_ALTITUDE);
  assert.ok(Math.abs(rho0 - HOME_SURFACE_DENSITY) < 1e-9);
  assert.ok(Math.abs(rhoH - HOME_SURFACE_DENSITY / Math.E) < 1e-6, "barometric density must decay by 1/e per scale height");
  assert.equal(rhoVac, 0, "density must reach zero at Karman boundary");

  assert.ok(aerodynamicDragAccel(200, rho0) > aerodynamicDragAccel(100, rho0) * 3.9, "drag scales with v^2");
  assert.equal(reentryHeatFlux(80, rho0), 0);
  assert.ok(reentryHeatFlux(480, rho0) > 0.5);

  const tClose = equilibriumTemperatureK(6000);
  const tFar = equilibriumTemperatureK(24000);
  assert.ok(tClose > tFar, "radiative equilibrium temperature decreases with distance");

  const roche = rocheLimit(500, 1.5, 0.9);
  assert.ok(roche > 1200 && roche < 1600);

  const p1 = keplerOrbitalPeriod(1000, 1e8);
  const p2 = keplerOrbitalPeriod(4000, 1e8);
  assert.ok(Math.abs(p2 / p1 - 8) < 1e-6, "Kepler third law: 4x semi-major axis yields 8x orbital period");
});

test("sampleAstrophysicsTelemetry accurately classifies surface, orbit, escape, and distant planet wells", () => {
  const surface = sampleAstrophysicsTelemetry({ x: 0, y: 12, z: 355 }, { x: 0, y: 0, z: 0 });
  assert.equal(surface.bodyId, "home");
  assert.equal(surface.regime, "SURFACE");
  assert.ok(Math.abs(surface.gravity - HOME_SURFACE_GRAVITY) < 0.2);

  const orbit = sampleAstrophysicsTelemetry(
    { x: 0, y: HOME_PLANET_SPHERE.center.y + HOME_PLANET_SPHERE.radius + 3200, z: 0 },
    { x: 100, y: 0, z: 0 },
  );
  assert.equal(orbit.regime, "ORBIT");
  assert.equal(orbit.atmosphereDensity, 0);
  assert.ok(orbit.gravity < HOME_SURFACE_GRAVITY * 0.4);

  const escape = sampleAstrophysicsTelemetry(
    { x: 0, y: HOME_PLANET_SPHERE.center.y + HOME_PLANET_SPHERE.radius + 3200, z: 0 },
    { x: 500, y: 0, z: 0 },
  );
  assert.equal(escape.regime, "ESCAPE");
  assert.ok(escape.escapeRatio >= 1);

  const mercury = SOLAR_SYSTEM.mercury;
  const nearMercury = sampleAstrophysicsTelemetry(
    { x: mercury.position.x, y: mercury.position.y + mercury.radius + 15, z: mercury.position.z },
    { x: 0, y: 0, z: 0 },
  );
  assert.equal(nearMercury.bodyId, "mercury");
  assert.ok(Math.abs(nearMercury.gravity - mercury.gravity) < 0.4);
});

test("home planet spherical relief produces genuine 3D topography and seamless north-collar stitching", () => {
  const collarCos = Math.sqrt(1 - (HOME_COLLAR_RADIUS / HOME_PLANET_SPHERE.radius) ** 2);
  // Zero relief right at and north of the collar seam so the basin stitches seamlessly
  assert.equal(homeSphereRelief(0, 1, 0), 0);
  assert.equal(homeSphereRelief(Math.sqrt(1 - collarCos * collarCos), collarCos, 0), 0);

  let minRelief = Infinity;
  let maxRelief = -Infinity;
  for (let lat = -85; lat <= 0; lat += 10) {
    const phi = (lat * Math.PI) / 180;
    for (let lon = 0; lon < 360; lon += 15) {
      const lam = (lon * Math.PI) / 180;
      const r = homeSphereRelief(Math.cos(phi) * Math.cos(lam), Math.sin(phi), Math.cos(phi) * Math.sin(lam));
      minRelief = Math.min(minRelief, r);
      maxRelief = Math.max(maxRelief, r);
    }
  }
  assert.ok(minRelief < -20, `expected recessed ocean/crater basins (<-20m), got ${minRelief}`);
  assert.ok(maxRelief > 75, `expected prominent mountain chains (>75m), got ${maxRelief}`);

  // Verify the rendered globe mesh actually applies 3D vertex displacement matching homeSphereRadiusAt
  const env = buildBasinEnvironment();
  const globe = env.homePlanetGroup.getObjectByName("home-planet-globe") as THREE.Mesh;
  assert.ok(globe, "home-planet-globe mesh must exist");
  const pos = globe.geometry.getAttribute("position");
  let meshMinR = Infinity;
  let meshMaxR = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, y, z);
    meshMinR = Math.min(meshMinR, r);
    meshMaxR = Math.max(meshMaxR, r);
    const expected = homeSphereRadiusAt(x / r, y / r, z / r) - 1.0;
    assert.ok(Math.abs(r - expected) < 0.05, "globe vertex radius must match homeSphereRadiusAt");
  }
  assert.ok(meshMaxR - meshMinR > 90, `expected >90m vertical relief on rendered globe, got ${meshMaxR - meshMinR}`);
  assert.ok(env.terrain.geometry.getAttribute("aRiftGlow"), "home terrain must expose geothermal rift glow attribute");
  assert.ok(env.riftAtmosphere.getObjectByName("rift-geothermal-mist"), "home terrain must mount canyon geothermal mist");
});

test("minimal HUD removes objective and vitals cards while retaining speed, XYZ, physics telemetry, and weapon selectors", () => {
  const html = fs.readFileSync(
    path.resolve(process.cwd(), "frontend/space-escape/index.html"),
    "utf8",
  );
  assert.ok(!html.includes('class="objective"'), "top-left 01/07 objective card must be removed");
  assert.ok(!html.includes('class="vitals"'), "bottom-left vitals card must be removed");
  assert.ok(!html.includes('class="control-row"'), "redundant bottom control-row must be removed");
  assert.ok(!html.includes('id="flightModeBadge"'), "bottom flightModeBadge thrust/boost tag must be removed");
  assert.ok(!html.includes('id="controlsHint"'), "bottom controlsHint clutter must be removed");
  assert.ok(html.includes('id="speed"'), "speed readout must remain");
  assert.ok(html.includes('id="coords"'), "XYZ coordinates readout must exist");
  assert.ok(html.includes('id="physicsTelemetry"'), "physics telemetry line must exist");
  assert.ok(html.includes('id="wepRifle"'), "weapon selector contract must remain");
  assert.ok(html.includes('id="wepPortal"'), "portal selector contract must remain");
  assert.ok(html.includes('id="weaponAmmo"'), "ammo contract must remain");
});

test("ship descends cleanly into recessed southern impact crater/ocean basin below R=3800 without invisible sphere barrier", () => {
  // Crater center (0.18, -0.84, -0.51) normalized sits deeply below mean radius 3800
  const len = Math.hypot(0.18, -0.84, -0.51);
  const nx = 0.18 / len;
  const ny = -0.84 / len;
  const nz = -0.51 / len;
  const targetRadius = homeSphereRadiusAt(nx, ny, nz);
  assert.ok(targetRadius < HOME_PLANET_SPHERE.radius - 30, `expected recessed crater floor (<3770), got ${targetRadius}`);

  const sim = new Simulation(2026);
  const p = sim.add("pilot", "Pilot");
  sim.start("pilot");
  const ship = sim.s.adventure.ship;
  ship.repaired = true;
  ship.seats = [p.id, "", "", ""];
  p.seat = 0;

  // Position ship just above R=3800 descending radially into the recessed crater via X brake descent
  const startR = HOME_PLANET_SPHERE.radius + 15;
  ship.x = HOME_PLANET_SPHERE.center.x + nx * startR;
  ship.y = HOME_PLANET_SPHERE.center.y + ny * startR;
  ship.z = HOME_PLANET_SPHERE.center.z + nz * startR;
  ship.vx = -nx * 50;
  ship.vy = -ny * 50;
  ship.vz = -nz * 50;
  ship.grounded = false;

  for (let tick = 0; tick < 180 && !ship.grounded; tick++) {
    sim.input(p.id, { ...idleInput(tick + 1), brake: true });
    sim.tick();
  }
  const fx = ship.x - HOME_PLANET_SPHERE.center.x;
  const fy = ship.y - HOME_PLANET_SPHERE.center.y;
  const fz = ship.z - HOME_PLANET_SPHERE.center.z;
  const finalR = Math.hypot(fx, fy, fz);
  const expectedFloor = homeSphereRadiusAt(fx / finalR, fy / finalR, fz / finalR) + 2;
  assert.equal(ship.grounded, true, "ship must reach and land on recessed crater floor");
  assert.ok(
    finalR < HOME_PLANET_SPHERE.radius - 20,
    `ship must descend past R=3800 into crater (finalR=${finalR.toFixed(1)}, expected ~${expectedFloor.toFixed(1)})`,
  );
  assert.ok(Math.abs(finalR - expectedFloor) < 0.05, `expected landing at ${expectedFloor}, got ${finalR}`);
  sim.dispose();
});
