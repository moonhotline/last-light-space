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
  type PlanetMatterState,
} from "../../frontend/space-escape/shared/celestial";
import {
  EXOPLANET_MAX_RELIEF_FRAC,
  EXOPLANET_MIN_RELIEF_FRAC,
  exoplanetRelief,
} from "../../frontend/space-escape/shared/cosmos-genesis";
import { buildProceduralPlanetMaterial } from "../../frontend/space-escape/src/celestial-visuals";
import {
  buildCloudSeaEyeLandmark,
  buildCloudSeaUpperDeckMaterial,
} from "../../frontend/space-escape/src/cloud-sea-visuals";
import {
  SALT_PLATEAU_BIOME_INDEX,
  SALT_PLATEAU_GROUND_MEAN,
  SALT_PLATEAU_ROCK_MEAN,
  buildSaltPlateauSurveyMarker,
  buildSaltPlateauWaterMesh,
} from "../../frontend/space-escape/src/salt-plateau-visuals";
import { InterplanetarySystem } from "../../frontend/space-escape/src/interplanetary";
import { LocalTerrainPatch } from "../../frontend/space-escape/src/local-terrain-patch";
import { PlanetPoiRenderer } from "../../frontend/space-escape/src/planet-poi-renderer";
import type { PlanetPoiKind } from "../../frontend/space-escape/shared/planet-topology";
import { tickShip } from "../../frontend/space-escape/shared/adventure";
import { initPhysics } from "../../frontend/space-escape/shared/physics";
import { Simulation } from "../../frontend/space-escape/shared/simulation";
import { idleInput } from "../../frontend/space-escape/shared/types";

await initPhysics();

test("seeded cosmos covers all 6 matter states and 13 procedural biomes and reshapes on seed switch", () => {
  const base = Object.values(BASE_SOLAR_SYSTEM);
  const s2026 = Object.values(generateSeededPlanets(2026, base, DEFAULT_PROCEDURAL_PLANET_COUNT));
  const s4096 = Object.values(generateSeededPlanets(4096, base, DEFAULT_PROCEDURAL_PLANET_COUNT));

  assert.equal(s2026.length, 18);
  assert.equal(s4096.length, 18);

  const states = new Set(s2026.map((b) => b.matterState));
  const expectedStates: PlanetMatterState[] = [
    "gaseous",
    "liquid",
    "solid",
    "meadow",
    "sulfur_lava",
    "glacial",
  ];
  for (const st of expectedStates) {
    assert.ok(states.has(st), `missing expected matterState "${st}"`);
  }

  const biomes = new Set(s2026.map((b) => b.biome));
  assert.equal(biomes.size, 13, `expected all 13 procedural biomes, got ${biomes.size}`);
  assert.ok(biomes.has("verdant_meadow"), "expected dedicated verdant_meadow biome");
  assert.ok(biomes.has("sulfuric_geyser"), "expected Pyro sulfuric_geyser biome");
  assert.ok(biomes.has("cryo_ice"), "expected MicroTech cryo_ice biome");
  assert.ok(biomes.has("cloud_sea"), "expected dedicated cloud_sea planetary cloud sea biome");
  assert.ok(biomes.has("diamond_dust"), "expected dedicated diamond_dust mineral glint biome");
  assert.ok(biomes.has("salt_plateau"), "expected dedicated salt_plateau saline highland biome");

  // Switching seed from 2026 to 4096 reshapes world distribution, biome assignments & harmonic palettes
  const changedPositions = s2026.filter(
    (b, i) => b.position.x !== s4096[i].position.x || b.biome !== s4096[i].biome,
  );
  assert.ok(changedPositions.length >= 16, "seed switch must reshape procedural worlds");

  const cryoA = s2026.find((b) => b.biome === "cryo_ice")!;
  const cryoB = s4096.find((b) => b.biome === "cryo_ice")!;
  assert.notEqual(cryoA.color, cryoB.color, "same biome across seeds must vary harmonic surface palette");
});

