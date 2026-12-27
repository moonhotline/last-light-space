/**
 * Spherical Cube-Sphere Quadtree CDLOD Scheduler & Shared Geometry Contract (DOM-free SSOT).
 *
 * Pure mathematical node selection, conservative horizon culling, biome code mapping,
 * and shared CCW skirt-grid index generation used across both Web Worker WASM kernels
 * and the Three.js spherical terrain renderer.
 */

export type CubeFace = 0 | 1 | 2 | 3 | 4 | 5;

export interface SphericalCdlodNode {
  key: string;
  face: CubeFace;
  level: number;
  uMin: number;
  vMin: number;
  uMax: number;
  vMax: number;
  centerDir: { x: number; y: number; z: number };
  arcMeters: number;
  skirtDepth: number;
}

export interface CdlodSelectionOptions {
  maxLevel?: number;
  splitFactor?: number;
  horizonCullMargin?: number;
  maxNodes?: number;
}

const BIOME_NAME_TO_CODE: Readonly<Record<string, number>> = {
  volcanic: 0,
  arid_canyon: 1,
  cryo_ice: 2,
  oceanic: 3,
  emerald_biosphere: 4,
  verdant_meadow: 5,
  ringed_giant: 6,
  bioluminescent_jungle: 7,
  crystalline_tundra: 8,
  sulfuric_geyser: 9,
  cloud_sea: 10,
  diamond_dust: 11,
};

const CUBE_FACES: readonly CubeFace[] = [0, 1, 2, 3, 4, 5];

const DEFAULT_MAX_LEVEL = 5;
const DEFAULT_SPLIT_FACTOR = 2.0;
const DEFAULT_HORIZON_CULL_MARGIN = 0.22;
const DEFAULT_MAX_NODES = 44;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Maps a procedural biome name to its canonical WASM int32 biome code.
 * Unknown or omitted biome names map to `-1` (default).
 */
export function biomeNameToCode(biome?: string): number {
  if (!biome) return -1;
  return Object.hasOwn(BIOME_NAME_TO_CODE, biome) ? BIOME_NAME_TO_CODE[biome] : -1;
}

/**
 * Projects cube-face `(u, v) in [-1, 1]^2` onto the unit sphere.
 * All 6 faces are oriented so `dP/du x dP/dv` points strictly outward along `+normal`.
 */
export function cubeFaceUvToUnitSphere(
  face: CubeFace,
  u: number,
  v: number,
): { x: number; y: number; z: number } {
  let x: number;
  let y: number;
  let z: number;

  switch (face) {
    case 0: // +X
      x = 1;
      y = v;
      z = -u;
      break;
    case 1: // -X
      x = -1;
      y = v;
      z = u;
      break;
    case 2: // +Y
      x = u;
      y = 1;
      z = -v;
      break;
    case 3: // -Y
      x = u;
      y = -1;
      z = v;
      break;
    case 4: // +Z
      x = u;
      y = v;
      z = 1;
      break;
    case 5: // -Z
      x = -u;
      y = v;
      z = -1;
      break;
  }

  const invLen = 1 / (Math.hypot(x, y, z) || 1);
  return { x: x * invLen, y: y * invLen, z: z * invLen };
}

/** Returns the parent quadtree node key, or `null` for a level-0 cube face root. */
export function getParentCdlodNodeKey(key: string): string | null {
  const sep = key.lastIndexOf("/");
  return sep >= 0 ? key.slice(0, sep) : null;
}

interface EvaluatedNode {
  node: SphericalCdlodNode;
  nodeHalfAngle: number;
  distToCenter: number;
  approxDist: number;
  wantsSplit: boolean;
}

