/**
 * Weather-Reactive PBR Terrain Surface Shader Enhancement (Three.js r185 WebGL2).
 *
 * Injects zero-extra-VRAM procedural world-space shading into `MeshStandardMaterial`:
 *  1. World-space slope snow accumulation (`worldNormal.y > 0.45`) with sunlit micro-sparkle.
 *  2. Rain wetness darkening, flat-surface puddle sheen (`roughness -> 0.08`), and rain ripple
 *     view-space micro-normal perturbation.
 *  3. Procedural triplanar macro/micro cliff breakup (`worldNormal.y < 0.55`) to prevent UV stretching.
 *  4. Preserves existing geothermal lava fissure `aRiftGlow` emissive pulsing when enabled.
 */

import * as THREE from "three";

export interface WeatherSurfaceUniforms {
  uSnowCover: { value: number };
  uWetness: { value: number };
  uNightFactor: { value: number };
  uWindTime: { value: number };
  uWindVec: { value: THREE.Vector2 };
  uSunDir: { value: THREE.Vector3 };
}

export function createWeatherSurfaceUniforms(): WeatherSurfaceUniforms {
  return {
    uSnowCover: { value: 0.16 },
    uWetness: { value: 0.06 },
    uNightFactor: { value: 0.0 },
    uWindTime: { value: 0.0 },
    uWindVec: { value: new THREE.Vector2(1, 0) },
    uSunDir: { value: new THREE.Vector3(-0.55, 0.72, -0.42).normalize() },
  };
}

export interface WeatherSurfaceOptions {
  albedoMean?: THREE.Vector3;
}

const FRAGMENT_WEATHER_HELPERS = /* glsl */ `
const mat2 WS_ROT2 = mat2( 0.80, 0.60, -0.60, 0.80 );
uniform float uSnowCover;
uniform float uWetness;
uniform float uNightFactor;
uniform float uWindTime;
uniform vec2 uWindVec;
uniform vec3 uSunDir;
varying vec3 vWeatherWorldPos;
varying vec3 vWeatherWorldNormal;

float wsHash21( vec2 p ) {
  p = fract( p * vec2( 123.34, 456.21 ) );
  p += dot( p, p + 45.32 );
  return fract( p.x * p.y );
}

float wsNoise2( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  float a = wsHash21( i );
  float b = wsHash21( i + vec2( 1.0, 0.0 ) );
  float c = wsHash21( i + vec2( 0.0, 1.0 ) );
  float d = wsHash21( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}

float wsTriplanarDetail( vec3 wp, vec3 wn ) {
  vec3 w = max( abs( wn ), vec3( 1e-4 ) );
  w = w * w;
  w = w * w;
  w /= max( w.x + w.y + w.z, 1e-4 );
  float nx = wsNoise2( wp.yz * 0.28 );
  float ny = wsNoise2( wp.xz * 0.28 );
  float nz = wsNoise2( wp.xy * 0.28 );
  float macroN = nx * w.x + ny * w.y + nz * w.z;
  float mx = wsNoise2( WS_ROT2 * wp.yz * 0.92 + 11.3 );
  float my = wsNoise2( WS_ROT2 * wp.xz * 0.92 - 7.1 );
  float mz = wsNoise2( WS_ROT2 * wp.xy * 0.92 + 4.7 );
  float microN = mx * w.x + my * w.y + mz * w.z;
  return macroN * 0.62 + microN * 0.38;
}

vec2 wsRainRipples( vec2 xz, float t ) {
  vec2 cell = floor( xz * 1.65 );
  vec2 f = fract( xz * 1.65 ) - 0.5;
  float h = wsHash21( cell );
  float phase = fract( t * ( 1.15 + h * 0.55 ) + h );
  float r = length( f );
  float ring = sin( ( r - phase * 0.48 ) * 44.0 ) * exp( -r * 7.5 ) * ( 1.0 - phase );
  vec2 dir = r > 1e-4 ? f / r : vec2( 0.0 );
  return dir * ring * smoothstep( 0.48, 0.08, r );
}

float wsFbm2( vec2 p ) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2( 0.8, 0.6, -0.6, 0.8 );
  for ( int i = 0; i < 4; i++ ) {
    v += amp * wsNoise2( p );
    p = rot * p * 2.04 + vec2( 17.3, 9.2 );
    amp *= 0.5;
  }
  return v;
}

// Sharp tectonic Voronoi crack distance (0.0 on plate seam, 1.0 inside cooled basalt plate)
float wsVoronoiCrack( vec2 p ) {
  vec2 n = floor( p );
  vec2 f = fract( p );
  float md1 = 8.0;
  float md2 = 8.0;
  for ( int j = -1; j <= 1; j++ ) {
    for ( int i = -1; i <= 1; i++ ) {
      vec2 g = vec2( float( i ), float( j ) );
      vec2 o = vec2(
        wsHash21( n + g ),
        wsHash21( n + g + vec2( 31.7, 17.3 ) )
      );
      vec2 r = g + o - f;
      float d = dot( r, r );
      if ( d < md1 ) {
        md2 = md1;
        md1 = d;
      } else if ( d < md2 ) {
        md2 = d;
      }
    }
  }
  return sqrt( max( 0.0, md2 ) ) - sqrt( max( 0.0, md1 ) );
}
`;

