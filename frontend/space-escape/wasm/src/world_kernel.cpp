// Freestanding C++20 WebAssembly SIMD128 Compute Kernel for Last Light Space.
// Zero libc, zero external headers, zero heap fragmentation (linear arena allocator).
// Compiled with:
//   clang++ --target=wasm32 -O3 -msimd128 -nostdlib -fno-exceptions -fno-rtti
//     -Wl,--no-entry -Wl,--export-all -Wl,--initial-memory=16777216 -Wl,--max-memory=67108864

using int32_t = __INT32_TYPE__;
using uint32_t = __UINT32_TYPE__;
using uint64_t = __UINT64_TYPE__;
using size_t = __SIZE_TYPE__;
using uintptr_t = __UINTPTR_TYPE__;

using f32x4 = float __attribute__((vector_size(16)));

extern "C" unsigned char __heap_base;

namespace {

constexpr uint32_t kPageSizeBytes = 65536u;
constexpr uint32_t kArenaAlign = 16u;

constexpr float kPi = 3.14159265358979323846f;
constexpr float kHalfPi = 1.57079632679489661923f;
constexpr float kTwoPi = 6.28318530717958647692f;
constexpr float kInvTwoPi = 0.15915494309189533577f;

uint32_t g_arena_cursor = 0u;

inline uint32_t align_up(uint32_t value, uint32_t align) noexcept {
  return (value + (align - 1u)) & ~(align - 1u);
}

inline float fast_sqrt(float x) noexcept {
  return x <= 0.0f ? 0.0f : __builtin_sqrtf(x);
}

inline float fast_floor(float x) noexcept {
  return __builtin_floorf(x);
}

inline float fast_abs(float x) noexcept {
  return __builtin_fabsf(x);
}

inline float fast_min(float a, float b) noexcept {
  return a < b ? a : b;
}

inline float fast_max(float a, float b) noexcept {
  return a > b ? a : b;
}

inline float clampf(float v, float lo, float hi) noexcept {
  return fast_min(fast_max(v, lo), hi);
}

inline float fast_sin(float x) noexcept {
  const float k = fast_floor((x + kPi) * kInvTwoPi);
  float r = x - k * kTwoPi;
  if (r > kHalfPi) {
    r = kPi - r;
  } else if (r < -kHalfPi) {
    r = -kPi - r;
  }
  const float r2 = r * r;
  return r * (1.0f + r2 * (-0.16666667f + r2 * (0.0083333338f + r2 * (-0.0001984127f + r2 * 2.7557319e-6f))));
}

inline float fast_cos(float x) noexcept {
  return fast_sin(x + kHalfPi);
}

inline f32x4 splat_f32x4(float v) noexcept {
  return f32x4{v, v, v, v};
}

inline f32x4 fast_sin_x4(f32x4 x) noexcept {
  const f32x4 pi = splat_f32x4(kPi);
  const f32x4 halfPi = splat_f32x4(kHalfPi);
  const f32x4 twoPi = splat_f32x4(kTwoPi);
  const f32x4 invTwoPi = splat_f32x4(kInvTwoPi);

  const f32x4 k = __builtin_wasm_floor_f32x4((x + pi) * invTwoPi);
  f32x4 r = x - k * twoPi;

  // Fold [-pi, pi] into [-pi/2, pi/2] using branchless SIMD vector selects.
  const f32x4 hiFold = pi - r;
  const f32x4 loFold = -pi - r;
  r = (r > halfPi) ? hiFold : ((r < -halfPi) ? loFold : r);

  const f32x4 r2 = r * r;
  const f32x4 c1 = splat_f32x4(-0.16666667f);
  const f32x4 c2 = splat_f32x4(0.0083333338f);
  const f32x4 c3 = splat_f32x4(-0.0001984127f);
  const f32x4 c4 = splat_f32x4(2.7557319e-6f);
  const f32x4 one = splat_f32x4(1.0f);
  return r * (one + r2 * (c1 + r2 * (c2 + r2 * (c3 + r2 * c4))));
}

inline f32x4 fast_cos_x4(f32x4 x) noexcept {
  return fast_sin_x4(x + splat_f32x4(kHalfPi));
}

inline uint32_t xorshift32(uint32_t& state) noexcept {
  uint32_t x = state != 0u ? state : 2463534242u;
  x ^= x << 13u;
  x ^= x >> 17u;
  x ^= x << 5u;
  state = x;
  return x;
}

inline float rand01(uint32_t& state) noexcept {
  return static_cast<float>(xorshift32(state) & 0x00FFFFFFu) * (1.0f / 16777216.0f);
}

inline uint32_t hash2i(int32_t ix, int32_t iz, uint32_t seed) noexcept {
  uint32_t h = static_cast<uint32_t>(ix) * 374761393u + static_cast<uint32_t>(iz) * 668265263u + seed * 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}

inline float hash2f(int32_t ix, int32_t iz, uint32_t seed) noexcept {
  return static_cast<float>(hash2i(ix, iz, seed) & 0x00FFFFFFu) * (1.0f / 16777216.0f);
}

inline float smoothstep5(float t) noexcept {
  return t * t * t * (t * (t * 6.0f - 15.0f) + 10.0f);
}

inline float value_noise_2d(float x, float z, uint32_t seed) noexcept {
  const float fx = fast_floor(x);
  const float fz = fast_floor(z);
  const int32_t ix = static_cast<int32_t>(fx);
  const int32_t iz = static_cast<int32_t>(fz);
  const float u = smoothstep5(x - fx);
  const float v = smoothstep5(z - fz);

  const float a = hash2f(ix, iz, seed);
  const float b = hash2f(ix + 1, iz, seed);
  const float c = hash2f(ix, iz + 1, seed);
  const float d = hash2f(ix + 1, iz + 1, seed);

  const float ab = a + (b - a) * u;
  const float cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}

inline float sample_cdlod_height(float wx, float wz, uint32_t seed) noexcept {
  // Multi-octave ridged FBM + macro rolling plains
  float ridged = 0.0f;
  float hills = 0.0f;
  float freq = 0.0115f;
  float amp = 1.0f;
  float weight = 1.0f;

  for (int32_t oct = 0; oct < 5; ++oct) {
    const uint32_t octSeed = seed + static_cast<uint32_t>(oct) * 1013u;
    const float n = value_noise_2d(wx * freq, wz * freq, octSeed);
    float signal = 1.0f - fast_abs(n * 2.0f - 1.0f);
    signal = signal * signal * weight;
    weight = clampf(signal * 1.85f, 0.2f, 1.0f);
    ridged += signal * amp;
    if (oct < 3) {
      hills += (n * 2.0f - 1.0f) * amp;
    }
    freq *= 2.05f;
    amp *= 0.5f;
  }

  float height = hills * 9.5f + (ridged - 0.55f) * 16.0f;

  // Deterministic Voronoi crater bowls with raised ejecta rims
  constexpr float kCraterCell = 52.0f;
  constexpr float kInvCraterCell = 1.0f / kCraterCell;
  const int32_t cx = static_cast<int32_t>(fast_floor(wx * kInvCraterCell));
  const int32_t cz = static_cast<int32_t>(fast_floor(wz * kInvCraterCell));
  const uint32_t craterSeed = seed ^ 0x51A7F31Bu;

  for (int32_t dz = -1; dz <= 1; ++dz) {
    for (int32_t dx = -1; dx <= 1; ++dx) {
      const int32_t gx = cx + dx;
      const int32_t gz = cz + dz;
      const uint32_t h0 = hash2i(gx, gz, craterSeed);
      // Spawn crater in ~45% of cells
      if ((h0 & 0xFFu) > 115u) {
        continue;
      }
      const float jx = static_cast<float>((h0 >> 8u) & 0xFFu) * (1.0f / 255.0f);
      const float jz = static_cast<float>((h0 >> 16u) & 0xFFu) * (1.0f / 255.0f);
      const float jr = static_cast<float>((h0 >> 24u) & 0xFFu) * (1.0f / 255.0f);

      const float centerX = (static_cast<float>(gx) + 0.18f + jx * 0.64f) * kCraterCell;
      const float centerZ = (static_cast<float>(gz) + 0.18f + jz * 0.64f) * kCraterCell;
      const float radius = 6.5f + jr * 14.5f;

      const float ox = wx - centerX;
      const float oz = wz - centerZ;
      const float distSq = ox * ox + oz * oz;
      const float rimOuter = radius * 1.38f;
      if (distSq >= rimOuter * rimOuter) {
        continue;
      }

      const float dist = fast_sqrt(distSq);
      const float rNorm = dist / radius;
      if (rNorm < 1.0f) {
        const float bowl = (rNorm * rNorm - 1.0f) * (radius * 0.34f);
        height += bowl;
      } else {
        const float t = (rNorm - 1.0f) / 0.38f;
        const float rim = (1.0f - t) * (1.0f - t) * (radius * 0.12f);
        height += rim;
      }
    }
  }

  return height;
}

inline void map_cdlod_vertex(
    float wx,
    float wz,
    float h,
    float planetRadius,
    float& outX,
    float& outY,
    float& outZ) noexcept {
  if (planetRadius > 0.0f) {
    const float invLen = 1.0f / fast_sqrt(wx * wx + wz * wz + planetRadius * planetRadius);
    const float r = planetRadius + h;
    outX = (wx * invLen) * r;
    outY = (planetRadius * invLen) * r - planetRadius;
    outZ = (wz * invLen) * r;
  } else {
    outX = wx;
    outY = h;
    outZ = wz;
  }
}

inline float wrap_range(float v, float lo, float hi, float span) noexcept {
  if (v > hi) {
    return v - span;
  }
  if (v < lo) {
    return v + span;
  }
  return v;
}

}  // namespace

