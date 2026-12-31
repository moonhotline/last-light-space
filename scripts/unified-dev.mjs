#!/usr/bin/env node
// Unified single-command launcher that starts both LAST LIGHT game projects
// dynamically linked via the shared runtime bridge:
//   - space-escape (cooperative basin & multiplayer): http://127.0.0.1:5180
//   - planet-core  (WebGPU 1,024-system universe):    http://127.0.0.1:8000

import { spawn } from 'node:child_process';

const children = [
  spawn('npm', ['run', 'space:dev'], { stdio: 'inherit', shell: false }),
  spawn('npm', ['run', 'planet:dev'], { stdio: 'inherit', shell: false }),
];

console.log('LAST LIGHT Unified Dev Stack:');
console.log('  Echo Basin Co-op (space-escape) -> http://127.0.0.1:5180');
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
