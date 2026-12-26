import { recallFighter } from "./fighter-recall";
import { GameEventBus } from "./event-bus";
import { GAME_CONFIG } from "./game-config";
import { nextPortalColor, type Portal, type PortalColor } from "./portals";
import {
  createAdventure,
  adventurePlayer,
  interactAdventure,
  tickShip,
  tool,
} from "./adventure";
import { type ItemId } from "./adventure-data";
import { MovementWorld } from "./physics";
import { SOLAR_SYSTEM, celestialCapture, normalizeCosmosSeed, syncCosmosSeed } from "./celestial";
import { runWorldGenPipeline, type WorldGenManifest } from "./worldgen-pipeline";
import { HOME_GLOBE_ID, HOME_PLANET_SPHERE, isOnHomeNorthCap } from "./home-planet";
import { eyePosition, playerUp, surfaceOrientation } from "./surface";
import {
  SPAWN,
  BEACON_SITES,
  CRYSTALS,
  distance,
  distance3,
  groundAt,
  atGround,
} from "./map";
import {
  DT,
  MAX_PLAYERS,
  fuelCapacity,
  idleInput,
  parseInput,
  type Input,
  type Player,
  type Snapshot,
} from "./types";
export class Simulation {
  physics = new MovementWorld();
  queues = new Map<string, Input[]>();
  latest = new Map<string, Input>();
  readonly events = new GameEventBus();
  private portalHistory: { color: PortalColor; previous?: Portal; previousColor?: PortalColor }[] = [];
  private ollieCooldowns = new Map<string, number>();
  worldManifest: WorldGenManifest;
  s: Snapshot;
  constructor(seed = Math.floor(Math.random() * 100000) + 1) {
    const cleanSeed = normalizeCosmosSeed(seed);
    this.worldManifest = runWorldGenPipeline(cleanSeed);
    this.s = {
      phase: "lobby",
      tick: 0,
      time: 0,
      seed: cleanSeed,
      host: "",
      players: [],
      beacons: BEACON_SITES.map((b, id) => ({
        ...b,
        id,
        active: false,
        progress: 0,
        activatedAt: -1,
      })),
      crystals: CRYSTALS.map((c) => ({ ...c, readyAt: 0 })),
      markers: [],
      portals: {},
      earthAt: -1,
      completedAt: -1,
      event: "星球着陆准备就绪",
      eventId: 0,
      adventure: createAdventure(),
      discoveries: [],
    };
  }
  add(id: string, name = "探索员") {
    const existing = this.player(id);
    if (existing) {
      existing.name =
        name
          .replace(/[<>\x00-\x1f]/g, "")
          .trim()
          .slice(0, 16) || existing.name;
      return existing;
    }
    if (this.s.players.length >= MAX_PLAYERS)
      throw new Error("房间已满");
    const slot = [0, 1, 2, 3].find(
      (n) => !this.s.players.some((p) => p.color === n),
    )!;
    const p: Player = {
      id,
      planet: null,
      surfaceRotation: { x: 0, y: 0, z: 0, w: 1 },
      name:
        name
          .replace(/[<>\x00-\x1f]/g, "")
          .trim()
          .slice(0, 16) || "探索员",
      color: slot,
      ...SPAWN,
      x: SPAWN.x + slot * 2,
      yaw: 0,
      pitch: 0,
      ack: 0,
      vx: 0,
      vz: 0,
      vy: 0,
      grounded: true,
      fuel: 100,
      level: 0,
      crystals: 0,
      combo: 0,
      comboUntil: 0,
      dashCooldown: 0,
      dashTime: 0,
      jumpHeld: false,
      dashHeld: false,
      jetting: false,
      landing: 0,
      landingId: 0,
      travel: 0,
      checkpoint: 0,
      respawns: 0,
      skate: false,
      trickScore: 0,
      ollieUntil: 0,
      ammo: GAME_CONFIG.weapon.rifleMagSize,
      reloadTime: 0,
      ...adventurePlayer(),
    };
    p.y = groundAt(p.x, p.z) + 0.85;
    this.s.players.push(p);
    this.physics.add(id, p);
    this.queues.set(id, []);
    if (!this.s.host) this.s.host = id;
    return p;
  }
  remove(id: string) {
    const departed = this.player(id);
    const ship = this.s.adventure.ship;
    if (departed)
      for (const k of Object.keys(departed.inventory) as ItemId[])
        ship.cargo[k] += departed.inventory[k];
    ship.seats = ship.seats.map((v) => (v === id ? "" : v));
    if (!ship.seats[0]) {
      const next = ship.seats.findIndex(Boolean);
      if (next > 0) {
        ship.seats[0] = ship.seats[next];
        ship.seats[next] = "";
        this.player(ship.seats[0])!.seat = 0;
      }
    }
    this.s.players = this.s.players.filter((p) => p.id !== id);
    this.physics.remove(id);
    this.queues.delete(id);
    this.latest.delete(id);
    this.ollieCooldowns.delete(id);
    this.s.markers = this.s.markers.filter((m) => m.owner !== id);
    if (this.s.host === id) this.s.host = this.s.players[0]?.id || "";
    if (this.s.players.length === 0) {
      this.s.phase = "lobby";
      this.s.host = "";
      this.s.portals = {};
      delete this.s.lastPortalColor;
      this.portalHistory.length = 0;
    }
  }
  player(id: string) {
    return this.s.players.find((p) => p.id === id);
  }
  emit(message: string) {
    this.s.event = message;
    this.s.eventId++;
    this.events.emit("system:notice", { message, eventId: this.s.eventId });
  }
  start(id: string) {
    if (id !== this.s.host || this.s.phase !== "lobby") return false;
    const from = this.s.phase;
    this.s.phase = "active";
    this.events.emit("phase:changed", { from, to: "active" });
    this.emit("游隼号失去动力 · 调查刻石，回收坠船废料 · Tab 查看任务");
    return true;
  }
  input(id: string, raw: unknown) {
    const i = parseInput(raw),
      p = this.player(id),
      q = this.queues.get(id);
    if (!i || !p || !q || i.seq <= (q.at(-1)?.seq ?? p.ack) || q.length >= 60)
      return;
    q.push(i);
  }
  respawn(p: Player) {
    if (p.seat >= 0) {
      this.s.adventure.ship.seats[p.seat] = "";
      p.seat = -1;
    }
    p.grapple = null;
    p.invulnerable = 4;
    const b = p.checkpoint ? this.s.beacons[p.checkpoint - 1] : SPAWN;
    Object.assign(p, {
      planet: null,
      surfaceRotation: { x: 0, y: 0, z: 0, w: 1 },
      x: b.x,
      y: groundAt(b.x, b.z + 8) + 0.85,
      z: b.z + 8,
      vx: 0,
      vy: 0,
      vz: 0,
      grounded: false,
      fuel: fuelCapacity(p.level),
      jetting: false,
    });
    p.respawns++;
    this.physics.reset(p.id, p);
    this.emit("已返回最近信标 · 背包充能完成");
  }
  action(id: string, command: unknown) {
    syncCosmosSeed(this.s.seed);
    const p = this.player(id);
    if (!p || this.s.phase === "lobby") return;
    if (command === "recall-fighter") recallFighter(this, p);
    if (command === "respawn") this.respawn(p);
    if (command === "heal" && p.inventory.medgel > 0 && p.health < 100) {
      p.inventory.medgel--;
      p.health = Math.min(100, p.health + 55);
      this.emit("修复凝胶已使用 · 护盾恢复");
    }
    if (command === "close-lore") p.lore = -1;
    if (command === "reload") {
      this.startReload(p);
    }
    if (command === "ollie") {
      const nextAllowed = this.ollieCooldowns.get(id) ?? 0;
      if (p.seat >= 0 || !p.skate || !p.grounded || this.s.time < nextAllowed) return;
      const up = playerUp(p);
      const radial = p.vx * up.x + p.vy * up.y + p.vz * up.z;
      const impulse =
        Math.max(radial + GAME_CONFIG.stunts.ollieBoostDelta, GAME_CONFIG.stunts.ollieMinSpeed) -
        radial;
      p.vx += up.x * impulse;
      p.vy += up.y * impulse;
      p.vz += up.z * impulse;
      p.grounded = false;
      p.ollieUntil = this.s.time + GAME_CONFIG.stunts.ollieAirDurationSec;
      p.trickScore = (p.trickScore || 0) + GAME_CONFIG.stunts.ollieScore;
      this.ollieCooldowns.set(id, this.s.time + GAME_CONFIG.stunts.ollieCooldownSec);
      this.emit(`${p.name} 完成了 OLLIE 360 特技 (+${GAME_CONFIG.stunts.ollieScore})`);
      this.physics.reset(p.id, p);
    }
    // Reject client-supplied trick scores: scoring must stay server-authoritative.
    if (typeof command === "string" && command.startsWith("trick:")) {
      return;
    }
    if (command === "mark") {
      const x = p.x - Math.sin(p.yaw) * 65,
        z = p.z - Math.cos(p.yaw) * 65;
      this.s.markers = this.s.markers.filter((m) => m.owner !== id);
      this.s.markers.push({
        ...atGround(x, z, 4),
        owner: id,
        until: this.s.time + 30,
      });
      this.emit(`${p.name} 标记了探索路线`);
    }
  }
  tick() {
    const s = this.s;
    s.tick++;
    if (s.phase === "lobby") return;
    syncCosmosSeed(s.seed);
    s.time += DT;
    const interactions = new Set<string>();
    const inputs = new Map<string, Input>();
    for (const p of s.players) {
      const i = this.queues.get(p.id)!.shift();
      if (i) {
        inputs.set(p.id, i);
        this.latest.set(p.id, i);
        p.ack = i.seq;
      } else inputs.set(p.id, { ...idleInput(), yaw: p.yaw, pitch: p.pitch });
    }
    tickShip(this, inputs);
    this.physics.syncDynamicEntities(s.adventure, s.time);
    for (const p of s.players) {
      const i = inputs.get(p.id)!;
      if (i.portalTransit !== undefined && i.portalTransit < (p.portalTransit ?? 0)) {
        i.yaw = p.yaw;
        i.pitch = p.pitch;
        i.placePortal = undefined;
        i.portalAction = undefined;
      }
      if (p.seat < 0) {
        const portals = (s.portals ??= {});
        const color = i.placePortal ?? (i.portalAction === "fire"
          ? nextPortalColor(portals, s.lastPortalColor) : undefined);
        if (i.portalAction === "undo") {
          const last = this.portalHistory.pop();
          if (last) {
            if (last.previous) portals[last.color] = last.previous;
            else delete portals[last.color];
            s.lastPortalColor = last.previousColor;
            p.portalFeedback = { id: (p.portalFeedback?.id ?? 0) + 1, kind: "undo" };
            this.emit("已撤回最近一次传送门放置");
          }
        } else if (color) {
          const other = color === "blue" ? portals.orange : portals.blue;
          const aiming = { ...p, yaw: i.yaw, pitch: i.pitch };
          const placement = this.physics.aimPortal(aiming, other);
          const id = (p.portalFeedback?.id ?? 0) + 1;
          if (placement) {
            this.portalHistory.push({ color, previous: portals[color], previousColor: s.lastPortalColor });
            if (this.portalHistory.length > 16) this.portalHistory.shift();
            portals[color] = placement;
            s.lastPortalColor = color;
            const eye = eyePosition(aiming);
            p.portalFeedback = {
              id, kind: "placed", color,
              origin: { x: eye.x, y: eye.y, z: eye.z },
              end: {
                x: placement.center.x + placement.normal.x * 0.06,
                y: placement.center.y + placement.normal.y * 0.06,
                z: placement.center.z + placement.normal.z * 0.06,
              },
            };
            this.emit(portals.blue && portals.orange ? "双向传送门已连通" : "传送门已放置 · 放置另一扇即可连通");
          } else {
            p.portalFeedback = { id, kind: "blocked" };
            this.emit("无法放置 · 对准足够平整、宽敞的表面");
          }
        }
        // Older loaded clients do not show portals or understand portal heading updates.
        const supportsPortals = this.latest.get(p.id)?.portalTransit !== undefined;
        this.physics.move(p, i, supportsPortals ? portals : undefined);
      }
      interactAdventure(this, p, i);
      if (p.toolCooldown > 0) p.toolCooldown = Math.max(0, p.toolCooldown - DT);
      if ((p.reloadTime ?? 0) > 0) {
        p.reloadTime = Math.max(0, (p.reloadTime ?? 0) - DT);
        if (p.reloadTime === 0) p.ammo = GAME_CONFIG.weapon.rifleMagSize;
      }
      if (i.reload) this.startReload(p);
      if (i.fire) tool(this, p);
      if (i.interact && p.seat < 0) interactions.add(p.id);
    }
    this.physics.step();
    this.physics.syncDynamicEntities(s.adventure, s.time);
    for (const p of s.players) {
      if (p.seat >= 0) continue;
      if (!p.planet) {
        if (isOnHomeNorthCap(p, 16)) {
          if (p.y < groundAt(p.x, p.z) - 12) this.respawn(p);
        } else {
          // Anywhere outside the north-polar cap/collar transitions seamlessly
          // onto spherical home-globe walking instead of teleporting back.
          const hc = HOME_PLANET_SPHERE.center;
          const hDist = Math.hypot(p.x - hc.x, p.y - hc.y, p.z - hc.z);
          if (hDist < HOME_PLANET_SPHERE.radius - 300) {
            this.respawn(p);
          } else if (hDist <= HOME_PLANET_SPHERE.atmosphereRadius + 280) {
            p.planet = HOME_GLOBE_ID;
            const q = surfaceOrientation(p);
            p.surfaceRotation = { x: q.x, y: q.y, z: q.z, w: q.w };
          }
        }
      }
      if (p.comboUntil < s.time) p.combo = 0;
      if (s.earthAt < 0 && p.z < 260) {
        s.earthAt = s.time;
        this.emit("发现 · 地球正在升起");
      }
      for (const c of s.crystals)
        if (c.readyAt <= s.time && distance3(p, c) < 4.8) {
          c.readyAt = s.time + 32;
          p.crystals++;
          p.combo = Math.min(12, p.combo + 1);
          p.comboUntil = s.time + 7;
          p.fuel = Math.min(fuelCapacity(p.level), p.fuel + 34);
          this.events.emit("crystal:collected", {
            playerId: p.id,
            total: p.crystals,
            combo: p.combo,
          });
        }
    }
    for (const b of s.beacons) {
      if (b.active || (b.id > 0 && !s.beacons[b.id - 1].active)) continue;
      const crew = s.players.filter(
        (p) =>
          interactions.has(p.id) &&
          distance(p, b) < 10 &&
          Math.abs(p.y - b.y) < 10,
      );
      if (crew.length) {
        b.progress = Math.min(1, b.progress + (DT * crew.length) / 3);
        if (b.progress >= 1) {
          b.active = true;
          b.activatedAt = s.time;
          for (const p of s.players) {
            p.level = Math.max(p.level, Math.min(2, b.id + 1));
            p.checkpoint = b.id + 1;
            p.fuel = fuelCapacity(p.level);
          }
          this.emit(`${b.name} 已点亮 · ${BEACON_SITES[b.id].upgrade}`);
          this.events.emit("beacon:activated", {
            id: b.id,
            name: b.name,
            activeCount: s.beacons.filter((item) => item.active).length,
          });
          if (b.id === 2) {
            s.completedAt = s.time;
            this.emit("星图已连接 · 修复游隼号，探索回声林地");
          }
        }
      }
    }
    s.markers = s.markers.filter((m) => m.until > s.time);
  }
  setCosmosSeed(nextSeed: number): number {
    syncCosmosSeed(this.s.seed);
    const cleanSeed = normalizeCosmosSeed(nextSeed);
    if (cleanSeed === this.s.seed) return cleanSeed;

    const proceduralIds = new Set(
      Object.values(SOLAR_SYSTEM)
        .filter((body) => body.procedural)
        .map((body) => body.id),
    );

    const ship = this.s.adventure.ship;
    const shipCapture = celestialCapture(ship);
    if (shipCapture && proceduralIds.has(shipCapture.body.id)) {
      ship.grounded = false;
      ship.vx = 0;
      ship.vy = 0;
      ship.vz = 0;
      // Relocate safely into open orbit above Kepler basin if ship was resting on a removed exoplanet
      ship.x = SPAWN.x;
      ship.y = 720;
      ship.z = SPAWN.z;
    }

    for (const p of this.s.players) {
      if (p.planet && proceduralIds.has(p.planet)) {
        if (p.seat >= 0) {
          p.planet = null;
          p.x = ship.x;
          p.y = ship.y;
          p.z = ship.z;
          p.surfaceRotation = { x: 0, y: 0, z: 0, w: 1 };
        } else {
          this.respawn(p);
        }
      }
    }

    if (this.s.portals) {
      for (const color of ["blue", "orange"] as const) {
        const portal = this.s.portals[color];
        if (portal?.planet && proceduralIds.has(portal.planet)) {
          delete this.s.portals[color];
        }
      }
    }

    this.s.seed = cleanSeed;
    this.worldManifest = runWorldGenPipeline(cleanSeed);
    this.s.discoveries = (this.s.discoveries ?? []).filter(
      (id) => !id.startsWith("exo_") && !id.startsWith("bio:exo_"),
    );
    this.events.emit("world:seed_changed", {
      seed: cleanSeed,
      planetCount: this.worldManifest.proceduralBodies,
    });
    return cleanSeed;
  }
  snapshot(): Snapshot {
    return structuredClone(this.s);
  }
  private startReload(p: Player) {
    if (p.seat >= 0) return;
    if ((p.reloadTime ?? 0) > 0) return;
    const ammo = p.ammo ?? GAME_CONFIG.weapon.rifleMagSize;
    if (ammo >= GAME_CONFIG.weapon.rifleMagSize) return;
    p.reloadTime = GAME_CONFIG.weapon.rifleReloadSec;
  }
  renamePlayerAuxiliaryState(oldId: string, newId: string) {
    if (oldId === newId) return;
    const cd = this.ollieCooldowns.get(oldId);
    if (cd !== undefined) {
      this.ollieCooldowns.delete(oldId);
      this.ollieCooldowns.set(newId, cd);
    }
  }
  dispose() {
    this.events.clear();
    this.ollieCooldowns.clear();
    this.physics.dispose();
  }
}
