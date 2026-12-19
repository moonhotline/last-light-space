#!/usr/bin/env node
/**
 * Automated asset compression pipeline for Last Light (space-escape).
 *
 * 1. Scans `frontend/space-escape/public/assets/` recursively for `.wav` files and
 *    generates compressed sibling `.opus` files (96 kbps for music, 64 kbps for SFX)
 *    via `ffmpeg` (`libopus`), keeping original `.wav` files intact for fallback.
 * 2. Scans `frontend/space-escape/public/assets/models/` for PNG textures > 512 KB
 *    and measures exact WebP compression savings via `cwebp` inside an OS temp directory
 *    (avoiding duplicate texture bloat in git).
 * 3. Writes `docs/architecture/asset-compression-report.json` with exact byte counts,
 *    MB totals, and compression ratios.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, "..");
const ASSETS_DIR = path.join(ROOT_DIR, "frontend/space-escape/public/assets");
const MODELS_DIR = path.join(ASSETS_DIR, "models");
const REPORT_PATH = path.join(ROOT_DIR, "docs/architecture/asset-compression-report.json");

const PNG_THRESHOLD_BYTES = 512 * 1024;
const WEBP_QUALITY = 82;
const MUSIC_PATTERN = /(?:ambient|awake|finale|orbit|music|theme)/i;

function resolveBinary(preferredPath, fallbackName) {
  if (fs.existsSync(preferredPath)) return preferredPath;
  return fallbackName;
}

function collectFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, predicate));
    } else if (predicate(full, entry.name)) {
      results.push(full);
    }
  }
  return results.sort();
}

function toRel(filePath) {
  return path.relative(ROOT_DIR, filePath).split(path.sep).join("/");
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function bytesToMB(bytes) {
  return round(bytes / (1024 * 1024), 4);
}

function buildTotals(files) {
  const originalBytes = files.reduce((sum, item) => sum + item.originalBytes, 0);
  const compressedBytes = files.reduce((sum, item) => sum + item.compressedBytes, 0);
  const savedBytes = originalBytes - compressedBytes;
  const ratio = compressedBytes > 0 ? round(originalBytes / compressedBytes, 2) : 0;
  const reductionPercent =
    originalBytes > 0 ? round((savedBytes / originalBytes) * 100, 2) : 0;

  return {
    fileCount: files.length,
    originalBytes,
    compressedBytes,
    savedBytes,
    originalMB: bytesToMB(originalBytes),
    compressedMB: bytesToMB(compressedBytes),
    savedMB: bytesToMB(savedBytes),
    ratio,
    reductionPercent,
  };
}

function probeChannelCount(ffprobeBin, wavPath) {
  try {
    const out = execFileSync(
      ffprobeBin,
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=channels",
        "-of",
        "csv=p=0",
        wavPath,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const parsed = Number.parseInt(out, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 2;
  } catch {
    return 2;
  }
}

function compressAudioAssets(ffmpegBin, ffprobeBin) {
  const wavFiles = collectFiles(ASSETS_DIR, (_full, name) =>
    name.toLowerCase().endsWith(".wav"),
  );
  const results = [];

  for (const wavPath of wavFiles) {
    const baseName = path.basename(wavPath);
    const isMusic = MUSIC_PATTERN.test(baseName);
    const channels = probeChannelCount(ffprobeBin, wavPath);
    const baseStereoKbps = isMusic ? 96 : 64;
    // Scale mono streams to half the stereo target (preserving per-channel quality)
    const bitrateKbps = channels === 1 ? Math.round(baseStereoKbps / 2) : baseStereoKbps;
    const opusPath = wavPath.replace(/\.wav$/i, ".opus");

    execFileSync(
      ffmpegBin,
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        wavPath,
        "-c:a",
        "libopus",
        "-b:a",
        `${bitrateKbps}k`,
        "-vbr",
        "constrained",
        "-compression_level",
        "10",
        opusPath,
      ],
      { stdio: "pipe" },
    );

    const originalBytes = fs.statSync(wavPath).size;
    const compressedBytes = fs.statSync(opusPath).size;
    const savedBytes = originalBytes - compressedBytes;
    const ratio = compressedBytes > 0 ? round(originalBytes / compressedBytes, 2) : 0;
    const reductionPercent =
      originalBytes > 0 ? round((savedBytes / originalBytes) * 100, 2) : 0;

    results.push({
      source: toRel(wavPath),
      output: toRel(opusPath),
      kind: isMusic ? "music" : "sfx",
      channels,
      bitrateKbps,
      originalBytes,
      compressedBytes,
      savedBytes,
      ratio,
      reductionPercent,
    });
  }

  return results;
}

function measureTextureCompression(cwebpBin) {
  const largePngs = collectFiles(MODELS_DIR, (full, name) => {
    if (!name.toLowerCase().endsWith(".png")) return false;
    return fs.statSync(full).size > PNG_THRESHOLD_BYTES;
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "last-light-webp-"));
  const results = [];

  try {
    for (let i = 0; i < largePngs.length; i++) {
      const pngPath = largePngs[i];
      const outPath = path.join(tmpDir, `tex-${i}.webp`);

      execFileSync(
        cwebpBin,
        ["-quiet", "-q", String(WEBP_QUALITY), "-m", "4", pngPath, "-o", outPath],
        { stdio: "pipe" },
      );

      const originalBytes = fs.statSync(pngPath).size;
      const compressedBytes = fs.statSync(outPath).size;
      const savedBytes = originalBytes - compressedBytes;
      const ratio = compressedBytes > 0 ? round(originalBytes / compressedBytes, 2) : 0;
      const reductionPercent =
        originalBytes > 0 ? round((savedBytes / originalBytes) * 100, 2) : 0;

      results.push({
        source: toRel(pngPath),
        originalBytes,
        compressedBytes,
        savedBytes,
        ratio,
        reductionPercent,
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return results;
}

function main() {
  const ffmpegBin = resolveBinary("/opt/homebrew/bin/ffmpeg", "ffmpeg");
  const ffprobeBin = resolveBinary("/opt/homebrew/bin/ffprobe", "ffprobe");
  const cwebpBin = resolveBinary("/opt/homebrew/bin/cwebp", "cwebp");

  const audioFiles = compressAudioAssets(ffmpegBin, ffprobeBin);
  const audioTotals = buildTotals(audioFiles);

  const textureFiles = measureTextureCompression(cwebpBin);
  const textureTotals = buildTotals(textureFiles);

  const combinedOriginalBytes = audioTotals.originalBytes + textureTotals.originalBytes;
  const combinedCompressedBytes =
    audioTotals.compressedBytes + textureTotals.compressedBytes;
  const combinedSavedBytes = combinedOriginalBytes - combinedCompressedBytes;
  const combinedTotals = {
    originalBytes: combinedOriginalBytes,
    compressedBytes: combinedCompressedBytes,
    savedBytes: combinedSavedBytes,
    originalMB: bytesToMB(combinedOriginalBytes),
    compressedMB: bytesToMB(combinedCompressedBytes),
    savedMB: bytesToMB(combinedSavedBytes),
    ratio:
      combinedCompressedBytes > 0
        ? round(combinedOriginalBytes / combinedCompressedBytes, 2)
        : 0,
    reductionPercent:
      combinedOriginalBytes > 0
        ? round((combinedSavedBytes / combinedOriginalBytes) * 100, 2)
        : 0,
  };

  const report = {
    generatedAt: new Date().toISOString(),
    tools: {
      ffmpeg: ffmpegBin,
      cwebp: cwebpBin,
    },
    audio: {
      codec: "libopus",
      musicBitrateKbps: 96,
      sfxBitrateKbps: 64,
      mode: "written-alongside-wav",
      totals: audioTotals,
      files: audioFiles,
    },
    textures: {
      codec: "webp",
      quality: WEBP_QUALITY,
      thresholdBytes: PNG_THRESHOLD_BYTES,
      mode: "dry-run-measured-in-tmp",
      totals: textureTotals,
      files: textureFiles,
    },
    combinedTotals,
  };

  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(
    `[compress-assets] Audio (WAV -> Opus): ${audioTotals.fileCount} files, ` +
      `${audioTotals.originalMB} MB -> ${audioTotals.compressedMB} MB ` +
      `(saved ${audioTotals.savedMB} MB, ${audioTotals.ratio}x, -${audioTotals.reductionPercent}%)`,
  );
  console.log(
    `[compress-assets] Textures (PNG > 512KB -> WebP dry-run): ${textureTotals.fileCount} files, ` +
      `${textureTotals.originalMB} MB -> ${textureTotals.compressedMB} MB ` +
      `(potential savings ${textureTotals.savedMB} MB, ${textureTotals.ratio}x, -${textureTotals.reductionPercent}%)`,
  );
  console.log(`[compress-assets] Report written to ${toRel(REPORT_PATH)}`);
}

main();
