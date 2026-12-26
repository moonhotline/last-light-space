/**
 * Planetary Cloud Sea (cloud_sea) Procedural 3D Shaders & Storm-Eye Landmark.
 *
 * Ports C2-continuous quintic value noise, Pythagorean 3-4-5 orthogonal rotated fBM,
 * two-level nested domain warping with diagonal decoupling, multi-field (f/q/r)
 * 7-stop palette interpolation (Emerald Jade Cloud Sea <-> Obsidian Crimson-Gold),
 * tangent-space finite-difference micro-relief with fake height AO, and
 * fwidth-antialiased 24K gilded kintsugi contour veins into seamless 3D spherical GLSL.
 *
 * Outputs strictly linear HDR into EffectComposer's HalfFloatType target so
 * UnrealBloomPass blooms golden specular crests and OutputPass owns ACES + sRGB.
 */

import * as THREE from "three";
import {
  celestialSurfaceRadiusAt,
  landmarkPosition,
  type CelestialBody,
  type CelestialLandmark,
} from "../shared/celestial";

export const CLOUD_SEA_BIOME_INDEX = 10;

/** Pure GLSL fragment library embedded into buildProceduralPlanetMaterial for biome 10. */
export const CLOUD_SEA_GLSL_HELPERS = /* glsl */ `
// ---- Planetary Cloud Sea (biome 10) seamless 3D GLSL library ----
vec3 csSafeNorm(vec3 v) {
  float len = length(v);
  return len > 1e-5 ? (v / len) : vec3(0.0, 1.0, 0.0);
}

// Trig-free 3D hash (Dave Hoskins style, immune to precision loss across large offsets)
float csHash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

// C2-continuous quintic Hermite 3D value noise (zero 1st & 2nd derivatives at lattice boundaries)
float csNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = csHash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = csHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = csHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = csHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = csHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = csHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = csHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = csHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

// Exact 3D Pythagorean 3-4-5 orthogonal rotation matrix: R_x(3-4-5) * R_z(3-4-5)
// Column-major: M^T * M = I, det(M) = +1. Breaks axial banding across all 3 axes with zero trig.
const mat3 CS_ROT3 = mat3(
   0.80,  0.48,  0.36,
  -0.60,  0.64,  0.48,
   0.00, -0.60,  0.80
);

// Normalized 2-octave rotated fBM (used for lightweight differential relief taps)
float csFbm2Rot(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 2; i++) {
    sum += amp * csNoise3(p);
    p = CS_ROT3 * (p * 2.02) + vec3(13.7, 9.2, 5.4);
    amp *= 0.5;
  }
  return sum / 0.75;
}

// Normalized 3-octave rotated fBM (depth-decoupling warp channel & secondary cloud strata)
float csFbm3Rot(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += amp * csNoise3(p);
    p = CS_ROT3 * (p * 2.02) + vec3(13.7, 9.2, 5.4);
    amp *= 0.5;
  }
  return sum / 0.875;
}

// Normalized 4-octave 3-4-5 rotated fBM (intermediate domain-warping fields q and r, centered at 0.5)
float csFbm4Rot(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * csNoise3(p);
    p = CS_ROT3 * (p * 2.02) + vec3(13.7, 9.2, 5.4);
    amp *= 0.5;
  }
  return sum / 0.9375;
}

// Normalized 6-octave 3-4-5 rotated fBM (primary height field f with fine cirrus billow detail)
float csFbm6Custom(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 6; i++) {
    sum += amp * csNoise3(p);
    p = CS_ROT3 * (p * 2.03) + vec3(13.7, 9.2, 5.4);
    amp *= 0.5;
  }
  return sum / 0.984375;
}

// Differential planetary super-rotation (equatorial belts flow smoothly faster than poles)
vec3 csZonalShear(vec3 unitDir, float time, float seedVal) {
  float latWeight = 0.58 + 0.42 * (1.0 - unitDir.y * unitDir.y);
  float angle = time * 0.018 * latWeight + seedVal * 0.31;
  float ca = cos(angle);
  float sa = sin(angle);
  return vec3(
    unitDir.x * ca - unitDir.z * sa,
    unitDir.y,
    unitDir.x * sa + unitDir.z * ca
  );
}

// 7-stop linear HDR palette interpolation calibrated for ACES Filmic + Bloom threshold 1.18:
// Jewel-deep Emerald Jade Cloud Sea <-> Rich Obsidian Crimson-Gold Storm
vec3 csPaletteColor(int stopIdx, float palMix) {
  vec3 jade;
  vec3 obs;
  if (stopIdx == 0) {
    jade = vec3(0.004, 0.014, 0.028);  // colVoid: deep sapphire-ink abyss
    obs  = vec3(0.004, 0.003, 0.006);  // colVoid: pure obsidian void
  } else if (stopIdx == 1) {
    jade = vec3(0.010, 0.068, 0.088);  // colDeep: deep submerged teal-jade
    obs  = vec3(0.068, 0.010, 0.008);  // colDeep: oxblood ember lacquer
  } else if (stopIdx == 2) {
    jade = vec3(0.028, 0.215, 0.205);  // colMid: saturated imperial emerald-jade
    obs  = vec3(0.295, 0.032, 0.014);  // colMid: lacquer vermilion-crimson
  } else if (stopIdx == 3) {
    jade = vec3(0.115, 0.435, 0.395);  // colLight: luminous celadon-turquoise silk
    obs  = vec3(0.640, 0.165, 0.028);  // colLight: molten cinnabar-amber
  } else if (stopIdx == 4) {
    jade = vec3(0.560, 0.595, 0.525);  // colCream: sunlit warm ivory ridge crests
    obs  = vec3(0.760, 0.520, 0.240);  // colCream: warm gilded champagne crests
  } else if (stopIdx == 5) {
    jade = vec3(0.003, 0.009, 0.018);  // inkCrevice: deep sumi cloud trench
    obs  = vec3(0.002, 0.002, 0.004);  // inkCrevice: obsidian lacquer seam
  } else {
    jade = vec3(1.000, 0.680, 0.180);  // goldLeaf: rich saturated 24K gold
    obs  = vec3(1.000, 0.540, 0.110);  // goldLeaf: imperial fiery red-gold
  }
  return mix(jade, obs, clamp(palMix, 0.0, 1.0));
}

// Evaluate seamless 3D planetary cloud sea with nested domain warping, relief shading & gilded veins
vec3 csShadeCloudSea(
  vec3 unitDir,
  vec3 baseN,
  vec3 viewDir,
  vec3 sunDir,
  float time,
  float seedVal,
  float paletteMix
) {
  vec3 sheared = csZonalShear(unitDir, time, seedVal);
  vec3 sp = sheared * 2.25 + vec3(seedVal * 0.43, -seedVal * 0.27, seedVal * 0.61);

  // Counter-flowing 3D advection vectors decouple axes against 45-degree diagonal collapse
  vec3 flow1 = vec3(time * 0.024, time * 0.009, -time * 0.016);
  vec3 flow2 = vec3(-time * 0.019, time * 0.014, time * 0.012);
  vec3 flow3 = vec3(time * 0.011, -time * 0.021, time * 0.018);

  // Level 1 nested domain warp field q (independent offsets + counter-flow prevent diagonal collapse)
  vec3 q = vec3(
    csFbm4Rot(sp + flow1),
    csFbm4Rot(sp + vec3(5.2, 1.3, 2.8) - flow2),
    csFbm3Rot(sp + vec3(-3.7, 7.1, 4.4) + flow3)
  );
  vec3 qCentered = (q - 0.5) * 1.65;

  // Level 2 nested domain warp field r (centered around zero so pattern never drifts off origin)
  vec3 r = vec3(
    csFbm4Rot(sp + qCentered + vec3(1.7, 9.2, -3.4) + flow2 * 0.62),
    csFbm4Rot(sp + qCentered + vec3(8.3, 2.8, 5.1) - flow1 * 0.54),
    csFbm3Rot(sp + qCentered + vec3(-4.1, 6.4, 9.7) + flow3 * 0.48)
  );
  vec3 rCentered = (r - 0.5) * 1.52;

  // Final warped domain & 6-octave billowing height field f
  vec3 dom = sp + rCentered;
  float f = csFbm6Custom(dom + flow1 * 0.22);

  // Organic macro twilight/storm-band blend: keeps planet predominantly Emerald Jade Cloud Sea
  // while weaving subtle Obsidian Crimson-Gold storm fronts near dusk/equatorial bands
  float ndlMacro = dot(baseN, sunDir);
  float duskFront = (1.0 - smoothstep(-0.35, 0.35, ndlMacro)) * smoothstep(0.38, 0.80, q.z);
  float localPalMix = clamp(paletteMix + duskFront * (1.0 - abs(paletteMix * 2.0 - 1.0) * 0.85) * 0.38, 0.0, 1.0);
  if (paletteMix <= 0.001) localPalMix = 0.0;
  else if (paletteMix >= 0.999) localPalMix = 1.0;

  vec3 colVoid    = csPaletteColor(0, localPalMix);
  vec3 colDeep    = csPaletteColor(1, localPalMix);
  vec3 colMid     = csPaletteColor(2, localPalMix);
  vec3 colLight   = csPaletteColor(3, localPalMix);
  vec3 colCream   = csPaletteColor(4, localPalMix);
  vec3 inkCrevice = csPaletteColor(5, localPalMix);
  vec3 goldTint   = csPaletteColor(6, localPalMix);

  // Multi-field layered coloring using f, q, and r simultaneously (never flat single-ramp shading)
  // Keep deep emerald/obsidian valleys dominant so cream cloud tops read as sculptural sunlit peaks
  vec3 col = mix(colVoid, colDeep, smoothstep(0.22, 0.56, f));
  col = mix(col, colMid, smoothstep(0.56, 1.15, f + q.x * 0.68));
  col = mix(col, colLight, smoothstep(0.26, 0.62, r.x * f * 1.42));

  // Crisp sunlit ivory/champagne crests restricted to highest swirling ridge billows (~20% coverage)
  float cloudCrest = smoothstep(0.58, 0.88, q.y * 0.48 + f * 0.60);
  col = mix(col, colCream, cloudCrest * (0.42 + 0.48 * smoothstep(0.36, 0.86, r.x)));

  // Carve deep ink crevices along r.y valleys so swirling cloud banks pop with resin-thick 3D depth
  float crevice = 1.0 - smoothstep(0.18, 0.52, r.y);
  col = mix(col, inkCrevice, crevice * 0.86);

  // Orthonormal tangent frame on the unit sphere (safe against polar singularities)
  vec3 refAxis = abs(baseN.y) < 0.96 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 tAxis = csSafeNorm(cross(refAxis, baseN));
  vec3 bAxis = cross(baseN, tAxis);

  // 3D height-field finite-difference micro-relief using fast 2-octave taps (saves 2x fbm6 cost)
  float domDeriv = max(length(fwidth(dom)), 1e-4);
  float eps = clamp(max(0.014, domDeriv * 0.85), 0.014, 0.065);
  float h0 = csFbm2Rot(dom * 1.12 + vec3(0.7, -0.4, 0.3));
  float hx = csFbm2Rot((dom + tAxis * eps) * 1.12 + vec3(0.7, -0.4, 0.3));
  float hy = csFbm2Rot((dom + bAxis * eps) * 1.12 + vec3(0.7, -0.4, 0.3));
  vec2 grad = vec2(hx - h0, hy - h0) / eps;
  vec3 reliefN = csSafeNorm(baseN - (tAxis * grad.x + bAxis * grad.y) * 0.68);

  // Blinn-Phong relief lighting with atmospheric scattering wrap & fake height AO
  vec3 halfVec = csSafeNorm(sunDir + viewDir);
  float ndl = dot(reliefN, sunDir);
  float wrapDiff = smoothstep(-0.24, 0.88, ndl);
  float diff = clamp(ndl * 0.5 + 0.5, 0.0, 1.0);
  float spec = pow(max(dot(reliefN, halfVec), 0.0) + 1e-4, 56.0) * wrapDiff;
  float ndv = clamp(dot(baseN, viewDir), 0.0, 1.0);
  float fresnel = pow(max(1.0 - ndv, 0.0) + 1e-4, 3.6);
  float backScatter = pow(max(dot(viewDir, -sunDir), 0.0) + 1e-4, 2.5);
  float ao = 0.42 + 0.58 * smoothstep(0.12, 0.74, f);

  // Gentle cool fill preserves sculpted cloud canyon legibility across the dark hemisphere
  vec3 fillDir = csSafeNorm(vec3(-sunDir.x * 0.72, 0.55, -sunDir.z * 0.72));
  float fillDiff = max(dot(reliefN, fillDir), 0.0) * 0.16;

  vec3 shaded = col * ao * (0.14 + 0.94 * wrapDiff + fillDiff);
  // Silky cloud-top sheen highlight kept cleanly under bloom threshold
  shaded += mix(colLight, colCream, 0.55) * spec * (0.28 + 0.24 * cloudCrest);
  // Crisp surface-hugging atmospheric Fresnel rim (replaces detached fishbowl sphere shell!)
  vec3 rimTint = mix(vec3(0.22, 0.78, 0.72), vec3(1.0, 0.64, 0.24), localPalMix * 0.68 + backScatter * 0.42);
  shaded += rimTint * fresnel * (0.28 + 0.54 * wrapDiff + 0.48 * backScatter);

  // Subtle Hubble-style nebula cliff ember in deep twilight cloud canyons
  float cliffWave = smoothstep(0.46, 0.84, r.y * 0.55 + f * 0.45);
  float nightMask = 1.0 - smoothstep(-0.18, 0.40, ndlMacro);
  vec3 nebulaEmber = mix(vec3(0.035, 0.22, 0.26), vec3(0.38, 0.11, 0.05), localPalMix) * cliffWave * nightMask * 0.28;
  shaded += nebulaEmber;

  // Dual periodic 24K gilded kintsugi contour lines with fwidth anti-aliasing (zero moire fizz!)
  float phaseA = r.y * 2.15 + f * 1.35 + 0.12;
  float phaseB = q.x * 1.65 - r.x * 1.25 + f * 0.90 + 0.37;
  float contourA = abs(fract(phaseA) - 0.5);
  float contourB = abs(fract(phaseB) - 0.5);

  float widthMod = 0.65 + 0.75 * q.x;
  float fwA = max(fwidth(phaseA), 1e-4);
  float fwB = max(fwidth(phaseB), 1e-4);
  // Clamp sharpness strictly against Nyquist rate (fw) and fade sub-pixel contours at orbit range
  float sharpA = min(98.0 / widthMod, 1.75 / fwA);
  float sharpB = min(132.0 / widthMod, 1.95 / fwB);
  float aaFadeA = 1.0 - smoothstep(0.14, 0.44, fwA);
  float aaFadeB = 1.0 - smoothstep(0.11, 0.36, fwB);

  float goldLineA = exp(-contourA * sharpA) * aaFadeA;
  float goldLineB = exp(-contourB * sharpB) * aaFadeB * 0.56;
  // Recessed dark kintsugi trench surrounding the primary gold filigree
  float goldShadow = exp(-contourA * (sharpA * 0.28)) * aaFadeA;
  shaded *= (1.0 - goldShadow * 0.68 * (1.0 - goldLineA));

  // Fine gold-leaf powder grain (anti-aliased at distance so glitter never strobes)
  float dustFade = 1.0 - smoothstep(0.03, 0.14, domDeriv);
  float goldDust = mix(0.92, 0.68 + 0.64 * csNoise3(dom * 36.0), dustFade);
  float goldMask = clamp((goldLineA + goldLineB) * goldDust, 0.0, 1.0);

  // Preserve rich warm linear HDR peaks (> 1.18) on gilded crests so Bloom wraps them in molten gold
  float goldSheen = pow(max(dot(reliefN, halfVec), 0.0) + 1e-4, 28.0);
  float goldKey = 0.28 + 0.90 * diff + 0.34 * wrapDiff;
  vec3 goldBase = goldTint * (0.72 * goldKey);
  vec3 goldSpec = mix(goldTint, vec3(1.0, 0.90, 0.62), 0.28) * (goldSheen * 3.8 + fresnel * 1.45 + 0.72 * wrapDiff);
  vec3 goldColor = mix(goldBase, goldBase + goldSpec, 0.65 + 0.35 * dustFade);

  vec3 finalCol = mix(shaded, goldColor, goldMask);
  finalCol += goldTint * goldLineA * goldSheen * 1.65;

  // Guard against NaN/Inf without clamping out HDR peaks (> 1.18) needed by UnrealBloomPass
  return clamp(max(finalCol, vec3(0.0)), vec3(0.0), vec3(7.5));
}
`;

