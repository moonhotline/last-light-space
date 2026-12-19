/**
 * Real C++20 WebAssembly SIMD128 Compute Kernel Bridge & Pure-TS Fallback (DOM-free SSOT).
 *
 * Exposes four high-throughput procedural planetary compute kernels:
 *  1. erodeHeightfield      - Droplet-based hydraulic erosion & water-flow accumulation
 *  2. generateCdlodPatch    - Multi-octave ridged FBM + Voronoi crater CDLOD terrain patch
 *  3. computeSdfField       - SIMD-vectorized exact signed distance field against circular obstacles
 *  4. stepWindCurlParticles - Divergence-free 3D trigonometric curl-noise wind advection
 *
 * Strictly DOM-free so it runs identically in Web Workers, browsers, and Node tests.
 */

export type WasmComputeBackend = "cpp-wasm" | "ts-fallback";

export interface SdfObstacle {
  x: number;
  z: number;
  r: number;
}

export interface ErosionResult {
  heights: Float32Array;
  waterFlow: Float32Array;
  erodedVolume: number;
}

export interface CdlodPatchResult {
  positions: Float32Array;
  normals: Float32Array;
}

export interface WasmComputeKernel {
  readonly backend: WasmComputeBackend;
  erodeHeightfield(
    heights: Float32Array,
    width: number,
    height: number,
    droplets: number,
    seed: number,
  ): ErosionResult;
  generateCdlodPatch(
    gridN: number,
    originX: number,
    originZ: number,
    patchSize: number,
    planetRadius: number,
    seed: number,
  ): CdlodPatchResult;
  computeSdfField(
    width: number,
    height: number,
    minX: number,
    minZ: number,
    cellSize: number,
    obstacles: ReadonlyArray<SdfObstacle>,
  ): Float32Array;
  stepWindCurlParticles(
    positions: Float32Array,
    velocities: Float32Array,
    dt: number,
    time: number,
    windX: number,
    windZ: number,
  ): void;
}

interface WorldKernelExports {
  memory: WebAssembly.Memory;
  get_heap_base(): number;
  reset_arena(): void;
  alloc_bytes(size: number): number;
  erode_heightfield(
    heightsPtr: number,
    waterFlowPtr: number,
    width: number,
    height: number,
    droplets: number,
    seed: number,
  ): number;
  generate_cdlod_patch(
    outPositionsPtr: number,
    outNormalsPtr: number,
    gridN: number,
    originX: number,
    originZ: number,
    patchSize: number,
    planetRadius: number,
    seed: number,
  ): void;
  compute_sdf_field(
    outSdfPtr: number,
    width: number,
    height: number,
    minX: number,
    minZ: number,
    cellSize: number,
    obsXPtr: number,
    obsZPtr: number,
    obsRPtr: number,
    obsCount: number,
  ): void;
  step_wind_curl_particles(
    posPtr: number,
    velPtr: number,
    count: number,
    dt: number,
    time: number,
    windX: number,
    windZ: number,
  ): void;
}

const TWO_PI = Math.PI * 2;

function isValidKernelExports(raw: WebAssembly.Exports): raw is WebAssembly.Exports & WorldKernelExports {
  return (
    raw.memory instanceof WebAssembly.Memory &&
    typeof raw.get_heap_base === "function" &&
    typeof raw.reset_arena === "function" &&
    typeof raw.alloc_bytes === "function" &&
    typeof raw.erode_heightfield === "function" &&
    typeof raw.generate_cdlod_patch === "function" &&
    typeof raw.compute_sdf_field === "function" &&
    typeof raw.step_wind_curl_particles === "function"
  );
}

function allocChecked(exportsObj: WorldKernelExports, byteLength: number): number {
  const ptr = exportsObj.alloc_bytes(byteLength >>> 0) >>> 0;
  if (ptr === 0) {
    throw new RangeError(`WASM linear arena out of memory allocating ${byteLength} bytes`);
  }
  return ptr;
}

