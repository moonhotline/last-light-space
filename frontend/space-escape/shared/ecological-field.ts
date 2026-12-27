/**
 * Canopy Shade, Moisture, Heat & Corridor Clearance Field (DOM-free SSOT).
 *
 * Pre-bakes a low-resolution ecological density field after placing major landmarks,
 * trees, boulders, and solved roads, so undergrowth flora, fungal clusters, dry scree,
 * and planetary surface scatter follow physically legible micro-habitat rules rather
 * than uniform random placement.
 */

export interface EcologyOccluder {
  x: number;
  z: number;
  radius: number;
  strength?: number;
  kind?: "tree" | "boulder" | "structure" | "cliff";
}

export interface SphericalEcologyOccluder {
  nx: number;
  ny: number;
  nz: number;
  angularRadius: number;
  strength?: number;
}

export type MicroHabitat = "shade_fern" | "thermal_fungi" | "dry_scree" | "sun_meadow";

export interface EcologyFieldSample {
  shade: number;
  moisture: number;
  heat: number;
  clearance: number;
  habitat: MicroHabitat;
}

export interface EcologyFieldGrid {
  width: number;
  height: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  shade: Float32Array;
  moisture: Float32Array;
  heat: Float32Array;
  clearance: Float32Array;
}

export interface EcologyFieldBuildConfig {
  width?: number;
  height?: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  occluders?: ReadonlyArray<EcologyOccluder>;
  waterFlow?: Float32Array;
  waterFlowWidth?: number;
  waterFlowHeight?: number;
  sampleWaterDepth?: (x: number, z: number) => number;
  sampleGeothermalHeat?: (x: number, z: number) => number;
  sampleCorridorClearance?: (x: number, z: number) => number;
  seed?: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v >= 1 ? 1 : v;
}

