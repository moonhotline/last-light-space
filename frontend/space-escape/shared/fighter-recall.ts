import { Quaternion, Vector3 } from "three";
import { FIGHTER_POS, SPAWN_FLEET } from "./adventure-data";
import {
  SOLAR_SYSTEM,
  celestialSurfaceRadiusAt,
  projectToSphere,
} from "./celestial";
import {
  HOME_GLOBE_ID,
  HOME_PLANET_SPHERE,
  homeSphereRadiusAt,
  isOnHomeNorthCap,
} from "./home-planet";
import { clamp, distance, distance3, groundAt, HALF, type Vec } from "./map";
import { playerUp } from "./surface";
import { DT, type FighterRecall, type Player, type SimulationHost } from "./types";

export type { FighterRecall };

const CLEARANCE = 30;
const PARKING_DISTANCE = 17;
const BASIN_CEILING = 620;
const LONG_RANGE_AUTOPILOT_DIST = 1800;
const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };

function inBasin(p: Vec) {
  return (
    Math.abs(p.x) < HALF - 20 &&
    Math.abs(p.z) < HALF - 20 &&
    p.y > HOME_PLANET_SPHERE.center.y &&
    p.y < BASIN_CEILING
  );
}

function occupiedLanding(sim: SimulationHost, landing: Vec) {
  return sim.s.players.some((p) => distance3(p, landing) < 11);
}

function findBasinLanding(sim: SimulationHost, caller: Player): Vec | undefined {
  const { halfWidth, halfLength } = SPAWN_FLEET.light_fighter;
  for (const radius of [PARKING_DISTANCE, 26, 39]) {
    for (const angle of [
      0,
      Math.PI / 2,
      -Math.PI / 2,
      Math.PI,
      Math.PI / 4,
      -Math.PI / 4,
      (3 * Math.PI) / 4,
      (-3 * Math.PI) / 4,
    ]) {
      const yaw = caller.yaw + angle;
      const x = caller.x - Math.sin(yaw) * radius;
      const z = caller.z - Math.cos(yaw) * radius;
      const heights = [-halfWidth, 0, halfWidth].flatMap((dx) =>
        [-halfLength, 0, halfLength].map((dz) => groundAt(x + dx, z + dz)),
      );
      const landing = { x, y: Math.max(...heights), z };
      if (
        !inBasin(landing) ||
        landing.y - Math.min(...heights) > 3 ||
        occupiedLanding(sim, landing)
      ) {
        continue;
      }
      const down = { x: 0, y: -CLEARANCE, z: 0 };
      const approach = sim.physics.shipMotion({ ...landing, y: landing.y + CLEARANCE }, down, {
        kind: "light_fighter",
        yaw: sim.s.adventure.ship.yaw,
      });
      if (!approach.collided) return landing;
    }
  }
}

/**
 * Find a safe landing spot near `caller` on ANY surface:
 * - Kepler north-polar basin & stitched north collar
 * - Full 3D displaced home planet globe (`home_globe`)
 * - Any landable celestial body in `SOLAR_SYSTEM` (solar or seeded procedural exoplanet)
 */
function findUniversalLanding(
  sim: SimulationHost,
  caller: Player,
): { landing: Vec; up: Vec; spherical: boolean } | undefined {
  if (!caller.planet && inBasin(caller)) {
    const basinPad = findBasinLanding(sim, caller);
    if (basinPad) return { landing: basinPad, up: { x: 0, y: 1, z: 0 }, spherical: false };
    const fx = clamp(caller.x - Math.sin(caller.yaw) * 20, -HALF + 25, HALF - 25);
    const fz = clamp(caller.z - Math.cos(caller.yaw) * 20, -HALF + 25, HALF - 25);
    return {
      landing: { x: fx, y: groundAt(fx, fz), z: fz },
      up: { x: 0, y: 1, z: 0 },
      spherical: false,
    };
  }

  // North-polar collar outside the basin square: land directly on the collar terrain mesh
  if (!caller.planet && isOnHomeNorthCap(caller, 16)) {
    for (const radius of [PARKING_DISTANCE, 24, 32]) {
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2;
        const x = caller.x + Math.cos(ang) * radius;
        const z = caller.z + Math.sin(ang) * radius;
        const y = groundAt(x, z) + 0.2;
        const landing = { x, y, z };
        if (isOnHomeNorthCap(landing, 12) && !occupiedLanding(sim, landing)) {
          return { landing, up: { x: 0, y: 1, z: 0 }, spherical: true };
        }
      }
    }
  }

  const upVec = playerUp(caller).normalize();
  const refAxis = Math.abs(upVec.y) < 0.92 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const tangentA = new Vector3().crossVectors(refAxis, upVec).normalize();
  const tangentB = new Vector3().crossVectors(upVec, tangentA).normalize();

  const body = caller.planet && caller.planet !== HOME_GLOBE_ID ? SOLAR_SYSTEM[caller.planet] : null;
  const center = body ? body.position : HOME_PLANET_SPHERE.center;

  for (const radius of [PARKING_DISTANCE, 24, 32]) {
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const offset = tangentA
        .clone()
        .multiplyScalar(Math.cos(ang) * radius)
        .addScaledVector(tangentB, Math.sin(ang) * radius);
      const raw = new Vector3(caller.x, caller.y, caller.z).add(offset);

      let landing: Vec;
      if (body) {
        landing = projectToSphere(raw, body, 0.2);
      } else {
        const dx = raw.x - center.x;
        const dy = raw.y - center.y;
        const dz = raw.z - center.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        const nx = dx / len;
        const ny = dy / len;
        const nz = dz / len;
        const surfaceR = homeSphereRadiusAt(nx, ny, nz) + 2.0;
        landing = {
          x: center.x + nx * surfaceR,
          y: center.y + ny * surfaceR,
          z: center.z + nz * surfaceR,
        };
      }
      if (!occupiedLanding(sim, landing)) {
        const ldx = landing.x - center.x;
        const ldy = landing.y - center.y;
        const ldz = landing.z - center.z;
        const llen = Math.hypot(ldx, ldy, ldz) || 1;
        return {
          landing,
          up: { x: ldx / llen, y: ldy / llen, z: ldz / llen },
          spherical: true,
        };
      }
    }
  }
  return undefined;
}

