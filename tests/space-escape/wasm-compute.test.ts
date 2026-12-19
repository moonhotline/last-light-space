import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  createTsFallbackComputeKernel,
  loadWasmComputeKernel,
  type SdfObstacle,
} from "../../frontend/space-escape/shared/wasm-compute";
import { ComputeWorkerClient } from "../../frontend/space-escape/src/compute-worker";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(
  __dirname,
  "../../frontend/space-escape/public/wasm/world_kernel.wasm",
);

function buildTestHeightfield(width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  const cx = width * 0.5;
  const cy = height * 0.5;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) / (width * 0.5);
      const dy = (y - cy) / (height * 0.5);
      const cone = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy)) * 24;
      const ridge = Math.sin(x * 0.17) * Math.cos(y * 0.13) * 4.5 + Math.sin((x + y) * 0.09) * 2.5;
      out[y * width + x] = cone + ridge + 10;
    }
  }
  return out;
}

function buildTestObstacles(count: number): SdfObstacle[] {
  const obstacles: SdfObstacle[] = [];
  for (let i = 0; i < count; i++) {
    const angle = i * 2.399963229728653;
    const dist = 12 + (i % 7) * 14;
    obstacles.push({
      x: Math.cos(angle) * dist,
      z: Math.sin(angle) * dist,
      r: 3.5 + (i % 5) * 2.1,
    });
  }
  return obstacles;
}

function buildWindParticles(count: number): { positions: Float32Array; velocities: Float32Array } {
  const positions = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const base = i * 3;
    positions[base] = (((i * 73) % 240) - 120) * 0.9;
    positions[base + 1] = 2 + ((i * 29) % 42);
    positions[base + 2] = (((i * 137) % 240) - 120) * 0.9;
    velocities[base] = ((i % 9) - 4) * 0.5;
    velocities[base + 1] = ((i % 5) - 2) * 0.2;
    velocities[base + 2] = (((i * 3) % 9) - 4) * 0.5;
  }
  return { positions, velocities };
}

test("real compiled world_kernel.wasm loads as cpp-wasm backend", async () => {
  assert.ok(fs.existsSync(WASM_PATH), `Compiled WASM binary missing at ${WASM_PATH}`);
  const bytes = fs.readFileSync(WASM_PATH);
  assert.equal(bytes[0], 0x00);
  assert.equal(bytes[1], 0x61);
  assert.equal(bytes[2], 0x73);
  assert.equal(bytes[3], 0x6d);

  const explicitKernel = await loadWasmComputeKernel(bytes);
  assert.equal(explicitKernel.backend, "cpp-wasm");

  const autoKernel = await loadWasmComputeKernel();
  assert.equal(autoKernel.backend, "cpp-wasm");
});