export interface CloudSeaUpperDeckOptions {
  seed?: number;
  opacity?: number;
  tint?: number;
}

/**
 * Airy translucent upper cloud-sea wisp deck hugging closely at 1.045 * R (zero fishbowl gap).
 * Counter-rotates to create authentic 3D parallax depth and backlit silver-gold scattering.
 */
export function buildCloudSeaUpperDeckMaterial(options: CloudSeaUpperDeckOptions = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      opacity: { value: options.opacity ?? 0.32 },
      seed: { value: ((options.seed ?? 8191) % 997) * 0.173 },
      tint: { value: new THREE.Color(options.tint ?? 0xd8f0ea) },
      goldTint: { value: new THREE.Color(0xf6b952) },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        vUnit = normalize(position);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float time;
      uniform float opacity;
      uniform float seed;
      uniform vec3 tint;
      uniform vec3 goldTint;
      uniform vec3 sunDir;
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;

      float csDeckHash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.zyx + 31.32);
        return fract((p.x + p.y) * p.z);
      }
      float csDeckNoise3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(
          mix(
            mix(csDeckHash31(i), csDeckHash31(i + vec3(1.0, 0.0, 0.0)), u.x),
            mix(csDeckHash31(i + vec3(0.0, 1.0, 0.0)), csDeckHash31(i + vec3(1.0, 1.0, 0.0)), u.x),
            u.y
          ),
          mix(
            mix(csDeckHash31(i + vec3(0.0, 0.0, 1.0)), csDeckHash31(i + vec3(1.0, 0.0, 1.0)), u.x),
            mix(csDeckHash31(i + vec3(0.0, 1.0, 1.0)), csDeckHash31(i + vec3(1.0, 1.0, 1.0)), u.x),
            u.y
          ),
          u.z
        );
      }
      const mat3 CS_DECK_ROT = mat3(
         0.80,  0.48,  0.36,
        -0.60,  0.64,  0.48,
         0.00, -0.60,  0.80
      );
      float csDeckFbm3(vec3 p) {
        float sum = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 3; i++) {
          sum += amp * csDeckNoise3(p);
          p = CS_DECK_ROT * (p * 2.04) + vec3(11.3, 7.9, 4.1);
          amp *= 0.5;
        }
        return sum / 0.875;
      }

      void main() {
        #include <logdepthbuf_fragment>
        // Sparse counter-flowing 3D wisps leave clear windows onto the gilded jade cloud canyons
        vec3 baseP = vUnit * 2.85 + vec3(seed, -seed * 0.5, seed * 0.7);
        vec3 drift = vec3(-time * 0.022, time * 0.006, time * 0.017);
        vec3 q = vec3(
          csDeckFbm3(baseP + drift),
          csDeckFbm3(baseP + vec3(4.9, 1.7, 3.2) - drift * 0.8),
          0.5
        );
        float wisp = csDeckFbm3(baseP * 1.18 + (q - 0.5) * 1.6 + drift * 0.5);
        float density = smoothstep(0.60, 0.88, wisp);
        if (density < 0.01 || opacity < 0.005) discard;

        vec3 n = normalize(vNormalWorld);
        vec3 v = normalize(vViewDir);
        vec3 s = normalize(sunDir);
        float ndl = dot(n, s);
        float lit = smoothstep(-0.24, 0.78, ndl);
        float ndv = clamp(abs(dot(n, v)), 0.0, 1.0);
        // Gentle limb thickening without turning outer edge into a solid opaque ring
        float limbBoost = 0.70 + 0.55 * pow(max(1.0 - ndv, 0.0) + 1e-4, 2.8);
        float silver = pow(max(dot(v, -s), 0.0) + 1e-4, 3.2) * (1.0 - density * 0.5);

        vec3 shadowCol = vec3(0.015, 0.052, 0.068);
        vec3 brightCol = mix(tint, goldTint, 0.24 + 0.36 * silver) * (0.52 + 0.34 * density);
        vec3 col = mix(shadowCol, brightCol, 0.20 + 0.80 * lit) + goldTint * silver * 0.36;

        // Output linear HDR straight into EffectComposer (no inline tonemapping or sRGB conversion)
        float alpha = clamp(density * opacity * limbBoost, 0.0, 0.44);
        gl_FragColor = vec4(clamp(max(col, vec3(0.0)), vec3(0.0), vec3(3.5)), alpha);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    fog: false,
  });
}

