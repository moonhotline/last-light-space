/**
 * Arc-Length `s` Road Earthworks (Cut / Fill / Shoulder), Corridor Clearance &
 * Parametric `(s, side, gap)` Roadside Fixtures (DOM-free SSOT).
 *
 * Converts solved SDF road polylines into continuous arc-length stations so terrain
 * patches grade smoothly into the roadbed instead of floating above raw terrain,
 * ecology/rock scatter respects corridor clearance, and trail beacons anchor cleanly
 * along both shoulders.
 */

import type { RoadNode, RoadObstacle } from "./procedural-rules";

export interface RoadEarthworkStation {
  s: number;
  x: number;
  y: number;
  designY: number;
  z: number;
  kind: RoadNode["kind"];
  width: number;
  tangentX: number;
  tangentZ: number;
  normalX: number;
  normalZ: number;
}

export interface RoadEarthworkProfile {
  stations: RoadEarthworkStation[];
  totalLength: number;
  shoulderWidth: number;
  cutSlopeWidth: number;
  fillSlopeWidth: number;
  clearancePadding: number;
}

export interface RoadEarthworkSample {
  dist: number;
  s: number;
  lateralOffset: number;
  side: -1 | 1;
  designY: number;
  kind: RoadNode["kind"];
  width: number;
  clearance: number;
  corridorMask: number;
  shoulderMask: number;
  tangentX: number;
  tangentZ: number;
}

export interface RoadEarthworkHeightResult {
  height: number;
  cutFillDelta: number;
  corridorMask: number;
  shoulderMask: number;
}

export interface RoadsideFixture {
  id: string;
  s: number;
  side: -1 | 1;
  x: number;
  y: number;
  z: number;
  yaw: number;
  kind: "trail_beacon" | "timber_bollard" | "bridge_lamp";
}

export interface RoadEarthworkOptions {
  shoulderWidth?: number;
  cutSlopeWidth?: number;
  fillSlopeWidth?: number;
  clearancePadding?: number;
  gradeSmoothPasses?: number;
}

export interface RoadsideFixtureOptions {
  gap?: number;
  startOffset?: number;
  endOffset?: number;
  lateralInset?: number;
  paired?: boolean;
  obstacles?: ReadonlyArray<RoadObstacle>;
  sampleGroundY?: (x: number, z: number) => number;
  sampleWaterDepth?: (x: number, z: number) => number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Builds an arc-length parameterized road earthworks profile from solved `RoadNode[]`.
 * Longitudinal grade smoothing flattens micro-bumps along earthen `"path"` segments
 * while strictly preserving `"stone_bridge"` arches and `"timber_boardwalk"` decks.
 */
export function buildRoadEarthworkProfile(
  nodes: ReadonlyArray<RoadNode>,
  options?: RoadEarthworkOptions,
): RoadEarthworkProfile {
  const shoulderWidth = Math.max(0.4, options?.shoulderWidth ?? 1.4);
  const cutSlopeWidth = Math.max(0.8, options?.cutSlopeWidth ?? 3.6);
  const fillSlopeWidth = Math.max(1.0, options?.fillSlopeWidth ?? 4.8);
  const clearancePadding = Math.max(0.2, options?.clearancePadding ?? 1.25);
  const smoothPasses = Math.max(0, Math.min(8, Math.floor(options?.gradeSmoothPasses ?? 4)));

  if (nodes.length === 0) {
    return {
      stations: [],
      totalLength: 0,
      shoulderWidth,
      cutSlopeWidth,
      fillSlopeWidth,
      clearancePadding,
    };
  }

  const stations: RoadEarthworkStation[] = [];
  let accumS = 0;

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (i > 0) {
      const prev = nodes[i - 1];
      accumS += Math.hypot(n.x - prev.x, n.z - prev.z);
    }
    const tLen = Math.hypot(n.tangentX, n.tangentZ) || 1;
    const tx = n.tangentX / tLen;
    const tz = n.tangentZ / tLen;
    // Right-hand lateral normal (+side)
    const nx = -tz;
    const nz = tx;
    stations.push({
      s: accumS,
      x: n.x,
      y: n.y,
      designY: n.y,
      z: n.z,
      kind: n.kind,
      width: Math.max(0.8, n.width),
      tangentX: tx,
      tangentZ: tz,
      normalX: nx,
      normalZ: nz,
    });
  }

