/**
 * Pure Scalar Astrophysics & Cosmological Equations (Zero-dependency Math Leaf).
 * Single Source of Truth shared by procedural cosmos generation, simulation physics,
 * and cockpit telemetry without creating circular module dependencies.
 */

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
 * Relativistic coordinate-acceleration factor along velocity for a spacecraft with
 * effective asymptotic drive speed cEff:
 *   a_coord / a_proper = (1 - (v / cEff)^2)^(3/2)
 * Approaches Newtonian F = m * a for v << cEff and tapers smoothly as v -> cEff
 * without imposing an artificial hard brick-wall speed cap in vacuum.
 */
export function relativisticThrustFactor(speed: number, cEff: number): number {
  if (!Number.isFinite(speed) || !Number.isFinite(cEff) || cEff <= 0) return 0;
  const beta = Math.min(0.9999, Math.max(0, speed) / cEff);
  const oneMinusBetaSq = Math.max(0, 1 - beta * beta);
  return oneMinusBetaSq * Math.sqrt(oneMinusBetaSq);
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