/**
 * Seamless translucent gilded cyclone landmark ("Gilded Eye") conforming flush to the
 * cloud_sea sphere with feathered outer alpha (zero hard patch borders) and live swirl time.
 */
export function buildCloudSeaEyeLandmark(body: CelestialBody, landmark: CelestialLandmark) {
  const seg = 48;
  const patch = new THREE.PlaneGeometry(2, 2, seg, seg);
  const vertices = patch.getAttribute("position");
  const uvs = patch.getAttribute("uv");
  const normal = new THREE.Vector3().copy(landmarkPosition(body, landmark)).normalize();
  const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  const radiusSpan = landmark.size;

  for (let i = 0; i < vertices.count; i++) {
    const u = (uvs.getX(i) - 0.5) * 2;
    const v = (uvs.getY(i) - 0.5) * 2;
    const point = new THREE.Vector3(u * radiusSpan, v * radiusSpan, body.radius)
      .applyQuaternion(rotation)
      .normalize();
    const surfaceR = celestialSurfaceRadiusAt(body, point.x, point.y, point.z);
    point.multiplyScalar(surfaceR + 2.2);
    vertices.setXYZ(i, point.x, point.y, point.z);
  }
  patch.computeVertexNormals();

  const material = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      varying vec3 vNormalWorld;
      void main() {
        vUv = uv;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float time;
      uniform vec3 sunDir;
      varying vec2 vUv;
      varying vec3 vNormalWorld;

      float csEyeHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }
      float csEyeNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(
          mix(csEyeHash(i), csEyeHash(i + vec2(1.0, 0.0)), u.x),
          mix(csEyeHash(i + vec2(0.0, 1.0)), csEyeHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      void main() {
        #include <logdepthbuf_fragment>
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 0.98) discard;
        // Guard atan(0, 0) on the centered PlaneGeometry vertex (Metal/ANGLE NaN-to-Bloom hazard)
        float ang = (r > 1e-4) ? atan(p.y, p.x) : 0.0;
        float spiral = ang + (1.0 - r) * 5.2 - time * 0.28;
        vec2 sp = vec2(cos(spiral), sin(spiral)) * (1.8 + r * 3.4);
        float n = csEyeNoise(sp) * 0.65 + csEyeNoise(sp * 2.2 + vec2(4.1, 2.3)) * 0.35;

        float eyeCore = 1.0 - smoothstep(0.04, 0.24, r);
        float ringD = (r - 0.26) * 14.0;
        float goldRing = exp(-ringD * ringD) * (0.65 + 0.35 * n);
        float armMask = smoothstep(0.40, 0.85, n) * (1.0 - smoothstep(0.22, 0.94, r)) * smoothstep(0.10, 0.32, r);
        float nLen = length(vNormalWorld);
        vec3 eyeN = nLen > 1e-5 ? (vNormalWorld / nLen) : vec3(0.0, 1.0, 0.0);
        float lit = 0.24 + 0.76 * smoothstep(-0.22, 0.82, dot(eyeN, normalize(sunDir)));

        vec3 jadeArm = vec3(0.10, 0.42, 0.40) * lit;
        vec3 deepEye = vec3(0.005, 0.014, 0.026);
        vec3 goldFiligree = vec3(1.0, 0.66, 0.16) * (0.55 + 1.45 * lit);
        vec3 col = mix(jadeArm, deepEye, eyeCore);
        col += goldFiligree * goldRing;

        float alpha = clamp((armMask * 0.48 + goldRing * 0.85 + eyeCore * 0.55) * (1.0 - smoothstep(0.72, 0.96, r)), 0.0, 0.88);
        gl_FragColor = vec4(clamp(max(col, vec3(0.0)), vec3(0.0), vec3(4.5)), alpha);
      }`,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    fog: false,
  });

  const mesh = new THREE.Mesh(patch, material);
  mesh.name = `landmark-${landmark.id}`;
  mesh.userData.landmark = landmark;
  mesh.frustumCulled = true;
  return mesh;
}
