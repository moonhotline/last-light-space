/**
 * Deterministic Autonomous AI NPC Ecosystem (DOM-free SSOT).
 *
 * Grows living populations across both the home planet basin (anchored to `groundAt`)
 * and every landable spherical/procedural planet (anchored to `celestialSurfaceRadiusAt`),
 * driven by planetary physics (equilibrium temperature, gravity, biome), `evaluateWorldGrowth`,
 * and Reynolds steering behaviors from `shared/npc-ai.ts`.
 */

import { BEACON_SITES, CRYSTALS, HALF, SPAWN, groundAt } from "./map";
import {
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  normalizeCosmosSeed,
  syncCosmosSeed,
  type CelestialBody,
} from "./celestial";
import { createSeededRng } from "./procedural-cosmos";
import { evaluateWorldGrowth } from "./cosmos-genesis";
import { SteeringSystem, type Obstacle } from "./npc-ai";
import type {
  EcosystemBehavior,
  EcosystemNpc,
  EcosystemSpecies,
  Player,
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
}

const BASIN_BOUND = HALF - 58;
const SPAWN_EXCLUSION_RADIUS = 66;
const HOME_CAPACITY = 10;

const BASIN_OBSTACLES: Obstacle[] = [
  ...BEACON_SITES.map((b) => ({ x: b.x, y: b.y, z: b.z, radius: 6.5 })),
  { x: SPAWN.x, y: groundAt(SPAWN.x, SPAWN.z), z: SPAWN.z, radius: 24 },
];

/**
 * Evaluate a celestial body's ecological habitability and native species mix
 * directly from its physical parameters (equilibrium temperature, surface gravity, biome).
 */
