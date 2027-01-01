#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[1/6] Python catalog consistency check..."
python3 scripts/generate-last-light-catalog.py --check

echo "[2/6] Architecture boundary check..."
npm run space:check

echo "[3/6] TypeScript type check (space-escape)..."
npx tsc -p frontend/space-escape/tsconfig.json --noEmit

echo "[4/6] Planet-core static checks (brand, i18n, music, radio)..."
npm run planet:check

echo "[5/6] Space-escape regression test suite..."
npm run space:test

echo "[6/6] Planet-core WebGPU orbit-to-surface E2E..."
npm run planet:e2e

echo "ALL CHECKS PASSED."
