/**
 * Houdini-Style Procedural Rule Graph (DOM-Free Single Source of Truth).
 *
 * Pure deterministic mathematical rules shared between client visualizers,
 * regression tests, and tooling:
 * 1. Droplet-based Hydraulic & Thermal Erosion with water flux accumulation
 * 2. SDF-Constrained Auto-Rerouting Roads, Timber Boardwalks & Stone Bridges
 * 3. Organic Multi-Generation Flora Colony Propagation (Poisson-disk filtered)
 * 4. Surface-Aligned Micro-Fauna Swarm (Dragonflies, Luminous Moths, Crystal Spiders)
 * 5. Divergence-Free 3D Curl-Noise Global Wind Field
 */

// ---------------------------------------------------------------------------
// Deterministic PRNG & Math Helpers
// ---------------------------------------------------------------------------

function createPrng(seed: number): () => number {
  let state = (Math.floor(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// 1. Hydraulic & Thermal Erosion
// ---------------------------------------------------------------------------

export interface ErosionConfig {
  seed: number;
  droplets: number;
  maxLifetime: number;
  inertia: number;
  sedimentCapacityFactor: number;
  minSedimentCapacity: number;
  erodeSpeed: number;
  depositSpeed: number;
  evaporateSpeed: number;
  gravity: number;
  erosionRadius: number;
  thermalIterations: number;
  talusAngle: number;
  thermalRate: number;
}

export interface ErosionResult {
  heights: Float32Array;
  waterFlow: Float32Array;
  sediment: Float32Array;
  width: number;
  height: number;
  erodedVolume: number;
}

const DEFAULT_EROSION_CONFIG: ErosionConfig = {
  seed: 2026,
  droplets: 1400,
  maxLifetime: 48,
  inertia: 0.25,
  sedimentCapacityFactor: 4.0,
  minSedimentCapacity: 0.01,
  erodeSpeed: 0.32,
  depositSpeed: 0.28,
  evaporateSpeed: 0.025,
  gravity: 4.0,
  erosionRadius: 2,
  thermalIterations: 6,
  talusAngle: 0.75,
  thermalRate: 0.22,
};

interface BrushOffset {
  dx: number;
  dy: number;
  weight: number;
}

function buildErosionBrush(radius: number): BrushOffset[] {
  const r = Math.max(0, Math.min(6, Math.round(radius)));
  if (r === 0) return [{ dx: 0, dy: 0, weight: 1 }];
  const offsets: BrushOffset[] = [];
  let weightSum = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const dist = Math.hypot(dx, dy);
      if (dist <= r) {
        const w = Math.max(0, 1 - dist / (r + 0.5));
        offsets.push({ dx, dy, weight: w });
        weightSum += w;
      }
    }
  }
  if (weightSum > 0) {
    for (const o of offsets) o.weight /= weightSum;
  }
  return offsets;
}

function sampleHeightAndGradient(
  heights: Float32Array,
  width: number,
  posX: number,
  posY: number,
): { height: number; gx: number; gy: number } {
  const coordX = Math.floor(posX);
  const coordY = Math.floor(posY);
  const x = posX - coordX;
  const y = posY - coordY;

  const idx = coordY * width + coordX;
  const hNW = heights[idx];
  const hNE = heights[idx + 1];
  const hSW = heights[idx + width];
  const hSE = heights[idx + width + 1];

  const gx = (hNE - hNW) * (1 - y) + (hSE - hSW) * y;
  const gy = (hSW - hNW) * (1 - x) + (hSE - hNE) * x;
  const height =
    hNW * (1 - x) * (1 - y) +
    hNE * x * (1 - y) +
    hSW * (1 - x) * y +
    hSE * x * y;

  return { height, gx, gy };
}

/**
 * Runs deterministic droplet-based hydraulic erosion followed by thermal talus
 * relaxation on a 2D heightfield. Accumulates a water flux map (`waterFlow`)
 * to expose natural drainage channels, riverbeds, and waterfall chutes.
 */
export function runHydraulicErosion(
  initialHeights: Float32Array,
  width: number,
  height: number,
  options?: Partial<ErosionConfig>,
): ErosionResult {
  const w = Math.max(2, Math.floor(width));
  const h = Math.max(2, Math.floor(height));
  const cellCount = w * h;
  const cfg: ErosionConfig = { ...DEFAULT_EROSION_CONFIG, ...options };

  const heights = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const v = i < initialHeights.length ? initialHeights[i] : 0;
    heights[i] = Number.isFinite(v) ? v : 0;
  }

  const waterFlow = new Float32Array(cellCount);
  const sediment = new Float32Array(cellCount);
  let erodedVolume = 0;

  if (w < 3 || h < 3) {
    return { heights, waterFlow, sediment, width: w, height: h, erodedVolume };
  }

  const rng = createPrng(cfg.seed);
  const brush = buildErosionBrush(cfg.erosionRadius);
  const maxX = w - 1.001;
  const maxY = h - 1.001;

  for (let d = 0; d < cfg.droplets; d++) {
    let posX = 1 + rng() * (w - 3);
    let posY = 1 + rng() * (h - 3);
    let dirX = 0;
    let dirY = 0;
    let speed = 1;
    let water = 1;
    let carried = 0;

    for (let step = 0; step < cfg.maxLifetime; step++) {
      const nodeX = Math.floor(posX);
      const nodeY = Math.floor(posY);
      const ox = posX - nodeX;
      const oy = posY - nodeY;
      const cellIdx = nodeY * w + nodeX;

      const sample = sampleHeightAndGradient(heights, w, posX, posY);

      dirX = dirX * cfg.inertia - sample.gx * (1 - cfg.inertia);
      dirY = dirY * cfg.inertia - sample.gy * (1 - cfg.inertia);
      const len = Math.hypot(dirX, dirY);
      if (len > 1e-6) {
        dirX /= len;
        dirY /= len;
      } else {
        const angle = rng() * Math.PI * 2;
        dirX = Math.cos(angle);
        dirY = Math.sin(angle);
      }

      const newX = posX + dirX;
      const newY = posY + dirY;

      if (newX < 0 || newX >= maxX || newY < 0 || newY >= maxY) {
        break;
      }

      const newSample = sampleHeightAndGradient(heights, w, newX, newY);
      const deltaH = newSample.height - sample.height;

      // Accumulate bilinear water flux to trace natural rivers and cascades
      const flux = water * Math.min(speed, 8);
      waterFlow[cellIdx] += flux * (1 - ox) * (1 - oy);
      waterFlow[cellIdx + 1] += flux * ox * (1 - oy);
      waterFlow[cellIdx + w] += flux * (1 - ox) * oy;
      waterFlow[cellIdx + w + 1] += flux * ox * oy;

      const capacity = Math.max(
        -deltaH * speed * water * cfg.sedimentCapacityFactor,
        cfg.minSedimentCapacity,
      );

      if (carried > capacity || deltaH > 0) {
        const depositAmount =
          deltaH > 0
            ? Math.min(deltaH, carried)
            : (carried - capacity) * cfg.depositSpeed;
        carried -= depositAmount;

        const wNW = (1 - ox) * (1 - oy);
        const wNE = ox * (1 - oy);
        const wSW = (1 - ox) * oy;
        const wSE = ox * oy;

        heights[cellIdx] += depositAmount * wNW;
        heights[cellIdx + 1] += depositAmount * wNE;
        heights[cellIdx + w] += depositAmount * wSW;
        heights[cellIdx + w + 1] += depositAmount * wSE;

        sediment[cellIdx] += depositAmount * wNW;
        sediment[cellIdx + 1] += depositAmount * wNE;
        sediment[cellIdx + w] += depositAmount * wSW;
        sediment[cellIdx + w + 1] += depositAmount * wSE;
      } else {
        const erodeAmount = Math.min(
          (capacity - carried) * cfg.erodeSpeed,
          -deltaH,
        );
        if (erodeAmount > 0) {
          let actualEroded = 0;
          for (let b = 0; b < brush.length; b++) {
            const bx = nodeX + brush[b].dx;
            const by = nodeY + brush[b].dy;
            if (bx < 0 || bx >= w || by < 0 || by >= h) continue;
            const bIdx = by * w + bx;
            const delta = erodeAmount * brush[b].weight;
            heights[bIdx] -= delta;
            actualEroded += delta;
          }
          carried += actualEroded;
          erodedVolume += actualEroded;
        }
      }

      speed = Math.sqrt(
        Math.max(0.01, speed * speed + Math.max(-deltaH, 0) * cfg.gravity),
      );
      if (speed > 20) speed = 20;
      water *= 1 - cfg.evaporateSpeed;
      posX = newX;
      posY = newY;
      if (water < 0.005) break;
    }
  }

  // Thermal talus-angle smoothing pass (symmetric delta accumulation)
  const thermalDelta = new Float32Array(cellCount);
  const dirs: ReadonlyArray<[number, number, number]> = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, -1, Math.SQRT2],
  ];

  for (let iter = 0; iter < cfg.thermalIterations; iter++) {
    thermalDelta.fill(0);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        const centerH = heights[idx];
        let maxDiff = 0;
        let totalExcess = 0;

        for (let k = 0; k < dirs.length; k++) {
          const [dx, dy, dist] = dirs[k];
          const nIdx = (y + dy) * w + (x + dx);
          const diff = centerH - heights[nIdx];
          const talus = cfg.talusAngle * dist;
          if (diff > talus) {
            totalExcess += diff - talus;
            if (diff - talus > maxDiff) maxDiff = diff - talus;
          }
        }

        if (totalExcess > 1e-6) {
          const moveTotal = cfg.thermalRate * maxDiff * 0.5;
          thermalDelta[idx] -= moveTotal;
          for (let k = 0; k < dirs.length; k++) {
            const [dx, dy, dist] = dirs[k];
            const nIdx = (y + dy) * w + (x + dx);
            const diff = centerH - heights[nIdx];
            const talus = cfg.talusAngle * dist;
            if (diff > talus) {
              const share = moveTotal * ((diff - talus) / totalExcess);
              thermalDelta[nIdx] += share;
              sediment[nIdx] += share;
            }
          }
        }
      }
    }
    for (let i = 0; i < cellCount; i++) {
      heights[i] += thermalDelta[i];
    }
  }

  return {
    heights,
    waterFlow,
    sediment,
    width: w,
    height: h,
    erodedVolume,
  };
}

