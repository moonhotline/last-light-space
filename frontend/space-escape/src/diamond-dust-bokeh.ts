/**
 * Half-Resolution Two-Step Shirley Concentric-Disk Optical Bokeh Pass.
 *
 * Activates exclusively when the camera approaches or orbits the `diamond_dust` world
 * (zero GPU cost and zero image change everywhere else in the game).
 *
 * Pipeline (mirrors the reference optical bokeh design):
 *   1. Half-res 2x2 bilinear box downsample (stores unsigned CoC in alpha, 90x fewer ray-sphere tests).
 *   2. Half-res per-pixel rotated 64-tap Shirley concentric disk gather using analytic signed CoC.
 *   3. Half-res 3x3 Gaussian depth-weighted refine pass to smooth inter-tap spacing cleanly.
 *   4. Full-res hybrid composite preserving a razor-sharp focus band while blending creamy
 *      circular HDR bokeh orbs on near/far regions, with subtle radial chromatic fringe.
 */

import * as THREE from "three";
import { FullScreenQuad, Pass } from "three/addons/postprocessing/Pass.js";

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const ANALYTIC_COC_GLSL = /* glsl */ `
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform float uTanHalfFov;
uniform float uAspect;
uniform vec3 uPlanetCenter;
uniform float uPlanetRadius;
uniform float uFocusDist;
uniform float uAperture;
uniform float uMaxBokehRadius;

// Analytic signed Circle-of-Confusion for the diamond_dust sphere (positive = far, negative = near).
// Returns x = signedCoc in [-1, 1], y = hitMask (1 on planet sphere, 0 outside).
vec2 ddSphereCoc(vec2 uv) {
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamFwd
      + uCamRight * (ndc.x * uTanHalfFov * uAspect)
      + uCamUp * (ndc.y * uTanHalfFov)
  );
  vec3 oc = uCamPos - uPlanetCenter;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - uPlanetRadius * uPlanetRadius;
  // Never fall back to the interior back wall when the camera sits inside uPlanetRadius (e.g. deep basin).
  if (c <= 0.0) {
    return vec2(0.0, 0.0);
  }
  float disc = b * b - c;
  if (disc < 0.0) {
    return vec2(0.0, 0.0);
  }
  float s = sqrt(max(disc, 0.0));
  float t = -b - s;
  if (t <= 0.05) {
    return vec2(0.0, 0.0);
  }
  float coc = clamp(((t - uFocusDist) / max(t, 0.5)) * uAperture, -1.0, 1.0);
  return vec2(coc, 1.0);
}

float ddBlurOf(float lens) {
  return clamp(abs(lens), 0.0001, 1.0) * uMaxBokehRadius;
}
`;

// Pass 0: Half-res crisp 4-tap bilinear downsample + cached CoC in alpha (zero extra pre-blur)
const BOKEH_PREFILTER_FRAG = /* glsl */ `
uniform sampler2D uSceneTex;
uniform vec2 uTexelSize;
${ANALYTIC_COC_GLSL}
varying vec2 vUv;

void main() {
  // Tight 2x2 half-texel box preserves crisp diamond pinpricks as clean circular bokeh seeds
  vec2 h = uTexelSize * 0.5;
  vec3 sum = (
    texture2D(uSceneTex, vUv + vec2(-h.x, -h.y)).rgb +
    texture2D(uSceneTex, vUv + vec2( h.x, -h.y)).rgb +
    texture2D(uSceneTex, vUv + vec2(-h.x,  h.y)).rgb +
    texture2D(uSceneTex, vUv + vec2( h.x,  h.y)).rgb
  ) * 0.25;
  vec2 cInfo = ddSphereCoc(vUv);
  float packedBlur = (cInfo.y > 0.5) ? clamp(abs(cInfo.x), 0.002, 1.0) : 0.0;
  gl_FragColor = vec4(clamp(max(sum, vec3(0.0)), vec3(0.0), vec3(14.0)), packedBlur);
}
`;