test("exoplanetRelief produces bounded ground-scale topography across meadow, Pyro sulfur, and MicroTech glacial biomes", () => {
  for (const biome of ["verdant_meadow", "sulfuric_geyser", "cryo_ice", "volcanic", "arid_canyon", "cloud_sea", "diamond_dust", "salt_plateau"] as const) {
    const body = { procedural: true, radius: 520, seed: 4096, biome };
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (let i = 0; i < 64; i++) {
      const phi = (i / 64) * Math.PI * 2;
      const theta = ((i * 19) % 64) / 64 * Math.PI - Math.PI / 2;
      const nx = Math.cos(theta) * Math.cos(phi);
      const ny = Math.sin(theta);
      const nz = Math.cos(theta) * Math.sin(phi);
      const r = exoplanetRelief(body, nx, ny, nz);
      assert.ok(
        r >= body.radius * EXOPLANET_MIN_RELIEF_FRAC - 1e-6 &&
          r <= body.radius * EXOPLANET_MAX_RELIEF_FRAC + 1e-6,
        `${biome} relief ${r} out of bounds`,
      );
      minVal = Math.min(minVal, r);
      maxVal = Math.max(maxVal, r);
    }
    assert.ok(maxVal - minVal > 12, `${biome} should have visible topographic span > 12 m, got ${maxVal - minVal}`);
  }
});

