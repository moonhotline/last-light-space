import * as THREE from "three";
import {
  celestialSurfaceRadiusAt,
  landmarkPosition,
  type CelestialBody,
  type CelestialLandmark,
} from "../shared/celestial";
import {
  CLOUD_SEA_BIOME_INDEX,
  CLOUD_SEA_GLSL_HELPERS,
} from "./cloud-sea-visuals";
import {
  SALT_PLATEAU_BIOME_INDEX,
  SALT_PLATEAU_GLSL_HELPERS,
  getSaltPlateauMaps,
} from "./salt-plateau-visuals";

const planetTextures = new Map<string, THREE.DataTexture>();
const planetBumpTextures = new Map<string, THREE.DataTexture>();
let warpHullTextures: {
  map: THREE.Texture;
  normalMap?: THREE.Texture;
  roughnessMap?: THREE.Texture;
  emissiveMap: THREE.Texture;
} | null = null;

export const PBR_TEXTURE_PATHS = {
  homeAlbedo: "/assets/textures/home-planet-albedo.jpg",
  homeNormal: "/assets/textures/home-planet-normal.jpg",
  homeRoughness: "/assets/textures/home-planet-roughness.jpg",
  homeClouds: "/assets/textures/home-planet-clouds.jpg",
  terrainAlbedo: "/assets/textures/terrain-albedo.jpg",
  terrainNormal: "/assets/textures/terrain-normal.jpg",
  terrainRoughness: "/assets/textures/terrain-roughness.jpg",
  warpgateAlbedo: "/assets/textures/warpgate-albedo.jpg",
  warpgateNormal: "/assets/textures/warpgate-normal.jpg",
  warpgateRoughness: "/assets/textures/warpgate-roughness.jpg",
  warpgateEmissive: "/assets/textures/warpgate-emissive.jpg",
} as const;

const SOLAR_TEXTURE_PATHS: Record<string, string> = {
  venus: "/assets/models/solar_system/textures/Venus_baseColor.webp",
  mars: "/assets/models/solar_system/textures/Mars_baseColor.webp",
  jupiter: "/assets/models/solar_system/textures/Jupiter_baseColor.webp",
  saturn: "/assets/models/solar_system/textures/Saturn_baseColor.webp",
  mercury: "/assets/models/solar_system/textures/Mercury_baseColor.webp",
  earth: "/assets/models/solar_system/textures/Earth_baseColor.webp",
};

/** Fast seamless 3-octave spherical turbulence (zero polar pinching, ~6x faster CPU boot). */
function sphereTurbulence(x: number, y: number, z: number) {
  return (
    Math.sin(x * 7.3 + y * 5.1 + z * 4.7) * 0.48 +
    Math.sin(y * 17.2 - z * 13.7 + x * 11.3) * 0.28 +
    Math.sin(z * 37.5 + x * 29.1 - y * 23.4) * 0.14
  );
}

/** High-resolution 1024x512 seamless procedural planet texture (frame-0 & headless fallback). */
export function planetTexture(body: CelestialBody): THREE.DataTexture {
  const cached = planetTextures.get(body.id);
  if (cached) return cached;
  const width = 1024;
  const height = 512;
  const data = new Uint8Array(width * height * 4);
  const bump = new Uint8Array(width * height * 4);

  const palettes: Record<string, [number, number, number]> = {
    venus: [0x8b5218, 0xdca74c, 0xfff0be],
    mars: [0x5d2115, 0xb85231, 0xe8a572],
    jupiter: [0x7e4229, 0xd7a87d, 0xfae9cf],
    saturn: [0x947a49, 0xd9c58e, 0xf7ecd0],
  };
  const pal = palettes[body.id] ?? [0x4c5d6b, 0x8ea2b0, 0xdbe7ef];
  const low = new THREE.Color(pal[0]).convertLinearToSRGB();
  const mid = new THREE.Color(pal[1]).convertLinearToSRGB();
  const high = new THREE.Color(pal[2]).convertLinearToSRGB();
  const lR = low.r * 255, lG = low.g * 255, lB = low.b * 255;
  const mR = mid.r * 255, mG = mid.g * 255, mB = mid.b * 255;
  const hR = high.r * 255, hG = high.g * 255, hB = high.b * 255;

  const cosLon = new Float32Array(width);
  const sinLon = new Float32Array(width);
  for (let col = 0; col < width; col++) {
    const lon = (col / (width - 1)) * Math.PI * 2;
    cosLon[col] = Math.cos(lon);
    sinLon[col] = Math.sin(lon);
  }

  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - 0.5) * Math.PI;
    const cosLat = Math.cos(latitude);
    const sinLat = Math.sin(latitude);
    const polarBlend = body.id === "mars" && Math.abs(sinLat) > 0.93
      ? Math.min(1, (Math.abs(sinLat) - 0.93) * 14)
      : 0;
    for (let col = 0; col < width; col++) {
      const x = -cosLon[col] * cosLat;
      const y = sinLat;
      const z = sinLon[col] * cosLat;
      const n = sphereTurbulence(x, y, z);
      let value = 0.5 + n * 0.48;

      if (body.id === "venus") {
        value = 0.54 + Math.sin(y * 18 + n * 4.5) * 0.24 + n * 0.14;
      } else if (body.id === "jupiter" || body.id === "saturn") {
        const freq = body.id === "jupiter" ? 34 : 46;
        value = 0.5 + Math.sin(y * freq + n * 2.2) * 0.34 + Math.sin(y * freq * 2.3 + n * 3.1) * 0.12;
      } else if (body.id === "mars") {
        value = 0.48 + n * 0.42 + (1 - Math.abs(n)) * 0.12;
      }

      const clamped = value < 0 ? 0 : value > 1 ? 1 : value;
      let r: number, g: number, b: number;
      if (clamped < 0.5) {
        const t = clamped * 2;
        r = lR + (mR - lR) * t;
        g = lG + (mG - lG) * t;
        b = lB + (mB - lB) * t;
      } else {
        const t = (clamped - 0.5) * 2;
        r = mR + (hR - mR) * t;
        g = mG + (hG - mG) * t;
        b = mB + (hB - mB) * t;
      }
      if (polarBlend > 0) {
        r += (240 - r) * polarBlend;
        g += (223 - g) * polarBlend;
        b += (208 - b) * polarBlend;
      }

      const offset = (row * width + col) * 4;
      data[offset] = r | 0;
      data[offset + 1] = g | 0;
      data[offset + 2] = b | 0;
      data[offset + 3] = 255;

      const bVal = (Math.max(0, Math.min(1, 0.5 + n * 0.52)) * 255) | 0;
      bump[offset] = bump[offset + 1] = bump[offset + 2] = bVal;
      bump[offset + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, width, height);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 16;
  texture.needsUpdate = true;
  planetTextures.set(body.id, texture);

  const bumpTex = new THREE.DataTexture(bump, width, height);
  bumpTex.wrapS = THREE.RepeatWrapping;
  bumpTex.magFilter = THREE.LinearFilter;
  bumpTex.minFilter = THREE.LinearMipmapLinearFilter;
  bumpTex.generateMipmaps = true;
  bumpTex.anisotropy = 8;
  bumpTex.needsUpdate = true;
  planetBumpTextures.set(body.id, bumpTex);

  return texture;
}

export function planetBumpTexture(body: CelestialBody): THREE.DataTexture {
  if (!planetBumpTextures.has(body.id)) planetTexture(body);
  return planetBumpTextures.get(body.id)!;
}

/**
 * Upgrade procedural fallback planet & ring maps in browser runtime with
 * the shipped high-resolution solar_system photography PNG textures.
 */
export function hydratePlanetSurfaceTexture(
  id: string,
  material: THREE.MeshStandardMaterial,
  onReady?: () => void,
) {
  if (typeof document === "undefined") return;
  const url = SOLAR_TEXTURE_PATHS[id];
  if (!url) return;
  const loader = new THREE.TextureLoader();
  loader.load(url, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.anisotropy = 16;
    tex.needsUpdate = true;
    material.map = tex;
    material.color.setHex(0xffffff);
    material.needsUpdate = true;
    onReady?.();
  });
}

