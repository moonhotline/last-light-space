import { tickFighterRecall } from "./fighter-recall";
import {
  DT,
  fuelCapacity,
  idleInput,
  type Adventure,
  type AdventureShip,
  type Input,
  type Player,
  type SimulationHost,
} from "./types";
import {
  ITEMS,
  emptyInventory,
  REPAIR,
  RESOURCE_SITES,
  FIGHTER_POS,
  SPAWN_FLEET,
  SHIP_MAX_SPEED,
  OUTPOST,
  LORE,
  DESTINATION,
  type ItemId,
} from "./adventure-data";
import { groundAt, distance3, distance, HALF, clamp, isInHomeBasin, type Vec } from "./map";
import { HOME_PLANET_SPHERE, SHIP_COLLIDER_SPECS } from "./colliders";
import { HOME_GLOBE_ID, homeSphereRadiusAt, isOnHomeNorthCap } from "./home-planet";
import { POI_SCAN_RADIUS, findNearestPlanetPoi, planetDiscoveryStats } from "./planet-topology";
import { NPC_BIO_SCAN_RADIUS, findNearestScannableNpc, hitEcosystemNpc, npcCenterPoint } from "./npc-ecosystem";
import { resolveNpcGenome } from "./npc-genome";
import {
  HOME_KARMAN_ALTITUDE,
  HOME_SCALE_HEIGHT,
  HOME_SURFACE_DENSITY,
  HOME_SURFACE_GRAVITY,
  aerodynamicDragAccel,
  atmosphericDensity,
  bodyAtmosphereProfile,
  inverseSquareGravity,
} from "./astrophysics";
import { eyePosition, viewDirection, FOOT_OFFSET, surfaceOrientation } from "./surface";
import {
  SOLAR_SYSTEM,
  WARP_GATE_IDS,
  celestialCapture,
  celestialSurfaceRadiusAt,
  geodesicArcDistance,
  projectToSphere,
  syncCosmosSeed,
  type SpaceshipKind,
} from "./celestial";
import { celestialFlightFrame } from "./celestial-flight";
import { Vector3 } from "three";
export function createAdventure(): Adventure {
  return {
    lore: [],
    completeAt: -1,
    nodes: RESOURCE_SITES.map((n, id) => ({ ...n, id, readyAt: 0, hitId: 0 })),
    ship: {
      ...FIGHTER_POS,
      kind: "light_fighter",
      yaw: 0,
      yawVelocity: 0,
      pitch: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      bank: 0,
      repaired: false,
      progress: 0,
      cargo: emptyInventory(),
      seats: ["", "", "", ""],
      grounded: true,
      thrust: 0,
      throttle: 0.08,
      boostPulse: 0,
      flightTime: 0,
      arrived: false,
      boosting: false,
      braking: false,
      collisionId: 0,
      collisionIntensity: 0,
    },
  };
}
export function adventurePlayer() {
  return {
    grapple: null,
    grappleHeld: false,
    grappleId: 0,
    inventory: { ...emptyInventory(), medgel: 2 },
    health: 100,
    damageId: 0,
    toolCooldown: 0,
    shotId: 0,
    shotEnd: { x: 0, y: 0, z: 0 },
    hitKind: "",
    interactHeld: false,
    lore: -1,
    seat: -1,
    invulnerable: 0,
  };
}
const eye = (p: Player): Vec => eyePosition(p);
const towards = (p: Player, target: Vec) => {
  const e = eye(p),
    x = target.x - e.x,
    y = target.y - e.y,
    z = target.z - e.z,
    d = Math.hypot(x, y, z);
  const aim = viewDirection(p);
  return (
    d < 1 ||
    (x * aim.x + y * aim.y + z * aim.z) /
      d >
      0.965
  );
};
export function tool(sim: SimulationHost, p: Player) {
  if (p.seat >= 0 || p.toolCooldown > 0) return;
  p.toolCooldown = 0.28;
  p.shotId++;
  p.hitKind = "";
  const a = sim.s.adventure,
    e = eye(p);
  const wall = sim.physics.aim(p, 65, 0.02);
  p.shotOrigin = { x: e.x, y: e.y, z: e.z };
  p.shotImpact = wall !== null;
  const direction = viewDirection(p);
  p.shotEnd = wall || {
    x: e.x + direction.x * 65,
    y: e.y + direction.y * 65,
    z: e.z + direction.z * 65,
  };
  const targets = [
    ...(sim.s.npcs ?? [])
      .filter((npc) => {
        if (
          (npc.hp ?? 1) <= 0 ||
          npc.state === "dead" ||
          (npc.planet ?? null) !== (p.planet ?? null)
        ) {
          return false;
        }
        const center = npcCenterPoint(npc, 1.1);
        return distance3(e, center) < 65 && towards(p, center);
      })
      .map((npc) => ({
        type: "npc" as const,
        target: npcCenterPoint(npc, 1.1),
        npc,
      })),
    ...a.nodes
      .filter(
        (n) => n.readyAt <= sim.s.time && distance3(e, n) < 11 && towards(p, n),
      )
      .map((n) => ({ type: "node" as const, target: n, node: n })),
  ].sort((x, y) => distance3(e, x.target) - distance3(e, y.target));
  const hit = targets.find((t) => sim.physics.visible(e, t.target));
  if (!hit) return;
  p.shotImpact = true;
  p.shotEnd = { x: hit.target.x, y: hit.target.y, z: hit.target.z };
  if (hit.type === "npc") {
    hitEcosystemNpc(sim, p, hit.npc, 25);
  } else {
    const n = a.nodes[hit.node.id];
    n.hp--;
    n.hitId++;
    p.hitKind = "mine";
    if (n.hp <= 0) {
      if (p.inventory[n.item] + n.amount > 99) {
        n.hp = 1;
        sim.emit("物品堆叠已满 · 将材料送回飞船");
        return;
      }
      p.inventory[n.item] += n.amount;
      n.readyAt = sim.s.time + (n.item === "core" ? 1e9 : 90);
      n.hp = RESOURCE_SITES[n.id].hp;
      p.hitKind = "collect";
      sim.emit(`${ITEMS[n.item].name} +${n.amount} · Tab 查看物品栏`);
    }
  }
}
type BoardingPlayer = Vec & { planet?: string | null };
type BoardingShip = Vec & Partial<Pick<AdventureShip, "kind" | "seats">>;