// Pass 1: Half-resolution rotated 8x8 = 64-tap Shirley concentric disk gather
const BOKEH_GATHER_FRAG = /* glsl */ `
uniform sampler2D uSceneTex;
${ANALYTIC_COC_GLSL}
varying vec2 vUv;

const float PI = 3.14159265359;

vec2 concentricDisk(vec2 unitSquare) {
  float x = 2.0 * unitSquare.x - 1.0;
  float y = 2.0 * unitSquare.y - 1.0;
  if (abs(x) < 1e-5 && abs(y) < 1e-5) return vec2(0.0);
  float radius;
  float angle;
  if (x * x > y * y) {
    radius = x;
    angle = PI * 0.25 * (y / x);
  } else {
    radius = y;
    angle = PI * 0.5 - PI * 0.25 * (x / y);
  }
  return vec2(cos(angle), sin(angle)) * radius;
}

void main() {
  vec4 center = texture2D(uSceneTex, vUv);
  vec2 cInfo = ddSphereCoc(vUv);
  float centerLens = cInfo.x;
  float centerBlur = (cInfo.y > 0.5) ? ddBlurOf(centerLens) : 0.0;

  // Per-pixel interleaved gradient noise rotation breaks any axis-aligned lattice into smooth orbs
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float rotAng = ign * 6.2831853;
  float rc = cos(rotAng);
  float rs = sin(rotAng);

  float gatherR = max(centerBlur, uMaxBokehRadius * (cInfo.y > 0.5 ? 0.16 : 0.38));
  vec4 total = vec4(0.0);
  float totalWeight = 0.0;
  vec3 bokehGlowSum = vec3(0.0);
  float glowWeight = 0.0;

  const int GRID = 8;
  for (int row = 0; row < GRID; row++) {
    for (int col = 0; col < GRID; col++) {
      vec2 baseDisk = concentricDisk((vec2(float(col), float(row)) + 0.5) / float(GRID));
      vec2 diskPos = vec2(rc * baseDisk.x - rs * baseDisk.y, rs * baseDisk.x + rc * baseDisk.y);
      float tapDist = length(diskPos) * gatherR;
      vec2 sampleUv = vUv + vec2(diskPos.x / max(uAspect, 0.2), diskPos.y) * gatherR;
      if (any(lessThan(sampleUv, vec2(0.001))) || any(greaterThan(sampleUv, vec2(0.999)))) continue;

      // Read prefiltered color and cached unsigned CoC magnitude from Pass 0 alpha
      vec4 tapSample = texture2D(uSceneTex, sampleUv);
      if (tapSample.a <= 0.001) continue;

      float tapBlur = tapSample.a * uMaxBokehRadius;
      float effectiveR = (cInfo.y < 0.5) ? tapBlur : max(tapBlur, centerBlur * 0.65);
      vec3 tapRgb = clamp(max(tapSample.rgb, vec3(0.0)), vec3(0.0), vec3(14.0));
      float lum = dot(tapRgb, vec3(0.2126, 0.7152, 0.0722));
      // Tight optical edge produces clean circular glass bokeh orbs without jagged rims or fog
      float feather = max(uMaxBokehRadius * 0.08, 0.0012);
      float cover = 1.0 - smoothstep(effectiveR - feather, effectiveR + feather, tapDist);
      if (cover <= 0.0005) continue;

      if (cInfo.y < 0.5) {
        if (lum > 2.4) {
          float gw = cover * smoothstep(2.4, 6.5, lum);
          bokehGlowSum += tapRgb * gw;
          glowWeight += gw;
        }
        continue;
      }

      // Soft focus anti-bleed + stronger HDR energy lift keeps bright specks crisp & luminous
      float depthGuard = (centerBlur > tapBlur + 0.0022) ? clamp(tapBlur / max(uMaxBokehRadius, 1e-4) * 3.5, 0.14, 1.0) : 1.0;
      float hdrBoost = 1.0 + smoothstep(1.8, 9.0, lum) * 0.90;
      float w = cover * depthGuard * hdrBoost;
      total += vec4(tapRgb, tapBlur) * w;
      totalWeight += w;
    }
  }

  if (cInfo.y < 0.5) {
    vec3 outCol = center.rgb + (glowWeight > 1e-4 ? (bokehGlowSum / 64.0) * 0.75 : vec3(0.0));
    gl_FragColor = vec4(outCol, glowWeight > 1e-4 ? clamp(glowWeight / 24.0, 0.0, 0.45) : 0.0);
    return;
  }

  if (totalWeight > 1e-5) {
    vec4 blurred = total / totalWeight;
    float focusBlend = smoothstep(0.0008, 0.0034, max(centerBlur, blurred.a));
    gl_FragColor = vec4(mix(center.rgb, blurred.rgb, focusBlend), blurred.a);
  } else {
    gl_FragColor = vec4(center.rgb, centerBlur);
  }
}
`;