/** High-poly 3D displaced planetary crust relief (replaces flat 2D sticker patches). */
export function buildLandmark(body: CelestialBody, landmark: CelestialLandmark) {
  const segX = 64;
  const segY = 48;
  const patch = new THREE.PlaneGeometry(2, 2, segX, segY);
  const vertices = patch.getAttribute("position");
  const uvs = patch.getAttribute("uv");
  const normal = new THREE.Vector3().copy(landmarkPosition(body, landmark)).normalize();
  const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  const width = landmark.size;
  const height = width * (landmark.kind === "canyon" ? 0.28 : landmark.kind === "storm" ? 0.6 : 0.85);
  const maxRelief = landmark.kind === "storm" ? 2.5 : Math.min(body.radius * 0.048, width * 0.28);

  for (let i = 0; i < vertices.count; i++) {
    const u = (uvs.getX(i) - 0.5) * 2;
    const v = (uvs.getY(i) - 0.5) * 2;
    const r = Math.hypot(u, v);
    const ang = Math.atan2(v, u);
    const falloff = Math.max(0, 1 - THREE.MathUtils.smoothstep(r, 0.58, 1.0));
    const ridgeNoise =
      Math.sin(u * 14 + Math.cos(v * 11) * 1.4) * 0.5 +
      Math.sin(v * 26 - u * 19) * 0.25 +
      Math.cos((u + v) * 41) * 0.12;

    let elevation = 0.6;
    if (landmark.kind === "mountain") {
      // Sculpted volcanic peak / alpine massif with radial ridges
      const peak = Math.pow(Math.max(0, 1 - r * 0.95), 1.65);
      elevation = 0.6 + peak * maxRelief * (0.85 + 0.25 * ridgeNoise);
    } else if (landmark.kind === "basin") {
      // Raised impact crater rim wall + sunken terraced central bowl
      const rim = Math.exp(-Math.pow((r - 0.68) * 6.5, 2)) * maxRelief * 0.72;
      const bowl = Math.max(0, 1 - r / 0.62) * maxRelief * 0.22;
      elevation = 0.5 + (rim - bowl * 0.35 + ridgeNoise * maxRelief * 0.08) * falloff;
    } else if (landmark.kind === "canyon") {
      // Tectonic rift shoulders rising along the sides with carved central trough
      const shoulders = Math.exp(-Math.pow((Math.abs(v) - 0.42) * 5.0, 2)) * maxRelief * 0.75;
      elevation = 0.5 + (shoulders + ridgeNoise * maxRelief * 0.1) * falloff;
    } else if (landmark.kind === "plateau") {
      const mesa = THREE.MathUtils.smoothstep(1 - r, 0.15, 0.55) * maxRelief * 0.65;
      elevation = 0.5 + (mesa + ridgeNoise * maxRelief * 0.12) * falloff;
    } else {
      elevation = 1.6 + falloff * (1.2 + Math.sin(r * 16 - ang * 3) * 0.4);
    }

    const point = new THREE.Vector3(
      vertices.getX(i) * width,
      vertices.getY(i) * height,
      body.radius,
    )
      .applyQuaternion(rotation)
      .normalize();
    const surfaceR = celestialSurfaceRadiusAt(body, point.x, point.y, point.z);
    point.multiplyScalar(surfaceR + Math.max(0.35, elevation));
    vertices.setXYZ(i, point.x, point.y, point.z);
  }
  patch.computeVertexNormals();

  const material = new THREE.ShaderMaterial({
    uniforms: {
      color: { value: new THREE.Color(landmark.color) },
      kind: { value: landmark.kind === "storm" ? 1 : landmark.kind === "canyon" ? 2 : 0 },
      maxAlpha: { value: body.procedural ? 0.42 : 0.94 },
      sunDir: { value: new THREE.Vector3(-0.65, 0.52, -0.55).normalize() },
    },
    vertexShader: `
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
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      varying vec2 vUv;
      varying vec3 vNormalWorld;
      uniform vec3 color;
      uniform float kind;
      uniform float maxAlpha;
      uniform vec3 sunDir;
      void main() {
        #include <logdepthbuf_fragment>
        vec2 p = (vUv - 0.5) * 2.0;
        float radius = length(p);
        float angle = atan(p.y, p.x);
        float detail = 0.5 + 0.5 * sin(radius * 14.0 + sin(p.x * 7.0 + p.y * 5.0) * 1.4);
        if (kind > 1.5) detail = 0.5 + 0.5 * sin(p.y * 22.0 + sin(p.x * 12.0));
        else if (kind > 0.5) detail = 0.5 + 0.5 * sin(radius * 22.0 - angle * 2.0 + sin(radius * 9.0));
        float lit = 0.38 + 0.68 * max(0.0, dot(normalize(vNormalWorld), sunDir));
        float alpha = (1.0 - smoothstep(0.35, 0.96, radius)) * maxAlpha;
        vec3 shaded = color * (0.76 + detail * 0.32) * lit;
        gl_FragColor = vec4(shaded, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  const mesh = new THREE.Mesh(patch, material);
  mesh.name = `landmark-${landmark.id}`;
  mesh.userData.landmark = landmark;
  mesh.frustumCulled = true;
  return mesh;
}

/** High-resolution Rayleigh/Fresnel atmospheric scattering limb shader (smooth outer feather, zero hard edge). */
export function buildAtmosphereMaterial(color: number, intensity = 0.55, _fog = false) {
  return new THREE.ShaderMaterial({
    uniforms: {
      tint: { value: new THREE.Color(color) },
      intensity: { value: intensity },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vNormalView;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 tint;
      uniform float intensity;
      uniform vec3 sunDir;
      varying vec3 vNormalView;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        #include <logdepthbuf_fragment>
        // On a BackSide outer halo sphere, ndv -> 0 at the outer geometric boundary
        // and rises smoothly toward the planet limb: feather smoothly to 0 at outer edge!
        float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
        float outerFeather = smoothstep(0.0, 0.54, ndv);
        float glow = pow(clamp(ndv, 0.0, 1.0), 3.0) * outerFeather;
        float sunWrap = smoothstep(-0.35, 0.65, dot(normalize(vNormalWorld), normalize(sunDir)));
        vec3 scatter = mix(tint * 0.72, mix(tint, vec3(0.82, 0.97, 1.0), 0.35), sunWrap);
        gl_FragColor = vec4(scatter * (1.15 + glow * 0.85), glow * intensity * (0.42 + 0.58 * sunWrap));
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    fog: false,
  });
}

/**
 * Crisp orbital Fresnel horizon scattering shell (FrontSide).
 * Produces the razor-bright cyan-blue Rayleigh limb hugging planetary curvature against deep space.
 */
export function buildHorizonLimbMaterial(color: number, intensity = 0.85) {
  return new THREE.ShaderMaterial({
    uniforms: {
      tint: { value: new THREE.Color(color) },
      intensity: { value: intensity },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vNormalView;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 tint;
      uniform float intensity;
      uniform vec3 sunDir;
      varying vec3 vNormalView;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        #include <logdepthbuf_fragment>
        float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float fresnel = pow(1.0 - ndv, 3.6);
        float innerHaze = pow(1.0 - ndv, 1.8) * 0.22;
        float sunSide = smoothstep(-0.28, 0.72, dot(normalize(vNormalWorld), normalize(sunDir)));
        vec3 col = mix(tint, vec3(0.84, 0.98, 1.0), fresnel * 0.55);
        float alpha = clamp((fresnel * 1.15 + innerHaze) * intensity * (0.28 + 0.72 * sunSide), 0.0, 0.95);
        gl_FragColor = vec4(col * (1.25 + fresnel * 0.75), alpha);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    fog: false,
  });
}

/**
 * Multi-layered sunlit orbital cloud shell supporting both baked PBR cloud maps
 * (for the Home Planet) and GPU 3D spherical FBM clouds (for procedural exoplanets).
 */
export function buildPlanetCloudMaterial(options: {
  cloudMap?: THREE.Texture | null;
  opacity?: number;
  polarClear?: boolean;
  seed?: number;
  tint?: number;
}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      opacity: { value: options.opacity ?? 0.82 },
      cloudMap: { value: options.cloudMap ?? null },
      hasMap: { value: options.cloudMap ? 1.0 : 0.0 },
      polarClear: { value: options.polarClear ? 1.0 : 0.0 },
      seed: { value: ((options.seed ?? 2087) % 997) * 0.137 },
      tint: { value: new THREE.Color(options.tint ?? 0xf4f9ff) },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vUnit = normalize(position);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float time;
      uniform float opacity;
      uniform sampler2D cloudMap;
      uniform float hasMap;
      uniform float polarClear;
      uniform float seed;
      uniform vec3 tint;
      uniform vec3 sunDir;
      varying vec2 vUv;
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;

      float h3(vec3 p) {
        p = fract(p * vec3(127.1, 311.7, 74.7));
        p += dot(p, p.yzx + 19.19);
        return fract((p.x + p.y) * p.z);
      }
      float n3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y),
          f.z
        );
      }
      float fbm3(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * n3(p);
          p = p * 2.08 + vec3(1.7, -2.3, 1.1);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        #include <logdepthbuf_fragment>
        float density = 0.0;
        float thickness = 0.5;
        if (hasMap > 0.5) {
          // Avoid fract() before texture2D so hardware mipmap derivatives stay continuous across RepeatWrapping
          vec2 driftUv = vec2(vUv.x + time * 0.0014, vUv.y);
          vec3 sampleVal = texture2D(cloudMap, driftUv).rgb;
          float wisp = fbm3(vUnit * 10.0 + vec3(time * 0.02, 0.0, -time * 0.018));
          float billow = smoothstep(0.36, 0.78, fbm3(vUnit * 4.5 + vec3(seed * 0.2 + time * 0.012, 0.0, -seed * 0.15)));
          density = clamp(sampleVal.r * (0.78 + 0.36 * wisp) + billow * 0.42, 0.0, 1.0);
          thickness = clamp(sampleVal.g * 0.7 + billow * 0.45, 0.0, 1.0);
        } else {
          // Rotate local spherical coordinates BEFORE adding seed offset to avoid large-radius swirl aliasing
          vec3 seedOff = vec3(seed, -seed * 0.6, seed * 0.8);
          vec3 baseP = vUnit * 3.1;
          float swirl = (fbm3(baseP * 0.85 + seedOff + vec3(time * 0.012)) - 0.5) * 1.6;
          float cs = cos(swirl);
          float sn = sin(swirl);
          vec3 wp = vec3(baseP.x * cs - baseP.z * sn, baseP.y * 1.25, baseP.x * sn + baseP.z * cs) + seedOff;
          float macro = fbm3(wp + vec3(time * 0.016, 0.0, 0.0));
          float detail = fbm3(wp * 2.4 - vec3(0.0, time * 0.012, time * 0.016));
          density = smoothstep(0.44, 0.74, macro * 0.72 + detail * 0.28);
          thickness = macro;
        }

        if (polarClear > 0.5) {
          // Keep the playable Kepler north polar basin opening clear like an atmospheric storm eye
          float eye = smoothstep(0.985, 0.78, vUnit.y);
          density *= (0.04 + 0.96 * eye);
        }

        if (density < 0.015 || opacity < 0.005) discard;

        vec3 n = normalize(vNormalWorld);
        vec3 s = normalize(sunDir);
        float ndl = dot(n, s);
        float lit = smoothstep(-0.22, 0.78, ndl);
        // Backlit silver-lining scattering around thin cloud edges
        float silver = pow(max(0.0, dot(normalize(vViewDir), -s)), 3.0) * (1.0 - thickness * 0.65) * 0.35;
        vec3 shadowCol = vec3(0.18, 0.28, 0.42);
        vec3 brightCol = tint * (0.92 + 0.18 * thickness) + vec3(0.24, 0.32, 0.42) * silver;
        vec3 col = mix(shadowCol, brightCol, 0.28 + 0.72 * lit);

        float alpha = clamp(density * opacity, 0.0, 0.94);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
}

let proceduralDetailMaps: {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  requested: boolean;
  albedoLoaded: boolean;
  normalLoaded: boolean;
  listeners: Set<() => void>;
} | null = null;

function makeNeutralPixelTexture(r: number, g: number, b: number, srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Shared lazily-hydrated PBR terrain detail maps reused across all Planet Tech v4
 * procedural exoplanets and local high-density terrain patches.
 * Starts as valid 1x1 neutral DataTextures for zero-warning frame-0 & Node test safety,
 * and notifies all subscribed ShaderMaterials (with unsubscribe on material dispose).
 */
export function getProceduralDetailMaps(onHydrated?: () => void) {
  if (!proceduralDetailMaps) {
    proceduralDetailMaps = {
      albedo: makeNeutralPixelTexture(182, 182, 182, true),
      normal: makeNeutralPixelTexture(128, 128, 255, false),
      requested: false,
      albedoLoaded: false,
      normalLoaded: false,
      listeners: new Set(),
    };
  }
  const state = proceduralDetailMaps;
  let unsubscribe = () => {};
  if (onHydrated) {
    if (state.albedoLoaded || state.normalLoaded) {
      onHydrated();
    }
    if (!state.albedoLoaded || !state.normalLoaded) {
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
      if (state.albedoLoaded && state.normalLoaded) {
        state.listeners.clear();
      }
    };
    const loader = new THREE.TextureLoader();
    loader.load(
      PBR_TEXTURE_PATHS.terrainAlbedo,
      (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        state.albedo = tex;
        state.albedoLoaded = true;
        notifyAll();
      },
      undefined,
      () => {},
    );
    loader.load(
      PBR_TEXTURE_PATHS.terrainNormal,
      (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = 4;
        state.normal = tex;
        state.normalLoaded = true;
        notifyAll();
      },
      undefined,
      () => {},
    );
  }
  return { albedo: state.albedo, normal: state.normal, unsubscribe };
}

/**
 * GPU-evaluated Planet Tech v4 3D spherical biome material for seeded procedural exoplanets.
 * Combines triplanar PBR terrain detail, slope-angle cliff rock blending, 12 biomes across 6 matter states,
 * and Star Citizen-style holographic radar scan pulses (manual E-scan + seeded survey sweeps).
 */
export function buildProceduralPlanetMaterial(body: CelestialBody) {
  const biomeIndexMap: Record<string, number> = {
    oceanic: 0,
    arid_canyon: 1,
    cryo_ice: 2,
    volcanic: 3,
    emerald_biosphere: 4,
    ringed_giant: 5,
    bioluminescent_jungle: 6,
    crystalline_tundra: 7,
    sulfuric_geyser: 8,
    verdant_meadow: 9,
    cloud_sea: CLOUD_SEA_BIOME_INDEX,
    diamond_dust: 11,
    salt_plateau: SALT_PLATEAU_BIOME_INDEX,
  };
  const biomeId = biomeIndexMap[body.biome ?? "oceanic"] ?? 0;
  const landing = body.landingSite;
  const detailMaps = getProceduralDetailMaps();
  const saltMaps = body.biome === "salt_plateau" ? getSaltPlateauMaps() : null;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      baseColor: { value: new THREE.Color(body.color) },
      accentColor: { value: new THREE.Color(body.accentColor ?? body.atmosphereColor) },
      atmoColor: { value: new THREE.Color(body.atmosphereColor) },
      seed: { value: ((body.seed ?? 2087) % 997) * 0.173 },
      biome: { value: biomeId },
      baseRadius: { value: Math.max(1, body.radius) },
      sunDir: { value: new THREE.Vector3(-0.65, 0.35, -0.58).normalize() },
      uTime: { value: 0 },
      uScanTime: { value: -100 },
      uScanOrigin: { value: new THREE.Vector3(landing.x, landing.y, landing.z) },
      uScanColor: { value: new THREE.Color(body.accentColor ?? body.atmosphereColor) },
      uAmbientOrigin: { value: new THREE.Vector3(landing.x, landing.y, landing.z) },
      uDetailAlbedo: { value: detailMaps.albedo },
      uDetailNormal: { value: detailMaps.normal },
      uSaltGroundTex: { value: saltMaps?.ground ?? detailMaps.albedo },
      uSaltRockTex: { value: saltMaps?.rock ?? detailMaps.albedo },
      uCloudSeaPaletteMix: { value: 0.16 },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform float baseRadius;
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying float vRelief;
      void main() {
        float r = length(position);
        vUnit = position / max(1e-5, r);
        vLocalPos = position;
        vRelief = (r - baseRadius) / max(1.0, baseRadius);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 baseColor;
      uniform vec3 accentColor;
      uniform vec3 atmoColor;
      uniform float seed;
      uniform float biome;
      uniform vec3 sunDir;
      uniform float uTime;
      uniform float uScanTime;
      uniform vec3 uScanOrigin;
      uniform vec3 uScanColor;
      uniform vec3 uAmbientOrigin;
      uniform float baseRadius;
      uniform sampler2D uDetailAlbedo;
      uniform sampler2D uDetailNormal;
      uniform sampler2D uSaltGroundTex;
      uniform sampler2D uSaltRockTex;
      uniform float uCloudSeaPaletteMix;
      varying vec3 vUnit;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying float vRelief;

      float h3(vec3 p) {
        p = fract(p * vec3(127.1, 311.7, 74.7));
        p += dot(p, p.yzx + 19.19);
        return fract((p.x + p.y) * p.z);
      }
      float n3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y),
          f.z
        );
      }
      float fbm(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 5; i++) {
          v += a * n3(p);
          p = p * 2.06 + vec3(1.9, -1.3, 2.7);
          a *= 0.5;
        }
        return v;
      }
      vec3 triplanarWeights(vec3 n) {
        vec3 an = abs(n);
        vec3 w = an * an;
        w = w * w;
        return w / max(0.0001, w.x + w.y + w.z);
      }
      vec3 triplanarAlbedo(sampler2D tex, vec3 pos, vec3 n, float scale) {
        vec3 w = triplanarWeights(n);
        return texture2D(tex, pos.yz * scale).rgb * w.x
             + texture2D(tex, pos.xz * scale).rgb * w.y
             + texture2D(tex, pos.xy * scale).rgb * w.z;
      }
      vec3 triplanarBumpDelta(sampler2D tex, vec3 pos, vec3 n, float scale) {
        vec3 w = triplanarWeights(n);
        // Project only tangent-space (xy) slope offsets onto each orthogonal projection plane
        // so a flat (0.5, 0.5, 1.0) normal map adds strictly zero world-space bias.
        vec2 bx = texture2D(tex, pos.yz * scale).rg * 2.0 - 1.0;
        vec2 by = texture2D(tex, pos.xz * scale).rg * 2.0 - 1.0;
        vec2 bz = texture2D(tex, pos.xy * scale).rg * 2.0 - 1.0;
        return vec3(0.0, bx.x, bx.y) * w.x
             + vec3(by.x, 0.0, by.y) * w.y
             + vec3(bz.x, bz.y, 0.0) * w.z;
      }

      ${CLOUD_SEA_GLSL_HELPERS}

      // ---- Diamond Dust (Mineral Glint World) helpers (WebGL2 uniform-branch derivatives, zero NaN) ----
      vec2 ddHash22(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }

      float ddHash21(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      float ddGgxD(float ndh, float alpha) {
        float a2 = max(alpha * alpha, 0.0008);
        float d = ndh * ndh * (a2 - 1.0) + 1.0;
        return a2 / (3.14159265 * d * d + 1e-5);
      }

      float ddSchlickFresnel(float cosTheta, float f0) {
        float x = clamp(1.0 - cosTheta, 0.0, 1.0);
        float x2 = x * x;
        return f0 + (1.0 - f0) * x2 * x2 * x;
      }

      // Smooth analytic fit to GGX single-scattering directional albedo for Kulla-Conty compensation
      float ddBrdfEnergy(float ndv, float rough) {
        float omv = clamp(1.0 - ndv, 0.0, 1.0);
        float lowR = 0.968 - 0.14 * omv + 0.11 * omv * omv;
        float highR = mix(0.318, 0.936, omv * (0.25 + 0.75 * omv));
        float roughMix = clamp((rough * rough - 0.1538) / 0.8462, 0.0, 1.0);
        return mix(clamp(lowR, 0.86, 0.97), clamp(highR, 0.31, 0.94), roughMix);
      }

      vec3 ddSafeNorm(vec3 v) {
        float len = length(v);
        return len > 1e-5 ? (v / len) : vec3(0.0, 1.0, 0.0);
      }

      vec3 ddGgxMultiScatter(vec3 lDir, float power, vec3 vDir, vec3 n, vec3 albedo, float rough) {
        vec3 h = ddSafeNorm(lDir + vDir);
        float noL = clamp(dot(n, lDir), 0.0, 1.0);
        float noV = clamp(dot(n, vDir), 0.0, 1.0);
        float noH = clamp(dot(n, h), 0.0, 1.0);
        float voH = clamp(dot(h, vDir), 0.0, 1.0);
        float a = max(rough * rough, 0.02);
        float a2 = max(a * a, 0.0012);
        float D = ddGgxD(noH, a);
        float gV = noL * sqrt(max(noV * noV * (1.0 - a2) + a2, 1e-5));
        float gL = noV * sqrt(max(noL * noL * (1.0 - a2) + a2, 1e-5));
        float G = 0.5 / max(gV + gL, 0.001);
        float x = 1.0 - voH;
        float x2 = x * x;
        vec3 F = albedo + (1.0 - albedo) * (x2 * x2 * x);
        float energy = ddBrdfEnergy(noV, rough);
        vec3 multiScatter = 1.0 + albedo * (1.0 - energy) / max(energy, 0.25);
        return F * multiScatter * D * G * noL * power;
      }

      vec3 ddMineralStop(int idx) {
        // Balanced jewel palette: emerald, deep teal, forest jade, warm honey-amber, gold-bronze, sapphire-teal
        if (idx == 0) return vec3(0.03, 0.34, 0.16);   // emerald green
        if (idx == 1) return vec3(0.02, 0.28, 0.28);   // deep teal
        if (idx == 2) return vec3(0.04, 0.30, 0.19);   // forest jade
        if (idx == 3) return vec3(0.36, 0.22, 0.04);   // warm honey-amber gold
        if (idx == 4) return vec3(0.28, 0.16, 0.03);   // deep gold-bronze
        return vec3(0.03, 0.18, 0.28);                 // sapphire-teal
      }

      // Seamless 3D spherical curl-warped mineral stream field (~65-70% clean obsidian-navy negative space!)
      vec3 ddMineralPigment(vec3 unitDir, float t) {
        vec3 deepBase = vec3(0.009, 0.014, 0.032);
        vec3 p = unitDir * 2.25 + vec3(seed * 0.65 + t * 0.020, -t * 0.014, seed * 0.31 - t * 0.018);
        for (int i = 0; i < 3; i++) {
          vec3 q = p + vec3(3.1, 8.3, -4.7) + vec3(t * 0.014, -t * 0.010, t * 0.008);
          float e = 0.24;
          float n0 = n3(q);
          float nx = n3(q + vec3(e, 0.0, 0.0));
          float ny = n3(q + vec3(0.0, e, 0.0));
          float nz = n3(q + vec3(0.0, 0.0, e));
          vec3 grad = vec3(nx - n0, ny - n0, nz - n0) / e;
          vec3 swirl = cross(grad, unitDir);
          float mag = max(length(swirl), 0.34);
          p += 0.30 * swirl / mag;
        }

        float m0 = fbm(p * 0.85 + vec3(5.2, 1.7, 9.1));
        float m1 = n3(p * 1.15 + vec3(11.7, -3.4, 2.3));
        float m2 = n3(p * 2.45 + vec3(2.9, 6.1, -5.8));
        float m4 = n3(p * 3.10 + vec3(-7.7, 3.3, 1.9));

        float hue = clamp(m0 * 6.0, 0.0, 5.999);
        int k = int(floor(hue));
        int kNext = (k + 1) >= 6 ? 0 : (k + 1);
        vec3 baseSwirl = mix(ddMineralStop(k), ddMineralStop(kNext), smoothstep(0.30, 0.70, fract(hue)));
        baseSwirl *= (0.64 + 0.88 * m4);

        // Leave ~65-70% clean obsidian-midnight navy between emerald/teal/amber ribbons
        float stream = smoothstep(0.50, 0.80, m1 * 0.78 + m2 * 0.22);
        vec3 col = baseSwirl * stream;
        float rimRibbon = smoothstep(0.0, 0.045, stream) * (1.0 - smoothstep(0.045, 0.12, stream));
        col += vec3(0.012, 0.028, 0.085) * rimRibbon * 0.18;
        return deepBase + col;
      }

      // Crisp 4-flake-per-cell micro-facet bed: hard square glitter edges + clean dark gaps!
      vec3 ddEvalPackedFlakeBed(
        vec2 uv,
        vec2 planeDx,
        vec2 planeDy,
        vec3 tAxis,
        vec3 bAxis,
        vec3 macroN,
        vec3 sunDir,
        vec3 fillDir,
        vec3 vDir,
        vec3 pigment,
        float time,
        float baseDensity,
        float planeSeed
      ) {
        float fpMax = max(length(planeDx), length(planeDy));
        float fpMin = min(length(planeDx), length(planeDy));
        // Geometric-mean footprint avoids horizontal streak smearing on grazing horizons
        float fp = max(mix(fpMin, sqrt(max(fpMax * fpMin, 1e-8)), 0.65), 1e-4);
        // Fine velvety jewel-dust scale (no chunky confetti tiles, no sub-pixel static)
        float contLod = max(log2(max(fp * baseDensity * 4.8, 1.0)), 0.0);
        float lod0 = floor(contLod);
        // Tight crossfade minimizes double-scale mush so flakes stay individually legible
        float lodF = smoothstep(0.28, 0.72, fract(contLod));

        vec3 accum = vec3(0.0);
        for (int lv = 0; lv < 2; lv++) {
          float wLv = (lv == 0) ? (1.0 - lodF) : lodF;
          if (wLv < 0.03) continue;
          float scale = baseDensity / exp2(lod0 + float(lv));
          vec2 p = uv * scale + vec2(37.4 * float(lv) + planeSeed, 81.9 * float(lv) - planeSeed * 0.6);
          vec2 cell = floor(p);
          vec2 local = fract(p);

          vec3 cellLit = pigment * 0.09;
          float bestLayerZ = -1.0;

          // 4 independently oriented micro-flakes per cell: k=2,3 rough mica bed; k=0,1 sharp top glitter!
          for (int k = 0; k < 4; k++) {
            float kf = float(k);
            vec2 fKey = cell + vec2(kf * 13.7 + planeSeed * 2.3, kf * 7.1 + float(lv) * 29.3);
            vec2 r0 = ddHash22(fKey + vec2(1.7, 9.3));
            vec2 r1 = ddHash22(fKey + vec2(17.1, 4.7));
            vec2 r2 = ddHash22(fKey + vec2(31.3, 19.9));
            float r3 = ddHash21(fKey + vec2(5.9, 43.1));
            float r4 = ddHash21(fKey + vec2(23.7, 11.3));

            bool isTopGlint = (k < 2);
            vec2 center = 0.14 + 0.72 * r0;
            // Crisp rotated square/rectangular micro-flake footprint with clean dark obsidian gaps
            vec2 d = local - center;
            float ang = r1.x * 6.2831853 + time * ((isTopGlint ? 0.42 : 0.14) * (r2.y < 0.5 ? -1.0 : 1.0));
            float ca = cos(ang);
            float sa = sin(ang);
            vec2 rd2 = vec2(ca * d.x + sa * d.y, -sa * d.x + ca * d.y);
            float halfW = isTopGlint ? (0.12 + 0.05 * r1.y) : (0.17 + 0.07 * r1.y);
            float halfH = halfW * (0.76 + 0.36 * r2.x);
            float boxDist = max(abs(rd2.x / halfW), abs(rd2.y / halfH));
            float cover = 1.0 - smoothstep(0.76, 0.98, boxDist);
            if (cover <= 0.02) continue;

            // Independent 3D random facet orientation across hemisphere
            vec2 tilt = (r1 * 2.0 - 1.0) * (isTopGlint ? 1.85 : 1.50);
            vec2 spinVec = vec2(ca, sa) * (isTopGlint ? 0.46 : 0.16);
            vec3 n = ddSafeNorm(macroN + tAxis * (tilt.x + spinVec.x) + bAxis * (tilt.y + spinVec.y));
            if (dot(n, vDir) < 0.0) n = -n;

            vec3 jitter = 0.74 + 0.52 * vec3(r1.y, r2.x, r2.y);
            vec3 albedo = pigment * 2.45 * jitter;
            float roughness = 0.85;

            if (isTopGlint) {
              // Cubic energy stratification: ~88% saturated jewel shimmer, ~12% sharp HDR stars
              float c3 = r4 * r4 * r4;
              float cubicPower = 0.06 + 0.94 * c3;
              if (r3 < 0.52) {
                vec3 warm = mix(vec3(1.0, 0.48, 0.18), vec3(1.0, 0.88, 0.58), r4);
                albedo = warm * (0.88 * cubicPower);
              } else {
                // Keep non-warm glints true to the actual emerald/teal/obsidian mineral pigment
                albedo *= (0.50 + 1.15 * cubicPower);
              }
              roughness = mix(0.25, 0.12, c3);
            }

            vec3 lit = ddGgxMultiScatter(sunDir, isTopGlint ? 9.4 : 3.4, vDir, n, albedo, roughness)
                     + ddGgxMultiScatter(fillDir, isTopGlint ? 4.4 : 1.9, vDir, n, albedo, roughness);
            float lift = isTopGlint ? (0.06 + 0.12 * max(n.y, 0.0)) : (0.11 + 0.14 * max(n.y, 0.0));
            lit += pigment * lift * jitter;

            // Painter's depth order keeps top glitter chips sharp over the dark mineral bed
            float layerZ = (isTopGlint ? 1.0 : 0.0) + r2.y * 0.8;
            if (layerZ > bestLayerZ) {
              cellLit = mix(cellLit, lit, cover);
              bestLayerZ = layerZ;
            }
          }

          accum += wLv * cellLit;
        }
        return accum;
      }

      ${SALT_PLATEAU_GLSL_HELPERS}

      void main() {
        #include <logdepthbuf_fragment>
        vec3 baseN = normalize(vNormalWorld);
        vec3 s = normalize(sunDir);
        vec3 v = normalize(cameraPosition - vWorldPos);

        // Early uniform exit for Salt Plateau (biome 12): mean-normalized CC0 detail, strata, wet shore & tracks
        if (biome >= 11.5) {
          float spCamDist = length(cameraPosition - vWorldPos);
          vec3 spCol = spShadeSaltPlateau(
            vUnit,
            vLocalPos,
            baseN,
            v,
            s,
            vRelief,
            seed,
            spCamDist,
            baseColor,
            accentColor,
            atmoColor,
            uSaltGroundTex,
            uSaltRockTex
          );
          float spManualAge = uTime - uScanTime;
          if (spManualAge >= 0.0 && spManualAge < 4.5) {
            float waveR = spManualAge * 58.0;
            float dScan = length(vWorldPos - uScanOrigin);
            float band = exp(-abs(dScan - waveR) * 0.14) * (1.0 - smoothstep(2.6, 4.5, spManualAge));
            spCol += uScanColor * band * 1.4;
          }
          gl_FragColor = vec4(clamp(max(spCol, vec3(0.0)), vec3(0.0), vec3(6.0)), 1.0);
          return;
        }

        // Early uniform exit for Diamond Dust (biome 11): linear HDR straight into EffectComposer
        if (biome >= 10.5) {
          float camDist = length(cameraPosition - vWorldPos);
          float diffuse = smoothstep(-0.10, 0.78, dot(baseN, s));
          float ndv = clamp(dot(baseN, v), 0.0, 1.0);
          vec3 keyL = ddSafeNorm(vec3(s.x * 0.86 + 0.25, max(s.y, 0.45), s.z * 0.86 - 0.18));
          vec3 fillL = ddSafeNorm(vec3(-keyL.x * 0.75, 0.62, -keyL.z * 0.75));
          vec3 pigment = ddMineralPigment(vUnit, uTime);

          // Sharper pow(8) triplanar weights keep each flake on one crisp dominant plane (minimal seam mush)
          vec3 tw = triplanarWeights(baseN);
          tw = tw * tw;
          tw /= max(0.0001, tw.x + tw.y + tw.z);
          vec3 dPx = dFdx(vLocalPos);
          vec3 dPy = dFdy(vLocalPos);
          float baseDensity = 28.0;
          float useSsaa = 1.0 - smoothstep(140.0, 520.0, camDist);
          int taps = useSsaa > 0.35 ? 3 : 2;
          float invTaps = 1.0 / float(taps);

          vec3 flakeCol = vec3(0.0);
          for (int tap = 0; tap < 3; tap++) {
            if (tap >= taps) break;
            vec2 off = vec2(0.0);
            if (tap == 1) off = vec2(0.32, 0.22);
            else if (tap == 2) off = vec2(-0.30, 0.26);
            vec3 offP = vLocalPos + dPx * off.x + dPy * off.y;
            vec3 sampleC = vec3(0.0);
            if (tw.x >= 0.08) {
              sampleC += ddEvalPackedFlakeBed(offP.yz, dPx.yz, dPy.yz, vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), baseN, keyL, fillL, v, pigment, uTime, baseDensity, 1.7) * tw.x;
            }
            if (tw.y >= 0.08) {
              sampleC += ddEvalPackedFlakeBed(offP.xz, dPx.xz, dPy.xz, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), baseN, keyL, fillL, v, pigment, uTime, baseDensity, 7.3) * tw.y;
            }
            if (tw.z >= 0.08) {
              sampleC += ddEvalPackedFlakeBed(offP.xy, dPx.xy, dPy.xy, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), baseN, keyL, fillL, v, pigment, uTime, baseDensity, 13.1) * tw.z;
            }
            flakeCol += sampleC * invTaps;
          }

          // Delicate obsidian-teal Fresnel edge only in orbit (prevents milky haze on grazing near horizons)
          float clearF = ddSchlickFresnel(ndv, 0.04);
          float rimPow = max(1.0 - ndv, 0.0);
          float rimCurve = rimPow * rimPow * rimPow * rimPow;
          float orbitRimMask = smoothstep(baseRadius * 0.45, baseRadius * 1.25, camDist);
          vec3 edgeTint = mix(vec3(0.03, 0.16, 0.24), vec3(0.62, 0.56, 0.34), 0.20 + 0.25 * max(dot(vUnit, keyL), 0.0));
          vec3 rimGlow = edgeTint * (rimCurve * 0.14 + clearF * 0.03) * orbitRimMask;

          // Radar scan pulse compatibility on landing/survey
          vec3 ddScanGlow = vec3(0.0);
          float ddManualAge = uTime - uScanTime;
          if (ddManualAge >= 0.0 && ddManualAge < 4.5) {
            float waveR = ddManualAge * 58.0;
            float dScan = length(vWorldPos - uScanOrigin);
            float band = exp(-abs(dScan - waveR) * 0.14) * (1.0 - smoothstep(2.6, 4.5, ddManualAge));
            ddScanGlow += uScanColor * band * 1.4;
          }

          // Keep obsidian base crisp and dark while allowing rare diamond glints up to 14.0 HDR
          vec3 ddCol = flakeCol * (0.34 + 0.72 * max(diffuse, 0.18)) + rimGlow + ddScanGlow;
          gl_FragColor = vec4(clamp(max(ddCol, vec3(0.0)), vec3(0.0), vec3(14.0)), 1.0);
          return;
        }

        // Early uniform exit for Planetary Cloud Sea (biome 10): linear HDR straight into EffectComposer
        if (biome >= 9.5) {
          vec3 csCol = csShadeCloudSea(vUnit, baseN, v, s, uTime, seed, uCloudSeaPaletteMix);
          float csManualAge = uTime - uScanTime;
          if (csManualAge >= 0.0 && csManualAge < 4.5) {
            float waveR = csManualAge * 58.0;
            float dScan = length(vWorldPos - uScanOrigin);
            float band = exp(-abs(dScan - waveR) * 0.14) * (1.0 - smoothstep(2.6, 4.5, csManualAge));
            csCol += uScanColor * band * 1.4;
          }
          gl_FragColor = vec4(clamp(max(csCol, vec3(0.0)), vec3(0.0), vec3(7.5)), 1.0);
          return;
        }

        vec3 p = vUnit * 2.6 + vec3(seed, -seed * 0.7, seed * 0.4);
        vec3 warp = vec3(fbm(p + 1.3), fbm(p - 2.7), fbm(p + 4.1)) * 0.65;
        float micro = fbm(vUnit * 18.0 + seed);
        float camDist = length(cameraPosition - vWorldPos);
        float nearWeight = 1.0 - smoothstep(140.0, 680.0, camDist);

        // World-space triplanar PBR detail (1-12 m scale) fades smoothly with distance to prevent moire
        vec3 triAlb = triplanarAlbedo(uDetailAlbedo, vWorldPos, baseN, 0.075);
        vec3 triBump = triplanarBumpDelta(uDetailNormal, vWorldPos, baseN, 0.075);
        float worldGrain = fbm(vWorldPos * 0.14 + vec3(seed));
        vec3 n = normalize(baseN + triBump * (0.38 * nearWeight));

        // Slope angle relative to outward spherical normal drives Planet Tech v4 cliff rock splatting
        float slope = 1.0 - clamp(abs(dot(baseN, normalize(vUnit))), 0.0, 1.0);
        float cliffMask = smoothstep(0.14, 0.44, slope);

        float ndl = dot(n, s);
        float diffuse = smoothstep(-0.10, 0.78, ndl);
        float rim = pow(max(1.0 - clamp(dot(baseN, v), 0.0, 1.0), 1e-4), 3.4);

        vec3 albedo = baseColor;
        float specMask = 0.0;
        vec3 emissive = vec3(0.0);

        if (biome < 0.5) {
          // Liquid Oceanic: recessed specular oceans + sandy shores + alpine peaks
          float land = smoothstep(-0.008, 0.005, vRelief);
          float seaDepth = smoothstep(-0.022, -0.006, vRelief);
          vec3 sea = mix(baseColor * 0.52, baseColor * 1.25, seaDepth);
          vec3 coast = mix(accentColor, vec3(0.24, 0.38, 0.28), smoothstep(0.006, 0.032, vRelief));
          coast = mix(coast, vec3(0.86, 0.91, 0.95), smoothstep(0.042, 0.066, vRelief + micro * 0.006));
          coast = mix(coast, vec3(0.26, 0.28, 0.31), cliffMask * 0.65);
          albedo = mix(sea, coast * (0.82 + 0.32 * micro), land);
          specMask = (1.0 - land) * 0.72;
        } else if (biome < 1.5) {
          // Solid Arid Canyon (Hurston / Daymar): terracotta mesas, strata, dark cliff walls
          float elevNorm = clamp((vRelief + 0.048) / 0.11, 0.0, 1.0);
          float strata = 0.5 + 0.5 * sin(vRelief * 420.0 + micro * 2.4 + worldGrain * 1.5);
          albedo = mix(baseColor * 0.58, accentColor, smoothstep(0.18, 0.85, elevNorm)) * (0.76 + 0.24 * strata + 0.12 * micro);
          albedo = mix(albedo, baseColor * 0.38, cliffMask * 0.62);
        } else if (biome < 2.5) {
          // Glacial Cryo Ice (MicroTech): snow-capped alpine crests, dark slate cliffs, specular crevasses
          float crack = 1.0 - smoothstep(-0.026, -0.004, vRelief);
          float crest = smoothstep(-0.004, 0.042, vRelief);
          albedo = mix(baseColor * 0.88, accentColor, crest);
          albedo = mix(albedo, vec3(0.14, 0.44, 0.68), crack * 0.72);
          albedo = mix(albedo, vec3(0.18, 0.24, 0.32), cliffMask * 0.75);
          specMask = 0.42 * (1.0 - cliffMask * 0.7);
        } else if (biome < 3.5) {
          // Sulfur/Magma Volcanic (Pyro): dark cooled basalt ridges + sharp glowing magma rifts
          float fissure = smoothstep(0.40, 0.68, micro);
          float lava = (1.0 - smoothstep(-0.024, -0.004, vRelief)) * fissure;
          float peak = smoothstep(0.012, 0.062, vRelief);
          albedo = mix(baseColor * 0.56, baseColor * 1.28, micro * 0.55 + peak * 0.45);
          albedo = mix(albedo, vec3(0.08, 0.065, 0.06), cliffMask * 0.72);
          emissive = mix(vec3(1.15, 0.24, 0.02), vec3(1.55, 0.82, 0.20), 1.0 - smoothstep(-0.032, -0.012, vRelief)) * lava * 1.65;
        } else if (biome < 4.5) {
          // Emerald Biosphere: turquoise seas + lush continents + rocky alpine peaks
          float land = smoothstep(-0.008, 0.004, vRelief);
          vec3 sea = vec3(0.06, 0.28, 0.38);
          vec3 jungle = mix(baseColor, accentColor, smoothstep(0.004, 0.042, vRelief + micro * 0.006));
          jungle = mix(jungle, vec3(0.84, 0.90, 0.94), smoothstep(0.046, 0.068, vRelief));
          jungle = mix(jungle, vec3(0.24, 0.26, 0.28), cliffMask * 0.68);
          albedo = mix(sea, jungle * (0.84 + 0.26 * micro), land);
          specMask = (1.0 - land) * 0.5;
        } else if (biome < 5.5) {
          // Gaseous Ringed Giant: swirling zonal bands coupled to 3D equatorial bulge
          float bandCoord = vUnit.y * 12.0 + vRelief * 28.0 + warp.x * 1.8 + fbm(vec3(vUnit.x * 4.0, vUnit.y * 16.0, vUnit.z * 4.0)) * 1.2;
          float bands = 0.5 + 0.5 * sin(bandCoord * 3.14159);
          albedo = mix(baseColor, accentColor, bands) * (0.85 + 0.25 * micro);
        } else if (biome < 6.5) {
          // Bioluminescent Jungle: dark teal canopy with glowing cyan-emerald valley veins
          float valley = 1.0 - smoothstep(-0.022, 0.002, vRelief);
          float canopy = smoothstep(-0.004, 0.048, vRelief);
          albedo = mix(baseColor * 0.72, vec3(0.08, 0.36, 0.34), canopy) * (0.82 + 0.3 * micro);
          albedo = mix(albedo, vec3(0.09, 0.14, 0.18), cliffMask * 0.6);
          emissive = accentColor * valley * (0.55 + 0.45 * micro) * 1.35;
          specMask = valley * 0.35;
        } else if (biome < 7.5) {
          // Solid Crystalline Tundra: indigo glacier flats + shimmering crystal spires
          float spire = smoothstep(0.012, 0.056, vRelief);
          albedo = mix(baseColor, accentColor, spire) * (0.85 + 0.28 * micro);
          albedo = mix(albedo, vec3(0.20, 0.24, 0.36), cliffMask * 0.55);
          emissive = accentColor * spire * 0.28;
          specMask = 0.25 + spire * 0.65;
        } else if (biome < 8.5) {
          // Pyro Sulfuric Caldera: ochre travertine terraces + basalt cliffs + luminous sulfur rifts
          float vent = 1.0 - smoothstep(-0.028, -0.004, vRelief);
          float strata = 0.5 + 0.5 * sin(vRelief * 360.0 + micro * 3.0);
          albedo = mix(baseColor * 0.72, accentColor * 0.88, smoothstep(-0.02, 0.04, vRelief)) * (0.78 + 0.24 * strata);
          albedo = mix(albedo, vec3(0.18, 0.14, 0.11), cliffMask * 0.72);
          emissive = vec3(1.0, 0.74, 0.16) * vent * (0.65 + 0.35 * micro) * 1.55;
          specMask = vent * 0.42;
        } else {
          // Verdant Meadow: sunlit botanical grasslands, wildflower plateaus, shallow stream basins, exposed rock cliffs
          float stream = 1.0 - smoothstep(-0.016, -0.003, vRelief);
          float meadowMix = smoothstep(-0.004, 0.036, vRelief + (micro - 0.5) * 0.012);
          vec3 lush = mix(baseColor, accentColor, meadowMix * (0.45 + 0.55 * worldGrain));
          lush = mix(lush, vec3(0.30, 0.28, 0.24), cliffMask * 0.72);
          albedo = mix(lush, vec3(0.14, 0.46, 0.54), stream * 0.78);
          specMask = stream * 0.55;
        }

        // Apply triplanar PBR albedo grain on non-gaseous solid/meadow/glacial crusts when close
        if (biome < 4.5 || biome > 5.5) {
          vec3 detailFactor = mix(vec3(1.0), mix(vec3(0.68), triAlb * 1.68, 0.65) * (0.86 + 0.28 * worldGrain), nearWeight * 0.88);
          albedo *= detailFactor;
        }

        // Polar frost caps on temperate/icy/meadow worlds
        if (biome < 2.5 || (biome > 3.5 && biome < 4.5) || biome > 8.5) {
          float pole = smoothstep(0.78, 0.94, abs(vUnit.y) + (micro - 0.5) * 0.08);
          albedo = mix(albedo, vec3(0.86, 0.92, 0.96), pole * 0.75);
        }

        // Star Citizen-style holographic radar scan pulse (manual E scan + gentle seeded ambient survey sweep)
        vec3 scanGlow = vec3(0.0);
        float manualAge = uTime - uScanTime;
        if (manualAge >= 0.0 && manualAge < 4.5) {
          float waveR = manualAge * 58.0;
          float dScan = length(vWorldPos - uScanOrigin);
          float band = exp(-abs(dScan - waveR) * 0.14) * (1.0 - smoothstep(2.6, 4.5, manualAge));
          float grid = smoothstep(0.91, 0.99, max(max(abs(sin(vWorldPos.x * 0.52)), abs(sin(vWorldPos.y * 0.52))), abs(sin(vWorldPos.z * 0.52))));
          scanGlow += uScanColor * (band * 1.55 + band * grid * 2.1);
        }
        // Seeded ambient planetary survey pulse visible when exploring near the surface
        if (nearWeight > 0.05) {
          float period = 13.0 + fract(seed * 3.17) * 8.0;
          float phase = mod(uTime + seed * 11.3, period);
          if (phase < 4.2) {
            float ambR = phase * 42.0;
            float dAmb = length(vWorldPos - uAmbientOrigin);
            float band = exp(-abs(dAmb - ambR) * 0.16) * (1.0 - smoothstep(2.4, 4.2, phase)) * nearWeight;
            float grid = smoothstep(0.92, 0.99, max(max(abs(sin(vWorldPos.x * 0.46)), abs(sin(vWorldPos.y * 0.46))), abs(sin(vWorldPos.z * 0.46))));
            scanGlow += uScanColor * (band * 0.62 + band * grid * 0.95);
          }
        }

        vec3 halfVec = ddSafeNorm(s + v);
        float spec = pow(max(0.0, dot(n, halfVec)) + 1e-4, 42.0) * specMask * diffuse;
        vec3 ambient = albedo * 0.065 + atmoColor * 0.025;
        vec3 rayleighRim = atmoColor * rim * (0.14 + 0.86 * diffuse) * 0.56;
        vec3 col = ambient + albedo * diffuse * 1.18 + vec3(0.95, 0.98, 1.0) * spec + rayleighRim + emissive + scanGlow;
        // Output strictly linear HDR into EffectComposer's HalfFloatType target (OutputPass owns ACES + sRGB)
        gl_FragColor = vec4(clamp(max(col, vec3(0.0)), vec3(0.0), vec3(10.0)), 1.0);
      }`,
    fog: false,
  });

  // Refresh texture uniforms asynchronously once browser PBR maps finish loading;
  // unsubscribe cleanly on material dispose so syncCosmosSeed never retains stale closures.
  const { unsubscribe } = getProceduralDetailMaps(() => {
    if (!proceduralDetailMaps) return;
    mat.uniforms.uDetailAlbedo.value = proceduralDetailMaps.albedo;
    mat.uniforms.uDetailNormal.value = proceduralDetailMaps.normal;
  });
  const saltSub =
    body.biome === "salt_plateau"
      ? getSaltPlateauMaps(() => {
          const latest = getSaltPlateauMaps();
          mat.uniforms.uSaltGroundTex.value = latest.ground;
          mat.uniforms.uSaltRockTex.value = latest.rock;
        })
      : null;
  mat.addEventListener("dispose", () => {
    unsubscribe();
    saltSub?.unsubscribe();
  });

  return mat;
}

