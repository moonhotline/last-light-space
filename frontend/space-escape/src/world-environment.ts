import * as THREE from "three";
import { HOME_COLLAR_RADIUS, HOME_PLANET_SPHERE, homeSphereRelief } from "../shared/home-planet";
import {
  clamp,
  geothermalRiftInfo,
  groundAt,
  hash,
  noise,
  ROCKS,
  smooth,
  terrainMesh,
  THERMALS,
} from "../shared/map";
import {
  PBR_TEXTURE_PATHS,
  buildAtmosphereMaterial,
  buildHorizonLimbMaterial,
  buildPlanetCloudMaterial,
} from "./celestial-visuals";
import { createRadialGlowTexture } from "./asset-loader";
import {
  createWeatherSurfaceUniforms,
  enhanceTerrainWeatherShader,
  type WeatherSurfaceUniforms,
} from "./weather-surface-shader";

export const BASIC_VERTEX_SHADER = `varying vec2 vUv; varying vec3 vNormal; varying vec3 vPosition; void main(){vUv=uv;vNormal=normal;vPosition=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;

export const glowMaterial = (color: number, opacity = 0.5) =>
  new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });

export interface BasinEnvironmentResult {
  terrain: THREE.Mesh;
  rocks: THREE.InstancedMesh;
  riftAtmosphere: THREE.Group;
  homePlanetGroup: THREE.Group;
  riftUniforms: { time: { value: number } };
  weatherSurfaceUniforms: WeatherSurfaceUniforms;
  cloudUniforms: { time: { value: number }; opacity: { value: number } };
  limbUniforms: { intensity: { value: number } };
  atmoUniforms: { intensity: { value: number } };
}

/** Build the playable 3.58 km basin mesh, instanced rocks, and converged spherical home planet. */
export function buildBasinEnvironment(): BasinEnvironmentResult {
  const dummy = new THREE.Object3D();
  const { vertices, indices } = terrainMesh();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
  g.setIndex(new THREE.BufferAttribute(indices, 1));
  g.computeVertexNormals();

  const normals = g.getAttribute("normal");
  const colors = new Float32Array(vertices.length);
  const riftGlow = new Float32Array(vertices.length / 3);
  const uv = new Float32Array((vertices.length / 3) * 2);
  const dark = new THREE.Color(0x252d38);
  const ice = new THREE.Color(0x8ecae6);
  const glacialCliff = new THREE.Color(0x5eaed6);
  const sand = new THREE.Color(0x7d8a96);
  const snow = new THREE.Color(0xe6f1fa);
  const redRock = new THREE.Color(0x8d4d3d);
  const blueIce = new THREE.Color(0x9fc4cf);
  const obsidianBasalt = new THREE.Color(0x12161d);
  const oceanDeep = new THREE.Color(0x114972);
  const oceanShoal = new THREE.Color(0x2884a8);
  const goldCoast = new THREE.Color(0xb88b52);
  const oliveHighland = new THREE.Color(0x4f6448);
  const coastalColor = new THREE.Color();
  const landColor = new THREE.Color();
  const temp = new THREE.Color();

  for (let i = 0; i < vertices.length / 3; i++) {
    const x = vertices[i * 3];
    const y = vertices[i * 3 + 1];
    const z = vertices[i * 3 + 2];
    const flat = normals.getY(i);
    const rift = geothermalRiftInfo(x, z);
    temp
      .copy(dark)
      .lerp(
        snow,
        smooth((flat - 0.66) / 0.32) * (0.48 + noise(x * 0.015, z * 0.015) * 0.44),
      );
    temp.lerp(sand, noise(x * 0.009 + 12, z * 0.009) * 0.16);
    temp.multiplyScalar(0.84 + noise(x * 0.11, z * 0.11) * 0.26);
    if (y > 155) temp.lerp(snow, smooth((y - 155) / 95) * Math.max(0, flat) * 0.62);
    const north = smooth((z - 520) / 420);
    const west = smooth((-x - 520) / 520) * smooth((-z - 60) / 620);
    const east = smooth((x - 520) / 560) * smooth((z + 180) / 720);
    temp.lerp(snow, north * 0.36);
    temp.lerp(redRock, west * 0.24);
    temp.lerp(blueIce, east * 0.32);

    // Beneath-the-Rings terraced glacial canyon cliffs and glowing geothermal lava fissures
    if (rift.terrace > 0.05 && flat < 0.88) {
      temp.lerp(glacialCliff, rift.terrace * smooth((0.88 - flat) / 0.32) * 0.82);
    } else if (rift.depth > 3) {
      temp.lerp(ice, clamp(rift.depth / 28, 0, 1) * 0.38);
    }
    if (rift.intensity > 0.06) {
      // Keep rift vertex albedo dark charred basalt; crisp flowing magma fissures are rendered
      // procedurally per-fragment in weather-surface-shader.ts so coarse terrain vertices never smear orange.
      const valleyPool = smooth((flat - 0.56) / 0.34);
      const heatMask = clamp(rift.intensity * valleyPool, 0, 1);
      temp.lerp(obsidianBasalt, clamp(rift.intensity * 0.78, 0, 0.88));
      riftGlow[i] = heatMask;
    }

    // Beyond the playable basin, smoothly transition the outer spherical collar into golden continents & sapphire seas
    const radialXZ = Math.hypot(x, z);
    if (radialXZ > 1450) {
      const collarBlend = smooth((radialXZ - 1450) / 950);
      const continent =
        noise(x * 0.00095 + 3.1, z * 0.00095 - 1.7) * 0.68 +
        noise(x * 0.0024 - 4.2, z * 0.0024 + 2.8) * 0.32;
      coastalColor.copy(oceanDeep).lerp(oceanShoal, smooth((continent - 0.32) / 0.2));
      landColor.copy(goldCoast).lerp(oliveHighland, smooth((continent - 0.52) / 0.28));
      coastalColor.lerp(landColor, smooth((continent - 0.45) / 0.14));
      temp.lerp(coastalColor, collarBlend * 0.92);
      riftGlow[i] *= 1 - collarBlend;
    }
    temp.toArray(colors, i * 3);
    uv[i * 2] = x / 35;
    uv[i * 2 + 1] = z / 35;
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.setAttribute("aRiftGlow", new THREE.BufferAttribute(riftGlow, 1));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));

  // Baked 1024x1024 seamless PBR terrain/rock textures (replaces CPU DataTexture loop at boot)
  const loadPbrMap = (url: string, isColor: boolean, repeat = 1, clampV = false) => {
    if (typeof document === "undefined") return null;
    const t = new THREE.TextureLoader().load(url);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = clampV ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    if (repeat !== 1) t.repeat.set(repeat, repeat);
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 16;
    return t;
  };
  const fallbackTex = new THREE.DataTexture(new Uint8Array(4 * 4 * 4).fill(180), 4, 4);
  fallbackTex.wrapS = fallbackTex.wrapT = THREE.RepeatWrapping;
  fallbackTex.needsUpdate = true;

  const terrainAlbedo = loadPbrMap(PBR_TEXTURE_PATHS.terrainAlbedo, true) ?? fallbackTex;
  const terrainNormal = loadPbrMap(PBR_TEXTURE_PATHS.terrainNormal, false);
  const terrainRoughness = loadPbrMap(PBR_TEXTURE_PATHS.terrainRoughness, false);

  const riftUniforms = { time: { value: 0 } };
  const weatherSurfaceUniforms = createWeatherSurfaceUniforms();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.09,
    map: terrainAlbedo,
    ...(terrainNormal
      ? { normalMap: terrainNormal, normalScale: new THREE.Vector2(0.95, 0.95) }
      : { bumpMap: terrainAlbedo, bumpScale: 0.28 }),
    ...(terrainRoughness ? { roughnessMap: terrainRoughness } : {}),
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  // Exact decoded linear RGB mean of shipped public/assets/textures/terrain-albedo.jpg (origin/main)
  enhanceTerrainWeatherShader(mat, weatherSurfaceUniforms, riftUniforms.time, {
    albedoMean: new THREE.Vector3(0.2598, 0.2722, 0.2799),
  });
  const terrain = new THREE.Mesh(g, mat);
  terrain.receiveShadow = true;

  // Volumetric canyon geothermal mist & warm rift underglow lights
  const riftAtmosphere = new THREE.Group();
  riftAtmosphere.name = "beneath-rings-rift-atmosphere";
  const mistCount = 260;
  const mistPos = new Float32Array(mistCount * 3);
  const mistCol = new Float32Array(mistCount * 3);
  const mistPhase = new Float32Array(mistCount);
  const warmMist = new THREE.Color(0xff8442);
  const coolMist = new THREE.Color(0xa6cde8);
  const mCol = new THREE.Color();
  for (let i = 0; i < mistCount; i++) {
    const z = -420 + hash(i, 71) * 600;
    const cx = -128 + Math.sin(z * 0.0105) * 46 + Math.cos(z * 0.0052) * 24;
    const x = cx + (hash(i, 73) - 0.5) * 68;
    const gy = groundAt(x, z);
    const lift = 3 + hash(i, 79) * 24;
    mistPos.set([x, gy + lift, z], i * 3);
    const warmMix = smooth((14 - lift) / 12) * smooth((24 - Math.abs(x - cx)) / 20);
    mCol.copy(coolMist).lerp(warmMist, warmMix * 0.75);
    mCol.toArray(mistCol, i * 3);
    mistPhase[i] = hash(i, 83) * Math.PI * 2;
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute("position", new THREE.BufferAttribute(mistPos, 3));
  mistGeo.setAttribute("color", new THREE.BufferAttribute(mistCol, 3));
  mistGeo.setAttribute("aPhase", new THREE.BufferAttribute(mistPhase, 1));
  const mistMat = new THREE.ShaderMaterial({
    uniforms: { time: riftUniforms.time },
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      attribute float aPhase;
      uniform float time;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec3 p = position;
        float drift = mod(time * 2.2 + aPhase * 3.0, 18.0);
        p.y += drift;
        p.x += sin(time * 0.45 + aPhase) * 3.5;
        vColor = color;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float viewDist = max(0.0, -mv.z);
        float distFade = 1.0 - smoothstep(450.0, 1100.0, viewDist);
        vAlpha = sin((drift / 18.0) * 3.14159) * 0.24 * distFade;
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(2400.0 / max(12.0, viewDist), 0.0, 96.0) * step(0.005, distFade);
      }`,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        if (d > 1.0) discard;
        float soft = pow(1.0 - d, 2.2);
        gl_FragColor = vec4(vColor, soft * vAlpha);
      }`,
  });
  const mistPoints = new THREE.Points(mistGeo, mistMat);
  mistPoints.name = "rift-geothermal-mist";
  mistPoints.frustumCulled = false;
  riftAtmosphere.add(mistPoints);

  for (const lz of [-300, -160, -20, 110]) {
    const lx = -128 + Math.sin(lz * 0.0105) * 46 + Math.cos(lz * 0.0052) * 24;
    const light = new THREE.PointLight(0xff5e1f, 38, 120, 1.6);
    light.position.set(lx, groundAt(lx, lz) + 8, lz);
    riftAtmosphere.add(light);
  }

  const rockGeo = new THREE.IcosahedronGeometry(1, 3);
  const rp = rockGeo.getAttribute("position");
  for (let i = 0; i < rp.count; i++) {
    const x = rp.getX(i);
    const y = rp.getY(i);
    const z = rp.getZ(i);
    const k = 0.86 + noise(x * 8 + 11, z * 8 + y * 2) * 0.24;
    rp.setXYZ(i, x * k, y * k, z * k);
  }
  rockGeo.computeVertexNormals();

  const rocks = new THREE.InstancedMesh(
    rockGeo,
    new THREE.MeshStandardMaterial({
      color: 0x586977,
      roughness: 0.9,
      map: terrainAlbedo,
      ...(terrainNormal
        ? { normalMap: terrainNormal, normalScale: new THREE.Vector2(0.95, 0.95) }
        : { bumpMap: terrainAlbedo, bumpScale: 0.28 }),
      ...(terrainRoughness ? { roughnessMap: terrainRoughness } : {}),
    }),
    ROCKS.length,
  );
  ROCKS.forEach((r, i) => {
    dummy.position.set(r.x, r.y + r.size * 0.3, r.z);
    dummy.scale.set(r.size, r.size * 0.8, r.size * 0.72);
    dummy.rotation.set(r.angle * 0.23, r.angle, r.angle * 0.12);
    dummy.updateMatrix();
    rocks.setMatrixAt(i, dummy.matrix);
  });
  rocks.castShadow = true;
  rocks.receiveShadow = true;

  // Converge the playable basin seamlessly into a complete high-poly spherical home planet.
  const homePlanetGroup = new THREE.Group();
  homePlanetGroup.name = "converged-home-planet";
  const { center: hpCenter, radius: hpRadius, cloudRadius: hpCloudR, atmosphereRadius: hpAtmoR } =
    HOME_PLANET_SPHERE;

  // 2. High-poly lower spherical home planet globe with baked 2048x1024 PBR ocean/continent maps
  const homeAlbedo = loadPbrMap(PBR_TEXTURE_PATHS.homeAlbedo, true, 1, true) ?? fallbackTex;
  const homeNormal = loadPbrMap(PBR_TEXTURE_PATHS.homeNormal, false, 1, true);
  const homeRoughness = loadPbrMap(PBR_TEXTURE_PATHS.homeRoughness, false, 1, true);
  const homeClouds = loadPbrMap(PBR_TEXTURE_PATHS.homeClouds, false, 1, true);

  // Start the lower spherical globe cleanly at the terrain collar edge and sculpt genuine 3D relief
  const collarTheta = Math.asin(Math.min(0.99, HOME_COLLAR_RADIUS / hpRadius));
  const globeThetaStart = Math.max(0, collarTheta - 0.015);
  const globeThetaLen = Math.PI - globeThetaStart;
  const planetGlobeGeo = new THREE.SphereGeometry(
    hpRadius - 1.0,
    192,
    96,
    0,
    Math.PI * 2,
    globeThetaStart,
    globeThetaLen,
  );
  // Displace vertices along unit normals with shared 3D tectonic/crater relief & elevation shading
  const globePos = planetGlobeGeo.getAttribute("position");
  const globeUv = planetGlobeGeo.getAttribute("uv");
  const globeColors = new Float32Array(globePos.count * 3);
  const gSea = new THREE.Color(0x527a96);
  const gCoast = new THREE.Color(0xc4b59c);
  const gRidge = new THREE.Color(0xd7d2c8);
  const gPeak = new THREE.Color(0xf2f7fa);
  const gTemp = new THREE.Color();

  for (let i = 0; i < globePos.count; i++) {
    const px = globePos.getX(i);
    const py = globePos.getY(i);
    const pz = globePos.getZ(i);
    const len = Math.hypot(px, py, pz) || 1;
    const nx = px / len;
    const ny = py / len;
    const nz = pz / len;
    const relief = homeSphereRelief(nx, ny, nz);
    const displacedR = hpRadius - 1.0 + relief;
    globePos.setXYZ(i, nx * displacedR, ny * displacedR, nz * displacedR);

    // Remap V to true equirectangular latitude [globeThetaStart..PI]
    const localV = globeUv.getY(i);
    const trueTheta = globeThetaStart + (1 - localV) * globeThetaLen;
    globeUv.setY(i, 1 - trueTheta / Math.PI);

    // Modulate baked PBR albedo gently by real 3D elevation (basins deeper, peaks crisp)
    if (relief < -6) {
      gTemp.copy(gSea).lerp(gCoast, clamp((relief + 42) / 36, 0, 1));
    } else if (relief < 75) {
      gTemp.copy(gCoast).lerp(gRidge, clamp((relief + 6) / 81, 0, 1));
    } else {
      gTemp.copy(gRidge).lerp(gPeak, clamp((relief - 75) / 110, 0, 1));
    }
    gTemp.toArray(globeColors, i * 3);
  }
  planetGlobeGeo.setAttribute("color", new THREE.BufferAttribute(globeColors, 3));
  globePos.needsUpdate = true;
  globeUv.needsUpdate = true;
  planetGlobeGeo.computeVertexNormals();

  const planetGlobe = new THREE.Mesh(
    planetGlobeGeo,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: homeAlbedo,
      ...(homeNormal
        ? { normalMap: homeNormal, normalScale: new THREE.Vector2(1.5, 1.5) }
        : { bumpMap: homeAlbedo, bumpScale: 14 }),
      ...(homeRoughness ? { roughnessMap: homeRoughness } : {}),
      roughness: 0.86,
      metalness: 0.08,
      emissive: 0x0a1c2e,
      emissiveIntensity: 0.22,
      polygonOffset: true,
      polygonOffsetFactor: 4,
      polygonOffsetUnits: 4,
    }),
  );
  planetGlobe.position.set(hpCenter.x, hpCenter.y, hpCenter.z);
  planetGlobe.name = "home-planet-globe";
  homePlanetGroup.add(planetGlobe);

  // 3. Multi-layered Swirling Orbital Cloud Deck (sunlit cumulus + clear polar eye over Kepler basin)
  const cloudMat = buildPlanetCloudMaterial({
    cloudMap: homeClouds,
    opacity: 0,
    polarClear: true,
    seed: 2087,
    tint: 0xf4faff,
  });
  const cloudUniforms = cloudMat.uniforms as { time: { value: number }; opacity: { value: number } };
  const cloudShell = new THREE.Mesh(new THREE.SphereGeometry(hpCloudR, 144, 96), cloudMat);
  cloudShell.position.set(hpCenter.x, hpCenter.y, hpCenter.z);
  cloudShell.name = "home-planet-clouds";
  homePlanetGroup.add(cloudShell);

  // 4a. Crisp Electric-Cyan Orbital Horizon Limb (FrontSide Fresnel Rayleigh rim above 3D mountain peaks)
  const homeLimbMat = buildHorizonLimbMaterial(0x4be3ff, 0);
  const limbUniforms = homeLimbMat.uniforms as { intensity: { value: number } };
  const homeLimb = new THREE.Mesh(new THREE.SphereGeometry(hpRadius + 195, 128, 96), homeLimbMat);
  homeLimb.position.set(hpCenter.x, hpCenter.y, hpCenter.z);
  homeLimb.name = "home-planet-horizon-limb";
  homePlanetGroup.add(homeLimb);

  // 4b. Outer Rayleigh Atmosphere Limb Halo (BackSide soft feather fading to 0 inside basin)
  const homeAtmoMat = buildAtmosphereMaterial(0x48c9ff, 0, false);
  const atmoUniforms = homeAtmoMat.uniforms as { intensity: { value: number } };
  const homeAtmo = new THREE.Mesh(new THREE.SphereGeometry(hpAtmoR, 128, 96), homeAtmoMat);
  homeAtmo.position.set(hpCenter.x, hpCenter.y, hpCenter.z);
  homeAtmo.name = "home-planet-atmosphere";
  homePlanetGroup.add(homeAtmo);

  return { terrain, rocks, riftAtmosphere, homePlanetGroup, riftUniforms, weatherSurfaceUniforms, cloudUniforms, limbUniforms, atmoUniforms };
}

export interface CosmicSkyResult {
  skyDomeUniforms: {
    spaceFactor: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uZenithColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uNightFactor: { value: number };
  };
  skyStarUniforms: { time: { value: number } };
  skySunOrb: THREE.Mesh;
  skySunHalo: THREE.Sprite;
}

/** Populate the dedicated sky scene dome, starfields, distant sun, and lunar terminator mesh. */
export function buildCosmicSky(
  sky: THREE.Group,
  moon: THREE.Group,
  makeRadialTexture: () => THREE.Texture | null = createRadialGlowTexture,
): CosmicSkyResult {
  const skyDomeUniforms = {
    spaceFactor: { value: 0 },
    uSunDir: { value: new THREE.Vector3(-0.65, 0.26, -0.52).normalize() },
    uZenithColor: { value: new THREE.Color(0x0b1c36) },
    uHorizonColor: { value: new THREE.Color(0x3a5b7c) },
    uNightFactor: { value: 0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyDomeUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: BASIC_VERTEX_SHADER,
    fragmentShader: `
      uniform float spaceFactor;
      uniform vec3 uSunDir;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform float uNightFactor;
      varying vec3 vPosition;
      float gyroid(vec3 p) {
        return dot(sin(p), cos(p.yzx));
      }
      void main() {
        vec3 d = normalize(vPosition);
        vec3 deepCosmos = vec3(0.004, 0.008, 0.018);
        float atmoVis = 1.0 - spaceFactor * 0.94;
        float horizonBand = exp(-pow(abs(d.y) * 4.2, 1.45)) * atmoVis;
        vec3 sunDir = normalize(uSunDir);
        vec2 horiz = d.xz;
        float horizLen = length(horiz);
        vec2 sunHoriz = sunDir.xz;
        float sunHorizLen = length(sunHoriz);
        float sunAzimuth = (horizLen > 1e-4 && sunHorizLen > 1e-4)
          ? pow(max(0.0, dot(horiz / horizLen, sunHoriz / sunHorizLen)), 3.0)
          : 0.0;
        vec3 atmoGrad = mix(uHorizonColor, uZenithColor, pow(max(clamp(d.y, 0.0, 1.0), 1e-5), 0.55));
        vec3 sunWarm = mix(vec3(0.18, 0.28, 0.42), vec3(0.86, 0.42, 0.16), sunAzimuth * (1.0 - uNightFactor * 0.85));
        vec3 horizonTint = mix(atmoGrad, sunWarm, 0.42) * horizonBand;
        vec3 daySky = mix(deepCosmos, atmoGrad * (0.48 + 0.52 * (1.0 - uNightFactor)), atmoVis * (1.0 - uNightFactor * 0.78));
        vec3 c = daySky + horizonTint;

        vec3 galNormal = normalize(vec3(0.36, 0.62, -0.69));
        float galLat = abs(dot(d, galNormal));
        float band = exp(-pow(galLat * 4.2, 2.0));
        float g1 = gyroid(d * 5.2) * 0.35 + 0.5;
        float g2 = gyroid(d * 12.8 + vec3(1.7, -2.3, 0.9)) * 0.32 + 0.5;
        float dustRift = smoothstep(0.46, 0.82, gyroid(d * 9.4 - vec3(2.4, 1.1, 3.2)) * 0.35 + 0.5);

        vec3 galCore = mix(vec3(0.03, 0.09, 0.22), vec3(0.22, 0.14, 0.34), g1);
        vec3 galGold = vec3(0.26, 0.18, 0.11) * smoothstep(0.5, 0.88, g2);
        vec3 tealNebula = vec3(0.025, 0.16, 0.24) * smoothstep(0.55, 0.92, g1 * g2 * 1.4);
        float nightBoost = mix(0.35, 1.15, clamp(uNightFactor + spaceFactor, 0.0, 1.0));
        float visibility = mix(smoothstep(-0.1, 0.22, d.y) * 0.72 + 0.28, 1.0, spaceFactor) * nightBoost;
        c += (galCore * (0.42 + g1 * 0.88) + galGold * 0.52) * band * (1.0 - dustRift * 0.62) * visibility;
        c += tealNebula * 0.2 * visibility;

        float s = pow(max(0.0, dot(d, sunDir)), 28.0) * (1.0 - uNightFactor * 0.9);
        c += vec3(0.38, 0.22, 0.09) * s;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(18000, 64, 48), skyMat);
  dome.renderOrder = -10;
  sky.add(dome);

  const starCount = 14000;
  const stars = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const spectralColors: [number, number, number][] = [
    [0.68, 0.82, 1.0],
    [0.86, 0.92, 1.0],
    [1.0, 0.98, 0.95],
    [1.0, 0.92, 0.76],
    [1.0, 0.76, 0.54],
  ];
  const galU = new THREE.Vector3(0.86, -0.18, 0.48).normalize();
  const galV = new THREE.Vector3(-0.34, 0.75, 0.56).normalize();
  const galN = new THREE.Vector3().crossVectors(galU, galV).normalize();
  for (let i = 0; i < starCount; i++) {
    let sx: number;
    let sy: number;
    let sz: number;
    if (i < starCount * 0.42) {
      const theta = hash(i, 1) * Math.PI * 2;
      const spread = (hash(i, 2) + hash(i, 13) - 1.0) * 0.34;
      const cosS = Math.cos(spread);
      const sinS = Math.sin(spread);
      const dir = new THREE.Vector3()
        .addScaledVector(galU, Math.cos(theta) * cosS)
        .addScaledVector(galV, Math.sin(theta) * cosS)
        .addScaledVector(galN, sinS)
        .normalize();
      sx = dir.x;
      sy = dir.y;
      sz = dir.z;
    } else {
      const a = hash(i, 1) * Math.PI * 2;
      const y = hash(i, 2) * 2 - 1;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      sx = Math.cos(a) * r;
      sy = y;
      sz = Math.sin(a) * r;
    }
    const dist = 13800 + hash(i, 5) * 1400;
    const b = 0.2 + Math.pow(hash(i, 8), 5) * 1.15;
    const spec = spectralColors[Math.floor(hash(i, 17) * spectralColors.length)];
    stars.set([sx * dist, sy * dist, sz * dist], i * 3);
    colors.set([spec[0] * b, spec[1] * b, spec[2] * b], i * 3);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute("position", new THREE.BufferAttribute(stars, 3));
  sg.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const starfield = new THREE.Points(
    sg,
    new THREE.PointsMaterial({
      size: 14,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    }),
  );
  sky.add(starfield);

  const heroCount = 900;
  const heroPos = new Float32Array(heroCount * 3);
  const heroCol = new Float32Array(heroCount * 3);
  const heroSize = new Float32Array(heroCount);
  const heroPhase = new Float32Array(heroCount);
  for (let i = 0; i < heroCount; i++) {
    const a = hash(i + 5000, 1) * Math.PI * 2;
    const y = hash(i + 5000, 2) * 2 - 1;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const dist = 13500;
    heroPos.set([Math.cos(a) * r * dist, y * dist, Math.sin(a) * r * dist], i * 3);
    const spec = spectralColors[Math.floor(hash(i + 5000, 11) * spectralColors.length)];
    const lum = 0.7 + hash(i + 5000, 14) * 0.7;
    heroCol.set([spec[0] * lum, spec[1] * lum, spec[2] * lum], i * 3);
    heroSize[i] = 2.6 + Math.pow(hash(i + 5000, 19), 2) * 4.2;
    heroPhase[i] = hash(i + 5000, 23) * Math.PI * 2;
  }
  const heroGeo = new THREE.BufferGeometry();
  heroGeo.setAttribute("position", new THREE.BufferAttribute(heroPos, 3));
  heroGeo.setAttribute("color", new THREE.BufferAttribute(heroCol, 3));
  heroGeo.setAttribute("aSize", new THREE.BufferAttribute(heroSize, 1));
  heroGeo.setAttribute("aPhase", new THREE.BufferAttribute(heroPhase, 1));
  const skyStarUniforms = { time: { value: 0 } };
  const heroStars = new THREE.Points(
    heroGeo,
    new THREE.ShaderMaterial({
      uniforms: skyStarUniforms,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      vertexShader: `
        attribute float aSize;
        attribute float aPhase;
        uniform float time;
        varying vec3 vColor;
        varying float vTwinkle;
        void main() {
          vColor = color;
          vTwinkle = 0.78 + 0.22 * sin(time * 2.1 + aPhase);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aSize * vTwinkle, 1.5, 9.0);
        }`,
      fragmentShader: `
        varying vec3 vColor;
        varying float vTwinkle;
        void main() {
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float d = length(p);
          if (d > 1.0) discard;
          float core = exp(-d * d * 7.5);
          float crossSpike = (exp(-abs(p.x) * 14.0) * exp(-abs(p.y) * 2.8) + exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 2.8)) * 0.32;
          gl_FragColor = vec4(vColor * (1.2 + core * 0.8), clamp((core + crossSpike) * vTwinkle, 0.0, 1.0));
        }`,
    }),
  );
  sky.add(heroStars);

  const sun = new THREE.Mesh(
    new THREE.SphereGeometry(75, 32, 24),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(4, 3, 1.8),
      fog: false,
    }),
  );
  sun.position.set(-7800, 2250, -6200);
  sky.add(sun);

  const sunHaloTex = makeRadialTexture();
  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      ...(sunHaloTex ? { map: sunHaloTex } : {}),
      color: 0xffd39b,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  halo.position.copy(sun.position);
  halo.scale.set(2400, 2400, 1);
  sky.add(halo);

  moon.name = "moon-sky";
  moon.position.set(-3600, 1400, -8500);
  const texLoader = typeof document !== "undefined" ? new THREE.TextureLoader() : null;
  const moonTex = texLoader ? texLoader.load("/assets/moon.jpg") : null;
  if (moonTex) {
    moonTex.colorSpace = THREE.SRGBColorSpace;
    moonTex.anisotropy = 16;
  }
  const moonShaderUniforms = {
    map: { value: moonTex },
    hasMap: { value: moonTex ? 1.0 : 0.0 },
    sunDir: { value: new THREE.Vector3(-0.68, 0.35, -0.64).normalize() },
  };
  if (texLoader) {
    texLoader.load("/assets/models/solar_system/textures/Moon_baseColor.webp", (hdMoon) => {
      hdMoon.colorSpace = THREE.SRGBColorSpace;
      hdMoon.anisotropy = 16;
      moonShaderUniforms.map.value = hdMoon;
      moonShaderUniforms.hasMap.value = 1.0;
    });
  }
  const moonMesh = new THREE.Mesh(
    new THREE.SphereGeometry(180, 96, 64),
    new THREE.ShaderMaterial({
      uniforms: moonShaderUniforms,
      fog: false,
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormalWorld;
        void main() {
          vUv = uv;
          vNormalWorld = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform sampler2D map;
        uniform float hasMap;
        uniform vec3 sunDir;
        varying vec2 vUv;
        varying vec3 vNormalWorld;
        void main() {
          vec3 albedo = hasMap > 0.5 ? texture2D(map, vUv).rgb : vec3(0.76, 0.78, 0.82);
          float ndl = dot(normalize(vNormalWorld), normalize(sunDir));
          float phase = smoothstep(-0.18, 0.85, ndl);
          vec3 earthshine = vec3(0.06, 0.11, 0.18) * (1.0 - phase);
          vec3 col = albedo * (0.14 + phase * 1.12) + earthshine;
          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  moon.add(moonMesh);

  const moonHaloTex = makeRadialTexture();
  if (moonHaloTex) {
    const moonHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: moonHaloTex,
        color: 0x93c5fd,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        fog: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    moonHalo.scale.set(1150, 1150, 1);
    moon.add(moonHalo);
  }
  sky.add(moon);

  return { skyDomeUniforms, skyStarUniforms, skySunOrb: sun, skySunHalo: halo };
}

/** Build the unlockable thermal updraft particle columns and base rings. */
export function buildThermalUpdrafts(scene: THREE.Scene): THREE.Group[] {
  const groups: THREE.Group[] = [];
  for (const t of THERMALS) {
    const g = new THREE.Group();
    g.position.set(t.x, t.y, t.z);
    const positions = new Float32Array(300 * 3);
    for (let i = 0; i < 300; i++) {
      const a = hash(i, 44) * Math.PI * 2;
      const r = hash(i, 19) * t.radius;
      positions.set([Math.cos(a) * r, hash(i, 12) * t.height, Math.sin(a) * r], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.ShaderMaterial({
      uniforms: { time: { value: 0 }, height: { value: t.height } },
      vertexShader: `uniform float time;uniform float height;varying float alpha;void main(){vec3 p=position;float a=time*.4+p.y*.04;mat2 rot=mat2(cos(a),-sin(a),sin(a),cos(a));p.xz=rot*p.xz;p.y=mod(p.y+time*16.,height);alpha=sin(p.y/height*3.14159);vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;gl_PointSize=clamp(130./max(1.,-mv.z),1.,5.);}`,
      fragmentShader: `varying float alpha;void main(){float d=length(gl_PointCoord-.5)*2.;gl_FragColor=vec4(.6,.88,1.,(1.-d)*alpha*.7);}`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    g.add(new THREE.Points(geo, mat));
    const base = new THREE.Mesh(
      new THREE.RingGeometry(t.radius - 1, t.radius, 96),
      glowMaterial(0x8cefff, 0.3),
    );
    base.rotation.x = -Math.PI / 2;
    base.position.y = 0.4;
    g.add(base);
    g.visible = false;
    groups.push(g);
    scene.add(g);
  }
  return groups;
}