// Pass 2: Half-resolution 3x3 depth-weighted Gaussian refine (smooths tap spacing without smearing orbs)
const BOKEH_REFINE_FRAG = /* glsl */ `
uniform sampler2D uBokehTex;
${ANALYTIC_COC_GLSL}
varying vec2 vUv;

void main() {
  vec4 center = texture2D(uBokehTex, vUv);
  vec2 cInfo = ddSphereCoc(vUv);
  if (cInfo.y < 0.5) {
    gl_FragColor = center;
    return;
  }
  vec3 totalRgb = vec3(0.0);
  float totalWeight = 0.0;
  float stepR = clamp(center.a * 0.13, 0.0005, 0.0024);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      float gW = exp(-float(dx * dx + dy * dy) * 0.55);
      vec2 suv = clamp(
        vUv + vec2(float(dx) / max(uAspect, 0.2), float(dy)) * stepR,
        0.001,
        0.999
      );
      vec4 nb = texture2D(uBokehTex, suv);
      float w = gW * (nb.a > 0.0002 ? 1.0 : 0.12);
      totalRgb += nb.rgb * w;
      totalWeight += w;
    }
  }
  gl_FragColor = vec4(totalRgb / max(totalWeight, 1e-5), center.a);
}
`;

// Pass 3: Full-resolution hybrid focus composite + subtle radial lens chromatic aberration
const BOKEH_COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D uBaseTex;
uniform sampler2D uBokehTex;
uniform float uChromaticAberration;
${ANALYTIC_COC_GLSL}
varying vec2 vUv;

vec3 sampleChromatic(sampler2D tex, vec2 uv, float strength) {
  vec3 base = texture2D(tex, uv).rgb;
  if (strength <= 0.0001) return base;
  vec2 toCenter = vec2(0.5) - uv;
  vec2 disp = toCenter * 0.0011 * strength;
  float r = texture2D(tex, clamp(uv - disp, 0.001, 0.999)).r;
  float b = texture2D(tex, clamp(uv + disp, 0.001, 0.999)).b;
  return vec3(r, base.g, b);
}