function evaluateNode(
  key: string,
  face: CubeFace,
  level: number,
  uMin: number,
  vMin: number,
  uMax: number,
  vMax: number,
  vx: number,
  vy: number,
  vz: number,
  planetRadius: number,
  maxLevel: number,
  splitFactor: number,
): EvaluatedNode {
  const uMid = 0.5 * (uMin + uMax);
  const vMid = 0.5 * (vMin + vMax);
  const centerDir = cubeFaceUvToUnitSphere(face, uMid, vMid);

  const c00 = cubeFaceUvToUnitSphere(face, uMin, vMin);
  const c10 = cubeFaceUvToUnitSphere(face, uMax, vMin);
  const c01 = cubeFaceUvToUnitSphere(face, uMin, vMax);
  const c11 = cubeFaceUvToUnitSphere(face, uMax, vMax);

  const d00 = c00.x * centerDir.x + c00.y * centerDir.y + c00.z * centerDir.z;
  const d10 = c10.x * centerDir.x + c10.y * centerDir.y + c10.z * centerDir.z;
  const d01 = c01.x * centerDir.x + c01.y * centerDir.y + c01.z * centerDir.z;
  const d11 = c11.x * centerDir.x + c11.y * centerDir.y + c11.z * centerDir.z;
  const minCornerDot = clamp(Math.min(d00, d10, d01, d11), -1, 1);

  const nodeHalfAngle = Math.acos(minCornerDot);
  const patchHalfChord = planetRadius * Math.sqrt(Math.max(0, 2 - 2 * minCornerDot));

  const uLeft = cubeFaceUvToUnitSphere(face, uMin, vMid);
  const uRight = cubeFaceUvToUnitSphere(face, uMax, vMid);
  const vDown = cubeFaceUvToUnitSphere(face, uMid, vMin);
  const vUp = cubeFaceUvToUnitSphere(face, uMid, vMax);

  const dotU = clamp(uLeft.x * uRight.x + uLeft.y * uRight.y + uLeft.z * uRight.z, -1, 1);
  const dotV = clamp(vDown.x * vUp.x + vDown.y * vUp.y + vDown.z * vUp.z, -1, 1);
  const arcMeters = Math.max(Math.acos(dotU), Math.acos(dotV)) * planetRadius;
  const skirtDepth = Math.max(0.8, arcMeters * 0.035);

  const px = centerDir.x * planetRadius;
  const py = centerDir.y * planetRadius;
  const pz = centerDir.z * planetRadius;
  const distToCenter = Math.hypot(vx - px, vy - py, vz - pz);
  const approxDist = Math.max(1, distToCenter - patchHalfChord);
  const wantsSplit = level < maxLevel && approxDist < arcMeters * splitFactor;

  return {
    node: {
      key,
      face,
      level,
      uMin,
      vMin,
      uMax,
      vMax,
      centerDir,
      arcMeters,
      skirtDepth,
    },
    nodeHalfAngle,
    distToCenter,
    approxDist,
    wantsSplit,
  };
}

function compareSplitPriority(a: EvaluatedNode, b: EvaluatedNode): number {
  const distDiff = a.approxDist - b.approxDist;
  if (Math.abs(distDiff) > 1e-6) return distDiff;
  if (a.node.level !== b.node.level) return a.node.level - b.node.level;
  const centerDiff = a.distToCenter - b.distToCenter;
  if (Math.abs(centerDiff) > 1e-6) return centerDiff;
  return a.node.key < b.node.key ? -1 : a.node.key > b.node.key ? 1 : 0;
}

function compareRenderOrder(a: EvaluatedNode, b: EvaluatedNode): number {
  const distDiff = a.approxDist - b.approxDist;
  if (Math.abs(distDiff) > 1e-6) return distDiff;
  const centerDiff = a.distToCenter - b.distToCenter;
  if (Math.abs(centerDiff) > 1e-6) return centerDiff;
  return a.node.key < b.node.key ? -1 : a.node.key > b.node.key ? 1 : 0;
}

/**
 * Selects the active set of cube-sphere quadtree nodes around `viewerLocalPos`
 * (position relative to planet center) with conservative horizon culling and
 * closest-first subdivision under the `maxNodes` budget.
 */