// ---------------------------------------------------------------------------
// 2. SDF-Constrained Auto-Rerouting Roads, Timber Boardwalks & Stone Bridges
// ---------------------------------------------------------------------------

export interface RoadObstacle {
  id: string;
  x: number;
  z: number;
  radius: number;
  kind: "tree" | "boulder" | "structure";
}

export interface RoadNode {
  x: number;
  y: number;
  z: number;
  kind: "path" | "stone_bridge" | "timber_boardwalk";
  width: number;
  tangentX: number;
  tangentZ: number;
  clearance: number;
}

export interface RoadSolution {
  nodes: RoadNode[];
  bridgeSpans: number;
  boardwalkSpans: number;
  reroutedAroundIds: string[];
  totalLength: number;
}

export interface RoadSolveOptions {
  samples?: number;
  iterations?: number;
  roadWidth?: number;
  margin?: number;
}

/**
 * Solves a smooth road curve from `start` to `end` that automatically reroutes
 * around circular SDF obstacles with verified clearance >= obstacle.radius + margin,
 * and automatically classifies elevated stone bridges over deep water and timber
 * boardwalks over shallow water or steep wet banks.
 */
export function solveSdfConstrainedRoad(
  start: { x: number; z: number },
  end: { x: number; z: number },
  obstacles: RoadObstacle[],
  sampleGroundY: (x: number, z: number) => number,
  sampleWaterDepth: (x: number, z: number) => number,
  options?: RoadSolveOptions,
): RoadSolution {
  const samples = Math.max(4, Math.floor(options?.samples ?? 44));
  const iterations = Math.max(10, Math.floor(options?.iterations ?? 96));
  const roadWidth = Math.max(0.8, options?.roadWidth ?? 3.2);
  const margin = Math.max(0.05, options?.margin ?? 1.2);

  const chordDx = end.x - start.x;
  const chordDz = end.z - start.z;
  const chordLen = Math.hypot(chordDx, chordDz) || 1;
  const chordTx = chordDx / chordLen;
  const chordTz = chordDz / chordLen;
  const perpX = -chordTz;
  const perpZ = chordTx;

  // Deterministic bypass side per obstacle so all polyline vertices sweep around one clean side
  const obstacleBypassSide = obstacles.map((obs) => {
    const relX = obs.x - start.x;
    const relZ = obs.z - start.z;
    const lateral = relX * perpX + relZ * perpZ;
    // If obstacle sits directly on the chord (lateral ~ 0), choose +1 consistently
    return lateral >= 0 ? -1 : 1;
  });

  // Initialize polyline vertices
  const pts: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < samples; i++) {
    const t = i / (samples - 1);
    pts.push({
      x: start.x + chordDx * t,
      z: start.z + chordDz * t,
    });
  }

  const reroutedSet = new Set<string>();
  const nextPts: Array<{ x: number; z: number }> = pts.map((p) => ({ ...p }));

  // Check if baseline chord interacts with any obstacle
  for (let o = 0; o < obstacles.length; o++) {
    const obs = obstacles[o];
    const reqDist = obs.radius + margin;
    const proj = clampVal(
      ((obs.x - start.x) * chordDx + (obs.z - start.z) * chordDz) /
        (chordLen * chordLen),
      0,
      1,
    );
    const closestX = start.x + chordDx * proj;
    const closestZ = start.z + chordDz * proj;
    if (Math.hypot(obs.x - closestX, obs.z - closestZ) < reqDist) {
      reroutedSet.add(obs.id);
    }
  }

  // Iterative elastic spline relaxation + SDF repulsion
  for (let iter = 0; iter < iterations; iter++) {
    nextPts[0].x = start.x;
    nextPts[0].z = start.z;
    nextPts[samples - 1].x = end.x;
    nextPts[samples - 1].z = end.z;

    // 1. Elastic tension smoothing along polyline
    const tension = 0.42;
    for (let i = 1; i < samples - 1; i++) {
      const avgX = 0.5 * (pts[i - 1].x + pts[i + 1].x);
      const avgZ = 0.5 * (pts[i - 1].z + pts[i + 1].z);
      nextPts[i].x = pts[i].x + (avgX - pts[i].x) * tension;
      nextPts[i].z = pts[i].z + (avgZ - pts[i].z) * tension;
    }

    // 2. SDF repulsive gradient projection around obstacles
    const earlyPhase = iter < Math.floor(iterations * 0.45);
    for (let i = 1; i < samples - 1; i++) {
      let px = nextPts[i].x;
      let pz = nextPts[i].z;

      for (let o = 0; o < obstacles.length; o++) {
        const obs = obstacles[o];
        const reqDist = obs.radius + margin;
        const shoulderDist = reqDist + Math.max(1.2, roadWidth * 0.5);
        const dx = px - obs.x;
        const dz = pz - obs.z;
        const dist = Math.hypot(dx, dz);

        if (dist < shoulderDist) {
          const side = obstacleBypassSide[o];
          let nx: number;
          let nz: number;

          if (dist < 0.25) {
            nx = perpX * side;
            nz = perpZ * side;
          } else {
            nx = dx / dist;
            nz = dz / dist;
            // During early relaxation, steer nodes approaching head-on toward the chosen bypass side
            if (earlyPhase && dist < reqDist * 0.85) {
              const sideDot = nx * perpX * side + nz * perpZ * side;
              if (sideDot < 0.35) {
                nx = nx * 0.4 + perpX * side * 0.6;
                nz = nz * 0.4 + perpZ * side * 0.6;
                const nLen = Math.hypot(nx, nz) || 1;
                nx /= nLen;
                nz /= nLen;
              }
            }
          }

          if (dist < reqDist) {
            reroutedSet.add(obs.id);
            const targetDist = reqDist + 0.08;
            px = obs.x + nx * targetDist;
            pz = obs.z + nz * targetDist;
          } else {
            const t = (shoulderDist - dist) / (shoulderDist - reqDist);
            const push = t * t * 0.32;
            px += nx * push;
            pz += nz * push;
          }
        }
      }

      nextPts[i].x = px;
      nextPts[i].z = pz;
    }

    // Copy back
    for (let i = 0; i < samples; i++) {
      pts[i].x = nextPts[i].x;
      pts[i].z = nextPts[i].z;
    }
  }

  // Final hard SDF projection passes so every interior node strictly honors clearance >= radius + margin
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 1; i < samples - 1; i++) {
      for (let o = 0; o < obstacles.length; o++) {
        const obs = obstacles[o];
        const reqDist = obs.radius + margin;
        const dx = pts[i].x - obs.x;
        const dz = pts[i].z - obs.z;
        const dist = Math.hypot(dx, dz);
        if (dist < reqDist) {
          reroutedSet.add(obs.id);
          const side = obstacleBypassSide[o];
          const nx = dist > 1e-4 ? dx / dist : perpX * side;
          const nz = dist > 1e-4 ? dz / dist : perpZ * side;
          pts[i].x = obs.x + nx * (reqDist + 0.02);
          pts[i].z = obs.z + nz * (reqDist + 0.02);
        }
      }
    }
  }

  // Classify nodes by water depth and bank slope
  const groundYs = new Float64Array(samples);
  const waterDepths = new Float64Array(samples);
  const waterSurfaceYs = new Float64Array(samples);
  const kinds: Array<RoadNode["kind"]> = new Array(samples);

  const slopeEps = 0.6;
  for (let i = 0; i < samples; i++) {
    const { x, z } = pts[i];
    const gy = sampleGroundY(x, z);
    const wd = Math.max(0, sampleWaterDepth(x, z));
    groundYs[i] = gy;
    waterDepths[i] = wd;
    waterSurfaceYs[i] = gy + wd;

    const gx =
      (sampleGroundY(x + slopeEps, z) - sampleGroundY(x - slopeEps, z)) /
      (2 * slopeEps);
    const gz =
      (sampleGroundY(x, z + slopeEps) - sampleGroundY(x, z - slopeEps)) /
      (2 * slopeEps);
    const slope = Math.hypot(gx, gz);

    if (wd > 0.35) {
      kinds[i] = "stone_bridge";
    } else if (wd > 0.05 || (wd > 0.01 && slope > 0.35)) {
      kinds[i] = "timber_boardwalk";
    } else {
      kinds[i] = "path";
    }
  }

  // Compute node elevations with architectural bridge arches above water
  const nodeYs = new Float64Array(samples);
  for (let i = 0; i < samples; i++) {
    if (kinds[i] === "path") {
      nodeYs[i] = groundYs[i] + 0.08;
    } else if (kinds[i] === "timber_boardwalk") {
      nodeYs[i] = Math.max(groundYs[i] + 0.35, waterSurfaceYs[i] + 0.42);
    } else {
      nodeYs[i] = Math.max(groundYs[i] + 1.05, waterSurfaceYs[i] + 0.95);
    }
  }

  // Count contiguous spans and apply graceful parabolic arches to stone bridge runs
  let bridgeSpans = 0;
  let boardwalkSpans = 0;

  let idx = 0;
  while (idx < samples) {
    const k = kinds[idx];
    let endIdx = idx;
    while (endIdx + 1 < samples && kinds[endIdx + 1] === k) {
      endIdx++;
    }
    if (k === "stone_bridge") {
      bridgeSpans++;
      let maxWaterSurface = -Infinity;
      let spanLen = 0;
      for (let j = idx; j <= endIdx; j++) {
        if (waterSurfaceYs[j] > maxWaterSurface) {
          maxWaterSurface = waterSurfaceYs[j];
        }
        if (j > idx) {
          spanLen += Math.hypot(pts[j].x - pts[j - 1].x, pts[j].z - pts[j - 1].z);
        }
      }
      const deckBase = maxWaterSurface + 0.95;
      const archCrown = Math.min(2.1, 0.55 + spanLen * 0.055);
      const count = endIdx - idx + 1;
      for (let j = idx; j <= endIdx; j++) {
        const u = count > 1 ? (j - idx) / (count - 1) : 0.5;
        const arch = Math.sin(u * Math.PI) * archCrown;
        nodeYs[j] = Math.max(nodeYs[j], deckBase + arch);
      }
    } else if (k === "timber_boardwalk") {
      boardwalkSpans++;
    }
    idx = endIdx + 1;
  }

  // Assemble RoadNode list with tangents, clearance, and total length
  const nodes: RoadNode[] = [];
  let totalLength = 0;

  for (let i = 0; i < samples; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(samples - 1, i + 1)];
    const tdx = next.x - prev.x;
    const tdz = next.z - prev.z;
    const tLen = Math.hypot(tdx, tdz) || 1;
    const tangentX = tdx / tLen;
    const tangentZ = tdz / tLen;

    let minClearance = Infinity;
    for (let o = 0; o < obstacles.length; o++) {
      const obs = obstacles[o];
      const d = Math.hypot(pts[i].x - obs.x, pts[i].z - obs.z) - obs.radius;
      if (d < minClearance) minClearance = d;
    }

    if (i > 0) {
      totalLength += Math.hypot(
        pts[i].x - pts[i - 1].x,
        nodeYs[i] - nodeYs[i - 1],
        pts[i].z - pts[i - 1].z,
      );
    }

    const nodeWidth =
      kinds[i] === "stone_bridge"
        ? roadWidth * 1.08
        : kinds[i] === "timber_boardwalk"
          ? roadWidth * 0.94
          : roadWidth;

    nodes.push({
      x: pts[i].x,
      y: nodeYs[i],
      z: pts[i].z,
      kind: kinds[i],
      width: nodeWidth,
      tangentX,
      tangentZ,
      clearance: minClearance,
    });
  }

  return {
    nodes,
    bridgeSpans,
    boardwalkSpans,
    reroutedAroundIds: Array.from(reroutedSet),
    totalLength,
  };
}

