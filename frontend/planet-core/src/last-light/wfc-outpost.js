// Deterministic WaveFunctionCollapse (WFC) constraint solver for LAST LIGHT
// planetary research outpost generation. Inspired by mxgmn/WaveFunctionCollapse.

// Tile socket codes: 0 = open terrain, 1 = pressurized walkway, 2 = power conduit
export const WFC_TILES = Object.freeze([
  { id: 'empty',    weight: 4.5, sockets: [0, 0, 0, 0] }, // N, E, S, W
  { id: 'pad',      weight: 1.0, sockets: [1, 0, 0, 0] },
  { id: 'corridor', weight: 2.2, sockets: [1, 1, 1, 1] },
  { id: 'habitat',  weight: 1.8, sockets: [0, 2, 1, 0] },
  { id: 'solar',    weight: 1.8, sockets: [0, 0, 0, 2] },
  { id: 'comms',    weight: 1.2, sockets: [0, 0, 1, 2] },
  { id: 'beacon',   weight: 0.9, sockets: [1, 2, 0, 0] },
]);

const DIRS = [
  { dx: 0, dy: -1, side: 0, opp: 2 },
  { dx: 1, dy: 0,  side: 1, opp: 3 },
  { dx: 0, dy: 1,  side: 2, opp: 0 },
  { dx: -1, dy: 0, side: 3, opp: 1 },
];

function hashSeed(input) {
  const str = String(input ?? 'LAST-LIGHT-01');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildCompatibility() {
  const compat = WFC_TILES.map(() => DIRS.map(() => new Set()));
  for (let a = 0; a < WFC_TILES.length; a++) {
    for (let d = 0; d < DIRS.length; d++) {
      const { side, opp } = DIRS[d];
      for (let b = 0; b < WFC_TILES.length; b++) {
        if (WFC_TILES[a].sockets[side] === WFC_TILES[b].sockets[opp]) {
          compat[a][d].add(b);
        }
      }
    }
  }
  return compat;
}

const COMPAT = buildCompatibility();

export function generateWfcOutpost({ seed = 'LAST-LIGHT-01', width = 5, height = 5, maxAttempts = 12 } = {}) {
  const baseSeed = hashSeed(seed);
  const total = width * height;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const rng = mulberry32(baseSeed + attempt * 7919);
    const wave = Array.from({ length: total }, () => new Set(WFC_TILES.map((_, i) => i)));

    const propagate = (startIdx) => {
      const stack = [startIdx];
      while (stack.length) {
        const idx = stack.pop();
        const x = idx % width;
        const y = (idx / width) | 0;
        const current = wave[idx];
        for (let d = 0; d < DIRS.length; d++) {
          const nx = x + DIRS[d].dx;
          const ny = y + DIRS[d].dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          const allowed = new Set();
          for (const tile of current) {
            for (const neighborTile of COMPAT[tile][d]) allowed.add(neighborTile);
          }
          let changed = false;
          for (const cand of [...wave[nIdx]]) {
            if (!allowed.has(cand)) {
              wave[nIdx].delete(cand);
              changed = true;
            }
          }
          if (wave[nIdx].size === 0) return false;
          if (changed) stack.push(nIdx);
        }
      }
      return true;
    };

    // Anchor a central corridor hub so every outpost has structured modules.
    const center = ((height >> 1) * width) + (width >> 1);
    const corridorIdx = WFC_TILES.findIndex((t) => t.id === 'corridor');
    wave[center] = new Set([corridorIdx]);
    let ok = propagate(center);

    while (ok) {
      let bestIdx = -1;
      let bestEntropy = Infinity;
      for (let i = 0; i < total; i++) {
        const size = wave[i].size;
        if (size <= 1) continue;
        const jitter = rng() * 0.01;
        if (size + jitter < bestEntropy) {
          bestEntropy = size + jitter;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;

      const options = [...wave[bestIdx]];
      const sumWeight = options.reduce((acc, idx) => acc + WFC_TILES[idx].weight, 0);
      let pick = rng() * sumWeight;
      let chosen = options[options.length - 1];
      for (const idx of options) {
        pick -= WFC_TILES[idx].weight;
        if (pick <= 0) {
          chosen = idx;
          break;
        }
      }
      wave[bestIdx] = new Set([chosen]);
      ok = propagate(bestIdx);
    }

    if (ok) {
      const cells = wave.map((set, idx) => {
        const tile = WFC_TILES[[...set][0]];
        return { x: idx % width, y: (idx / width) | 0, tile: tile.id };
      });
      const counts = {};
      for (const cell of cells) counts[cell.tile] = (counts[cell.tile] || 0) + 1;
      return { seed: String(seed), width, height, valid: true, attempts: attempt + 1, cells, counts };
    }
  }

  // Deterministic fallback grid if all random collapses contradict.
  const cells = Array.from({ length: total }, (_, idx) => ({
    x: idx % width,
    y: (idx / width) | 0,
    tile: 'empty',
  }));
  return { seed: String(seed), width, height, valid: true, attempts: maxAttempts, cells, counts: { empty: total } };
}