function boardingDistance(p: BoardingPlayer, ship: Vec): number {
  const capture = celestialCapture(ship);
  if (capture && capture.altitude < 60) {
    const body = capture.body;
    const playerAltitude = Math.hypot(p.x - body.position.x, p.y - body.position.y, p.z - body.position.z) - body.radius;
    if (playerAltitude < 60) {
      const { arcDistance, heightDiff } = geodesicArcDistance(p, ship, body);
      return arcDistance + Math.max(0, heightDiff - 12);
    }
  }

  if (p.planet === HOME_GLOBE_ID) {
    return distance3(p, ship);
  }
  return distance3(p, { ...ship, y: ship.y + 1 });
}

function boardingCandidates(p: BoardingPlayer, ship: BoardingShip) {
  const kind = ship.kind ?? "light_fighter";
  const candidates = [{
    ...SPAWN_FLEET[kind], position: ship, active: true,
    distance: boardingDistance(p, ship),
  }];
  // One shared crew controls one active vessel. Other pads are available only
  // when it is empty; the active vessel's old pad must never duplicate it.
  if (!ship.seats?.some(Boolean) && !p.planet) {
    for (const spawn of Object.values(SPAWN_FLEET)) {
      if (spawn.kind === kind) continue;
      candidates.push({
        ...spawn, active: false, distance: boardingDistance(p, spawn.position),
      });
    }
  }
  return candidates.sort((a, b) => a.distance - b.distance);
}

export function shipBoardingDistance(p: BoardingPlayer, ship: BoardingShip): number {
  return boardingCandidates(p, ship)[0].distance;
}

export function shipBoardingTarget(p: BoardingPlayer, ship: BoardingShip) {
  return boardingCandidates(p, ship).find((target) => target.distance < target.boardingRadius) ?? null;
}