// ---------------------------------------------------------------------------
// 3. Organic Flora Colony Propagation
// ---------------------------------------------------------------------------

export type FloraSpecies = "sun_frond" | "frost_fern" | "ember_reed";

export interface ColonySeed {
  x: number;
  z: number;
  species: FloraSpecies;
  age?: number;
}

export interface ColonyInstance {
  x: number;
  y: number;
  z: number;
  species: FloraSpecies;
  scale: number;
  yaw: number;
  generation: number;
  phase: number;
}

export interface ColonyPropagationOptions {
  maxInstances?: number;
  radius?: number;
  minSpacing?: number;
  seed?: number;
  maxSlope?: number;
}

/**
 * Propagates multi-generation botanical colonies from mother seeds using
 * deterministic Poisson-disk rejection sampling filtered by terrain slope and
 * minimum plant spacing.
 */
export function propagateFloraColony(
  seeds: ColonySeed[],
  sampleGroundY: (x: number, z: number) => number,
  sampleSlope: (x: number, z: number) => number,
  options?: ColonyPropagationOptions,
): ColonyInstance[] {
  const maxInstances = Math.max(1, Math.floor(options?.maxInstances ?? 96));
  const radius = Math.max(2, options?.radius ?? 11);
  const minSpacing = Math.max(0.25, options?.minSpacing ?? 1.15);
  const maxSlope = Math.max(0.05, options?.maxSlope ?? 0.72);
  const rng = createPrng(options?.seed ?? 1337);

  const instances: ColonyInstance[] = [];
  const minSpacingSq = minSpacing * minSpacing;

  const isFarEnough = (x: number, z: number): boolean => {
    for (let i = 0; i < instances.length; i++) {
      const dx = instances[i].x - x;
      const dz = instances[i].z - z;
      if (dx * dx + dz * dz < minSpacingSq) return false;
    }
    return true;
  };

  interface ParentMeta {
    inst: ColonyInstance;
    seedOriginX: number;
    seedOriginZ: number;
  }

  const gen0Parents: ParentMeta[] = [];

  // Generation 0: mature mother specimens
  for (const s of seeds) {
    if (instances.length >= maxInstances) break;
    const slope = sampleSlope(s.x, s.z);
    if (!Number.isFinite(slope) || slope > maxSlope) continue;
    if (!isFarEnough(s.x, s.z)) continue;
    const ageFactor = clampVal(s.age ?? 1.0, 0.5, 2.0);
    const inst: ColonyInstance = {
      x: s.x,
      y: sampleGroundY(s.x, s.z),
      z: s.z,
      species: s.species,
      scale: (1.05 + rng() * 0.28) * Math.sqrt(ageFactor),
      yaw: rng() * Math.PI * 2,
      generation: 0,
      phase: rng() * Math.PI * 2,
    };
    instances.push(inst);
    gen0Parents.push({ inst, seedOriginX: s.x, seedOriginZ: s.z });
  }

  // Generation 1: organic ring of primary offspring around each mother specimen
  const gen1Parents: ParentMeta[] = [];
  const perMotherAttempts = 32;
  const perMotherTarget = Math.max(4, Math.min(12, Math.floor(maxInstances / Math.max(1, gen0Parents.length * 2.4))));

  for (const parent of gen0Parents) {
    let spawned = 0;
    for (let attempt = 0; attempt < perMotherAttempts && spawned < perMotherTarget; attempt++) {
      if (instances.length >= maxInstances) break;
      const angle = rng() * Math.PI * 2;
      const rMin = minSpacing * 1.08;
      const rMax = Math.max(rMin + 0.6, radius * 0.58);
      const dist = rMin + Math.sqrt(rng()) * (rMax - rMin);
      const cx = parent.inst.x + Math.cos(angle) * dist;
      const cz = parent.inst.z + Math.sin(angle) * dist;

      const slope = sampleSlope(cx, cz);
      if (!Number.isFinite(slope) || slope > maxSlope) continue;
      if (!isFarEnough(cx, cz)) continue;

      const inst: ColonyInstance = {
        x: cx,
        y: sampleGroundY(cx, cz),
        z: cz,
        species: parent.inst.species,
        scale: 0.68 + rng() * 0.3,
        yaw: rng() * Math.PI * 2,
        generation: 1,
        phase: rng() * Math.PI * 2,
      };
      instances.push(inst);
      gen1Parents.push({
        inst,
        seedOriginX: parent.seedOriginX,
        seedOriginZ: parent.seedOriginZ,
      });
      spawned++;
    }
  }

  // Generation 2: outer daughter shoots propagating from generation-1 clusters
  const perGen1Attempts = 20;
  const perGen1Target = 4;

  for (const parent of gen1Parents) {
    let spawned = 0;
    for (let attempt = 0; attempt < perGen1Attempts && spawned < perGen1Target; attempt++) {
      if (instances.length >= maxInstances) break;
      const angle = rng() * Math.PI * 2;
      const rMin = minSpacing * 1.05;
      const rMax = Math.max(rMin + 0.5, radius * 0.45);
      const dist = rMin + rng() * (rMax - rMin);
      const cx = parent.inst.x + Math.cos(angle) * dist;
      const cz = parent.inst.z + Math.sin(angle) * dist;

      if (Math.hypot(cx - parent.seedOriginX, cz - parent.seedOriginZ) > radius) {
        continue;
      }
      const slope = sampleSlope(cx, cz);
      if (!Number.isFinite(slope) || slope > maxSlope) continue;
      if (!isFarEnough(cx, cz)) continue;

      const inst: ColonyInstance = {
        x: cx,
        y: sampleGroundY(cx, cz),
        z: cz,
        species: parent.inst.species,
        scale: 0.38 + rng() * 0.28,
        yaw: rng() * Math.PI * 2,
        generation: 2,
        phase: rng() * Math.PI * 2,
      };
      instances.push(inst);
      spawned++;
    }
  }

  return instances;
}