function originUpFor(origin: Vec, fallbackUp: Vec): Vec {
  if (inBasin(origin)) return { x: 0, y: 1, z: 0 };
  const nearestBody = Object.values(SOLAR_SYSTEM).find(
    (b) =>
      b.landable !== false &&
      distance3(origin, b.position) < b.atmosphereRadius + 220,
  );
  if (nearestBody) {
    const dx = origin.x - nearestBody.position.x;
    const dy = origin.y - nearestBody.position.y;
    const dz = origin.z - nearestBody.position.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    return { x: dx / len, y: dy / len, z: dz / len };
  }
  const hc = HOME_PLANET_SPHERE.center;
  const hdx = origin.x - hc.x;
  const hdy = origin.y - hc.y;
  const hdz = origin.z - hc.z;
  const hLen = Math.hypot(hdx, hdy, hdz);
  if (hLen > 1 && hLen < HOME_PLANET_SPHERE.atmosphereRadius + 220) {
    return { x: hdx / hLen, y: hdy / hLen, z: hdz / hLen };
  }
  return fallbackUp;
}

function cruiseAltitude(ship: Vec, landing: Vec) {
  const samples = Math.max(1, Math.ceil(distance(ship, landing) / 12));
  let altitude = Math.max(ship.y + CLEARANCE * 0.5, landing.y + CLEARANCE);
  for (let step = 0; step <= samples; step++) {
    const t = step / samples;
    const x = ship.x + (landing.x - ship.x) * t;
    const z = ship.z + (landing.z - ship.z) * t;
    altitude = Math.max(altitude, groundAt(x, z) + CLEARANCE);
  }
  return altitude;
}