export function interactAdventure(sim: SimulationHost, p: Player, i: Input) {
  const a = sim.s.adventure,
    ship = a.ship;
  const pressed = i.interact && !p.interactHeld;
  p.interactHeld = i.interact;
  if (p.seat >= 0) {
    if (pressed) {
      if (!ship.grounded || Math.hypot(ship.vx, ship.vy, ship.vz) > 3) {
        sim.emit("先降落并刹停，再按 E 离舱");
        return;
      }
      const frame = celestialFlightFrame(ship, ship.yaw);
      if (frame.capture) {
        const body = frame.capture.body;
        ship.seats[p.seat] = "";
        p.seat = -1;
        const exitOffset = Math.max(6, SHIP_COLLIDER_SPECS[ship.kind ?? "light_fighter"].halfWidth + 2.2);
        const exitRaw = new Vector3(ship.x, ship.y, ship.z).addScaledVector(frame.right, exitOffset);
        const exit = projectToSphere(exitRaw, body, FOOT_OFFSET);
        Object.assign(p, {
          x: exit.x,
          y: exit.y,
          z: exit.z,
          planet: body.id,
          vx: 0,
          vy: 0,
          vz: 0,
          grounded: true,
        });
        const q = surfaceOrientation(p);
        p.surfaceRotation = { x: q.x, y: q.y, z: q.z, w: q.w };
        sim.physics.reset(p.id, p);
        sim.emit(`已离舱 · ${body.name}地表已捕获`);
        return;
      }
      ship.seats[p.seat] = "";
      p.seat = -1;
      if (!isOnHomeNorthCap(ship, 16)) {
        // Landed anywhere outside the north-polar cap/collar on the 3D home planet globe:
        // disembark cleanly onto the curved surface (never drops underground or teleports back)
        const hc = HOME_PLANET_SPHERE.center;
        const shipUp = new Vector3(ship.x - hc.x, ship.y - hc.y, ship.z - hc.z).normalize();
        const refAxis = Math.abs(shipUp.y) < 0.92 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
        const tangentRight = new Vector3().crossVectors(refAxis, shipUp).normalize();
        const exitOffset = Math.max(7, SHIP_COLLIDER_SPECS[ship.kind ?? "light_fighter"].halfWidth + 2.4);
        const exitRaw = new Vector3(ship.x, ship.y, ship.z).addScaledVector(tangentRight, exitOffset);
        const exitNorm = exitRaw.clone().sub(new Vector3(hc.x, hc.y, hc.z)).normalize();
        const surfaceR = homeSphereRadiusAt(exitNorm.x, exitNorm.y, exitNorm.z) + FOOT_OFFSET;
        Object.assign(p, {
          x: hc.x + exitNorm.x * surfaceR,
          y: hc.y + exitNorm.y * surfaceR,
          z: hc.z + exitNorm.z * surfaceR,
          planet: HOME_GLOBE_ID,
          vx: 0,
          vy: 0,
          vz: 0,
          grounded: true,
        });
        const q = surfaceOrientation(p);
        p.surfaceRotation = { x: q.x, y: q.y, z: q.z, w: q.w };
        sim.physics.reset(p.id, p);
        sim.emit("已离舱 · 母星地表探索中");
        return;
      }
      // Choose a clear side/contour exit outside the hull collider, validating height and line of sight.
      const exitDist = Math.max(9, SPAWN_FLEET[ship.kind ?? "light_fighter"].halfWidth + 2.6);
      const maxHeightDelta = isInHomeBasin(ship) ? 5 : 14;
      const exitAngles = [0, Math.PI, Math.PI / 2, -Math.PI / 2];
      const exit = exitAngles
        .map((offset) => ({
          x: ship.x + Math.cos(ship.yaw + offset) * exitDist,
          z: ship.z - Math.sin(ship.yaw + offset) * exitDist,
        }))
        .find(
          (v) =>
            Math.abs(groundAt(v.x, v.z) - ship.y) < maxHeightDelta &&
            sim.physics.visible(
              { x: ship.x, y: ship.y + 3, z: ship.z },
              { ...v, y: groundAt(v.x, v.z) + 1.5 },
            ),
        );
      if (!exit) {
        p.seat = ship.seats.findIndex((v) => !v);
        ship.seats[p.seat] = p.id;
        sim.emit("出口被挡住 · 请换一个平坦位置降落");
        return;
      }
      Object.assign(p, {
        ...exit,
        y: groundAt(exit.x, exit.z) + 0.85,
        planet: null,
        surfaceRotation: { x: 0, y: 0, z: 0, w: 1 },
        vx: 0,
        vy: 0,
        vz: 0,
        grounded: true,
      });
      sim.physics.reset(p.id, p);
      sim.emit("已离舱 · 飞船在此等待");
    }
    return;
  }
  const boarding = shipBoardingTarget(p, ship);
  if (boarding && i.interact) {
    if (ship.recall) return;
    const canContribute = (Object.keys(REPAIR) as ItemId[]).some(
      (k) => (p.inventory[k] || 0) > 0 && ship.cargo[k] < REPAIR[k]!,
    );
    const allMaterialsGathered = (Object.keys(REPAIR) as ItemId[]).every(
      (k) => ship.cargo[k] >= REPAIR[k]!,
    );
    const inRepairFlow = !ship.repaired && boarding.active && boarding.kind === "light_fighter" && (canContribute || allMaterialsGathered);
    if (inRepairFlow) {
      for (const key of Object.keys(REPAIR) as ItemId[]) {
        const transfer = Math.min(
          p.inventory[key],
          Math.max(0, REPAIR[key]! - ship.cargo[key]),
        );
        p.inventory[key] -= transfer;
        ship.cargo[key] += transfer;
      }
      const ready = (Object.keys(REPAIR) as ItemId[]).every(
        (k) => ship.cargo[k] >= REPAIR[k]!,
      );
      if (ready) {
        ship.progress = Math.min(1, ship.progress + DT / 4);
        if (ship.progress >= 1) {
          ship.repaired = true;
          sim.emit("轻型战机重新点火 · 松开 E，再按 E 登船");
        }
      } else if (pressed) sim.emit("材料已存入飞船 · Tab 查看剩余修复需求");
    } else if (pressed && (!boarding.active || ((ship.grounded || (p.planet && celestialCapture(ship)?.body.id === p.planet)) && Math.hypot(ship.vx, ship.vy, ship.vz) < 3))) {
      const seat = ship.seats.findIndex((v) => !v);
      if (seat >= 0) {
        if (!boarding.active) {
          Object.assign(ship, boarding.position, {
            yaw: boarding.yaw, yawVelocity: 0, bank: 0,
            flightRotation: undefined,
            vx: 0, vy: 0, vz: 0, grounded: true,
            thrust: 0, flightTime: 0, arrived: false,
          });
        }
        ship.kind = boarding.kind;
        p.seat = seat;
        ship.seats[seat] = p.id;
        p.grapple = null;
        p.planet = null;
        // Direct boarding ready for flight ignition
        ship.repaired = true;
        ship.progress = 1;
        sim.emit(
          seat === 0
            ? `${boarding.name}已点火 · WASD 推进 / 空格升空 / X 刹停下降 / Shift 加力`
            : "乘客就位 · E 在着陆后离舱",
        );
      }
    }
    return;
  }
  if (!pressed) return;
  const clue = LORE.find(
    (l) =>
      distance3(p, l) < 8 &&
      sim.physics.visible(eye(p), { ...l, y: l.y + 1.5 }),
  );
  if (clue) {
    p.lore = clue.id;
    if (!a.lore.includes(clue.id)) {
      a.lore.push(clue.id);
      if (clue.id === 1) {
        p.inventory.circuit++;
        for (const member of sim.s.players) {
          member.level = Math.max(member.level, 1);
          member.fuel = fuelCapacity(member.level);
        }
      }
      sim.emit(`${clue.title} · ${clue.short}`);
    }
    return;
  }

  // Prioritize unscanned POI -> unscanned Bio-NPC -> already-scanned POI/Bio fallback
  // so an already-scanned POI never shadows bio-scanning a nearby herd organism.
  const discoveries = (sim.s.discoveries ??= []);
  const poiHit = findNearestPlanetPoi(p, p.planet, sim.s.seed, POI_SCAN_RADIUS);
  const poiNew = Boolean(poiHit && !discoveries.includes(poiHit.poi.id));
  if (poiHit && poiNew) {
    discoveries.push(poiHit.poi.id);
    p.fuel = Math.min(fuelCapacity(p.level), p.fuel + 20);
    const stats = planetDiscoveryStats(p.planet, sim.s.seed, discoveries);
    sim.emit(`已扫描 ${poiHit.poi.name} · ${poiHit.poi.summary} (${stats.found}/${stats.total})`);
    return;
  }

  const bioHit = findNearestScannableNpc(p, sim.s.npcs, NPC_BIO_SCAN_RADIUS);
  const bioGenome = bioHit ? resolveNpcGenome(bioHit.npc, sim.s.seed) : null;
  const bioKey = bioGenome ? `bio:${bioGenome.taxonId}` : "";
  const bioNew = Boolean(bioGenome && !discoveries.includes(bioKey));
  if (bioGenome && bioNew) {
    discoveries.push(bioKey);
    p.fuel = Math.min(fuelCapacity(p.level), p.fuel + 15);
    sim.emit(`已收录物种 ${bioGenome.speciesName} · ${bioGenome.dietLabel} · ${bioGenome.adaptationNote}`);
    return;
  }

  if (poiHit) {
    const stats = planetDiscoveryStats(p.planet, sim.s.seed, discoveries);
    sim.emit(`已收录 ${poiHit.poi.name} (${stats.found}/${stats.total})`);
    return;
  }
  if (bioGenome) {
    sim.emit(`已收录物种 ${bioGenome.speciesName} · ${bioGenome.adaptationNote}`);
  }
}
interface FlightTuning {
  turnRate: number;
  turnResponse: number;
  maxBank: number;
  rollResponse: number;
  maxPitch: number;
  pitchResponse: number;
  lateralAssist: number;
  acceleration: number;
  drag: number;
  boostDrag: number;
  surfaceSpeed: number;
  surfaceBoost: number;
  cruiseSpeed: number;
  cruiseBoost: number;
  climbForce: number;
}

