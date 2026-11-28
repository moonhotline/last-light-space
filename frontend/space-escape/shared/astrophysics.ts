/**
 * Canonical Astrophysics & Orbital Mechanics Engine (DOM-free Single Source of Truth).
 *
 * All simulation forces, planetary evolution parameters, and cockpit telemetry
 * derive from the same physical laws:
 * - Inverse-square gravity:         g(r) = g0 * (R / r)^2
 * - Circular orbital velocity:      v_orb(r) = sqrt(mu / r)
 * - Escape velocity:                v_esc(r) = sqrt(2 * mu / r)
 * - Barometric atmospheric density: rho(h) = rho0 * exp(-h / H)
 * - Aerodynamic drag acceleration:  a_d = 0.5 * rho(h) * v^2 * (Cd * A / m)
 * - Sutton-Graves reentry heat:     q ~ sqrt(rho(h)) * v^3
 * - Stefan-Boltzmann equilibrium:   T_eq = T_ref * sqrt(d_ref / d) * (1 - A)^(1/4) + dT_gh
 * - Fluid Roche limit:              d_Roche = 2.44 * R_p * (rho_p / rho_s)^(1/3)
 * - Kepler third law period:        T = 2 * pi * sqrt(a^3 / mu)
 */

import { celestialCapture, type CelestialBody, type Vec3 } from "./celestial";
import { HOME_PLANET_SPHERE, homeSphereRadiusAt } from "./home-planet";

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

/** Standard gravitational parameter mu = G * M = g0 * R^2 (m^3 / s^2). */
export function gravitationalParameter(surfaceGravity: number, radius: number): number {
  const g0 = Math.max(0, surfaceGravity);
  const r = Math.max(1, radius);
  return g0 * r * r;
}

/**
 * Gravitational acceleration g(r) (m/s^2).
 * Follows inverse-square decay outside the crust and linear shell-theorem taper inside.
 */
export function inverseSquareGravity(
  surfaceGravity: number,
  radius: number,
  radialDistance: number,
): number {
  const g0 = Math.max(0, surfaceGravity);
  const r0 = Math.max(1, radius);
  const r = Math.max(1, radialDistance);
  if (r < r0) return g0 * (r / r0);
  const ratio = r0 / r;
  return g0 * ratio * ratio;
}

/** Circular orbital velocity v_orb(r) = sqrt(mu / r) (m/s). */
export function circularOrbitalVelocity(
  surfaceGravity: number,
  radius: number,
  radialDistance: number,
): number {
  const mu = gravitationalParameter(surfaceGravity, radius);
  return Math.sqrt(mu / Math.max(radius, radialDistance, 1));
}

/** Local escape velocity v_esc(r) = sqrt(2 * mu / r) (m/s). */
export function escapeVelocity(
  surfaceGravity: number,
  radius: number,
  radialDistance: number,
): number {
  const mu = gravitationalParameter(surfaceGravity, radius);
  return Math.sqrt((2 * mu) / Math.max(radius, radialDistance, 1));
}

/**
 * Barometric exponential atmospheric density rho(h) = rho0 * exp(-h / H) (kg/m^3),
 * tapering smoothly to zero at the Karman / exosphere boundary.
 */
export function atmosphericDensity(
  altitude: number,
  surfaceDensity: number,
  scaleHeight: number,
  karmanAltitude: number,
): number {
  if (surfaceDensity <= 0 || scaleHeight <= 0 || karmanAltitude <= 0) return 0;
  if (altitude >= karmanAltitude) return 0;
  const h = Math.max(0, altitude);
  const raw = surfaceDensity * Math.exp(-h / scaleHeight);
  // Smooth C1 cutoff over the final 15% of the atmosphere so transition to vacuum is seamless
  const cutoffStart = karmanAltitude * 0.85;
  if (h <= cutoffStart) return raw;
  const t = (h - cutoffStart) / (karmanAltitude - cutoffStart);
  const fade = 1 - t * t * (3 - 2 * t);
  return raw * Math.max(0, fade);
}

/** Aerodynamic drag deceleration a_d = 0.5 * rho * v^2 * ballisticDrag (m/s^2). */
export function aerodynamicDragAccel(
  speed: number,
  density: number,
  ballisticDrag = 0.00018,
): number {
  if (speed <= 0 || density <= 0 || ballisticDrag <= 0) return 0;
  return 0.5 * density * speed * speed * ballisticDrag;
}

