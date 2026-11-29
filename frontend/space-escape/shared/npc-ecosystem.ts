/**
 * Deterministic Seeded Autonomous AI NPC Ecosystem (DOM-free SSOT).
 *
 * Grows living populations directly from the cosmos seed across:
 *  - Home planet north-polar basin (anchored to `groundAt`)
 *  - Full 3D displaced home planet outer globe (`home_globe`, anchored to `homeSphereRadiusAt`)
 *  - Every landable solar body and seeded procedural exoplanet (`celestialSurfaceRadiusAt`)
 *
 * Supports 5 ecological dispositions (`friendly`, `curious`, `indifferent`, `skittish`, `hostile`),
 * biological maturity growth via `evaluateWorldGrowth`, Reynolds steering (`shared/npc-ai.ts`),
 * fair telegraphed hostile combat, and pulse-tool interactions. Maps exclusively to real authored
 * GLTF/GLB species (`blerk`, `alien1`, `alien2`, `explorer`) — zero primitive stand-ins.
 */

import { BEACON_SITES, CRYSTALS, HALF, SPAWN, distance3, groundAt, type Vec } from "./map";
import {
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  normalizeCosmosSeed,
  syncCosmosSeed,
  type CelestialBody,
} from "./celestial";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE, homeSphereRadiusAt } from "./home-planet";
import { OUTPOST_COLLIDERS, ROCK_COLLIDERS } from "./colliders";
import { createSeededRng } from "./procedural-cosmos";
import { evaluateWorldGrowth } from "./cosmos-genesis";
import { SteeringSystem, type Obstacle } from "./npc-ai";
import { eyePosition } from "./surface";
import type {
  EcosystemBehavior,
  EcosystemNpc,
  EcosystemSpecies,
  NpcDisposition,
  Player,
  SimulationHost,
} from "./types";

export interface PlanetHabitability {
  habitability: number; // [0, 1]
  carryingCapacity: number; // max living organisms on this body
  speciesPool: readonly EcosystemSpecies[];
}

interface InternalNpcAgent {
  npc: EcosystemNpc;
  homeX: number;
  homeY: number;
  homeZ: number;
  wanderPhase: number;
  wanderRate: number;
  maxSpeed: number;
  maxForce: number;
  unlockGrowth: number; // world growth threshold [0, 1] when this organism awakens
  active: boolean;
  patrolPoints: { x: number; y: number; z: number }[];
  patrolIndex: number;
  timer: number;
  alertHold: number;
}

const BASIN_BOUND = HALF - 58;
const SPAWN_EXCLUSION_RADIUS = 66;
const HOME_CAPACITY = 10;
const HOME_GLOBE_CAPACITY = 6;

const DISPOSITION_LABELS: Record<NpcDisposition, string> = {
  friendly: "友好向导",
  curious: "好奇观察",
  indifferent: "无视漫游",
  skittish: "警觉觅食",
  hostile: "领地敌意",
};

const NAME_PREFIXES: Record<EcosystemSpecies, readonly string[]> = {
  blerk: ["星语者", "共鸣使", "回声旅者", "微光体"],
  explorer: ["远征员", "测绘员", "星图师", "孤航者"],
  alien1: ["疾影兽", "裂谷行者", "霜脊兽", "潜跃者"],
  alien2: ["重甲兽", "熔岩守望", "岩背巨兽", "深渊猎手"],
};

const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

const BASIN_OBSTACLES: Obstacle[] = [
  ...BEACON_SITES.map((b) => ({ x: b.x, y: b.y, z: b.z, radius: 6.5 })),
  ...ROCK_COLLIDERS.map((r) => ({ x: r.x, y: r.y, z: r.z, radius: r.radius + 1.0 })),
  ...OUTPOST_COLLIDERS.map((o) => ({ x: o.x, y: o.y, z: o.z, radius: Math.hypot(o.hx, o.hz) + 1.0 })),
  { x: SPAWN.x, y: groundAt(SPAWN.x, SPAWN.z), z: SPAWN.z, radius: 24 },
];

export function dispositionLabelZh(disposition: NpcDisposition): string {
  return DISPOSITION_LABELS[disposition];
}

/** Outward unit surface normal at an NPC's position (basin, outer home_globe, or planet). */
export function npcSurfaceNormal(npc: Pick<EcosystemNpc, "planet" | "x" | "y" | "z">): Vec {
  if (!npc.planet) return { x: 0, y: 1, z: 0 };
  const center =
    npc.planet === HOME_GLOBE_ID
      ? HOME_PLANET_SPHERE.center
      : SOLAR_SYSTEM[npc.planet]?.position;
  if (!center) return { x: 0, y: 1, z: 0 };
  const dx = npc.x - center.x;
  const dy = npc.y - center.y;
  const dz = npc.z - center.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  return { x: dx / len, y: dy / len, z: dz / len };
}

/** World-space point `height` meters above an NPC's feet along its local radial surface normal. */
export function npcCenterPoint(
  npc: Pick<EcosystemNpc, "planet" | "x" | "y" | "z">,
  height = 1.1,
): Vec {
  const n = npcSurfaceNormal(npc);
  return {
    x: npc.x + n.x * height,
    y: npc.y + n.y * height,
    z: npc.z + n.z * height,
  };
}

function makeNpcName(rng: () => number, species: EcosystemSpecies, index: number): string {
  const prefixes = NAME_PREFIXES[species];
  const prefix = prefixes[Math.floor(rng() * prefixes.length) % prefixes.length];
  const letter = CODE_LETTERS[Math.floor(rng() * CODE_LETTERS.length) % CODE_LETTERS.length];
  const code = String((index * 7 + Math.floor(rng() * 89) + 11) % 99).padStart(2, "0");
  return `${prefix}·${letter}${code}`;
}