export function buildPlanetaryRings(body: CelestialBody) {
  const group = new THREE.Group();
  group.name = `${body.id}-ring-system`;
  const inner = body.ringInnerRadius!;
  const outer = body.ringOuterRadius!;

  // High-resolution 2048-sample fine ringlet DataTexture (cassini & encke divisions + icy density variations)
  const samples = 2048;
  const data = new Uint8Array(samples * 4);
  for (let i = 0; i < samples; i++) {
    const u = i / (samples - 1);
    const fineBand =
      0.72 +
      Math.sin(u * 145) * 0.1 +
      Math.sin(u * 420) * 0.07 +
      Math.sin(u * 980) * 0.04;
    const encke = Math.abs(u - 0.84) < 0.014 ? 0.15 : 1.0;
    const innerTaper = THREE.MathUtils.smoothstep(u, 0, 0.06);
    const outerTaper = 1 - THREE.MathUtils.smoothstep(u, 0.93, 1.0);
    const density = THREE.MathUtils.clamp((0.55 + Math.sin(u * 38) * 0.25 + Math.sin(u * 112) * 0.14) * encke * innerTaper * outerTaper, 0.08, 0.95);
    data.set(
      [
        Math.round(Math.min(255, 252 * fineBand)),
        Math.round(Math.min(255, 244 * fineBand)),
        Math.round(Math.min(255, 224 * fineBand)),
        Math.round(density * 235),
      ],
      i * 4,
    );
  }

  const texture = new THREE.DataTexture(data, samples, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 16;
  texture.needsUpdate = true;

  const material = new THREE.MeshStandardMaterial({
    color: body.ringColor,
    map: texture,
    roughness: 0.88,
    metalness: 0.05,
    emissive: body.ringColor,
    emissiveIntensity: 0.18,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: false,
  });

  // In browser runtime, enrich Saturn's ring with shipped Ring_baseColor.webp if available
  if (typeof document !== "undefined" && body.id === "saturn") {
    new THREE.TextureLoader().load("/assets/models/solar_system/textures/Ring_baseColor.webp", (ringTex) => {
      ringTex.colorSpace = THREE.SRGBColorSpace;
      ringTex.anisotropy = 16;
      ringTex.needsUpdate = true;
      material.map = ringTex;
      material.needsUpdate = true;
    });
  }

  // Real Cassini gap separates the dense inner ring and the finer outer ring
  const gapStart = inner + (outer - inner) * 0.48;
  const gapEnd = inner + (outer - inner) * 0.53;
  for (const [start, end] of [
    [inner, gapStart],
    [gapEnd, outer],
  ]) {
    const geometry = new THREE.RingGeometry(start, end, 256, 8);
    const positions = geometry.getAttribute("position");
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < positions.count; i++) {
      const radius = Math.hypot(positions.getX(i), positions.getY(i));
      uv.setXY(i, (radius - inner) / (outer - inner), 0.5);
    }
    const ring = new THREE.Mesh(geometry, material);
    ring.receiveShadow = true;
    ring.frustumCulled = true;
    group.add(ring);
  }
  group.rotation.x = -Math.PI / 2 + THREE.MathUtils.degToRad(26.7);
  group.rotation.z = THREE.MathUtils.degToRad(8);
  return group;
}

