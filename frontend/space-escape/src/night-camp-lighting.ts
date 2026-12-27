/**
 * Localized 2700K Night Camp & Outpost Warm Lighting System.
 *
 * Mounts warm campfires, lantern glow beacons, and GPU rising ember plumes across
 * key scenic Kepler basin landmarks using `groundAt(x, z)`. Maintains a shared pool
 * of at most 4 nearest active `THREE.PointLight`s to stay fast in WebGL2 while
 * exposing live light anchors for nocturnal micro-fauna attraction.
 */

import * as THREE from "three";
import { groundAt } from "../shared/map";
import { createRadialGlowTexture } from "./asset-loader";

export interface NightLightAnchor {
  x: number;
  y: number;
  z: number;
  intensity: number;
}

interface CampSiteDef {
  id: string;
  kind: "campfire" | "lantern";
  x: number;
  z: number;
  baseIntensity: number;
  radius: number;
}

interface CampSiteRuntime extends CampSiteDef {
  y: number;
  phase: number;
  currentIntensity: number;
  coreSprite: THREE.Sprite;
  haloSprite: THREE.Sprite;
  coreMat: THREE.SpriteMaterial;
  haloMat: THREE.SpriteMaterial;
}

const MAX_ACTIVE_POINT_LIGHTS = 4;
const EMBERS_PER_CAMPFIRE = 32;

const CAMP_SITE_DEFS: readonly CampSiteDef[] = [
  // Spawn overlook camp
  { id: "spawn_hearth", kind: "campfire", x: 9, z: 344, baseIntensity: 1.0, radius: 44 },
  { id: "spawn_lantern", kind: "lantern", x: -11, z: 350, baseIntensity: 0.72, radius: 34 },
  // Dawn laboratory courtyard
  { id: "dawn_lab_hearth", kind: "campfire", x: 3, z: 183, baseIntensity: 0.96, radius: 42 },
  { id: "dawn_lab_lantern", kind: "lantern", x: 21, z: 197, baseIntensity: 0.78, radius: 36 },
  // Valley bridge / boardwalk approach
  { id: "valley_bridge_hearth", kind: "campfire", x: 46, z: 72, baseIntensity: 0.94, radius: 42 },
  { id: "valley_arch_lantern", kind: "lantern", x: 94, z: 54, baseIntensity: 0.76, radius: 36 },
  // Beacon camps along the authored mountain ascent
  { id: "beacon_earthrise_camp", kind: "campfire", x: -31, z: 154, baseIntensity: 0.92, radius: 42 },
  { id: "beacon_rings_camp", kind: "campfire", x: 170, z: -82, baseIntensity: 1.0, radius: 46 },
  { id: "outpost_lantern", kind: "lantern", x: 176, z: -68, baseIntensity: 0.82, radius: 38 },
  { id: "beacon_moonrise_camp", kind: "campfire", x: -100, z: -362, baseIntensity: 0.95, radius: 44 },
];