test("buildProceduralPlanetMaterial wires Triplanar PBR detail, radar scan uniforms, verdant_meadow, and monotonic GLSL smoothstep", () => {
  const base = Object.values(BASE_SOLAR_SYSTEM);
  const planets = Object.values(generateSeededPlanets(2026, base, DEFAULT_PROCEDURAL_PLANET_COUNT));
  const meadow = planets.find((b) => b.biome === "verdant_meadow")!;
  assert.ok(meadow);

  const mat = buildProceduralPlanetMaterial(meadow);
  assert.equal(mat.uniforms.biome.value, 9);
  assert.ok(mat.uniforms.uDetailAlbedo.value instanceof THREE.Texture);
  assert.ok(mat.uniforms.uDetailNormal.value instanceof THREE.Texture);
  assert.equal(typeof mat.uniforms.uTime.value, "number");
  assert.equal(typeof mat.uniforms.uScanTime.value, "number");
  assert.ok(mat.uniforms.uScanOrigin.value instanceof THREE.Vector3);
  assert.ok(mat.uniforms.uAmbientOrigin.value instanceof THREE.Vector3);

  // Verify no inverted GLSL smoothstep(hi, lo, x) and no pow(abs(n), ...) Metal NaN hazard
  const smoothstepRegex = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
  let match: RegExpExecArray | null;
  while ((match = smoothstepRegex.exec(mat.fragmentShader)) !== null) {
    const lo = Number(match[1]);
    const hi = Number(match[2]);
    assert.ok(lo < hi, `inverted GLSL smoothstep(${lo}, ${hi}, ...) found`);
  }
  assert.equal(mat.fragmentShader.includes("pow(abs("), false, "triplanar weights must avoid pow(abs(0), 4) NaN hazard");
  assert.ok(mat.fragmentShader.includes("triplanarBumpDelta"), "must project tangent-space (rg) bumps without +Z world bias");
  assert.equal(
    mat.fragmentShader.includes("#include <tonemapping_fragment>"),
    false,
    "procedural planet shader must output linear HDR for EffectComposer + OutputPass",
  );
  assert.equal(
    mat.fragmentShader.includes("#include <colorspace_fragment>"),
    false,
    "procedural planet shader must leave sRGB encoding to OutputPass",
  );
  mat.dispose();

  // Verify fixed cloud_sea (biome 10), diamond_dust (biome 11), and salt_plateau (biome 12) hero worlds persist across syncCosmosSeed
  syncCosmosSeed(4096);
  assert.ok(SOLAR_SYSTEM.cloud_sea, "cloud_sea hero world must persist across syncCosmosSeed");
  assert.ok(SOLAR_SYSTEM.diamond_dust, "diamond_dust hero world must persist across syncCosmosSeed");
  assert.ok(SOLAR_SYSTEM.salt_plateau, "salt_plateau hero world must persist across syncCosmosSeed");
  syncCosmosSeed(DEFAULT_COSMOS_SEED);
  const ddHero = SOLAR_SYSTEM.diamond_dust;
  assert.ok(ddHero && ddHero.procedural && ddHero.biome === "diamond_dust");
  const ddMat = buildProceduralPlanetMaterial(ddHero);
  assert.equal(ddMat.uniforms.biome.value, 11);
  assert.ok(ddMat.fragmentShader.includes("ddEvalPackedFlakeBed"));
  assert.ok(ddMat.fragmentShader.includes("ddMineralPigment"));
  assert.equal(ddMat.fragmentShader.includes("pow(abs("), false);
  ddMat.dispose();
  const cloudHero = SOLAR_SYSTEM.cloud_sea;
  assert.ok(cloudHero && cloudHero.procedural && cloudHero.biome === "cloud_sea" && cloudHero.hasClouds);
  const csMat = buildProceduralPlanetMaterial(cloudHero);
  assert.equal(csMat.uniforms.biome.value, 10);
  assert.equal(typeof csMat.uniforms.uCloudSeaPaletteMix.value, "number");
  assert.ok(csMat.fragmentShader.includes("csNoise3"));
  assert.ok(csMat.fragmentShader.includes("CS_ROT3"));
  assert.ok(csMat.fragmentShader.includes("csFbm4Rot"));
  assert.ok(csMat.fragmentShader.includes("csFbm6Custom"));
  assert.ok(csMat.fragmentShader.includes("csShadeCloudSea"));
  assert.ok(csMat.fragmentShader.includes("fwidth(phaseA)"));
  assert.equal(csMat.fragmentShader.includes("pow(abs("), false);
  csMat.dispose();

  // Verify standalone cloud_sea upper deck & Gilded Eye landmark shaders satisfy GLSL safety checks
  const deckMat = buildCloudSeaUpperDeckMaterial({ seed: cloudHero.seed });
  const eyeMesh = buildCloudSeaEyeLandmark(cloudHero, cloudHero.landmarks[0]);
  const eyeMat = eyeMesh.material as THREE.ShaderMaterial;
  for (const [label, src] of [
    ["upperDeck", deckMat.fragmentShader],
    ["gildedEye", eyeMat.fragmentShader],
  ] as const) {
    assert.equal(src.includes("pow(abs("), false, `${label} must avoid pow(abs(...)) NaN hazard`);
    let m: RegExpExecArray | null;
    smoothstepRegex.lastIndex = 0;
    while ((m = smoothstepRegex.exec(src)) !== null) {
      assert.ok(Number(m[1]) < Number(m[2]), `${label} has inverted smoothstep(${m[1]}, ${m[2]}, ...)`);
    }
  }
  assert.ok(eyeMat.fragmentShader.includes("r > 1e-4"), "Gilded Eye must guard atan(0, 0) against NaN");
  deckMat.dispose();
  eyeMesh.geometry.dispose();
  eyeMat.dispose();

  // Verify fixed salt_plateau hero world exposes biome 12 shader, mean-normalized CC0 textures,
  // dual-scale rotated breakup, fwidth track AA, saline lake shell, and sci-fi survey ribbon markers
  const saltHero = SOLAR_SYSTEM.salt_plateau;
  assert.ok(saltHero && saltHero.procedural && saltHero.biome === "salt_plateau");
  assert.ok(SALT_PLATEAU_GROUND_MEAN.x > 0 && SALT_PLATEAU_ROCK_MEAN.x > 0);
  const spMat = buildProceduralPlanetMaterial(saltHero);
  assert.equal(spMat.uniforms.biome.value, SALT_PLATEAU_BIOME_INDEX);
  assert.equal(SALT_PLATEAU_BIOME_INDEX, 12);
  assert.ok(spMat.uniforms.uSaltGroundTex.value instanceof THREE.Texture);
  assert.ok(spMat.uniforms.uSaltRockTex.value instanceof THREE.Texture);
  assert.ok(spMat.fragmentShader.includes("SP_M_GROUND"));
  assert.ok(spMat.fragmentShader.includes("SP_M_ROCK"));
  assert.ok(spMat.fragmentShader.includes("SP_ROT2"));
  assert.ok(spMat.fragmentShader.includes("treadFw = fwidth(treadPhase)"));
  assert.ok(spMat.fragmentShader.includes("spShadeSaltPlateau"));
  assert.equal(spMat.fragmentShader.includes("pow(abs("), false);
  smoothstepRegex.lastIndex = 0;
  let spMatch: RegExpExecArray | null;
  while ((spMatch = smoothstepRegex.exec(spMat.fragmentShader)) !== null) {
    assert.ok(Number(spMatch[1]) < Number(spMatch[2]), `salt_plateau has inverted smoothstep(${spMatch[1]}, ${spMatch[2]}, ...)`);
  }
  const lakeMesh = buildSaltPlateauWaterMesh(saltHero);
  const depthAttr = lakeMesh.geometry.getAttribute("aDepth");
  assert.ok(depthAttr && depthAttr.count > 0);
  let wetVerts = 0;
  let dryVerts = 0;
  for (let i = 0; i < depthAttr.count; i++) {
    if (depthAttr.getX(i) > 0) wetVerts++;
    else dryVerts++;
  }
  assert.ok(wetVerts > 50, `expected recessed saline lake basins (>50 wet vertices), got ${wetVerts}`);
  assert.ok(dryVerts > 50, `expected dry highland plateau (>50 dry vertices), got ${dryVerts}`);
  const markerGroup = buildSaltPlateauSurveyMarker(saltHero, saltHero.landmarks[0]);
  assert.ok(markerGroup.children.length >= 3, "expected wind-survey ribbon banners on survey marker");
  const lakeMat = lakeMesh.material as THREE.ShaderMaterial;
  assert.equal(lakeMat.fragmentShader.includes("pow(abs("), false);
  smoothstepRegex.lastIndex = 0;
  while ((spMatch = smoothstepRegex.exec(lakeMat.fragmentShader)) !== null) {
    assert.ok(Number(spMatch[1]) < Number(spMatch[2]), `saline lake has inverted smoothstep(${spMatch[1]}, ${spMatch[2]}, ...)`);
  }
  spMat.dispose();
  lakeMesh.geometry.dispose();
  lakeMat.dispose();
  markerGroup.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      if (child.material instanceof THREE.Material) child.material.dispose();
    }
  });
});