/** Baked 1024x1024 PBR metallic hull armor plating & glowing energy conduit textures for Warp Gates. */
function getWarpHullTextures() {
  if (warpHullTextures) {
    return warpHullTextures;
  }
  const configure = (tex: THREE.Texture, isColor: boolean) => {
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(8, 3);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 16;
    tex.needsUpdate = true;
    return tex;
  };
  if (typeof document !== "undefined") {
    const loader = new THREE.TextureLoader();
    warpHullTextures = {
      map: configure(loader.load(PBR_TEXTURE_PATHS.warpgateAlbedo), true),
      normalMap: configure(loader.load(PBR_TEXTURE_PATHS.warpgateNormal), false),
      roughnessMap: configure(loader.load(PBR_TEXTURE_PATHS.warpgateRoughness), false),
      emissiveMap: configure(loader.load(PBR_TEXTURE_PATHS.warpgateEmissive), true),
    };
    return warpHullTextures;
  }
  // Lightweight 4x4 fallback for headless Node test environments without DOM
  const fallbackMap = configure(new THREE.DataTexture(new Uint8Array(4 * 4 * 4).fill(140), 4, 4), true);
  const fallbackEmissive = configure(new THREE.DataTexture(new Uint8Array(4 * 4 * 4).fill(64), 4, 4), true);
  warpHullTextures = { map: fallbackMap, emissiveMap: fallbackEmissive };
  return warpHullTextures;
}

