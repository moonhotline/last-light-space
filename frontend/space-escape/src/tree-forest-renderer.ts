/**
 * EZ-Tree Botanical Forest Renderer with Runtime Orthographic Impostor Atlas Baking,
 * Volumetric Crown AO, Distance Tiered LOD, and Near-Range Shadow Centre Control.
 *
 * Uses `@dgreenheck/ez-tree` (MIT) via lazy browser-only dynamic import so headless Node
 * tests remain fast and DOM-free. Replaces primitive cylinder/icosahedron placeholders
 * with articulated branching trees, radial crown AO vertex coloring, and a single-draw-call
 * 8-azimuth + top-down orthographic impostor atlas for distant forest canopies.
 */

import * as THREE from "three";
import { GROVE_TREES } from "../shared/colliders";
import type { EcologyOccluder } from "../shared/ecological-field";
import { groundAt, hash } from "../shared/map";

export interface ForestTreeInstance {
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
  tilt: number;
  species: 0 | 1;
}

export interface ForestStats {
  initialized: boolean;
  totalTrees: number;
  nearMeshTrees: number;
  impostorTrees: number;
  atlasBakedCount: number;
  drawCallsEstimate: number;
}

interface SpeciesAsset {
  branchGeo: THREE.BufferGeometry;
  branchMat: THREE.Material;
  leafGeo: THREE.BufferGeometry;
  leafMat: THREE.Material;
  atlasTex: THREE.Texture | null;
  atlasTarget: THREE.WebGLRenderTarget | null;
  impostorMat: THREE.ShaderMaterial | null;
  width: number;
  height: number;
  nearBranches: THREE.InstancedMesh;
  nearLeaves: THREE.InstancedMesh;
  farImpostors: THREE.InstancedMesh;
}

const NEAR_LOD_RADIUS_M = 125;
const REPARTITION_MOVE_M = 18;
const ATLAS_CELL_PX = 256;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 3; // 8 horizontal azimuths (rows 0-1) + 1 top-down slice (row 2, col 0)

const _dummy = new THREE.Object3D();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();

/**
 * Computes radial volumetric crown ambient occlusion directly onto leaf vertex colors
 * so tree canopies show shadowed inner pockets and sunlit outer upper boughs.
 */
function applyCrownVolumetricAO(geometry: THREE.BufferGeometry): void {
  const pos = geometry.getAttribute("position");
  if (!pos || pos.count === 0) return;

  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  if (!bb) return;
  bb.getCenter(_center);
  bb.getSize(_size);
  const rx = Math.max(0.5, _size.x * 0.5);
  const ry = Math.max(0.5, _size.y * 0.5);
  const rz = Math.max(0.5, _size.z * 0.5);

  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const dx = (pos.getX(i) - _center.x) / rx;
    const dy = (pos.getY(i) - _center.y) / ry;
    const dz = (pos.getZ(i) - _center.z) / rz;
    const distNorm = Math.min(1.2, Math.hypot(dx, dy, dz));
    const heightLift = THREE.MathUtils.clamp(dy * 0.5 + 0.5, 0, 1);
    const ao = THREE.MathUtils.clamp(0.72 + distNorm * 0.24 + heightLift * 0.22, 0.72, 1.16);
    colors[i * 3] = ao * 0.96;
    colors[i * 3 + 1] = ao;
    colors[i * 3 + 2] = ao * 0.94;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
}

/**
 * Snaps the directional sun shadow camera tightly around `(x, y, z)` with texel-grid
 * quantization so near-range tree trunks, canopies, and bridges cast razor-sharp shadows
 * without edge swimming.
 */
export function setShadowCentre(
  sun: THREE.DirectionalLight,
  x: number,
  y: number,
  z: number,
  halfExtent = 88,
  shadowMapSize = 2048,
): void {
  const safeExtent = Math.max(24, Math.min(220, halfExtent));
  const texelSize = (safeExtent * 2) / Math.max(256, shadowMapSize);
  const snapX = Math.round(x / texelSize) * texelSize;
  const snapY = Math.round(y / texelSize) * texelSize;
  const snapZ = Math.round(z / texelSize) * texelSize;
  const cam = sun.shadow.camera;
  if (Math.abs(cam.right - safeExtent) > 0.5) {
    cam.left = -safeExtent;
    cam.right = safeExtent;
    cam.top = safeExtent;
    cam.bottom = -safeExtent;
    cam.updateProjectionMatrix();
  }
  sun.target.position.set(snapX, snapY, snapZ);
}