  // Smooth design grade along contiguous `"path"` runs (pinning endpoints and bridge abutments)
  const scratch = new Float64Array(stations.length);
  for (let pass = 0; pass < smoothPasses; pass++) {
    for (let i = 0; i < stations.length; i++) {
      scratch[i] = stations[i].designY;
    }
    for (let i = 1; i < stations.length - 1; i++) {
      if (stations[i].kind !== "path") continue;
      const prevKind = stations[i - 1].kind;
      const nextKind = stations[i + 1].kind;
      // Keep abutments anchored smoothly to bridge/boardwalk approaches
      if (prevKind !== "path" || nextKind !== "path") {
        stations[i].designY = scratch[i] * 0.65 + (scratch[i - 1] + scratch[i + 1]) * 0.175;
        continue;
      }
      stations[i].designY = scratch[i - 1] * 0.25 + scratch[i] * 0.5 + scratch[i + 1] * 0.25;
    }
  }

  return {
    stations,
    totalLength: accumS,
    shoulderWidth,
    cutSlopeWidth,
    fillSlopeWidth,
    clearancePadding,
  };
}

/**
 * Evaluates exact closest point on the arc-length road polyline, returning signed
 * lateral offset, grade elevation, corridor mask, and obstacle/scatter clearance.
 */
export function sampleRoadEarthwork(
  profile: RoadEarthworkProfile,
  x: number,
  z: number,
): RoadEarthworkSample {
  const stations = profile.stations;
  if (stations.length === 0) {
    return {
      dist: Infinity,
      s: 0,
      lateralOffset: 0,
      side: 1,
      designY: 0,
      kind: "path",
      width: 3.2,
      clearance: Infinity,
      corridorMask: 0,
      shoulderMask: 0,
      tangentX: 0,
      tangentZ: 1,
    };
  }
  if (stations.length === 1) {
    const st = stations[0];
    const dx = x - st.x;
    const dz = z - st.z;
    const lat = dx * st.normalX + dz * st.normalZ;
    const dist = Math.hypot(dx, dz);
    const halfW = st.width * 0.5;
    return {
      dist,
      s: st.s,
      lateralOffset: lat,
      side: lat < 0 ? -1 : 1,
      designY: st.designY,
      kind: st.kind,
      width: st.width,
      clearance: dist - (halfW + profile.shoulderWidth + profile.clearancePadding),
      corridorMask: 1 - smoothstep(halfW, halfW + profile.shoulderWidth, dist),
      shoulderMask:
        smoothstep(halfW * 0.75, halfW + profile.shoulderWidth * 0.35, dist) *
        (1 - smoothstep(halfW + profile.shoulderWidth * 0.45, halfW + profile.shoulderWidth + 1.5, dist)),
      tangentX: st.tangentX,
      tangentZ: st.tangentZ,
    };
  }

  let bestDistSq = Infinity;
  let bestS = 0;
  let bestLat = 0;
  let bestDesignY = stations[0].designY;
  let bestKind: RoadNode["kind"] = stations[0].kind;
  let bestWidth = stations[0].width;
  let bestTx = stations[0].tangentX;
  let bestTz = stations[0].tangentZ;

  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const segLenSq = abx * abx + abz * abz;
    const t = segLenSq > 1e-8 ? clamp(((x - a.x) * abx + (z - a.z) * abz) / segLenSq, 0, 1) : 0;
    const cx = a.x + abx * t;
    const cz = a.z + abz * t;
    const dx = x - cx;
    const dz = z - cz;
    const dSq = dx * dx + dz * dz;

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestS = a.s + (b.s - a.s) * t;
      const segLen = Math.sqrt(segLenSq) || 1;
      const tx = abx / segLen;
      const tz = abz / segLen;
      const nx = -tz;
      const nz = tx;
      bestLat = dx * nx + dz * nz;
      bestDesignY = a.designY + (b.designY - a.designY) * t;
      bestKind = t < 0.5 ? a.kind : b.kind;
      bestWidth = a.width + (b.width - a.width) * t;
      bestTx = tx;
      bestTz = tz;
    }
  }

  const dist = Math.sqrt(bestDistSq);
  const halfW = bestWidth * 0.5;
  const clearance = dist - (halfW + profile.shoulderWidth + profile.clearancePadding);
  const corridorMask = 1 - smoothstep(halfW, halfW + profile.shoulderWidth, dist);
  const shoulderInner = halfW * 0.85;
  const shoulderPeak = halfW + profile.shoulderWidth * 0.45;
  const shoulderOuter = halfW + profile.shoulderWidth + Math.max(profile.cutSlopeWidth, profile.fillSlopeWidth) * 0.6;
  const shoulderMask =
    smoothstep(shoulderInner, shoulderPeak, dist) * (1 - smoothstep(shoulderPeak, shoulderOuter, dist));

  return {
    dist,
    s: bestS,
    lateralOffset: bestLat,
    side: bestLat < 0 ? -1 : 1,
    designY: bestDesignY,
    kind: bestKind,
    width: bestWidth,
    clearance,
    corridorMask,
    shoulderMask,
    tangentX: bestTx,
    tangentZ: bestTz,
  };
}