export function buildWarpGate(body: CelestialBody) {
  const group = new THREE.Group();
  group.name = "warp-gate-structure";

  const { map: hullMap, normalMap: hullNormal, roughnessMap: hullRoughness, emissiveMap: hullEmissive } = getWarpHullTextures();

  const titanium = new THREE.MeshStandardMaterial({
    color: 0xc8d8e6,
    map: hullMap,
    ...(hullNormal ? { normalMap: hullNormal, normalScale: new THREE.Vector2(1.2, 1.2) } : { bumpMap: hullMap, bumpScale: 1.8 }),
    ...(hullRoughness ? { roughnessMap: hullRoughness } : {}),
    roughness: 0.42,
    metalness: 0.88,
    emissive: 0x38bdf8,
    emissiveMap: hullEmissive,
    emissiveIntensity: 0.65,
    fog: false,
  });

  const darkArmor = new THREE.MeshStandardMaterial({
    color: 0x3f5062,
    map: hullMap,
    ...(hullNormal ? { normalMap: hullNormal, normalScale: new THREE.Vector2(1.0, 1.0) } : {}),
    ...(hullRoughness ? { roughnessMap: hullRoughness } : {}),
    roughness: 0.52,
    metalness: 0.84,
    emissive: 0x0c2438,
    emissiveIntensity: 0.25,
    fog: false,
  });

  const plasmaGlow = new THREE.MeshBasicMaterial({ color: 0x7dd3fc, fog: false });
  const hotCoreGlow = new THREE.MeshBasicMaterial({ color: 0xe0f2fe, fog: false });

  // Primary octagonal load-bearing frame (high 24-segment tube cross-section, 8 octagonal sides)
  const frame = new THREE.Mesh(new THREE.TorusGeometry(body.radius * 0.93, 25, 24, 8), titanium);
  frame.name = "titanium-octagonal-frame";
  frame.frustumCulled = true;
  group.add(frame);

  // High-poly precision inner accelerator ring (160 tubular x 28 radial = 8,960 tris)
  const innerAccel = new THREE.Mesh(
    new THREE.TorusGeometry(body.radius * 0.832, 9.5, 28, 160),
    darkArmor,
  );
  innerAccel.name = "inner-accelerator-ring";
  innerAccel.frustumCulled = true;
  group.add(innerAccel);

  // Inner plasma waveguide halo
  const rim = new THREE.Mesh(new THREE.TorusGeometry(body.radius * 0.815, 3.6, 16, 160), plasmaGlow);
  rim.frustumCulled = true;
  group.add(rim);

  // Outer gyroscopic field containment ring (160 x 20 = 6,400 tris)
  const outerRing = new THREE.Mesh(
    new THREE.TorusGeometry(body.radius * 1.025, 6.2, 20, 160),
    titanium,
  );
  outerRing.name = "outer-containment-ring";
  outerRing.frustumCulled = true;
  group.add(outerRing);

  // 8 multi-tiered armored pylon assemblies + plasma emitters + radiator fins
  const pylonGeo = new THREE.BoxGeometry(36, 74, 72);
  const capGeo = new THREE.CylinderGeometry(16, 22, 18, 16);
  const coilGeo = new THREE.TorusGeometry(14, 2.4, 12, 32);
  const stripGeo = new THREE.BoxGeometry(6, 52, 76);
  const finGeo = new THREE.BoxGeometry(10, 88, 16);

  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    const pylonGroup = new THREE.Group();
    pylonGroup.position.set(
      Math.cos(angle) * body.radius * 0.93,
      Math.sin(angle) * body.radius * 0.93,
      0,
    );
    pylonGroup.rotation.z = angle - Math.PI / 2;

    const housing = new THREE.Mesh(pylonGeo, titanium);
    housing.frustumCulled = true;
    pylonGroup.add(housing);

    // Inward-facing plasma emitter nozzle pointing at the portal center
    const nozzle = new THREE.Mesh(capGeo, darkArmor);
    nozzle.position.set(0, -39, 0);
    nozzle.frustumCulled = true;
    pylonGroup.add(nozzle);

    const coil = new THREE.Mesh(coilGeo, hotCoreGlow);
    coil.rotation.x = Math.PI / 2;
    coil.position.set(0, -44, 0);
    coil.frustumCulled = true;
    pylonGroup.add(coil);

    const light = new THREE.Mesh(stripGeo, plasmaGlow);
    light.frustumCulled = true;
    pylonGroup.add(light);

    for (const side of [-1, 1]) {
      const fin = new THREE.Mesh(finGeo, darkArmor);
      fin.position.set(side * 24, 10, 0);
      fin.frustumCulled = true;
      pylonGroup.add(fin);
    }

    group.add(pylonGroup);
  }

  // 16 secondary radial field struts linking inner accelerator ring and outer containment ring
  const strutGeo = new THREE.CylinderGeometry(3.2, 4.4, body.radius * 0.19, 12);
  for (let i = 0; i < 16; i++) {
    const angle = (i * Math.PI) / 8 + Math.PI / 16;
    const strut = new THREE.Mesh(strutGeo, darkArmor);
    strut.position.set(
      Math.cos(angle) * body.radius * 0.93,
      Math.sin(angle) * body.radius * 0.93,
      0,
    );
    strut.rotation.z = angle - Math.PI / 2;
    strut.frustumCulled = true;
    group.add(strut);
  }

  // High-resolution swirling wormhole event horizon with star parallax, FBM vortex & lensing rim
  const portal = new THREE.Mesh(
    new THREE.CircleGeometry(body.radius * 0.81, 160),
    new THREE.ShaderMaterial({
      uniforms: { time: { value: 0 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec2 vUv;
        uniform float time;

        float hash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
            mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * vnoise(p);
            p = p * 2.07 + vec2(1.7, 9.2);
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;
          float angle = atan(p.y, p.x);

          // Logarithmic spiral warp coordinates
          float swirl = angle + 3.4 * (1.0 - r) - time * 0.72;
          vec2 warpUv = vec2(cos(swirl), sin(swirl)) * (1.8 + r * 3.2) + vec2(time * 0.25, -time * 0.18);
          float nebula = fbm(warpUv);
          float filaments = fbm(warpUv * 2.2 - vec2(time * 0.65, time * 0.42));

          // Concentric gravitational energy ripples
          float wave = 0.5 + 0.5 * sin(r * 34.0 - angle * 5.0 - time * 2.4 + nebula * 3.8);
          float lensingRim = pow(r, 4.2);
          float coreSink = exp(-r * 3.6);

          // Distant stars visible through the wormhole aperture
          vec2 starCell = floor((p * 18.0) + vec2(cos(time * 0.08), sin(time * 0.08)));
          float starSeed = hash21(starCell);
          float star = step(0.965, starSeed) * (1.0 - r * 0.7) * (0.6 + 0.4 * sin(time * 3.0 + starSeed * 40.0));

          vec3 deepVoid = vec3(0.015, 0.04, 0.14);
          vec3 azureMid = vec3(0.05, 0.48, 0.94);
          vec3 violetArc = vec3(0.38, 0.34, 0.96);
          vec3 brightEdge = vec3(0.68, 0.95, 1.0);

          vec3 col = mix(deepVoid, azureMid, clamp(nebula * 0.72 + wave * 0.32, 0.0, 1.0));
          col = mix(col, violetArc, smoothstep(0.45, 0.85, filaments) * 0.52);
          col += brightEdge * (lensingRim * 0.95 + pow(wave * filaments, 2.0) * 0.55);
          col += vec3(0.85, 0.96, 1.0) * (coreSink * 0.42 + star * 1.4);

          float edgeFade = 1.0 - smoothstep(0.95, 1.0, r);
          float alpha = clamp((0.68 + nebula * 0.22 + lensingRim * 0.28) * edgeFade, 0.0, 0.96);
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  portal.name = "swirling-azure-portal-horizon";
  portal.frustumCulled = true;
  group.add(portal);

  // Orbiting plasma energy particles around the gate aperture
  const pCount = 240;
  const pPos = new Float32Array(pCount * 3);
  for (let i = 0; i < pCount; i++) {
    const a = (i / pCount) * Math.PI * 2 * 3;
    const rad = body.radius * (0.76 + (i % 19) * 0.0085);
    pPos[i * 3] = Math.cos(a) * rad;
    pPos[i * 3 + 1] = Math.sin(a) * rad;
    pPos[i * 3 + 2] = ((i % 11) - 5) * 4.5;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({
    color: 0xbae6fd,
    size: 7.5,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const portalParticles = new THREE.Points(pGeo, pMat);
  portalParticles.name = "warp-gate-energy-motes";
  portalParticles.frustumCulled = true;
  group.add(portalParticles);

  return { group, frame, portal, portalParticles };
}
