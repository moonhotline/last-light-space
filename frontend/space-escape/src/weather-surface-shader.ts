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

const FRAGMENT_WEATHER_HELPERS = /* glsl */ `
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
  vec3 w = pow( abs( wn ), vec3( 4.0 ) );
  w /= max( w.x + w.y + w.z, 1e-4 );
  float nx = wsNoise2( wp.yz * 0.28 );
  float ny = wsNoise2( wp.xz * 0.28 );
  float nz = wsNoise2( wp.xy * 0.28 );
  float macroN = nx * w.x + ny * w.y + nz * w.z;
  float mx = wsNoise2( wp.yz * 1.45 + 11.3 );
  float my = wsNoise2( wp.xz * 1.45 - 7.1 );
  float mz = wsNoise2( wp.xy * 1.45 + 4.7 );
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
    ? "wsSnowMask *= 1.0 - smoothstep( 0.04, 0.25, vRiftGlow );"
    : "";

  return /* glsl */ `
#include <color_fragment>
vec3 wsN = length( vWeatherWorldNormal ) > 1e-4 ? normalize( vWeatherWorldNormal ) : vec3( 0.0, 1.0, 0.0 );
float wsTriDetail = wsTriplanarDetail( vWeatherWorldPos, wsN );

// 1. Triplanar macro/micro breakup on steep cliffs (prevents UV stretching)
float wsCliffMask = 1.0 - smoothstep( 0.35, 0.58, wsN.y );
float wsStrata = 0.5 + 0.5 * sin( vWeatherWorldPos.y * 0.65 + wsTriDetail * 5.2 );
float wsBreakup = mix( 0.84, 1.16, wsTriDetail ) * mix( 1.0, 0.88 + 0.24 * wsStrata, wsCliffMask );
diffuseColor.rgb *= mix( 1.0, wsBreakup, 0.36 + wsCliffMask * 0.54 );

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
`;
}

const ROUGHNESS_FRAGMENT_CHUNK = /* glsl */ `
#include <roughnessmap_fragment>
float wsWetRough = mix( roughnessFactor, 0.08, wsPuddleMask );
wsWetRough = mix( wsWetRough, min( wsWetRough, 0.36 ), wsWet * ( 1.0 - wsPuddleMask ) * 0.65 );
roughnessFactor = mix( wsWetRough, 0.58, wsSnowMask );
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
if ( vRiftGlow > 0.02 ) {
  float pulse = 0.85 + 0.15 * sin( uRiftTime * 1.9 + vRiftGlow * 6.0 );
  vec3 lavaEmit = mix( vec3( 1.0, 0.26, 0.04 ), vec3( 1.0, 0.72, 0.24 ), clamp( vRiftGlow, 0.0, 1.0 ) );
  totalEmissiveRadiance += lavaEmit * vRiftGlow * pulse * 2.3;
}
`;

/**
 * Safely attach weather-reactive surface snow, rain wetness/puddles, rain ripples,
 * and triplanar cliff detail breakup to any `THREE.MeshStandardMaterial`.
 * Preserves geothermal `aRiftGlow` emissive pulsing when `riftTimeUniform` is passed.
 */
export function enhanceTerrainWeatherShader(
  material: THREE.MeshStandardMaterial,
  uniforms: WeatherSurfaceUniforms,
  riftTimeUniform?: { value: number },
): void {
  const hasRift = Boolean(riftTimeUniform);
  material.customProgramCacheKey = () =>
    hasRift ? "weather-surface-shader-v1-rift" : "weather-surface-shader-v1";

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

    const fragmentCommonDecl = hasRift
      ? `#include <common>\nuniform float uRiftTime;\nvarying float vRiftGlow;\n${FRAGMENT_WEATHER_HELPERS}`
      : `#include <common>\n${FRAGMENT_WEATHER_HELPERS}`;

    let fragmentShader = shader.fragmentShader
      .replace("#include <common>", fragmentCommonDecl)
      .replace("#include <color_fragment>", buildColorFragmentChunk(hasRift))
      .replace("#include <roughnessmap_fragment>", ROUGHNESS_FRAGMENT_CHUNK)
      .replace("#include <normal_fragment_maps>", NORMAL_RIPPLE_FRAGMENT_CHUNK);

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