// ---------------------------------------------------------------------------
// 4. Global 3D Curl-Noise Wind Field
// ---------------------------------------------------------------------------

function potentialField(
  x: number,
  y: number,
  z: number,
  time: number,
): [number, number, number] {
  const sx = x * 0.085;
  const sy = y * 0.11;
  const sz = z * 0.085;
  const t = time * 0.55;

  const px =
    Math.sin(sy * 1.7 + t * 0.9) * Math.cos(sz * 1.3 - t * 0.6) +
    0.45 * Math.sin(sz * 2.9 + sx * 1.1 + t * 1.35);
  const py =
    Math.cos(sz * 1.5 + t * 0.8) * Math.sin(sx * 1.4 + t * 0.5) +
    0.45 * Math.cos(sx * 2.7 - sy * 1.2 + t * 1.15);
  const pz =
    Math.sin(sx * 1.6 - t * 0.7) * Math.cos(sy * 1.5 + t * 0.85) +
    0.45 * Math.sin(sy * 2.5 + sz * 1.4 - t * 1.25);

  return [px, py, pz];
}

/**
 * Evaluates a divergence-free 3D curl-noise wind field summed with a base
 * horizontal wind vector. Shared across foliage shaders, waterfall mist, and
 * micro-fauna flight steering.
 */