function createWasmBackedKernel(exportsObj: WorldKernelExports): WasmComputeKernel {
  return {
    backend: "cpp-wasm",

    erodeHeightfield(
      heights: Float32Array,
      width: number,
      height: number,
      droplets: number,
      seed: number,
    ): ErosionResult {
      const cellCount = width * height;
      if (width < 3 || height < 3 || droplets <= 0 || heights.length < cellCount) {
        return {
          heights: new Float32Array(heights),
          waterFlow: new Float32Array(Math.max(0, cellCount)),
          erodedVolume: 0,
        };
      }

      exportsObj.reset_arena();
      const byteLen = cellCount * 4;
      const heightsPtr = allocChecked(exportsObj, byteLen);
      const waterPtr = allocChecked(exportsObj, byteLen);

      // Acquire typed views AFTER all arena allocations so memory.grow cannot detach them.
      const wasmHeights = new Float32Array(exportsObj.memory.buffer, heightsPtr, cellCount);
      wasmHeights.set(heights.subarray(0, cellCount));

      const erodedVolume = exportsObj.erode_heightfield(
        heightsPtr,
        waterPtr,
        width | 0,
        height | 0,
        droplets | 0,
        seed >>> 0,
      );

      const outHeights = new Float32Array(cellCount);
      outHeights.set(new Float32Array(exportsObj.memory.buffer, heightsPtr, cellCount));

      const outWater = new Float32Array(cellCount);
      outWater.set(new Float32Array(exportsObj.memory.buffer, waterPtr, cellCount));

      return {
        heights: outHeights,
        waterFlow: outWater,
        erodedVolume,
      };
    },

    generateCdlodPatch(
      gridN: number,
      originX: number,
      originZ: number,
      patchSize: number,
      planetRadius: number,
      seed: number,
    ): CdlodPatchResult {
      const safeN = Math.max(1, gridN | 0);
      const vertCount = (safeN + 1) * (safeN + 1);
      const floatCount = vertCount * 3;
      const byteLen = floatCount * 4;

      exportsObj.reset_arena();
      const posPtr = allocChecked(exportsObj, byteLen);
      const normPtr = allocChecked(exportsObj, byteLen);

      exportsObj.generate_cdlod_patch(
        posPtr,
        normPtr,
        safeN,
        originX,
        originZ,
        patchSize,
        planetRadius,
        seed >>> 0,
      );

      const positions = new Float32Array(floatCount);
      positions.set(new Float32Array(exportsObj.memory.buffer, posPtr, floatCount));

      const normals = new Float32Array(floatCount);
      normals.set(new Float32Array(exportsObj.memory.buffer, normPtr, floatCount));

      return { positions, normals };
    },

    computeSdfField(
      width: number,
      height: number,
      minX: number,
      minZ: number,
      cellSize: number,
      obstacles: ReadonlyArray<SdfObstacle>,
    ): Float32Array {
      const cellCount = width * height;
      if (width <= 0 || height <= 0) {
        return new Float32Array(0);
      }

      const obsCount = obstacles.length;
      exportsObj.reset_arena();
      const outPtr = allocChecked(exportsObj, cellCount * 4);
      let obsXPtr = 0;
      let obsZPtr = 0;
      let obsRPtr = 0;

      if (obsCount > 0) {
        const obsBytes = obsCount * 4;
        obsXPtr = allocChecked(exportsObj, obsBytes);
        obsZPtr = allocChecked(exportsObj, obsBytes);
        obsRPtr = allocChecked(exportsObj, obsBytes);

        const buf = exportsObj.memory.buffer;
        const ox = new Float32Array(buf, obsXPtr, obsCount);
        const oz = new Float32Array(buf, obsZPtr, obsCount);
        const or = new Float32Array(buf, obsRPtr, obsCount);
        for (let i = 0; i < obsCount; i++) {
          ox[i] = obstacles[i].x;
          oz[i] = obstacles[i].z;
          or[i] = obstacles[i].r;
        }
      }

      exportsObj.compute_sdf_field(
        outPtr,
        width | 0,
        height | 0,
        minX,
        minZ,
        cellSize,
        obsXPtr,
        obsZPtr,
        obsRPtr,
        obsCount | 0,
      );

      const outSdf = new Float32Array(cellCount);
      outSdf.set(new Float32Array(exportsObj.memory.buffer, outPtr, cellCount));
      return outSdf;
    },

    stepWindCurlParticles(
      positions: Float32Array,
      velocities: Float32Array,
      dt: number,
      time: number,
      windX: number,
      windZ: number,
    ): void {
      const count = Math.floor(Math.min(positions.length, velocities.length) / 3);
      if (count <= 0 || dt <= 0) {
        return;
      }

      const floatCount = count * 3;
      const byteLen = floatCount * 4;

      exportsObj.reset_arena();
      const posPtr = allocChecked(exportsObj, byteLen);
      const velPtr = allocChecked(exportsObj, byteLen);

      const buf = exportsObj.memory.buffer;
      const wasmPos = new Float32Array(buf, posPtr, floatCount);
      const wasmVel = new Float32Array(buf, velPtr, floatCount);
      wasmPos.set(positions.subarray(0, floatCount));
      wasmVel.set(velocities.subarray(0, floatCount));

      exportsObj.step_wind_curl_particles(posPtr, velPtr, count | 0, dt, time, windX, windZ);

      positions.set(new Float32Array(exportsObj.memory.buffer, posPtr, floatCount), 0);
      velocities.set(new Float32Array(exportsObj.memory.buffer, velPtr, floatCount), 0);
    },
  };
}