function hash21(ix: number, iz: number, seed: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise2(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash21(ix, iz, seed);
  const b = hash21(ix + 1, iz, seed);
  const c = hash21(ix, iz + 1, seed);
  const d = hash21(ix + 1, iz + 1, seed);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

function fbm2(x: number, z: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 3; i++) {
    sum += amp * valueNoise2(x * freq, z * freq, seed + i * 19.3);
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum / 0.875;
}

function sampleNormalizedGrid(
  data: Float32Array | undefined,
  gw: number,
  gh: number,
  u: number,
  v: number,
  maxNorm: number,
): number {
  if (!data || gw < 2 || gh < 2 || maxNorm <= 1e-6) return 0;
  const fx = clamp01(u) * (gw - 1);
  const fy = clamp01(v) * (gh - 1);
  const x0 = Math.min(gw - 2, Math.floor(fx));
  const y0 = Math.min(gh - 2, Math.floor(fy));
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = y0 * gw + x0;
  const v00 = data[i00];
  const v10 = data[i00 + 1];
  const v01 = data[i00 + gw];
  const v11 = data[i00 + gw + 1];
  const interp = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  return clamp01(interp / maxNorm);
}

/**
 * Classifies a micro-habitat directly from continuous shade, moisture, and heat channels.
 */
export function classifyMicroHabitat(
  shade: number,
  moisture: number,
  heat: number,
): MicroHabitat {
  const s = clamp01(shade);
  const m = clamp01(moisture);
  const h = clamp01(heat);
  if (h >= 0.38 || (h >= 0.16 && m >= 0.66 && s >= 0.25)) return "thermal_fungi";
  if (s >= 0.38 && m >= 0.32) return "shade_fern";
  if (m <= 0.28 && s <= 0.24) return "dry_scree";
  return "sun_meadow";
}

/**
 * Bakes a 2D ecological density field combining canopy/boulder occlusion shade,
 * hydraulic water-flow & stream moisture, geothermal heat, and road corridor clearance.
 */
export function buildEcologyFieldGrid(config: EcologyFieldBuildConfig): EcologyFieldGrid {
  const width = Math.max(8, Math.min(128, Math.floor(config.width ?? 48)));
  const height = Math.max(8, Math.min(128, Math.floor(config.height ?? 48)));
  const minX = config.minX;
  const minZ = config.minZ;
  const maxX = Math.max(minX + 1, config.maxX);
  const maxZ = Math.max(minZ + 1, config.maxZ);
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const seed = config.seed ?? 2026;
  const occluders = config.occluders ?? [];

  const total = width * height;
  const shade = new Float32Array(total);
  const moisture = new Float32Array(total);
  const heat = new Float32Array(total);
  const clearance = new Float32Array(total);

  let maxFlow = 0;
  if (config.waterFlow) {
    for (let i = 0; i < config.waterFlow.length; i++) {
      if (config.waterFlow[i] > maxFlow) maxFlow = config.waterFlow[i];
    }
  }
  const flowW = config.waterFlowWidth ?? 0;
  const flowH = config.waterFlowHeight ?? 0;

  for (let iz = 0; iz < height; iz++) {
    const v = iz / (height - 1);
    const wz = minZ + v * spanZ;
    for (let ix = 0; ix < width; ix++) {
      const u = ix / (width - 1);
      const wx = minX + u * spanX;
      const idx = iz * width + ix;

      // 1. Soft canopy/boulder/structure occlusion shade (subtle sun-angle offset)
      let shadeAcc = 0;
      for (let k = 0; k < occluders.length; k++) {
        const occ = occluders[k];
        const r = Math.max(0.5, occ.radius);
        const dx = wx - (occ.x + r * 0.22);
        const dz = wz - (occ.z + r * 0.16);
        const dist = Math.hypot(dx, dz);
        const outerR = r * (occ.kind === "tree" ? 2.2 : 1.75);
        if (dist < outerR) {
          const t = 1 - dist / outerR;
          const strength =
            occ.strength ??
            (occ.kind === "tree" ? 0.72 : occ.kind === "structure" ? 0.85 : 0.6);
          shadeAcc += strength * t * t * (3 - 2 * t);
        }
      }
      const sVal = clamp01(shadeAcc);
      shade[idx] = sVal;

      // 2. Moisture field: multi-octave soil fBM + hydraulic waterFlow + stream bank wetness
      const macroMoist = fbm2(wx * 0.036, wz * 0.036, seed + 11.7);
      const flowBoost = sampleNormalizedGrid(config.waterFlow, flowW, flowH, u, v, maxFlow * 0.65);
      let bankBoost = 0;
      if (config.sampleWaterDepth) {
        const wd = Math.max(0, config.sampleWaterDepth(wx, wz));
        if (wd > 0.01) {
          bankBoost = Math.min(0.65, 0.28 + wd * 0.55);
        } else {
          // 1-ring moisture diffusion around stream banks
          const probeOffsets = [
            [4, 0],
            [-4, 0],
            [0, 4],
            [0, -4],
            [7, 7],
            [-7, -7],
          ];
          for (let p = 0; p < probeOffsets.length; p++) {
            const [ox, oz] = probeOffsets[p];
            const pd = Math.max(0, config.sampleWaterDepth(wx + ox, wz + oz));
            if (pd > 0.02) {
              bankBoost = Math.max(bankBoost, p < 4 ? 0.36 : 0.18);
            }
          }
        }
      }
      const mVal = clamp01(macroMoist * 0.58 + flowBoost * 0.28 + bankBoost + sVal * 0.16);
      moisture[idx] = mVal;

      // 3. Geothermal heat field damped by canopy shade and water evaporation
      const rawHeat = config.sampleGeothermalHeat ? clamp01(config.sampleGeothermalHeat(wx, wz)) : 0;
      const hVal = clamp01(rawHeat * (1 - sVal * 0.25 - bankBoost * 0.35));
      heat[idx] = hVal;

      // 4. Signed road corridor clearance (< 0 inside roadway/shoulder, >= 0 clear)
      clearance[idx] = config.sampleCorridorClearance
        ? config.sampleCorridorClearance(wx, wz)
        : 100;
    }
  }

  return { width, height, minX, minZ, maxX, maxZ, shade, moisture, heat, clearance };
}

/**
 * Samples the baked 2D ecological density field with bilinear filtering.
 */
export function sampleEcologyField(
  field: EcologyFieldGrid,
  x: number,
  z: number,
): EcologyFieldSample {
  if (x < field.minX || x > field.maxX || z < field.minZ || z > field.maxZ) {
    return {
      shade: 0,
      moisture: 0.45,
      heat: 0,
      clearance: 100,
      habitat: "sun_meadow",
    };
  }
  const u = clamp01((x - field.minX) / Math.max(1e-6, field.maxX - field.minX));
  const v = clamp01((z - field.minZ) / Math.max(1e-6, field.maxZ - field.minZ));
  const fx = u * (field.width - 1);
  const fz = v * (field.height - 1);
  const x0 = Math.min(field.width - 2, Math.floor(fx));
  const z0 = Math.min(field.height - 2, Math.floor(fz));
  const tx = fx - x0;
  const tz = fz - z0;

  const w00 = (1 - tx) * (1 - tz);
  const w10 = tx * (1 - tz);
  const w01 = (1 - tx) * tz;
  const w11 = tx * tz;

  const i00 = z0 * field.width + x0;
  const i10 = i00 + 1;
  const i01 = i00 + field.width;
  const i11 = i01 + 1;

  const shade =
    field.shade[i00] * w00 +
    field.shade[i10] * w10 +
    field.shade[i01] * w01 +
    field.shade[i11] * w11;
  const moisture =
    field.moisture[i00] * w00 +
    field.moisture[i10] * w10 +
    field.moisture[i01] * w01 +
    field.moisture[i11] * w11;
  const heat =
    field.heat[i00] * w00 +
    field.heat[i10] * w10 +
    field.heat[i01] * w01 +
    field.heat[i11] * w11;
  const clearance =
    field.clearance[i00] * w00 +
    field.clearance[i10] * w10 +
    field.clearance[i01] * w01 +
    field.clearance[i11] * w11;

  return {
    shade,
    moisture,
    heat,
    clearance,
    habitat: classifyMicroHabitat(shade, moisture, heat),
  };
}

/**
 * Evaluates spherical micro-habitat coupling for exoplanet surface scatter by
 * merging planetary geothermal flux, moisture, and angular canopy/pillar occlusion.
 */
export function evaluateSphericalEcology(
  nx: number,
  ny: number,
  nz: number,
  baseMoisture: number,
  baseGeothermalFlux: number,
  occluders: ReadonlyArray<SphericalEcologyOccluder>,
): { shade: number; moisture: number; heat: number; habitat: MicroHabitat } {
  let shadeAcc = 0;
  for (let i = 0; i < occluders.length; i++) {
    const occ = occluders[i];
    const dot = Math.max(-1, Math.min(1, nx * occ.nx + ny * occ.ny + nz * occ.nz));
    const angle = Math.acos(dot);
    if (angle < occ.angularRadius) {
      const t = 1 - angle / Math.max(1e-4, occ.angularRadius);
      shadeAcc += (occ.strength ?? 0.65) * t * t * (3 - 2 * t);
    }
  }
  const shade = clamp01(shadeAcc);
  const moisture = clamp01(baseMoisture + shade * 0.22);
  const heat = clamp01(baseGeothermalFlux * (1 - shade * 0.18));
  return {
    shade,
    moisture,
    heat,
    habitat: classifyMicroHabitat(shade, moisture, heat),
  };
}
