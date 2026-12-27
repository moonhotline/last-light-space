import * as THREE from "three";
import type { EvaluatedAtmosphere } from "../shared/atmosphere-director";

/**
 * Generates and throttles a lightweight atmospheric PMREM environment map for
 * `scene.environment` so metallic ships, structures, and suits reflect the live
 * sky, horizon glow, and ground bounce instead of looking flat/plastic.
 */
export class DynamicIblController {
  private pmrem: THREE.PMREMGenerator | null = null;
  private envScene: THREE.Scene;
  private skyMat: THREE.ShaderMaterial;
  private sunDisc: THREE.Mesh;
  private sunMat: THREE.MeshBasicMaterial;
  private currentTarget: THREE.WebGLRenderTarget | null = null;

  private lastUpdateAt = -Infinity;
  private lastZenith = -1;
  private lastHorizon = -1;
  private lastGround = -1;
  private lastSunDir = new THREE.Vector3(0, 1, 0);
  private lastNight = -1;
  private updateCount = 0;
  private disposed = false;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.envScene = new THREE.Scene();

    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE.Color(0x13263d) },
        uHorizon: { value: new THREE.Color(0x4c6b84) },
        uGround: { value: new THREE.Color(0x1d252e) },
        uNight: { value: 0.4 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        uniform float uNight;
        varying vec3 vDir;
        void main() {
          float y = clamp(vDir.y, -1.0, 1.0);
          vec3 upper = mix(uHorizon, uZenith, pow(max(0.0, y), 0.55));
          vec3 lower = mix(uHorizon * 0.65, uGround, pow(max(0.0, -y), 0.45));
          vec3 col = y >= 0.0 ? upper : lower;
          // Keep deep-space/night IBL readable so metallic silhouettes remain distinct.
          col += vec3(0.02, 0.032, 0.048) * uNight;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 16), this.skyMat);
    this.envScene.add(dome);

    this.sunMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe2b3) });
    this.sunDisc = new THREE.Mesh(new THREE.SphereGeometry(3.8, 12, 10), this.sunMat);
    this.envScene.add(this.sunDisc);
  }

  /**
   * Update `scene.environment` only when atmospheric colors or sun direction move
   * meaningfully (and respect the minimum cooldown to avoid per-frame PMREM cost).
   */
  update(
    scene: THREE.Scene,
    atm: EvaluatedAtmosphere,
    nowSec: number,
    minIntervalSec = 3.0,
    force = false,
  ): boolean {
    if (this.disposed) return false;
    const sx = atm.sunDirection.x;
    const sy = atm.sunDirection.y;
    const sz = atm.sunDirection.z;
    const len = Math.hypot(sx, sy, sz) || 1;
    const nx = sx / len;
    const ny = sy / len;
    const nz = sz / len;

    const sunDot = nx * this.lastSunDir.x + ny * this.lastSunDir.y + nz * this.lastSunDir.z;
    const colorChanged =
      atm.skyZenithHex !== this.lastZenith ||
      atm.skyHorizonHex !== this.lastHorizon ||
      atm.hemiGroundHex !== this.lastGround;
    const nightDelta = Math.abs(atm.nightFactor - this.lastNight);
    const intervalElapsed = nowSec - this.lastUpdateAt >= minIntervalSec;

    const shouldBake =
      force ||
      this.currentTarget === null ||
      (intervalElapsed && (colorChanged || nightDelta > 0.08 || sunDot < 0.985));

    if (!shouldBake) return false;

    try {
      if (!this.pmrem) {
        this.pmrem = new THREE.PMREMGenerator(this.renderer);
      }
      this.skyMat.uniforms.uZenith.value.setHex(atm.skyZenithHex);
      this.skyMat.uniforms.uHorizon.value.setHex(atm.skyHorizonHex);
      this.skyMat.uniforms.uGround.value.setHex(atm.hemiGroundHex);
      this.skyMat.uniforms.uNight.value = atm.nightFactor;

      const sunVis = Math.max(0.08, 1 - atm.nightFactor * 0.88);
      this.sunMat.color.setHex(atm.sunColorHex).multiplyScalar(2.6 * sunVis);
      this.sunDisc.position.set(nx * 30, Math.max(ny, 0.12) * 30, nz * 30);

      const nextTarget = this.pmrem.fromScene(this.envScene, 0.03, 0.1, 100);
      const prev = this.currentTarget;
      this.currentTarget = nextTarget;
      scene.environment = nextTarget.texture;
      if ("environmentIntensity" in scene) {
        (scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity =
          0.62 + (1 - atm.nightFactor) * 0.28;
      }
      prev?.dispose();

      this.lastUpdateAt = nowSec;
      this.lastZenith = atm.skyZenithHex;
      this.lastHorizon = atm.skyHorizonHex;
      this.lastGround = atm.hemiGroundHex;
      this.lastNight = atm.nightFactor;
      this.lastSunDir.set(nx, ny, nz);
      this.updateCount++;
      return true;
    } catch {
      return false;
    }
  }

  getUpdateCount(): number {
    return this.updateCount;
  }

  dispose(scene?: THREE.Scene): void {
    if (this.disposed) return;
    this.disposed = true;
    if (scene && this.currentTarget && scene.environment === this.currentTarget.texture) {
      scene.environment = null;
    }
    this.currentTarget?.dispose();
    this.currentTarget = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    this.envScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