test("parity & validity: erodeHeightfield, generateCdlodPatch, computeSdfField, stepWindCurlParticles", async () => {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const wasm = await loadWasmComputeKernel(wasmBytes);
  const ts = createTsFallbackComputeKernel();
  assert.equal(wasm.backend, "cpp-wasm");
  assert.equal(ts.backend, "ts-fallback");

  // 1. Hydraulic erosion parity & validity
  {
    const w = 48;
    const h = 48;

    // 1a. Exact per-cell parity on single downhill droplet (f32 WASM vs f64 TS across 48 steps)
    const slope = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        slope[y * w + x] = 40 - 0.35 * x - 0.25 * y;
      }
    }
    const slopeWasm1 = wasm.erodeHeightfield(slope, w, h, 1, 1337);
    const slopeTs1 = ts.erodeHeightfield(slope, w, h, 1, 1337);
    let slopeMaxDiff = 0;
    for (let i = 0; i < w * h; i++) {
      slopeMaxDiff = Math.max(slopeMaxDiff, Math.abs(slopeWasm1.heights[i] - slopeTs1.heights[i]));
    }
    assert.ok(
      slopeMaxDiff < 1e-4,
      `single droplet erosion per-cell parity mismatch: maxDiff=${slopeMaxDiff}`,
    );
    assert.ok(
      Math.abs(slopeWasm1.erodedVolume - slopeTs1.erodedVolume) < 1e-3,
      `single droplet erodedVolume mismatch: wasm=${slopeWasm1.erodedVolume}, ts=${slopeTs1.erodedVolume}`,
    );

    // 1a-ii. Multi-droplet downhill acceleration statistical parity & NaN fuzz resilience
    const slopeWasm32 = wasm.erodeHeightfield(slope, w, h, 32, 1337);
    const slopeTs32 = ts.erodeHeightfield(slope, w, h, 32, 1337);
    const relVol32 = Math.abs(slopeWasm32.erodedVolume - slopeTs32.erodedVolume) / Math.max(1, slopeTs32.erodedVolume);
    assert.ok(relVol32 < 0.03, `32-droplet erodedVolume relative diff too high: ${relVol32}`);

    const nanInput = new Float32Array(slope);
    nanInput[24 * w + 24] = Number.NaN;
    const nanOut = wasm.erodeHeightfield(nanInput, w, h, 100, 1337);
    let nanCount = 0;
    for (let i = 0; i < w * h; i++) {
      if (!Number.isFinite(nanOut.heights[i])) nanCount++;
    }
    assert.equal(nanCount, 1, `NaN input must never poison neighboring cells (got ${nanCount} NaNs)`);
    assert.ok(Number.isFinite(nanOut.erodedVolume), "erodedVolume must remain finite under NaN input");

    // 1b. Full-field statistical & physical validity on 800 droplets over complex ridged terrain
    const baseHeights = buildTestHeightfield(w, h);
    const resWasm = wasm.erodeHeightfield(baseHeights, w, h, 800, 1337);
    const resTs = ts.erodeHeightfield(baseHeights, w, h, 800, 1337);

    assert.equal(resWasm.heights.length, w * h);
    assert.equal(resWasm.waterFlow.length, w * h);
    assert.ok(Number.isFinite(resWasm.erodedVolume) && resWasm.erodedVolume > 1, "must erode positive volume");

    let sumSqDiff = 0;
    let totalWaterWasm = 0;
    let totalWaterTs = 0;
    let totalChanged = 0;
    for (let i = 0; i < w * h; i++) {
      assert.ok(Number.isFinite(resWasm.heights[i]));
      assert.ok(Number.isFinite(resWasm.waterFlow[i]) && resWasm.waterFlow[i] >= 0);
      totalWaterWasm += resWasm.waterFlow[i];
      totalWaterTs += resTs.waterFlow[i];
      if (Math.abs(resWasm.heights[i] - baseHeights[i]) > 1e-5) totalChanged++;
      const d = resWasm.heights[i] - resTs.heights[i];
      sumSqDiff += d * d;
    }
    const rmsDiff = Math.sqrt(sumSqDiff / (w * h));
    assert.ok(totalWaterWasm > 100, "waterFlow must accumulate droplet tracks");
    assert.ok(totalChanged > 50, "erosion must sculpt heightfield cells");
    const relVolDiff = Math.abs(resWasm.erodedVolume - resTs.erodedVolume) / Math.max(1e-6, resTs.erodedVolume);
    const relWaterDiff = Math.abs(totalWaterWasm - totalWaterTs) / Math.max(1e-6, totalWaterTs);
    assert.ok(
      relVolDiff < 0.02,
      `erodedVolume parity mismatch: wasm=${resWasm.erodedVolume}, ts=${resTs.erodedVolume} (rel=${relVolDiff})`,
    );
    assert.ok(
      relWaterDiff < 0.02,
      `waterFlow sum parity mismatch: wasm=${totalWaterWasm}, ts=${totalWaterTs} (rel=${relWaterDiff})`,
    );
    assert.ok(
      rmsDiff < 1.0,
      `erodeHeightfield RMS heightfield parity mismatch: rms=${rmsDiff}`,
    );
  }

  // 2. CDLOD patch parity & validity (curved planet & flat patch)
  for (const planetRadius of [260, 0]) {
    const gridN = 24;
    const patchWasm = wasm.generateCdlodPatch(gridN, -80, -80, 160, planetRadius, 4242);
    const patchTs = ts.generateCdlodPatch(gridN, -80, -80, 160, planetRadius, 4242);

    const expectedFloats = (gridN + 1) * (gridN + 1) * 3;
    assert.equal(patchWasm.positions.length, expectedFloats);
    assert.equal(patchWasm.normals.length, expectedFloats);

    let maxPosDiff = 0;
    let maxNormDiff = 0;
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < expectedFloats; i += 3) {
      const px = patchWasm.positions[i];
      const py = patchWasm.positions[i + 1];
      const pz = patchWasm.positions[i + 2];
      assert.ok(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz));
      minY = Math.min(minY, py);
      maxY = Math.max(maxY, py);

      const nx = patchWasm.normals[i];
      const ny = patchWasm.normals[i + 1];
      const nz = patchWasm.normals[i + 2];
      const nLen = Math.hypot(nx, ny, nz);
      assert.ok(Math.abs(nLen - 1) < 1e-3, `normal must be unit length, got ${nLen}`);
      if (planetRadius === 0) {
        assert.ok(ny > 0, `flat patch normal ny must point upward, got ${ny}`);
      }

      for (let c = 0; c < 3; c++) {
        maxPosDiff = Math.max(maxPosDiff, Math.abs(patchWasm.positions[i + c] - patchTs.positions[i + c]));
        maxNormDiff = Math.max(maxNormDiff, Math.abs(patchWasm.normals[i + c] - patchTs.normals[i + c]));
      }
    }

    assert.ok(maxY - minY > 8, `CDLOD patch must exhibit significant relief, got ${maxY - minY}`);
    assert.ok(maxPosDiff < 1e-3, `CDLOD position parity mismatch (radius=${planetRadius}): ${maxPosDiff}`);
    assert.ok(maxNormDiff < 1e-3, `CDLOD normal parity mismatch (radius=${planetRadius}): ${maxNormDiff}`);
  }

  // 3. SDF field parity & validity (non-multiple-of-4 width tests both SIMD and scalar tail)
  {
    const width = 37;
    const height = 29;
    const obstacles = buildTestObstacles(12);
    obstacles.push({ x: 0, z: 0, r: 8 });

    const sdfWasm = wasm.computeSdfField(width, height, -50, -50, 3.0, obstacles);
    const sdfTs = ts.computeSdfField(width, height, -50, -50, 3.0, obstacles);
    assert.equal(sdfWasm.length, width * height);

    let maxDiff = 0;
    let hasNegative = false;
    let hasPositive = false;
    for (let i = 0; i < sdfWasm.length; i++) {
      assert.ok(Number.isFinite(sdfWasm[i]));
      if (sdfWasm[i] < 0) hasNegative = true;
      if (sdfWasm[i] > 0) hasPositive = true;
      maxDiff = Math.max(maxDiff, Math.abs(sdfWasm[i] - sdfTs[i]));
    }
    assert.ok(hasNegative && hasPositive, "SDF must contain both interior (<0) and exterior (>0) cells");
    assert.ok(maxDiff < 1e-4, `SDF parity mismatch: maxDiff=${maxDiff}`);
  }

  // 4. Wind curl particles parity & validity (count not divisible by 4 exercises SIMD + scalar tail)
  {
    const count = 103;
    const pWasm = buildWindParticles(count);
    const pTs = buildWindParticles(count);

    for (let step = 0; step < 5; step++) {
      const time = step * 0.1;
      wasm.stepWindCurlParticles(pWasm.positions, pWasm.velocities, 0.05, time, 6.5, -3.2);
      ts.stepWindCurlParticles(pTs.positions, pTs.velocities, 0.05, time, 6.5, -3.2);
    }

    let maxPosDiff = 0;
    let maxVelDiff = 0;
    for (let i = 0; i < count; i++) {
      const base = i * 3;
      const x = pWasm.positions[base];
      const y = pWasm.positions[base + 1];
      const z = pWasm.positions[base + 2];
      assert.ok(x >= -120 && x <= 120, `wrapped x out of bounds: ${x}`);
      assert.ok(y >= 0.5 && y <= 48.5, `wrapped y out of bounds: ${y}`);
      assert.ok(z >= -120 && z <= 120, `wrapped z out of bounds: ${z}`);

      for (let c = 0; c < 3; c++) {
        assert.ok(Number.isFinite(pWasm.positions[base + c]));
        assert.ok(Number.isFinite(pWasm.velocities[base + c]));
        maxPosDiff = Math.max(maxPosDiff, Math.abs(pWasm.positions[base + c] - pTs.positions[base + c]));
        maxVelDiff = Math.max(maxVelDiff, Math.abs(pWasm.velocities[base + c] - pTs.velocities[base + c]));
      }
    }
    assert.ok(maxPosDiff < 5e-3, `Wind particle position parity mismatch: ${maxPosDiff}`);
    assert.ok(maxVelDiff < 5e-3, `Wind particle velocity parity mismatch: ${maxVelDiff}`);
  }
});

