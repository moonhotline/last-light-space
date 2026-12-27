import * as THREE from "three";
import { FSR_SCALES, type FsrMode } from "../shared/game-config";

/**
 * FSR 1.0 (EASU + RCAS) Spatial Upscaler for WebGL.
 *
 * Honest capability boundary:
 * - Benefit: renders 3D passes at 0.67x (Quality), 0.59x (Balanced), or 0.50x (Performance)
 *   to cut GPU fragment/fill-rate cost, then upscales via 12-tap Edge-Adaptive Spatial
 *   Upsampling (EASU) + 5-tap Robust Contrast-Adaptive Sharpening (RCAS).
 * - Limitation: purely spatial (not temporal like DLSS/FSR 2). Does NOT remove distant
 *   shimmer or invent sub-pixel detail, and yields little gain when CPU/JS/DrawCall-bound.
 */

const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// 12-tap Edge-Adaptive Spatial Upsampling (perceptual post-tonemap LDR input)
const EASU_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uInput;
  uniform vec2 uInputSize;
  uniform vec2 uOutputSize;
  varying vec2 vUv;

  float luma(vec3 c) {
    return 0.25 * c.r + 0.5 * c.g + 0.25 * c.b;
  }

  vec3 tap(vec2 ip) {
    vec2 uv = (clamp(ip, vec2(0.0), uInputSize - 1.0) + 0.5) / uInputSize;
    return texture2D(uInput, uv).rgb;
  }

  float lanczos2Approx(float d2, float lob) {
    // AMD FidelityFX FSR 1.0 polynomial Lanczos2 window approximation (peak = 1.0 at d2 = 0).
    float x = min(d2, 4.0);
    float wB = 0.4 * x - 1.0;
    float wA = lob * x - 1.0;
    wB *= wB;
    wA *= wA;
    wB = 1.5625 * wB - 0.5625;
    return wB * wA;
  }

  void main() {
    vec2 pp = vUv * uOutputSize * (uInputSize / uOutputSize) - 0.5;
    vec2 fp = floor(pp);
    vec2 frac = pp - fp;

    // 12-tap cross neighborhood around source pixel fp:
    //      b c
    //    e f g h
    //    i j k l
    //      n o
    vec3 b = tap(fp + vec2( 0.0, -1.0));
    vec3 c = tap(fp + vec2( 1.0, -1.0));
    vec3 e = tap(fp + vec2(-1.0,  0.0));
    vec3 f = tap(fp + vec2( 0.0,  0.0));
    vec3 g = tap(fp + vec2( 1.0,  0.0));
    vec3 h = tap(fp + vec2( 2.0,  0.0));
    vec3 i = tap(fp + vec2(-1.0,  1.0));
    vec3 j = tap(fp + vec2( 0.0,  1.0));
    vec3 k = tap(fp + vec2( 1.0,  1.0));
    vec3 l = tap(fp + vec2( 2.0,  1.0));
    vec3 n = tap(fp + vec2( 0.0,  2.0));
    vec3 o = tap(fp + vec2( 1.0,  2.0));

    float lb = luma(b), lc = luma(c);
    float le = luma(e), lf = luma(f), lg = luma(g), lh = luma(h);
    float li = luma(i), lj = luma(j), lk = luma(k), ll = luma(l);
    float ln = luma(n), lo = luma(o);

    // Estimate dominant edge direction & strength across the 4 bilinear corners.
    vec2 dir = vec2(0.0);
    float len = 0.0;
    float w0 = (1.0 - frac.x) * (1.0 - frac.y);
    float w1 = frac.x * (1.0 - frac.y);
    float w2 = (1.0 - frac.x) * frac.y;
    float w3 = frac.x * frac.y;

    float dXf = lg - le;
    float dYf = lj - lb;
    float lXf = max(abs(lg - lf), abs(lf - le)) + 1e-4;
    float lYf = max(abs(lj - lf), abs(lf - lb)) + 1e-4;
    float lenF = clamp(abs(dXf) / lXf, 0.0, 1.0) * 0.5 + clamp(abs(dYf) / lYf, 0.0, 1.0) * 0.5;
    dir += vec2(dXf, dYf) * w0;
    len += lenF * w0;

    float dXg = lh - lf;
    float dYg = lk - lc;
    float lXg = max(abs(lh - lg), abs(lg - lf)) + 1e-4;
    float lYg = max(abs(lk - lg), abs(lg - lc)) + 1e-4;
    float lenG = clamp(abs(dXg) / lXg, 0.0, 1.0) * 0.5 + clamp(abs(dYg) / lYg, 0.0, 1.0) * 0.5;
    dir += vec2(dXg, dYg) * w1;
    len += lenG * w1;

    float dXj = lk - li;
    float dYj = ln - lf;
    float lXj = max(abs(lk - lj), abs(lj - li)) + 1e-4;
    float lYj = max(abs(ln - lj), abs(lj - lf)) + 1e-4;
    float lenJ = clamp(abs(dXj) / lXj, 0.0, 1.0) * 0.5 + clamp(abs(dYj) / lYj, 0.0, 1.0) * 0.5;
    dir += vec2(dXj, dYj) * w2;
    len += lenJ * w2;

    float dXk = ll - lj;
    float dYk = lo - lg;
    float lXk = max(abs(ll - lk), abs(lk - lj)) + 1e-4;
    float lYk = max(abs(lo - lk), abs(lk - lg)) + 1e-4;
    float lenK = clamp(abs(dXk) / lXk, 0.0, 1.0) * 0.5 + clamp(abs(dYk) / lYk, 0.0, 1.0) * 0.5;
    dir += vec2(dXk, dYk) * w3;
    len += lenK * w3;

    float dirLen = length(dir);
    dir = dirLen > 1e-4 ? (dir / dirLen) : vec2(1.0, 0.0);
    // Anisotropic stretch aligned along the detected edge normal.
    float stretch = clamp(len * len, 0.0, 1.0);
    vec2 kernelScale = vec2(1.0 + (1.0 - stretch) * 0.25, 1.0 - stretch * 0.42);
    float lob = mix(0.32, 0.48, stretch);

    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    vec2 perp = vec2(-dir.y, dir.x);

    #define ACCUM(sampleCol, dx, dy) { \
      vec2 rel = vec2(dx, dy) - frac; \
      vec2 rot = vec2(dot(rel, dir), dot(rel, perp)) * kernelScale; \
      float w = lanczos2Approx(dot(rot, rot), lob); \
      acc += (sampleCol) * w; \
      wSum += w; \
    }
    ACCUM(b,  0.0, -1.0);
    ACCUM(c,  1.0, -1.0);
    ACCUM(e, -1.0,  0.0);
    ACCUM(f,  0.0,  0.0);
    ACCUM(g,  1.0,  0.0);
    ACCUM(h,  2.0,  0.0);
    ACCUM(i, -1.0,  1.0);
    ACCUM(j,  0.0,  1.0);
    ACCUM(k,  1.0,  1.0);
    ACCUM(l,  2.0,  1.0);
    ACCUM(n,  0.0,  2.0);
    ACCUM(o,  1.0,  2.0);
    #undef ACCUM

    // Clamp against local 2x2 quad min/max to eliminate negative-lobe ringing.
    vec3 minC = min(min(f, g), min(j, k));
    vec3 maxC = max(max(f, g), max(j, k));
    vec3 outCol = wSum > 1e-4 ? acc / wSum : f;
    gl_FragColor = vec4(clamp(outCol, minC, maxC), 1.0);
  }
