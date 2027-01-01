// LAST LIGHT Fleet Ship Loader & PBR Adapter (replaces upstream HALCYON VII).
// Loads authored spacecraft directly from /shared-assets/ (frontend/space-escape)
// — PEREGRINE-07 Light Fighter (default) or VANGUARD-IX Heavy Starship —
// calibrates PBR textures and PMREM environment reflections, attaches twin
// drive exhaust plumes and wingtip strobes, and fulfills planet-core's
// { ext, int, mats, bakedLight } Ship contract.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { getSharedPmremGenerator } from '../../shared-pmrem.js';
import { barrierMaterial } from './fx.js';
import { createExhaust } from './exhaust.js';
import { getActiveShipSpec } from '../../last-light/project-bridge.js';
import { enhanceShipPbrMaterial } from '../../last-light/pbr-reflection-boost.js';

export const SHIP_ASSET_BASE = '/shared-assets/models/fighter/';
export const SHIP_MODEL_URL = '/shared-assets/models/fighter/scene.gltf';

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

let lastShipPbrSummary = null;

export function getShipPbrSummary() {
  return lastShipPbrSummary;
}

export function loadShipModel(url = null) {
  const spec = getActiveShipSpec();
  const targetUrl = url || spec.assetUrl;
  return loader.loadAsync(targetUrl).then((gltf) => {
    gltf.userData = { ...(gltf.userData || {}), shipSpec: spec };
    return gltf;
  });
}

function makeSyntheticProbe(renderer, name, tintHex) {
  const pmrem = getSharedPmremGenerator(renderer);
  if (!pmrem) return null;
  const width = 64;
  const height = 32;
  const data = new Uint16Array(width * height * 4);
  const tint = new THREE.Color(tintHex);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const sky = Math.max(0, Math.sin((v - 0.5) * Math.PI));
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const gain = 0.08 + sky * 0.45;
      data[idx] = THREE.DataUtils.toHalfFloat(tint.r * gain);
      data[idx + 1] = THREE.DataUtils.toHalfFloat(tint.g * gain);
      data[idx + 2] = THREE.DataUtils.toHalfFloat(tint.b * gain);
      data[idx + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const equirect = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.LinearSRGBColorSpace;
  equirect.generateMipmaps = true;
  equirect.minFilter = THREE.LinearMipmapLinearFilter;
  equirect.needsUpdate = true;
  const target = pmrem.fromEquirectangular(equirect);
  target.texture.name = name;
  return { filtered: target.texture, panorama: equirect };
}

export async function loadShipProbes(renderer) {
  const cockpit = makeSyntheticProbe(renderer, 'peregrine-cockpit-probe', 0xcde4ff);
  const cabin = makeSyntheticProbe(renderer, 'peregrine-cabin-probe', 0xd8e8ff);
  if (!cockpit || !cabin) return null;
  return {
    cockpit: cockpit.filtered,
    cabin: cabin.filtered,
    cockpitPanorama: cockpit.panorama,
    cabinPanorama: cabin.panorama,
  };
}

function normalizeFleetHull(sourceScene, spec) {
  const wrapper = new THREE.Group();
  wrapper.name = 'peregrine-hull-root';

  const cloned = sourceScene.clone(true);
  cloned.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(cloned);
  const rawSize = rawBox.getSize(new THREE.Vector3());
  const rawCenter = rawBox.getCenter(new THREE.Vector3());
  const maxSpan = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.001);
  const scale = spec.targetLength / maxSpan;

  const pivot = new THREE.Group();
  pivot.name = 'peregrine-normalized';
  cloned.position.set(-rawCenter.x, -rawBox.min.y, -rawCenter.z);
  pivot.add(cloned);
  pivot.scale.setScalar(scale);
  pivot.rotation.y = spec.yawOffset;
  pivot.position.y = spec.groundClearance;
  wrapper.add(pivot);
  wrapper.updateMatrixWorld(true);

  const finalBox = new THREE.Box3().setFromObject(wrapper);
  const finalSize = finalBox.getSize(new THREE.Vector3());
  return { wrapper, finalBox, finalSize };
}

