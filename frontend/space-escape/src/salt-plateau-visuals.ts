/**
 * Salt Plateau (salt_plateau) Procedural 3D Surface Shader, Saline Lake Shell & Sci-Fi Survey Markers.
 *
 * Adapts terrain shading craft for spherical CDLOD planetary rendering:
 *   1. Texture linear-mean normalization (`tex / M_MEAN`) using compressed CC0 Poly Haven
 *      ground (`dry_ground_rocks`) and cliff (`cliff_side`) maps for neutral micro-detail modulation.
 *   2. Dual-scale orthogonal 3-4-5 rotated sampling (`mat2(0.8, 0.6, -0.6, 0.8)`) to eliminate tiling.
 *   3. Triplanar sedimentary cliff strata + shoreline salt-alkali white rim + wet sand darkening
 *      and PBR roughness drop (`0.96 -> 0.42`).
 *   4. `fwidth`-antialiased expedition rover track ruts along a mid-latitude survey loop.
 *   5. Concentric saline lake sphere with baked SSOT `aDepth`, wind-gust wave patches, Fresnel sky
 *      reflection, solar sparkle, and shore lap edge.
 *   6. Sci-fi survey beacons using authored Blender `beacon.glb` hardware plus animated wind ribbons
 *      (zero handcrafted primitive fake hardware, zero religious symbols, zero national flags).
 *
 * Outputs strictly linear HDR into EffectComposer's HalfFloatType target (OutputPass owns ACES + sRGB).
 */

import * as THREE from "three";
import {
  celestialSurfaceRadiusAt,
  landmarkPosition,
  type CelestialBody,
  type CelestialLandmark,
} from "../shared/celestial";
import { createGltfLoader } from "./gltf-loader";

export const SALT_PLATEAU_BIOME_INDEX = 12;

export const SALT_PLATEAU_WATER_RELIEF_FRAC = -0.005;

export const SALT_PLATEAU_TEXTURE_PATHS = {
  ground: "/assets/textures/salt-plateau-ground.jpg",
  rock: "/assets/textures/salt-plateau-rock.jpg",
} as const;

/** Exact decoded linear RGB means of the shipped 512x512 progressive JPEGs. */
export const SALT_PLATEAU_GROUND_MEAN = new THREE.Vector3(0.3088, 0.1807, 0.0834);
export const SALT_PLATEAU_ROCK_MEAN = new THREE.Vector3(0.2116, 0.0912, 0.034);

interface SaltPlateauMapState {
  ground: THREE.Texture;
  rock: THREE.Texture;
  requested: boolean;
  groundLoaded: boolean;
  rockLoaded: boolean;
  listeners: Set<() => void>;
}

let saltPlateauMaps: SaltPlateauMapState | null = null;

