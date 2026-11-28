#!/usr/bin/env node
/**
 * Repeatable meshoptimizer (gltfpack) asset optimization pipeline.
 * Compresses GLB and GLTF geometry/animations with EXT_meshopt_compression while
 * preserving named nodes/bones (-kn), named materials (-km), extras (-ke),
 * and external texture URIs (-tr for .gltf).
 */
import { execFileSync } from "node:child_process";
import { renameSync, statSync, unlinkSync, existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = resolve(__dirname, "../public/assets");

const GLB_TARGETS = [
  "explorer-v4.glb",
  "survey-camera.glb",
  "obelisk.glb",
  "portal-gun.glb",
  "dawn-lab.glb",
  "beacon.glb",
  "core.glb",
  "observatory.glb",
  "drone.glb",
  "models/blerk/scene-web.glb",
];

const MODELS_DIR = join(ASSETS_DIR, "models");
const GLTF_TARGETS = readdirSync(MODELS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "corridor")
  .map((d) => join("models", d.name, "scene.gltf"))
  .filter((rel) => existsSync(join(ASSETS_DIR, rel)));

function dirGeometrySize(filePath) {
  const dir = dirname(filePath);
  if (filePath.endsWith(".glb")) return statSync(filePath).size;
  let total = statSync(filePath).size;
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".bin")) total += statSync(join(dir, name)).size;
  }
  return total;
}

function optimizeTarget(relPath) {
  const fullPath = join(ASSETS_DIR, relPath);
  if (!existsSync(fullPath)) return null;

  const before = dirGeometrySize(fullPath);
  const isGltf = fullPath.endsWith(".gltf");
  const tmpOut = fullPath + (isGltf ? ".tmp.gltf" : ".tmp.glb");
  const args = ["-i", fullPath, "-o", tmpOut, "-cc", "-kn", "-km", "-ke"];
  if (isGltf) {
    args.push("-tr");
  }

  try {
    execFileSync("npx", ["--yes", "gltfpack", ...args], {
      stdio: "pipe",
      encoding: "utf8",
    });
  } catch (err) {
    console.warn(`SKIP ${relPath}: gltfpack failed (${err.message})`);
    if (existsSync(tmpOut)) unlinkSync(tmpOut);
    return null;
  }

  const tmpBin = tmpOut.replace(/\.gltf$/, ".bin");
  let after = statSync(tmpOut).size + (isGltf && existsSync(tmpBin) ? statSync(tmpBin).size : 0);

  if (after >= before) {
    unlinkSync(tmpOut);
    if (isGltf && existsSync(tmpBin)) unlinkSync(tmpBin);
    console.log(`KEEP ${relPath}: ${(before / 1024).toFixed(1)} KB (already optimal)`);
    return { relPath, before, after: before, saved: 0 };
  }

  if (isGltf) {
    // Replace original scene.gltf and scene.bin cleanly
    const dir = dirname(fullPath);
    for (const name of readdirSync(dir)) {
      if (name.endsWith(".bin") && join(dir, name) !== tmpBin) {
        unlinkSync(join(dir, name));
      }
    }
    const targetBin = join(dir, "scene.bin");
    if (existsSync(tmpBin)) {
      renameSync(tmpBin, targetBin);
    }
    // Rewrite buffer URI in tmpOut from scene.gltf.tmp.bin to scene.bin if needed
    const fs = awaitImportFs();
    const gltfText = fs.readFileSync(tmpOut, "utf8");
    const fixedText = gltfText.replaceAll("scene.gltf.tmp.bin", "scene.bin");
    fs.writeFileSync(fullPath, fixedText, "utf8");
    unlinkSync(tmpOut);
    after = dirGeometrySize(fullPath);
  } else {
    renameSync(tmpOut, fullPath);
    after = statSync(fullPath).size;
  }

  const pct = ((1 - after / before) * 100).toFixed(1);
  console.log(
    `OPT  ${relPath}: ${(before / 1024).toFixed(1)} KB -> ${(after / 1024).toFixed(1)} KB (-${pct}%)`,
  );
  return { relPath, before, after, saved: before - after };
}

import * as fsSync from "node:fs";
function awaitImportFs() {
  return fsSync;
}

const results = [];
for (const rel of [...GLB_TARGETS, ...GLTF_TARGETS]) {
  const res = optimizeTarget(rel);
  if (res) results.push(res);
}

const totalBefore = results.reduce((s, r) => s + r.before, 0);
const totalAfter = results.reduce((s, r) => s + r.after, 0);
console.log(
  `\nSummary (${results.length} models): ${(totalBefore / 1024 / 1024).toFixed(2)} MB -> ${(totalAfter / 1024 / 1024).toFixed(2)} MB (-${((1 - totalAfter / Math.max(1, totalBefore)) * 100).toFixed(1)}%)`,
);
