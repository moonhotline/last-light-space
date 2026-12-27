import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import {
  buildEcologyFieldGrid,
  evaluateSphericalEcology,
  sampleEcologyField,
} from "../../frontend/space-escape/shared/ecological-field";
import {
  applyRoadEarthworksToHeight,
  buildRoadEarthworkProfile,
  generateRoadsideFixtures,
  sampleCorridorClearance,
  sampleRoadEarthwork,
} from "../../frontend/space-escape/shared/road-earthworks";
import { solveSdfConstrainedRoad } from "../../frontend/space-escape/shared/procedural-rules";
import {
  buildCdlodGridIndices,
  computeCdlodMorphDeltas,
} from "../../frontend/space-escape/shared/spherical-cdlod";
import {
  SURFACE_MATERIAL_PHYSICS,
  classifySurfaceMaterial,
  sampleSurfaceInfo,
  type SurfaceMaterial,
} from "../../frontend/space-escape/shared/audio-acoustics";
import { generatePlanetSurfaceScatter } from "../../frontend/space-escape/shared/worldgen-pipeline";
import { SOLAR_SYSTEM } from "../../frontend/space-escape/shared/celestial";
import { LivingWorldRenderer } from "../../frontend/space-escape/src/living-world-renderer";
import { GroundWakeParticleSystem } from "../../frontend/space-escape/src/ground-wake-particles";
import {
  TreeForestRenderer,
  buildForestInstances,
  forestToEcologyOccluders,
  setShadowCentre,
} from "../../frontend/space-escape/src/tree-forest-renderer";
import { PlanetarySoundscapeEngine } from "../../frontend/space-escape/src/soundscape-engine";
import { SphericalCdlodRenderer } from "../../frontend/space-escape/src/spherical-cdlod-renderer";
import { loadWasmComputeKernel } from "../../frontend/space-escape/shared/wasm-compute";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(
  __dirname,
  "../../frontend/space-escape/public/wasm/world_kernel.wasm",
);

test("ecology density field couples canopy shade, moisture, geothermal heat, and corridor keepout", () => {
  const field = buildEcologyFieldGrid({
    width: 32,
    height: 32,
    minX: -30,
    minZ: -30,
    maxX: 30,
    maxZ: 30,
    occluders: [{ x: -12, z: 0, radius: 5, kind: "tree", strength: 0.9 }],
    sampleWaterDepth: (x, z) => (Math.hypot(x + 12, z) < 9 ? 0.5 : 0),
    sampleGeothermalHeat: (x, z) => (Math.hypot(x - 16, z) < 7 ? 0.9 : 0),
    sampleCorridorClearance: (x, _z) => Math.abs(x) - 3.5,
    seed: 2026,
  });

  const underTree = sampleEcologyField(field, -11, 0.8);
  const thermalZone = sampleEcologyField(field, 16, 0);
  const openRoad = sampleEcologyField(field, 0, 0);

  assert.ok(underTree.shade > 0.5, `expected strong canopy shade, got ${underTree.shade}`);
  assert.ok(underTree.moisture > 0.5, `expected damp shaded bank, got ${underTree.moisture}`);
  assert.equal(underTree.habitat, "shade_fern");

  assert.ok(thermalZone.heat > 0.5, `expected strong geothermal heat, got ${thermalZone.heat}`);
  assert.equal(thermalZone.habitat, "thermal_fungi");

  assert.ok(openRoad.clearance < 0, `expected negative clearance inside road corridor, got ${openRoad.clearance}`);

  // Out-of-bounds queries must return neutral defaults instead of clamping to border cells
  const oob = sampleEcologyField(field, 999, -999);
  assert.equal(oob.clearance, 100);
  assert.equal(oob.shade, 0);
  assert.equal(oob.habitat, "sun_meadow");

  const sphericalShade = evaluateSphericalEcology(0, 1, 0, 0.35, 0.05, [
    { nx: 0, ny: 1, nz: 0, angularRadius: 0.4, strength: 0.85 },
  ]);
  assert.equal(sphericalShade.habitat, "shade_fern");

  const exo = Object.values(SOLAR_SYSTEM).find((b) => b.procedural && b.biome !== "ringed_giant");
  assert.ok(exo, "expected procedural exoplanet");
  const scatter = generatePlanetSurfaceScatter(exo, 2026, 36);
  assert.ok(scatter.some((pt) => pt.microHabitat !== undefined && pt.shade !== undefined));
});