/**
 * Builds the combined forest stand list: preserves all authored `GROVE_TREES` positions
 * (keeping `GROVE_TREE_COLLIDERS` 100% synced) plus valley perimeter wind-break trees
 * clear of the solved road corridor.
 */
export function buildForestInstances(
  corridorClearance?: (x: number, z: number) => number,
): ForestTreeInstance[] {
  const out: ForestTreeInstance[] = GROVE_TREES.map((tree, idx) => ({
    x: tree.x,
    y: tree.y,
    z: tree.z,
    scale: tree.scale * 1.05,
    yaw: tree.angle,
    tilt: tree.tilt * 0.65,
    species: idx % 3 === 0 ? 1 : 0,
  }));

  // Valley perimeter pine/birch stand framing the river gorge and road approaches
  const valleyStandCandidates: ReadonlyArray<[number, number, number, 0 | 1]> = [
    [-22, 316, 1.05, 0],
    [-28, 305, 1.18, 0],
    [-19, 286, 0.96, 1],
    [-26, 276, 1.12, 0],
    [19, 322, 0.98, 1],
    [26, 314, 1.16, 0],
    [32, 308, 1.08, 0],
    [24, 282, 1.02, 1],
    [16, 274, 1.14, 0],
    [-14, 328, 0.92, 1],
    [28, 270, 1.24, 0],
    [-34, 294, 1.22, 0],
  ];

  for (let i = 0; i < valleyStandCandidates.length; i++) {
    const [x, z, scale, species] = valleyStandCandidates[i];
    if (corridorClearance && corridorClearance(x, z) < 2.2) continue;
    out.push({
      x,
      y: groundAt(x, z),
      z,
      scale,
      yaw: hash(x, z) * Math.PI * 2,
      tilt: (hash(z, x) - 0.5) * 0.08,
      species,
    });
  }

  return out;
}

/**
 * Extracts canopy shade occluders for the valley ecology density field.
 */
export function forestToEcologyOccluders(
  instances: ReadonlyArray<ForestTreeInstance>,
): EcologyOccluder[] {
  return instances.map((t) => ({
    x: t.x,
    z: t.z,
    radius: 3.4 * t.scale,
    strength: t.species === 0 ? 0.78 : 0.62,
    kind: "tree",
  }));
}

async function waitForMaterialTextures(
  mat: THREE.Material,
  isDisposed: () => boolean,
  timeoutMs = 4000,
): Promise<void> {
  const m = mat as THREE.MeshStandardMaterial & THREE.MeshPhongMaterial;
  const textures = [m.map, m.normalMap, m.roughnessMap, m.bumpMap, m.aoMap, m.alphaMap].filter(
    (t): t is THREE.Texture => Boolean(t),
  );
  await Promise.all(
    textures.map(
      (tex) =>
        new Promise<void>((resolve) => {
          const startedAt = Date.now();
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          const check = () => {
            if (isDisposed()) {
              finish();
              return;
            }
            const img = tex.image as
              | { complete?: boolean; naturalWidth?: number; width?: number }
              | undefined;
            const w = img?.naturalWidth ?? img?.width ?? 0;
            if (w > 0) {
              tex.needsUpdate = true;
              finish();
              return;
            }
            if (Date.now() - startedAt >= timeoutMs) {
              finish();
              return;
            }
            setTimeout(check, 25);
          };
          check();
        }),
    ),
  );
}

