/**
 * Physical home globe. The authored Kepler basin lives around this north polar cap;
 * the separate solar-system Kepler landmark uses a different world-space position.
 *
 * Includes deterministic 3D unit-sphere topographic relief (tectonic mountain chains,
 * ocean basins, and impact craters) shared by both the 3D displaced planet mesh and
 * spherical ship landing physics.
 */
export const HOME_GLOBE_ID = "home_globe";

export const HOME_PLANET_SPHERE = {
  center: { x: 0, y: -3808, z: 0 },
  radius: 3800,
  cloudRadius: 3925,
  atmosphereRadius: 4140,
};

/** Circular edge of the shared terrain cap; below it the globe continues with 3D spherical relief. */
export const HOME_COLLAR_RADIUS = 3530;

/**
 * Canonical north-polar cap predicate (covers the authored Kepler basin + stitched collar mesh).
 * Uses `y > center.y` (northern hemisphere) rather than an arbitrary `y >= -250` cutoff,
 * avoiding both outer-basin ping-pong and collar underground clipping.
 */
export function isOnHomeNorthCap(
  pos: { x: number; y: number; z: number },
  margin = 0,
): boolean {
  const { center } = HOME_PLANET_SPHERE;
  if (pos.y <= center.y) return false;
  const limit = Math.max(0, HOME_COLLAR_RADIUS - margin);
  return Math.hypot(pos.x - center.x, pos.z - center.z) < limit;
}

/**
 * Radial spherical capture frame for the outer 3D home planet globe (mid-latitudes,
 * equator, and southern hemisphere). Returns null over the north-polar Kepler basin
 * so classic basin flight and warp gates remain 100% upright.
 */
export function homeGlobeCapture(pos: { x: number; y: number; z: number }): {
  normal: { x: number; y: number; z: number };
  altitude: number;
  weight: number;
} | null {
  const { center, atmosphereRadius } = HOME_PLANET_SPHERE;
  const dx = pos.x - center.x;
  const dy = pos.y - center.y;
  const dz = pos.z - center.z;
  const dist = Math.hypot(dx, dy, dz);
  const captureRadius = atmosphereRadius + 220;
  if (dist < 1 || dist >= captureRadius) return null;

  const nx = dx / dist;
  const ny = dy / dist;
  const nz = dz / dist;

  // Keep world-up across the entire north-polar Kepler basin (ny >= 0.85, r <= ~2000 m),
  // then smoothly blend to full radial spherical orientation across the outer collar & globe.
  const latBlend = smoothstep(0.85, 0.65, ny);
  if (latBlend <= 0) return null;

  const surfaceR = homeSphereRadiusAt(nx, ny, nz);
  const radialBlend = smoothstep(captureRadius, atmosphereRadius - 40, dist);
  const weight = latBlend * radialBlend;
  if (weight <= 0) return null;

  return {
    normal: { x: nx, y: ny, z: nz },
    altitude: dist - surfaceR,
    weight,
  };
}

/** Cosine of the collar polar angle (used to blend 3D relief smoothly to zero at the north-cap seam). */
const COLLAR_COS_THETA = Math.sqrt(
  Math.max(0, 1 - (HOME_COLLAR_RADIUS / HOME_PLANET_SPHERE.radius) ** 2),
);

function fract(x: number): number {
  return x - Math.floor(x);
}

function hash3(ix: number, iy: number, iz: number): number {
  return fract(Math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7) * 43758.5453123);
}

/** Continuous 3D value noise in [0, 1] with quintic interpolation (zero polar seams). */
export function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);

  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;

  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