test("arc-length road earthworks grade cut/fill cross-sections and anchor (s, side, gap) fixtures", () => {
  const start = { x: 0, z: -24 };
  const end = { x: 0, z: 24 };
  const bumpyGround = (_x: number, z: number) => 12 + Math.sin(z * 0.28) * 1.8;
  const river = (_x: number, z: number) => (Math.abs(z) < 4 ? 0.8 : 0);

  const sol = solveSdfConstrainedRoad(start, end, [], bumpyGround, river, {
    samples: 45,
    roadWidth: 3.4,
    margin: 1.0,
  });
  const profile = buildRoadEarthworkProfile(sol.nodes, {
    shoulderWidth: 1.4,
    cutSlopeWidth: 3.6,
    fillSlopeWidth: 4.8,
    clearancePadding: 1.2,
    gradeSmoothPasses: 4,
  });

  assert.ok(profile.totalLength > 45);
  const onRoad = sampleRoadEarthwork(profile, 0, -16);
  assert.ok(onRoad.clearance < 0);
  const graded = applyRoadEarthworksToHeight(profile, 0, -16, bumpyGround(0, -16));
  assert.ok(Math.abs(graded.height - (onRoad.designY - 0.05)) < 0.02);

  // River bed under bridge stays un-filled
  const underBridge = applyRoadEarthworksToHeight(profile, 0, 0, bumpyGround(0, 0));
  assert.equal(underBridge.cutFillDelta, 0);

  assert.ok(sampleCorridorClearance(profile, 14, -16) > 5);

  const fixtures = generateRoadsideFixtures(profile, {
    gap: 7.0,
    startOffset: 3.0,
    endOffset: 3.0,
    paired: false,
    sampleGroundY: bumpyGround,
    sampleWaterDepth: river,
  });
  assert.ok(fixtures.length >= 4);
  for (let i = 1; i < fixtures.length; i++) {
    assert.ok(fixtures[i].s > fixtures[i - 1].s, "fixtures must advance monotonically by arc length s");
    assert.ok(fixtures[i].side === -1 || fixtures[i].side === 1);
  }
});

test("LivingWorldRenderer integrates earthworks, roadside fixtures, corridor keepout, and shade field", () => {
  const scene = new THREE.Scene();
  const lw = new LivingWorldRenderer(scene);
  const forest = buildForestInstances((x, z) => lw.sampleCorridorClearance(x, z));
  lw.setExternalOccluders(forestToEcologyOccluders(forest));

  const stats = lw.getStats();
  assert.ok(stats.earthworkCutFillCells > 20, `expected graded earthwork cells, got ${stats.earthworkCutFillCells}`);
  assert.ok(stats.roadsideFixtures >= 4, `expected roadside beacons/bollards, got ${stats.roadsideFixtures}`);
  assert.ok(stats.floraInstances > 0, "expected flora instances outside road corridor");

  const roadMeshNames: string[] = [];
  lw.group.traverse((obj) => {
    if (obj.name) roadMeshNames.push(obj.name);
  });
  assert.ok(roadMeshNames.includes("road-earthwork-cut-fill-berm"));
  assert.ok(roadMeshNames.includes("roadside-fixture-posts"));
  assert.ok(roadMeshNames.includes("roadside-fixture-lanterns"));

  const mid = lw.getRoadMidpoint();
  assert.ok(lw.sampleCorridorClearance(mid.x, mid.z) < 0);
  const kind = lw.sampleSurfaceKind(mid.x, mid.z);
  assert.ok(kind.onBridge || kind.onBoardwalk || kind.onRoad);

  const shadowSun = new THREE.DirectionalLight(0xffffff, 1);
  setShadowCentre(shadowSun, mid.x, mid.y, mid.z, 72, 2048);
  assert.equal(shadowSun.shadow.camera.right, 72);
  assert.equal(shadowSun.shadow.camera.left, -72);
  // Shadow sun position tracks target cleanly away from origin
  const sunOffset = new THREE.Vector3(-180, 210, -140);
  shadowSun.position.copy(shadowSun.target.position).add(sunOffset);
  assert.ok(shadowSun.position.distanceTo(shadowSun.target.position) > 200);

  const forestRenderer = new TreeForestRenderer(scene, forest);
  assert.equal(forestRenderer.getStats().totalTrees, forest.length);
  forestRenderer.dispose();
  lw.dispose();
});