// ============================================================================
// Pure TypeScript Fallback & Parity Reference Kernel
// ============================================================================

function xorshift32Step(state: number): number {
  let x = (state >>> 0) !== 0 ? (state >>> 0) : 2463534242;
  x = (x ^ (x << 13)) >>> 0;
  x = (x ^ (x >>> 17)) >>> 0;
  x = (x ^ (x << 5)) >>> 0;
  return x >>> 0;
}

function hash2i(ix: number, iz: number, seed: number): number {
  let h =
    (Math.imul(ix | 0, 374761393) +
      Math.imul(iz | 0, 668265263) +
      Math.imul(seed >>> 0, 1442695041)) >>>
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function hash2f(ix: number, iz: number, seed: number): number {
  return (hash2i(ix, iz, seed) & 0x00ffffff) * (1 / 16777216);
}

function smoothstep5(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function valueNoise2d(x: number, z: number, seed: number): number {
  const fx = Math.floor(x);
  const fz = Math.floor(z);
  const ix = fx | 0;
  const iz = fz | 0;
  const u = smoothstep5(x - fx);
  const v = smoothstep5(z - fz);

  const a = hash2f(ix, iz, seed);
  const b = hash2f(ix + 1, iz, seed);
  const c = hash2f(ix, iz + 1, seed);
  const d = hash2f(ix + 1, iz + 1, seed);

  const ab = a + (b - a) * u;
  const cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}

function sampleCdlodHeightTs(wx: number, wz: number, seed: number): number {
  let ridged = 0;
  let hills = 0;
  let freq = 0.0115;
  let amp = 1.0;
  let weight = 1.0;

  for (let oct = 0; oct < 5; oct++) {
    const octSeed = (seed + oct * 1013) >>> 0;
    const n = valueNoise2d(wx * freq, wz * freq, octSeed);
    let signal = 1.0 - Math.abs(n * 2.0 - 1.0);
    signal = signal * signal * weight;
    weight = Math.min(1.0, Math.max(0.2, signal * 1.85));
    ridged += signal * amp;
    if (oct < 3) {
      hills += (n * 2.0 - 1.0) * amp;
    }
    freq *= 2.05;
    amp *= 0.5;
  }

  let height = hills * 9.5 + (ridged - 0.55) * 16.0;

  const craterCell = 52.0;
  const invCraterCell = 1.0 / craterCell;
  const cx = Math.floor(wx * invCraterCell) | 0;
  const cz = Math.floor(wz * invCraterCell) | 0;
  const craterSeed = (seed ^ 0x51a7f31b) >>> 0;

  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const gx = (cx + dx) | 0;
      const gz = (cz + dz) | 0;
      const h0 = hash2i(gx, gz, craterSeed);
      if ((h0 & 0xff) > 115) {
        continue;
      }
      const jx = ((h0 >>> 8) & 0xff) * (1 / 255);
      const jz = ((h0 >>> 16) & 0xff) * (1 / 255);
      const jr = ((h0 >>> 24) & 0xff) * (1 / 255);

      const centerX = (gx + 0.18 + jx * 0.64) * craterCell;
      const centerZ = (gz + 0.18 + jz * 0.64) * craterCell;
      const radius = 6.5 + jr * 14.5;

      const ox = wx - centerX;
      const oz = wz - centerZ;
      const distSq = ox * ox + oz * oz;
      const rimOuter = radius * 1.38;
      if (distSq >= rimOuter * rimOuter) {
        continue;
      }

      const dist = Math.sqrt(distSq);
      const rNorm = dist / radius;
      if (rNorm < 1.0) {
        height += (rNorm * rNorm - 1.0) * (radius * 0.34);
      } else {
        const t = (rNorm - 1.0) / 0.38;
        height += (1.0 - t) * (1.0 - t) * (radius * 0.12);
      }
    }
  }

  return height;
}