`;

// 5-tap Robust Contrast-Adaptive Sharpening (RCAS)
const RCAS_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uInput;
  uniform vec2 uOutputSize;
  uniform float uSharpness;
  varying vec2 vUv;

  float luma(vec3 c) {
    return 0.25 * c.r + 0.5 * c.g + 0.25 * c.b;
  }

  void main() {
    vec2 px = 1.0 / uOutputSize;
    vec3 b = texture2D(uInput, vUv + vec2(0.0, -px.y)).rgb;
    vec3 d = texture2D(uInput, vUv + vec2(-px.x, 0.0)).rgb;
    vec3 e = texture2D(uInput, vUv).rgb;
    vec3 f = texture2D(uInput, vUv + vec2(px.x, 0.0)).rgb;
    vec3 h = texture2D(uInput, vUv + vec2(0.0, px.y)).rgb;

    float lb = luma(b), ld = luma(d), le = luma(e), lf = luma(f), lh = luma(h);
    float mn = min(min(min(lb, ld), min(lf, lh)), le);
    float mx = max(max(max(lb, ld), max(lf, lh)), le);

    float hitMin = mn / max(4.0 * mx, 1e-4);
    float hitMax = (1.0 - mx) / min(4.0 * mn - 4.0, -1e-4);
    // AMD FidelityFX FsrRcasF: hitMax is already negative; do NOT negate it again.
    float lobe = max(-hitMin, hitMax);
    float weight = clamp(max(-0.1875, lobe) * uSharpness, -0.1875, 0.0);

    vec3 outCol = (e + (b + d + f + h) * weight) / (1.0 + 4.0 * weight);
    gl_FragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
  }
`;

export interface FsrStats {
  mode: FsrMode;
  active: boolean;
  scale: number;
  displayWidth: number;
  displayHeight: number;
  internalWidth: number;
  internalHeight: number;
  sharpness: number;
  note: string;
}

