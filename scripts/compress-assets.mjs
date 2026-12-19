#!/usr/bin/env node
/**
 * Production Asset Compression & Budget Pipeline for Last Light (space-escape).
 *
 * Idempotently compresses frontend/space-escape/public/assets from ~95 MB to strictly < 10 MB:
 * 1. Converts all model PNG/JPEG textures under public/assets/models/ to WebP (cwebp -m 6)
 *    and rewrites each scene.gltf with Khronos EXT_texture_webp compliance (compact JSON).
 * 2. Re-encodes embedded JPEG/PNG textures inside heavy GLBs (survey-camera, explorer-v4, obelisk)
 *    into compact WebP bufferViews with proper 4-byte alignment, EXT_meshopt_compression safety,
 *    and EXT_texture_webp metadata.
 * 3. Optimizes standalone planetary/terrain JPG maps once (idempotent size/dimension guard).
 * 4. Converts all WAV audio assets to Opus (libopus) and removes redundant WAV duplicates.
 * 5. Writes exact before/after telemetry to docs/architecture/asset-compression-report.json
 *    without overwriting an existing report on no-op idempotent re-runs, and enforces <= 10 MB budget.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const ASSETS_DIR = path.join(REPO_ROOT, "frontend/space-escape/public/assets");
const MODELS_DIR = path.join(ASSETS_DIR, "models");
const REPORT_PATH = path.join(REPO_ROOT, "docs/architecture/asset-compression-report.json");
const ASSET_BUDGET_BYTES = 10 * 1024 * 1024; // 10.00 MB hard budget

const FFMPEG = fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
const FFPROBE = fs.existsSync("/opt/homebrew/bin/ffprobe") ? "/opt/homebrew/bin/ffprobe" : "ffprobe";
const CWEBP = fs.existsSync("/opt/homebrew/bin/cwebp") ? "/opt/homebrew/bin/cwebp" : "cwebp";

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function dirSizeBytes(dir) {
  return walkFiles(dir).reduce((sum, f) => sum + fs.statSync(f).size, 0);
}

function toMB(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(4));
}

function probeImageDimensions(filePath) {
  try {
    const out = execFileSync(
      FFPROBE,
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=p=0:s=x",
        filePath,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const [w, h] = out.split("x").map(Number);
    return Number.isFinite(w) && Number.isFinite(h) ? { width: w, height: h } : null;
  } catch {
    return null;
  }
}

function encodeWebp(inputPath, outputPath, { maxDim, quality }) {
  const args = ["-quiet", "-m", "6", "-q", String(quality)];
  const dims = probeImageDimensions(inputPath);
  if (dims && maxDim > 0 && (dims.width > maxDim || dims.height > maxDim)) {
    if (dims.width >= dims.height) {
      args.push("-resize", String(maxDim), "0");
    } else {
      args.push("-resize", "0", String(maxDim));
    }
  }
  args.push(inputPath, "-o", outputPath);
  execFileSync(CWEBP, args, { stdio: ["ignore", "ignore", "pipe"] });
}

function pad4(buf, padByte = 0x00) {
  const rem = buf.length % 4;
  if (rem === 0) return buf;
  return Buffer.concat([buf, Buffer.alloc(4 - rem, padByte)]);
}

/**
 * Re-encodes embedded JPEG/PNG images inside a GLB to WebP with EXT_texture_webp,
 * preserving EXT_meshopt_compression offsets and non-image bufferViews byte-for-byte.
 */
