/**
 * Deterministic Procedural Species Genome & Physics-Adapted Phenotype Engine (DOM-free SSOT).
 *
 * Synthesizes per-world, per-niche biological traits directly from planetary physics
 * (surface gravity, equilibrium temperature, biome, cosmos seed) on demand with memoization
 * so multiplayer `Snapshot.npcs` stays compact while simulation, HUD, and 3D renderer share
 * the exact same species taxonomy, gravity-adapted proportions, and biome pigmentation.
 */

import { SOLAR_SYSTEM, normalizeCosmosSeed, syncCosmosSeed } from "./celestial";
import { HOME_GLOBE_ID } from "./home-planet";
import { DEFAULT_COSMOS_SEED, createSeededRng } from "./procedural-cosmos";
import type {
  EcologicalNiche,
  EcosystemNpc,
  EcosystemSpecies,
  NpcDisposition,
  NpcGenome,
} from "./types";

const NICHE_LABELS: Record<EcologicalNiche, string> = {
  grazer: "群聚植食",
  predator: "生态猎手",
  scout: "智性侦察",
  guardian: "遗迹守望",
  scavenger: "矿脉拾荒",
};

const NICHE_DIETS: Record<EcologicalNiche, string> = {
  grazer: "晶簇植食 · 群聚觅食",
  predator: "伏击肉食 · 追踪猎群",
  scout: "高敏智性 · 好奇伴飞",
  guardian: "领地守望 · 护卫遗址",
  scavenger: "化能拾荒 · 勘探漫游",
};

const BIOME_ADJECTIVES: Record<string, readonly string[]> = {
  oceanic: ["潮汐", "蓝鳍", "礁脊", "海雾"],
  arid_canyon: ["赤岩", "沙脊", "裂谷", "赭甲"],
  cryo_ice: ["冰原", "霜翼", "寒棱", "极光"],
  volcanic: ["熔核", "黑曜", "炽脊", "硫甲"],
  emerald_biosphere: ["翡翠", "林冠", "青羽", "森影"],
  ringed_giant: ["重岚", "环风", "星压", "云甲"],
  bioluminescent_jungle: ["荧光", "幽孢", "碧辉", "夜脉"],
  crystalline_tundra: ["晶簇", "紫棱", "谐振", "冰晶"],
  sulfuric_geyser: ["硫泉", "金雾", "热液", "琥珀"],
  home: ["开普勒", "回声", "极地", "霜谷"],
};

const NICHE_NOUNS: Record<EcologicalNiche, readonly string[]> = {
  grazer: ["跃鹿", "角兽", "牧行兽", "苔羚"],
  predator: ["猎爪", "影牙", "伏袭兽", "锋脊兽"],
  scout: ["星语者", "共鸣使", "灵眸体", "旅者"],
  guardian: ["磐甲兽", "巨岩守", "古碑卫", "重盾兽"],
  scavenger: ["寻矿客", "孤航者", "勘探员", "采晶者"],
};

const LATIN_STEMS: Record<EcologicalNiche, readonly string[]> = {
  grazer: ["Cervus", "Pascua", "Herbiv", "Gregis"],
  predator: ["Venator", "Raptor", "Fera", "Umbra"],
  scout: ["Luminis", "Resona", "Aether", "Sapiens"],
  guardian: ["Custos", "Goliath", "Basalt", "Vigil"],
  scavenger: ["Vagus", "Ferrum", "Fossor", "Errans"],
};

interface BiomePalette {
  tint: number;
  emissive: number;
  emissiveIntensity: number;
}