export function assembleShip(gltf, def, probes = null) {
  const spec = gltf?.userData?.shipSpec || getActiveShipSpec();
  const extGroup = new THREE.Group();
  extGroup.name = 'exterior';

  const { wrapper: hull, finalBox, finalSize } = normalizeFleetHull(gltf.scene, spec);
  hull.name = 'hull';

  let meshCount = 0;
  let mapsWithAlbedo = 0;
  let mapsWithNormal = 0;
  let mapsWithMR = 0;
  let mapsWithEmissive = 0;

  hull.traverse((object) => {
    if (!object.isMesh) return;
    meshCount++;
    object.castShadow = true;
    object.receiveShadow = true;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const mat of materials) {
      if (!mat) continue;
      const isCanopy = /glass|canopy|cockpit|window/i.test(`${object.name} ${mat.name || ''}`);
      enhanceShipPbrMaterial(mat, { role: isCanopy ? 'canopy' : 'hull' });
      if (mat.map) mapsWithAlbedo++;
      if (mat.normalMap) mapsWithNormal++;
      if (mat.metalnessMap || mat.roughnessMap) mapsWithMR++;
      if (mat.emissiveMap) mapsWithEmissive++;
    }
  });

  lastShipPbrSummary = {
    shipId: spec.id,
    callsign: spec.callsign,
    assetUrl: spec.assetUrl,
    meshCount,
    mapsWithAlbedo,
    mapsWithNormal,
    mapsWithMR,
    mapsWithEmissive,
    dimensions: {
      width: Number(finalSize.x.toFixed(2)),
      height: Number(finalSize.y.toFixed(2)),
      length: Number(finalSize.z.toFixed(2)),
    },
  };

  // Clone hull geometry into farHull so voyageWake / entryPlasma hug PEREGRINE-07's silhouette.
  const farHull = hull.clone(true);
  farHull.name = 'far-hull';
  farHull.visible = false;
  extGroup.add(hull, farHull);

  // Align twin drive exhaust plumes cleanly behind the aft hull.
  const aftZ = finalBox.max.z - 0.15;
  const midY = finalBox.min.y + finalSize.y * 0.48;
  const halfSpanX = Math.min(Math.max(finalSize.x * 0.16, 1.05), 2.3);
  const engines = [
    [-halfSpanX, midY, aftZ],
    [halfSpanX, midY, aftZ],
  ];

  const exhaust = createExhaust(engines, extGroup);
  const plumes = [...exhaust.meshes];

  // Subtle wingtip navigation strobes (red port, green starboard).
  const strobeGeo = new THREE.SphereGeometry(0.12, 8, 8);
  const wingX = Math.max(finalSize.x * 0.48, 2.2);
  const strobes = [
    [-wingX, midY, finalBox.max.z * 0.35, 0xff3b30],
    [wingX, midY, finalBox.max.z * 0.35, 0x34d399],
  ].map(([x, y, z, color]) => {
    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: new THREE.Color(color),
      emissiveIntensity: 1.5,
      roughness: 0.2,
      metalness: 0.1,
    });
    const mesh = new THREE.Mesh(strobeGeo, mat);
    mesh.position.set(x, y, z);
    extGroup.add(mesh);
    return mesh;
  });

  // Minimal interior & cockpit contract stubs so Ship lifecycle methods stay error-free.
  const intGroup = new THREE.Group();
  intGroup.name = 'interior';
  intGroup.visible = false;

  const fittings = new THREE.Group();
  fittings.name = 'fittings';
  intGroup.add(fittings);

  const cockpitGroup = new THREE.Group();
  cockpitGroup.name = 'cockpit';
  const seat = new THREE.Group();
  seat.name = 'pilot-seat';
  seat.userData.drivingZ = 0;
  seat.userData.swivel = null;
  const cassette = new THREE.Group();
  cassette.name = 'flight-cassette';

  const glassMaterial = new THREE.MeshStandardMaterial({
    color: 0x101820,
    roughness: 0.08,
    metalness: 0.1,
    transparent: true,
    opacity: 0.3,
  });
  glassMaterial.uniforms = { uCabinLight: { value: 1 } };
  const glass = new THREE.Mesh(new THREE.BufferGeometry(), glassMaterial);
  glass.visible = false;

  cockpitGroup.add(seat, cassette, glass);
  intGroup.add(cockpitGroup);

  const barrier = new THREE.Mesh(new THREE.BufferGeometry(), barrierMaterial());
  barrier.visible = false;
  intGroup.add(barrier);

  const rampPivot = new THREE.Group();
  rampPivot.name = 'ramp-pivot';
  extGroup.add(rampPivot);

  return {
    ext: {
      group: extGroup,
      hull,
      farHull,
      rampPivot,
      rampLiner: null,
      rampStruts: [],
      wings: [],
      louvers: [],
      lifts: [],
      plumes,
      glowRings: [],
      exhaust,
      jets: null,
      strobes,
      strobeGlows: [],
      mistLights: [],
      approachLamps: [],
      boardingLights: [],
      gear: [],
      engines,
    },
    bakedLight: true,
    int: {
      group: intGroup,
      fittings,
      showCabin: () => {},
      barrier,
      lights: [],
      doors: [],
      doorLock: null,
      doorSigns: [],
      fans: [],
      hook: null,
      lightSwitch: null,
      lockers: [],
      bunkLamps: [],
      cockpit: {
        group: cockpitGroup,
        seat,
        cassette,
        glass,
        screens: [],
        lights: [],
        stick: null,
        throttle: null,
      },
    },
    mats: {
      screens: [],
      glass: glassMaterial,
      glassCoat: null,
      glassBack: null,
    },
  };
}