function bakeImpostorAtlas(
  renderer: THREE.WebGLRenderer,
  branchGeo: THREE.BufferGeometry,
  branchMat: THREE.Material,
  leafGeo: THREE.BufferGeometry,
  leafMat: THREE.Material,
  bounds: THREE.Box3,
): THREE.WebGLRenderTarget {
  const atlasW = ATLAS_COLS * ATLAS_CELL_PX;
  const atlasH = ATLAS_ROWS * ATLAS_CELL_PX;
  const rt = new THREE.WebGLRenderTarget(atlasW, atlasH, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: true,
  });

  const bakeScene = new THREE.Scene();
  const pivot = new THREE.Group();
  const bMesh = new THREE.Mesh(branchGeo, branchMat);
  const lMesh = new THREE.Mesh(leafGeo, leafMat);
  pivot.add(bMesh, lMesh);
  bakeScene.add(pivot);

  const hemi = new THREE.HemisphereLight(0xf0f7ff, 0x627366, 2.0);
  const key = new THREE.DirectionalLight(0xffffff, 1.35);
  key.position.set(1.0, 1.3, 1.4);
  const fill = new THREE.DirectionalLight(0xe0eeff, 0.85);
  fill.position.set(-1.1, 0.8, -1.2);
  bakeScene.add(hemi, key, fill);

  bounds.getSize(_size);
  bounds.getCenter(_center);
  const width = Math.max(2.5, Math.max(_size.x, _size.z));
  const height = Math.max(4.0, _size.y);
  const halfW = Math.max(1.5, width * 0.56);
  const halfH = Math.max(2.0, height * 0.54);
  const ortho = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, Math.max(40, width * 6));
  const dist = Math.max(width, height) * 2.2;
  const cx = _center.x;
  const cy = _center.y;
  const cz = _center.z;

  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevViewport = new THREE.Vector4();
  const prevScissor = new THREE.Vector4();
  const prevScissorTest = renderer.getScissorTest();
  const prevClearColor = new THREE.Color();
  renderer.getClearColor(prevClearColor);
  const prevClearAlpha = renderer.getClearAlpha();

  renderer.getViewport(prevViewport);
  renderer.getScissor(prevScissor);

  try {
    renderer.setRenderTarget(rt);
    renderer.setScissorTest(true);
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);
    renderer.setViewport(0, 0, atlasW, atlasH);
    renderer.setScissor(0, 0, atlasW, atlasH);
    renderer.clear(true, true, true);

    // 8 horizontal azimuth angles centered on true bounding box across rows 0..1
    for (let idx = 0; idx < 8; idx++) {
      const col = idx % ATLAS_COLS;
      const row = Math.floor(idx / ATLAS_COLS);
      const angle = (idx / 8) * Math.PI * 2;
      pivot.position.set(-cx, -cy, -cz);
      pivot.rotation.set(0, -angle, 0);
      ortho.position.set(0, 0, dist);
      ortho.lookAt(0, 0, 0);

      const vx = col * ATLAS_CELL_PX;
      const vy = row * ATLAS_CELL_PX;
      renderer.setViewport(vx, vy, ATLAS_CELL_PX, ATLAS_CELL_PX);
      renderer.setScissor(vx, vy, ATLAS_CELL_PX, ATLAS_CELL_PX);
      renderer.clear(true, true, false);
      renderer.render(bakeScene, ortho);
    }

    // Top-down orthographic crown view in row 2, col 0 (reserved for future horizontal card tier)
    pivot.position.set(-cx, -cy, -cz);
    pivot.rotation.set(0, 0, 0);
    ortho.top = halfW;
    ortho.bottom = -halfW;
    ortho.updateProjectionMatrix();
    ortho.position.set(0, dist, 0.001);
    ortho.lookAt(0, 0, 0);
    renderer.setViewport(0, 2 * ATLAS_CELL_PX, ATLAS_CELL_PX, ATLAS_CELL_PX);
    renderer.setScissor(0, 2 * ATLAS_CELL_PX, ATLAS_CELL_PX, ATLAS_CELL_PX);
    renderer.clear(true, true, false);
    renderer.render(bakeScene, ortho);
  } finally {
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    renderer.setViewport(prevViewport);
    renderer.setScissor(prevScissor);
    renderer.setScissorTest(prevScissorTest);
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  }

  return rt;
}