const VERTEX_WORLD_POS_CHUNK = /* glsl */ `
#include <worldpos_vertex>
vec4 wsWeatherPos = vec4( transformed, 1.0 );
vec3 wsWeatherNormObj = objectNormal;
#ifdef USE_BATCHING
  wsWeatherPos = batchingMatrix * wsWeatherPos;
  wsWeatherNormObj = mat3( batchingMatrix ) * wsWeatherNormObj;
#endif
#ifdef USE_INSTANCING
  wsWeatherPos = instanceMatrix * wsWeatherPos;
  wsWeatherNormObj = mat3( instanceMatrix ) * wsWeatherNormObj;
#endif
wsWeatherPos = modelMatrix * wsWeatherPos;
vWeatherWorldPos = wsWeatherPos.xyz;
vWeatherWorldNormal = normalize( mat3( modelMatrix ) * wsWeatherNormObj );
`;

function buildColorFragmentChunk(hasRift: boolean): string {
  const riftSuppress = hasRift
    ? `
float wsRiftBasalt = smoothstep( 0.05, 0.32, vRiftGlow ) * smoothstep( 0.45, 0.78, wsN.y );
wsSnowMask *= 1.0 - smoothstep( 0.03, 0.22, vRiftGlow + ( wsTriDetail - 0.5 ) * 0.14 );
`
    : "float wsRiftBasalt = 0.0;";
  const riftBasaltTint = hasRift
    ? `
if ( wsRiftBasalt > 0.01 ) {
  vec3 basaltCrust = mix( vec3( 0.035, 0.04, 0.048 ), vec3( 0.095, 0.098, 0.11 ), wsTriDetail );
  diffuseColor.rgb = mix( diffuseColor.rgb, basaltCrust, wsRiftBasalt * 0.94 );
}
`
    : "";

  return /* glsl */ `
#include <color_fragment>
vec3 wsN = length( vWeatherWorldNormal ) > 1e-4 ? normalize( vWeatherWorldNormal ) : vec3( 0.0, 1.0, 0.0 );
float wsTriDetail = wsTriplanarDetail( vWeatherWorldPos, wsN );

// 1. Triplanar macro/micro breakup + subtle slope-cavity AO on steep cliffs
float wsCliffMask = 1.0 - smoothstep( 0.35, 0.58, wsN.y );
float wsStrata = 0.5 + 0.5 * sin( vWeatherWorldPos.y * 0.65 + wsTriDetail * 5.2 );
float wsBreakup = mix( 0.84, 1.16, wsTriDetail ) * mix( 1.0, 0.88 + 0.24 * wsStrata, wsCliffMask );
float wsCavityAo = mix( 1.0, 0.78 + 0.22 * wsTriDetail, wsCliffMask * 0.65 );
diffuseColor.rgb *= mix( 1.0, wsBreakup, 0.36 + wsCliffMask * 0.54 ) * wsCavityAo;

// 2. Rain wetness darkening & flat puddle mask
float wsWet = clamp( uWetness, 0.0, 1.0 );
float wsPuddleNoise = wsNoise2( vWeatherWorldPos.xz * 0.085 + 3.7 ) * 0.65
                    + wsNoise2( vWeatherWorldPos.xz * 0.31 - 8.2 ) * 0.35;
float wsFlatMask = smoothstep( 0.72, 0.94, wsN.y );
float wsPuddleMask = wsWet * wsFlatMask * smoothstep( 0.24, 0.66, wsPuddleNoise + wsWet * 0.30 );
float wsPorousDarken = mix( 1.0, 0.58, max( wsPuddleMask, wsWet * 0.52 ) );
diffuseColor.rgb *= wsPorousDarken;

// 3. World-space upward slope snow accumulation + sunlit micro-sparkle
float wsSnowCov = clamp( uSnowCover, 0.0, 1.0 );
float wsSnowNoise = wsNoise2( vWeatherWorldPos.xz * 0.065 ) * 0.60
                  + wsNoise2( vWeatherWorldPos.xz * 0.38 + 5.1 ) * 0.40;
float wsSlopeThresh = mix( 0.86, 0.45, wsSnowCov );
float wsSnowMask = smoothstep(
  wsSlopeThresh - 0.10,
  wsSlopeThresh + 0.18,
  wsN.y + ( wsSnowNoise - 0.45 ) * 0.26
) * smoothstep( 0.02, 0.16, wsSnowCov );
${riftSuppress}
vec3 wsSnowAlbedo = mix( vec3( 0.80, 0.88, 0.96 ), vec3( 0.94, 0.97, 1.0 ), wsTriDetail );
float wsSparkleSeed = wsHash21( floor( vWeatherWorldPos.xz * 4.5 + vWeatherWorldPos.y * 2.0 ) );
vec3 wsSunNorm = length( uSunDir ) > 1e-4 ? normalize( uSunDir ) : vec3( 0.0, 1.0, 0.0 );
float wsSunGlint = max( 0.0, dot( wsN, wsSunNorm ) );
float wsSparkle = step( 0.965, wsSparkleSeed ) * wsSnowMask * ( 0.35 + 0.65 * wsSunGlint ) * ( 1.0 - clamp( uNightFactor, 0.0, 1.0 ) * 0.65 );
diffuseColor.rgb = mix( diffuseColor.rgb, wsSnowAlbedo + vec3( wsSparkle * 0.28 ), wsSnowMask * 0.92 );
${riftBasaltTint}
`;
}