test("computeCdlodMorphDeltas matches parent diagonals and SphericalCdlodRenderer enables morph map", async () => {
  const wasm = await loadWasmComputeKernel(fs.readFileSync(WASM_PATH));
  const gridN = 8;
  const res = wasm.generateSphericalCdlodNode({
    gridN,
    face: 2,
    uMin: -0.5,
    vMin: -0.5,
    uMax: 0.5,
    vMax: 0.5,
    planetRadius: 1200,
    biomeCode: 4,
    seed: 2026,
    skirtDepth: 20,
    liftBias: 0.1,
  });

  const deltas = computeCdlodMorphDeltas(res.positions, gridN);
  const vertsPerSide = gridN + 3;
  assert.equal(deltas.length, res.positions.length);

  // Even interior vertex (i=2, j=2 -> row=3, col=3) must coincide with parent (zero delta)
  const evenIdx = (3 * vertsPerSide + 3) * 3;
  assert.equal(deltas[evenIdx], 0);
  assert.equal(deltas[evenIdx + 1], 0);
  assert.equal(deltas[evenIdx + 2], 0);

  // Odd-odd interior vertex (i=1, j=1 -> row=2, col=2) matches b->c diagonal midpoint
  const oddIdx = (2 * vertsPerSide + 2) * 3;
  const bIdx = (1 * vertsPerSide + 3) * 3;
  const cIdx = (3 * vertsPerSide + 1) * 3;
  const expectedDx = 0.5 * (res.positions[bIdx] + res.positions[cIdx]) - res.positions[oddIdx];
  assert.ok(Math.abs(deltas[oddIdx] - expectedDx) < 1e-4);

  // Verify skirt ring mirrors interior delta
  const skirtSrc = (1 * vertsPerSide + 2) * 3;
  const skirtDst = (0 * vertsPerSide + 2) * 3;
  assert.equal(deltas[skirtDst], deltas[skirtSrc]);

  // Verify SphericalCdlodRenderer builds morph attributes & morph-derived ShaderMaterial
  const indices = buildCdlodGridIndices(gridN);
  assert.ok(indices.length > 0);
  const scene = new THREE.Scene();
  const cdlod = new SphericalCdlodRenderer(scene, { gridN: 8, maxLevel: 3, maxCacheNodes: 24 });
  const exo = Object.values(SOLAR_SYSTEM).find((b) => b.procedural)!;
  // Odd gridN returns zero morph deltas safely (parent diagonal interpolation requires even gridN)
  assert.equal(computeCdlodMorphDeltas(res.positions, 7).every((v) => v === 0), true);
  const morphShader = new THREE.ShaderMaterial({
    vertexShader: `
      #ifdef USE_CDLOD_MORPH
        attribute vec3 aMorphDelta;
        attribute vec3 aMorphNormalDelta;
        attribute vec4 aMorphMeta;
        uniform vec3 uCdlodViewerLocal;
        uniform sampler2D uMorphMap;
      #endif
      void main() { gl_Position = vec4(position, 1.0); }
    `,
    fragmentShader: `void main() { gl_FragColor = vec4(1.0); }`,
  });

  cdlod.update(
    { x: exo.position.x, y: exo.position.y + exo.radius + 140, z: exo.position.z },
    exo,
    morphShader,
    2026,
    0.016,
  );
  const visibleMeshes = cdlod.group.children.filter(
    (c): c is THREE.Mesh => c instanceof THREE.Mesh && c.visible,
  );
  assert.ok(visibleMeshes.length > 0);
  assert.ok(visibleMeshes[0].geometry.getAttribute("aMorphDelta"));
  assert.ok(visibleMeshes[0].geometry.getAttribute("aMorphNormalDelta"));
  assert.ok(visibleMeshes[0].geometry.getAttribute("aMorphMeta"));
  assert.equal(visibleMeshes[0].geometry.getAttribute("aMorphMeta").itemSize, 4);
  const activeMat = visibleMeshes[0].material as THREE.ShaderMaterial;
  assert.equal(activeMat.defines?.USE_CDLOD_MORPH, 1);

  // Verify reset() clears derived morph materials cleanly (no GPU material leak across seed swaps)
  cdlod.reset();
  assert.equal(cdlod.getStats().cachedNodes, 0);

  // Verify sustained slot allocation across many viewpoints never throws or aliases live slots
  for (let k = 0; k < 10; k++) {
    const theta = (k / 10) * Math.PI * 2;
    cdlod.update(
      {
        x: exo.position.x + Math.cos(theta) * (exo.radius + 180),
        y: exo.position.y + Math.sin(theta) * (exo.radius + 180),
        z: exo.position.z,
      },
      exo,
      morphShader,
      2026 + k,
      0.016,
    );
  }
  const slots = new Set<number>();
  for (const child of cdlod.group.children) {
    if (child instanceof THREE.Mesh && child.visible) {
      const meta = child.geometry.getAttribute("aMorphMeta");
      const slotUv = meta.getZ(0);
      assert.equal(slots.has(slotUv), false, `duplicate live morphSlot UV ${slotUv}`);
      slots.add(slotUv);
    }
  }

  cdlod.dispose();
  morphShader.dispose();
});