function createImpostorMaterial(atlasTex: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlasTex },
      uSunDir: { value: new THREE.Vector3(0.45, 0.72, -0.52).normalize() },
      uNightFactor: { value: 0.0 },
      uTime: { value: 0.0 },
      uWindVec: { value: new THREE.Vector2(1.0, 0.25) },
    },
    side: THREE.DoubleSide,
    alphaTest: 0.42,
    transparent: false,
    depthWrite: true,
    vertexShader: `
      uniform float uTime;
      uniform vec2 uWindVec;
      varying vec2 vUv;
      varying float vSliceA;
      varying float vSliceB;
      varying float vBlend;
      varying float vTopMix;

      void main() {
        vUv = uv;
        vec3 instCenter = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec3 toCam = cameraPosition - instCenter;
        float horizDist = max(1e-4, length(toCam.xz));
        vec3 fwd = vec3(toCam.x / horizDist, 0.0, toCam.z / horizDist);
        vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd));

        // Select 2 nearest horizontal azimuth slices around the 8-view cylindrical atlas
        float az = atan(fwd.x, fwd.z);
        float sliceF = mod((az / 6.2831853 + 1.0) * 8.0, 8.0);
        vSliceA = floor(sliceF);
        vSliceB = mod(vSliceA + 1.0, 8.0);
        vBlend = fract(sliceF);
        vTopMix = smoothstep(0.55, 0.92, toCam.y / max(1.0, length(toCam)));

        float instScale = length(vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]));
        float sway = uv.y * sin(uTime * 1.45 + instCenter.x * 0.17 + instCenter.z * 0.19) * (0.04 + length(uWindVec) * 0.025);
        vec3 localOffset = right * (position.x + sway) * instScale + vec3(0.0, position.y * instScale, 0.0);
        vec4 wp = vec4(instCenter + localOffset, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uAtlas;
      uniform vec3 uSunDir;
      uniform float uNightFactor;
      varying vec2 vUv;
      varying float vSliceA;
      varying float vSliceB;
      varying float vBlend;
      varying float vTopMix;

      vec4 sampleSlice(float idx, vec2 uv) {
        float col = mod(idx, 4.0);
        float row = floor(idx / 4.0);
        vec2 atlasUv = vec2((col + clamp(uv.x, 0.01, 0.99)) / 4.0, (row + clamp(uv.y, 0.01, 0.99)) / 3.0);
        return texture2D(uAtlas, atlasUv);
      }

      void main() {
        vec4 a = sampleSlice(vSliceA, vUv);
        vec4 b = sampleSlice(vSliceB, vUv);
        vec4 col = mix(a, b, vBlend);
        if (col.a < 0.42) discard;

        // Soft top-hemisphere daylight + night dimming
        float crownLift = mix(0.68, 1.12, smoothstep(0.1, 0.9, vUv.y));
        float sunElev = 0.55 + 0.45 * clamp(normalize(uSunDir).y, 0.0, 1.0);
        vec3 lit = (col.rgb / max(col.a, 0.35)) * crownLift * sunElev * mix(1.0, 0.24, clamp(uNightFactor, 0.0, 1.0));
        gl_FragColor = vec4(lit, 1.0);
      }
    `,
  });
}

export class TreeForestRenderer {
  readonly group = new THREE.Group();
  readonly instances: ForestTreeInstance[];
  private readonly speciesAssets: SpeciesAsset[] = [];
  private initialized = false;
  private initStarted = false;
  private disposed = false;
  private lastFocusX = NaN;
  private lastFocusZ = NaN;
  private nearCount = 0;
  private farCount = 0;
  private atlasBakedCount = 0;

  constructor(
    parent: THREE.Object3D,
    instances?: ReadonlyArray<ForestTreeInstance>,
  ) {
    this.group.name = "ez-tree-impostor-forest";
    this.instances = instances ? [...instances] : buildForestInstances();
    parent.add(this.group);
  }