function hash01(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

export class NightCampLightingSystem {
  readonly group = new THREE.Group();
  readonly maxActiveLights = MAX_ACTIVE_POINT_LIGHTS;

  private readonly sites: CampSiteRuntime[] = [];
  private readonly lightPool: THREE.PointLight[] = [];
  private readonly rankedIndices: number[] = [];
  private readonly glowTexture: THREE.CanvasTexture | null;
  private readonly emberPoints: THREE.Points;
  private readonly emberGeo: THREE.BufferGeometry;
  private readonly emberMat: THREE.ShaderMaterial;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.group.name = "night-camp-lighting";
    this.glowTexture = createRadialGlowTexture();

    // 1. Mount warm 2700K glow sprites at scenic basin landmarks snapped to groundAt(x, z)
    const campfireSites: CampSiteRuntime[] = [];
    CAMP_SITE_DEFS.forEach((def, idx) => {
      const y = groundAt(def.x, def.z) + (def.kind === "campfire" ? 0.72 : 2.15);
      const isFire = def.kind === "campfire";

      const coreMat = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: isFire ? 0xffdfa3 : 0xffe6ba,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      const haloMat = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: isFire ? 0xff7b24 : 0xffaa4c,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });

      const coreSprite = new THREE.Sprite(coreMat);
      coreSprite.name = `${def.id}_core`;
      coreSprite.position.set(def.x, y, def.z);
      coreSprite.scale.setScalar(isFire ? 2.4 : 1.7);

      const haloSprite = new THREE.Sprite(haloMat);
      haloSprite.name = `${def.id}_halo`;
      haloSprite.position.set(def.x, y + (isFire ? 0.35 : 0.1), def.z);
      haloSprite.scale.setScalar(isFire ? 7.8 : 5.4);

      this.group.add(coreSprite, haloSprite);

      const runtime: CampSiteRuntime = {
        ...def,
        y,
        phase: idx * 1.93 + hash01(def.x, def.z) * Math.PI * 2,
        currentIntensity: 0,
        coreSprite,
        haloSprite,
        coreMat,
        haloMat,
      };
      this.sites.push(runtime);
      this.rankedIndices.push(idx);
      if (isFire) campfireSites.push(runtime);
    });

    // 2. Shared pool of at most 4 nearest warm 2700K PointLights
    for (let i = 0; i < MAX_ACTIVE_POINT_LIGHTS; i++) {
      const light = new THREE.PointLight(0xff9b42, 0, 44, 1.6);
      light.name = `night_camp_pool_light_${i}`;
      light.castShadow = false;
      this.lightPool.push(light);
      this.group.add(light);
    }

    // 3. Single GPU Points shader for rising warm campfire embers
    const totalEmbers = campfireSites.length * EMBERS_PER_CAMPFIRE;
    const emberPositions = new Float32Array(totalEmbers * 3);
    const emberSeeds = new Float32Array(totalEmbers * 3);
    let cursor = 0;
    for (let sIdx = 0; sIdx < campfireSites.length; sIdx++) {
      const site = campfireSites[sIdx];
      for (let e = 0; e < EMBERS_PER_CAMPFIRE; e++) {
        emberPositions[cursor * 3] = site.x;
        emberPositions[cursor * 3 + 1] = site.y - 0.15;
        emberPositions[cursor * 3 + 2] = site.z;
        emberSeeds[cursor * 3] = hash01(sIdx * 37 + e, 1.7);
        emberSeeds[cursor * 3 + 1] = hash01(sIdx * 37 + e, 5.3);
        emberSeeds[cursor * 3 + 2] = hash01(sIdx * 37 + e, 9.1);
        cursor++;
      }
    }

    this.emberGeo = new THREE.BufferGeometry();
    this.emberGeo.setAttribute("position", new THREE.BufferAttribute(emberPositions, 3));
    this.emberGeo.setAttribute("aSeed", new THREE.BufferAttribute(emberSeeds, 3));

    this.emberMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uWind: { value: new THREE.Vector2(0.25, 0) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aSeed;
        uniform float uTime;
        uniform float uIntensity;
        uniform vec2 uWind;
        varying float vAlpha;
        varying float vHeat;

        void main() {
          float speed = 0.24 + aSeed.z * 0.26;
          float life = fract( uTime * speed + aSeed.x );
          float swirlAngle = uTime * ( 1.8 + aSeed.y * 2.2 ) + aSeed.x * 6.28318;
          float radial = ( 0.16 + life * 0.75 ) * ( 0.55 + aSeed.y * 0.75 );

          vec3 p = position;
          p.x += cos( swirlAngle ) * radial + uWind.x * life * life * 2.6;
          p.y += life * ( 3.2 + aSeed.z * 3.8 );
          p.z += sin( swirlAngle ) * radial + uWind.y * life * life * 2.6;

          vec4 mv = modelViewMatrix * vec4( p, 1.0 );
          float viewDist = max( 1.0, -mv.z );
          float distFade = 1.0 - smoothstep( 90.0, 260.0, viewDist );
          float lifeFade = smoothstep( 0.0, 0.14, life ) * ( 1.0 - smoothstep( 0.58, 1.0, life ) );

          vAlpha = uIntensity * lifeFade * distFade;
          vHeat = 1.0 - life;
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp( ( 115.0 / viewDist ) * ( 0.6 + aSeed.y * 0.75 ) * ( 0.65 + 0.35 * vHeat ), 0.0, 12.0 ) * step( 0.01, vAlpha );
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying float vHeat;

        void main() {
          if ( vAlpha <= 0.008 ) discard;
          vec2 uv = ( gl_PointCoord - 0.5 ) * 2.0;
          float d = length( uv );
          if ( d >= 1.0 ) discard;
          float core = pow( max( 1.0 - d, 1e-4 ), 2.2 );
          vec3 col = mix( vec3( 1.0, 0.34, 0.05 ), vec3( 1.0, 0.86, 0.46 ), clamp( core * 0.65 + vHeat * 0.55, 0.0, 1.0 ) );
          gl_FragColor = vec4( col, core * vAlpha * 0.92 );
        }
      `,
    });

    this.emberPoints = new THREE.Points(this.emberGeo, this.emberMat);
    this.emberPoints.name = "night-camp-embers";
    this.emberPoints.frustumCulled = false;
    this.group.add(this.emberPoints);

    this.group.visible = false;
    scene.add(this.group);
  }

  update(
    viewerPos: { x: number; y: number; z: number },
    nightLampIntensity: number,
    windVec: { x: number; z: number },
    time: number,
  ): void {
    if (this.disposed) return;

    const lampFactor = clamp(nightLampIntensity, 0, 1);
    const active = lampFactor > 0.01;
    this.group.visible = active;

    if (!active) {
      for (const site of this.sites) {
        site.currentIntensity = 0;
      }
      for (const light of this.lightPool) {
        light.intensity = 0;
      }
      this.emberMat.uniforms.uIntensity.value = 0;
      return;
    }

    const t = Number.isFinite(time) ? time : 0;
    const vx = Number.isFinite(viewerPos.x) ? viewerPos.x : 0;
    const vy = Number.isFinite(viewerPos.y) ? viewerPos.y : 0;
    const vz = Number.isFinite(viewerPos.z) ? viewerPos.z : 0;

    // 1. Evaluate organic 2700K woodfire flicker and update glow sprites
    for (const site of this.sites) {
      const flicker =
        site.kind === "campfire"
          ? 0.86 +
            0.09 * Math.sin(t * 7.4 + site.phase) +
            0.05 * Math.sin(t * 16.3 + site.phase * 2.7)
          : 0.95 + 0.05 * Math.sin(t * 2.1 + site.phase);

      const effective = lampFactor * site.baseIntensity * flicker;
      site.currentIntensity = effective;

      site.coreMat.opacity = clamp(effective * 0.95, 0, 1);
      site.haloMat.opacity = clamp(effective * (site.kind === "campfire" ? 0.46 : 0.34), 0, 1);
      const scalePulse = site.kind === "campfire" ? 0.92 + 0.14 * flicker : 0.98 + 0.04 * flicker;
      site.coreSprite.scale.setScalar((site.kind === "campfire" ? 2.4 : 1.7) * scalePulse);
      site.haloSprite.scale.setScalar((site.kind === "campfire" ? 7.8 : 5.4) * scalePulse);
    }

    // 2. Rank landmarks by squared distance to viewer and bind the 4 nearest PointLights
    this.rankedIndices.sort((ia, ib) => {
      const a = this.sites[ia];
      const b = this.sites[ib];
      const da = (a.x - vx) * (a.x - vx) + (a.y - vy) * (a.y - vy) + (a.z - vz) * (a.z - vz);
      const db = (b.x - vx) * (b.x - vx) + (b.y - vy) * (b.y - vy) + (b.z - vz) * (b.z - vz);
      return da - db;
    });

    for (let p = 0; p < this.lightPool.length; p++) {
      const light = this.lightPool[p];
      const siteIdx = this.rankedIndices[p];
      const site = siteIdx !== undefined ? this.sites[siteIdx] : undefined;
      if (!site) {
        light.intensity = 0;
        continue;
      }
      light.position.set(site.x, site.y + (site.kind === "campfire" ? 0.6 : 0.15), site.z);
      light.color.setHex(site.kind === "campfire" ? 0xff943b : 0xffb35a);
      light.distance = site.radius;
      light.intensity = site.currentIntensity * (site.kind === "campfire" ? 28 : 20);
    }

    // 3. Update GPU rising ember shader uniforms
    this.emberMat.uniforms.uTime.value = t;
    this.emberMat.uniforms.uIntensity.value = lampFactor;
    this.emberMat.uniforms.uWind.value.set(
      Number.isFinite(windVec.x) ? windVec.x : 0,
      Number.isFinite(windVec.z) ? windVec.z : 0,
    );
  }

  /** Expose warm light anchor coordinates and live intensities for nocturnal micro-fauna. */
  getLightPositions(): NightLightAnchor[] {
    return this.sites.map((site) => ({
      x: site.x,
      y: site.y,
      z: site.z,
      intensity: site.currentIntensity,
    }));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const site of this.sites) {
      site.coreMat.dispose();
      site.haloMat.dispose();
    }
    this.glowTexture?.dispose();
    this.emberGeo.dispose();
    this.emberMat.dispose();
    this.group.removeFromParent();
  }
}