function mapCdlodVertexTs(
  wx: number,
  wz: number,
  h: number,
  planetRadius: number,
  out: Float32Array,
  idx: number,
): void {
  if (planetRadius > 0) {
    const invLen = 1.0 / Math.sqrt(wx * wx + wz * wz + planetRadius * planetRadius);
    const r = planetRadius + h;
    out[idx] = wx * invLen * r;
    out[idx + 1] = planetRadius * invLen * r - planetRadius;
    out[idx + 2] = wz * invLen * r;
  } else {
    out[idx] = wx;
    out[idx + 1] = h;
    out[idx + 2] = wz;
  }
}

function wrapRangeTs(v: number, lo: number, hi: number, span: number): number {
  if (v > hi) return v - span;
  if (v < lo) return v + span;
  return v;
}

export function createTsFallbackComputeKernel(): WasmComputeKernel {
  return {
    backend: "ts-fallback",

    erodeHeightfield(
      heightsInput: Float32Array,
      width: number,
      height: number,
      droplets: number,
      seed: number,
    ): ErosionResult {
      const cellCount = width * height;
      const heights = new Float32Array(cellCount);
      const waterFlow = new Float32Array(Math.max(0, cellCount));
      if (width < 3 || height < 3 || droplets <= 0 || heightsInput.length < cellCount) {
        heights.set(heightsInput.subarray(0, Math.min(cellCount, heightsInput.length)));
        return { heights, waterFlow, erodedVolume: 0 };
      }

      heights.set(heightsInput.subarray(0, cellCount));

      const inertia = 0.08;
      const sedimentCapacityFactor = 4.0;
      const minSedimentCapacity = 0.01;
      const erodeSpeed = 0.30;
      const depositSpeed = 0.30;
      const evaporateSpeed = 0.02;
      const gravity = 4.0;
      const maxLifetime = 48;

      const maxSpawnX = width - 3;
      const maxSpawnY = height - 3;
      const maxPosX = width - 1;
      const maxPosY = height - 1;

      let rng = (seed >>> 0) !== 0 ? (seed >>> 0) : 0x9e3779b9;
      let totalEroded = 0;

      const nextRand01 = (): number => {
        rng = xorshift32Step(rng);
        return (rng & 0x00ffffff) * (1 / 16777216);
      };

      for (let d = 0; d < droplets; d++) {
        let posX = 1.0 + nextRand01() * maxSpawnX;
        let posY = 1.0 + nextRand01() * maxSpawnY;
        let dirX = 0.0;
        let dirY = 0.0;
        let speed = 1.0;
        let water = 1.0;
        let sediment = 0.0;

        for (let step = 0; step < maxLifetime; step++) {
          const nodeX = Math.floor(posX) | 0;
          const nodeY = Math.floor(posY) | 0;
          if (nodeX < 0 || nodeX >= width - 1 || nodeY < 0 || nodeY >= height - 1) {
            break;
          }

          const cellX = posX - nodeX;
          const cellY = posY - nodeY;
          const idx = nodeY * width + nodeX;

          const hNW = heights[idx];
          const hNE = heights[idx + 1];
          const hSW = heights[idx + width];
          const hSE = heights[idx + width + 1];

          const gradX = (hNE - hNW) * (1.0 - cellY) + (hSE - hSW) * cellY;
          const gradY = (hSW - hNW) * (1.0 - cellX) + (hSE - hNE) * cellX;

          const wNW = (1.0 - cellX) * (1.0 - cellY);
          const wNE = cellX * (1.0 - cellY);
          const wSW = (1.0 - cellX) * cellY;
          const wSE = cellX * cellY;

          const hOld = hNW * wNW + hNE * wNE + hSW * wSW + hSE * wSE;

          dirX = dirX * inertia - gradX * (1.0 - inertia);
          dirY = dirY * inertia - gradY * (1.0 - inertia);
          const len = Math.sqrt(dirX * dirX + dirY * dirY);
          if (len < 1e-6) {
            const angle = nextRand01() * TWO_PI;
            dirX = Math.cos(angle);
            dirY = Math.sin(angle);
          } else {
            const invLen = 1.0 / len;
            dirX *= invLen;
            dirY *= invLen;
          }

          const newPosX = posX + dirX;
          const newPosY = posY + dirY;
          if (newPosX < 0 || newPosX >= maxPosX || newPosY < 0 || newPosY >= maxPosY) {
            break;
          }

          const newNodeX = Math.floor(newPosX) | 0;
          const newNodeY = Math.floor(newPosY) | 0;
          const nCellX = newPosX - newNodeX;
          const nCellY = newPosY - newNodeY;
          const nIdx = newNodeY * width + newNodeX;

          const hNew =
            heights[nIdx] * (1.0 - nCellX) * (1.0 - nCellY) +
            heights[nIdx + 1] * nCellX * (1.0 - nCellY) +
            heights[nIdx + width] * (1.0 - nCellX) * nCellY +
            heights[nIdx + width + 1] * nCellX * nCellY;

          const deltaH = hNew - hOld;
          if (!Number.isFinite(deltaH)) {
            break;
          }
          const capacity = Math.max(-deltaH * speed * water * sedimentCapacityFactor, minSedimentCapacity);

          waterFlow[idx] += water * wNW;
          waterFlow[idx + 1] += water * wNE;
          waterFlow[idx + width] += water * wSW;
          waterFlow[idx + width + 1] += water * wSE;

          if (sediment > capacity || deltaH > 0.0) {
            const deposit =
              deltaH > 0.0 ? Math.min(deltaH, sediment) : (sediment - capacity) * depositSpeed;
            sediment -= deposit;
            heights[idx] += deposit * wNW;
            heights[idx + 1] += deposit * wNE;
            heights[idx + width] += deposit * wSW;
            heights[idx + width + 1] += deposit * wSE;
          } else {
            const erode = Math.min((capacity - sediment) * erodeSpeed, -deltaH);
            heights[idx] -= erode * wNW;
            heights[idx + 1] -= erode * wNE;
            heights[idx + width] -= erode * wSW;
            heights[idx + width + 1] -= erode * wSE;
            sediment += erode;
            totalEroded += erode;
          }

          const speedSq = speed * speed + -deltaH * gravity;
          speed = speedSq > 0.01 ? Math.sqrt(speedSq) : 0.1;
          water *= 1.0 - evaporateSpeed;
          posX = newPosX;
          posY = newPosY;
          if (water < 0.01) {
            break;
          }
        }
      }

      return { heights, waterFlow, erodedVolume: totalEroded };
    },

    generateCdlodPatch(
      gridN: number,
      originX: number,
      originZ: number,
      patchSize: number,
      planetRadius: number,
      seed: number,
    ): CdlodPatchResult {
      const safeN = Math.max(1, gridN | 0);
      const vertsPerSide = safeN + 1;
      const floatCount = vertsPerSide * vertsPerSide * 3;
      const positions = new Float32Array(floatCount);
      const normals = new Float32Array(floatCount);
      const cellStep = patchSize / safeN;
      const uSeed = seed >>> 0;

      for (let iz = 0; iz < vertsPerSide; iz++) {
        const wz = originZ + iz * cellStep;
        const rowOffset = iz * vertsPerSide;
        for (let ix = 0; ix < vertsPerSide; ix++) {
          const wx = originX + ix * cellStep;
          const h = sampleCdlodHeightTs(wx, wz, uSeed);
          mapCdlodVertexTs(wx, wz, h, planetRadius, positions, (rowOffset + ix) * 3);
        }
      }

      const scratch = new Float32Array(3);
      for (let iz = 0; iz < vertsPerSide; iz++) {
        const wz = originZ + iz * cellStep;
        const rowOffset = iz * vertsPerSide;
        for (let ix = 0; ix < vertsPerSide; ix++) {
          const wx = originX + ix * cellStep;

          let lx: number, ly: number, lz: number;
          if (ix > 0) {
            const idx = (rowOffset + ix - 1) * 3;
            lx = positions[idx];
            ly = positions[idx + 1];
            lz = positions[idx + 2];
          } else {
            const hL = sampleCdlodHeightTs(wx - cellStep, wz, uSeed);
            mapCdlodVertexTs(wx - cellStep, wz, hL, planetRadius, scratch, 0);
            lx = scratch[0];
            ly = scratch[1];
            lz = scratch[2];
          }

          let rx: number, ry: number, rz: number;
          if (ix < safeN) {
            const idx = (rowOffset + ix + 1) * 3;
            rx = positions[idx];
            ry = positions[idx + 1];
            rz = positions[idx + 2];
          } else {
            const hR = sampleCdlodHeightTs(wx + cellStep, wz, uSeed);
            mapCdlodVertexTs(wx + cellStep, wz, hR, planetRadius, scratch, 0);
            rx = scratch[0];
            ry = scratch[1];
            rz = scratch[2];
          }

          let dx: number, dy: number, dz: number;
          if (iz > 0) {
            const idx = ((iz - 1) * vertsPerSide + ix) * 3;
            dx = positions[idx];
            dy = positions[idx + 1];
            dz = positions[idx + 2];
          } else {
            const hD = sampleCdlodHeightTs(wx, wz - cellStep, uSeed);
            mapCdlodVertexTs(wx, wz - cellStep, hD, planetRadius, scratch, 0);
            dx = scratch[0];
            dy = scratch[1];
            dz = scratch[2];
          }

          let ux: number, uy: number, uz: number;
          if (iz < safeN) {
            const idx = ((iz + 1) * vertsPerSide + ix) * 3;
            ux = positions[idx];
            uy = positions[idx + 1];
            uz = positions[idx + 2];
          } else {
            const hU = sampleCdlodHeightTs(wx, wz + cellStep, uSeed);
            mapCdlodVertexTs(wx, wz + cellStep, hU, planetRadius, scratch, 0);
            ux = scratch[0];
            uy = scratch[1];
            uz = scratch[2];
          }

          const txX = rx - lx;
          const txY = ry - ly;
          const txZ = rz - lz;

          const tzX = ux - dx;
          const tzY = uy - dy;
          const tzZ = uz - dz;

          const nx = tzY * txZ - tzZ * txY;
          const ny = tzZ * txX - tzX * txZ;
          const nz = tzX * txY - tzY * txX;
          const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz + 1e-12);

          const vIdx = (rowOffset + ix) * 3;
          normals[vIdx] = nx * invLen;
          normals[vIdx + 1] = ny * invLen;
          normals[vIdx + 2] = nz * invLen;
        }
      }

      return { positions, normals };
    },

    computeSdfField(
      width: number,
      height: number,
      minX: number,
      minZ: number,
      cellSize: number,
      obstacles: ReadonlyArray<SdfObstacle>,
    ): Float32Array {
      const total = width * height;
      const outSdf = new Float32Array(Math.max(0, total));
      if (width <= 0 || height <= 0) {
        return outSdf;
      }

      const obsCount = obstacles.length;
      if (obsCount === 0) {
        outSdf.fill(1e6);
        return outSdf;
      }

      for (let iz = 0; iz < height; iz++) {
        const wz = minZ + (iz + 0.5) * cellSize;
        const row = iz * width;
        for (let ix = 0; ix < width; ix++) {
          const wx = minX + (ix + 0.5) * cellSize;
          let minDist = 1e9;
          for (let k = 0; k < obsCount; k++) {
            const obs = obstacles[k];
            const dx = wx - obs.x;
            const dz = wz - obs.z;
            const dist = Math.sqrt(dx * dx + dz * dz) - obs.r;
            if (dist < minDist) {
              minDist = dist;
            }
          }
          outSdf[row + ix] = minDist;
        }
      }

      return outSdf;
    },

    stepWindCurlParticles(
      positions: Float32Array,
      velocities: Float32Array,
      dt: number,
      time: number,
      windX: number,
      windZ: number,
    ): void {
      const count = Math.floor(Math.min(positions.length, velocities.length) / 3);
      if (count <= 0 || dt <= 0) {
        return;
      }

      const kFreq = 0.045;
      const curlStrength = 85.0;
      const halfSpanXZ = 120.0;
      const spanXZ = 240.0;
      const minY = 0.5;
      const maxY = 48.5;
      const spanY = 48.0;

      const t = time * 0.75;
      const drag = Math.min(1.0, Math.max(0.0, dt * 2.8));

      for (let i = 0; i < count; i++) {
        const base = i * 3;
        let x = positions[base];
        let y = positions[base + 1];
        let z = positions[base + 2];

        let vx = velocities[base];
        let vy = velocities[base + 1];
        let vz = velocities[base + 2];

        const px = x * kFreq;
        const py = y * kFreq;
        const pz = z * kFreq;

        const a1 = px * 1.17 - t * 0.5;
        const a2 = py * 0.97 + t * 0.7;
        const b1 = pz * 0.91 + t * 0.8;
        const b2 = px * 1.07 + t * 0.4;
        const c1 = py + t;
        const c2 = pz * 1.13 - t * 0.6;

        const dPsiZ_dy = -0.97 * kFreq * Math.sin(a1) * Math.sin(a2);
        const dPsiY_dz = 0.91 * kFreq * Math.cos(b1) * Math.cos(b2);
        const dPsiX_dz = -1.13 * kFreq * Math.sin(c1) * Math.sin(c2);
        const dPsiZ_dx = 1.17 * kFreq * Math.cos(a1) * Math.cos(a2);
        const dPsiY_dx = -1.07 * kFreq * Math.sin(b1) * Math.sin(b2);
        const dPsiX_dy = 1.0 * kFreq * Math.cos(c1) * Math.cos(c2);

        const targetVx = windX + (dPsiZ_dy - dPsiY_dz) * curlStrength;
        const targetVy = (dPsiX_dz - dPsiZ_dx) * (curlStrength * 0.55);
        const targetVz = windZ + (dPsiY_dx - dPsiX_dy) * curlStrength;

        vx += (targetVx - vx) * drag;
        vy += (targetVy - vy) * drag;
        vz += (targetVz - vz) * drag;

        x = wrapRangeTs(x + vx * dt, -halfSpanXZ, halfSpanXZ, spanXZ);
        y = wrapRangeTs(y + vy * dt, minY, maxY, spanY);
        z = wrapRangeTs(z + vz * dt, -halfSpanXZ, halfSpanXZ, spanXZ);

        positions[base] = x;
        positions[base + 1] = y;
        positions[base + 2] = z;

        velocities[base] = vx;
        velocities[base + 1] = vy;
        velocities[base + 2] = vz;
      }
    },
  };
}