export class Fsr1Upscaler {
  mode: FsrMode = "off";
  sharpness = 0.85;
  private displayWidth = 1280;
  private displayHeight = 720;
  private internalWidth = 1280;
  private internalHeight = 720;
  private pixelRatio = 1;

  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quadGeo = new THREE.PlaneGeometry(2, 2);
  private readonly easuMat: THREE.ShaderMaterial;
  private readonly rcasMat: THREE.ShaderMaterial;
  private readonly quadMesh: THREE.Mesh;
  inputTarget: THREE.WebGLRenderTarget | null = null;
  private easuTarget: THREE.WebGLRenderTarget | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.easuMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: EASU_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uInput: { value: null },
        uInputSize: { value: new THREE.Vector2(1280, 720) },
        uOutputSize: { value: new THREE.Vector2(1280, 720) },
      },
    });
    this.rcasMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: RCAS_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uInput: { value: null },
        uOutputSize: { value: new THREE.Vector2(1280, 720) },
        uSharpness: { value: this.sharpness },
      },
    });
    this.quadMesh = new THREE.Mesh(this.quadGeo, this.easuMat);
    this.quadScene.add(this.quadMesh);
  }

  get active(): boolean {
    return this.mode !== "off";
  }

  get scale(): number {
    return FSR_SCALES[this.mode];
  }

  setMode(mode: FsrMode): FsrStats {
    this.mode = mode in FSR_SCALES ? mode : "off";
    this.updateDimensions(
      this.displayWidth / this.pixelRatio,
      this.displayHeight / this.pixelRatio,
      this.pixelRatio,
    );
    return this.getStats();
  }

  updateDimensions(
    cssWidth: number,
    cssHeight: number,
    pixelRatio = this.pixelRatio,
  ): {
    internalWidth: number;
    internalHeight: number;
  } {
    this.pixelRatio = Math.max(1, Number.isFinite(pixelRatio) ? pixelRatio : 1);
    const safeCssW = Math.max(1, Number.isFinite(cssWidth) ? cssWidth : 1);
    const safeCssH = Math.max(1, Number.isFinite(cssHeight) ? cssHeight : 1);
    this.displayWidth = Math.max(1, Math.round(safeCssW * this.pixelRatio));
    this.displayHeight = Math.max(1, Math.round(safeCssH * this.pixelRatio));
    const scale = this.scale;
    this.internalWidth = Math.max(1, Math.round(this.displayWidth * scale));
    this.internalHeight = Math.max(1, Math.round(this.displayHeight * scale));

    this.easuMat.uniforms.uInputSize.value.set(this.internalWidth, this.internalHeight);
    this.easuMat.uniforms.uOutputSize.value.set(this.displayWidth, this.displayHeight);
    this.rcasMat.uniforms.uOutputSize.value.set(this.displayWidth, this.displayHeight);
    this.rcasMat.uniforms.uSharpness.value = this.sharpness;

    if (this.active) {
      if (!this.inputTarget) {
        this.inputTarget = new THREE.WebGLRenderTarget(this.internalWidth, this.internalHeight, {
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          type: THREE.UnsignedByteType,
        });
      } else if (
        this.inputTarget.width !== this.internalWidth ||
        this.inputTarget.height !== this.internalHeight
      ) {
        this.inputTarget.setSize(this.internalWidth, this.internalHeight);
      }
      if (!this.easuTarget) {
        this.easuTarget = new THREE.WebGLRenderTarget(this.displayWidth, this.displayHeight, {
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          type: THREE.UnsignedByteType,
        });
      } else if (
        this.easuTarget.width !== this.displayWidth ||
        this.easuTarget.height !== this.displayHeight
      ) {
        this.easuTarget.setSize(this.displayWidth, this.displayHeight);
      }
    }
    return {
      internalWidth: this.internalWidth,
      internalHeight: this.internalHeight,
    };
  }

  upscale(inputTexture?: THREE.Texture): void {
    const src = inputTexture ?? this.inputTarget?.texture;
    if (!this.active || !this.easuTarget || !src) return;
    // Pass 1: EASU (internal -> full-res target)
    this.easuMat.uniforms.uInput.value = src;
    this.quadMesh.material = this.easuMat;
    this.renderer.setRenderTarget(this.easuTarget);
    this.renderer.render(this.quadScene, this.quadCamera);

    // Pass 2: RCAS (full-res target -> display backbuffer)
    this.rcasMat.uniforms.uInput.value = this.easuTarget.texture;
    this.quadMesh.material = this.rcasMat;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  getStats(): FsrStats {
    return {
      mode: this.mode,
      active: this.active,
      scale: this.scale,
      displayWidth: this.displayWidth,
      displayHeight: this.displayHeight,
      internalWidth: this.internalWidth,
      internalHeight: this.internalHeight,
      sharpness: this.sharpness,
      note: "FSR 1.0 spatial only (EASU+RCAS); no temporal anti-shimmer or detail reconstruction.",
    };
  }

  dispose(): void {
    this.inputTarget?.dispose();
    this.inputTarget = null;
    this.easuTarget?.dispose();
    this.easuTarget = null;
    this.quadGeo.dispose();
    this.easuMat.dispose();
    this.rcasMat.dispose();
  }
}