const FLIGHT_TUNING: Record<SpaceshipKind, FlightTuning> = {
  light_fighter: {
    turnRate: 1.8, turnResponse: 12, maxBank: 0.52, rollResponse: 12,
    maxPitch: 0.36, pitchResponse: 8.5, lateralAssist: 1.65,
    acceleration: 48, drag: 0.28, boostDrag: 0.16, surfaceSpeed: 98, surfaceBoost: SHIP_MAX_SPEED,
    cruiseSpeed: 285, cruiseBoost: SHIP_MAX_SPEED, climbForce: 150,
  },
  intergalactic: {
    turnRate: 0.8, turnResponse: 4, maxBank: 0.4, rollResponse: 5,
    maxPitch: 0.22, pitchResponse: 4.5, lateralAssist: 0.85,
    acceleration: 25, drag: 0.11, boostDrag: 0.11, surfaceSpeed: 66, surfaceBoost: SHIP_MAX_SPEED,
    cruiseSpeed: 265, cruiseBoost: SHIP_MAX_SPEED, climbForce: 112.5,
  },
};

function tickWarpGates(sim: SimulationHost, previous: Vec, inputs: Map<string, Input>) {
  const ship = sim.s.adventure.ship;
  if (!ship.repaired || ship.grounded || !sim.player(ship.seats[0]) ||
      (ship.warpUntil ?? 0) > sim.s.time) return;
  const previousWarp = ship.warpUntil ?? 0;
  for (const [index, id] of WARP_GATE_IDS.entries()) {
    const source = SOLAR_SYSTEM[id];
    const target = SOLAR_SYSTEM[WARP_GATE_IDS[(index + 1) % WARP_GATE_IDS.length]];
    const normal = new Vector3().subVectors(source.landingSite, source.position).normalize();
    const before = new Vector3().subVectors(previous, source.position);
    const after = new Vector3().subVectors(ship, source.position);
    const fromPlane = before.dot(normal), toPlane = after.dot(normal);
    // Swept plane crossing avoids tunnelling and excludes flying beside the frame.
    if (fromPlane === toPlane || fromPlane * toPlane > 0) continue;
    const crossing = before.lerp(after, fromPlane / (fromPlane - toPlane));
    const aperture = source.radius * 0.81 - SPAWN_FLEET[ship.kind ?? "light_fighter"].halfWidth;
    if (crossing.length() > aperture) continue;
    const exitNormal = new Vector3().subVectors(target.landingSite, target.position).normalize();
    const entryDirection = normal.clone().multiplyScalar(fromPlane >= 0 ? -1 : 1);
    const turn = Math.atan2(exitNormal.x, exitNormal.z) - Math.atan2(entryDirection.x, entryDirection.z);
    const velocity = new Vector3(ship.vx, ship.vy, ship.vz).applyAxisAngle(new Vector3(0, 1, 0), turn);
    Object.assign(ship, target.landingSite, {
      vx: velocity.x, vy: velocity.y, vz: velocity.z, yaw: ship.yaw + turn,
      yawVelocity: 0, grounded: false, warpUntil: sim.s.time + 3,
    });
    for (const player of sim.s.players) {
      if (player.seat < 0) continue;
      const input = inputs.get(player.id);
      player.yaw = (input && (input.warpUntil ?? 0) === previousWarp ? input.yaw : player.yaw) + turn;
      if (input) {
        input.yaw = player.yaw;
        input.warpUntil = ship.warpUntil;
      }
      sim.queues.get(player.id)?.splice(0);
    }
    sim.emit(`星门跃迁 · ${source.name} → ${target.name}`);
    return;
  }
}