  /**
   * Lazily imports `@dgreenheck/ez-tree` in the browser, generates 2 articulated species
   * with radial crown volumetric AO, bakes 8-azimuth + top-down orthographic impostor
   * atlases on the GPU, and mounts near/far `InstancedMesh` tiers.
   */
  async init(renderer: THREE.WebGLRenderer): Promise<boolean> {
    if (this.initialized || this.initStarted || this.disposed) return this.initialized;
    if (typeof document === "undefined") return false;
    this.initStarted = true;

    try {
      const ezTree = await import("@dgreenheck/ez-tree");
      if (this.disposed) return false;

      const specs: ReadonlyArray<{
        preset: "Pine Medium" | "Aspen Medium";
        barkTint: number;
        leafTint: number;
        leafSizeMul: number;
        leafCountMul: number;
        leafAlphaTest: number;
      }> = [
        {
          preset: "Pine Medium",
          barkTint: 0xbec7c2,
          leafTint: 0xdff7ec,
          leafSizeMul: 1.55,
          leafCountMul: 1.45,
          leafAlphaTest: 0.28,
        },
        {
          preset: "Aspen Medium",
          barkTint: 0xe2e6de,
          leafTint: 0xf4f8df,
          leafSizeMul: 1.45,
          leafCountMul: 1.35,
          leafAlphaTest: 0.28,
        },
      ];

      for (let s = 0; s < specs.length; s++) {
        const cfg = specs[s];
        const tree = new ezTree.Tree();
        tree.loadPreset(cfg.preset);
        tree.options.seed = 2026 + s * 137;
        tree.options.leaves.tint = cfg.leafTint;
        tree.options.leaves.size = Math.min(9, (tree.options.leaves.size ?? 3.2) * cfg.leafSizeMul);
        tree.options.leaves.count = Math.min(60, Math.round((tree.options.leaves.count ?? 18) * cfg.leafCountMul));
        tree.options.leaves.alphaTest = cfg.leafAlphaTest;
        tree.options.bark.tint = cfg.barkTint;
        tree.generate();

        const branchGeo = tree.branchesMesh.geometry.clone();
        const leafGeo = tree.leavesMesh.geometry.clone();
        applyCrownVolumetricAO(leafGeo);

        const rawBranchMat = Array.isArray(tree.branchesMesh.material)
          ? tree.branchesMesh.material[0]
          : tree.branchesMesh.material;
        const rawLeafMat = Array.isArray(tree.leavesMesh.material)
          ? tree.leavesMesh.material[0]
          : tree.leavesMesh.material;

        const branchMat = rawBranchMat.clone();
        if (branchMat instanceof THREE.MeshPhongMaterial || branchMat instanceof THREE.MeshStandardMaterial) {
          branchMat.color.setHex(cfg.barkTint);
          branchMat.needsUpdate = true;
        }
        const leafMat = rawLeafMat.clone();
        if (leafMat instanceof THREE.MeshPhongMaterial || leafMat instanceof THREE.MeshStandardMaterial) {
          leafMat.color.setHex(cfg.leafTint);
          leafMat.vertexColors = true;
          leafMat.alphaTest = cfg.leafAlphaTest;
          leafMat.side = THREE.DoubleSide;
          leafMat.transparent = false;
          leafMat.depthWrite = true;
          leafMat.needsUpdate = true;
        }

        // Normalize bounding dimensions so impostor quads match exact tree silhouette
        _box.setFromBufferAttribute(branchGeo.getAttribute("position") as THREE.BufferAttribute);
        const leafBox = new THREE.Box3().setFromBufferAttribute(
          leafGeo.getAttribute("position") as THREE.BufferAttribute,
        );
        _box.union(leafBox);
        _box.getSize(_size);
        const width = Math.max(2.5, Math.max(_size.x, _size.z));
        const height = Math.max(4.0, _size.y);

        // Dispose temporary EZ-Tree source meshes after cloning geometry/materials cleanly
        tree.branchesMesh.geometry.dispose();
        tree.leavesMesh.geometry.dispose();
        const disposeMats = (m: THREE.Material | THREE.Material[]) => {
          for (const item of Array.isArray(m) ? m : [m]) item.dispose();
        };
        disposeMats(tree.branchesMesh.material);
        disposeMats(tree.leavesMesh.material);

        // Wait for EZ-Tree's async base64 bark/leaf images to decode before baking the impostor atlas
        await Promise.all([
          waitForMaterialTextures(branchMat, () => this.disposed),
          waitForMaterialTextures(leafMat, () => this.disposed),
        ]);
        if (this.disposed) {
          branchGeo.dispose();
          leafGeo.dispose();
          branchMat.dispose();
          leafMat.dispose();
          return false;
        }

        // Bake 8-azimuth + top-down orthographic impostor atlas on GPU centered on true bbox
        let atlasTarget: THREE.WebGLRenderTarget | null = null;
        let impostorMat: THREE.ShaderMaterial | null = null;
        try {
          atlasTarget = bakeImpostorAtlas(
            renderer,
            branchGeo,
            branchMat,
            leafGeo,
            leafMat,
            _box.clone(),
          );
          impostorMat = createImpostorMaterial(atlasTarget.texture);
          this.atlasBakedCount++;
        } catch {
          // Graceful fallback if WebGL context cannot render offscreen RT
        }

        const speciesCount = Math.max(
          1,
          this.instances.filter((item) => item.species === s).length,
        );

        const nearBranches = new THREE.InstancedMesh(branchGeo, branchMat, speciesCount);
        const nearLeaves = new THREE.InstancedMesh(leafGeo, leafMat, speciesCount);
        nearBranches.name = `ez-tree-species-${s}-branches`;
        nearLeaves.name = `ez-tree-species-${s}-leaves`;
        nearBranches.castShadow = true;
        nearBranches.receiveShadow = true;
        nearLeaves.castShadow = true;
        nearLeaves.receiveShadow = true;
        nearBranches.count = 0;
        nearLeaves.count = 0;

        const quadGeo = new THREE.PlaneGeometry(width, height);
        quadGeo.translate(0, height * 0.5, 0);
        const farImpostors = new THREE.InstancedMesh(
          quadGeo,
          impostorMat ?? new THREE.MeshBasicMaterial({ visible: false }),
          speciesCount,
        );
        farImpostors.name = `ez-tree-species-${s}-impostors`;
        farImpostors.count = 0;
        farImpostors.frustumCulled = false;

        this.group.add(nearBranches, nearLeaves, farImpostors);
        this.speciesAssets.push({
          branchGeo,
          branchMat,
          leafGeo,
          leafMat,
          atlasTex: atlasTarget?.texture ?? null,
          atlasTarget,
          impostorMat,
          width,
          height,
          nearBranches,
          nearLeaves,
          farImpostors,
        });
      }

      this.initialized = true;
      return true;
    } catch {
      this.initStarted = false;
      return false;
    }
  }

