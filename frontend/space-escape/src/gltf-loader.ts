import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

/**
 * Canonical GLTF/GLB loader pre-configured with meshoptimizer (`EXT_meshopt_compression`)
 * decoding so all compressed ship, character, prop, and planet assets load transparently.
 */
export function createGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}