const ROUGHNESS_FRAGMENT_CHUNK = /* glsl */ `
#include <roughnessmap_fragment>
float wsWetRough = mix( roughnessFactor, 0.08, wsPuddleMask );
wsWetRough = mix( wsWetRough, min( wsWetRough, 0.42 ), wsWet * ( 1.0 - wsPuddleMask ) * 0.72 );
roughnessFactor = mix( wsWetRough, 0.58, wsSnowMask );
roughnessFactor = mix( roughnessFactor, mix( 0.32, 0.72, wsTriDetail ), wsRiftBasalt * 0.85 );
// Specular AA (Toksvig-style normal-derivative variance): suppresses far-field shimmer
// independently of spatial upscaling (FSR 1.0 cannot solve temporal shimmer).
vec3 wsDndx = dFdx( wsN );
vec3 wsDndy = dFdy( wsN );
float wsNormalVar = clamp( 0.38 * ( dot( wsDndx, wsDndx ) + dot( wsDndy, wsDndy ) ), 0.0, 0.22 );
roughnessFactor = clamp( sqrt( roughnessFactor * roughnessFactor + wsNormalVar ), 0.06, 1.0 );
`;

const NORMAL_RIPPLE_FRAGMENT_CHUNK = /* glsl */ `
#include <normal_fragment_maps>
float wsRippleAmt = wsPuddleMask * ( 1.0 - wsSnowMask );
if ( wsRippleAmt > 0.02 ) {
  vec2 wsRipA = wsRainRipples( vWeatherWorldPos.xz + uWindVec * 0.08, uWindTime );
  vec2 wsRipB = wsRainRipples( vWeatherWorldPos.xz * 1.37 + vec2( 7.3, -4.1 ), uWindTime * 1.18 + 0.37 );
  vec2 wsRip = ( wsRipA + wsRipB * 0.7 ) * 0.14 * wsRippleAmt;
  vec3 wsRipView = mat3( viewMatrix ) * vec3( wsRip.x, 0.0, wsRip.y );
  normal = normalize( normal + wsRipView );
}
`;