extern "C" {

uint32_t get_heap_base() noexcept {
  const uintptr_t base = reinterpret_cast<uintptr_t>(&__heap_base);
  return align_up(static_cast<uint32_t>(base), kArenaAlign);
}

void reset_arena() noexcept {
  g_arena_cursor = get_heap_base();
}

uint32_t alloc_bytes(uint32_t size) noexcept {
  if (size > 0xFFFF0000u) {
    return 0u;
  }
  if (g_arena_cursor == 0u) {
    g_arena_cursor = get_heap_base();
  }
  const uint32_t alignedSize = align_up(size == 0u ? kArenaAlign : size, kArenaAlign);
  const uint32_t ptr = g_arena_cursor;
  const uint32_t nextCursor = ptr + alignedSize;
  if (nextCursor < ptr) {
    return 0u;
  }

  const uint32_t currentBytes = static_cast<uint32_t>(__builtin_wasm_memory_size(0)) * kPageSizeBytes;
  if (nextCursor > currentBytes) {
    const uint32_t deficit = nextCursor - currentBytes;
    const uint32_t pagesNeeded = (deficit + kPageSizeBytes - 1u) / kPageSizeBytes;
    const size_t prevPages = __builtin_wasm_memory_grow(0, pagesNeeded);
    if (prevPages == static_cast<size_t>(-1)) {
      return 0u;
    }
  }

  g_arena_cursor = nextCursor;
  return ptr;
}

float erode_heightfield(
    float* __restrict__ heights,
    float* __restrict__ waterFlow,
    int32_t width,
    int32_t height,
    int32_t droplets,
    uint32_t seed) noexcept {
  if (!heights || !waterFlow || width < 3 || height < 3 || droplets <= 0) {
    return 0.0f;
  }

  const int32_t totalCells = width * height;
  for (int32_t i = 0; i < totalCells; ++i) {
    waterFlow[i] = 0.0f;
  }

  constexpr float kInertia = 0.08f;
  constexpr float kOneMinusInertia = 1.0f - kInertia;
  constexpr float kSedimentCapacityFactor = 4.0f;
  constexpr float kMinSedimentCapacity = 0.01f;
  constexpr float kErodeSpeed = 0.30f;
  constexpr float kDepositSpeed = 0.30f;
  constexpr float kEvaporateKeep = 1.0f - 0.02f;
  constexpr float kGravity = 4.0f;
  constexpr int32_t kMaxLifetime = 48;

  const float maxSpawnX = static_cast<float>(width - 3);
  const float maxSpawnY = static_cast<float>(height - 3);
  const float maxPosX = static_cast<float>(width - 1);
  const float maxPosY = static_cast<float>(height - 1);

  uint32_t rng = seed != 0u ? seed : 0x9E3779B9u;
  float totalEroded = 0.0f;

  for (int32_t d = 0; d < droplets; ++d) {
    float posX = 1.0f + rand01(rng) * maxSpawnX;
    float posY = 1.0f + rand01(rng) * maxSpawnY;
    float dirX = 0.0f;
    float dirY = 0.0f;
    float speed = 1.0f;
    float water = 1.0f;
    float sediment = 0.0f;

    for (int32_t step = 0; step < kMaxLifetime; ++step) {
      // posX and posY are strictly in [0, width-1) x [0, height-1), so truncation equals floor.
      const int32_t nodeX = static_cast<int32_t>(posX);
      const int32_t nodeY = static_cast<int32_t>(posY);
      const float cellX = posX - static_cast<float>(nodeX);
      const float cellY = posY - static_cast<float>(nodeY);
      const float oneMinusX = 1.0f - cellX;
      const float oneMinusY = 1.0f - cellY;
      const int32_t idx = nodeY * width + nodeX;

      const float hNW = heights[idx];
      const float hNE = heights[idx + 1];
      const float hSW = heights[idx + width];
      const float hSE = heights[idx + width + 1];

      const float gradX = (hNE - hNW) * oneMinusY + (hSE - hSW) * cellY;
      const float gradY = (hSW - hNW) * oneMinusX + (hSE - hNE) * cellX;

      const float wNW = oneMinusX * oneMinusY;
      const float wNE = cellX * oneMinusY;
      const float wSW = oneMinusX * cellY;
      const float wSE = cellX * cellY;

      const float hOld = hNW * wNW + hNE * wNE + hSW * wSW + hSE * wSE;
      if (!(hOld == hOld) || !(gradX == gradX) || !(gradY == gradY)) {
        break;
      }

      dirX = dirX * kInertia - gradX * kOneMinusInertia;
      dirY = dirY * kInertia - gradY * kOneMinusInertia;
      const float lenSq = dirX * dirX + dirY * dirY;
      if (!(lenSq == lenSq)) {
        break;
      }
      if (lenSq < 1e-12f) {
        const float angle = rand01(rng) * kTwoPi;
        dirX = fast_cos(angle);
        dirY = fast_sin(angle);
      } else {
        const float invLen = 1.0f / __builtin_sqrtf(lenSq);
        dirX *= invLen;
        dirY *= invLen;
      }

      const float newPosX = posX + dirX;
      const float newPosY = posY + dirY;
      // Inverted comparison safely catches NaN coordinates before integer truncation.
      if (!(newPosX >= 0.0f && newPosX < maxPosX && newPosY >= 0.0f && newPosY < maxPosY)) {
        break;
      }

      const int32_t newNodeX = static_cast<int32_t>(newPosX);
      const int32_t newNodeY = static_cast<int32_t>(newPosY);
      const float nCellX = newPosX - static_cast<float>(newNodeX);
      const float nCellY = newPosY - static_cast<float>(newNodeY);
      const float nOneMinusX = 1.0f - nCellX;
      const float nOneMinusY = 1.0f - nCellY;
      const int32_t nIdx = newNodeY * width + newNodeX;

      const float hNew =
          heights[nIdx] * (nOneMinusX * nOneMinusY) +
          heights[nIdx + 1] * (nCellX * nOneMinusY) +
          heights[nIdx + width] * (nOneMinusX * nCellY) +
          heights[nIdx + width + 1] * (nCellX * nCellY);

      const float deltaH = hNew - hOld;
      if (!(deltaH == deltaH)) {
        break;
      }
      const float capacity = fast_max(-deltaH * speed * water * kSedimentCapacityFactor, kMinSedimentCapacity);

      waterFlow[idx] += water * wNW;
      waterFlow[idx + 1] += water * wNE;
      waterFlow[idx + width] += water * wSW;
      waterFlow[idx + width + 1] += water * wSE;

      if (sediment > capacity || deltaH > 0.0f) {
        const float deposit = deltaH > 0.0f
            ? fast_min(deltaH, sediment)
            : (sediment - capacity) * kDepositSpeed;
        sediment -= deposit;
        heights[idx] = hNW + deposit * wNW;
        heights[idx + 1] = hNE + deposit * wNE;
        heights[idx + width] = hSW + deposit * wSW;
        heights[idx + width + 1] = hSE + deposit * wSE;
      } else {
        const float erode = fast_min((capacity - sediment) * kErodeSpeed, -deltaH);
        heights[idx] = hNW - erode * wNW;
        heights[idx + 1] = hNE - erode * wNE;
        heights[idx + width] = hSW - erode * wSW;
        heights[idx + width + 1] = hSE - erode * wSE;
        sediment += erode;
        totalEroded += erode;
      }

      // Downhill (deltaH < 0) accelerates the droplet under gravity; uphill decelerates.
      const float speedSq = speed * speed + (-deltaH) * kGravity;
      speed = speedSq > 0.01f ? __builtin_sqrtf(speedSq) : 0.1f;
      water *= kEvaporateKeep;
      posX = newPosX;
      posY = newPosY;
      if (water < 0.01f) {
        break;
      }
    }
  }

  return totalEroded;
}

void generate_cdlod_patch(
    float* __restrict__ outPositions,
    float* __restrict__ outNormals,
    int32_t gridN,
    float originX,
    float originZ,
    float patchSize,
    float planetRadius,
    uint32_t seed) noexcept {
  if (!outPositions || !outNormals || gridN < 1 || patchSize <= 0.0f) {
    return;
  }

  const int32_t vertsPerSide = gridN + 1;
  const float cellStep = patchSize / static_cast<float>(gridN);

  // Pass 1: evaluate positions for all (gridN + 1) x (gridN + 1) patch vertices.
  for (int32_t iz = 0; iz < vertsPerSide; ++iz) {
    const float wz = originZ + static_cast<float>(iz) * cellStep;
    const int32_t rowOffset = iz * vertsPerSide;
    for (int32_t ix = 0; ix < vertsPerSide; ++ix) {
      const float wx = originX + static_cast<float>(ix) * cellStep;
      const float h = sample_cdlod_height(wx, wz, seed);
      const int32_t vIdx = (rowOffset + ix) * 3;
      map_cdlod_vertex(
          wx,
          wz,
          h,
          planetRadius,
          outPositions[vIdx],
          outPositions[vIdx + 1],
          outPositions[vIdx + 2]);
    }
  }

  // Pass 2: compute exact central-difference unit normals (using cached interior neighbors
  // and analytic border samples so adjacent CDLOD patches stitch seamlessly).
  for (int32_t iz = 0; iz < vertsPerSide; ++iz) {
    const float wz = originZ + static_cast<float>(iz) * cellStep;
    const int32_t rowOffset = iz * vertsPerSide;
    for (int32_t ix = 0; ix < vertsPerSide; ++ix) {
      const float wx = originX + static_cast<float>(ix) * cellStep;

      float lx, ly, lz, rx, ry, rz;
      if (ix > 0) {
        const int32_t lIdx = (rowOffset + ix - 1) * 3;
        lx = outPositions[lIdx];
        ly = outPositions[lIdx + 1];
        lz = outPositions[lIdx + 2];
      } else {
        const float hL = sample_cdlod_height(wx - cellStep, wz, seed);
        map_cdlod_vertex(wx - cellStep, wz, hL, planetRadius, lx, ly, lz);
      }

      if (ix < gridN) {
        const int32_t rIdx = (rowOffset + ix + 1) * 3;
        rx = outPositions[rIdx];
        ry = outPositions[rIdx + 1];
        rz = outPositions[rIdx + 2];
      } else {
        const float hR = sample_cdlod_height(wx + cellStep, wz, seed);
        map_cdlod_vertex(wx + cellStep, wz, hR, planetRadius, rx, ry, rz);
      }

      float dx, dy, dz, ux, uy, uz;
      if (iz > 0) {
        const int32_t dIdx = ((iz - 1) * vertsPerSide + ix) * 3;
        dx = outPositions[dIdx];
        dy = outPositions[dIdx + 1];
        dz = outPositions[dIdx + 2];
      } else {
        const float hD = sample_cdlod_height(wx, wz - cellStep, seed);
        map_cdlod_vertex(wx, wz - cellStep, hD, planetRadius, dx, dy, dz);
      }

      if (iz < gridN) {
        const int32_t uIdx = ((iz + 1) * vertsPerSide + ix) * 3;
        ux = outPositions[uIdx];
        uy = outPositions[uIdx + 1];
        uz = outPositions[uIdx + 2];
      } else {
        const float hU = sample_cdlod_height(wx, wz + cellStep, seed);
        map_cdlod_vertex(wx, wz + cellStep, hU, planetRadius, ux, uy, uz);
      }

      const float txX = rx - lx;
      const float txY = ry - ly;
      const float txZ = rz - lz;

      const float tzX = ux - dx;
      const float tzY = uy - dy;
      const float tzZ = uz - dz;

      // Cross(tz, tx) points outward (+Y for flat terrain).
      const float nx = tzY * txZ - tzZ * txY;
      const float ny = tzZ * txX - tzX * txZ;
      const float nz = tzX * txY - tzY * txX;
      const float invLen = 1.0f / fast_sqrt(nx * nx + ny * ny + nz * nz + 1e-12f);

      const int32_t vIdx = (rowOffset + ix) * 3;
      outNormals[vIdx] = nx * invLen;
      outNormals[vIdx + 1] = ny * invLen;
      outNormals[vIdx + 2] = nz * invLen;
    }
  }
}

void compute_sdf_field(
    float* __restrict__ outSdf,
    int32_t width,
    int32_t height,
    float minX,
    float minZ,
    float cellSize,
    const float* __restrict__ obsX,
    const float* __restrict__ obsZ,
    const float* __restrict__ obsR,
    int32_t obsCount) noexcept {
  if (!outSdf || width <= 0 || height <= 0) {
    return;
  }

  const int32_t total = width * height;
  if (obsCount <= 0 || !obsX || !obsZ || !obsR) {
    for (int32_t i = 0; i < total; ++i) {
      outSdf[i] = 1e6f;
    }
    return;
  }

  const f32x4 laneOffsets0 = f32x4{0.5f, 1.5f, 2.5f, 3.5f} * splat_f32x4(cellSize);
  const f32x4 laneOffsets1 = f32x4{4.5f, 5.5f, 6.5f, 7.5f} * splat_f32x4(cellSize);
  const f32x4 initDist = splat_f32x4(1e9f);

  for (int32_t iz = 0; iz < height; ++iz) {
    const float wz = minZ + (static_cast<float>(iz) + 0.5f) * cellSize;
    const int32_t row = iz * width;

    int32_t ix = 0;
    for (; ix + 7 < width; ix += 8) {
      const f32x4 base = splat_f32x4(minX + static_cast<float>(ix) * cellSize);
      const f32x4 vx0 = base + laneOffsets0;
      const f32x4 vx1 = base + laneOffsets1;
      f32x4 minDist0 = initDist;
      f32x4 minDist1 = initDist;

      for (int32_t k = 0; k < obsCount; ++k) {
        const float dz = wz - obsZ[k];
        const f32x4 dzSq = splat_f32x4(dz * dz);
        const f32x4 ox = splat_f32x4(obsX[k]);
        const f32x4 orad = splat_f32x4(obsR[k]);

        const f32x4 dx0 = vx0 - ox;
        const f32x4 dx1 = vx1 - ox;
        const f32x4 d0 = __builtin_wasm_sqrt_f32x4(dx0 * dx0 + dzSq) - orad;
        const f32x4 d1 = __builtin_wasm_sqrt_f32x4(dx1 * dx1 + dzSq) - orad;
        minDist0 = __builtin_wasm_pmin_f32x4(minDist0, d0);
        minDist1 = __builtin_wasm_pmin_f32x4(minDist1, d1);
      }

      outSdf[row + ix] = minDist0[0];
      outSdf[row + ix + 1] = minDist0[1];
      outSdf[row + ix + 2] = minDist0[2];
      outSdf[row + ix + 3] = minDist0[3];
      outSdf[row + ix + 4] = minDist1[0];
      outSdf[row + ix + 5] = minDist1[1];
      outSdf[row + ix + 6] = minDist1[2];
      outSdf[row + ix + 7] = minDist1[3];
    }

    for (; ix + 3 < width; ix += 4) {
      const f32x4 vx = splat_f32x4(minX + static_cast<float>(ix) * cellSize) + laneOffsets0;
      f32x4 minDist = initDist;

      for (int32_t k = 0; k < obsCount; ++k) {
        const float dz = wz - obsZ[k];
        const f32x4 dzSq = splat_f32x4(dz * dz);
        const f32x4 dx = vx - splat_f32x4(obsX[k]);
        const f32x4 dist = __builtin_wasm_sqrt_f32x4(dx * dx + dzSq) - splat_f32x4(obsR[k]);
        minDist = __builtin_wasm_pmin_f32x4(minDist, dist);
      }

      outSdf[row + ix] = minDist[0];
      outSdf[row + ix + 1] = minDist[1];
      outSdf[row + ix + 2] = minDist[2];
      outSdf[row + ix + 3] = minDist[3];
    }

    for (; ix < width; ++ix) {
      const float wx = minX + (static_cast<float>(ix) + 0.5f) * cellSize;
      float minDist = 1e9f;
      for (int32_t k = 0; k < obsCount; ++k) {
        const float dx = wx - obsX[k];
        const float dz = wz - obsZ[k];
        const float dist = fast_sqrt(dx * dx + dz * dz) - obsR[k];
        if (dist < minDist) {
          minDist = dist;
        }
      }
      outSdf[row + ix] = minDist;
    }
  }
}

void step_wind_curl_particles(
    float* __restrict__ posXYZ,
    float* __restrict__ velXYZ,
    int32_t count,
    float dt,
    float time,
    float windX,
    float windZ) noexcept {
  if (!posXYZ || !velXYZ || count <= 0 || !(dt > 0.0f) || !(time == time)) {
    return;
  }

  constexpr float kFreq = 0.045f;
  constexpr float kCurlStrength = 85.0f;
  constexpr float kHalfSpanXZ = 120.0f;
  constexpr float kSpanXZ = 240.0f;
  constexpr float kMinY = 0.5f;
  constexpr float kMaxY = 48.5f;
  constexpr float kSpanY = 48.0f;

  const float t = time * 0.75f;
  const float drag = clampf(dt * 2.8f, 0.0f, 1.0f);

  const f32x4 vFreq = splat_f32x4(kFreq);
  const f32x4 vStrength = splat_f32x4(kCurlStrength);
  const f32x4 vStrengthY = splat_f32x4(kCurlStrength * 0.55f);
  const f32x4 vWindX = splat_f32x4(windX);
  const f32x4 vWindZ = splat_f32x4(windZ);
  const f32x4 vDrag = splat_f32x4(drag);
  const f32x4 vDt = splat_f32x4(dt);

  const f32x4 vT = splat_f32x4(t);
  const f32x4 vT04 = splat_f32x4(t * 0.4f);
  const f32x4 vT05 = splat_f32x4(t * 0.5f);
  const f32x4 vT06 = splat_f32x4(t * 0.6f);
  const f32x4 vT07 = splat_f32x4(t * 0.7f);
  const f32x4 vT08 = splat_f32x4(t * 0.8f);

  int32_t i = 0;
  for (; i + 3 < count; i += 4) {
    const int32_t b0 = i * 3;
    const int32_t b1 = b0 + 3;
    const int32_t b2 = b0 + 6;
    const int32_t b3 = b0 + 9;

    f32x4 x = f32x4{posXYZ[b0], posXYZ[b1], posXYZ[b2], posXYZ[b3]};
    f32x4 y = f32x4{posXYZ[b0 + 1], posXYZ[b1 + 1], posXYZ[b2 + 1], posXYZ[b3 + 1]};
    f32x4 z = f32x4{posXYZ[b0 + 2], posXYZ[b1 + 2], posXYZ[b2 + 2], posXYZ[b3 + 2]};

    f32x4 vx = f32x4{velXYZ[b0], velXYZ[b1], velXYZ[b2], velXYZ[b3]};
    f32x4 vy = f32x4{velXYZ[b0 + 1], velXYZ[b1 + 1], velXYZ[b2 + 1], velXYZ[b3 + 1]};
    f32x4 vz = f32x4{velXYZ[b0 + 2], velXYZ[b1 + 2], velXYZ[b2 + 2], velXYZ[b3 + 2]};

    const f32x4 px = x * vFreq;
    const f32x4 py = y * vFreq;
    const f32x4 pz = z * vFreq;

    const f32x4 a1 = px * splat_f32x4(1.17f) - vT05;
    const f32x4 a2 = py * splat_f32x4(0.97f) + vT07;
    const f32x4 b1v = pz * splat_f32x4(0.91f) + vT08;
    const f32x4 b2v = px * splat_f32x4(1.07f) + vT04;
    const f32x4 c1 = py + vT;
    const f32x4 c2 = pz * splat_f32x4(1.13f) - vT06;

    const f32x4 sinA1 = fast_sin_x4(a1);
    const f32x4 cosA1 = fast_cos_x4(a1);
    const f32x4 sinA2 = fast_sin_x4(a2);
    const f32x4 cosA2 = fast_cos_x4(a2);

    const f32x4 sinB1 = fast_sin_x4(b1v);
    const f32x4 cosB1 = fast_cos_x4(b1v);
    const f32x4 sinB2 = fast_sin_x4(b2v);
    const f32x4 cosB2 = fast_cos_x4(b2v);

    const f32x4 sinC1 = fast_sin_x4(c1);
    const f32x4 cosC1 = fast_cos_x4(c1);
    const f32x4 sinC2 = fast_sin_x4(c2);
    const f32x4 cosC2 = fast_cos_x4(c2);

    // Analytic divergence-free curl of the 3D trigonometric vector potential.
    const f32x4 dPsiZ_dy = splat_f32x4(-0.97f * kFreq) * sinA1 * sinA2;
    const f32x4 dPsiY_dz = splat_f32x4(0.91f * kFreq) * cosB1 * cosB2;
    const f32x4 dPsiX_dz = splat_f32x4(-1.13f * kFreq) * sinC1 * sinC2;
    const f32x4 dPsiZ_dx = splat_f32x4(1.17f * kFreq) * cosA1 * cosA2;
    const f32x4 dPsiY_dx = splat_f32x4(-1.07f * kFreq) * sinB1 * sinB2;
    const f32x4 dPsiX_dy = splat_f32x4(1.00f * kFreq) * cosC1 * cosC2;

    const f32x4 targetVx = vWindX + (dPsiZ_dy - dPsiY_dz) * vStrength;
    const f32x4 targetVy = (dPsiX_dz - dPsiZ_dx) * vStrengthY;
    const f32x4 targetVz = vWindZ + (dPsiY_dx - dPsiX_dy) * vStrength;

    vx = vx + (targetVx - vx) * vDrag;
    vy = vy + (targetVy - vy) * vDrag;
    vz = vz + (targetVz - vz) * vDrag;

    x = x + vx * vDt;
    y = y + vy * vDt;
    z = z + vz * vDt;

    for (int32_t lane = 0; lane < 4; ++lane) {
      const int32_t base = (i + lane) * 3;
      posXYZ[base] = wrap_range(x[lane], -kHalfSpanXZ, kHalfSpanXZ, kSpanXZ);
      posXYZ[base + 1] = wrap_range(y[lane], kMinY, kMaxY, kSpanY);
      posXYZ[base + 2] = wrap_range(z[lane], -kHalfSpanXZ, kHalfSpanXZ, kSpanXZ);

      velXYZ[base] = vx[lane];
      velXYZ[base + 1] = vy[lane];
      velXYZ[base + 2] = vz[lane];
    }
  }

  for (; i < count; ++i) {
    const int32_t base = i * 3;
    float x = posXYZ[base];
    float y = posXYZ[base + 1];
    float z = posXYZ[base + 2];

    float vx = velXYZ[base];
    float vy = velXYZ[base + 1];
    float vz = velXYZ[base + 2];

    const float px = x * kFreq;
    const float py = y * kFreq;
    const float pz = z * kFreq;

    const float a1 = px * 1.17f - t * 0.5f;
    const float a2 = py * 0.97f + t * 0.7f;
    const float b1v = pz * 0.91f + t * 0.8f;
    const float b2v = px * 1.07f + t * 0.4f;
    const float c1 = py + t;
    const float c2 = pz * 1.13f - t * 0.6f;

    const float dPsiZ_dy = -0.97f * kFreq * fast_sin(a1) * fast_sin(a2);
    const float dPsiY_dz = 0.91f * kFreq * fast_cos(b1v) * fast_cos(b2v);
    const float dPsiX_dz = -1.13f * kFreq * fast_sin(c1) * fast_sin(c2);
    const float dPsiZ_dx = 1.17f * kFreq * fast_cos(a1) * fast_cos(a2);
    const float dPsiY_dx = -1.07f * kFreq * fast_sin(b1v) * fast_sin(b2v);
    const float dPsiX_dy = 1.00f * kFreq * fast_cos(c1) * fast_cos(c2);

    const float targetVx = windX + (dPsiZ_dy - dPsiY_dz) * kCurlStrength;
    const float targetVy = (dPsiX_dz - dPsiZ_dx) * (kCurlStrength * 0.55f);
    const float targetVz = windZ + (dPsiY_dx - dPsiX_dy) * kCurlStrength;

    vx += (targetVx - vx) * drag;
    vy += (targetVy - vy) * drag;
    vz += (targetVz - vz) * drag;

    x = wrap_range(x + vx * dt, -kHalfSpanXZ, kHalfSpanXZ, kSpanXZ);
    y = wrap_range(y + vy * dt, kMinY, kMaxY, kSpanY);
    z = wrap_range(z + vz * dt, -kHalfSpanXZ, kHalfSpanXZ, kSpanXZ);

    posXYZ[base] = x;
    posXYZ[base + 1] = y;
    posXYZ[base + 2] = z;

    velXYZ[base] = vx;
    velXYZ[base + 1] = vy;
    velXYZ[base + 2] = vz;
  }
}

}  // extern "C"