function rotationFromUp(up: Vec) {
  const q = new Quaternion().setFromUnitVectors(
    new Vector3(0, 1, 0),
    new Vector3(up.x, up.y, up.z).normalize(),
  );
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

export function recallFighter(sim: SimulationHost, caller: Player) {
  const ship = sim.s.adventure.ship;
  if (caller.seat >= 0) {
    sim.emit("你已经在飞船内");
    return;
  }
  if (ship.seats.some(Boolean)) {
    sim.emit("有玩家在飞船上，无法召回");
    return;
  }
  if (ship.recall) {
    sim.emit("游枭号正在飞来");
    return;
  }

  const fighterActive = (ship.kind ?? "light_fighter") === "light_fighter";
  const origin: Vec = fighterActive ? { x: ship.x, y: ship.y, z: ship.z } : { ...FIGHTER_POS };
  const target = findUniversalLanding(sim, caller);
  if (!target) {
    sim.emit("附近没有安全降落点，请移到空旷处再召回");
    return;
  }

  const totalDist = distance3(origin, target.landing);
  const basinLocalRecall = !target.spherical && inBasin(origin) && inBasin(caller);
  const longRange = !basinLocalRecall && totalDist > LONG_RANGE_AUTOPILOT_DIST;
  const cruiseY = !target.spherical && !longRange
    ? Math.min(BASIN_CEILING - 10, cruiseAltitude(origin, target.landing))
    : target.landing.y + CLEARANCE;
  if (basinLocalRecall && cruiseAltitude(origin, target.landing) >= BASIN_CEILING) {
    sim.emit("当前航线没有足够的净空");
    return;
  }

  if (!fighterActive) {
    Object.assign(ship, origin, {
      kind: "light_fighter",
      flightTime: 0,
      arrived: false,
      warpUntil: 0,
    });
  }

  if (longRange) {
    // Engage orbital autopilot jump to an overhead approach vector above the caller
    const approachHeight = 90;
    ship.x = target.landing.x + target.up.x * approachHeight;
    ship.y = target.landing.y + target.up.y * approachHeight;
    ship.z = target.landing.z + target.up.z * approachHeight;
  }

  const origUp = originUpFor(origin, target.up);
  const liftTarget: Vec = {
    x: origin.x + origUp.x * CLEARANCE,
    y: origin.y + origUp.y * CLEARANCE,
    z: origin.z + origUp.z * CLEARANCE,
  };

  Object.assign(ship, {
    vx: 0,
    vy: 0,
    vz: 0,
    bank: 0,
    pitch: 0,
    yawVelocity: 0,
    grounded: false,
    boostPulse: 0,
    boosting: false,
    braking: false,
    flightRotation: target.spherical ? rotationFromUp(target.up) : UPRIGHT,
  });

  ship.recall = {
    caller: caller.id,
    phase: longRange ? "land" : "lift",
    landing: target.landing,
    cruiseY,
    expires: sim.s.time + 65,
    up: target.up,
    liftTarget,
    spherical: target.spherical,
  };
  sim.emit(longRange ? "游枭号正在轨道自动返航着陆" : "游枭号正在起飞");
}

export function tickFighterRecall(sim: SimulationHost) {
  const ship = sim.s.adventure.ship;
  const recall = ship.recall;
  if (!recall) return false;
  const caller = sim.player(recall.caller);
  if (!caller || caller.seat >= 0 || ship.seats.some(Boolean) || sim.s.time > recall.expires) {
    delete ship.recall;
    Object.assign(ship, { vx: 0, vy: 0, vz: 0, thrust: 0, throttle: 0.08 });
    sim.emit("游枭号召回已取消");
    return false;
  }

  const up = recall.up ?? { x: 0, y: 1, z: 0 };
  const spherical = Boolean(recall.spherical);

  // Spherical / cross-globe / interplanetary recall flight
  if (spherical) {
    if (recall.phase === "land" && occupiedLanding(sim, recall.landing)) {
      const replacement = findUniversalLanding(sim, caller);
      if (replacement) {
        recall.landing = replacement.landing;
        recall.up = replacement.up;
        recall.phase = "approach";
      } else {
        // Hold safe hover until pad clears
        Object.assign(ship, { vx: 0, vy: 0, vz: 0, thrust: 0.28, throttle: 0.28 });
        return true;
      }
    }

    const hoverTarget: Vec = {
      x: recall.landing.x + up.x * CLEARANCE,
      y: recall.landing.y + up.y * CLEARANCE,
      z: recall.landing.z + up.z * CLEARANCE,
    };
    const target =
      recall.phase === "lift"
        ? (recall.liftTarget ?? hoverTarget)
        : recall.phase === "approach"
          ? hoverTarget
          : recall.landing;

    const toTarget = { x: target.x - ship.x, y: target.y - ship.y, z: target.z - ship.z };
    const remaining = Math.hypot(toTarget.x, toTarget.y, toTarget.z);
    const maxSpeed = recall.phase === "lift" ? 28 : recall.phase === "approach" ? 110 : 22;
    const stepDist = Math.min(remaining, maxSpeed * DT);

    if (remaining > 0.3) {
      const dir = { x: toTarget.x / remaining, y: toTarget.y / remaining, z: toTarget.z / remaining };
      ship.vx = dir.x * (stepDist / DT);
      ship.vy = dir.y * (stepDist / DT);
      ship.vz = dir.z * (stepDist / DT);
      ship.x += dir.x * stepDist;
      ship.y += dir.y * stepDist;
      ship.z += dir.z * stepDist;

      // Keep ship above spherical crust during approach
      if (recall.phase === "approach") {
        const body =
          caller.planet && caller.planet !== HOME_GLOBE_ID ? SOLAR_SYSTEM[caller.planet] : null;
        const center = body ? body.position : HOME_PLANET_SPHERE.center;
        const rx = ship.x - center.x;
        const ry = ship.y - center.y;
        const rz = ship.z - center.z;
        const rLen = Math.hypot(rx, ry, rz) || 1;
        const nx = rx / rLen;
        const ny = ry / rLen;
        const nz = rz / rLen;
        const minR =
          (body ? celestialSurfaceRadiusAt(body, nx, ny, nz) : homeSphereRadiusAt(nx, ny, nz)) +
          CLEARANCE;
        if (rLen < minR) {
          ship.x = center.x + nx * minR;
          ship.y = center.y + ny * minR;
          ship.z = center.z + nz * minR;
        }
      }

      ship.flightRotation = rotationFromUp(up);
      ship.grounded = false;
      ship.thrust = recall.phase === "approach" ? 1.15 : 0.72;
      ship.throttle = recall.phase === "approach" ? 0.85 : 0.5;
      return true;
    }

    if (recall.phase === "lift") {
      recall.phase = "approach";
    } else if (recall.phase === "approach") {
      recall.phase = "land";
    } else {
      Object.assign(ship, recall.landing, {
        vx: 0,
        vy: 0,
        vz: 0,
        bank: 0,
        pitch: 0,
        yawVelocity: 0,
        grounded: true,
        thrust: 0,
        throttle: 0.08,
        flightRotation: rotationFromUp(up),
      });
      delete ship.recall;
      sim.emit("游枭号已降落 · 靠近按 E 登船");
    }
    return true;
  }

  // Basin obstacle-avoiding recall flight
  const landingOccupied = occupiedLanding(sim, recall.landing);
  if (landingOccupied || (recall.phase !== "lift" && distance(caller, recall.landing) > 45)) {
    const landing = findBasinLanding(sim, caller);
    const cruiseY = landing ? cruiseAltitude(ship, landing) : BASIN_CEILING;
    if (landing && cruiseY < BASIN_CEILING) {
      recall.landing = landing;
      recall.cruiseY = cruiseY;
      recall.phase = "lift";
    } else if (landingOccupied && recall.phase === "land") {
      Object.assign(ship, { vx: 0, vy: 0, vz: 0, thrust: 0.28, throttle: 0.28 });
      return true;
    }
  }

  const target =
    recall.phase === "lift"
      ? { x: ship.x, y: recall.cruiseY, z: ship.z }
      : recall.phase === "approach"
        ? { ...recall.landing, y: recall.cruiseY }
        : recall.landing;
  const toTarget = new Vector3(target.x - ship.x, target.y - ship.y, target.z - ship.z);
  const remaining = toTarget.length();
  const maxSpeed = recall.phase === "lift" ? 18 : recall.phase === "approach" ? 68 : 12;
  const currentSpeed = recall.phase === "approach" ? Math.hypot(ship.vx, ship.vz) : Math.abs(ship.vy);
  const acceleration = recall.phase === "approach" ? 38 : 25;
  const desiredSpeed = Math.min(maxSpeed, Math.sqrt(2 * acceleration * remaining));
  const speed = clamp(desiredSpeed, 0, Math.min(maxSpeed, currentSpeed + acceleration * DT));
  if (recall.phase === "approach") {
    const desiredYaw = Math.atan2(-toTarget.x, -toTarget.z);
    const turn = Math.atan2(Math.sin(desiredYaw - ship.yaw), Math.cos(desiredYaw - ship.yaw));
    ship.yaw += clamp(turn, -2.6 * DT, 2.6 * DT);
  }
  const delta = remaining > 0.001 ? toTarget.multiplyScalar(Math.min(remaining, speed * DT) / remaining) : toTarget;
  const next = sim.physics.shipMotion(ship, delta, { kind: "light_fighter", yaw: ship.yaw });
  ship.vx = (next.x - ship.x) / DT;
  ship.vy = (next.y - ship.y) / DT;
  ship.vz = (next.z - ship.z) / DT;
  ship.x = next.x;
  ship.y = next.y;
  ship.z = next.z;
  if (next.collided && recall.phase === "approach" && recall.cruiseY + CLEARANCE < BASIN_CEILING) {
    recall.cruiseY += CLEARANCE;
    recall.phase = "lift";
  } else if (Math.hypot(target.x - ship.x, target.y - ship.y, target.z - ship.z) <= 0.35) {
    if (recall.phase === "lift") recall.phase = "approach";
    else if (recall.phase === "approach") recall.phase = "land";
    else {
      Object.assign(ship, recall.landing, {
        vx: 0,
        vy: 0,
        vz: 0,
        bank: 0,
        pitch: 0,
        yawVelocity: 0,
        grounded: true,
        thrust: 0,
        throttle: 0.08,
        flightRotation: UPRIGHT,
      });
      delete ship.recall;
      sim.emit("游枭号已降落 · 靠近按 E 登船");
      return true;
    }
  }
  ship.grounded = false;
  ship.thrust = recall.phase === "approach" ? 1.15 : 0.72;
  ship.throttle = recall.phase === "approach" ? 0.78 : 0.48;
  return true;
}