const RIFT_EMISSIVE_FRAGMENT_CHUNK = /* glsl */ `
#include <emissivemap_fragment>
if ( vRiftGlow > 0.04 ) {
  float slopeGate = smoothstep( 0.52, 0.84, wsN.y );
  float heatZone = smoothstep( 0.06, 0.62, vRiftGlow ) * slopeGate;
  if ( heatZone > 0.01 ) {
    // Domain-warped tectonic magma flow across cooled pahoehoe basalt plates
    vec2 lavaUv = vWeatherWorldPos.xz * 0.14;
    vec2 flowDrift = vec2( uRiftTime * 0.085, -uRiftTime * 0.055 );
    vec2 warp = vec2(
      wsFbm2( lavaUv * 0.85 + flowDrift ),
      wsFbm2( lavaUv * 0.85 - flowDrift * 0.7 + vec2( 5.2, 1.3 ) )
    );
    vec2 warpedUv = lavaUv + ( warp - 0.5 ) * 1.45;

    // Crisp Voronoi basalt plate seams + secondary micro-fissures (prevents blurry vertex glow)
    float majorSeam = wsVoronoiCrack( warpedUv * 1.15 );
    float minorSeam = wsVoronoiCrack( warpedUv * 2.85 + vec2( 11.4, -6.2 ) );
    float veinMask = 1.0 - smoothstep( 0.02, 0.16 + heatZone * 0.14, majorSeam );
    float hairlineMask = ( 1.0 - smoothstep( 0.01, 0.08, minorSeam ) ) * 0.55;
    float convection = wsFbm2( warpedUv * 2.2 - flowDrift * 1.8 );
    float moltenRiver = smoothstep( 0.56 - heatZone * 0.24, 0.84, convection ) * heatZone * 0.75;

    float magmaHeat = clamp( max( veinMask, max( hairlineMask, moltenRiver ) ) * heatZone, 0.0, 1.0 );
    float pulse = 0.88 + 0.12 * sin( uRiftTime * 1.65 + warp.x * 6.283 );

    // Physical blackbody thermal gradient: deep crimson -> molten orange -> amber core (keeps basalt crisp under bloom)
    vec3 cDark = vec3( 0.28, 0.015, 0.002 );
    vec3 cOrange = vec3( 1.08, 0.16, 0.01 );
    vec3 cGold = vec3( 1.52, 0.56, 0.06 );
    vec3 cCore = vec3( 1.82, 1.12, 0.34 );
    vec3 lavaEmit = mix( cDark, cOrange, smoothstep( 0.10, 0.46, magmaHeat ) );
    lavaEmit = mix( lavaEmit, cGold, smoothstep( 0.46, 0.78, magmaHeat ) );
    lavaEmit = mix( lavaEmit, cCore, smoothstep( 0.78, 0.99, magmaHeat ) );

    totalEmissiveRadiance += lavaEmit * smoothstep( 0.06, 0.96, magmaHeat ) * pulse * 1.15;
  }
}
`;

const MAP_NORMALIZED_FRAGMENT_CHUNK = /* glsl */ `
#ifdef USE_MAP
  vec2 wsRotMapUv = WS_ROT2 * ( vMapUv * 0.57 ) + vec2( 0.37, 0.19 );
  float wsTileBlend = smoothstep( 0.32, 0.68, wsNoise2( vWeatherWorldPos.xz * 0.045 + 11.3 ) );
  vec4 wsMapA = texture2D( map, vMapUv );
  vec4 wsMapB = texture2D( map, wsRotMapUv );
  vec3 wsNormDetail = mix( wsMapA.rgb, wsMapB.rgb, wsTileBlend ) / max( uAlbedoMean, vec3( 0.02 ) );
  diffuseColor.rgb *= mix( vec3( 1.0 ), wsNormDetail, 0.78 ) * uAlbedoMean;
  diffuseColor.a *= mix( wsMapA.a, wsMapB.a, wsTileBlend );
#endif
`;