test("LocalTerrainPatch projects onto exact spherical relief, triggers radar scan pulses, and resets cleanly on seed swap", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(2026);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 30000);
  const sys = new InterplanetarySystem(scene, camera);

  const exo = SOLAR_SYSTEM.exo_1;
  assert.ok(exo && exo.procedural);
  const landing = exo.landingSite;

  // Step right at exo_1 landing site -> local high-density terrain patch activates
  sys.step(0.5, { ...landing, planet: exo.id });
  assert.equal(sys.localTerrainPatch.mesh.visible, true);
  assert.equal(sys.localTerrainPatch.activePlanetId, exo.id);

  // Center vertex must sit within 0.25 m of canonical celestialSurfaceRadiusAt() AND face outward
  const posAttr = sys.localTerrainPatch.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
  const nrmAttr = sys.localTerrainPatch.mesh.geometry.getAttribute("normal") as THREE.BufferAttribute;
  const midIdx = Math.floor(posAttr.count / 2);
  const vx = posAttr.getX(midIdx);
  const vy = posAttr.getY(midIdx);
  const vz = posAttr.getZ(midIdx);
  const vLen = Math.hypot(vx, vy, vz);
  const expectedR = celestialSurfaceRadiusAt(exo, vx / vLen, vy / vLen, vz / vLen);
  assert.ok(Math.abs(vLen - expectedR) < 0.25, `local terrain vertex radius ${vLen} deviated from canonical ${expectedR}`);
  const outwardDot =
    (nrmAttr.getX(midIdx) * vx + nrmAttr.getY(midIdx) * vy + nrmAttr.getZ(midIdx) * vz) / vLen;
  assert.ok(outwardDot > 0.5, `local terrain patch winding must face outward (got dot=${outwardDot})`);

  // Trigger radar scan pulse -> updates shared ShaderMaterial uniforms
  const pulsedId = sys.triggerScanPulse(landing, exo.id);
  assert.equal(pulsedId, exo.id);
  const mat = sys.planets.get(exo.id)!.surfaceMesh.material as THREE.ShaderMaterial;
  assert.equal(mat.uniforms.uTime.value, 0.5);
  assert.equal(mat.uniforms.uScanTime.value, 0.5);
  assert.equal(mat.uniforms.uScanOrigin.value.x, landing.x);

  // Switch cosmos seed -> local terrain patch safely detaches before old materials dispose
  sys.syncCosmosSeed(4096);
  assert.equal(sys.localTerrainPatch.mesh.visible, false);
  assert.equal(sys.localTerrainPatch.activePlanetId, null);

  // Standalone patch hides cleanly in deep space
  const standalone = new LocalTerrainPatch(scene);
  standalone.update({ x: exo.position.x, y: exo.position.y + exo.radius + 900, z: exo.position.z }, exo, mat, 4096);
  assert.equal(standalone.mesh.visible, false);
  standalone.dispose();
});