/** 4-octave 3D fractional Brownian motion in [-1, 1]. */
export function fbm3(x: number, y: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += (noise3(x * freq, y * freq, z * freq) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Ridged multifractal 3D noise in [0, 1] for crisp tectonic mountain chains. */
export function ridged3(x: number, y: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(noise3(x * freq, y * freq, z * freq) * 2 - 1);
    sum += n * n * amp;
    norm += amp;
    amp *= 0.48;
    freq *= 2.13;
  }
  return norm > 0 ? sum / norm : 0;
}

interface ImpactCrater {
  nx: number;
  ny: number;
  nz: number;
  angularRadius: number;
  depth: number;
}

const HOME_CRATERS: readonly ImpactCrater[] = [
  { nx: 0.62, ny: -0.45, nz: 0.64, angularRadius: 0.24, depth: 58 },
  { nx: -0.74, ny: -0.22, nz: 0.63, angularRadius: 0.19, depth: 46 },
  { nx: 0.18, ny: -0.84, nz: -0.51, angularRadius: 0.28, depth: 64 },
  { nx: -0.41, ny: -0.58, nz: -0.7, angularRadius: 0.21, depth: 50 },
  { nx: 0.84, ny: 0.05, nz: -0.54, angularRadius: 0.16, depth: 38 },
  { nx: -0.22, ny: 0.12, nz: -0.97, angularRadius: 0.22, depth: 52 },
].map((c) => {
  const len = Math.hypot(c.nx, c.ny, c.nz) || 1;
  return { ...c, nx: c.nx / len, ny: c.ny / len, nz: c.nz / len };
});

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic 3D topographic displacement (meters) on the home planet unit sphere.
 * Smoothly blends to 0 across the north-polar collar seam so the authored Kepler basin
 * stitches into the 3D displaced global crust with zero cracks or steps.
 */
export function homeSphereRelief(nx: number, ny: number, nz: number): number {
  // Smooth blend to zero near and inside the north-polar collar seam
  const seamFade = smoothstep(COLLAR_COS_THETA, COLLAR_COS_THETA - 0.16, ny);
  if (seamFade <= 0) return 0;

  // Domain-warped tectonic plates + continental shelves + ridged mountain chains
  const wx = nx * 2.6 + fbm3(nx * 2.1 + 3.1, ny * 2.1, nz * 2.1 - 1.7, 3) * 0.45;
  const wy = ny * 2.6 + fbm3(nx * 2.1 - 4.3, ny * 2.1 + 1.9, nz * 2.1, 3) * 0.45;
  const wz = nz * 2.6 + fbm3(nx * 2.1, ny * 2.1 - 2.7, nz * 2.1 + 5.2, 3) * 0.45;

  const continent = fbm3(wx, wy, wz, 4); // [-1, 1]
  const mountains = ridged3(wx * 1.9 + 7.4, wy * 1.9 - 2.3, wz * 1.9 + 4.1, 4); // [0, 1]
  const microDetail = fbm3(nx * 14.5, ny * 14.5, nz * 14.5, 3);

  // Ocean basins sit gently recessed (-42 m) while continents rise into dramatic mountain belts (+175 m)
  const landMask = smoothstep(-0.08, 0.24, continent);
  let relief = -38 * (1 - landMask) + landMask * (34 + continent * 55 + Math.pow(mountains, 1.9) * 145);
  relief += microDetail * (6 + landMask * 14);

  // Carve deterministic impact craters with raised ejecta rims
  for (const crater of HOME_CRATERS) {
    const dot = Math.max(-1, Math.min(1, nx * crater.nx + ny * crater.ny + nz * crater.nz));
    const ang = Math.acos(dot);
    if (ang < crater.angularRadius * 1.45) {
      const u = ang / crater.angularRadius;
      if (u < 1) {
        // Parabolic bowl
        relief -= crater.depth * (1 - u * u);
      }
      // Raised rim peaking around u = 1.04
      const rim = Math.exp(-Math.pow((u - 1.04) / 0.16, 2));
      relief += crater.depth * 0.34 * rim;
    }
  }

  return relief * seamFade;
}

/** Exact physical surface radius (meters from planet center) along unit normal (nx, ny, nz). */
export function homeSphereRadiusAt(nx: number, ny: number, nz: number): number {
  return HOME_PLANET_SPHERE.radius + homeSphereRelief(nx, ny, nz);
}

export function homeSphereHeight(x: number, z: number): number | null {
  const { center, radius } = HOME_PLANET_SPHERE;
  const distanceSq = (x - center.x) ** 2 + (z - center.z) ** 2;
  return distanceSq < radius * radius
    ? center.y + Math.sqrt(radius * radius - distanceSq)
    : null;
}
