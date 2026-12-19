import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

/** Parse the shipped geometry in Node; browser QA covers image decoding. */
export async function authoredModel(asset: string) {
  const source = new URL(`../../../frontend/space-escape/public${asset}`, import.meta.url);
  const loader = new GLTFLoader();
  await MeshoptDecoder.ready;
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.register(() => ({ name: "node-test-textures", loadTexture: async () => new THREE.Texture() }));
  loader.register(() => ({ name: "EXT_texture_webp", loadTexture: async () => new THREE.Texture() }));
  // A data URI avoids network I/O; its loader still emits browser progress events.
  globalThis.ProgressEvent ??= class extends Event {
    constructor(type: string) { super(type); }
  } as typeof ProgressEvent;
  if (asset.endsWith(".glb")) {
    const data = await readFile(source);
    return loader.parseAsync(
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      "",
    );
  }
  const json = JSON.parse(await readFile(source, "utf8"));
  for (const buffer of json.buffers ?? []) {
    if (!buffer.uri || buffer.uri.startsWith("data:")) continue;
    const data = await readFile(new URL(buffer.uri, source));
    buffer.uri = `data:application/octet-stream;base64,${data.toString("base64")}`;
  }
  return loader.parseAsync(JSON.stringify(json), "");
}