export function sampleCurlWind(
  x: number,
  y: number,
  z: number,
  time: number,
  baseWindX: number,
  baseWindZ: number,
): { x: number; y: number; z: number } {
  const eps = 0.05;
  const inv2Eps = 0.5 / eps;

  const [pxPosY, , pzPosY] = potentialField(x, y + eps, z, time);
  const [pxNegY, , pzNegY] = potentialField(x, y - eps, z, time);
  const [pxPosZ, pyPosZ] = potentialField(x, y, z + eps, time);
  const [pxNegZ, pyNegZ] = potentialField(x, y, z - eps, time);
  const [, pyPosX, pzPosX] = potentialField(x + eps, y, z, time);
  const [, pyNegX, pzNegX] = potentialField(x - eps, y, z, time);

  const dPzDy = (pzPosY - pzNegY) * inv2Eps;
  const dPyDz = (pyPosZ - pyNegZ) * inv2Eps;
  const dPxDz = (pxPosZ - pxNegZ) * inv2Eps;
  const dPzDx = (pzPosX - pzNegX) * inv2Eps;
  const dPyDx = (pyPosX - pyNegX) * inv2Eps;
  const dPxDy = (pxPosY - pxNegY) * inv2Eps;

  const gustStrength = 0.35 + 0.15 * Math.hypot(baseWindX, baseWindZ);
  return {
    x: baseWindX + (dPzDy - dPyDz) * gustStrength,
    y: (dPxDz - dPzDx) * gustStrength * 0.55,
    z: baseWindZ + (dPyDx - dPxDy) * gustStrength,
  };
}