function linToSrgbByte(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

function makeMeanPixelTexture(mean: THREE.Vector3): THREE.DataTexture {
  const data = new Uint8Array([
    linToSrgbByte(mean.x),
    linToSrgbByte(mean.y),
    linToSrgbByte(mean.z),
    255,
  ]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Lazily hydrates compressed CC0 sand/ground and cliff-rock textures with exact
 * mean-colored 1x1 fallbacks so frame-0 and headless Node tests evaluate `tex / M_MEAN == 1`.
 */
export function getSaltPlateauMaps(onHydrated?: () => void) {
  if (!saltPlateauMaps) {
    saltPlateauMaps = {
      ground: makeMeanPixelTexture(SALT_PLATEAU_GROUND_MEAN),
      rock: makeMeanPixelTexture(SALT_PLATEAU_ROCK_MEAN),
      requested: false,
      groundLoaded: false,
      rockLoaded: false,
      listeners: new Set(),
    };
  }
  const state = saltPlateauMaps;
  let unsubscribe = () => {};
  if (onHydrated) {
    if (state.groundLoaded || state.rockLoaded) {
      onHydrated();
    }
    if (!state.groundLoaded || !state.rockLoaded) {
      state.listeners.add(onHydrated);
      unsubscribe = () => {
        state.listeners.delete(onHydrated);
      };
    }
  }
  if (!state.requested && typeof Image !== "undefined") {
    state.requested = true;
    const notifyAll = () => {
      for (const cb of state.listeners) cb();
      if (state.groundLoaded && state.rockLoaded) {
        state.listeners.clear();
      }
    };
    const loader = new THREE.TextureLoader();
    loader.load(
      SALT_PLATEAU_TEXTURE_PATHS.ground,
      (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        state.ground = tex;
        state.groundLoaded = true;
        notifyAll();
      },
      undefined,
      () => {},
    );
    loader.load(
      SALT_PLATEAU_TEXTURE_PATHS.rock,
      (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        state.rock = tex;
        state.rockLoaded = true;
        notifyAll();
      },
      undefined,
      () => {},
    );
  }
  return { ground: state.ground, rock: state.rock, unsubscribe };
}

/** Pure GLSL fragment library embedded into buildProceduralPlanetMaterial for biome 12. */
export const SALT_PLATEAU_GLSL_HELPERS = /* glsl */ `
// ---- Salt Plateau (biome 12) terrain shading helpers ----
const vec3 SP_M_GROUND = vec3(0.3088, 0.1807, 0.0834);
const vec3 SP_M_ROCK = vec3(0.2116, 0.0912, 0.0340);
const mat2 SP_ROT2 = mat2(0.80, 0.60, -0.60, 0.80);

vec3 spSafeNorm(vec3 v) {
  float len = length(v);
  return len > 1e-5 ? (v / len) : vec3(0.0, 1.0, 0.0);
}

// Normalized dual-scale 3-4-5 rotated triplanar texture fetch (eliminates visible tiling)
vec3 spTriplanarRotatedNorm(sampler2D tex, vec3 pos, vec3 n, float scale, vec3 meanCol, float blendVal) {
  vec3 w = triplanarWeights(n);
  vec2 uvX = pos.yz * scale;
  vec2 uvY = pos.xz * scale;
  vec2 uvZ = pos.xy * scale;
  vec3 aX = texture2D(tex, uvX).rgb;
  vec3 bX = texture2D(tex, SP_ROT2 * uvX * 0.58 + vec2(0.37, 0.19)).rgb;
  vec3 aY = texture2D(tex, uvY).rgb;
  vec3 bY = texture2D(tex, SP_ROT2 * uvY * 0.58 + vec2(0.23, 0.61)).rgb;
  vec3 aZ = texture2D(tex, uvZ).rgb;
  vec3 bZ = texture2D(tex, SP_ROT2 * uvZ * 0.58 + vec2(0.51, 0.43)).rgb;
  vec3 samp = mix(aX, bX, blendVal) * w.x
            + mix(aY, bY, blendVal) * w.y
            + mix(aZ, bZ, blendVal) * w.z;
  return samp / max(meanCol, vec3(0.02));
}

// Full linear HDR shading for Salt Plateau (biome 12)
vec3 spShadeSaltPlateau(
  vec3 unitDir,
  vec3 localPos,
  vec3 macroN,
  vec3 vDir,
  vec3 sunDir,
  float relief,
  float seedVal,
  float camDist,
  vec3 baseCol,
  vec3 accentCol,
  vec3 atmoCol,
  sampler2D groundTex,
  sampler2D rockTex
) {
  vec3 radial = spSafeNorm(unitDir);
  vec3 n = spSafeNorm(macroN);
  vec3 s = spSafeNorm(sunDir);
  vec3 v = spSafeNorm(vDir);

  float slope = 1.0 - clamp(abs(dot(n, radial)), 0.0, 1.0);
  float distFade = 1.0 - smoothstep(180.0, 920.0, camDist);

  // Macro & micro breakup fields
  float n1 = n3(unitDir * 5.2 + vec3(seedVal, -seedVal * 0.4, seedVal * 0.7));
  float n2 = n3(unitDir * 14.5 + vec3(3.1, 7.2, -2.4));
  float n3v = n3(unitDir * 38.0 - vec3(seedVal * 1.3, 1.9, 5.7));
  float rotBlend = smoothstep(0.32, 0.68, n2);

  // 1. Mean-normalized dual-scale rotated soil detail + dark scree patches for plateau depth
  vec3 gNear = spTriplanarRotatedNorm(groundTex, localPos, n, 0.045, SP_M_GROUND, rotBlend);
  vec3 gMacro = spTriplanarRotatedNorm(groundTex, localPos, n, 0.011, SP_M_GROUND, 1.0 - rotBlend);
  float macroLum = dot(gMacro, vec3(0.3, 0.6, 0.1));
  float nearLum = dot(gNear, vec3(0.3, 0.6, 0.1));
  vec3 soilMod = mix(vec3(1.0), mix(gMacro, gNear, 0.72 * distFade + 0.20), 0.85);
  vec3 soilTint = mix(baseCol * 0.66, mix(vec3(0.38, 0.24, 0.12), accentCol * 0.50, 0.40), smoothstep(0.28, 0.70, n1));
  soilTint = mix(soilTint, vec3(0.25, 0.125, 0.068), smoothstep(0.56, 0.84, n2) * 0.60);
  vec3 col = soilTint * soilMod * mix(1.0, clamp(macroLum, 0.62, 1.34), 0.55) * (0.82 + 0.34 * n3v);

  // Dark scree gravel fans on steeper mid-shoulders
  float screeW = smoothstep(0.54, 0.74, n2 * 0.62 + slope * 1.65 + (n3v - 0.5) * 0.24);
  col = mix(col, vec3(0.16, 0.098, 0.058) * mix(vec3(1.0), gNear, 0.80), screeW * 0.62);

  // High-altitude dry steppe ochre patches on flat shoulders
  float steppe = smoothstep(0.46, 0.74, n1 * 0.6 + n2 * 0.4) * (1.0 - smoothstep(0.08, 0.22, slope)) * smoothstep(0.008, 0.026, relief);
  vec3 steppeCol = mix(vec3(0.38, 0.25, 0.095), vec3(0.24, 0.16, 0.068), n3v);
  col = mix(col, steppeCol, steppe * 0.52);

  // 2. Triplanar rock cliffs + crisp horizontal/radial sedimentary strata bands
  float rockW = smoothstep(0.06, 0.22, slope + (n2 - 0.5) * 0.14);
  float strataPhase = (relief * 320.0 + n1 * 2.8 + n2 * 1.1);
  float strata = 0.5 + 0.5 * sin(strataPhase * 3.14159);
  float strataBand = smoothstep(0.24, 0.76, strata);
  float layFactor = mix(0.68, 1.28, strataBand);
  col *= mix(1.0, layFactor, smoothstep(0.03, 0.14, slope) * 0.82);

  if (rockW > 0.002) {
    vec3 rk = spTriplanarRotatedNorm(rockTex, localPos, n, 0.042, SP_M_ROCK, rotBlend);
    float rkLum = dot(rk, vec3(0.3, 0.6, 0.1));
    rk = mix(vec3(rkLum), rk, 0.62);
    vec3 strataTint = mix(vec3(0.085, 0.058, 0.042), vec3(0.31, 0.17, 0.082), strataBand);
    strataTint = mix(strataTint, vec3(0.36, 0.26, 0.16), smoothstep(0.66, 0.86, n3v) * 0.55);
    col = mix(col, rk * strataTint, rockW);
  }

  // Screen-space micro-normal relief (dimensionless Mikkelsen derivative bump, zoom-invariant)
  float microReliefFade = clamp(distFade * 0.85 + 0.15, 0.0, 1.0);
  float dHdx = dFdx(nearLum);
  float dHdy = dFdy(nearLum);
  vec3 dPdx = dFdx(localPos);
  vec3 dPdy = dFdy(localPos);
  vec3 r1 = cross(dPdy, n);
  vec3 r2 = cross(n, dPdx);
  float fDet = dot(dPdx, r1);
  float pxSpan = max(length(dPdx), length(dPdy));
  if (abs(fDet) > 1e-6 && pxSpan > 1e-4) {
    float detSign = fDet >= 0.0 ? 1.0 : -1.0;
    vec3 rawGrad = (detSign * (dHdx * r1 + dHdy * r2) * pxSpan) / max(abs(fDet), 1e-5);
    float gradLen = length(rawGrad);
    if (gradLen > 1.2) rawGrad *= 1.2 / gradLen;
    n = spSafeNorm(n - rawGrad * (0.24 * microReliefFade * (1.0 + rockW * 0.9)));
  }

  // 3. fwidth-antialiased expedition survey tracks along mid-latitude corridor
  float lat = asin(clamp(radial.y, -1.0, 1.0));
  float lon = (abs(radial.x) + abs(radial.z) > 1e-4) ? atan(radial.x, radial.z) : 0.0;
  float planetR = max(length(localPos), 1.0);
  float routeLat = 0.21 + sin(lon * 2.0 + seedVal * 0.5) * 0.09 + cos(lon * 5.0 - seedVal * 0.3) * 0.025;
  float arcDist = (lat - routeLat) * planetR; // meters from corridor centerline
  float absArc = abs(arcDist);
  float roadMask = (1.0 - smoothstep(4.2, 6.2, absArc)) * smoothstep(-0.003, 0.003, relief) * (1.0 - smoothstep(0.18, 0.36, slope));
  float rough = 0.96;

  // Hoist tread derivative above non-uniform roadMask branch (GLSL ES 3.00 / WebGL2 requirement)
  float cOff = 1.15 + (n3v - 0.5) * 0.18;
  float dl = arcDist + cOff;
  float dr = arcDist - cOff;
  float tl = arcDist < 0.0 ? dl : dr;
  float along = lon * planetR;
  float treadPhase = (along + abs(tl) * 0.65) / 0.42;
  float treadFw = fwidth(treadPhase);

  if (roadMask > 0.002) {
    float rut = max(exp(-dl * dl / 0.16), exp(-dr * dr / 0.16));
    float treadAa = 1.0 - smoothstep(0.18, 0.55, treadFw);
    float treadMask = (1.0 - smoothstep(0.24, 0.38, abs(tl))) * treadAa;
    float treadGroove = smoothstep(0.12, 0.28, fract(treadPhase)) * (1.0 - smoothstep(0.52, 0.68, fract(treadPhase)));
    vec3 gravelCol = mix(vec3(0.35, 0.26, 0.18), vec3(0.45, 0.35, 0.24), n2) * mix(vec3(1.0), gNear, 0.65 * distFade + 0.25);
    gravelCol = mix(gravelCol, gravelCol * 0.84, clamp(rut * 0.72, 0.0, 1.0));
    gravelCol *= 1.0 - treadMask * treadGroove * 0.22;
    col = mix(col, gravelCol, roadMask * 0.82);
    rough = mix(rough, 0.86, roadMask * rut);
  }

  // 4. Saline lake shoreline: tight alkali white mineral ring + crisp wet sand band + roughness drop (0.96 -> 0.42)
  float wl = relief - (${SALT_PLATEAU_WATER_RELIEF_FRAC.toFixed(4)}) + (n2 - 0.5) * 0.0018 + (n3v - 0.5) * 0.0008;
  float shoreZone = 1.0 - smoothstep(0.0065, 0.0115, wl);
  if (shoreZone > 0.002) {
    float saltRim = smoothstep(0.0016, 0.0028, wl) * (1.0 - smoothstep(0.0036, 0.0062, wl)) * smoothstep(0.34, 0.68, n2 * 0.58 + n3v * 0.42);
    col = mix(col, vec3(0.76, 0.72, 0.63) * (0.86 + 0.24 * n3v), saltRim * 0.82);
    float pebbly = 1.0 - smoothstep(0.0015, 0.0052, wl);
    col = mix(col, col * (0.70 + 0.54 * n3v), pebbly * 0.48);
    float wet = 1.0 - smoothstep(0.0002, 0.0030, wl);
    col *= 1.0 - wet * 0.56;
    rough = mix(rough, 0.42, wet);
    if (relief < ${SALT_PLATEAU_WATER_RELIEF_FRAC.toFixed(4)}) {
      float depth = clamp((${SALT_PLATEAU_WATER_RELIEF_FRAC.toFixed(4)} - relief) / 0.018, 0.0, 1.0);
      float colLum = dot(col, vec3(0.3, 0.6, 0.1));
      col = mix(col, vec3(0.14, 0.28, 0.23) * max(colLum * 3.0, 0.18), smoothstep(0.0, 0.38, depth));
      col *= 1.0 - 0.54 * depth;
      rough = 0.95;
    }
  }

  // Subtle high-altitude snow dust on extreme ridges & polar caps (keeps plateau ochre dominant)
  float highSnow = smoothstep(0.050, 0.066, relief + (n2 - 0.5) * 0.006) * (1.0 - smoothstep(0.24, 0.40, slope));
  float polarSnow = smoothstep(0.87, 0.97, abs(radial.y) + (n1 - 0.5) * 0.05);
  float snowAmt = max(highSnow * 0.62, polarSnow * 0.72);
  col = mix(col, vec3(0.80, 0.84, 0.88), snowAmt);
  rough = mix(rough, 0.62, snowAmt);

  // GGX-inspired specular response driven by roughness (wet shore gleams cleanly next to lake)
  float ndl = dot(n, s);
  float diffuse = smoothstep(-0.12, 0.80, ndl);
  vec3 h = spSafeNorm(s + v);
  float ndh = clamp(dot(n, h), 0.0, 1.0);
  float specPow = mix(10.0, 88.0, clamp((1.0 - rough) * 1.45, 0.0, 1.0));
  float specAmt = mix(0.02, 0.52, clamp(1.0 - rough, 0.0, 1.0));
  float spec = pow(ndh + 1e-4, specPow) * specAmt * diffuse;

  float ndv = clamp(dot(n, v), 0.0, 1.0);
  float rimPow = max(1.0 - ndv, 0.0);
  float rim = rimPow * rimPow * rimPow;
  vec3 ambient = col * 0.12 + atmoCol * 0.035;
  vec3 rayleighRim = atmoCol * rim * (0.16 + 0.84 * diffuse) * 0.42;
  vec3 lit = ambient + col * diffuse * 1.24 + vec3(1.0, 0.95, 0.86) * spec + rayleighRim;
  return clamp(max(lit, vec3(0.0)), vec3(0.0), vec3(6.0));
}
`;

/**
 * Builds a concentric spherical saline lake water shell matching the exact SSOT terrain relief.
 * Only recessed basins below `SALT_PLATEAU_WATER_RELIEF_FRAC * radius` rise above depth 0.
 */
export function buildSaltPlateauWaterMesh(body: CelestialBody): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const waterRadius = body.radius * (1 + SALT_PLATEAU_WATER_RELIEF_FRAC);
  const geo = new THREE.SphereGeometry(waterRadius, 128, 96);
  const pos = geo.getAttribute("position");
  const depth = new Float32Array(pos.count);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const terrainR = celestialSurfaceRadiusAt(body, v.x, v.y, v.z);
    depth[i] = waterRadius - terrainR;
  }
  geo.setAttribute("aDepth", new THREE.BufferAttribute(depth, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
      seed: { value: ((body.seed ?? 9241) % 997) * 0.173 },
      skyHorizon: { value: new THREE.Color(0x9bc4d6) },
      skyZenith: { value: new THREE.Color(0x0d3666) },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute float aDepth;
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying float vDepth;
      void main() {
        vUnit = normalize(position);
        vDepth = aDepth;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float time;
      uniform vec3 sunDir;
      uniform float seed;
      uniform vec3 skyHorizon;
      uniform vec3 skyZenith;
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying float vDepth;

      float spwHash(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.zyx + 31.32);
        return fract((p.x + p.y) * p.z);
      }
      float spwNoise(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        vec3 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(
            mix(spwHash(i), spwHash(i + vec3(1.0, 0.0, 0.0)), u.x),
            mix(spwHash(i + vec3(0.0, 1.0, 0.0)), spwHash(i + vec3(1.0, 1.0, 0.0)), u.x),
            u.y
          ),
          mix(
            mix(spwHash(i + vec3(0.0, 0.0, 1.0)), spwHash(i + vec3(1.0, 0.0, 1.0)), u.x),
            mix(spwHash(i + vec3(0.0, 1.0, 1.0)), spwHash(i + vec3(1.0, 1.0, 1.0)), u.x),
            u.y
          ),
          u.z
        );
      }

      void main() {
        #include <logdepthbuf_fragment>
        if (vDepth <= -0.15) discard;
        float depth = max(vDepth, 0.0);
        float nLen = length(vNormalWorld);
        vec3 nBase = nLen > 1e-5 ? (vNormalWorld / nLen) : vec3(0.0, 1.0, 0.0);
        vec3 vDelta = cameraPosition - vWorldPos;
        float vDist = length(vDelta);
        vec3 V = vDist > 1e-5 ? (vDelta / vDist) : vec3(0.0, 1.0, 0.0);
        vec3 S = normalize(sunDir);

        // Build tangent basis around spherical outward normal for ripple perturbation
        vec3 refUp = abs(nBase.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 T = normalize(cross(refUp, nBase));
        vec3 B = cross(nBase, T);

        // Wind-gust patches create alternating mirror-calm and dark rippled lake lanes
        float gust = spwNoise(vUnit * 6.5 + vec3(time * 0.08, seed, -time * 0.05)) * 0.65
                   + spwNoise(vUnit * 14.0 - vec3(time * 0.11, 0.0, time * 0.07)) * 0.35;
        float wind = 0.28 + 0.92 * smoothstep(0.38, 0.66, gust);
        float w1 = spwNoise(vUnit * 95.0 + vec3(time * 0.45, 0.0, time * 0.22)) - 0.5;
        float w2 = spwNoise(vUnit * 185.0 - vec3(time * 0.32, time * 0.18, 0.0)) - 0.5;
        float distDamp = 1.0 - smoothstep(280.0, 1200.0, vDist);
        vec3 n = normalize(nBase + (T * w1 + B * w2) * (0.095 * wind * (0.45 + 0.55 * distDamp)));

        float ndv = clamp(dot(n, V), 0.02, 1.0);
        float fTerm = 1.0 - ndv;
        float F = clamp((0.025 + 0.975 * (fTerm * fTerm * fTerm * fTerm * fTerm)) * 0.92 + 0.03, 0.0, 0.68);
        float Fe = F * smoothstep(0.0, 0.45, depth);

        // Three-stop high-altitude saline lake palette (turquoise shallows -> emerald mid -> deep indigo)
        float shimmer = spwNoise(vUnit * 22.0 + seed);
        vec3 shallowCol = vec3(0.065, 0.38, 0.31);
        vec3 midCol = vec3(0.006, 0.18, 0.21);
        vec3 deepCol = vec3(0.003, 0.075, 0.155);
        vec3 bodyCol = mix(shallowCol, midCol, smoothstep(0.25, 2.8, depth));
        bodyCol = mix(bodyCol, deepCol, smoothstep(2.4, 7.5, depth + (shimmer - 0.5) * 1.8));
        bodyCol *= 0.88 + 0.24 * gust;

        vec3 R = reflect(-V, n);
        float skyT = clamp(dot(R, nBase) * 0.5 + 0.5, 0.0, 1.0);
        float skyCurve = skyT > 1e-4 ? sqrt(skyT) : 0.0;
        vec3 reflCol = mix(skyHorizon, skyZenith, skyCurve) * vec3(0.76, 0.89, 1.0);

        float lit = 0.26 + 0.74 * smoothstep(-0.18, 0.78, dot(nBase, S));
        float a = clamp(smoothstep(0.0, 2.0, depth) * 0.86 + 0.08, 0.0, 0.94);
        a *= smoothstep(0.0, 0.22, depth);
        float alpha = 1.0 - (1.0 - a) * (1.0 - Fe);
        vec3 col = ((bodyCol * a * (1.0 - Fe) + reflCol * Fe) / max(alpha, 0.001)) * lit;

        // Crisp sun sparkle across rippled saline water
        float rdotS = clamp(dot(R, S), 0.0, 1.0);
        float spec = pow(rdotS + 1e-4, 340.0) * 5.2 * lit;
        float spark = smoothstep(0.56, 0.92, spwNoise(vUnit * 110.0 + vec3(time * 0.35, seed, -time * 0.28)) * 1.35);
        spec += pow(rdotS + 1e-4, 36.0) * spark * 0.58 * lit;
        col += vec3(1.0, 0.86, 0.62) * spec;
        alpha = clamp(alpha + spec * 0.45, 0.0, 1.0);

        // Shore lap alkali foam line
        float lap = (1.0 - smoothstep(0.08, 0.46, depth)) * smoothstep(0.0, 0.08, depth)
                  * smoothstep(0.30, 0.72, spwNoise(vUnit * 48.0 + vec3(time * 0.25, 0.0, 0.0)) + 0.16 * sin(time * 1.6 + vUnit.x * 90.0));
        col = mix(col, vec3(0.68, 0.70, 0.66) * lit, lap * 0.58);
        alpha = max(alpha, lap * 0.46);

        gl_FragColor = vec4(clamp(max(col, vec3(0.0)), vec3(0.0), vec3(5.5)), alpha);
      }`,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    fog: false,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = `${body.id}-saline-lakes`;
  mesh.renderOrder = 1;
  mesh.frustumCulled = true;
  return mesh;
}

/**
 * Builds sci-fi expedition survey markers for a salt_plateau landmark:
 * - Loads real authored Blender `beacon.glb` hardware asynchronously when in browser.
 * - Mounts animated translucent wind-survey ribbon strips with technical telemetry bands
 *   (no religious imagery, no national flags or insignia, no fake primitive 3D hardware).
 */
export function buildSaltPlateauSurveyMarker(body: CelestialBody, landmark: CelestialLandmark): THREE.Group {
  const group = new THREE.Group();
  group.name = `landmark-${landmark.id}`;
  group.userData.landmark = landmark;

  const normal = new THREE.Vector3().copy(landmarkPosition(body, landmark)).normalize();
  const surfaceR = celestialSurfaceRadiusAt(body, normal.x, normal.y, normal.z);
  const anchorPos = normal.clone().multiplyScalar(Math.max(surfaceR, body.radius * (1 + SALT_PLATEAU_WATER_RELIEF_FRAC) + 0.2));
  group.position.copy(anchorPos);
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

  // Animated wind-survey ribbon banners attached to the beacon mast (pure cloth surface shader)
  const ribbonMat = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
      accentA: { value: new THREE.Color(0x3ec8b8) },
      accentB: { value: new THREE.Color(0xe8a448) },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform float time;
      varying vec2 vUv;
      varying vec3 vNormalWorld;
      void main() {
        vUv = uv;
        vec3 p = position;
        float t = clamp(uv.x, 0.0, 1.0);
        float flutter = sin(t * 9.5 - time * 6.2 + p.y * 2.4) * 0.28
                      + cos(t * 17.0 - time * 9.8 + p.y * 5.0) * 0.11;
        p.z += flutter * t * (0.65 + 0.55 * t);
        p.y += sin(t * 5.2 - time * 3.8) * 0.12 * t;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 sunDir;
      uniform vec3 accentA;
      uniform vec3 accentB;
      varying vec2 vUv;
      varying vec3 vNormalWorld;
      void main() {
        #include <logdepthbuf_fragment>
        // Technical survey pennant stripes (mineral teal, signal amber, bone white)
        float band = floor(vUv.x * 5.0);
        vec3 cloth = vec3(0.84, 0.85, 0.80);
        if (band < 1.0) cloth = accentA;
        else if (band >= 2.0 && band < 3.0) cloth = accentB;
        else if (band >= 4.0) cloth = accentA * 0.85;
        // Subtle technical calibration tick marks (zero text / zero national symbols)
        float tick = step(0.86, fract(vUv.x * 20.0)) * step(0.18, vUv.y) * (1.0 - step(0.32, vUv.y));
        cloth = mix(cloth, vec3(0.08, 0.12, 0.15), tick * 0.65);
        // Tapered weathered pennant tail
        float taper = mix(0.95, 0.24, vUv.x);
        float edge = 1.0 - smoothstep(taper - 0.08, taper + 0.02, abs(vUv.y - 0.5) * 2.0);
        if (edge < 0.05) discard;
        float nLen = length(vNormalWorld);
        vec3 n = nLen > 1e-5 ? (vNormalWorld / nLen) : vec3(0.0, 1.0, 0.0);
        float lit = 0.42 + 0.58 * abs(dot(n, normalize(sunDir)));
        vec3 col = cloth * lit;
        gl_FragColor = vec4(clamp(max(col, vec3(0.0)), vec3(0.0), vec3(2.8)), edge * 0.92);
      }`,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: false,
  });

  // Anchor ribbons flush against the outer face of the +X monolith crown (avoiding the central heart gap)
  const ribbonHeights = [10.6, 9.2, 7.8];
  const ribbonLengths = [7.8, 6.2, 4.9];
  for (let i = 0; i < ribbonHeights.length; i++) {
    const geo = new THREE.PlaneGeometry(ribbonLengths[i], 0.92, 16, 2);
    geo.translate(ribbonLengths[i] * 0.5, 0, 0);
    const ribbon = new THREE.Mesh(geo, ribbonMat);
    ribbon.name = `survey-ribbon-${landmark.id}-${i}`;
    ribbon.position.set(2.75, ribbonHeights[i], 0);
    ribbon.rotation.y = i * 0.16 - 0.12;
    group.add(ribbon);
  }

  // Load authored Blender beacon.glb hardware asynchronously when in browser runtime
  if (typeof document !== "undefined" && typeof fetch !== "undefined") {
    const loader = createGltfLoader();
    loader.load(
      "/assets/beacon.glb",
      (gltf) => {
        const model = gltf.scene;
        if (!group.parent) {
          model.traverse((node) => {
            if (node instanceof THREE.Mesh) {
              node.geometry?.dispose();
              const mats = Array.isArray(node.material) ? node.material : [node.material];
              for (const mat of mats) mat?.dispose();
            }
          });
          return;
        }
        const bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        const maxH = Math.max(size.y, 0.1);
        const scale = 12.2 / maxH;
        model.scale.setScalar(scale);
        const scaledBox = new THREE.Box3().setFromObject(model);
        model.position.y -= scaledBox.min.y;
        model.traverse((node) => {
          if (node instanceof THREE.Mesh) {
            node.frustumCulled = true;
            node.castShadow = true;
            node.receiveShadow = true;
          }
        });
        model.name = `survey-beacon-glb-${landmark.id}`;
        group.add(model);
      },
      undefined,
      () => {},
    );
  }

  return group;
}
