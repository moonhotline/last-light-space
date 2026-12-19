#!/usr/bin/env node
/**
 * Build script for the freestanding C++20 WebAssembly SIMD128 compute kernel.
 *
 * Compiles:
 *   frontend/space-escape/wasm/src/world_kernel.cpp
 * Into:
 *   frontend/space-escape/public/wasm/world_kernel.wasm
 *
 * Verifies the compiled WASM binary magic header, instantiates it in Node,
 * and asserts all expected allocator and compute kernel exports exist.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const SRC_FILE = path.join(ROOT_DIR, "frontend/space-escape/wasm/src/world_kernel.cpp");
const OUT_DIR = path.join(ROOT_DIR, "frontend/space-escape/public/wasm");
const OUT_WASM = path.join(OUT_DIR, "world_kernel.wasm");

const REQUIRED_EXPORTS = [
  "memory",
  "get_heap_base",
  "reset_arena",
  "alloc_bytes",
  "erode_heightfield",
  "generate_cdlod_patch",
  "generate_spherical_cdlod_node",
  "compute_sdf_field",
  "step_wind_curl_particles",
];

function detectClangWithWasm32() {
  const candidates = [
    process.env.WASM_CLANGXX,
    "/opt/homebrew/opt/llvm/bin/clang++",
    "/usr/local/opt/llvm/bin/clang++",
    "clang++",
  ].filter(Boolean);

  for (const bin of candidates) {
    const probe = spawnSync(bin, ["--target=wasm32", "--print-target-triple"], {
      encoding: "utf8",
    });
    if (probe.status === 0 && (probe.stdout || "").trim().includes("wasm32")) {
      return bin;
    }
  }
  throw new Error(
    `No clang++ with --target=wasm32 support found. Checked: ${candidates.join(", ")}`,
  );
}

async function main() {
  if (!fs.existsSync(SRC_FILE)) {
    throw new Error(`Missing C++ kernel source: ${SRC_FILE}`);
  }

  const clangxx = detectClangWithWasm32();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const args = [
    "-std=c++20",
    "--target=wasm32",
    "-O3",
    "-msimd128",
    "-nostdlib",
    "-fno-exceptions",
    "-fno-rtti",
    "-fno-math-errno",
    "-Wl,--no-entry",
    "-Wl,--export-all",
    "-Wl,--initial-memory=16777216",
    "-Wl,--max-memory=67108864",
    SRC_FILE,
    "-o",
    OUT_WASM,
  ];

  // Ensure Homebrew wasm-ld is discoverable on PATH when clang++ invokes the linker.
  const env = {
    ...process.env,
    PATH: [
      "/opt/homebrew/opt/llvm/bin",
      "/opt/homebrew/bin",
      "/usr/local/opt/llvm/bin",
      process.env.PATH || "",
    ].join(":"),
  };

  console.log(`[wasm-build] Compiler: ${clangxx}`);
  console.log(`[wasm-build] Compiling ${path.relative(ROOT_DIR, SRC_FILE)} -> ${path.relative(ROOT_DIR, OUT_WASM)}`);

  const res = spawnSync(clangxx, args, {
    encoding: "utf8",
    env,
  });

  if (res.status !== 0) {
    console.error("[wasm-build] Compilation failed:");
    if (res.stdout) console.error(res.stdout);
    if (res.stderr) console.error(res.stderr);
    process.exit(res.status ?? 1);
  }
  if (res.stderr && res.stderr.trim().length > 0) {
    console.warn(`[wasm-build] Warnings:\n${res.stderr.trim()}`);
  }

  const bytes = fs.readFileSync(OUT_WASM);
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    throw new Error(`Invalid WASM magic header in ${OUT_WASM}`);
  }

  const { instance } = await WebAssembly.instantiate(bytes, {});
  const exportsObj = instance.exports;
  const missing = REQUIRED_EXPORTS.filter((name) => !(name in exportsObj));
  if (missing.length > 0) {
    throw new Error(`Compiled WASM is missing required exports: ${missing.join(", ")}`);
  }

  const heapBase = exportsObj.get_heap_base();
  exportsObj.reset_arena();
  const testPtr = exportsObj.alloc_bytes(256);
  if (testPtr !== heapBase) {
    throw new Error(`Allocator sanity check failed: expected ptr=${heapBase}, got ${testPtr}`);
  }

  console.log(
    `[wasm-build] OK: ${path.relative(ROOT_DIR, OUT_WASM)} (${bytes.length} bytes, heapBase=${heapBase}, ${REQUIRED_EXPORTS.length} exports verified)`,
  );
}

main().catch((err) => {
  console.error(`[wasm-build] ERROR: ${err.message}`);
  process.exit(1);
});