// ---------------------------------------------------------------------------
// 5. Surface-Aligned Micro-Fauna (Dragonflies, Luminous Moths, Crystal Spiders)
// ---------------------------------------------------------------------------

export type MicroFaunaKind = "dragonfly" | "moth" | "spider";
export type MicroFaunaState = "flying" | "perched" | "crawling";

export interface MicroFaunaAgent {
  id: number;
  kind: MicroFaunaKind;
  state: MicroFaunaState;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  nx: number;
  ny: number;
  nz: number;
  yaw: number;
  stateTimer: number;
  wingPhase: number;
}

export interface SurfaceSample {
  y: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface LightAttractor {
  x: number;
  y: number;
  z: number;
  intensity: number;
}

function normalizeNormal(nx: number, ny: number, nz: number): [number, number, number] {
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6 || !Number.isFinite(len)) return [0, 1, 0];
  return [nx / len, ny / len, nz / len];
}

/**
 * Spawns a deterministic micro-fauna swarm of dragonflies, luminous moths,
 * and surface-crawling crystal spiders centered around `center`.
 */
export function createMicroFaunaSwarm(
  center: { x: number; z: number },
  count: number,
  sampleSurface: (x: number, z: number) => SurfaceSample,
  seed = 77,
): MicroFaunaAgent[] {
  const total = Math.max(0, Math.floor(count));
  const rng = createPrng(seed);
  const agents: MicroFaunaAgent[] = [];

  for (let i = 0; i < total; i++) {
    const kind: MicroFaunaKind =
      i % 4 === 0 ? "spider" : i % 3 === 1 ? "moth" : "dragonfly";
    const angle = rng() * Math.PI * 2;
    const dist = 1.5 + Math.sqrt(rng()) * 16;
    const x = center.x + Math.cos(angle) * dist;
    const z = center.z + Math.sin(angle) * dist;
    const surf = sampleSurface(x, z);
    const [nx, ny, nz] = normalizeNormal(surf.nx, surf.ny, surf.nz);
    const yaw = rng() * Math.PI * 2;

    if (kind === "spider") {
      const speed = 0.75 + rng() * 0.65;
      agents.push({
        id: i,
        kind,
        state: "crawling",
        x,
        y: surf.y + 0.03,
        z,
        vx: Math.sin(yaw) * speed,
        vy: 0,
        vz: Math.cos(yaw) * speed,
        nx,
        ny,
        nz,
        yaw,
        stateTimer: 1.5 + rng() * 4.0,
        wingPhase: rng() * Math.PI * 2,
      });
    } else {
      const startPerched = rng() < 0.22;
      const altitude = startPerched ? 0.04 : 1.1 + rng() * 3.2;
      const speed = startPerched ? 0 : kind === "dragonfly" ? 2.4 + rng() * 1.4 : 1.4 + rng() * 1.0;
      agents.push({
        id: i,
        kind,
        state: startPerched ? "perched" : "flying",
        x,
        y: surf.y + altitude,
        z,
        vx: Math.sin(yaw) * speed,
        vy: 0,
        vz: Math.cos(yaw) * speed,
        nx: startPerched ? nx : 0,
        ny: startPerched ? ny : 1,
        nz: startPerched ? nz : 0,
        yaw,
        stateTimer: 2.2 + rng() * 5.0,
        wingPhase: rng() * Math.PI * 2,
      });
    }
  }

  return agents;
}

