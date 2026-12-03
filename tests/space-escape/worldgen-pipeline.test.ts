import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_COSMOS_SEED,
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  syncCosmosSeed,
} from "../../frontend/space-escape/shared/celestial";
import {
  evaluatePlanetWeather,
  generatePlanetSurfaceScatter,
  runWorldGenPipeline,
  samplePlanetClimate,
} from "../../frontend/space-escape/shared/worldgen-pipeline";

test("6-stage WorldGen pipeline executes deterministically and populates expanded cosmos manifest", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  const m1 = runWorldGenPipeline(4242);
  const m2 = runWorldGenPipeline(4242);
  const m3 = runWorldGenPipeline(9876);

  assert.deepEqual(m1, m2, "identical seeds must produce identical 6-stage pipeline manifests");
  assert.equal(m1.stages.length, 6, "pipeline must report all 6 stages");
  assert.deepEqual(
    m1.stages.map((s) => s.id),
    [
      "star_system",
      "planet_morphology",
      "climate_geophysics",
      "biome_matrix",
      "flora_geology",
      "weather_and_pois",
    ],
  );
  assert.ok(m1.proceduralBodies >= 16, `expected >=16 procedural bodies, got ${m1.proceduralBodies}`);
  assert.notEqual(m1.seed, m3.seed);
});

test("procedural exoplanets exhibit real undulating hills/craters and multiple distinct sub-biomes", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(2026);
  const landableExos = Object.values(SOLAR_SYSTEM).filter(
    (b) => b.procedural && b.landable !== false && b.biome !== "ringed_giant",
  );
  assert.ok(landableExos.length >= 10);

  let multiBiomeCount = 0;
  for (const body of landableExos.slice(0, 6)) {
    const subBiomes = new Set<string>();
    let minElev = Infinity;
    let maxElev = -Infinity;
    for (let i = 0; i < 48; i++) {
      const y = 1 - ((i + 0.5) / 48) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const th = i * 2.399963229728653;
      const sample = samplePlanetClimate(body, Math.cos(th) * r, y, Math.sin(th) * r);
      subBiomes.add(sample.subBiome);
      minElev = Math.min(minElev, sample.elevationMeters);
      maxElev = Math.max(maxElev, sample.elevationMeters);
      assert.ok(Number.isFinite(sample.temperatureK) && sample.temperatureK >= 38);
      assert.ok(sample.moisture >= 0 && sample.moisture <= 1);
      assert.ok(sample.geothermalFlux >= 0 && sample.geothermalFlux <= 1);
    }
    assert.ok(maxElev - minElev > body.radius * 0.04, `${body.id} must have strong 3D relief`);
    if (subBiomes.size >= 2) multiBiomeCount++;
  }
  assert.ok(multiBiomeCount >= 5, `expected most exoplanets to have >=2 local sub-biomes, got ${multiBiomeCount}/6`);
});

test("Stage 4 scatter snaps flush to 3D planet crust and Stage 5 weather cycles deterministically", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(2026);
  const exo = Object.values(SOLAR_SYSTEM).find(
    (b) => b.procedural && b.landable !== false && b.biome !== "ringed_giant",
  )!;
  assert.ok(exo, "expected a landable rocky/terrestrial exoplanet");
  const scatter = generatePlanetSurfaceScatter(exo, 2026, 36);
  assert.equal(scatter.length, 36);

  for (const pt of scatter) {
    const dist = Math.hypot(pt.x - exo.position.x, pt.y - exo.position.y, pt.z - exo.position.z);
    const expectedR = celestialSurfaceRadiusAt(exo, pt.nx, pt.ny, pt.nz);
    assert.ok(Math.abs(dist - expectedR) < 1e-4, `scatter point ${pt.id} must sit flush on displaced crust`);
  }

  const regimes = new Set<string>();
  for (let sec = 0; sec < 360; sec += 20) {
    const w = evaluatePlanetWeather(exo, sec, 2026);
    regimes.add(w.regime);
    assert.ok(w.visibilityMeters >= 400 && w.visibilityMeters <= 2000);
    assert.ok(w.windSpeed >= 2 && w.windSpeed <= 30);
    assert.ok(w.intensity >= 0 && w.intensity <= 1);
  }
  assert.ok(regimes.size >= 2, "weather system must transition between clear and storm regimes over time");
});