/**
 * Evaluate a celestial body's ecological habitability and native species mix
 * directly from its physical parameters (equilibrium temperature, surface gravity, biome).
 */
export function evaluatePlanetHabitability(body: CelestialBody): PlanetHabitability {
  if (body.landable === false || body.gravity <= 0) {
    return { habitability: 0, carryingCapacity: 0, speciesPool: [] };
  }

  const tempK = body.equilibriumTempK ?? 255;
  const tempScore = Math.max(0.15, Math.exp(-Math.pow((tempK - 275) / 140, 2)));
  const gravScore = Math.max(0.2, Math.exp(-Math.pow((body.gravity - 9.2) / 10, 2)));
  let biomeBonus = 0.55;
  let speciesPool: readonly EcosystemSpecies[] = ["alien1", "alien2", "explorer"];

  switch (body.biome) {
    case "emerald_biosphere":
      biomeBonus = 1.0;
      speciesPool = ["blerk", "alien1", "explorer", "alien2"];
      break;
    case "oceanic":
      biomeBonus = 0.9;
      speciesPool = ["blerk", "explorer", "alien1", "alien2"];
      break;
    case "arid_canyon":
      biomeBonus = 0.65;
      speciesPool = ["alien1", "alien2", "explorer"];
      break;
    case "cryo_ice":
      biomeBonus = 0.58;
      speciesPool = ["blerk", "explorer", "alien2"];
      break;
    case "volcanic":
      biomeBonus = 0.42;
      speciesPool = ["alien2", "alien1"];
      break;
    case "ringed_giant":
      biomeBonus = 0.35;
      speciesPool = ["alien2"];
      break;
    case "bioluminescent_jungle":
      biomeBonus = 1.0;
      speciesPool = ["blerk", "alien1", "explorer", "alien2"];
      break;
    case "crystalline_tundra":
      biomeBonus = 0.68;
      speciesPool = ["blerk", "explorer", "alien2"];
      break;
    case "sulfuric_geyser":
      biomeBonus = 0.52;
      speciesPool = ["alien2", "alien1", "explorer"];
      break;
    default:
      if (body.id === "earth" || body.id === "kepler" || body.id === "stylized") {
        biomeBonus = 0.92;
        speciesPool = ["blerk", "alien1", "explorer", "alien2"];
      } else if (body.id === "mars" || body.id === "mercury") {
        biomeBonus = 0.55;
        speciesPool = ["alien1", "alien2", "explorer"];
      } else {
        biomeBonus = 0.38;
        speciesPool = ["alien2"];
      }
      break;
  }

  const habitability = Math.max(0.15, Math.min(1, 0.4 * tempScore + 0.2 * gravScore + 0.4 * biomeBonus));
  const carryingCapacity = habitability >= 0.72 ? 3 : habitability >= 0.46 ? 2 : 1;
  return { habitability, carryingCapacity, speciesPool };
}

function speciesTuning(species: EcosystemSpecies): { maxSpeed: number; maxForce: number } {
  switch (species) {
    case "blerk":
      return { maxSpeed: 6.4, maxForce: 11.0 };
    case "explorer":
      return { maxSpeed: 5.4, maxForce: 10.0 };
    case "alien1":
      return { maxSpeed: 8.8, maxForce: 15.0 };
    case "alien2":
      return { maxSpeed: 4.8, maxForce: 9.0 };
  }
}

function dispositionForSpecies(
  species: EcosystemSpecies,
  rng: () => number,
  biome?: string,
): NpcDisposition {
  if (species === "blerk") return rng() < 0.5 ? "friendly" : "curious";
  if (species === "explorer") return rng() < 0.6 ? "indifferent" : "friendly";
  if (species === "alien1") return rng() < 0.7 ? "skittish" : "indifferent";
  if (biome === "volcanic" || biome === "arid_canyon") return "hostile";
  return rng() < 0.78 ? "hostile" : "indifferent";
}

function localTangentBasis(nx: number, ny: number, nz: number) {
  const rx = Math.abs(ny) < 0.92 ? 0 : 1;
  const ry = Math.abs(ny) < 0.92 ? 1 : 0;
  const rz = 0;
  let ex = ry * nz - rz * ny;
  let ey = rz * nx - rx * nz;
  let ez = rx * ny - ry * nx;
  const eLen = Math.hypot(ex, ey, ez) || 1;
  ex /= eLen;
  ey /= eLen;
  ez /= eLen;
  const ux = ny * ez - nz * ey;
  const uy = nz * ex - nx * ez;
  const uz = nx * ey - ny * ex;
  return { ex, ey, ez, ux, uy, uz };
}

/** Handle player pulse-tool hit on a seeded ecosystem NPC. */
export function hitEcosystemNpc(
  sim: SimulationHost,
  p: Player,
  npc: EcosystemNpc,
  damage = 25,
) {
  const hp = npc.hp ?? npc.maxHp ?? 100;
  if (hp <= 0 || npc.state === "dead") return;
  const disposition = npc.disposition ?? "indifferent";

  if (disposition === "friendly") {
    npc.hitId = (npc.hitId ?? 0) + 1;
    p.hitKind = "shield";
    sim.emit(`${npc.name ?? npc.id} (${dispositionLabelZh(disposition)}) 对你没有敌意`);
    return;
  }

  const nextHp = Math.max(0, hp - damage);
  npc.hp = nextHp;
  npc.hitId = (npc.hitId ?? 0) + 1;
  if (nextHp <= 0) {
    npc.state = "dead";
    npc.vx = 0;
    npc.vy = 0;
    npc.vz = 0;
    p.hitKind = "kill";
    if (disposition === "hostile") {
      p.inventory.scrap = Math.min(99, p.inventory.scrap + 1);
      sim.emit(`${npc.name ?? npc.id} 已被击退 · 合金废料 +1`);
    } else {
      sim.emit(`${npc.name ?? npc.id} 已倒下`);
    }
    return;
  }

  p.hitKind = "hit";
  if (disposition === "hostile") {
    npc.state = "stunned";
  } else {
    npc.state = "retreat";
    sim.emit(`${npc.name ?? npc.id} 受惊撤离`);
  }
}