export function evaluatePlanetHabitability(body: CelestialBody): PlanetHabitability {
  if (body.landable === false || body.gravity <= 0) {
    return { habitability: 0, carryingCapacity: 0, speciesPool: [] };
  }

  const tempK = body.equilibriumTempK ?? 255;
  // Optimal liquid-water / temperate band around 275K; extremophiles still survive wider bands
  const tempScore = Math.max(0.15, Math.exp(-Math.pow((tempK - 275) / 140, 2)));
  const gravScore = Math.max(0.2, Math.exp(-Math.pow((body.gravity - 9.2) / 10, 2)));
  let biomeBonus = 0.55;
  let speciesPool: readonly EcosystemSpecies[] = ["alien1", "alien2"];

  switch (body.biome) {
    case "emerald_biosphere":
      biomeBonus = 1.0;
      speciesPool = ["blerk", "alien1", "alien2"];
      break;
    case "oceanic":
      biomeBonus = 0.9;
      speciesPool = ["blerk", "alien1", "alien2"];
      break;
    case "arid_canyon":
      biomeBonus = 0.65;
      speciesPool = ["alien1", "alien2"];
      break;
    case "cryo_ice":
      biomeBonus = 0.58;
      speciesPool = ["blerk", "alien2"];
      break;
    case "volcanic":
      biomeBonus = 0.42;
      speciesPool = ["alien2"];
      break;
    case "ringed_giant":
      biomeBonus = 0.35;
      speciesPool = ["alien2"];
      break;
    default:
      if (body.id === "earth" || body.id === "kepler" || body.id === "stylized") {
        biomeBonus = 0.92;
        speciesPool = ["blerk", "alien1", "alien2"];
      } else if (body.id === "mars" || body.id === "mercury") {
        biomeBonus = 0.55;
        speciesPool = ["alien1", "alien2"];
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
    case "alien1":
      return { maxSpeed: 8.8, maxForce: 15.0 };
    case "alien2":
      return { maxSpeed: 4.8, maxForce: 9.0 };
  }
}

function localTangentBasis(nx: number, ny: number, nz: number) {
  const rx = Math.abs(ny) < 0.92 ? 0 : 1;
  const ry = Math.abs(ny) < 0.92 ? 1 : 0;
  const rz = 0;
  // east = normalize(cross(ref, n))
  let ex = ry * nz - rz * ny;
  let ey = rz * nx - rx * nz;
  let ez = rx * ny - ry * nx;
  const eLen = Math.hypot(ex, ey, ez) || 1;
  ex /= eLen;
  ey /= eLen;
  ez /= eLen;
  // north = cross(n, east)
  const ux = ny * ez - nz * ey;
  const uy = nz * ex - nx * ez;
  const uz = nx * ey - ny * ex;
  return { ex, ey, ez, ux, uy, uz };
}

/**
 * Stateful deterministic ecosystem controller owned by `Simulation`.
 * Produces serializable `EcosystemNpc[]` for `Snapshot.npcs`.
 */
export class EcosystemController {
  private seed: number;
  private agents: InternalNpcAgent[] = [];
  private stepCount = 0;

  constructor(seed: number) {
    this.seed = seed;
    this.reset(seed);
  }

  reset(seed: number): EcosystemNpc[] {
    this.seed = normalizeCosmosSeed(seed);
    syncCosmosSeed(this.seed);
    this.stepCount = 0;
    this.agents = [];
    const rng = createSeededRng((this.seed ^ 0x4e5043) >>> 0);

    // 1. Home planet basin ecosystem (anchored to real terrain `groundAt`, well clear of spawn outpost)
    const homeSpeciesOrder: EcosystemSpecies[] = [
      "blerk",
      "alien1",
      "alien1",
      "alien2",
      "blerk",
      "alien1",
      "alien2",
      "alien1",
      "blerk",
      "alien2",
    ];
    for (let i = 0; i < HOME_CAPACITY; i++) {
      const species = homeSpeciesOrder[i % homeSpeciesOrder.length];
      const tuning = speciesTuning(species);
      // Anchor near crystals or scenic perimeter while strictly avoiding the spawn basecamp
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
        // Keep every patrol waypoint strictly outside the spawn basecamp exclusion zone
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
      this.agents.push({
        npc: {
          id: `home_${species}_${i}`,
          species,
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
          state: species === "alien2" ? "patrol" : "wander",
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
      });
    }

    // 2. Spherical & procedural exoplanet ecosystems (anchored to exact 3D displaced crust)
    const bodies = Object.values(SOLAR_SYSTEM)
      .filter((b) => b.landable !== false && b.gravity > 0)
      .sort((a, b) => a.id.localeCompare(b.id));

    for (const body of bodies) {
      const hab = evaluatePlanetHabitability(body);
      if (hab.carryingCapacity <= 0 || hab.speciesPool.length === 0) continue;
      for (let slot = 0; slot < hab.carryingCapacity; slot++) {
        const species = hab.speciesPool[slot % hab.speciesPool.length];
        const tuning = speciesTuning(species);
        // Uniformly distributed deterministic unit vector on sphere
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
        this.agents.push({
          npc: {
            id: `${body.id}_${species}_${slot}`,
            species,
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
            state: species === "alien2" ? "patrol" : "wander",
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
  tick(dt: number, worldTime: number, players: readonly Player[]): EcosystemNpc[] {
    syncCosmosSeed(this.seed);
    const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0;
    this.stepCount++;
    const growthState = evaluateWorldGrowth(worldTime, this.seed);
    const homeActiveAgents: InternalNpcAgent[] = [];

    for (const agent of this.agents) {
      if (!agent.active && growthState.growth >= agent.unlockGrowth) {
        agent.active = true;
        agent.npc.maturity = 0.35;
      }
      if (!agent.active) continue;
      // Smooth biological maturation from emergence (0.35) to full adult (1.0)
      if (agent.npc.maturity < 1) {
        agent.npc.maturity = Math.min(1, agent.npc.maturity + safeDt / 12);
      }
      if (agent.npc.planet === null) {
        homeActiveAgents.push(agent);
      }
    }

    const homePositions = homeActiveAgents.map((a) => ({ x: a.npc.x, y: a.npc.y, z: a.npc.z }));

    for (let idx = 0; idx < homeActiveAgents.length; idx++) {
      this.stepBasinAgent(homeActiveAgents[idx], safeDt, worldTime, players, homePositions);
    }

    // Step spherical exoplanet NPCs (full rate when a player is near that planet, 1/10 rate otherwise)
    const backgroundStep = this.stepCount % 10 === 0;
    for (const agent of this.agents) {
      if (!agent.active || agent.npc.planet === null) continue;
      const body = SOLAR_SYSTEM[agent.npc.planet];
      if (!body) continue;
      const nearPlayer = players.some((p) => {
        if (p.planet === body.id) return true;
        const d = Math.hypot(
          p.x - body.position.x,
          p.y - body.position.y,
          p.z - body.position.z,
        );
        return d < body.atmosphereRadius * 3;
      });
      if (nearPlayer) {
        this.stepSphericalAgent(agent, body, safeDt, players);
      } else if (backgroundStep) {
        this.stepSphericalAgent(agent, body, Math.min(0.35, safeDt * 10), players);
      }
    }

    return this.activeNpcs();
  }

  private stepBasinAgent(
    agent: InternalNpcAgent,
    dt: number,
    worldTime: number,
    players: readonly Player[],
    peerPositions: readonly { x: number; y: number; z: number }[],
  ) {
    const npc = agent.npc;
    agent.wanderPhase += agent.wanderRate * dt;

    // Find nearest home-basin player using full 3D distance so high-altitude flying ships do not trigger ground fauna
    let nearestPlayer: Player | null = null;
    let nearestDist = Infinity;
    for (const p of players) {
      if (p.planet !== null) continue;
      const d = Math.hypot(p.x - npc.x, p.y - npc.y, p.z - npc.z);
      if (d < nearestDist) {
        nearestDist = d;
        nearestPlayer = p;
      }
    }

    let state: EcosystemBehavior = npc.state;
    let steer = { x: 0, y: 0, z: 0 };

    if (npc.species === "blerk") {
      if (nearestPlayer && nearestDist < 34) {
        state = "curious";
        // Approach politely and keep a friendly 6.5m companion orbit distance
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
          // Gentle attentive slowdown facing the explorer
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
    } else if (npc.species === "alien1") {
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
          2.6,
          5.0,
          agent.maxSpeed * 0.72,
          agent.maxForce,
        );
      }
    } else {
      // alien2: territorial ridge guardian
      if (nearestPlayer && nearestDist < 26) {
        state = "alert";
        steer = { x: -npc.vx * 4.5, y: 0, z: -npc.vz * 4.5 };
        npc.yaw = Math.atan2(nearestPlayer.x - npc.x, nearestPlayer.z - npc.z);
      } else {
        state = "patrol";
        const wp = agent.patrolPoints[agent.patrolIndex];
        if (wp) {
          if (Math.hypot(wp.x - npc.x, wp.z - npc.z) < 4) {
            agent.patrolIndex = (agent.patrolIndex + 1) % agent.patrolPoints.length;
          }
          steer = SteeringSystem.arrive(
            npc,
            { x: npc.vx, y: 0, z: npc.vz },
            wp,
            agent.maxSpeed * 0.85,
            8,
            agent.maxForce,
          );
        }
      }
    }

    // Soft leash back to ecological home territory so organisms stay distributed across the basin
    const homeDist = Math.hypot(npc.x - agent.homeX, npc.z - agent.homeZ);
    if (homeDist > 75 && state !== "flee" && state !== "curious") {
      const leash = SteeringSystem.seek(
        npc,
        { x: npc.vx, y: 0, z: npc.vz },
        { x: agent.homeX, y: npc.y, z: agent.homeZ },
        agent.maxSpeed * 0.75,
        agent.maxForce * 0.9,
      );
      steer.x += leash.x;
      steer.z += leash.z;
    }

    // Flocking separation & obstacle avoidance
    const sep = SteeringSystem.separation(npc, peerPositions, 7.5, agent.maxForce * 1.1);
    const avoid = SteeringSystem.avoidObstacles(
      npc,
      { x: npc.vx, y: 0, z: npc.vz },
      BASIN_OBSTACLES,
      11,
      agent.maxForce * 1.4,
    );
    steer.x += sep.x + avoid.x;
    steer.z += sep.z + avoid.z;

    npc.vx += steer.x * dt;
    npc.vz += steer.z * dt;
    const speed = Math.hypot(npc.vx, npc.vz);
    const limit = state === "flee" ? agent.maxSpeed * 1.15 : agent.maxSpeed;
    if (speed > limit) {
      npc.vx = (npc.vx / speed) * limit;
      npc.vz = (npc.vz / speed) * limit;
    }

    const nextX = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, npc.x + npc.vx * dt));
    const nextZ = Math.max(-BASIN_BOUND, Math.min(BASIN_BOUND, npc.z + npc.vz * dt));
    const nextY = groundAt(nextX, nextZ);

    // Keep clear of spawn basecamp pad
    const spawnDist = Math.hypot(nextX - SPAWN.x, nextZ - SPAWN.z);
    if (spawnDist >= SPAWN_EXCLUSION_RADIUS - 12 || spawnDist > Math.hypot(npc.x - SPAWN.x, npc.z - SPAWN.z)) {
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
    body: CelestialBody,
    dt: number,
    players: readonly Player[],
  ) {
    const npc = agent.npc;
    agent.wanderPhase += agent.wanderRate * dt;

    const dx = npc.x - body.position.x;
    const dy = npc.y - body.position.y;
    const dz = npc.z - body.position.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / dist;
    const ny = dy / dist;
    const nz = dz / dist;

    const basis = localTangentBasis(nx, ny, nz);

    // Nearest player on or above this celestial body
    let nearestPlayer: Player | null = null;
    let nearestDist = Infinity;
    for (const p of players) {
      const pd = Math.hypot(p.x - npc.x, p.y - npc.y, p.z - npc.z);
      if (pd < nearestDist) {
        nearestDist = pd;
        nearestPlayer = p;
      }
    }

    let state: EcosystemBehavior = npc.species === "alien2" ? "patrol" : "wander";
    let desiredX = Math.sin(agent.wanderPhase) * basis.ex + Math.cos(agent.wanderPhase) * basis.ux;
    let desiredY = Math.sin(agent.wanderPhase) * basis.ey + Math.cos(agent.wanderPhase) * basis.uy;
    let desiredZ = Math.sin(agent.wanderPhase) * basis.ez + Math.cos(agent.wanderPhase) * basis.uz;
    let targetSpeed = agent.maxSpeed * 0.65;

    if (nearestPlayer && nearestDist < 32) {
      const toPx = nearestPlayer.x - npc.x;
      const toPy = nearestPlayer.y - npc.y;
      const toPz = nearestPlayer.z - npc.z;
      const dotN = toPx * nx + toPy * ny + toPz * nz;
      const tx = toPx - nx * dotN;
      const ty = toPy - ny * dotN;
      const tz = toPz - nz * dotN;
      const tLen = Math.hypot(tx, ty, tz) || 1;

      if (npc.species === "blerk") {
        state = "curious";
        desiredX = tx / tLen;
        desiredY = ty / tLen;
        desiredZ = tz / tLen;
        targetSpeed = nearestDist > 7 ? agent.maxSpeed * 0.85 : 0;
      } else if (npc.species === "alien1" && nearestDist < 16) {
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
    }

    // Blend tangent velocity smoothly
    const blend = Math.min(1, dt * 2.4);
    let vx = npc.vx + (desiredX * targetSpeed - npc.vx) * blend;
    let vy = npc.vy + (desiredY * targetSpeed - npc.vy) * blend;
    let vz = npc.vz + (desiredZ * targetSpeed - npc.vz) * blend;

    // Remove radial component so motion remains strictly tangent to the planet
    const vRad = vx * nx + vy * ny + vz * nz;
    vx -= nx * vRad;
    vy -= ny * vRad;
    vz -= nz * vRad;

    const movedX = npc.x + vx * dt;
    const movedY = npc.y + vy * dt;
    const movedZ = npc.z + vz * dt;
    const mdx = movedX - body.position.x;
    const mdy = movedY - body.position.y;
    const mdz = movedZ - body.position.z;
    const mLen = Math.hypot(mdx, mdy, mdz) || 1;
    const nnx = mdx / mLen;
    const nny = mdy / mLen;
    const nnz = mdz / mLen;

    // Snap radially onto exact 3D displaced surface (SSOT with PR 2)
    const surfaceR = celestialSurfaceRadiusAt(body, nnx, nny, nnz);
    npc.x = body.position.x + nnx * surfaceR;
    npc.y = body.position.y + nny * surfaceR;
    npc.z = body.position.z + nnz * surfaceR;

    // Re-project velocity onto new tangent plane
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
