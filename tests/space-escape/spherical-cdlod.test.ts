import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import {
  biomeNameToCode,
  buildCdlodGridIndices,
  cubeFaceUvToUnitSphere,
  selectSphericalCdlodNodes,
  type CubeFace,
} from "../../frontend/space-escape/shared/spherical-cdlod";
import {
  createTsFallbackComputeKernel,
  loadWasmComputeKernel,
} from "../../frontend/space-escape/shared/wasm-compute";
import { celestialSurfaceRadiusAt, type ProceduralBiome } from "../../frontend/space-escape/shared/cosmos-genesis";
import { SOLAR_SYSTEM } from "../../frontend/space-escape/shared/celestial";
import { ComputeWorkerClient } from "../../frontend/space-escape/src/compute-worker";
import { SphericalCdlodRenderer } from "../../frontend/space-escape/src/spherical-cdlod-renderer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(
  __dirname,
  "../../frontend/space-escape/public/wasm/world_kernel.wasm",
);

const ALL_BIOMES: ProceduralBiome[] = [
  "volcanic",
  "arid_canyon",
  "cryo_ice",
  "oceanic",
  "emerald_biosphere",
  "verdant_meadow",
  "ringed_giant",
  "bioluminescent_jungle",
  "crystalline_tundra",
  "sulfuric_geyser",
  "cloud_sea",
  "diamond_dust",
  "salt_plateau",
];

test("C++20 WASM spherical CDLOD matches celestialSurfaceRadiusAt across all 13 biomes and 6 cube faces", async () => {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const wasm = await loadWasmComputeKernel(wasmBytes);
  const ts = createTsFallbackComputeKernel();
  assert.equal(wasm.backend, "cpp-wasm");

  const gridN = 12;
  const vertsPerSide = gridN + 3;
  const planetRadius = 1800;
  const skirtDepth = 28;
  const liftBias = 0.2;
  let globalMaxErr = 0;

  for (let bIdx = 0; bIdx < ALL_BIOMES.length; bIdx++) {
    const biome = ALL_BIOMES[bIdx];
    const biomeCode = biomeNameToCode(biome);
    assert.equal(biomeCode, bIdx);

    const face = (bIdx % 6) as CubeFace;
    const seed = 2026 + bIdx * 37;
    const params = {
      gridN,
      face,
      uMin: -0.5,
      vMin: -0.5,
      uMax: 0.5,
      vMax: 0.5,
      planetRadius,
      biomeCode,
      seed,
      skirtDepth,
      liftBias,
    };

    const resWasm = wasm.generateSphericalCdlodNode(params);
    const resTs = ts.generateSphericalCdlodNode(params);
    assert.equal(resWasm.positions.length, vertsPerSide * vertsPerSide * 3);
    assert.equal(resWasm.normals.length, vertsPerSide * vertsPerSide * 3);

    const bodyShape = { radius: planetRadius, procedural: true, biome, seed };
    for (let row = 0; row < vertsPerSide; row++) {
      const rv = row <= 1 ? 0 : row >= gridN + 1 ? 1 : (row - 1) / gridN;
      const v = params.vMin + rv * (params.vMax - params.vMin);
      for (let col = 0; col < vertsPerSide; col++) {
        const ru = col <= 1 ? 0 : col >= gridN + 1 ? 1 : (col - 1) / gridN;
        const u = params.uMin + ru * (params.uMax - params.uMin);
        const dir = cubeFaceUvToUnitSphere(face, u, v);
        const isSkirt = col === 0 || col === gridN + 2 || row === 0 || row === gridN + 2;
        const expectedR =
          celestialSurfaceRadiusAt(bodyShape, dir.x, dir.y, dir.z) +
          liftBias -
          (isSkirt ? skirtDepth : 0);

        const idx = (row * vertsPerSide + col) * 3;
        const px = resWasm.positions[idx];
        const py = resWasm.positions[idx + 1];
        const pz = resWasm.positions[idx + 2];
        const actualR = Math.hypot(px, py, pz);
        const err = Math.abs(actualR - expectedR);
        globalMaxErr = Math.max(globalMaxErr, err);

        // Verify WASM vs TS parity
        const tsDist = Math.hypot(
          px - resTs.positions[idx],
          py - resTs.positions[idx + 1],
          pz - resTs.positions[idx + 2],
        );
        assert.ok(tsDist < 0.05, `${biome} face=${face} wasm/ts mismatch=${tsDist}`);

        // Verify unit outward normal
        const nx = resWasm.normals[idx];
        const ny = resWasm.normals[idx + 1];
        const nz = resWasm.normals[idx + 2];
        const nLen = Math.hypot(nx, ny, nz);
        assert.ok(Math.abs(nLen - 1) < 1e-4, `normal must be unit length (got ${nLen})`);
        assert.ok(nx * dir.x + ny * dir.y + nz * dir.z > 0.35, `normal must point outward`);
      }
    }
  }

  assert.ok(
    globalMaxErr < 0.05,
    `WASM spherical CDLOD radius must match celestialSurfaceRadiusAt within 5cm (got ${globalMaxErr}m)`,
  );
});