export class EcosystemController {
  private seed: number;
  private agents: InternalNpcAgent[] = [];
  private stepCount = 0;

  constructor(seed: number) {
    this.seed = normalizeCosmosSeed(seed);
    this.reset(this.seed);
  }

  reset(seed: number): EcosystemNpc[] {
    this.seed = normalizeCosmosSeed(seed);
    syncCosmosSeed(this.seed);
    this.stepCount = 0;
    this.agents = [];
    const rng = createSeededRng((this.seed ^ 0x4e5043) >>> 0);

    // 1. Home planet north-polar basin ecosystem (guaranteed mix of all 5 dispositions from t=0)
    const homeSpecOrder: readonly { species: EcosystemSpecies; disposition: NpcDisposition }[] = [
      { species: "blerk", disposition: "curious" },
      { species: "alien1", disposition: "skittish" },
      { species: "alien2", disposition: "hostile" },
      { species: "explorer", disposition: "indifferent" },
      { species: "blerk", disposition: "friendly" },
      { species: "alien1", disposition: "skittish" },
      { species: "alien2", disposition: "hostile" },
      { species: "explorer", disposition: "indifferent" },
      { species: "blerk", disposition: "friendly" },
      { species: "alien2", disposition: "hostile" },
    ];

    for (let i = 0; i < HOME_CAPACITY; i++) {
      const { species, disposition } = homeSpecOrder[i % homeSpecOrder.length];
      const tuning = speciesTuning(species);
      let hx = 0;
      let hz = 0;
      for (let attempt = 0; attempt < 24; attempt++) {
        const anchor = CRYSTALS[(i * 3 + attempt) % CRYSTALS.length];
        const ang = rng() * Math.PI * 2;
        const rad = 14 + rng() * 36;
        const cx = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, anchor.x + Math.cos(ang) * rad));
        const cz = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, anchor.z + Math.sin(ang) * rad));
        if (Math.hypot(cx - SPAWN.x, cz - SPAWN.z) >= SPAWN_EXCLUSION_RADIUS) {
          hx = cx;
          hz = cz;
          break;
        }
      }
      if (hx === 0 && hz === 0) {
        const ang = (i / HOME_CAPACITY) * Math.PI * 2;
        hx = Math.cos(ang) * 145;
        hz = Math.sin(ang) * 145;
      }
      const hy = groundAt(hx, hz);
      const yaw = rng() * Math.PI * 2 - Math.PI;
      const unlockGrowth = i < 5 ? 0 : (i - 4) * 0.14;
      const patrolPoints = [0, 1, 2].map((k) => {
        const pa = yaw + (k * Math.PI * 2) / 3;
        const pr = 22 + rng() * 24;
        let px = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, hx + Math.cos(pa) * pr));
        let pz = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, hz + Math.sin(pa) * pr));
        const sdx = px - SPAWN.x;
        const sdz = pz - SPAWN.z;
        const sDist = Math.hypot(sdx, sdz);
        if (sDist < SPAWN_EXCLUSION_RADIUS) {
          const scale = SPAWN_EXCLUSION_RADIUS / Math.max(1e-4, sDist);
          px = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, SPAWN.x + sdx * scale));
          pz = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, SPAWN.z + sdz * scale));
        }
        return { x: px, y: groundAt(px, pz), z: pz };
      });
      const initialActive = unlockGrowth <= 0;
      const maxHp = disposition === "hostile" ? 100 : 80;
      this.agents.push({
        npc: {
          id: `home_${species}_${i}`,
          name: makeNpcName(rng, species, i + 1),
          species,
          disposition,
          planet: null,
          x: hx,
          y: hy,
          z: hz,
          vx: 0,
          vy: 0,
          vz: 0,
          yaw,
          energy: 0.65 + rng() * 0.3,
          maturity: initialActive ? 0.72 + rng() * 0.28 : 0.35,
          state: disposition === "hostile" ? "patrol" : "wander",
          hp: maxHp,
          maxHp,
          hitId: 0,
          attackId: 0,
          aim: { x: hx, y: hy, z: hz },
        },
        homeX: hx,
        homeY: hy,
        homeZ: hz,
        wanderPhase: rng() * Math.PI * 2,
        wanderRate: (0.45 + rng() * 0.55) * (rng() < 0.5 ? -1 : 1),
        maxSpeed: tuning.maxSpeed,
        maxForce: tuning.maxForce,
        unlockGrowth,
        active: initialActive,
        patrolPoints,
        patrolIndex: 0,
        timer: 0,
        alertHold: 0,
      });
    }

    // 2. Home planet outer 3D spherical globe (equator & southern hemisphere outside collar)
    const globeSpecOrder: readonly { species: EcosystemSpecies; disposition: NpcDisposition }[] = [
      { species: "blerk", disposition: "friendly" },
      { species: "explorer", disposition: "indifferent" },
      { species: "alien1", disposition: "skittish" },
      { species: "alien2", disposition: "hostile" },
      { species: "blerk", disposition: "curious" },
      { species: "explorer", disposition: "indifferent" },
    ];
    const hc = HOME_PLANET_SPHERE.center;
    for (let slot = 0; slot < HOME_GLOBE_CAPACITY; slot++) {
      const { species, disposition } = globeSpecOrder[slot % globeSpecOrder.length];
      const tuning = speciesTuning(species);
      // Keep ny <= 0.28 so outer globe NPCs live cleanly outside the north-polar collar
      const u = -0.94 + rng() * 1.22;
      const theta = rng() * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      const nx = s * Math.cos(theta);
      const ny = u;
      const nz = s * Math.sin(theta);
      const surfaceR = homeSphereRadiusAt(nx, ny, nz);
      const px = hc.x + nx * surfaceR;
      const py = hc.y + ny * surfaceR;
      const pz = hc.z + nz * surfaceR;
      const yaw = rng() * Math.PI * 2 - Math.PI;
      const unlockGrowth = slot < 4 ? 0 : (slot - 3) * 0.22;
      const initialActive = unlockGrowth <= 0;
      const maxHp = disposition === "hostile" ? 100 : 80;
      this.agents.push({
        npc: {
          id: `${HOME_GLOBE_ID}_${species}_${slot}`,
          name: makeNpcName(rng, species, 20 + slot),
          species,
          disposition,
          planet: HOME_GLOBE_ID,
          x: px,
          y: py,
          z: pz,
          vx: 0,
          vy: 0,
          vz: 0,
          yaw,
          energy: 0.72 + rng() * 0.24,
          maturity: initialActive ? 0.76 + rng() * 0.24 : 0.35,
          state: disposition === "hostile" ? "patrol" : "wander",
          hp: maxHp,
          maxHp,
          hitId: 0,
          attackId: 0,
          aim: { x: px, y: py, z: pz },
        },
        homeX: nx,
        homeY: ny,
        homeZ: nz,
        wanderPhase: rng() * Math.PI * 2,
        wanderRate: (0.4 + rng() * 0.5) * (rng() < 0.5 ? -1 : 1),
        maxSpeed: tuning.maxSpeed * 0.88,
        maxForce: tuning.maxForce,
        unlockGrowth,
        active: initialActive,
        patrolPoints: [],
        patrolIndex: 0,
        timer: 0,
        alertHold: 0,
      });
    }

    // 3. Spherical & procedural exoplanet ecosystems (anchored to exact 3D displaced crust)
    const bodies = Object.values(SOLAR_SYSTEM)
      .filter((b) => b.landable !== false && b.gravity > 0)
      .sort((a, b) => a.id.localeCompare(b.id));

    let bodySeq = 40;
    for (const body of bodies) {
      const hab = evaluatePlanetHabitability(body);
      if (hab.carryingCapacity <= 0 || hab.speciesPool.length === 0) continue;
      for (let slot = 0; slot < hab.carryingCapacity; slot++) {
        const species = hab.speciesPool[slot % hab.speciesPool.length];
        const disposition = dispositionForSpecies(species, rng, body.biome);
        const tuning = speciesTuning(species);
        const u = rng() * 2 - 1;
        const theta = rng() * Math.PI * 2;
        const s = Math.sqrt(Math.max(0, 1 - u * u));
        const nx = s * Math.cos(theta);
        const ny = u;
        const nz = s * Math.sin(theta);
        const surfaceR = celestialSurfaceRadiusAt(body, nx, ny, nz);
        const px = body.position.x + nx * surfaceR;
        const py = body.position.y + ny * surfaceR;
        const pz = body.position.z + nz * surfaceR;
        const yaw = rng() * Math.PI * 2 - Math.PI;
        const unlockGrowth = slot === 0 ? 0 : slot * 0.26;
        const initialActive = unlockGrowth <= 0;
        const maxHp = disposition === "hostile" ? 100 : 80;
        this.agents.push({
          npc: {
            id: `${body.id}_${species}_${slot}`,
            name: makeNpcName(rng, species, ++bodySeq),
            species,
            disposition,
            planet: body.id,
            x: px,
            y: py,
            z: pz,
            vx: 0,
            vy: 0,
            vz: 0,
            yaw,
            energy: 0.7 + rng() * 0.25,
            maturity: initialActive ? 0.75 + rng() * 0.25 : 0.35,
            state: disposition === "hostile" ? "patrol" : "wander",
            hp: maxHp,
            maxHp,
            hitId: 0,
            attackId: 0,
            aim: { x: px, y: py, z: pz },
          },
          homeX: nx,
          homeY: ny,
          homeZ: nz,
          wanderPhase: rng() * Math.PI * 2,
          wanderRate: (0.4 + rng() * 0.5) * (rng() < 0.5 ? -1 : 1),
          maxSpeed: tuning.maxSpeed * 0.85,
          maxForce: tuning.maxForce,
          unlockGrowth,
          active: initialActive,
          patrolPoints: [],
          patrolIndex: 0,
          timer: 0,
          alertHold: 0,
        });
      }
    }

    return this.activeNpcs();
  }

  activeNpcs(): EcosystemNpc[] {
    const out: EcosystemNpc[] = [];
    for (const a of this.agents) {
      if (a.active) out.push(a.npc);
    }
    return out;
  }

  /** Step deterministic ecosystem AI at simulation DT and return active serializable NPCs. */
  tick(
    dt: number,
    worldTime: number,
    players: readonly Player[],
    sim?: SimulationHost,
  ): EcosystemNpc[] {
    syncCosmosSeed(this.seed);
    const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0;

    if (sim) {
      for (const p of sim.s.players) {
        p.toolCooldown = Math.max(0, p.toolCooldown - safeDt);
        p.invulnerable = Math.max(0, p.invulnerable - safeDt);
      }
    }

    this.stepCount++;
    const growthState = evaluateWorldGrowth(worldTime, this.seed);
    const homeActiveAgents: InternalNpcAgent[] = [];

    for (const agent of this.agents) {
      if (!agent.active && growthState.growth >= agent.unlockGrowth) {
        agent.active = true;
        agent.npc.maturity = 0.35;
      }
      if (!agent.active) continue;
      if ((agent.npc.hp ?? 1) <= 0 || agent.npc.state === "dead") continue;
      if (agent.npc.maturity < 1) {
        agent.npc.maturity = Math.min(1, agent.npc.maturity + safeDt / 12);
      }
      if (agent.npc.planet === null) {
        homeActiveAgents.push(agent);
      }
    }

    const homePositions = homeActiveAgents.map((a) => ({ x: a.npc.x, y: a.npc.y, z: a.npc.z }));

    for (let idx = 0; idx < homeActiveAgents.length; idx++) {
      this.stepBasinAgent(homeActiveAgents[idx], safeDt, worldTime, players, homePositions, sim);
    }

    // Step outer home-globe and spherical exoplanet NPCs
    const backgroundStep = this.stepCount % 10 === 0;
    for (const agent of this.agents) {
      if (!agent.active || agent.npc.planet === null) continue;
      if ((agent.npc.hp ?? 1) <= 0 || agent.npc.state === "dead") continue;

      const isHomeGlobe = agent.npc.planet === HOME_GLOBE_ID;
      const body = isHomeGlobe ? null : SOLAR_SYSTEM[agent.npc.planet];
      if (!isHomeGlobe && !body) continue;

      const center = isHomeGlobe ? HOME_PLANET_SPHERE.center : body!.position;
      const nearRadius = isHomeGlobe
        ? HOME_PLANET_SPHERE.atmosphereRadius * 1.5
        : body!.atmosphereRadius * 3;
      const nearPlayer = players.some((p) => {
        if (p.planet === agent.npc.planet) return true;
        const d = Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z);
        return d < nearRadius;
      });

      if (nearPlayer) {
        this.stepSphericalAgent(agent, body, safeDt, players, sim);
      } else if (backgroundStep) {
        this.stepSphericalAgent(agent, body, Math.min(0.35, safeDt * 10), players, sim);
      }
    }

    return this.activeNpcs();
  }

  private resolveHostileCharge(
    agent: InternalNpcAgent,
    dt: number,
    sim?: SimulationHost,
  ): boolean {
    const npc = agent.npc;
    if (npc.state !== "charge") return false;
    npc.vx *= Math.exp(-6 * dt);
    npc.vy *= Math.exp(-6 * dt);
    npc.vz *= Math.exp(-6 * dt);
    agent.timer = Math.max(0, agent.timer - dt);
    if (agent.timer <= 0) {
      npc.state = "combat";
      agent.timer = 1.35;
      npc.attackId = (npc.attackId ?? 0) + 1;
      if (sim && npc.aim) {
        const npcEye = npcCenterPoint(npc, 1.4);
        for (const victim of sim.s.players) {
          if (
            victim.seat < 0 &&
            (victim.planet ?? null) === (npc.planet ?? null) &&
            victim.invulnerable <= 0 &&
            distance3(eyePosition(victim), npc.aim) < 3.2 &&
            sim.physics.visible(npcEye, eyePosition(victim))
          ) {
            victim.health = Math.max(0, victim.health - 18);
            victim.damageId++;
            victim.invulnerable = 0.45;
            if (victim.health <= 0) {
              sim.respawn(victim);
              victim.health = 100;
              victim.invulnerable = 4;
              sim.emit("护盾过载 · 已救援至信标，物品保留");
            }
          }
        }
      }
    }
    return true;
  }

  /** External tests or combat windups may directly set charge timer on an agent by NPC id. */
  setAgentTimer(npcId: string, seconds: number) {
    const agent = this.agents.find((a) => a.npc.id === npcId);
    if (agent) agent.timer = seconds;
  }

  private stepBasinAgent(
    agent: InternalNpcAgent,
    dt: number,
    worldTime: number,
    players: readonly Player[],
    peerPositions: readonly { x: number; y: number; z: number }[],
    sim?: SimulationHost,
  ) {
    const npc = agent.npc;
    const disposition = npc.disposition ?? "indifferent";
    agent.wanderPhase += agent.wanderRate * dt;

    if (npc.state === "stunned") {
      npc.vx *= Math.exp(-8 * dt);
      npc.vz *= Math.exp(-8 * dt);
      agent.timer = Math.max(0, agent.timer - dt);
      if (agent.timer <= 0) {
        agent.timer = 0.35;
        npc.state = disposition === "hostile" ? "patrol" : "wander";
      }
      return;
    }

    if (this.resolveHostileCharge(agent, dt, sim)) return;
    agent.timer = Math.max(0, agent.timer - dt);

    // Nearest on-foot basin player in full 3D distance so high-altitude flyovers don't startle fauna
    let nearestPlayer: Player | null = null;
    let nearestDist = Infinity;
    for (const p of players) {
      if (p.planet !== null || p.seat >= 0) continue;
      const d = Math.hypot(p.x - npc.x, p.y - npc.y, p.z - npc.z);
      if (d < nearestDist) {
        nearestDist = d;
        nearestPlayer = p;
      }
    }

    let state: EcosystemBehavior = npc.state;
    let steer = { x: 0, y: 0, z: 0 };

    if (npc.state === "retreat" && nearestPlayer && nearestDist < 55) {
      state = "retreat";
      steer = SteeringSystem.flee(
        npc,
        { x: npc.vx, y: 0, z: npc.vz },
        { x: nearestPlayer.x, y: npc.y, z: nearestPlayer.z },
        agent.maxSpeed * 1.2,
        agent.maxForce * 1.3,
      );
    } else if (disposition === "friendly") {
      if (nearestPlayer && nearestDist < 38) {
        state = "follow";
        steer = SteeringSystem.leaderFollow(
          npc,
          { x: npc.vx, y: 0, z: npc.vz },
          { x: nearestPlayer.x, y: npc.y, z: nearestPlayer.z },
          { x: nearestPlayer.vx, y: 0, z: nearestPlayer.vz },
          7.0,
          agent.maxSpeed,
          agent.maxForce,
        );
      } else {
        state = "wander";
        steer = SteeringSystem.wander(
          { x: npc.vx, y: 0, z: npc.vz },
          agent.wanderPhase,
          2.2,
          4.5,
          agent.maxSpeed * 0.65,
          agent.maxForce,
        );
      }
    } else if (disposition === "curious") {
      if (nearestPlayer && nearestDist < 34) {
        state = "curious";
        if (nearestDist > 7.5) {
          steer = SteeringSystem.arrive(
            npc,
            { x: npc.vx, y: 0, z: npc.vz },
            { x: nearestPlayer.x, y: npc.y, z: nearestPlayer.z },
            agent.maxSpeed,
            12,
            agent.maxForce,
          );
        } else if (nearestDist < 4.5) {
          steer = SteeringSystem.flee(
            npc,
            { x: npc.vx, y: 0, z: npc.vz },
            { x: nearestPlayer.x, y: npc.y, z: nearestPlayer.z },
            agent.maxSpeed * 0.6,
            agent.maxForce,
          );
        } else {
          steer = { x: -npc.vx * 3.5, y: 0, z: -npc.vz * 3.5 };
          npc.yaw = Math.atan2(nearestPlayer.x - npc.x, nearestPlayer.z - npc.z);
        }
      } else {
        state = npc.energy < 0.45 ? "forage" : "wander";
        const targetCrystal = CRYSTALS[Math.abs(Math.floor(agent.wanderPhase * 2)) % CRYSTALS.length];
        if (state === "forage") {
          steer = SteeringSystem.arrive(
            npc,
            { x: npc.vx, y: 0, z: npc.vz },
            { x: targetCrystal.x, y: npc.y, z: targetCrystal.z },
            agent.maxSpeed * 0.8,
            10,
            agent.maxForce,
          );
          if (Math.hypot(targetCrystal.x - npc.x, targetCrystal.z - npc.z) < 6) {
            npc.energy = Math.min(1, npc.energy + dt * 0.28);
          }
        } else {
          steer = SteeringSystem.wander(
            { x: npc.vx, y: 0, z: npc.vz },
            agent.wanderPhase,
            2.2,
            4.5,
            agent.maxSpeed * 0.65,
            agent.maxForce,
          );
          npc.energy = Math.max(0.2, npc.energy - dt * 0.015);
        }
      }
    } else if (disposition === "indifferent") {
      // Completely ignores players unless provoked (retreat handled above)
      const target = agent.patrolPoints[agent.patrolIndex % Math.max(1, agent.patrolPoints.length)];
      if (target) {
        if (Math.hypot(target.x - npc.x, target.z - npc.z) < 5) {
          agent.patrolIndex = (agent.patrolIndex + 1) % agent.patrolPoints.length;
        }
        state = Math.sin(worldTime * 0.18 + agent.wanderPhase) > 0.72 ? "idle" : "wander";
        steer =
          state === "idle"
            ? { x: -npc.vx * 3, y: 0, z: -npc.vz * 3 }
            : SteeringSystem.arrive(
                npc,
                { x: npc.vx, y: 0, z: npc.vz },
                target,
                agent.maxSpeed * 0.72,
                10,
                agent.maxForce,
              );
      } else {
        state = "wander";
        steer = SteeringSystem.wander(
          { x: npc.vx, y: 0, z: npc.vz },
          agent.wanderPhase,
          2.2,
          4.5,
          agent.maxSpeed * 0.6,
          agent.maxForce,
        );
      }
    } else if (disposition === "skittish") {
      const playerSpeed = nearestPlayer ? Math.hypot(nearestPlayer.vx, nearestPlayer.vz) : 0;
      if (nearestPlayer && (nearestDist < 15 || (nearestDist < 22 && playerSpeed > 9))) {
        state = "flee";
        steer = SteeringSystem.flee(
          npc,
          { x: npc.vx, y: 0, z: npc.vz },
          { x: nearestPlayer.x, y: npc.y, z: nearestPlayer.z },
          agent.maxSpeed * 1.15,
          agent.maxForce * 1.3,
        );
      } else if (nearestPlayer && nearestDist < 25) {
        state = "alert";
        steer = { x: -npc.vx * 4, y: 0, z: -npc.vz * 4 };
        npc.yaw = Math.atan2(nearestPlayer.x - npc.x, nearestPlayer.z - npc.z);
      } else {
        state = Math.sin(worldTime * 0.2 + agent.wanderPhase) > 0.35 ? "forage" : "wander";
        steer = SteeringSystem.wander(
          { x: npc.vx, y: 0, z: npc.vz },
          agent.wanderPhase,
          2.4,
          4.0,
          agent.maxSpeed * 0.7,
          agent.maxForce,
        );
      }
    } else {
      // hostile: first warns in "alert" (~0.7s), then escalates to telegraphed charge/combat
      const hp = npc.hp ?? 100;
      const maxHp = npc.maxHp ?? 100;
      if (hp <= maxHp * 0.25 && nearestPlayer && nearestDist < 48) {
        state = "retreat";
        steer = SteeringSystem.flee(
          npc,
          { x: npc.vx, y: 0, z: npc.vz },
          { x: nearestPlayer.x, y: npc.y, z: nearestPlayer.z },
          agent.maxSpeed * 1.2,
          agent.maxForce,
        );
      } else if (nearestPlayer && nearestDist < 32) {
        agent.alertHold += dt;
        const canSee =
          Boolean(sim) &&
          nearestDist < 28 &&
          sim!.physics.visible(npcCenterPoint(npc, 1.4), eyePosition(nearestPlayer));
        if (agent.alertHold < 0.75) {
          state = "alert";
          steer = { x: -npc.vx * 4, y: 0, z: -npc.vz * 4 };
          npc.yaw = Math.atan2(nearestPlayer.x - npc.x, nearestPlayer.z - npc.z);
        } else if (canSee && agent.timer <= 0) {
          npc.state = "charge";
          agent.timer = 1.15;
          npc.aim = eyePosition(nearestPlayer);
          npc.yaw = Math.atan2(nearestPlayer.x - npc.x, nearestPlayer.z - npc.z);
          return;
        } else {
          state = "combat";
          if (nearestDist > 12) {
            steer = SteeringSystem.seek(
              npc,
              { x: npc.vx, y: 0, z: npc.vz },
              { x: nearestPlayer.x, y: npc.y, z: nearestPlayer.z },
              agent.maxSpeed * 1.15,
              agent.maxForce,
            );
          } else {
            steer = { x: -npc.vx * 3, y: 0, z: -npc.vz * 3 };
            npc.yaw = Math.atan2(nearestPlayer.x - npc.x, nearestPlayer.z - npc.z);
          }
        }
      } else {
        agent.alertHold = 0;
        state = "patrol";
        const target = agent.patrolPoints[agent.patrolIndex % Math.max(1, agent.patrolPoints.length)];
        if (target) {
          if (Math.hypot(target.x - npc.x, target.z - npc.z) < 5) {
            agent.patrolIndex = (agent.patrolIndex + 1) % agent.patrolPoints.length;
          }
          steer = SteeringSystem.arrive(
            npc,
            { x: npc.vx, y: 0, z: npc.vz },
            target,
            agent.maxSpeed * 0.85,
            8,
            agent.maxForce,
          );
        }
      }
    }

    // Gentle separation from nearby peers + static obstacle avoidance
    const sep = SteeringSystem.separation(npc, peerPositions, 5.5, agent.maxForce * 0.9);
    const avoid = SteeringSystem.avoidObstacles(
      npc,
      { x: npc.vx, y: 0, z: npc.vz },
      BASIN_OBSTACLES,
      10,
      agent.maxForce * 1.4,
    );

    // Soft territory tether so organisms stay in their ecological zone
    const homeDx = agent.homeX - npc.x;
    const homeDz = agent.homeZ - npc.z;
    const homeDist = Math.hypot(homeDx, homeDz);
    let tetherX = 0;
    let tetherZ = 0;
    if (homeDist > 75 && state !== "flee" && state !== "follow") {
      tetherX = (homeDx / homeDist) * agent.maxForce * 0.6;
      tetherZ = (homeDz / homeDist) * agent.maxForce * 0.6;
    }

    npc.vx += (steer.x + sep.x + avoid.x + tetherX) * dt;
    npc.vz += (steer.z + sep.z + avoid.z + tetherZ) * dt;

    const speed = Math.hypot(npc.vx, npc.vz);
    const cap = state === "flee" || state === "retreat" ? agent.maxSpeed * 1.2 : agent.maxSpeed;
    if (speed > cap) {
      npc.vx = (npc.vx / speed) * cap;
      npc.vz = (npc.vz / speed) * cap;
    }

    const nextX = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, npc.x + npc.vx * dt));
    const nextZ = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, npc.z + npc.vz * dt));
    const nextY = groundAt(nextX, nextZ);

    const spawnDist = Math.hypot(nextX - SPAWN.x, nextZ - SPAWN.z);
    if (
      spawnDist >= SPAWN_EXCLUSION_RADIUS - 12 ||
      spawnDist > Math.hypot(npc.x - SPAWN.x, npc.z - SPAWN.z)
    ) {
      npc.x = nextX;
      npc.z = nextZ;
      npc.y = nextY;
    } else {
      npc.vx *= -0.5;
      npc.vz *= -0.5;
      npc.y = groundAt(npc.x, npc.z);
    }
    npc.vy = 0;
    npc.state = state;
    if (Math.hypot(npc.vx, npc.vz) > 0.25 && state !== "alert") {
      npc.yaw = Math.atan2(npc.vx, npc.vz);
    }
  }

  private stepSphericalAgent(
    agent: InternalNpcAgent,
    body: CelestialBody | null,
    dt: number,
    players: readonly Player[],
    sim?: SimulationHost,
  ) {
    const npc = agent.npc;
    const disposition = npc.disposition ?? "indifferent";
    const center = body ? body.position : HOME_PLANET_SPHERE.center;

    if (npc.state === "stunned") {
      npc.vx *= Math.exp(-8 * dt);
      npc.vy *= Math.exp(-8 * dt);
      npc.vz *= Math.exp(-8 * dt);
      agent.timer = Math.max(0, agent.timer - dt);
      if (agent.timer <= 0) {
        agent.timer = 0.35;
        npc.state = disposition === "hostile" ? "patrol" : "wander";
      }
      return;
    }

    if (this.resolveHostileCharge(agent, dt, sim)) return;
    agent.timer = Math.max(0, agent.timer - dt);
    agent.wanderPhase += agent.wanderRate * dt;

    const dx = npc.x - center.x;
    const dy = npc.y - center.y;
    const dz = npc.z - center.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / dist;
    const ny = dy / dist;
    const nz = dz / dist;

    const basis = localTangentBasis(nx, ny, nz);

    let nearestPlayer: Player | null = null;
    let nearestDist = Infinity;
    for (const p of players) {
      if (p.seat >= 0) continue;
      const pd = Math.hypot(p.x - npc.x, p.y - npc.y, p.z - npc.z);
      if (pd < nearestDist) {
        nearestDist = pd;
        nearestPlayer = p;
      }
    }

    let state: EcosystemBehavior = disposition === "hostile" ? "patrol" : "wander";
    let desiredX = Math.sin(agent.wanderPhase) * basis.ex + Math.cos(agent.wanderPhase) * basis.ux;
    let desiredY = Math.sin(agent.wanderPhase) * basis.ey + Math.cos(agent.wanderPhase) * basis.uy;
    let desiredZ = Math.sin(agent.wanderPhase) * basis.ez + Math.cos(agent.wanderPhase) * basis.uz;
    let targetSpeed = agent.maxSpeed * 0.65;

    if (nearestPlayer && nearestDist < 34 && disposition !== "indifferent") {
      const toPx = nearestPlayer.x - npc.x;
      const toPy = nearestPlayer.y - npc.y;
      const toPz = nearestPlayer.z - npc.z;
      const dotN = toPx * nx + toPy * ny + toPz * nz;
      const tx = toPx - nx * dotN;
      const ty = toPy - ny * dotN;
      const tz = toPz - nz * dotN;
      const tLen = Math.hypot(tx, ty, tz) || 1;

      if (npc.state === "retreat") {
        state = "retreat";
        desiredX = -tx / tLen;
        desiredY = -ty / tLen;
        desiredZ = -tz / tLen;
        targetSpeed = agent.maxSpeed * 1.15;
      } else if (disposition === "friendly") {
        state = "follow";
        desiredX = tx / tLen;
        desiredY = ty / tLen;
        desiredZ = tz / tLen;
        targetSpeed = nearestDist > 7 ? agent.maxSpeed * 0.9 : 0;
      } else if (disposition === "curious") {
        state = "curious";
        desiredX = tx / tLen;
        desiredY = ty / tLen;
        desiredZ = tz / tLen;
        targetSpeed = nearestDist > 9 ? agent.maxSpeed * 0.85 : 0;
      } else if (disposition === "skittish") {
        if (nearestDist < 16) {
          state = "flee";
          desiredX = -tx / tLen;
          desiredY = -ty / tLen;
          desiredZ = -tz / tLen;
          targetSpeed = agent.maxSpeed * 1.1;
        } else {
          state = "alert";
          desiredX = tx / tLen;
          desiredY = ty / tLen;
          desiredZ = tz / tLen;
          targetSpeed = 0;
        }
      } else if (disposition === "hostile") {
        agent.alertHold += dt;
        const canSee =
          Boolean(sim) &&
          nearestDist < 28 &&
          sim!.physics.visible(npcCenterPoint(npc, 1.4), eyePosition(nearestPlayer));
        if (agent.alertHold < 0.75) {
          state = "alert";
          desiredX = tx / tLen;
          desiredY = ty / tLen;
          desiredZ = tz / tLen;
          targetSpeed = 0;
        } else if (canSee && agent.timer <= 0) {
          npc.state = "charge";
          agent.timer = 1.15;
          npc.aim = eyePosition(nearestPlayer);
          return;
        } else {
          state = "combat";
          desiredX = tx / tLen;
          desiredY = ty / tLen;
          desiredZ = tz / tLen;
          targetSpeed = nearestDist > 12 ? agent.maxSpeed : 0;
        }
      }
    } else if (disposition === "hostile") {
      agent.alertHold = 0;
    }

    const blend = Math.min(1, dt * 2.4);
    let vx = npc.vx + (desiredX * targetSpeed - npc.vx) * blend;
    let vy = npc.vy + (desiredY * targetSpeed - npc.vy) * blend;
    let vz = npc.vz + (desiredZ * targetSpeed - npc.vz) * blend;

    const vRad = vx * nx + vy * ny + vz * nz;
    vx -= nx * vRad;
    vy -= ny * vRad;
    vz -= nz * vRad;

    const movedX = npc.x + vx * dt;
    const movedY = npc.y + vy * dt;
    const movedZ = npc.z + vz * dt;
    const mdx = movedX - center.x;
    const mdy = movedY - center.y;
    const mdz = movedZ - center.z;
    const mLen = Math.hypot(mdx, mdy, mdz) || 1;
    const nnx = mdx / mLen;
    const nny = mdy / mLen;
    const nnz = mdz / mLen;

    const surfaceR = body
      ? celestialSurfaceRadiusAt(body, nnx, nny, nnz)
      : homeSphereRadiusAt(nnx, nny, nnz);
    npc.x = center.x + nnx * surfaceR;
    npc.y = center.y + nny * surfaceR;
    npc.z = center.z + nnz * surfaceR;

    const nextVRad = vx * nnx + vy * nny + vz * nnz;
    npc.vx = vx - nnx * nextVRad;
    npc.vy = vy - nny * nextVRad;
    npc.vz = vz - nnz * nextVRad;
    npc.state = state;

    const nextBasis = localTangentBasis(nnx, nny, nnz);
    const faceX = targetSpeed > 0.1 ? npc.vx : desiredX;
    const faceY = targetSpeed > 0.1 ? npc.vy : desiredY;
    const faceZ = targetSpeed > 0.1 ? npc.vz : desiredZ;
    const eastComp = faceX * nextBasis.ex + faceY * nextBasis.ey + faceZ * nextBasis.ez;
    const northComp = faceX * nextBasis.ux + faceY * nextBasis.uy + faceZ * nextBasis.uz;
    if (Math.hypot(eastComp, northComp) > 1e-4) {
      npc.yaw = Math.atan2(eastComp, northComp);
    }
  }
}
