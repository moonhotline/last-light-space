/**
 * 2D/2.5D Spherical Exploration Topology & Ecological POI Generator (DOM-free SSOT).
 *
 * Uses a lightweight 2D tangent-plane loop layout (landing hub -> habitat/ruin loop)
 * projected onto each planet's 3D sphere via great-circle exponential map and snapped to
 * exact 3D relief (`celestialSurfaceRadiusAt` / `homeSphereRadiusAt`).
 * Guarantees orientation, closed exploration loops, non-overlapping spacing, and distinct
 * layouts per cosmos seed so every landable world has rich authored GLTF sites to discover.
 */

import {
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  normalizeCosmosSeed,
  syncCosmosSeed,
  type CelestialBody,
} from "./celestial";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE, homeSphereRadiusAt } from "./home-planet";
import { createSeededRng } from "./procedural-cosmos";
import type { Vec } from "./map";

export type PlanetPoiKind =
  | "mineral_grove"
  | "ancient_obelisk"
  | "ruin_observatory"
  | "energy_core"
  | "survey_beacon";

export interface PlanetPoi extends Vec {
  id: string;
  planetId: string;
  kind: PlanetPoiKind;
  name: string;
  summary: string;
  /** Outward unit surface normal on the spherical crust */
  nx: number;
  ny: number;
  nz: number;
  /** Local tangent heading (radians) */
  yaw: number;
  /** Next POI in the closed navigable exploration loop */
  nextPoiId: string;
  /** Ecological gathering radius (meters) used by habitat NPCs */
  habitatRadius: number;
}

interface PoiTemplate {
  kind: PlanetPoiKind;
  labelZh: string;
  habitatRadius: number;
}

const POI_TEMPLATES: readonly PoiTemplate[] = [
  { kind: "mineral_grove", labelZh: "晶簇矿脉", habitatRadius: 34 },
  { kind: "ancient_obelisk", labelZh: "古代方尖碑", habitatRadius: 28 },
  { kind: "ruin_observatory", labelZh: "星象遗址拱门", habitatRadius: 32 },
  { kind: "energy_core", labelZh: "地热能量核", habitatRadius: 26 },
  { kind: "survey_beacon", labelZh: "远古测绘信标", habitatRadius: 24 },
];

const BIOME_ECOLOGY_NOTES: Record<string, string> = {
  oceanic: "富氧海洋潮汐带 · 检测到盐晶生物膜与浅海矿脉",
  arid_canyon: "风蚀铁氧化物台地 · 岩层裂隙保留古代水流遗迹",
  cryo_ice: "高压冰壳裂缝 · 冰下潮汐热液维系低温菌群",
  volcanic: "玄武岩熔岩裂谷 · 极端嗜热化能生态与硫化物结晶",
  emerald_biosphere: "高密度光合群落 · 大气氧含量适宜多级生态链",
  ringed_giant: "强重力平流层浮礁 · 捕获自洛希星环的冰岩微粒",
  bioluminescent_jungle: "荧光孢子林冠 · 夜间生物发光信号用于群落通讯",
  crystalline_tundra: "压电晶簇苔原 · 晶体谐振场吸引迁徙生物栖息",
  sulfuric_geyser: "间歇性硫磺热泉 · 化学合成矿脉支撑耐酸生态圈",
  verdant_meadow: "温带植物草甸 · 丰沛地表水系与阶地植被群落",
  cloud_sea: "鎏金翡翠云海 · 嵌套域扭曲卷云层与金缮等高裂隙流光",
  diamond_dust: "流麻矿晶浮层 · 翠金微片与透明树脂外壳折射星光",
  salt_plateau: "高海拔盐湖砾漠 · 均值归一化岩层、盐碱白边浅湖与测绘风标",
};

export const POI_SCAN_RADIUS = 16;

const poiCache = new Map<string, PlanetPoi[]>();
let poiCacheSeed = -1;

function ensureCacheSeed(seed: number) {
  const clean = normalizeCosmosSeed(seed);
  if (poiCacheSeed !== clean) {
    poiCache.clear();
    poiCacheSeed = clean;
  }
  return clean;
}