test("buildCdlodGridIndices produces strict CCW outward triangles on all 6 cube faces", async () => {
  const wasm = await loadWasmComputeKernel(fs.readFileSync(WASM_PATH));
  const gridN = 8;
  const indices = buildCdlodGridIndices(gridN);
  assert.equal(indices.length, (gridN + 2) * (gridN + 2) * 6);

  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const triN = new THREE.Vector3();
  const center = new THREE.Vector3();

  for (let face = 0 as CubeFace; face < 6; face = (face + 1) as CubeFace) {
    const res = wasm.generateSphericalCdlodNode({
      gridN,
      face,
      uMin: -1,
      vMin: -1,
      uMax: 1,
      vMax: 1,
      planetRadius: 900,
      biomeCode: 4,
      seed: 2026,
      skirtDepth: 0,
      liftBias: 0,
    });
    const vertsPerSide = gridN + 3;
    let interiorChecked = 0;
    for (let row = 1; row <= gridN; row++) {
      for (let col = 1; col <= gridN; col++) {
        const quadIdx = (row * (gridN + 2) + col) * 6;
        for (let t = 0; t < 2; t++) {
          const i0 = indices[quadIdx + t * 3];
          const i1 = indices[quadIdx + t * 3 + 1];
          const i2 = indices[quadIdx + t * 3 + 2];
          a.set(res.positions[i0 * 3], res.positions[i0 * 3 + 1], res.positions[i0 * 3 + 2]);
          b.set(res.positions[i1 * 3], res.positions[i1 * 3 + 1], res.positions[i1 * 3 + 2]);
          c.set(res.positions[i2 * 3], res.positions[i2 * 3 + 1], res.positions[i2 * 3 + 2]);
          ab.subVectors(b, a);
          ac.subVectors(c, a);
          triN.crossVectors(ab, ac).normalize();
          center.copy(a).add(b).add(c).normalize();
          assert.ok(
            triN.dot(center) > 0.5,
            `face ${face} interior triangle must wind CCW outward (dot=${triN.dot(center)})`,
          );
          interiorChecked++;
        }
      }
    }
    assert.equal(interiorChecked, gridN * gridN * 2);
    assert.equal(res.positions.length, vertsPerSide * vertsPerSide * 3);
  }
});

test("quadtree CDLOD smoothly subdivides from orbit to valley touchdown with horizon culling", () => {
  const radius = 800;
  const orbitNodes = selectSphericalCdlodNodes({ x: 0, y: radius + 1600, z: 0 }, radius);
  const midNodes = selectSphericalCdlodNodes({ x: 0, y: radius + 350, z: 0 }, radius);
  const groundNodes = selectSphericalCdlodNodes({ x: 0, y: radius + 4, z: 0 }, radius);

  const maxLvl = (list: typeof orbitNodes) => list.reduce((m, n) => Math.max(m, n.level), 0);
  assert.ok(maxLvl(orbitNodes) <= 2, `orbit should stay coarse (got ${maxLvl(orbitNodes)})`);
  assert.ok(maxLvl(midNodes) >= 3, `mid-descent should subdivide (got ${maxLvl(midNodes)})`);
  assert.equal(maxLvl(groundNodes), 5, `ground touchdown should hit max LOD level 5`);
  assert.ok(groundNodes.length <= 44, `node budget must stay bounded (${groundNodes.length})`);
  // Opposite face (-Y = face 3) must be horizon-culled when standing on +Y north pole
  assert.equal(
    groundNodes.some((n) => n.face === 3),
    false,
    "opposite hemisphere face must be horizon-culled at ground level",
  );
  // Nearest node at ground level must provide fine arc resolution
  assert.ok(groundNodes[0].arcMeters < 70, `nearest ground patch must be fine (${groundNodes[0].arcMeters}m)`);
});