/**
 * Normalized Sutton-Graves aerodynamic reentry heat flux proxy in [0, 1].
 * Peaks during high-Mach dives through dense lower atmosphere.
 */
export function reentryHeatFlux(speed: number, density: number): number {
  if (speed < 120 || density <= 0.001) return 0;
  const raw = Math.sqrt(density) * Math.pow(speed / 420, 3);
  return Math.max(0, Math.min(1, raw));
}

/**
 * Radiative equilibrium surface temperature (Kelvin) using Stefan-Boltzmann scaling:
 *   T_eq = T_ref * sqrt(d_ref / d) * ((1 - albedo) / (1 - 0.3))^(1/4) + greenhouseDeltaK
 */
export function equilibriumTemperatureK(
  orbitalDistance: number,
  albedo = 0.3,
  greenhouseDeltaK = 18,
  referenceDistance = 12000,
  referenceTempK = 255,
): number {
  const d = Math.max(500, orbitalDistance);
  const a = Math.max(0.02, Math.min(0.95, albedo));
  const radiative =
    referenceTempK * Math.sqrt(referenceDistance / d) * Math.pow((1 - a) / 0.7, 0.25);
  return Math.max(3, Math.round(radiative + Math.max(0, greenhouseDeltaK)));
}

/** Fluid Roche limit d_Roche = 2.44 * R_primary * (rho_primary / rho_satellite)^(1/3). */
export function rocheLimit(
  primaryRadius: number,
  primaryDensity = 1.4,
  satelliteDensity = 0.9,
): number {
  const r = Math.max(1, primaryRadius);
  const ratio = Math.max(0.1, primaryDensity / Math.max(0.05, satelliteDensity));
  return 2.44 * r * Math.cbrt(ratio);
}

/** Kepler's third law orbital period T = 2 * pi * sqrt(a^3 / mu) (seconds). */
export function keplerOrbitalPeriod(semiMajorAxis: number, centralMu: number): number {
  const a = Math.max(1, semiMajorAxis);
  const mu = Math.max(1e-6, centralMu);
  return 2 * Math.PI * Math.sqrt((a * a * a) / mu);
}

/** Estimate surface temperature (K) and atmospheric profile for any CelestialBody. */
export function bodyAtmosphereProfile(body: CelestialBody): {
  surfaceDensity: number;
  scaleHeight: number;
  karmanAltitude: number;
  surfaceTempK: number;
} {
  const atmoDepth = Math.max(0, body.atmosphereRadius - body.radius);
  const biome = body.biome;
  if (biome === "volcanic") {
    return {
      surfaceDensity: 1.6,
      scaleHeight: Math.max(80, atmoDepth * 0.28),
      karmanAltitude: atmoDepth,
      surfaceTempK: 680,
    };
  }
  if (biome === "cryo_ice") {
    return {
      surfaceDensity: 0.45,
      scaleHeight: Math.max(70, atmoDepth * 0.24),
      karmanAltitude: atmoDepth,
      surfaceTempK: 138,
    };
  }
  if (biome === "arid_canyon") {
    return {
      surfaceDensity: 0.35,
      scaleHeight: Math.max(75, atmoDepth * 0.25),
      karmanAltitude: atmoDepth,
      surfaceTempK: 318,
    };
  }
  if (biome === "oceanic" || biome === "emerald_biosphere") {
    return {
      surfaceDensity: 1.15,
      scaleHeight: Math.max(95, atmoDepth * 0.3),
      karmanAltitude: atmoDepth,
      surfaceTempK: 288,
    };
  }
  if (biome === "ringed_giant") {
    return {
      surfaceDensity: 2.2,
      scaleHeight: Math.max(140, atmoDepth * 0.34),
      karmanAltitude: atmoDepth,
      surfaceTempK: 155,
    };
  }
  // Named solar system presets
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
      surfaceTempK: preset.temp,
    };
  }
  const distFromOrigin = Math.hypot(body.position.x, body.position.y, body.position.z);
  return {
    surfaceDensity: body.hasClouds ? 1.0 : 0.35,
    scaleHeight: Math.max(80, atmoDepth * 0.26),
    karmanAltitude: atmoDepth,
    surfaceTempK: equilibriumTemperatureK(Math.max(4000, distFromOrigin)),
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

  // Home Planet sphere reference frame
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