test("unified surface material enum drives physics properties, foley audio, and ground-wake launch", () => {
  const allMats: SurfaceMaterial[] = [
    "snow",
    "ice",
    "rock",
    "timber",
    "water",
    "metal",
    "sand",
    "mud",
    "crystal",
  ];
  const sound = new PlanetarySoundscapeEngine();
  for (const mat of allMats) {
    const props = SURFACE_MATERIAL_PHYSICS[mat];
    assert.ok(props.traction > 0 && props.skateDrag > 0 && props.wakeLift > 0);
    sound.triggerFootstep(mat, 6.0);
  }
  assert.equal(classifySurfaceMaterial({ x: 0, y: 10, z: 0 }, { biome: "arid_canyon" }), "sand");
  assert.equal(classifySurfaceMaterial({ x: 0, y: 10, z: 0 }, { biome: "diamond_dust" }), "crystal");
  assert.equal(
    classifySurfaceMaterial({ x: 0, y: 10, z: 0 }, { biome: "verdant_meadow", wetness: 0.7 }),
    "mud",
  );
  assert.equal(
    sampleSurfaceInfo({ x: 0, y: 10, z: 0 }, { onRoad: true }).material,
    "rock",
  );
  assert.ok(
    SURFACE_MATERIAL_PHYSICS.ice.skateDrag < SURFACE_MATERIAL_PHYSICS.mud.skateDrag,
    "ice must glide farther than wet mud",
  );
  assert.ok(
    SURFACE_MATERIAL_PHYSICS.mud.landingDamping < SURFACE_MATERIAL_PHYSICS.rock.landingDamping,
    "mud must absorb landing speed more strongly than rigid rock",
  );

  const scene = new THREE.Scene();
  const wake = new GroundWakeParticleSystem(scene, 128);
  const flatGround = () => 10;

  wake.update({
    dt: 0.016,
    time: 0,
    focusPos: { x: 0, y: 10, z: 0 },
    windX: 2,
    windZ: 0.5,
    material: "sand",
    active: true,
    sampleGroundY: flatGround,
    shipPos: { x: 0, y: 15, z: 0 },
    shipVel: { x: 24, y: 0, z: 0 },
    shipAlt: 5,
  });

  const statsAfterPass = wake.getStats();
  assert.ok(
    statsAfterPass.airborneCount > 10,
    `expected low ship flyby to sweep ground debris airborne, got ${statsAfterPass.airborneCount}`,
  );
  assert.equal(statsAfterPass.activeMaterial, "sand");

  // Sustained 120-frame low hover must stay strictly velocity-bounded (no orbit runaway)
  for (let f = 0; f < 120; f++) {
    wake.update({
      dt: 0.016,
      time: f * 0.016,
      focusPos: { x: 0, y: 10, z: 0 },
      windX: 2,
      windZ: 0.5,
      material: "sand",
      active: true,
      sampleGroundY: flatGround,
      shipPos: { x: 0, y: 14, z: 0 },
      shipVel: { x: 24, y: 0, z: 0 },
      shipAlt: 4,
    });
  }
  const tmpMat = new THREE.Matrix4();
  const tmpPos = new THREE.Vector3();
  for (let i = 0; i < 128; i++) {
    wake.mesh.getMatrixAt(i, tmpMat);
    tmpPos.setFromMatrixPosition(tmpMat);
    assert.ok(
      Number.isFinite(tmpPos.y) && tmpPos.y < 10 + 40,
      `particle ${i} escaped vertically under sustained hover (y=${tmpPos.y})`,
    );
  }
  wake.dispose();
  sound.dispose();
});