const BIOME_PALETTES: Record<string, BiomePalette> = {
  oceanic: { tint: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 0.14 },
  arid_canyon: { tint: 0xd97745, emissive: 0x7c2d12, emissiveIntensity: 0.06 },
  cryo_ice: { tint: 0xbbe7ff, emissive: 0x38bdf8, emissiveIntensity: 0.22 },
  volcanic: { tint: 0x4b3632, emissive: 0xff5a1f, emissiveIntensity: 0.42 },
  emerald_biosphere: { tint: 0x34d399, emissive: 0x10b981, emissiveIntensity: 0.16 },
  ringed_giant: { tint: 0xc4a484, emissive: 0xa855f7, emissiveIntensity: 0.18 },
  bioluminescent_jungle: { tint: 0x14b8a6, emissive: 0x2dd4bf, emissiveIntensity: 0.48 },
  crystalline_tundra: { tint: 0xa78bfa, emissive: 0xc084fc, emissiveIntensity: 0.32 },
  sulfuric_geyser: { tint: 0xd99b26, emissive: 0xfacc15, emissiveIntensity: 0.34 },
  home: { tint: 0x7dd3fc, emissive: 0x38bdf8, emissiveIntensity: 0.12 },
};

const genomeCache = new Map<string, NpcGenome>();
let genomeCacheSeed = -1;