function compressGlbEmbeddedImages(glbPath, { maxDim, quality }) {
  const originalBytes = fs.statSync(glbPath).size;
  const raw = fs.readFileSync(glbPath);
  if (raw.length < 20 || raw.subarray(0, 4).toString("ascii") !== "glTF") {
    return { path: path.relative(REPO_ROOT, glbPath), beforeBytes: originalBytes, afterBytes: originalBytes, imagesConverted: 0 };
  }

  const jsonChunkLen = raw.readUInt32LE(12);
  const jsonChunkType = raw.readUInt32LE(16);
  if (jsonChunkType !== 0x4e4f534a || 20 + jsonChunkLen > raw.length) {
    throw new Error(`Invalid GLB JSON chunk in ${glbPath}`);
  }
  const gltf = JSON.parse(raw.subarray(20, 20 + jsonChunkLen).toString("utf8"));
  const binHeaderOffset = 20 + jsonChunkLen;
  if (binHeaderOffset + 8 > raw.length) {
    return { path: path.relative(REPO_ROOT, glbPath), beforeBytes: originalBytes, afterBytes: originalBytes, imagesConverted: 0 };
  }
  const binChunkLen = raw.readUInt32LE(binHeaderOffset);
  const binChunkType = raw.readUInt32LE(binHeaderOffset + 4);
  if (binChunkType !== 0x004e4942 || binHeaderOffset + 8 + binChunkLen > raw.length) {
    throw new Error(`Invalid GLB BIN chunk in ${glbPath}`);
  }
  const binData = raw.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binChunkLen);

  const images = gltf.images || [];
  const bufferViews = gltf.bufferViews || [];
  const imagesByBv = new Map();
  for (const img of images) {
    if (typeof img.bufferView === "number") {
      const list = imagesByBv.get(img.bufferView) || [];
      list.push(img);
      imagesByBv.set(img.bufferView, list);
    }
  }
  if (imagesByBv.size === 0) {
    return { path: path.relative(REPO_ROOT, glbPath), beforeBytes: originalBytes, afterBytes: originalBytes, imagesConverted: 0 };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "last-light-glb-"));
  try {
    const newChunks = [];
    let cursor = 0;
    let convertedCount = 0;

    for (let bvIdx = 0; bvIdx < bufferViews.length; bvIdx++) {
      const bv = bufferViews[bvIdx];
      const meshopt = bv.extensions?.EXT_meshopt_compression;

      if (meshopt) {
        if ((meshopt.buffer ?? 0) !== 0) {
          throw new Error(`Unsupported non-zero meshopt buffer index in ${glbPath}`);
        }
        const origOffset = meshopt.byteOffset ?? 0;
        const slice = binData.subarray(origOffset, origOffset + meshopt.byteLength);
        const padded = pad4(slice, 0x00);
        meshopt.byteOffset = cursor;
        newChunks.push(padded);
        cursor += padded.length;
        continue;
      }

      if ((bv.buffer ?? 0) !== 0) {
        throw new Error(`Unsupported non-zero buffer index in ${glbPath}`);
      }
      const origOffset = bv.byteOffset ?? 0;
      const slice = binData.subarray(origOffset, origOffset + bv.byteLength);
      const bvImages = imagesByBv.get(bvIdx);

      if (!bvImages || bvImages.length === 0) {
        const padded = pad4(slice, 0x00);
        bv.byteOffset = cursor;
        bv.byteLength = slice.length;
        newChunks.push(padded);
        cursor += padded.length;
        continue;
      }

      const mime = bvImages[0].mimeType;
      if (mime !== "image/jpeg" && mime !== "image/png") {
        const padded = pad4(slice, 0x00);
        bv.byteOffset = cursor;
        bv.byteLength = slice.length;
        newChunks.push(padded);
        cursor += padded.length;
        continue;
      }

      const ext = mime === "image/png" ? ".png" : ".jpg";
      const inFile = path.join(tmpDir, `img_${bvIdx}${ext}`);
      const outFile = path.join(tmpDir, `img_${bvIdx}.webp`);
      fs.writeFileSync(inFile, slice);
      encodeWebp(inFile, outFile, { maxDim, quality });
      const webpBuf = fs.readFileSync(outFile);

      if (webpBuf.length < slice.length) {
        const padded = pad4(webpBuf, 0x00);
        bv.byteOffset = cursor;
        bv.byteLength = webpBuf.length;
        for (const img of bvImages) {
          img.mimeType = "image/webp";
        }
        newChunks.push(padded);
        cursor += padded.length;
        convertedCount++;
      } else {
        const padded = pad4(slice, 0x00);
        bv.byteOffset = cursor;
        bv.byteLength = slice.length;
        newChunks.push(padded);
        cursor += padded.length;
      }
    }

    if (convertedCount === 0) {
      return { path: path.relative(REPO_ROOT, glbPath), beforeBytes: originalBytes, afterBytes: originalBytes, imagesConverted: 0 };
    }

    gltf.extensionsUsed = Array.isArray(gltf.extensionsUsed) ? gltf.extensionsUsed : [];
    if (!gltf.extensionsUsed.includes("EXT_texture_webp")) {
      gltf.extensionsUsed.push("EXT_texture_webp");
    }
    for (const tex of gltf.textures || []) {
      if (typeof tex.source === "number" && images[tex.source]?.mimeType === "image/webp") {
        tex.extensions = tex.extensions || {};
        tex.extensions.EXT_texture_webp = { source: tex.source };
      }
    }

    const newBin = Buffer.concat(newChunks);
    if (Array.isArray(gltf.buffers) && gltf.buffers[0]) {
      gltf.buffers[0].byteLength = newBin.length;
    }

    const newJsonBuf = pad4(Buffer.from(JSON.stringify(gltf), "utf8"), 0x20);
    const totalLen = 12 + 8 + newJsonBuf.length + 8 + newBin.length;
    const header = Buffer.alloc(12);
    header.write("glTF", 0, 4, "ascii");
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(totalLen, 8);

    const jsonHeader = Buffer.alloc(8);
    jsonHeader.writeUInt32LE(newJsonBuf.length, 0);
    jsonHeader.writeUInt32LE(0x4e4f534a, 4);

    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(newBin.length, 0);
    binHeader.writeUInt32LE(0x004e4942, 4);

    const outGlb = Buffer.concat([header, jsonHeader, newJsonBuf, binHeader, newBin]);
    fs.writeFileSync(glbPath, outGlb);
    return {
      path: path.relative(REPO_ROOT, glbPath),
      beforeBytes: originalBytes,
      afterBytes: outGlb.length,
      imagesConverted: convertedCount,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function run() {
  const beforeTotalBytes = dirSizeBytes(ASSETS_DIR);
  const report = {
    generatedAt: new Date().toISOString(),
    budgetBytes: ASSET_BUDGET_BYTES,
    beforeTotalBytes,
    beforeTotalMB: toMB(beforeTotalBytes),
    modelTextures: [],
    standaloneJpgs: [],
    glbRecompaction: [],
    audio: [],
  };

  let mutations = 0;

  // 1. Convert all model PNG/JPEG textures under public/assets/models/ to WebP and update scene.gltf
  const modelDirs = fs
    .readdirSync(MODELS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(MODELS_DIR, d.name));

  const HERO_PLANET_MODELS = new Set(["earth", "mercury", "solar_system"]);

  for (const modelDir of modelDirs) {
    const modelName = path.basename(modelDir);
    const maxDim = HERO_PLANET_MODELS.has(modelName) ? 768 : 512;
    const gltfPath = path.join(modelDir, "scene.gltf");
    const gltf = fs.existsSync(gltfPath) ? JSON.parse(fs.readFileSync(gltfPath, "utf8")) : null;
    const uriMap = new Map();

    const texFiles = walkFiles(modelDir).filter((f) => /\.(png|jpe?g)$/i.test(f));
    for (const srcPath of texFiles) {
      const beforeBytes = fs.statSync(srcPath).size;
      const isNormal = /normal/i.test(path.basename(srcPath));
      const quality = isNormal ? 66 : 58;
      const webpPath = srcPath.replace(/\.(png|jpe?g)$/i, ".webp");
      encodeWebp(srcPath, webpPath, { maxDim, quality });
      const afterBytes = fs.statSync(webpPath).size;

      const relOld = path.relative(modelDir, srcPath).split(path.sep).join("/");
      const relNew = path.relative(modelDir, webpPath).split(path.sep).join("/");
      uriMap.set(relOld, relNew);

      fs.unlinkSync(srcPath);
      mutations++;
      report.modelTextures.push({
        model: modelName,
        source: path.relative(REPO_ROOT, srcPath),
        output: path.relative(REPO_ROOT, webpPath),
        beforeBytes,
        afterBytes,
        ratio: Number((beforeBytes / Math.max(1, afterBytes)).toFixed(2)),
      });
    }

    if (gltf && Array.isArray(gltf.images)) {
      let touched = false;
      for (const img of gltf.images) {
        if (typeof img.uri === "string") {
          const decoded = decodeURIComponent(img.uri);
          const mapped = uriMap.get(decoded) || uriMap.get(img.uri);
          if (mapped && img.uri !== mapped) {
            img.uri = mapped;
            img.mimeType = "image/webp";
            touched = true;
          } else if (/\.webp$/i.test(img.uri) && img.mimeType !== "image/webp") {
            img.mimeType = "image/webp";
            touched = true;
          }
        }
      }
      if (touched) {
        gltf.extensionsUsed = Array.isArray(gltf.extensionsUsed) ? gltf.extensionsUsed : [];
        if (!gltf.extensionsUsed.includes("EXT_texture_webp")) {
          gltf.extensionsUsed.push("EXT_texture_webp");
        }
        for (const tex of gltf.textures || []) {
          if (typeof tex.source === "number" && gltf.images[tex.source]?.mimeType === "image/webp") {
            tex.extensions = tex.extensions || {};
            tex.extensions.EXT_texture_webp = { source: tex.source };
          }
        }
        // Compact JSON keeps scene.gltf small and diffs readable
        fs.writeFileSync(gltfPath, JSON.stringify(gltf) + "\n");
        mutations++;
      }
    }
  }

  // 2. Re-encode embedded JPEG/PNG images inside heavy GLBs to compact WebP
  const glbTargets = [
    { file: path.join(ASSETS_DIR, "survey-camera.glb"), maxDim: 384, quality: 62 },
    { file: path.join(ASSETS_DIR, "explorer-v4.glb"), maxDim: 512, quality: 64 },
    { file: path.join(ASSETS_DIR, "obelisk.glb"), maxDim: 384, quality: 62 },
  ];
  for (const t of glbTargets) {
    if (fs.existsSync(t.file)) {
      const res = compressGlbEmbeddedImages(t.file, t);
      if (res.imagesConverted > 0) {
        mutations++;
        report.glbRecompaction.push(res);
      }
    }
  }

  // 3. Optimize oversized standalone JPG textures once (idempotent dimension & byte threshold)
  const standaloneJpgs = [
    ...walkFiles(path.join(ASSETS_DIR, "textures")).filter((f) => /\.jpe?g$/i.test(f)),
    path.join(ASSETS_DIR, "earth.jpg"),
    path.join(ASSETS_DIR, "moon.jpg"),
  ].filter((f) => fs.existsSync(f));

  const tmpJpgDir = fs.mkdtempSync(path.join(os.tmpdir(), "last-light-jpg-"));
  try {
    for (const jpgPath of standaloneJpgs) {
      const beforeBytes = fs.statSync(jpgPath).size;
      const dims = probeImageDimensions(jpgPath);
      const oversized = dims && (dims.width > 768 || dims.height > 768);
      if (!oversized && beforeBytes <= 140 * 1024) continue;
      const outTmp = path.join(tmpJpgDir, path.basename(jpgPath));
      const args = [
        "-y",
        "-v",
        "error",
        "-i",
        jpgPath,
        "-vf",
        "scale='min(768,iw)':'min(768,ih)':force_original_aspect_ratio=decrease",
        "-q:v",
        "10",
        outTmp,
      ];
      execFileSync(FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"] });
      const afterBytes = fs.statSync(outTmp).size;
      if (afterBytes < beforeBytes * 0.85) {
        fs.copyFileSync(outTmp, jpgPath);
        mutations++;
        report.standaloneJpgs.push({
          file: path.relative(REPO_ROOT, jpgPath),
          beforeBytes,
          afterBytes,
          ratio: Number((beforeBytes / Math.max(1, afterBytes)).toFixed(2)),
        });
      }
    }
  } finally {
    fs.rmSync(tmpJpgDir, { recursive: true, force: true });
  }

  // 4. Convert all WAV files to compact Opus and remove redundant WAV duplicates
  const wavFiles = walkFiles(ASSETS_DIR).filter((f) => /\.wav$/i.test(f));
  for (const wavPath of wavFiles) {
    const beforeBytes = fs.statSync(wavPath).size;
    const opusPath = wavPath.replace(/\.wav$/i, ".opus");
    const isMusic = /planet-|orbit/i.test(path.basename(wavPath));
    const bitrate = isMusic ? "36k" : "24k";
    execFileSync(
      FFMPEG,
      ["-y", "-v", "error", "-i", wavPath, "-c:a", "libopus", "-b:a", bitrate, "-vbr", "on", opusPath],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    const afterBytes = fs.statSync(opusPath).size;
    fs.unlinkSync(wavPath);
    mutations++;
    report.audio.push({
      source: path.relative(REPO_ROOT, wavPath),
      output: path.relative(REPO_ROOT, opusPath),
      beforeBytes,
      afterBytes,
      ratio: Number((beforeBytes / Math.max(1, afterBytes)).toFixed(2)),
    });
  }

  const afterTotalBytes = dirSizeBytes(ASSETS_DIR);
  report.afterTotalBytes = afterTotalBytes;
  report.afterTotalMB = toMB(afterTotalBytes);
  report.totalSavedBytes = beforeTotalBytes - afterTotalBytes;
  report.totalSavedMB = toMB(beforeTotalBytes - afterTotalBytes);
  report.compressionRatio = Number((beforeTotalBytes / Math.max(1, afterTotalBytes)).toFixed(2));
  report.withinBudget = afterTotalBytes <= ASSET_BUDGET_BYTES;

  // Idempotency: preserve existing baseline report on zero-mutation runs
  if (mutations > 0 || !fs.existsSync(REPORT_PATH)) {
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
  }

  console.log(
    `[compress-assets] public/assets: ${report.beforeTotalMB.toFixed(2)} MB -> ${report.afterTotalMB.toFixed(2)} MB ` +
      `(mutations=${mutations}, saved ${report.totalSavedMB.toFixed(2)} MB, ${report.compressionRatio}x, budget <= ${toMB(ASSET_BUDGET_BYTES).toFixed(2)} MB: ${report.withinBudget ? "PASS" : "OVER"})`,
  );
  if (!report.withinBudget) {
    process.exitCode = 1;
  }
}

run();
