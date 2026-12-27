import * as THREE from "three";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

/**
 * Generates a restrained Art-Bible 16x16x16 3D LUT packed as a 256x16 2D strip
 * (16 blue slices side-by-side) — works reliably across WebGL1 & WebGL2 GLSL ES 1.00
 * with manual trilinear slice interpolation and zero GLSL3 ShaderPass quirks.
 *
 * Encodes:
 * - Soft shadow lift (keeps twilight mountain ridges and basalt crevices sculpted)
 * - Gentle teal-shadow / amber-highlight split tone (Last Light Art Bible palette)
 * - Mild S-curve contrast with smooth highlight roll-off on bright polar snow
 */
export function buildLastLightLutData(size = 16): Uint8Array {
  const data = new Uint8Array(size * size * size * 4);
  const max = size - 1;
  const smoothstep = (edge0: number, edge1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        let cr = r / max;
        let cg = g / max;
        let cb = b / max;

        const lum = cr * 0.2126 + cg * 0.7152 + cb * 0.0722;
        const shadowMask = 1 - smoothstep(0.0, 0.48, lum);
        const hiMask = smoothstep(0.42, 0.96, lum);

        // Mild S-curve + soft highlight roll-off on polar snow
        cr = cr + (cr * cr * (3 - 2 * cr) - cr) * 0.14 + 0.012 * shadowMask - hiMask * 0.02;
        cg = cg + (cg * cg * (3 - 2 * cg) - cg) * 0.14 + 0.016 * shadowMask - hiMask * 0.018;
        cb = cb + (cb * cb * (3 - 2 * cb) - cb) * 0.14 + 0.024 * shadowMask - hiMask * 0.022;

        // Restrained Teal shadows / Amber highlights split-tone
        cr += hiMask * 0.022 - shadowMask * 0.008;
        cg += hiMask * 0.008 + shadowMask * 0.005;
        cb += shadowMask * 0.020 - hiMask * 0.014;

        // Pack into 2D strip layout: width = size * size (x = b * size + r), height = size (y = g)
        const idx = (g * size * size + b * size + r) * 4;
        data[idx] = Math.round(Math.max(0, Math.min(1, cr)) * 255);
        data[idx + 1] = Math.round(Math.max(0, Math.min(1, cg)) * 255);
        data[idx + 2] = Math.round(Math.max(0, Math.min(1, cb)) * 255);
        data[idx + 3] = 255;
      }
    }
  }
  return data;
}

export interface CinematicLutHandle {
  pass: ShaderPass;
  dispose(): void;
}

/**
 * Creates a post-tonemap perceptual-space grading pass backed by a 256x16 packed
 * 3D LUT strip (WebGL1 & WebGL2 safe) plus speed-linked cinematic vignette.
 */
export function createCinematicLutPass(_isWebGL2: boolean): CinematicLutHandle {
  const lutSize = 16;
  const raw = buildLastLightLutData(lutSize);
  const lutTex = new THREE.DataTexture(raw, lutSize * lutSize, lutSize, THREE.RGBAFormat);
  lutTex.type = THREE.UnsignedByteType;
  lutTex.minFilter = THREE.LinearFilter;
  lutTex.magFilter = THREE.LinearFilter;
  lutTex.wrapS = THREE.ClampToEdgeWrapping;
  lutTex.wrapT = THREE.ClampToEdgeWrapping;
  lutTex.flipY = false;
  lutTex.unpackAlignment = 1;
  lutTex.needsUpdate = true;

  const pass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      tLut: { value: lutTex },
      uLutStrength: { value: 0.72 },
      uSpeedFactor: { value: 0.0 },
      time: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D tLut;
      uniform float uLutStrength;
      uniform float uSpeedFactor;
      varying vec2 vUv;

      vec3 sampleLut(vec3 c) {
        const float size = 16.0;
        const float width = 256.0;
        vec3 cl = clamp(c, 0.0, 1.0);
        float bScaled = cl.b * (size - 1.0);
        float b0 = floor(bScaled);
        float b1 = min(b0 + 1.0, size - 1.0);
        float bf = bScaled - b0;

        float u0 = (b0 * size + cl.r * (size - 1.0) + 0.5) / width;
        float u1 = (b1 * size + cl.r * (size - 1.0) + 0.5) / width;
        float v = (cl.g * (size - 1.0) + 0.5) / size;

        vec3 s0 = texture2D(tLut, vec2(u0, v)).rgb;
        vec3 s1 = texture2D(tLut, vec2(u1, v)).rgb;
        return mix(s0, s1, bf);
      }

      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        vec3 graded = sampleLut(c);
        c = mix(c, graded, uLutStrength);
        vec2 p = vUv - 0.5;
        float vigStrength = 0.24 + uSpeedFactor * 0.14;
        float vignette = 1.0 - vigStrength * dot(p, p);
        c *= vignette;
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });

  return {
    pass,
    dispose() {
      lutTex.dispose();
      pass.material.dispose();
    },
  };
}
