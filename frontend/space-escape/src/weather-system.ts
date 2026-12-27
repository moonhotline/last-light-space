/**
 * Dynamic Planetary Weather Renderer (Visual Atmosphere, Visibility & Aurora Curtains).
 *
 * Driven deterministically by `evaluatePlanetWeather` from `shared/worldgen-pipeline.ts`.
 * Smoothly fades all atmospheric streaks and aurora ribbons to zero above the Karman line
 * so orbital and deep-space views stay crystal-clear with zero point-size leakage.
 */

import * as THREE from "three";
import { evaluatePlanetWeather, type PlanetWeatherState } from "../shared/worldgen-pipeline";
import { HOME_PLANET_SPHERE } from "../shared/home-planet";
import type { CelestialBody } from "../shared/celestial";
import type { Vec } from "../shared/map";

const PRECIP_TINT_TARGET = new THREE.Color(0xe6f4ff);
const _worldUp = new THREE.Vector3(0, 1, 0);
const _localUp = new THREE.Vector3(0, 1, 0);

function hash01(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export interface WeatherDirectorOverride {
  precipIntensity: number;
  windDirX: number;
  windDirZ: number;
  auroraIntensity: number;
  tintHex: number;
}

export class PlanetaryWeatherSystem {
  readonly group = new THREE.Group();
  private precipPoints: THREE.Points;
  private precipMat: THREE.ShaderMaterial;
  private auroraGroup = new THREE.Group();
  private auroraMats: THREE.ShaderMaterial[] = [];
  private disposed = false;
  lastWeather: PlanetWeatherState | null = null;

  constructor(scene: THREE.Scene) {
    this.group.name = "planetary-dynamic-weather";

    // 1. Wind-driven precipitation / ion dust / ice-crystal squall volume around camera
    const count = 420;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (hash01(i, 1.3) - 0.5) * 140;
      positions[i * 3 + 1] = (hash01(i, 2.7) - 0.35) * 70;
      positions[i * 3 + 2] = (hash01(i, 4.1) - 0.5) * 140;
      seeds[i] = hash01(i, 7.9);
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    pGeo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));

    this.precipMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uAtmoFactor: { value: 0 },
        uWind: { value: new THREE.Vector3(1, -0.25, 0) },
        uColor: { value: new THREE.Color(0x9bd4f5) },
      },
      transparent: true,
      depthWrite: false,
      vertexShader: `
        attribute float aSeed;
        uniform float uTime;
        uniform float uIntensity;
        uniform float uAtmoFactor;
        uniform vec3 uWind;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          float speed = 12.0 + uIntensity * 28.0;
          vec3 drift = uWind * (uTime * speed + aSeed * 140.0);
          p.x = mod(p.x + drift.x + 70.0, 140.0) - 70.0;
          p.y = mod(p.y + drift.y + 35.0, 70.0) - 35.0;
          p.z = mod(p.z + drift.z + 70.0, 140.0) - 70.0;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(1.0, -mv.z);
          float vis = uIntensity * uAtmoFactor * (1.0 - smoothstep(45.0, 95.0, dist));
          vAlpha = vis * (0.22 + 0.38 * aSeed);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((190.0 / dist) * (0.65 + uIntensity * 0.7), 0.0, 14.0) * step(0.01, vis);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.005) discard;
          vec2 uv = (gl_PointCoord - 0.5) * 2.0;
          float d = length(uv);
          if (d >= 0.999) discard;
          float soft = pow(max(1.0 - d, 1e-4), 1.8);
          gl_FragColor = vec4(uColor, soft * vAlpha);
        }
      `,
    });
    this.precipPoints = new THREE.Points(pGeo, this.precipMat);
    this.precipPoints.name = "weather-precipitation-field";
    this.precipPoints.frustumCulled = false;
    this.group.add(this.precipPoints);

    // 2. Dynamic upper-atmosphere aurora curtains (curved ribbons)
    this.auroraGroup.name = "weather-aurora-curtains";
    for (let a = 0; a < 2; a++) {
      const aGeo = new THREE.PlaneGeometry(760, 140, 48, 4);
      const ap = aGeo.getAttribute("position");
      for (let i = 0; i < ap.count; i++) {
        const px = ap.getX(i);
        const py = ap.getY(i);
        ap.setZ(i, Math.sin(px * 0.0085 + a * 2.1) * 65);
        ap.setY(i, py + Math.cos(px * 0.006 + a) * 18);
      }
      const aMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOpacity: { value: 0 },
          uSeed: { value: a * 3.7 + 1.1 },
        },
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uOpacity;
          uniform float uSeed;
          varying vec2 vUv;
          void main() {
            if (uOpacity <= 0.005) discard;
            float vert = smoothstep(0.0, 0.3, vUv.y) * (1.0 - smoothstep(0.5, 1.0, vUv.y));
            float edge = smoothstep(0.0, 0.15, vUv.x) * (1.0 - smoothstep(0.85, 1.0, vUv.x));
            float rays = 0.55 + 0.45 * sin(vUv.x * 46.0 + uTime * 0.45 + uSeed) * cos(vUv.x * 19.0 - uTime * 0.28);
            vec3 col = mix(vec3(0.10, 0.92, 0.68), vec3(0.36, 0.38, 0.96), vUv.y);
            gl_FragColor = vec4(col, vert * edge * rays * uOpacity * 0.34);
          }
        `,
      });
      const ribbon = new THREE.Mesh(aGeo, aMat);
      ribbon.position.set((a - 0.5) * 140, 260 + a * 45, -420 - a * 120);
      ribbon.rotation.y = (a - 0.5) * 0.35;
      ribbon.frustumCulled = false;
      this.auroraGroup.add(ribbon);
      this.auroraMats.push(aMat);
    }
    this.group.add(this.auroraGroup);
    scene.add(this.group);
  }

  update(
    viewerPos: Vec,
    activeBody: CelestialBody | null,
    atmoFactor: number,
    worldTime: number,
    seed: number,
    override?: WeatherDirectorOverride | null,
  ): PlanetWeatherState {
    const weather = evaluatePlanetWeather(activeBody, worldTime, seed);
    this.lastWeather = weather;
    const clampedAtmo = Math.max(0, Math.min(1, Number.isFinite(atmoFactor) ? atmoFactor : 0));

    this.group.position.set(viewerPos.x, viewerPos.y, viewerPos.z);
    if (activeBody) {
      _localUp.set(
        viewerPos.x - activeBody.position.x,
        viewerPos.y - activeBody.position.y,
        viewerPos.z - activeBody.position.z,
      );
      if (_localUp.lengthSq() > 1e-6) _localUp.normalize();
      else _localUp.set(0, 1, 0);
      this.group.quaternion.setFromUnitVectors(_worldUp, _localUp);
    } else {
      _localUp.set(
        viewerPos.x - HOME_PLANET_SPHERE.center.x,
        viewerPos.y - HOME_PLANET_SPHERE.center.y,
        viewerPos.z - HOME_PLANET_SPHERE.center.z,
      );
      if (_localUp.lengthSq() > 1e-6) _localUp.normalize();
      else _localUp.set(0, 1, 0);
      this.group.quaternion.setFromUnitVectors(_worldUp, _localUp);
    }
    this.group.visible = clampedAtmo > 0.01;

    const precipIntensity = override ? override.precipIntensity : weather.intensity;
    const windX = override ? override.windDirX : weather.windDirX;
    const windZ = override ? override.windDirZ : weather.windDirZ;
    const auroraIntensity = override ? override.auroraIntensity : weather.auroraIntensity;
    const tintHex = override ? override.tintHex : weather.fogTintHex;

    this.precipMat.uniforms.uTime.value = worldTime;
    this.precipMat.uniforms.uIntensity.value = precipIntensity;
    this.precipMat.uniforms.uAtmoFactor.value = clampedAtmo;
    this.precipMat.uniforms.uWind.value.set(windX, -0.32, windZ).normalize();
    this.precipMat.uniforms.uColor.value.setHex(tintHex).lerp(PRECIP_TINT_TARGET, 0.42);

    const auroraVis = auroraIntensity * clampedAtmo;
    this.auroraGroup.visible = auroraVis > 0.02;
    for (const mat of this.auroraMats) {
      mat.uniforms.uTime.value = worldTime;
      mat.uniforms.uOpacity.value = auroraVis;
    }

    return weather;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.precipPoints.geometry.dispose();
    this.precipMat.dispose();
    for (const child of this.auroraGroup.children) {
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    }
    for (const mat of this.auroraMats) mat.dispose();
    this.group.removeFromParent();
  }
}