test("SphericalCdlodRenderer streams WASM patches seamlessly from orbit to ground and resets cleanly", async () => {
  const scene = new THREE.Scene();
  const renderer = new SphericalCdlodRenderer(scene, { gridN: 16, maxLevel: 5, maxCacheNodes: 32 });
  const client = new ComputeWorkerClient(fs.readFileSync(WASM_PATH));
  renderer.setGenerator(client);

  const exo = Object.values(SOLAR_SYSTEM).find((b) => b.procedural);
  assert.ok(exo, "expected at least one procedural exoplanet in SOLAR_SYSTEM");
  const sharedMat = new THREE.MeshStandardMaterial();

  // Orbital approach -> surface touchdown across frames to drain async 6/frame job queue
  const altitudes = [1200, 500, 140, 15];
  for (const alt of altitudes) {
    const viewer = {
      x: exo.position.x,
      y: exo.position.y + exo.radius + alt,
      z: exo.position.z,
    };
    const steps = alt <= 20 ? 12 : 6;
    for (let step = 0; step < steps; step++) {
      renderer.update(viewer, exo, sharedMat, 2026);
      await new Promise((r) => setTimeout(r, 4));
    }
  }

  const stats = renderer.getStats();
  assert.equal(stats.active, true);
  assert.equal(stats.activePlanetId, exo.id);
  assert.equal(stats.backend, "cpp-wasm");
  assert.ok(stats.visibleNodes >= 4, `expected visible CDLOD patches, got ${stats.visibleNodes}`);
  assert.ok(stats.maxLevel >= 4, `expected high LOD near surface, got level ${stats.maxLevel}`);
  assert.ok(stats.cachedNodes <= 32, `LRU cache cap respected (${stats.cachedNodes})`);

  // Verify zero simultaneous parent/child overlap (atomic sibling promotion)
  const visibleKeys = renderer.group.children
    .filter((c) => c.visible)
    .map((c) => c.name.replace(/^cdlod-node-/, ""));
  for (const a of visibleKeys) {
    for (const b of visibleKeys) {
      if (a !== b) {
        assert.equal(
          b.startsWith(`${a}/`),
          false,
          `ancestor ${a} and descendant ${b} must never be simultaneously visible`,
        );
      }
    }
  }

  // Benchmark: 24 spherical CDLOD nodes in C++20 WASM vs TS fallback
  const wasm = await loadWasmComputeKernel(fs.readFileSync(WASM_PATH));
  const ts = createTsFallbackComputeKernel();
  const sampleNodes = selectSphericalCdlodNodes({ x: 0, y: exo.radius + 20, z: 0 }, exo.radius).slice(0, 24);
  const t0 = performance.now();
  for (const n of sampleNodes) {
    wasm.generateSphericalCdlodNode({
      gridN: 16,
      face: n.face,
      uMin: n.uMin,
      vMin: n.vMin,
      uMax: n.uMax,
      vMax: n.vMax,
      planetRadius: exo.radius,
      biomeCode: biomeNameToCode(exo.biome),
      seed: exo.seed ?? 2026,
      skirtDepth: n.skirtDepth,
      liftBias: 0.15,
    });
  }
  const wasmMs = performance.now() - t0;
  const t1 = performance.now();
  for (const n of sampleNodes) {
    ts.generateSphericalCdlodNode({
      gridN: 16,
      face: n.face,
      uMin: n.uMin,
      vMin: n.vMin,
      uMax: n.uMax,
      vMax: n.vMax,
      planetRadius: exo.radius,
      biomeCode: biomeNameToCode(exo.biome),
      seed: exo.seed ?? 2026,
      skirtDepth: n.skirtDepth,
      liftBias: 0.15,
    });
  }
  const tsMs = performance.now() - t1;
  console.log(
    `[cdlod-bench] ${sampleNodes.length} spherical CDLOD nodes (16x16+skirts): wasm=${wasmMs.toFixed(2)}ms | ts=${tsMs.toFixed(2)}ms | speedup=${(tsMs / Math.max(0.01, wasmMs)).toFixed(2)}x`,
  );

  renderer.reset();
  assert.equal(renderer.getStats().active, false);
  renderer.dispose();
  client.dispose();
  sharedMat.dispose();
});
