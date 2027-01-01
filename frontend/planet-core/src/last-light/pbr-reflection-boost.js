// LYGIA-inspired PBR Fresnel / metallic-roughness calibrator for LAST LIGHT
// spacecraft materials (PEREGRINE-07 & VANGUARD-IX). Preserves authored albedo,
// normal, metallicRoughness, and emissive maps while ensuring crisp PMREM
// environment reflections in both orbital sunlight and planetary canopies.

import * as THREE from 'three';

/** Schlick Fresnel reflectance approximation (LYGIA lighting/fresnel). */
export function schlickFresnel(cosTheta, f0 = 0.04) {
  const clamped = Math.max(0, Math.min(1, cosTheta));
  return f0 + (1 - f0) * Math.pow(1 - clamped, 5);
}

/**
 * Calibrate an authored glTF PBR material for WebGPU PMREM reflections without
 * overriding or discarding its authored texture maps.
 */
export function enhanceShipPbrMaterial(material, { role = 'hull' } = {}) {
  if (!material || !material.isMeshStandardMaterial) return material;

  const hasNormal = Boolean(material.normalMap);
  const hasMR = Boolean(material.metalnessMap || material.roughnessMap);
  const hasEmissive = Boolean(material.emissiveMap);

  if (role === 'canopy') {
    material.metalness = 0.05;
    material.roughness = 0.1;
    material.envMapIntensity = 1.35;
  } else {
    if (!hasMR) {
      material.metalness = Math.max(material.metalness ?? 0.45, 0.55);
      material.roughness = THREE.MathUtils.clamp(material.roughness ?? 0.42, 0.22, 0.68);
    } else {
      // Preserve authored metallicRoughness maps while keeping full specular range.
      material.metalness = THREE.MathUtils.clamp(material.metalness ?? 1.0, 0.65, 1.0);
      material.roughness = THREE.MathUtils.clamp(material.roughness ?? 1.0, 0.55, 1.0);
    }
    material.envMapIntensity = Math.max(material.envMapIntensity ?? 1.0, 1.25);
  }

  if (hasNormal && material.normalScale) {
    material.normalScale.set(
      Math.max(0.85, material.normalScale.x),
      Math.max(0.85, material.normalScale.y),
    );
  }
  if (hasEmissive) {
    material.emissiveIntensity = Math.max(material.emissiveIntensity ?? 1.0, 1.35);
  }

  material.userData.sharedPbrEnvironment = true;
  material.userData.baseEnvMapIntensity = material.envMapIntensity;
  material.userData.lastLightPbr = {
    hasMap: Boolean(material.map),
    hasNormal,
    hasMetallicRoughness: hasMR,
    hasEmissive,
    f0Grazing: schlickFresnel(0.15, material.metalness > 0.5 ? 0.56 : 0.04),
  };
  material.needsUpdate = true;
  return material;
}