function hashText(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function shiftHexColor(hex: number, deltaR: number, deltaG: number, deltaB: number): number {
  const r = clamp(((hex >> 16) & 0xff) + Math.round(deltaR), 0, 255);
  const g = clamp(((hex >> 8) & 0xff) + Math.round(deltaG), 0, 255);
  const b = clamp((hex & 0xff) + Math.round(deltaB), 0, 255);
  return (r << 16) | (g << 8) | b;
}

export function nicheLabelZh(niche: EcologicalNiche): string {
  return NICHE_LABELS[niche];
}

export function deriveEcologicalNiche(
  species: EcosystemSpecies,
  disposition: NpcDisposition,
  guardsRuin = false,
): EcologicalNiche {
  // Human explorers remain intelligent scouts/scavengers rather than herbivorous/carnivorous fauna
  if (species === "explorer") {
    return disposition === "friendly" || disposition === "curious" ? "scout" : "scavenger";
  }
  if (disposition === "skittish") return "grazer";
  if (disposition === "hostile") return guardsRuin ? "guardian" : "predator";
  if (disposition === "friendly" || disposition === "curious") return "scout";
  return species === "alien1" ? "grazer" : "scavenger";
}

/**
 * Deterministically synthesize a physics-adapted species genome and phenotype
 * for an organism on a specific planet under a given cosmos seed.
 */
export function synthesizeNpcGenome(params: {
  seed: number;
  planetId: string;
  species: EcosystemSpecies;
  disposition: NpcDisposition;
  niche?: EcologicalNiche;
  biome?: string;
  gravity: number;
  temperatureK: number;
  guardsRuin?: boolean;
}): NpcGenome {
  const niche = params.niche ?? deriveEcologicalNiche(params.species, params.disposition, params.guardsRuin);
  const taxonId = `${params.planetId}:${params.species}:${niche}`;
  // Authored home & solar worlds keep stable species taxonomy across exoplanet seed switches;
  // procedural exoplanets & moons vary uniquely with every cosmos seed.
  const effectiveSeed = params.planetId.startsWith("exo_")
    ? normalizeCosmosSeed(params.seed)
    : DEFAULT_COSMOS_SEED;
  const genomeSeed = (Math.imul(effectiveSeed >>> 0, 2654435761) ^ hashText(taxonId)) >>> 0;
  const rng = createSeededRng(genomeSeed);

  const biomeKey = params.biome && BIOME_PALETTES[params.biome] ? params.biome : "home";
  const palette = BIOME_PALETTES[biomeKey];
  const adjectives = BIOME_ADJECTIVES[biomeKey] ?? BIOME_ADJECTIVES.home;
  const nouns = NICHE_NOUNS[niche];
  const stems = LATIN_STEMS[niche];

  const adj = adjectives[Math.floor(rng() * adjectives.length) % adjectives.length];
  const noun = nouns[Math.floor(rng() * nouns.length) % nouns.length];
  const stem = stems[Math.floor(rng() * stems.length) % stems.length];
  const variantNum = 1 + (Math.floor(rng() * 9) % 9);

  // Physics-driven morphological adaptation:
  // Low-gravity worlds evolve taller/slender builds; high-gravity worlds evolve stocky/heavy builds.
  const safeG = Number.isFinite(params.gravity) ? Math.max(1.2, Math.min(24, params.gravity)) : 7.5;
  const gNorm = clamp((9.2 - safeG) / 9.2, -0.55, 0.72);
  const jitter = (rng() - 0.5) * 0.12;
  const nicheHeightBoost = niche === "guardian" ? 0.14 : niche === "predator" ? 0.06 : niche === "grazer" ? -0.04 : 0;
  const scaleY = Number(clamp(1.0 + 0.26 * gNorm + nicheHeightBoost + jitter, 0.78, 1.34).toFixed(3));
  const girth = clamp(1.0 - 0.16 * gNorm + (niche === "guardian" ? 0.18 : 0) - jitter * 0.5, 0.82, 1.32);
  const scaleX = Number(girth.toFixed(3));
  const scaleZ = Number(clamp(girth + (niche === "predator" ? 0.08 : 0), 0.82, 1.36).toFixed(3));

  const safeTempK = Number.isFinite(params.temperatureK) ? Math.max(40, Math.min(1200, params.temperatureK)) : 265;
  const gravityTrait =
    safeG < 4.8 ? "低重力修长骨架" : safeG > 11.5 ? "高重力致密重甲" : "中重力均衡体态";
  const thermalTrait =
    safeTempK < 190
      ? "极寒抗冻体表"
      : safeTempK > 380
        ? "耐高温硫热外膜"
        : palette.emissiveIntensity >= 0.3
          ? "生物荧光表皮"
          : "温带自适应鳞膜";

  // Subtle per-taxon pigment shift while preserving biome identity
  const tintHex = shiftHexColor(
    palette.tint,
    (rng() - 0.5) * 44,
    (rng() - 0.5) * 44,
    (rng() - 0.5) * 44,
  );
  const emissiveHex = shiftHexColor(
    palette.emissive,
    (rng() - 0.5) * 32,
    (rng() - 0.5) * 32,
    (rng() - 0.5) * 32,
  );
  const emissiveIntensity = Number(
    clamp(palette.emissiveIntensity + (niche === "scout" ? 0.12 : 0) + (rng() - 0.5) * 0.08, 0.04, 0.62).toFixed(2),
  );

  return {
    taxonId,
    speciesName: `${adj}${noun} (${stem}-${variantNum})`,
    niche,
    dietLabel: NICHE_DIETS[niche],
    adaptationNote: `${gravityTrait} · ${thermalTrait}`,
    scaleX,
    scaleY,
    scaleZ,
    tintHex,
    emissiveHex,
    emissiveIntensity,
  };
}

/**
 * Zero-bloat SSOT genome resolver: derives and caches the full `NpcGenome` for any
 * compact `EcosystemNpc` using `cosmosSeed` and planet physics (no 300B JSON bloat on snapshots).
 */
export function resolveNpcGenome(
  npc: Pick<EcosystemNpc, "planet" | "species" | "disposition" | "niche">,
  cosmosSeed: number,
): NpcGenome {
  const cleanSeed = normalizeCosmosSeed(cosmosSeed);
  if (genomeCacheSeed !== cleanSeed) {
    genomeCache.clear();
    genomeCacheSeed = cleanSeed;
  }

  const planetId = npc.planet ?? "home";
  const disposition: NpcDisposition = npc.disposition ?? "indifferent";
  const niche = npc.niche ?? deriveEcologicalNiche(npc.species, disposition, false);
  const cacheKey = `${planetId}:${npc.species}:${niche}`;
  const cached = genomeCache.get(cacheKey);
  if (cached) return cached;

  let biome: string | undefined = "home";
  let gravity = 7.5;
  let temperatureK = planetId === HOME_GLOBE_ID ? 255 : 262;
  if (npc.planet && npc.planet !== HOME_GLOBE_ID) {
    syncCosmosSeed(cleanSeed);
    const body = SOLAR_SYSTEM[npc.planet];
    if (body) {
      biome = body.biome;
      gravity = body.gravity;
      temperatureK = body.equilibriumTempK ?? 255;
    }
  }

  const genome = synthesizeNpcGenome({
    seed: cleanSeed,
    planetId,
    species: npc.species,
    disposition,
    niche,
    biome,
    gravity,
    temperatureK,
  });
  genomeCache.set(cacheKey, genome);
  return genome;
}