export function tickShip(sim: SimulationHost, inputs: Map<string, Input>) {
  syncCosmosSeed(sim.s.seed);
  if (tickFighterRecall(sim)) return;
  const s = sim.s.adventure.ship;
  const previous = { x: s.x, y: s.y, z: s.z };
  const pilot = sim.player(s.seats[0]);
  const rawInput = pilot ? inputs.get(pilot.id) || idleInput() : idleInput();
  // In-flight packets from before a warp must never turn the ship back around.
  const i = (rawInput.warpUntil ?? 0) === (s.warpUntil ?? 0)
    ? rawInput : { ...rawInput, yaw: s.yaw };
  if (s.repaired) {
    const kind = s.kind ?? "light_fighter";
    const tuning = FLIGHT_TUNING[kind];
    const inDeepSpace = !isInHomeBasin(s);
    const wasBoosting = Boolean(s.boosting);
    const boosting = !!pilot && i.sprint && !i.brake;
    const turn = pilot
      ? Math.atan2(Math.sin(i.yaw - s.yaw), Math.cos(i.yaw - s.yaw))
      : 0;
    const targetYawVelocity = clamp(turn * 4, -tuning.turnRate, tuning.turnRate);
    const yawVelocity = (s.yawVelocity ?? 0) +
      (targetYawVelocity - (s.yawVelocity ?? 0)) * (1 - Math.exp(-tuning.turnResponse * DT));
    const yawStep = clamp(yawVelocity * DT, -Math.abs(turn), Math.abs(turn));
    s.yaw += yawStep;
    s.yawVelocity = yawStep / DT;
    const targetBank = clamp(
      -s.yawVelocity / tuning.turnRate * tuning.maxBank - i.side * 0.08,
      -tuning.maxBank, tuning.maxBank,
    );
    s.bank += (targetBank - s.bank) * (1 - Math.exp(-tuning.rollResponse * DT));
    const damping = i.brake || !pilot ? 3.5 : (boosting ? tuning.boostDrag : tuning.drag);
    const drag = Math.exp(-damping * DT);
    const frame = celestialFlightFrame(s, s.yaw);
    s.flightRotation = { x: frame.surfaceRotation.x, y: frame.surfaceRotation.y,
      z: frame.surfaceRotation.z, w: frame.surfaceRotation.w };
    const velocity = new Vector3(s.vx, s.vy, s.vz);
    const radialSpeed = velocity.dot(frame.up);
    const tangent = velocity.clone().addScaledVector(frame.up, -radialSpeed);
    const previousSpeed = tangent.length();
    const isClimbing = (i.jump || i.jet) && !!pilot;

    // Three-axis pitch attitude coupled to climb, dive/brake, boost lift, and subtle mouse pitch trim
    const mousePitchTrim = pilot && !s.grounded ? clamp(i.pitch, -0.65, 0.65) * 0.24 : 0;
    const targetPitch = s.grounded
      ? 0
      : clamp(
          (isClimbing ? tuning.maxPitch * 0.62 : 0) -
            (i.brake ? tuning.maxPitch * 0.48 : 0) +
            (boosting ? 0.055 : 0) +
            clamp(radialSpeed / 130, -0.25, 0.25) * 0.42 +
            mousePitchTrim,
          -tuning.maxPitch,
          tuning.maxPitch,
        );
    s.pitch = (s.pitch ?? 0) + (targetPitch - (s.pitch ?? 0)) * (1 - Math.exp(-tuning.pitchResponse * DT));

    // Afterburner ignition transient pulse & smooth throttle staging
    if (boosting && !wasBoosting && !s.grounded) {
      s.boostPulse = 1.0;
    } else {
      s.boostPulse = (s.boostPulse ?? 0) * Math.exp(-5.2 * DT);
      if (s.boostPulse < 0.005) s.boostPulse = 0;
    }
    const targetThrottle = s.grounded
      ? (isClimbing ? 0.65 : 0.08)
      : i.brake
        ? 0.16
        : boosting
          ? 1.4
          : Math.max(0.28, Math.min(1.0, Math.abs(i.forward) * 0.85 + Math.abs(i.side) * 0.35 + (isClimbing ? 0.45 : 0)));
    s.throttle = (s.throttle ?? 0.08) + (targetThrottle - (s.throttle ?? 0.08)) * (1 - Math.exp(-7.5 * DT));

    // Shift ignites forward afterburners even without W. Braking takes priority.
    const boostMultiplier = kind === "intergalactic" ? 4 : 2.5;
    const forward = boosting ? Math.max(0, i.forward) + boostMultiplier - 1 : i.forward;
    const pulseFactor = 1 + (s.boostPulse ?? 0) * 0.22;
    const acceleration = tuning.acceleration * (boosting ? 1.5 * pulseFactor : 1);

    // Flight Assist: energy-conserving turn-carving redirects lateral drift into heading during powered turns,
    // while pure coasting preserves full inertial momentum.
    tangent.multiplyScalar(drag);
    if (pilot && Math.abs(forward) > 0.05 && Math.abs(i.side) < 0.05 && !i.brake) {
      const lateralSpeed = tangent.dot(frame.right);
      if (Math.abs(lateralSpeed) > 0.01) {
        const preLen = tangent.length();
        const carve = 1 - Math.exp(-tuning.lateralAssist * DT);
        tangent.addScaledVector(frame.right, -lateralSpeed * carve);
        const postLen = tangent.length();
        if (postLen > 0.001) tangent.multiplyScalar(preLen / postLen);
      }
    }
    tangent
      .addScaledVector(frame.right, i.side * acceleration * DT)
      .addScaledVector(frame.forward, forward * acceleration * DT);

    const climbForce = isClimbing ? tuning.climbForce : 0;
    const vyDamping = i.brake ? 1.5 : (isClimbing ? 0.9 : 1.8);
    // X brakes lateral travel while actively descending; the floor resolves contact.
    const descentForce = i.brake ? (inDeepSpace ? 170 : 85) : 0;
    // Newton's inverse-square gravity g(r) = g0 * (R / r)^2 with smooth atmospheric drag
    let gravity = 3;
    let atmoDrag = 0;
    let radialHomeNormal: Vector3 | null = null;
    if (frame.capture) {
      const capBody = frame.capture.body;
      const capR = capBody.radius + Math.max(0, frame.capture.altitude);
      gravity = inverseSquareGravity(capBody.gravity, capBody.radius, capR) * frame.capture.weight;
      const profile = bodyAtmosphereProfile(capBody);
      const rho = atmosphericDensity(
        frame.capture.altitude,
        profile.surfaceDensity,
        profile.scaleHeight,
        profile.karmanAltitude,
      );
      atmoDrag = aerodynamicDragAccel(previousSpeed, rho, 0.00012);
    } else {
      const hdx = s.x - HOME_PLANET_SPHERE.center.x;
      const hdy = s.y - HOME_PLANET_SPHERE.center.y;
      const hdz = s.z - HOME_PLANET_SPHERE.center.z;
      const homeDist = Math.hypot(hdx, hdy, hdz) || HOME_PLANET_SPHERE.radius;
      const hnx = hdx / homeDist;
      const hny = hdy / homeDist;
      const hnz = hdz / homeDist;
      const homeAlt = Math.max(0, homeDist - homeSphereRadiusAt(hnx, hny, hnz));
      const homeG = inverseSquareGravity(HOME_SURFACE_GRAVITY, HOME_PLANET_SPHERE.radius, homeDist);
      // Scale smoothly so basin hover feel remains light while orbital gravity decays naturally
      gravity = Math.min(3.4, homeG * 0.45);
      if (frame.homeCapture || !isInHomeBasin(s)) {
        radialHomeNormal = new Vector3(hnx, hny, hnz);
      }
      const rho = atmosphericDensity(
        homeAlt,
        HOME_SURFACE_DENSITY,
        HOME_SCALE_HEIGHT,
        HOME_KARMAN_ALTITUDE,
      );
      atmoDrag = aerodynamicDragAccel(previousSpeed, rho, 0.00009);
    }
    // Aerodynamic drag naturally decelerates unboosted / reentry craft in dense atmosphere;
    // active afterburner thrust overcomes atmospheric drag so top speed remains attainable.
    if (atmoDrag > 0 && !boosting && tangent.lengthSq() > 1) {
      const speedBeforeDrag = tangent.length();
      const dragDelta = Math.min(speedBeforeDrag * 0.15, atmoDrag * DT);
      tangent.multiplyScalar((speedBeforeDrag - dragDelta) / speedBeforeDrag);
    }
    let radial = radialSpeed * Math.exp(-vyDamping * DT) +
      (climbForce - descentForce - (frame.capture || radialHomeNormal ? 0 : gravity)) * DT;

    // Gentle low-altitude ground-effect cushion when settling without forced brake dive
    if (!inDeepSpace && !frame.capture && !radialHomeNormal && !isClimbing && !i.brake && radial < -5) {
      const groundAlt = s.y - groundAt(s.x, s.z);
      if (groundAlt > 0.2 && groundAlt < 16) {
        radial *= Math.exp(-2.8 * (1 - groundAlt / 16) * DT);
      }
    }

    const speed = tangent.length();
    const speedLimit = inDeepSpace
      ? (boosting ? tuning.cruiseBoost : tuning.cruiseSpeed)
      : (boosting ? tuning.surfaceBoost : tuning.surfaceSpeed);
    // Releasing boost lets momentum bleed away instead of snapping to cruise speed.
    const maxSpeed = Math.max(speedLimit, previousSpeed * drag);
    if (speed > maxSpeed) tangent.multiplyScalar(maxSpeed / speed);
    const maxVy = inDeepSpace || (s.thrust || 0) > 0.8 || isClimbing ? 160 : 65;
    radial = clamp(radial, -maxVy, maxVy);
    velocity.copy(tangent).addScaledVector(frame.up, radial);
    if (frame.capture) {
      velocity.addScaledVector(new Vector3().copy(frame.capture.normal), -gravity * DT);
    } else if (radialHomeNormal) {
      velocity.addScaledVector(radialHomeNormal, -gravity * DT);
    }
    // Cap the complete velocity after climb and gravity, including diagonal boost.
    if (velocity.lengthSq() > SHIP_MAX_SPEED * SHIP_MAX_SPEED) {
      velocity.setLength(SHIP_MAX_SPEED);
    }
    s.vx = velocity.x;
    s.vy = velocity.y;
    s.vz = velocity.z;
    const proposed = sim.physics.shipMotion(
      s,
      { x: s.vx * DT, y: s.vy * DT, z: s.vz * DT },
      { kind, yaw: s.yaw, pitch: s.pitch ?? 0, bank: s.bank, flightRotation: s.flightRotation },
    );
    if (proposed.collided && proposed.normal) {
      const n = proposed.normal;
      const vn = s.vx * n.x + s.vy * n.y + s.vz * n.z;
      if (vn < 0) {
        const impactSpeed = -vn;
        const landingSurface = n.y > 0.65;
        const restitution = landingSurface ? 0 : (proposed.frontalCollision ? 0.18 : 0.08);
        s.vx -= (1 + restitution) * vn * n.x;
        s.vy -= (1 + restitution) * vn * n.y;
        s.vz -= (1 + restitution) * vn * n.z;
        if (impactSpeed > 6 && !landingSurface) {
          s.collisionId = (s.collisionId ?? 0) + 1;
          s.collisionIntensity = clamp(impactSpeed / 85, 0.15, 1);
        }
      }
    }
    if (proposed.frontalCollision) {
      const collisionDrag = Math.exp(-12 * DT);
      s.vx *= collisionDrag;
      s.vz *= collisionDrag;
    }
    const capture = celestialCapture(proposed);
    if (capture) {
      const body = capture.body;
      const norm = capture.normal;
      const surfaceR = celestialSurfaceRadiusAt(body, norm.x, norm.y, norm.z);
      const distance = capture.altitude + surfaceR;
      const surfaceFloor = surfaceR + 0.2;
      if (distance <= surfaceFloor) {
        s.grounded = true;
        s.x = body.position.x + norm.x * surfaceFloor;
        s.y = body.position.y + norm.y * surfaceFloor;
        s.z = body.position.z + norm.z * surfaceFloor;
        const radialV = s.vx * norm.x + s.vy * norm.y + s.vz * norm.z;
        if (radialV < 0) {
          s.vx -= norm.x * radialV;
          s.vy -= norm.y * radialV;
          s.vz -= norm.z * radialV;
        }
      } else {
        s.x = proposed.x;
        s.y = proposed.y;
        s.z = proposed.z;
        s.grounded = false;
      }
    } else if (!isInHomeBasin(proposed)) {
      // Beyond the basin the stitched cap triangles decide the floor. Farther
      // around the planet, continue resolving landings against the spherical shell.
      const northCap = isOnHomeNorthCap(proposed, 0);
      const capHeight = northCap ? sim.physics.homeSurfaceHeight(proposed.x, proposed.z) : null;
      if (capHeight !== null && proposed.y <= capHeight + 0.2) {
        s.x = proposed.x;
        s.y = capHeight + 0.2;
        s.z = proposed.z;
        s.grounded = true;
        if (s.vy < 0) s.vy = 0;
      } else {
      // Deep space / interplanetary navigation + 3D displaced spherical crust of the home planet
      const hx = proposed.x - HOME_PLANET_SPHERE.center.x;
      const hy = proposed.y - HOME_PLANET_SPHERE.center.y;
      const hz = proposed.z - HOME_PLANET_SPHERE.center.z;
      const hDist = Math.hypot(hx, hy, hz) || 1;
      const nx = hx / hDist, ny = hy / hDist, nz = hz / hDist;
      const homeFloor = homeSphereRadiusAt(nx, ny, nz) + 2.0;
      if (hDist <= homeFloor + 0.05) {
        s.x = HOME_PLANET_SPHERE.center.x + nx * homeFloor;
        s.y = HOME_PLANET_SPHERE.center.y + ny * homeFloor;
        s.z = HOME_PLANET_SPHERE.center.z + nz * homeFloor;
        const vn = s.vx * nx + s.vy * ny + s.vz * nz;
        if (vn < 0) {
          s.vx -= nx * vn;
          s.vy -= ny * vn;
          s.vz -= nz * vn;
        }
        s.grounded = true;
      } else {
        s.x = proposed.x;
        s.y = proposed.y;
        s.z = proposed.z;
        s.grounded = false;
      }
      }
    } else {
      // Kepler local basin
      s.x = clamp(proposed.x, -HALF + 20, HALF - 20);
      s.z = clamp(proposed.z, -HALF + 20, HALF - 20);
      const floor = Math.max(
        ...[-4, 0, 4].flatMap((x) =>
          [-5, 0, 5].map((z) => groundAt(s.x + x, s.z + z)),
        ),
      );
      s.y = clamp(proposed.y, floor, 650);
      const landedOnStructure = Boolean(proposed.collided && proposed.normal && proposed.normal.y > 0.65 && s.vy <= 0.5);
      s.grounded = s.y <= floor + 0.15 || landedOnStructure;
      if (s.grounded && (s.vy < 0 || landedOnStructure)) s.vy = 0;
    }
    s.thrust =
      Math.abs(forward) + Math.abs(i.side) + (isClimbing ? 1.5 : 0);
    s.boosting = boosting && !s.grounded;
    s.braking = !!pilot && Boolean(i.brake);
    if (!s.grounded && pilot) s.flightTime += DT;
    if (
      !s.arrived &&
      pilot &&
      s.flightTime > 3 &&
      distance(s, DESTINATION) < 65 &&
      s.grounded
    ) {
      s.arrived = true;
      sim.s.adventure.completeAt = sim.s.time;
      sim.s.completedAt = sim.s.time;
      sim.s.phase = "won";
      sim.emit("抵达回声林地 · 在不该有生命的地方，树木仍在呼吸");
    }
  }
  tickWarpGates(sim, previous, inputs);
  const passengerFrame = celestialFlightFrame(s, s.yaw);
  s.flightRotation = { x: passengerFrame.surfaceRotation.x, y: passengerFrame.surfaceRotation.y,
    z: passengerFrame.surfaceRotation.z, w: passengerFrame.surfaceRotation.w };
  for (const p of sim.s.players)
    if (p.seat >= 0) {
      Object.assign(p, {
        x: s.x + passengerFrame.up.x * 2.2,
        y: s.y + passengerFrame.up.y * 2.2,
        z: s.z + passengerFrame.up.z * 2.2,
        planet:
          passengerFrame.capture?.body.id ??
          (!isOnHomeNorthCap(s, 16) && passengerFrame.homeCapture ? HOME_GLOBE_ID : null),
        surfaceRotation: { x: passengerFrame.surfaceRotation.x, y: passengerFrame.surfaceRotation.y,
          z: passengerFrame.surfaceRotation.z, w: passengerFrame.surfaceRotation.w },
        vx: s.vx,
        vy: s.vy,
        vz: s.vz,
        grounded: s.grounded,
        jetting: false,
      });
      const input = inputs.get(p.id);
      if (input && (input.warpUntil ?? 0) === (s.warpUntil ?? 0)) {
        p.yaw = input.yaw;
        p.pitch = input.pitch;
      }
      sim.physics.reset(p.id, p);
    }
}