/**
 * Signed distance outside the roadbed + shoulder + scatter clearance buffer.
 * Values `< 0` are reserved for the road corridor; values `>= 0` are clear for flora/rocks.
 */
export function sampleCorridorClearance(
  profile: RoadEarthworkProfile,
  x: number,
  z: number,
): number {
  return sampleRoadEarthwork(profile, x, z).clearance;
}

/**
 * Applies cut / fill / shoulder cross-section grading to a raw terrain elevation.
 * Elevated bridges and timber boardwalks skip bed filling so river channels remain carved.
 */
export function applyRoadEarthworksToHeight(
  profile: RoadEarthworkProfile,
  x: number,
  z: number,
  baseY: number,
): RoadEarthworkHeightResult {
  const sample = sampleRoadEarthwork(profile, x, z);
  const halfW = sample.width * 0.5;
  const edgeLimit = halfW + profile.shoulderWidth + Math.max(profile.cutSlopeWidth, profile.fillSlopeWidth);

  if (sample.kind !== "path" || sample.dist > edgeLimit) {
    return {
      height: baseY,
      cutFillDelta: 0,
      corridorMask: sample.corridorMask,
      shoulderMask: sample.shoulderMask,
    };
  }

  // Slight recess under flagstone surface so roadbed supports stone ribbons cleanly with zero z-fighting
  const gradeTarget = sample.designY - 0.05;
  const isCut = baseY > gradeTarget;
  const slopeSpan = isCut ? profile.cutSlopeWidth : profile.fillSlopeWidth;
  const flatEnd = halfW + profile.shoulderWidth * 0.65;
  const outerEnd = halfW + profile.shoulderWidth + slopeSpan;

  if (sample.dist <= flatEnd) {
    return {
      height: gradeTarget,
      cutFillDelta: gradeTarget - baseY,
      corridorMask: 1,
      shoulderMask: sample.shoulderMask,
    };
  }

  const blend = 1 - smoothstep(flatEnd, outerEnd, sample.dist);
  const height = baseY + (gradeTarget - baseY) * blend;
  return {
    height,
    cutFillDelta: height - baseY,
    corridorMask: sample.corridorMask,
    shoulderMask: sample.shoulderMask,
  };
}

