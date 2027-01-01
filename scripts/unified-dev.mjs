#!/usr/bin/env node
// Unified single-command launcher (`pnpm dev` or `npm run dev`) that starts both
// LAST LIGHT game projects dynamically linked via the shared runtime bridge:
//   - space-escape (cooperative basin & multiplayer): http://127.0.0.1:5180
//   - planet-core  (WebGPU 1,024-system universe):    http://127.0.0.1:8000

import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const viteJs = resolve(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const planetServer = resolve(ROOT, 'frontend', 'planet-core', 'tools', 'server.js');

const children = [
  spawn(process.execPath, [viteJs, '--config', 'frontend/space-escape/vite.config.ts'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
  }),
  spawn(process.execPath, [planetServer], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
  }),
];

console.log('LAST LIGHT Unified Dev Stack (pnpm dev / npm run dev):');
console.log('  Echo Basin Co-op (space-escape)   -> http://127.0.0.1:5180');
console.log('  Continuous Universe (planet-core) -> http://127.0.0.1:8000');

function shutdown(signal) {
  for (const child of children) {
    if (!child.killed) child.kill(signal);
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
for (const child of children) {
  child.on('exit', (code) => {
    if (code && code !== 0) shutdown('SIGTERM');
  });
}