export function selectSphericalCdlodNodes(
  viewerLocalPos: { x: number; y: number; z: number },
  planetRadius: number,
  options?: CdlodSelectionOptions,
): SphericalCdlodNode[] {
  const safeRadius = Number.isFinite(planetRadius) && planetRadius > 0 ? planetRadius : 1;
  const maxLevel = clamp(
    Math.floor(options?.maxLevel ?? DEFAULT_MAX_LEVEL),
    0,
    8,
  );
  const splitFactor = Math.max(
    0.1,
    Number.isFinite(options?.splitFactor) ? (options!.splitFactor as number) : DEFAULT_SPLIT_FACTOR,
  );
  const horizonCullMargin = Math.max(
    0,
    Number.isFinite(options?.horizonCullMargin)
      ? (options!.horizonCullMargin as number)
      : DEFAULT_HORIZON_CULL_MARGIN,
  );
  const maxNodes = Math.max(
    1,
    Math.floor(
      Number.isFinite(options?.maxNodes) ? (options!.maxNodes as number) : DEFAULT_MAX_NODES,
    ),
  );

  const vx = Number.isFinite(viewerLocalPos.x) ? viewerLocalPos.x : 0;
  const vy = Number.isFinite(viewerLocalPos.y) ? viewerLocalPos.y : 0;
  const vz = Number.isFinite(viewerLocalPos.z) ? viewerLocalPos.z : 0;
  const viewerDist = Math.hypot(vx, vy, vz);

  const doHorizonCull = viewerDist > safeRadius * 0.5;
  const invViewerDist = viewerDist > 1e-6 ? 1 / viewerDist : 0;
  const vdx = vx * invViewerDist;
  const vdy = vy * invViewerDist;
  const vdz = vz * invViewerDist;
  // Account for max negative trough (-6%) and max elevated mountain peaks (+7.8%) on displaced limb horizons
  const minReliefR = safeRadius * 0.94;
  const thetaHorizon = doHorizonCull
    ? Math.acos(Math.min(1, minReliefR / viewerDist)) + Math.acos(0.94 / 1.078)
    : Math.PI;

  const isHorizonCulled = (entry: EvaluatedNode): boolean => {
    if (!doHorizonCull) return false;
    const dot =
      vdx * entry.node.centerDir.x +
      vdy * entry.node.centerDir.y +
      vdz * entry.node.centerDir.z;
    const maxVisibleTheta = Math.min(Math.PI, thetaHorizon + entry.nodeHalfAngle + horizonCullMargin);
    return dot < Math.cos(maxVisibleTheta);
  };

  const active: EvaluatedNode[] = [];
  for (const face of CUBE_FACES) {
    const root = evaluateNode(
      `${face}`,
      face,
      0,
      -1,
      -1,
      1,
      1,
      vx,
      vy,
      vz,
      safeRadius,
      maxLevel,
      splitFactor,
    );
    if (!isHorizonCulled(root)) {
      active.push(root);
    }
  }

  // Fallback safeguard: always keep at least the nearest face root
  if (active.length === 0) {
    let closestRoot: EvaluatedNode | null = null;
    for (const face of CUBE_FACES) {
      const root = evaluateNode(
        `${face}`,
        face,
        0,
        -1,
        -1,
        1,
        1,
        vx,
        vy,
        vz,
        safeRadius,
        maxLevel,
        splitFactor,
      );
      if (!closestRoot || compareRenderOrder(root, closestRoot) < 0) {
        closestRoot = root;
      }
    }
    if (closestRoot) active.push(closestRoot);
  }

  if (active.length > maxNodes) {
    active.sort(compareRenderOrder);
    active.length = maxNodes;
    return active.map((entry) => entry.node);
  }

  while (true) {
    let bestIdx = -1;
    for (let i = 0; i < active.length; i++) {
      const candidate = active[i];
      if (!candidate.wantsSplit) continue;
      if (bestIdx === -1 || compareSplitPriority(candidate, active[bestIdx]) < 0) {
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const parent = active[bestIdx];
    const { key, face, level, uMin, vMin, uMax, vMax } = parent.node;
    const uMid = 0.5 * (uMin + uMax);
    const vMid = 0.5 * (vMin + vMax);
    const childLevel = level + 1;

    const quadrants: readonly [string, number, number, number, number][] = [
      [`${key}/0`, uMin, vMin, uMid, vMid],
      [`${key}/1`, uMid, vMin, uMax, vMid],
      [`${key}/2`, uMin, vMid, uMid, vMax],
      [`${key}/3`, uMid, vMid, uMax, vMax],
    ];

    const visibleChildren: EvaluatedNode[] = [];
    for (let q = 0; q < 4; q++) {
      const [cKey, cuMin, cvMin, cuMax, cvMax] = quadrants[q];
      const child = evaluateNode(
        cKey,
        face,
        childLevel,
        cuMin,
        cvMin,
        cuMax,
        cvMax,
        vx,
        vy,
        vz,
        safeRadius,
        maxLevel,
        splitFactor,
      );
      if (!isHorizonCulled(child)) {
        visibleChildren.push(child);
      }
    }

    if (visibleChildren.length === 0) {
      if (active.length > 1) {
        active.splice(bestIdx, 1);
      } else {
        parent.wantsSplit = false;
      }
      continue;
    }

    if (active.length - 1 + visibleChildren.length > maxNodes) {
      break;
    }

    active.splice(bestIdx, 1, ...visibleChildren);
  }

  active.sort(compareRenderOrder);
  return active.map((entry) => entry.node);
}

/**
 * Builds the shared CCW outward-facing triangle index buffer for a skirted CDLOD grid
 * with `gridN` interior segments (`vertsPerSide = gridN + 3`, `(gridN + 2)^2 * 6` indices).
 * Valid for integer `gridN` in `[1, 250]` (`253^2 = 64009 <= 65535`).
 */
export function buildCdlodGridIndices(gridN: number): Uint16Array {
  if (!Number.isInteger(gridN) || gridN < 1 || gridN > 250) {
    throw new RangeError(`gridN must be an integer in [1, 250], received ${gridN}`);
  }

  const vertsPerSide = gridN + 3;
  const quadsPerSide = gridN + 2;
  const indices = new Uint16Array(quadsPerSide * quadsPerSide * 6);

  let ptr = 0;
  for (let row = 0; row < quadsPerSide; row++) {
    const rowStart = row * vertsPerSide;
    for (let col = 0; col < quadsPerSide; col++) {
      const a = rowStart + col;
      const b = a + 1;
      const c = a + vertsPerSide;
      const d = c + 1;
      // CCW outward triangles: (b - a) x (c - a) = +du x +dv = +outwardNormal on all 6 faces
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = c;
    }
  }

  return indices;
}

/**
 * Computes exact `(dt, ft)` dual-height parent-edge morph deltas (`coarsePos - finePos`)
 * for every vertex of a skirted cube-sphere CDLOD node.
 * Even interior vertices coincide with parent `L-1` vertices (zero delta); odd interior
 * vertices interpolate along the exact parent edge or triangle diagonal matching
 * `buildCdlodGridIndices` (`b -> c`) so child boundaries stitch onto coarse ancestors
 * with zero visual popping or cracks during high-speed orbital dives.
 */
export function computeCdlodMorphDeltas(
  positions: Float32Array,
  gridN: number,
): Float32Array {
  const vertsPerSide = gridN + 3;
  const vertCount = vertsPerSide * vertsPerSide;
  const deltas = new Float32Array(vertCount * 3);
  if (positions.length < vertCount * 3 || gridN < 2 || (gridN & 1) === 1) {
    return deltas;
  }

  const clampInterior = (idx: number) => Math.max(1, Math.min(gridN + 1, idx));
  const readIdx = (row: number, col: number) => (row * vertsPerSide + col) * 3;

  // Interior grid vertices: i = col - 1 in [0..gridN], j = row - 1 in [0..gridN]
  for (let row = 1; row <= gridN + 1; row++) {
    const j = row - 1;
    const jOdd = (j & 1) === 1;
    for (let col = 1; col <= gridN + 1; col++) {
      const i = col - 1;
      const iOdd = (i & 1) === 1;
      if (!iOdd && !jOdd) continue; // Coincides with parent vertex (zero delta)

      let r0 = row;
      let c0 = col;
      let r1 = row;
      let c1 = col;

      if (iOdd && !jOdd) {
        c0 = clampInterior(col - 1);
        c1 = clampInterior(col + 1);
      } else if (!iOdd && jOdd) {
        r0 = clampInterior(row - 1);
        r1 = clampInterior(row + 1);
      } else {
        // Matches buildCdlodGridIndices diagonal split (b=(col+1,row-1), c=(col-1,row+1))
        r0 = clampInterior(row - 1);
        c0 = clampInterior(col + 1);
        r1 = clampInterior(row + 1);
        c1 = clampInterior(col - 1);
      }

      const i0 = readIdx(r0, c0);
      const i1 = readIdx(r1, c1);
      const out = readIdx(row, col);
      deltas[out] = 0.5 * (positions[i0] + positions[i1]) - positions[out];
      deltas[out + 1] = 0.5 * (positions[i0 + 1] + positions[i1 + 1]) - positions[out + 1];
      deltas[out + 2] = 0.5 * (positions[i0 + 2] + positions[i1 + 2]) - positions[out + 2];
    }
  }

  // Copy adjacent interior morph deltas onto the outer skirt ring so skirts track morphed edges
  for (let row = 0; row < vertsPerSide; row++) {
    const srcRow = clampInterior(row);
    for (let col = 0; col < vertsPerSide; col++) {
      if (row >= 1 && row <= gridN + 1 && col >= 1 && col <= gridN + 1) continue;
      const src = readIdx(srcRow, clampInterior(col));
      const dst = readIdx(row, col);
      deltas[dst] = deltas[src];
      deltas[dst + 1] = deltas[src + 1];
      deltas[dst + 2] = deltas[src + 2];
    }
  }

  return deltas;
}