test("PlanetPoiRenderer mounts biome GLTF scatter without primitives and adapts atmospheric particles", (t) => {
  t.after(() => syncCosmosSeed(DEFAULT_COSMOS_SEED));
  syncCosmosSeed(4096);

  const scene = new THREE.Scene();
  const renderer = new PlanetPoiRenderer(scene);
  const exo = SOLAR_SYSTEM.exo_1;
  const emptyTemplates = new Map<PlanetPoiKind, THREE.Object3D>();

  // Before templates load: zero synthetic meshes, atmospheric particles active near surface
  renderer.update(exo.landingSite, exo.id, 4096, emptyTemplates, 1.0);
  let meshCount = 0;
  renderer.group.traverse((o) => {
    if (o instanceof THREE.Mesh) meshCount++;
  });
  assert.equal(meshCount, 0, "PlanetPoiRenderer must never synthesize primitive fallback meshes");
  assert.equal(renderer.atmoParticles.visible, true);

  // Once mineral template hydrates: biome scatter mounts 18 real cloned rock/crystal clusters
  const mineralTemplate = new THREE.Group();
  mineralTemplate.add(new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshStandardMaterial()));
  const hydrated = new Map<PlanetPoiKind, THREE.Object3D>([["mineral_grove", mineralTemplate]]);
  renderer.update(exo.landingSite, exo.id, 4096, hydrated, 2.0);
  const sc = renderer.scatter.get(exo.id);
  assert.ok(sc && sc.hydrated && sc.group.children.length === 18, "expected 18 seeded GLTF scatter clusters");

  // All 18 scatter rocks must remain clustered around landingSite (no scratch-vector random walk)
  for (const pivot of sc.group.children) {
    const distToLanding = Math.hypot(
      pivot.position.x - exo.landingSite.x,
      pivot.position.y - exo.landingSite.y,
      pivot.position.z - exo.landingSite.z,
    );
    assert.ok(
      distToLanding >= 12 && distToLanding <= 155,
      `scatter rock drifted outside landing habitat band (dist=${distToLanding.toFixed(1)} m)`,
    );
  }

  renderer.dispose();
});

test("ship handling tuning gives agile fighter turn-carving and decisive retro-brake over heavy cruiser", (t) => {
  const sim = new Simulation(2026);
  t.after(() => sim.dispose());
  const pilot = sim.add("pilot");
  sim.start(pilot.id);
  const ship = sim.s.adventure.ship;
  ship.seats[0] = pilot.id;
  pilot.seat = 0;

  const measureAgility = (kind: "light_fighter" | "intergalactic") => {
    Object.assign(ship, {
      kind,
      repaired: true,
      grounded: false,
      x: 0,
      y: 260,
      z: 0,
      vx: 0,
      vy: 0,
      vz: -90,
      yaw: 0,
      yawVelocity: 0,
      bank: 0,
      pitch: 0,
    });
    const inputs = new Map([[pilot.id, { ...idleInput(), forward: 1, yaw: 0.9 }]]);
    for (let k = 0; k < 20; k++) tickShip(sim, inputs);
    const turnedYaw = ship.yaw;
    const speedBeforeBrake = Math.hypot(ship.vx, ship.vz);
    inputs.set(pilot.id, { ...idleInput(), brake: true, yaw: ship.yaw });
    for (let k = 0; k < 20; k++) tickShip(sim, inputs);
    const speedAfterBrake = Math.hypot(ship.vx, ship.vz);
    return { turnedYaw, brakeDrop: speedBeforeBrake - speedAfterBrake };
  };

  const fighter = measureAgility("light_fighter");
  const cruiser = measureAgility("intergalactic");
  assert.ok(fighter.turnedYaw > cruiser.turnedYaw * 1.4, "light fighter must turn significantly more crisply than cruiser");
  assert.ok(fighter.brakeDrop > 45, `retro-brake must decisively arrest speed, got drop=${fighter.brakeDrop.toFixed(1)}`);
});