test("ComputeWorkerClient falls back seamlessly in Node to real cpp-wasm kernel", async () => {
  const client = new ComputeWorkerClient(fs.readFileSync(WASM_PATH));
  try {
    assert.equal(client.usingWorker, false);
    assert.equal(await client.getBackend(), "cpp-wasm");

    const patch = await client.generateCdlodPatch(16, 0, 0, 64, 240, 99);
    assert.equal(patch.positions.length, 17 * 17 * 3);
    assert.equal(patch.normals.length, 17 * 17 * 3);

    const sdf = await client.computeSdfField(16, 16, -20, -20, 2.5, [{ x: 0, z: 0, r: 6 }]);
    assert.equal(sdf.length, 256);

    const hf = buildTestHeightfield(24, 24);
    const eroded = await client.erodeHeightfield(hf, 24, 24, 200, 77);
    assert.equal(eroded.heights.length, 576);
    assert.ok(eroded.erodedVolume > 0);
  } finally {
    client.dispose();
  }
});

test("head-to-head benchmark: C++20 WASM SIMD vs pure TS fallback", async () => {
  const wasm = await loadWasmComputeKernel(fs.readFileSync(WASM_PATH));
  const ts = createTsFallbackComputeKernel();
  assert.equal(wasm.backend, "cpp-wasm");

  // Prepare datasets
  const erodeW = 128;
  const erodeH = 128;
  const erodeDroplets = 15000;
  const erodeHeights = buildTestHeightfield(erodeW, erodeH);

  const cdlodGridN = 64;
  const sdfW = 128;
  const sdfH = 128;
  const sdfObstacles = buildTestObstacles(32);

  const windCount = 4096;
  const windSteps = 20;

  // Warmup both engines
  wasm.erodeHeightfield(erodeHeights, erodeW, erodeH, 500, 1);
  ts.erodeHeightfield(erodeHeights, erodeW, erodeH, 500, 1);
  wasm.generateCdlodPatch(32, -50, -50, 100, 260, 1);
  ts.generateCdlodPatch(32, -50, -50, 100, 260, 1);
  wasm.computeSdfField(64, 64, -64, -64, 2, sdfObstacles);
  ts.computeSdfField(64, 64, -64, -64, 2, sdfObstacles);
  {
    const warmW = buildWindParticles(512);
    const warmT = buildWindParticles(512);
    wasm.stepWindCurlParticles(warmW.positions, warmW.velocities, 0.016, 0, 5, 2);
    ts.stepWindCurlParticles(warmT.positions, warmT.velocities, 0.016, 0, 5, 2);
  }

  // 1. Erosion: 128x128, 15,000 droplets
  const t0 = performance.now();
  const erWasm = wasm.erodeHeightfield(erodeHeights, erodeW, erodeH, erodeDroplets, 2026);
  const erodeWasmMs = performance.now() - t0;

  const t1 = performance.now();
  const erTs = ts.erodeHeightfield(erodeHeights, erodeW, erodeH, erodeDroplets, 2026);
  const erodeTsMs = performance.now() - t1;
  assert.ok(erWasm.erodedVolume > 0 && erTs.erodedVolume > 0);

  // 2. CDLOD patch: 64x64
  const t2 = performance.now();
  const cdWasm = wasm.generateCdlodPatch(cdlodGridN, -160, -160, 320, 280, 2026);
  const cdlodWasmMs = performance.now() - t2;

  const t3 = performance.now();
  const cdTs = ts.generateCdlodPatch(cdlodGridN, -160, -160, 320, 280, 2026);
  const cdlodTsMs = performance.now() - t3;
  assert.equal(cdWasm.positions.length, cdTs.positions.length);

  // 3. SDF field: 128x128 with 32 obstacles
  const t4 = performance.now();
  const sdfWasm = wasm.computeSdfField(sdfW, sdfH, -128, -128, 2.0, sdfObstacles);
  const sdfWasmMs = performance.now() - t4;

  const t5 = performance.now();
  const sdfTs = ts.computeSdfField(sdfW, sdfH, -128, -128, 2.0, sdfObstacles);
  const sdfTsMs = performance.now() - t5;
  assert.equal(sdfWasm.length, sdfTs.length);

  // 4. Wind curl particles: 4,096 particles x 20 steps
  const wWasm = buildWindParticles(windCount);
  const wTs = buildWindParticles(windCount);

  const t6 = performance.now();
  for (let s = 0; s < windSteps; s++) {
    wasm.stepWindCurlParticles(wWasm.positions, wWasm.velocities, 0.016, s * 0.016, 7.5, -2.5);
  }
  const windWasmMs = performance.now() - t6;

  const t7 = performance.now();
  for (let s = 0; s < windSteps; s++) {
    ts.stepWindCurlParticles(wTs.positions, wTs.velocities, 0.016, s * 0.016, 7.5, -2.5);
  }
  const windTsMs = performance.now() - t7;

  const fmt = (n: number) => n.toFixed(2);
  const ratio = (tsMs: number, wasmMs: number) => (tsMs / Math.max(0.001, wasmMs)).toFixed(2);

  console.log("[wasm-bench] Head-to-head benchmark (C++20 WASM SIMD vs TS fallback):");
  console.log(
    `  erode  (128x128, 15,000 droplets): wasm=${fmt(erodeWasmMs)}ms | ts=${fmt(erodeTsMs)}ms | speedup=${ratio(erodeTsMs, erodeWasmMs)}x`,
  );
  console.log(
    `  cdlod  (64x64 patch):              wasm=${fmt(cdlodWasmMs)}ms | ts=${fmt(cdlodTsMs)}ms | speedup=${ratio(cdlodTsMs, cdlodWasmMs)}x`,
  );
  console.log(
    `  sdf    (128x128, 32 obstacles):    wasm=${fmt(sdfWasmMs)}ms | ts=${fmt(sdfTsMs)}ms | speedup=${ratio(sdfTsMs, sdfWasmMs)}x`,
  );
  console.log(
    `  wind   (4,096 particles x 20):     wasm=${fmt(windWasmMs)}ms | ts=${fmt(windTsMs)}ms | speedup=${ratio(windTsMs, windWasmMs)}x`,
  );
});