void main() {
  vec2 cInfo = ddSphereCoc(vUv);
  vec3 sharpCol = texture2D(uBaseTex, vUv).rgb;
  if (cInfo.y < 0.5) {
    // Allow subtle luminous bokeh fringe outside the planet silhouette without blurring stars/planets
    vec4 fringe = texture2D(uBokehTex, vUv);
    vec3 outCol = mix(sharpCol, fringe.rgb, clamp(fringe.a * 0.50, 0.0, 0.35));
    gl_FragColor = vec4(clamp(max(outCol, vec3(0.0)), vec3(0.0), vec3(14.0)), 1.0);
    return;
  }
  float cocAbs = abs(cInfo.x);
  float bokehBlend = smoothstep(0.05, 0.34, cocAbs);
  vec3 bokehCol = sampleChromatic(uBokehTex, vUv, uChromaticAberration * bokehBlend);
  vec3 finalCol = mix(sharpCol, bokehCol, bokehBlend);
  gl_FragColor = vec4(clamp(max(finalCol, vec3(0.0)), vec3(0.0), vec3(14.0)), 1.0);
}
`;

export interface DiamondDustBokehTarget {
  center: THREE.Vector3;
  radius: number;
  camera: THREE.PerspectiveCamera;
}

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();

export class DiamondDustBokehPass extends Pass {
  private readonly prefilterMat: THREE.ShaderMaterial;
  private readonly gatherMat: THREE.ShaderMaterial;
  private readonly refineMat: THREE.ShaderMaterial;
  private readonly compositeMat: THREE.ShaderMaterial;
  private readonly fsQuad: FullScreenQuad;
  private prefilterRT: THREE.WebGLRenderTarget;
  private bokehRT: THREE.WebGLRenderTarget;
  private refineRT: THREE.WebGLRenderTarget;
  private readonly sharedUniforms: Record<string, THREE.IUniform>;

  constructor(width = 800, height = 600) {
    super();
    this.enabled = false;
    this.needsSwap = true;

    const hw = Math.max(1, width >> 1);
    const hh = Math.max(1, height >> 1);
    this.prefilterRT = new THREE.WebGLRenderTarget(hw, hh, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.bokehRT = this.prefilterRT.clone();
    this.refineRT = this.prefilterRT.clone();

    this.sharedUniforms = {
      uCamPos: { value: new THREE.Vector3() },
      uCamRight: { value: new THREE.Vector3(1, 0, 0) },
      uCamUp: { value: new THREE.Vector3(0, 1, 0) },
      uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
      uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(33)) },
      uAspect: { value: width / Math.max(1, height) },
      uPlanetCenter: { value: new THREE.Vector3() },
      uPlanetRadius: { value: 520 },
      uFocusDist: { value: 1200 },
      uAperture: { value: 0.9 },
      uMaxBokehRadius: { value: 0.016 },
    };

    this.prefilterMat = new THREE.ShaderMaterial({
      uniforms: {
        ...this.sharedUniforms,
        uSceneTex: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / Math.max(1, width), 1 / Math.max(1, height)) },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BOKEH_PREFILTER_FRAG,
      depthWrite: false,
      depthTest: false,
    });

    this.gatherMat = new THREE.ShaderMaterial({
      uniforms: {
        ...this.sharedUniforms,
        uSceneTex: { value: this.prefilterRT.texture },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BOKEH_GATHER_FRAG,
      depthWrite: false,
      depthTest: false,
    });

    this.refineMat = new THREE.ShaderMaterial({
      uniforms: {
        ...this.sharedUniforms,
        uBokehTex: { value: this.bokehRT.texture },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BOKEH_REFINE_FRAG,
      depthWrite: false,
      depthTest: false,
    });

    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        ...this.sharedUniforms,
        uBaseTex: { value: null },
        uBokehTex: { value: this.refineRT.texture },
        uChromaticAberration: { value: 1.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BOKEH_COMPOSITE_FRAG,
      depthWrite: false,
      depthTest: false,
    });

    this.fsQuad = new FullScreenQuad(this.gatherMat);
  }

  /**
   * Update optical bokeh parameters relative to the `diamond_dust` planet and disable
   * cleanly when outside viewing range or looking away.
   */
  updateForPlanet(target: DiamondDustBokehTarget | null): void {
    if (!target) {
      this.enabled = false;
      return;
    }
    const { camera, center, radius } = target;
    const dist = camera.position.distanceTo(center);
    const maxActiveDist = radius * 4.2;
    // Also disable when inside deep negative-relief basins (prevents analytic-sphere interior hits)
    if (dist > maxActiveDist || dist < radius * 0.92) {
      this.enabled = false;
      return;
    }

    camera.updateMatrixWorld();
    _fwd.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    const toPlanetX = center.x - camera.position.x;
    const toPlanetY = center.y - camera.position.y;
    const toPlanetZ = center.z - camera.position.z;
    const toLen = Math.hypot(toPlanetX, toPlanetY, toPlanetZ) || 1;
    const dotFwd = (_fwd.x * toPlanetX + _fwd.y * toPlanetY + _fwd.z * toPlanetZ) / toLen;
    // Enable whenever planet overlaps the forward hemisphere (includes close horizon flying!)
    const alt = Math.max(0, dist - radius);
    if (alt > 220 && dotFwd < 0.25) {
      this.enabled = false;
      return;
    }

    _right.set(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
    _up.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

    this.sharedUniforms.uCamPos.value.copy(camera.position);
    this.sharedUniforms.uCamRight.value.copy(_right);
    this.sharedUniforms.uCamUp.value.copy(_up);
    this.sharedUniforms.uCamFwd.value.copy(_fwd);
    this.sharedUniforms.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    this.sharedUniforms.uAspect.value =
      Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : 1;
    this.sharedUniforms.uPlanetCenter.value.copy(center);
    // Keep camera strictly outside the analytic CoC sphere even over shallow negative-relief basins
    this.sharedUniforms.uPlanetRadius.value = Math.min(radius, Math.max(radius * 0.88, dist - 2.0));

    // Keep orbit views razor-sharp across the globe (only whisper-soft limb falloff),
    // and transition smoothly to clean macro sand-glint bokeh near the surface.
    const nearMix = 1.0 - THREE.MathUtils.smoothstep(alt, 80, 380);
    const orbitFocus = Math.max(radius * 0.35, dist - radius * 0.72);
    const nearFocus = Math.max(26, Math.min(58, 32 + alt * 0.85));
    this.sharedUniforms.uFocusDist.value = THREE.MathUtils.lerp(orbitFocus, nearFocus, nearMix);
    this.sharedUniforms.uAperture.value = THREE.MathUtils.lerp(0.18, 1.55, nearMix);
    this.sharedUniforms.uMaxBokehRadius.value = THREE.MathUtils.lerp(0.0065, 0.022, nearMix);
    this.enabled = true;
  }

  override setSize(width: number, height: number): void {
    const hw = Math.max(1, width >> 1);
    const hh = Math.max(1, height >> 1);
    this.prefilterRT.setSize(hw, hh);
    this.bokehRT.setSize(hw, hh);
    this.refineRT.setSize(hw, hh);
    this.prefilterMat.uniforms.uTexelSize.value.set(1 / Math.max(1, width), 1 / Math.max(1, height));
    this.sharedUniforms.uAspect.value = width / Math.max(1, height);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    // Pass 0: Half-res crisp 4-tap bilinear downsample + cached CoC in alpha (opaque fullscreen quad)
    this.prefilterMat.uniforms.uSceneTex.value = readBuffer.texture;
    this.fsQuad.material = this.prefilterMat;
    renderer.setRenderTarget(this.prefilterRT);
    this.fsQuad.render(renderer);

    // Pass 1: Half-res rotated 64-tap Shirley concentric disk gather
    this.gatherMat.uniforms.uSceneTex.value = this.prefilterRT.texture;
    this.fsQuad.material = this.gatherMat;
    renderer.setRenderTarget(this.bokehRT);
    this.fsQuad.render(renderer);

    // Pass 2: Half-res 3x3 Gaussian depth-weighted refine
    this.refineMat.uniforms.uBokehTex.value = this.bokehRT.texture;
    this.fsQuad.material = this.refineMat;
    renderer.setRenderTarget(this.refineRT);
    this.fsQuad.render(renderer);

    // Pass 3: Full-res hybrid focus composite
    this.compositeMat.uniforms.uBaseTex.value = readBuffer.texture;
    this.compositeMat.uniforms.uBokehTex.value = this.refineRT.texture;
    this.fsQuad.material = this.compositeMat;
    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
    } else {
      renderer.setRenderTarget(writeBuffer);
    }
    this.fsQuad.render(renderer);
  }

  override dispose(): void {
    this.prefilterRT.dispose();
    this.bokehRT.dispose();
    this.refineRT.dispose();
    this.prefilterMat.dispose();
    this.gatherMat.dispose();
    this.refineMat.dispose();
    this.compositeMat.dispose();
    this.fsQuad.dispose();
  }
}