function interpolateStationAtS(
  stations: ReadonlyArray<RoadEarthworkStation>,
  targetS: number,
): RoadEarthworkStation {
  if (targetS <= stations[0].s) return stations[0];
  const last = stations[stations.length - 1];
  if (targetS >= last.s) return last;

  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    if (targetS >= a.s && targetS <= b.s) {
      const span = Math.max(1e-6, b.s - a.s);
      const t = (targetS - a.s) / span;
      const tx = a.tangentX + (b.tangentX - a.tangentX) * t;
      const tz = a.tangentZ + (b.tangentZ - a.tangentZ) * t;
      const tLen = Math.hypot(tx, tz) || 1;
      const ntx = tx / tLen;
      const ntz = tz / tLen;
      return {
        s: targetS,
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        designY: a.designY + (b.designY - a.designY) * t,
        z: a.z + (b.z - a.z) * t,
        kind: t < 0.5 ? a.kind : b.kind,
        width: a.width + (b.width - a.width) * t,
        tangentX: ntx,
        tangentZ: ntz,
        normalX: -ntz,
        normalZ: ntx,
      };
    }
  }
  return last;
}

/**
 * Generates deterministic roadside beacons, timber bollards, and bridge lamps
 * strictly parameterized by `(s, side, gap)` along the solved road corridor.
 */
export function generateRoadsideFixtures(
  profile: RoadEarthworkProfile,
  options?: RoadsideFixtureOptions,
): RoadsideFixture[] {
  const stations = profile.stations;
  if (stations.length < 2 || profile.totalLength < 4) return [];

  const gap = Math.max(3.5, options?.gap ?? 7.5);
  const startOffset = Math.max(1.5, options?.startOffset ?? 3.0);
  const endOffset = Math.max(1.5, options?.endOffset ?? 3.0);
  const lateralInset = options?.lateralInset ?? 0.62;
  const paired = options?.paired ?? false;
  const obstacles = options?.obstacles ?? [];

  const fixtures: RoadsideFixture[] = [];
  const maxS = Math.max(startOffset, profile.totalLength - endOffset);
  let stepIdx = 0;

  for (let s = startOffset; s <= maxS; s += gap) {
    const st = interpolateStationAtS(stations, s);
    const sides: ReadonlyArray<-1 | 1> = paired
      ? [-1, 1]
      : [stepIdx % 2 === 0 ? 1 : -1];

    for (const side of sides) {
      const lateral = st.width * 0.5 + (st.kind === "path" ? lateralInset : -0.18);
      const fx = st.x + st.normalX * lateral * side;
      const fz = st.z + st.normalZ * lateral * side;

      let blocked = false;
      for (let o = 0; o < obstacles.length; o++) {
        const obs = obstacles[o];
        if (Math.hypot(fx - obs.x, fz - obs.z) < obs.radius + 0.55) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const waterDepth = options?.sampleWaterDepth ? options.sampleWaterDepth(fx, fz) : 0;
      if (st.kind === "path" && waterDepth > 0.25) continue;

      let fy = st.designY;
      if (st.kind === "path" && options?.sampleGroundY) {
        const graded = applyRoadEarthworksToHeight(profile, fx, fz, options.sampleGroundY(fx, fz));
        fy = graded.height;
      }

      const kind: RoadsideFixture["kind"] =
        st.kind === "stone_bridge"
          ? "bridge_lamp"
          : st.kind === "timber_boardwalk"
            ? "timber_bollard"
            : stepIdx % 2 === 0
              ? "trail_beacon"
              : "timber_bollard";

      fixtures.push({
        id: `road_fix_${stepIdx}_${side > 0 ? "R" : "L"}`,
        s: Number(s.toFixed(2)),
        side,
        x: fx,
        y: fy,
        z: fz,
        yaw: Math.atan2(st.tangentX, st.tangentZ),
        kind,
      });
    }

    stepIdx++;
  }

  return fixtures;
}
