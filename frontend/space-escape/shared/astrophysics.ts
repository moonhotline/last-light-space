/**
 * Canonical Astrophysics & Orbital Telemetry Sampling (DOM-free Single Source of Truth).
 * Re-exports pure scalar physics laws from `physics-laws.ts` and evaluates live
 * planetary well telemetry for simulation & cockpit HUD.
 */

import { celestialCapture, type CelestialBody, type Vec3 } from "./celestial";
import { HOME_PLANET_SPHERE, homeSphereRadiusAt } from "./home-planet";
import {
  aerodynamicDragAccel,
  atmosphericDensity,
  circularOrbitalVelocity,
  equilibriumTemperatureK,
  escapeVelocity,
  gravitationalParameter,
  inverseSquareGravity,
  keplerOrbitalPeriod,
  reentryHeatFlux,
  relativisticThrustFactor,
  rocheLimit,
} from "./physics-laws";

export {
  aerodynamicDragAccel,
  atmosphericDensity,
  circularOrbitalVelocity,
  equilibriumTemperatureK,
  escapeVelocity,
  gravitationalParameter,
  inverseSquareGravity,
  keplerOrbitalPeriod,
  reentryHeatFlux,
  relativisticThrustFactor,
  rocheLimit,
};

export const HOME_SURFACE_GRAVITY = 7.5; // m/s^2 at north-polar reference radius
export const HOME_SURFACE_DENSITY = 1.05; // kg/m^3
export const HOME_SCALE_HEIGHT = 420; // m (scaled for playable vertical atmosphere)
export const HOME_KARMAN_ALTITUDE = 2400; // m
export const HOME_SURFACE_TEMP_K = 262; // K (-11 C alpine/oceanic temperate world)

export type OrbitalRegime = "SURFACE" | "ATMO" | "ORBIT" | "ESCAPE" | "DEEP_SPACE";

export interface AstrophysicsTelemetry {
  bodyId: string;
  bodyLabel: string;
  altitude: number;
  radialDistance: number;
  gravity: number;
  speed: number;
  orbitalVelocity: number;
  escapeVelocity: number;
  escapeRatio: number;
  atmosphereDensity: number;
  temperatureK: number;
  reentryHeat: number;
  regime: OrbitalRegime;
}

/** Estimate surface temperature (K) and atmospheric profile for any CelestialBody. */
export function bodyAtmosphereProfile(body: CelestialBody): {
  surfaceDensity: number;
  scaleHeight: number;
  karmanAltitude: number;
  surfaceTempK: number;
} {
  const atmoDepth = Math.max(0, body.atmosphereRadius - body.radius);
  const explicitTemp =
    typeof body.equilibriumTempK === "number" && Number.isFinite(body.equilibriumTempK)
      ? body.equilibriumTempK
      : undefined;
  const biome = body.biome;
  if (biome === "volcanic") {
    return {
      surfaceDensity: 1.6,
      scaleHeight: Math.max(80, atmoDepth * 0.28),
      karmanAltitude: atmoDepth,
      surfaceTempK: explicitTemp ?? 680,
    };
  }
  if (biome === "cryo_ice") {
    return {
      surfaceDensity: 0.45,
      scaleHeight: Math.max(70, atmoDepth * 0.24),
      karmanAltitude: atmoDepth,
      surfaceTempK: explicitTemp ?? 138,
    };
  }
  if (biome === "arid_canyon") {
    return {
      surfaceDensity: 0.35,
      scaleHeight: Math.max(75, atmoDepth * 0.25),
      karmanAltitude: atmoDepth,
      surfaceTempK: explicitTemp ?? 318,
    };
  }
  if (biome === "oceanic" || biome === "emerald_biosphere") {
    return {
      surfaceDensity: 1.15,
      scaleHeight: Math.max(95, atmoDepth * 0.3),
      karmanAltitude: atmoDepth,
      surfaceTempK: explicitTemp ?? 288,
    };
  }
  if (biome === "ringed_giant") {
    return {
      surfaceDensity: 2.2,
      scaleHeight: Math.max(140, atmoDepth * 0.34),
      karmanAltitude: atmoDepth,
      surfaceTempK: explicitTemp ?? 155,
    };
  }
  const namedTemps: Record<string, { rho: number; temp: number }> = {
    mercury: { rho: 0.02, temp: 440 },
    venus: { rho: 3.2, temp: 735 },
    earth: { rho: 1.22, temp: 288 },
    mars: { rho: 0.14, temp: 215 },
    jupiter: { rho: 2.5, temp: 165 },
    saturn: { rho: 2.1, temp: 134 },
    kepler: { rho: HOME_SURFACE_DENSITY, temp: HOME_SURFACE_TEMP_K },
    stylized: { rho: 0.9, temp: 274 },
  };
  const preset = namedTemps[body.id];
  if (preset) {
    return {
      surfaceDensity: preset.rho,
      scaleHeight: Math.max(70, atmoDepth * 0.26),
      karmanAltitude: atmoDepth,
      surfaceTempK: explicitTemp ?? preset.temp,
    };
  }
  const distFromOrigin = Math.hypot(body.position.x, body.position.y, body.position.z);
  return {
    surfaceDensity: body.hasClouds ? 1.0 : 0.35,
    scaleHeight: Math.max(80, atmoDepth * 0.26),
    karmanAltitude: atmoDepth,
    surfaceTempK: explicitTemp ?? equilibriumTemperatureK(Math.max(4000, distFromOrigin)),
  };
}