  update(
    focusPos: { x: number; y: number; z: number },
    sunDir: THREE.Vector3,
    nightFactor: number,
    time: number,
    windX: number,
    windZ: number,
  ): void {
    if (!this.initialized || this.disposed) return;

    for (let s = 0; s < this.speciesAssets.length; s++) {
      const impMat = this.speciesAssets[s].impostorMat;
      if (impMat) {
        impMat.uniforms.uSunDir.value.copy(sunDir).normalize();
        impMat.uniforms.uNightFactor.value = nightFactor;
        impMat.uniforms.uTime.value = time;
        impMat.uniforms.uWindVec.value.set(windX, windZ);
      }
    }

    if (
      Number.isFinite(this.lastFocusX) &&
      Math.hypot(focusPos.x - this.lastFocusX, focusPos.z - this.lastFocusZ) < REPARTITION_MOVE_M
    ) {
      return;
    }
    this.lastFocusX = focusPos.x;
    this.lastFocusZ = focusPos.z;

    let totalNear = 0;
    let totalFar = 0;
    const nearDistSq = NEAR_LOD_RADIUS_M * NEAR_LOD_RADIUS_M;

    for (let s = 0; s < this.speciesAssets.length; s++) {
      const asset = this.speciesAssets[s];
      let nPtr = 0;
      let fPtr = 0;
      // Scale factor normalizes EZ-Tree (~14-20 m tall) to match Kepler basin grove proportions (~12 m)
      const baseHeightNorm = 11.5 / Math.max(1, asset.height);

      for (let i = 0; i < this.instances.length; i++) {
        const tree = this.instances[i];
        if (tree.species !== s) continue;
        const dx = tree.x - focusPos.x;
        const dz = tree.z - focusPos.z;
        const isNear = dx * dx + dz * dz <= nearDistSq || !asset.impostorMat;

        const sc = tree.scale * baseHeightNorm;
        _dummy.position.set(tree.x, tree.y - 0.15, tree.z);
        _dummy.rotation.set(0, tree.yaw, tree.tilt);
        _dummy.scale.setScalar(sc);
        _dummy.updateMatrix();

        if (isNear) {
          asset.nearBranches.setMatrixAt(nPtr, _dummy.matrix);
          asset.nearLeaves.setMatrixAt(nPtr, _dummy.matrix);
          nPtr++;
        } else {
          asset.farImpostors.setMatrixAt(fPtr, _dummy.matrix);
          fPtr++;
        }
      }

      asset.nearBranches.count = nPtr;
      asset.nearLeaves.count = nPtr;
      asset.farImpostors.count = fPtr;
      asset.nearBranches.instanceMatrix.needsUpdate = true;
      asset.nearLeaves.instanceMatrix.needsUpdate = true;
      asset.farImpostors.instanceMatrix.needsUpdate = true;
      totalNear += nPtr;
      totalFar += fPtr;
    }

    this.nearCount = totalNear;
    this.farCount = totalFar;
  }

  getStats(): ForestStats {
    return {
      initialized: this.initialized,
      totalTrees: this.instances.length,
      nearMeshTrees: this.nearCount,
      impostorTrees: this.farCount,
      atlasBakedCount: this.atlasBakedCount,
      drawCallsEstimate: this.initialized
        ? this.speciesAssets.length * 3
        : 0,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const asset of this.speciesAssets) {
      asset.branchGeo.dispose();
      asset.branchMat.dispose();
      asset.leafGeo.dispose();
      asset.leafMat.dispose();
      asset.farImpostors.geometry.dispose();
      if (asset.impostorMat) {
        asset.impostorMat.dispose();
      } else {
        (asset.farImpostors.material as THREE.Material).dispose();
      }
      asset.atlasTarget?.dispose();
    }
    this.speciesAssets.length = 0;
    this.group.removeFromParent();
  }
}