// ============================================================================
// Loader (Browser fetch, Node fs fallback, or supplied ArrayBuffer/Uint8Array)
// ============================================================================

async function resolveDefaultWasmBytes(): Promise<Uint8Array | null> {
  // 1. Node environment (tests / server): load compiled binary from public/wasm/world_kernel.wasm
  //    using opaque dynamic specifiers so Vite browser builds never bundle node:* modules.
  const isNode =
    typeof process !== "undefined" &&
    typeof process.versions === "object" &&
    process.versions !== null &&
    typeof process.versions.node === "string";

  if (isNode) {
    try {
      const fsSpec = "node:" + "fs";
      const pathSpec = "node:" + "path";
      const urlSpec = "node:" + "url";
      const [fsMod, pathMod, urlMod] = await Promise.all([
        import(/* @vite-ignore */ fsSpec),
        import(/* @vite-ignore */ pathSpec),
        import(/* @vite-ignore */ urlSpec),
      ]);
      const hereDir = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
      const candidate = pathMod.resolve(hereDir, "../public/wasm/world_kernel.wasm");
      if (fsMod.existsSync(candidate)) {
        const buf: Buffer = fsMod.readFileSync(candidate);
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      }
    } catch {
      // Fall through to fetch or TS fallback.
    }
  }

  // 2. Browser or Web Worker environment: fetch served static WASM asset.
  if (typeof fetch === "function") {
    try {
      const res = await fetch("/wasm/world_kernel.wasm");
      if (res.ok) {
        const ab = await res.arrayBuffer();
        return new Uint8Array(ab);
      }
    } catch {
      // Fall through to TS fallback.
    }
  }

  return null;
}

export async function loadWasmComputeKernel(
  wasmBytes?: Uint8Array | ArrayBuffer,
): Promise<WasmComputeKernel> {
  if (typeof WebAssembly !== "object" || typeof WebAssembly.instantiate !== "function") {
    return createTsFallbackComputeKernel();
  }

  try {
    let bytes: Uint8Array | null = null;
    if (wasmBytes instanceof Uint8Array) {
      bytes = wasmBytes;
    } else if (wasmBytes instanceof ArrayBuffer) {
      bytes = new Uint8Array(wasmBytes);
    } else {
      bytes = await resolveDefaultWasmBytes();
    }

    if (!bytes || bytes.byteLength < 8) {
      return createTsFallbackComputeKernel();
    }

    // Pass an owned ArrayBuffer slice to satisfy both Node and strict DOM BufferSource types.
    const owned = new Uint8Array(bytes.byteLength);
    owned.set(bytes);
    const { instance } = await WebAssembly.instantiate(owned.buffer, {});
    if (!isValidKernelExports(instance.exports)) {
      return createTsFallbackComputeKernel();
    }

    return createWasmBackedKernel(instance.exports);
  } catch {
    return createTsFallbackComputeKernel();
  }
}