/**
 * Safely attach weather-reactive surface snow, rain wetness/puddles, rain ripples,
 * dual-scale rotated albedo detail breakup (when `options.albedoMean` is given,
 * normalizes `tex / uAlbedoMean` then re-applies `* uAlbedoMean` to preserve original mean luminance),
 * and triplanar cliff detail breakup to any `THREE.MeshStandardMaterial`.
 * Preserves geothermal `aRiftGlow` emissive pulsing when `riftTimeUniform` is passed.
 */
export function enhanceTerrainWeatherShader(
  material: THREE.MeshStandardMaterial,
  uniforms: WeatherSurfaceUniforms,
  riftTimeUniform?: { value: number },
  options?: WeatherSurfaceOptions,
): void {
  const hasRift = Boolean(riftTimeUniform);
  const hasAlbedoNorm = Boolean(options?.albedoMean);
  material.customProgramCacheKey = () =>
    `weather-surface-shader-v2${hasRift ? "-rift" : ""}${hasAlbedoNorm ? "-norm" : ""}`;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSnowCover = uniforms.uSnowCover;
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uNightFactor = uniforms.uNightFactor;
    shader.uniforms.uWindTime = uniforms.uWindTime;
    shader.uniforms.uWindVec = uniforms.uWindVec;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    if (riftTimeUniform) {
      shader.uniforms.uRiftTime = riftTimeUniform;
    }
    if (options?.albedoMean) {
      shader.uniforms.uAlbedoMean = { value: options.albedoMean.clone() };
    }

    const vertexCommonDecl = hasRift
      ? "#include <common>\nattribute float aRiftGlow;\nvarying float vRiftGlow;\nvarying vec3 vWeatherWorldPos;\nvarying vec3 vWeatherWorldNormal;"
      : "#include <common>\nvarying vec3 vWeatherWorldPos;\nvarying vec3 vWeatherWorldNormal;";

    let vertexShader = shader.vertexShader
      .replace("#include <common>", vertexCommonDecl)
      .replace("#include <worldpos_vertex>", VERTEX_WORLD_POS_CHUNK);

    if (hasRift) {
      vertexShader = vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvRiftGlow = aRiftGlow;",
      );
    }
    shader.vertexShader = vertexShader;

    const meanDecl = hasAlbedoNorm ? "\nuniform vec3 uAlbedoMean;" : "";
    const fragmentCommonDecl = hasRift
      ? `#include <common>\nuniform float uRiftTime;${meanDecl}\nvarying float vRiftGlow;\n${FRAGMENT_WEATHER_HELPERS}`
      : `#include <common>${meanDecl}\n${FRAGMENT_WEATHER_HELPERS}`;

    let fragmentShader = shader.fragmentShader
      .replace("#include <common>", fragmentCommonDecl)
      .replace("#include <color_fragment>", buildColorFragmentChunk(hasRift))
      .replace("#include <roughnessmap_fragment>", ROUGHNESS_FRAGMENT_CHUNK)
      .replace("#include <normal_fragment_maps>", NORMAL_RIPPLE_FRAGMENT_CHUNK);

    if (hasAlbedoNorm) {
      fragmentShader = fragmentShader.replace(
        "#include <map_fragment>",
        MAP_NORMALIZED_FRAGMENT_CHUNK,
      );
    }

    if (hasRift) {
      fragmentShader = fragmentShader.replace(
        "#include <emissivemap_fragment>",
        RIFT_EMISSIVE_FRAGMENT_CHUNK,
      );
    }
    shader.fragmentShader = fragmentShader;
  };

  material.needsUpdate = true;
}