/**
 * Advances the micro-fauna swarm by `dt` seconds.
 * - Spiders crawl across terrain staying flush to tilted surface normals.
 * - Dragonflies and luminous moths fly via curl-wind steering, steer toward
 *   active warm light attractors (phototaxis when `intensity > 0.2`), and
 *   periodically perch flush on sloped surfaces aligned to `(nx, ny, nz)`.
 */
export function stepMicroFaunaSwarm(
  agents: MicroFaunaAgent[],
  dt: number,
  time: number,
  sampleSurface: (x: number, z: number) => SurfaceSample,
  attractors: LightAttractor[],
  wind: { x: number; z: number },
): void {
  const safeDt = clampVal(Number.isFinite(dt) ? dt : 0, 0, 0.1);
  if (safeDt <= 0 || agents.length === 0) return;

  // Estimate soft swarm centroid to prevent infinite drift when no attractors are active
  let centroidX = 0;
  let centroidZ = 0;
  for (let i = 0; i < agents.length; i++) {
    centroidX += agents[i].x;
    centroidZ += agents[i].z;
  }
  centroidX /= agents.length;
  centroidZ /= agents.length;

  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];

    // Crystal spiders: always surface-crawling, strictly aligned to surface normal
    if (a.kind === "spider") {
      a.state = "crawling";
      a.stateTimer -= safeDt;
      if (a.stateTimer <= 0) {
        const turn = Math.sin(time * 1.9 + a.id * 3.17) * 1.45;
        a.yaw += turn;
        a.stateTimer = 1.6 + ((a.id * 0.618 + time * 0.37) % 1) * 3.2;
      }

      const wanderYaw = a.yaw + Math.sin(time * 1.2 + a.id * 1.7) * 0.35 * safeDt;
      const speed = 0.85 + 0.35 * Math.sin(time * 2.1 + a.id);
      let vx = Math.sin(wanderYaw) * speed;
      let vz = Math.cos(wanderYaw) * speed;

      // Soft tether toward swarm neighborhood
      const toHomeX = centroidX - a.x;
      const toHomeZ = centroidZ - a.z;
      const homeDist = Math.hypot(toHomeX, toHomeZ);
      if (homeDist > 22) {
        vx += (toHomeX / homeDist) * 0.8;
        vz += (toHomeZ / homeDist) * 0.8;
      }

      a.x += vx * safeDt;
      a.z += vz * safeDt;

      const surf = sampleSurface(a.x, a.z);
      const [nx, ny, nz] = normalizeNormal(surf.nx, surf.ny, surf.nz);
      const prevY = a.y;
      a.y = surf.y + 0.03;
      a.vx = vx;
      a.vy = (a.y - prevY) / safeDt;
      a.vz = vz;
      a.nx = nx;
      a.ny = ny;
      a.nz = nz;
      a.yaw = Math.atan2(vx, vz);
      a.wingPhase += safeDt * 12;
      continue;
    }

    // Check strongest active phototaxis light attractor (intensity > 0.2)
    let bestAttractor: LightAttractor | null = null;
    let bestScore = 0;
    for (let k = 0; k < attractors.length; k++) {
      const att = attractors[k];
      if (att.intensity <= 0.2) continue;
      const dist = Math.hypot(att.x - a.x, att.y - a.y, att.z - a.z);
      const score = att.intensity / (1 + dist * 0.05);
      if (score > bestScore) {
        bestScore = score;
        bestAttractor = att;
      }
    }

    a.stateTimer -= safeDt;

    if (a.state === "perched") {
      const surf = sampleSurface(a.x, a.z);
      const [nx, ny, nz] = normalizeNormal(surf.nx, surf.ny, surf.nz);
      a.y = surf.y + 0.04;
      a.vx = 0;
      a.vy = 0;
      a.vz = 0;
      a.nx = nx;
      a.ny = ny;
      a.nz = nz;
      a.wingPhase += safeDt * 2.4;

      const luredByLamp =
        bestAttractor !== null &&
        Math.hypot(bestAttractor.x - a.x, bestAttractor.z - a.z) < 28 &&
        bestAttractor.intensity > 0.4;

      if (a.stateTimer <= 0 || luredByLamp) {
        a.state = "flying";
        a.stateTimer = 4.2 + ((a.id * 0.731 + time * 0.19) % 1) * 5.0;
        a.vx = Math.sin(a.yaw) * 1.6;
        a.vy = 1.4;
        a.vz = Math.cos(a.yaw) * 1.6;
      }
      continue;
    }

    // Flying dragonfly / luminous moth
    const curl = sampleCurlWind(
      a.x,
      a.y,
      a.z,
      time + a.id * 0.23,
      wind.x * 0.18,
      wind.z * 0.18,
    );

    let ax = curl.x * 1.8;
    let ay = curl.y * 1.2;
    let az = curl.z * 1.8;

    const surf = sampleSurface(a.x, a.z);
    const preferredCruiseY =
      surf.y + (a.kind === "dragonfly" ? 1.7 + (a.id % 5) * 0.35 : 2.1 + (a.id % 4) * 0.4);

    if (bestAttractor) {
      const dx = bestAttractor.x - a.x;
      const dy = bestAttractor.y - a.y;
      const dz = bestAttractor.z - a.z;
      const distXZ = Math.hypot(dx, dz) || 1;
      const orbitRadius = a.kind === "moth" ? 1.4 : 2.4;
      const pullGain =
        (a.kind === "moth" ? 5.2 : 3.2) * clampVal(bestAttractor.intensity, 0.2, 2.5);

      // Radial attraction toward orbit shell around the warm light
      const radialFactor = clampVal((distXZ - orbitRadius) / 4.0, -0.35, 1.0);
      ax += (dx / distXZ) * pullGain * radialFactor;
      az += (dz / distXZ) * pullGain * radialFactor;
      // Gentle tangential swirl so insects dance around the lamp naturally
      const swirlDir = a.id % 2 === 0 ? 1 : -1;
      ax += (-dz / distXZ) * swirlDir * pullGain * 0.28;
      az += (dx / distXZ) * swirlDir * pullGain * 0.28;
      ay += clampVal(dy, -3, 3) * (a.kind === "moth" ? 2.4 : 1.6);
    } else {
      // Natural altitude keeping and gentle territory tether
      ay += (preferredCruiseY - a.y) * 1.8;
      const toHomeX = centroidX - a.x;
      const toHomeZ = centroidZ - a.z;
      const homeDist = Math.hypot(toHomeX, toHomeZ);
      if (homeDist > 24) {
        ax += (toHomeX / homeDist) * 2.2;
        az += (toHomeZ / homeDist) * 2.2;
      }
    }

    const damping = Math.exp(-1.4 * safeDt);
    a.vx = a.vx * damping + ax * safeDt;
    a.vy = a.vy * damping + ay * safeDt;
    a.vz = a.vz * damping + az * safeDt;

    const maxSpeed = a.kind === "dragonfly" ? 5.4 : 3.8;
    const spd = Math.hypot(a.vx, a.vy, a.vz);
    if (spd > maxSpeed) {
      const inv = maxSpeed / spd;
      a.vx *= inv;
      a.vy *= inv;
      a.vz *= inv;
    }

    a.x += a.vx * safeDt;
    a.y += a.vy * safeDt;
    a.z += a.vz * safeDt;

    const newSurf = sampleSurface(a.x, a.z);
    if (a.y < newSurf.y + 0.16) {
      a.y = newSurf.y + 0.16;
      if (a.vy < 0) a.vy = 0;
    }

    const horizSpd = Math.hypot(a.vx, a.vz);
    if (horizSpd > 0.08) {
      a.yaw = Math.atan2(a.vx, a.vz);
    }

    // Subtle banking normal during flight
    const bank = clampVal((ax * Math.cos(a.yaw) - az * Math.sin(a.yaw)) * 0.05, -0.35, 0.35);
    const [fnx, fny, fnz] = normalizeNormal(
      Math.cos(a.yaw) * bank,
      1,
      -Math.sin(a.yaw) * bank,
    );
    a.nx = fnx;
    a.ny = fny;
    a.nz = fnz;
    a.wingPhase += safeDt * (a.kind === "dragonfly" ? 44 : 26);

    // Periodically perch flush on tilted surface when not strongly phototactic
    if (a.stateTimer <= 0 && (!bestAttractor || bestAttractor.intensity < 0.45)) {
      const [snx, sny, snz] = normalizeNormal(newSurf.nx, newSurf.ny, newSurf.nz);
      a.state = "perched";
      a.y = newSurf.y + 0.04;
      a.vx = 0;
      a.vy = 0;
      a.vz = 0;
      a.nx = snx;
      a.ny = sny;
      a.nz = snz;
      a.stateTimer = 2.6 + ((a.id * 0.517 + time * 0.31) % 1) * 3.8;
    }
  }
}