function hashString(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/** Exponential map from a pole normal + 2D tangent polar offset (bearing, arcMeters) onto the unit sphere. */
function projectTangentOffsetToNormal(
  poleX: number,
  poleY: number,
  poleZ: number,
  bearing: number,
  arcMeters: number,
  baseRadius: number,
): { nx: number; ny: number; nz: number } {
  const rx = Math.abs(poleY) < 0.92 ? 0 : 1;
  const ry = Math.abs(poleY) < 0.92 ? 1 : 0;
  // east = normalize(cross(ref, pole))
  let ex = ry * poleZ;
  let ey = -rx * poleZ;
  let ez = rx * poleY - ry * poleX;
  const eLen = Math.hypot(ex, ey, ez) || 1;
  ex /= eLen;
  ey /= eLen;
  ez /= eLen;
  // north = cross(pole, east)
  const ux = poleY * ez - poleZ * ey;
  const uy = poleZ * ex - poleX * ez;
  const uz = poleX * ey - poleY * ex;

  const tx = Math.sin(bearing) * ex + Math.cos(bearing) * ux;
  const ty = Math.sin(bearing) * ey + Math.cos(bearing) * uy;
  const tz = Math.sin(bearing) * ez + Math.cos(bearing) * uz;

  const theta = Math.min(Math.PI * 0.48, Math.max(0.02, arcMeters / Math.max(40, baseRadius)));
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const nx = poleX * c + tx * s;
  const ny = poleY * c + ty * s;
  const nz = poleZ * c + tz * s;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { nx: nx / len, ny: ny / len, nz: nz / len };
}

function buildPoiSummary(body: CelestialBody | null, kind: PlanetPoiKind): string {
  const biomeNote = body?.biome
    ? BIOME_ECOLOGY_NOTES[body.biome] ?? "检测到独特行星生态特征"
    : body
      ? `${body.name}地表重力 ${body.gravity.toFixed(1)} m/s²`
      : "母星外环 3D 地形带 · 古老地壳遗迹";
  switch (kind) {
    case "mineral_grove":
      return `生态矿脉节点 · ${biomeNote}`;
    case "ancient_obelisk":
      return `星际铭文方尖碑 · 记录了奇点演化后的星图坐标`;
    case "ruin_observatory":
      return `远古星象遗迹 · 曾用于追踪行星轨道共振`;
    case "energy_core":
      return `高能地热核心 · 为周边生物群落提供稳定热源`;
    case "survey_beacon":
      return `先驱测绘信标 · ${biomeNote}`;
  }
}

/**
 * Generate a closed 2D->3D exploration loop of ecological POIs for any landable celestial body.
 * Starts ~45–65m from `landingSite` (north polar hub) and winds in a closed navigable ring so
 * explorers can follow sightlines from POI to POI without getting lost.
 */
export function generatePlanetPois(body: CelestialBody, cosmosSeed: number): PlanetPoi[] {
  if (body.landable === false || body.gravity <= 0) return [];
  const cleanSeed = normalizeCosmosSeed(cosmosSeed);
  const localSeed = ((body.seed ?? hashString(body.id)) ^ Math.imul(cleanSeed, 2654435761)) >>> 0;
  const rng = createSeededRng(localSeed);

  // Small moons get a tight 3-node loop; full planets get a 5-node ecological loop
  const count = body.isMoon || body.radius < 290 ? 3 : 5;
  const maxArc = Math.min(185, body.radius * 0.46);
  const minArc = Math.min(46, maxArc * 0.42);

  // Shuffle POI kinds deterministically per planet+seed, always including a mineral_grove near landing
  const pool = [...POI_TEMPLATES];
  for (let i = pool.length - 1; i > 1; i--) {
    const j = 1 + Math.floor(rng() * i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const startBearing = rng() * Math.PI * 2;
  const winding = rng() < 0.5 ? 1 : -1;
  const pois: PlanetPoi[] = [];

  for (let i = 0; i < count; i++) {
    const tmpl = pool[i % pool.length];
    const frac = i / count;
    // Closed loop bearing stepping around landing hub + subtle radial undulation
    const bearing = startBearing + winding * (frac * Math.PI * 2 + (rng() - 0.5) * 0.34);
    const arcDist =
      i === 0
        ? minArc + rng() * 16 // First habitat POI right in plain sight of the landing zone!
        : minArc + (0.28 + 0.72 * Math.sin(frac * Math.PI) * 0.6 + rng() * 0.35) * (maxArc - minArc);

    const normal = projectTangentOffsetToNormal(0, 1, 0, bearing, arcDist, body.radius);
    const surfaceR = celestialSurfaceRadiusAt(body, normal.nx, normal.ny, normal.nz);
    const id = `${body.id}:poi_${i}`;
    const nextPoiId = `${body.id}:poi_${(i + 1) % count}`;
    const shortPlanet = body.name.split(" ")[0];

    pois.push({
      id,
      planetId: body.id,
      kind: tmpl.kind,
      name: `${shortPlanet} · ${tmpl.labelZh}`,
      summary: buildPoiSummary(body, tmpl.kind),
      x: body.position.x + normal.nx * surfaceR,
      y: body.position.y + normal.ny * surfaceR,
      z: body.position.z + normal.nz * surfaceR,
      nx: normal.nx,
      ny: normal.ny,
      nz: normal.nz,
      yaw: rng() * Math.PI * 2 - Math.PI,
      nextPoiId,
      habitatRadius: tmpl.habitatRadius,
    });
  }

  return pois;
}

/**
 * Generate seeded 3D exploration POIs across the outer home planet globe (`home_globe`),
 * strictly outside the north-polar basin collar.
 */
export function generateHomeGlobePois(cosmosSeed: number): PlanetPoi[] {
  const cleanSeed = normalizeCosmosSeed(cosmosSeed);
  const rng = createSeededRng((cleanSeed ^ 0x484f4d45) >>> 0);
  const hc = HOME_PLANET_SPHERE.center;
  const count = 6;
  const pois: PlanetPoi[] = [];

  for (let i = 0; i < count; i++) {
    const tmpl = POI_TEMPLATES[i % POI_TEMPLATES.length];
    // Equatorial & southern hemisphere exploration ring (ny in [-0.85, 0.35])
    const lon = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.3;
    const ny = -0.65 + (i % 3) * 0.45 + (rng() - 0.5) * 0.12;
    const s = Math.sqrt(Math.max(0.05, 1 - ny * ny));
    const nx = s * Math.cos(lon);
    const nz = s * Math.sin(lon);
    const surfaceR = homeSphereRadiusAt(nx, ny, nz);
    const id = `${HOME_GLOBE_ID}:poi_${i}`;
    const nextPoiId = `${HOME_GLOBE_ID}:poi_${(i + 1) % count}`;

    pois.push({
      id,
      planetId: HOME_GLOBE_ID,
      kind: tmpl.kind,
      name: `母星外环 · ${tmpl.labelZh}`,
      summary: buildPoiSummary(null, tmpl.kind),
      x: hc.x + nx * surfaceR,
      y: hc.y + ny * surfaceR,
      z: hc.z + nz * surfaceR,
      nx,
      ny,
      nz,
      yaw: rng() * Math.PI * 2 - Math.PI,
      nextPoiId,
      habitatRadius: tmpl.habitatRadius,
    });
  }

  return pois;
}

/** Memoized O(1) lookup for all ecological POIs on `planetId` under `cosmosSeed`. */
export function getPlanetPois(planetId: string | null, cosmosSeed: number): readonly PlanetPoi[] {
  if (!planetId) return [];
  const cleanSeed = ensureCacheSeed(cosmosSeed);
  const cached = poiCache.get(planetId);
  if (cached) return cached;

  if (planetId === HOME_GLOBE_ID) {
    const list = generateHomeGlobePois(cleanSeed);
    poiCache.set(planetId, list);
    return list;
  }

  syncCosmosSeed(cleanSeed);
  const body = SOLAR_SYSTEM[planetId];
  if (!body || body.landable === false || body.gravity <= 0) {
    poiCache.set(planetId, []);
    return [];
  }
  const list = generatePlanetPois(body, cleanSeed);
  poiCache.set(planetId, list);
  return list;
}

/** Find the closest ecological POI within `maxDist` meters on `planetId`. */
export function findNearestPlanetPoi(
  pos: Vec,
  planetId: string | null,
  cosmosSeed: number,
  maxDist = POI_SCAN_RADIUS,
): { poi: PlanetPoi; distance: number } | null {
  const list = getPlanetPois(planetId, cosmosSeed);
  let best: PlanetPoi | null = null;
  let bestDist = maxDist;
  for (const poi of list) {
    const d = Math.hypot(pos.x - poi.x, pos.y - poi.y, pos.z - poi.z);
    if (d <= bestDist) {
      bestDist = d;
      best = poi;
    }
  }
  return best ? { poi: best, distance: bestDist } : null;
}

/** Compute discovery completion count for a given planet (`found / total`). */
export function planetDiscoveryStats(
  planetId: string | null,
  cosmosSeed: number,
  discoveries: readonly string[] | undefined,
): { found: number; total: number } {
  const list = getPlanetPois(planetId, cosmosSeed);
  if (list.length === 0) return { found: 0, total: 0 };
  const set = new Set(discoveries ?? []);
  let found = 0;
  for (const poi of list) {
    if (set.has(poi.id)) found++;
  }
  return { found, total: list.length };
}