/**
 * Sample live astrophysics telemetry for an explorer or spacecraft at (pos, vel).
 * Checks distant celestial capture wells first, falling back to the Home Planet sphere.
 */
export function sampleAstrophysicsTelemetry(
  pos: Vec3,
  vel: Vec3,
): AstrophysicsTelemetry {
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  const capture = celestialCapture(pos);

  if (capture) {
    const body = capture.body;
    const radialDistance = Math.max(body.radius, body.radius + Math.max(0, capture.altitude));
    const altitude = Math.max(0, capture.altitude);
    const gravity = inverseSquareGravity(body.gravity, body.radius, radialDistance);
    const vOrb = circularOrbitalVelocity(body.gravity, body.radius, radialDistance);
    const vEsc = escapeVelocity(body.gravity, body.radius, radialDistance);
    const profile = bodyAtmosphereProfile(body);
    const density = atmosphericDensity(
      altitude,
      profile.surfaceDensity,
      profile.scaleHeight,
      profile.karmanAltitude,
    );
    const tempK = Math.round(
      3 + (profile.surfaceTempK - 3) * Math.exp(-altitude / Math.max(200, profile.karmanAltitude * 0.9)),
    );
    const heat = reentryHeatFlux(speed, density);
    const escapeRatio = vEsc > 0 ? speed / vEsc : 0;
    const regime: OrbitalRegime =
      altitude < 45
        ? "SURFACE"
        : density > 0.02
          ? "ATMO"
          : escapeRatio >= 1
            ? "ESCAPE"
            : "ORBIT";

    return {
      bodyId: body.id,
      bodyLabel: body.name.split(" ")[0] || body.id.toUpperCase(),
      altitude,
      radialDistance,
      gravity,
      speed,
      orbitalVelocity: vOrb,
      escapeVelocity: vEsc,
      escapeRatio,
      atmosphereDensity: density,
      temperatureK: tempK,
      reentryHeat: heat,
      regime,
    };
  }

  const hc = HOME_PLANET_SPHERE.center;
  const dx = pos.x - hc.x;
  const dy = pos.y - hc.y;
  const dz = pos.z - hc.z;
  const r = Math.hypot(dx, dy, dz) || HOME_PLANET_SPHERE.radius;
  const nx = dx / r;
  const ny = dy / r;
  const nz = dz / r;
  const localSurfaceRadius = homeSphereRadiusAt(nx, ny, nz);
  const altitude = Math.max(0, r - localSurfaceRadius);
  const gravity = inverseSquareGravity(HOME_SURFACE_GRAVITY, HOME_PLANET_SPHERE.radius, r);
  const vOrb = circularOrbitalVelocity(HOME_SURFACE_GRAVITY, HOME_PLANET_SPHERE.radius, r);
  const vEsc = escapeVelocity(HOME_SURFACE_GRAVITY, HOME_PLANET_SPHERE.radius, r);
  const density = atmosphericDensity(
    altitude,
    HOME_SURFACE_DENSITY,
    HOME_SCALE_HEIGHT,
    HOME_KARMAN_ALTITUDE,
  );
  const tempK = Math.round(
    3 + (HOME_SURFACE_TEMP_K - 3) * Math.exp(-altitude / (HOME_KARMAN_ALTITUDE * 0.85)),
  );
  const heat = reentryHeatFlux(speed, density);
  const escapeRatio = vEsc > 0 ? speed / vEsc : 0;
  const regime: OrbitalRegime =
    altitude > 7200
      ? "DEEP_SPACE"
      : altitude < 60
        ? "SURFACE"
        : density > 0.02
          ? "ATMO"
          : escapeRatio >= 1
            ? "ESCAPE"
            : "ORBIT";

  return {
    bodyId: "home",
    bodyLabel: "KEPLER-07",
    altitude,
    radialDistance: r,
    gravity,
    speed,
    orbitalVelocity: vOrb,
    escapeVelocity: vEsc,
    escapeRatio,
    atmosphereDensity: density,
    temperatureK: tempK,
    reentryHeat: heat,
    regime,
  };
}
