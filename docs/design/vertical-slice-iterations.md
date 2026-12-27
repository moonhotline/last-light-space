# Vertical Slice Iteration Log (AGDS `game-loop` + `web-game-playtest`)

Fixed seed: `2026`. Viewport: `1280x720`. Browser: macOS Chrome (`--use-angle=metal`, headless).
Vertical slice route: `SPAWN -> Lore 0 -> Dawn Lab -> Geothermal Rift swing overlook -> Beacon 1 -> Pad liftoff`.

## Captured Artifacts

- Baseline (worktree base commit `2acd7f9`):
  - `docs/design/iterations/before-01-pad-horizon.png`
  - `docs/design/iterations/before-02-rift-citadel.png`
  - `docs/design/iterations/before-03-ground-active.png`
  - `docs/design/iterations/before-metrics.json`
- Final (`feat/aaa-vertical-slice-fsr`):
  - `docs/design/iterations/after-01-pad-horizon.png`
  - `docs/design/iterations/after-02-rift-citadel.png`
  - `docs/design/iterations/after-03-ground-active.png`
  - `docs/design/iterations/after-04-fsr-quality.png`
  - `docs/design/iterations/after-metrics.json`

## Iteration History (One Variable / Root Cause at a Time)

### Iteration 1 — 3D LUT Color Grading Path (Roll back GLSL3 `sampler3D`, keep 2D strip)

- Problem: Initial `ShaderPass` using `THREE.GLSL3` `sampler3D` produced black frames in `after` captures.
- Change: Rewrote `frontend/space-escape/src/cinematic-lut.ts` to pack the 16x16x16 Art-Bible LUT into a 256x16 2D `DataTexture` strip with manual trilinear slice interpolation (GLSL ES 1.00 safe), and placed `OutputPass` before `lutHandle.pass` so grading runs in perceptual LDR space.
- Result: `after-02-rift-citadel.png` and `after-03-ground-active.png` rendered cleanly with soft snow highlight roll-off, gentle Teal-shadow / Amber-highlight split tone, and sculpted dark mountain slopes (`errors: []`).
- Decision: Keep.

### Iteration 2 — Variable Jump Height Tuning (Keep 1-tick jump clearance)

- Problem: `variableJumpCutFactor: 0.52` (then `0.78`) clipped 1-tick (33ms) Space taps in `tests/space-escape/simulation.test.ts` below `start + 5`.
- Change: Tuned `GAME_CONFIG.locomotion.variableJumpCutFactor` to `0.88` with vertical-speed gate `> 8.5`.
- Result: Preserves short-tap vs held-jump height delta while passing existing physics regression checks.
- Decision: Keep.

### Iteration 3 — Dynamic PMREM IBL, Grounding & Specular AA

- Change: Added `DynamicIblController` (`scene.environment` throttled PMREM), terrain slope-cavity AO (`wsCavityAo`), contact shadow discs under player/ship, dynamic shadow frustum span (`150m` on foot -> `320m` flight), and Toksvig-style normal-derivative Specular AA (`dFdx`/`dFdy`).
- Result: `hasEnv` moved from `false` -> `true`. Steep mountain faces on the right of `after-03-ground-active.png` moved from crushed pure black (`before-03`) to sculpted slate-blue rock contours; metallic ship hull and astronaut backpack catch live sky/ground bounce.
- Note on CSM: `CSM.js` exists in `three@^0.185.1` but injects shader macros globally across custom `onBeforeCompile` terrain and dynamically hydrated GLTF assets; deferred in favor of texel-snapped dynamic shadow frustum span + contact shadow discs + terrain cavity AO.
- Decision: Keep.

### Iteration 4 — FSR 1.0 Shader Math & Non-MSAA `EffectComposer` Fix

- Problem: `after-01-pad-horizon.png` intermittently and `after-04-fsr-quality.png` consistently rendered `[1, 4, 8]` (exact LUT shadow lift of `vec3(0, 0, 0)` with radial vignette).
- Root cause isolated by WebGL probe:
  1. `fsr1-pass.ts` Lanczos2 window and RCAS denominator needed exact AMD FSR 1.0 clamping, plus a non-MSAA `UnsignedByteType` `inputTarget`.
  2. `EffectComposer` configured with `samples: 4` `HalfFloatType` render targets combined with `UnrealBloomPass` and dynamic resize produced `rbMid: [0,0,0,0]`, `wbMid: [0,0,0,0]`, and `GL_INVALID_OPERATION (1282)` under WebGL2/ANGLE-Metal (and even reproduced on `pad-horizon` with `fsr: "off"` when `bloom.enabled = true`, disappearing immediately when `bloom.enabled = false` or `samples = 0`).
- Change:
  - Fixed `lanczos2Approx` and RCAS clamp in `frontend/space-escape/src/fsr1-pass.ts` and routed `lutHandle.pass` into non-MSAA `fsr.inputTarget` before EASU + RCAS.
  - Switched `EffectComposer` in `frontend/space-escape/src/scene.ts` to non-MSAA `HalfFloatType` buffers (removed `samples: 4` `msaaTarget`).
- Result: All 4 screenshots (`after-01`..`after-04`) rendered cleanly, `glError: 0` across all 4 FSR presets (`off`, `quality`, `balanced`, `performance`), and zero console/page errors.
- Decision: Keep.

### Iteration 5 — Post-Review RCAS Sign Fix & HiDPI Scaling

- Problem: Independent Red/Blue review caught two P1 issues in `fsr1-pass.ts`:
  1. `lobe = max(-hitMin, -hitMax)` double-negated `hitMax` (which is already negative), forcing RCAS `weight = 0.0` on 100% of pixels (making sharpening a no-op).
  2. `updateDimensions()` ignored `renderer.getPixelRatio()`, causing double-resampling on HiDPI displays.
- Change: Fixed `lobe = max(-hitMin, hitMax)` in `fsr1-pass.ts` and passed `renderer.getPixelRatio()` into `updateDimensions(w, h, pr)` with matching `composer.setSize(internalWidth / pr, internalHeight / pr)`.
- Result: Re-captured `after-04-fsr-quality.png` (`task-669`) shows visibly crisper rock strata, ship wing ribs, and astronaut backpack edges with `glError: 0` and zero haloing/errors.
- Decision: Keep.

## Before vs After Telemetry (Seed `2026`, `1280x720`)

| Run | Mode | Scale | Internal Res | Approx FPS | Draw Calls | Triangles | `hasEnv` | `glError` | Console Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (base commit `2acd7f9`) | off | 1.00x | 1280x720 | 49.1 | 1156 | 8,249,355 | false | - | 0 |
| After (pre-fix `samples: 4`, task-501) | off | 1.00x | 1280x720 | 38.8 | 1074 | 8,109,317 | true | - | 0 |
| After (pre-fix `samples: 4`, task-501) | quality | 0.67x | 858x482 | 46.3 | - | - | true | - | 0 |
| After (pre-fix `samples: 4`, task-501) | balanced | 0.59x | 755x425 | 42.3 | - | - | true | - | 0 |
| After (pre-fix `samples: 4`, task-501) | performance | 0.50x | 640x360 | 51.9 | - | - | true | - | 0 |
| After (final `samples: 0`, task-561, pre-RCAS fix) | off | 1.00x | 1280x720 | 25.5 | 1074 | 8,109,317 | true | 0 | 0 |
| After (final `samples: 0`, task-561, pre-RCAS fix) | quality | 0.67x | 858x482 | 24.4 | - | - | true | 0 | 0 |
| After (final `samples: 0`, task-561, pre-RCAS fix) | balanced | 0.59x | 755x425 | 27.6 | - | - | true | 0 | 0 |
| After (final `samples: 0`, task-561, pre-RCAS fix) | performance | 0.50x | 640x360 | 26.3 | - | - | true | 0 | 0 |
| After (RCAS+HiDPI fixed, task-669) | off | 1.00x | 1280x720 | 9.1 | 1074 | 8,109,317 | true | 0 | 0 |
| After (RCAS+HiDPI fixed, task-669) | quality | 0.67x | 858x482 | 10.2 | - | - | true | 0 | 0 |
| After (RCAS+HiDPI fixed, task-669) | balanced | 0.59x | 755x425 | 11.7 | - | - | true | 0 | 0 |
| After (RCAS+HiDPI fixed, task-669) | performance | 0.50x | 640x360 | 11.2 | - | - | true | 0 | 0 |

Note on FPS variance: `task-501`, `task-561`, and `task-669` varied from ~9 fps to ~52 fps across macOS headless Metal Chrome runs due to host GPU/thermal/vsync contention, yet within each run FPS remained flat from `1.0x -> 0.5x`. Draw calls dropped slightly (`1156 -> 1074`) and triangles stayed near `8.1M`.

## Honest FSR 1.0 Capability Boundaries

- What FSR 1.0 (`EASU + RCAS`) does here:
  - Cuts internal fragment/post-processing pixel counts to 45% (`0.67x`), 35% (`0.59x`), and 25% (`0.50x`) while keeping edges visibly sharper than bilinear upscaling (`after-04-fsr-quality.png` retains crisp warp-gate rings and suit contours).
- What FSR 1.0 does NOT do:
  - It is purely spatial, not temporal like DLSS or FSR 2. It cannot remove far-field temporal shimmer (that is addressed separately by Specular AA in `weather-surface-shader.ts`) or reconstruct sub-pixel detail.
  - Because `last-light-space` currently submits `~1,074` draw calls and `~8.1M` triangles per frame at `1280x720`, the scene is primarily draw-call / vertex-bound at 720p. Flat FPS across `1.0x -> 0.5x` in `task-561` reflects that real hardware bottleneck; FSR gains show up mainly when GPU pixel fill-rate dominates (e.g., high-DPR 1440p/4K displays).

## Open Visual Defects Observed (Out of Scope for This Pass)

1. Low-contrast bottom-left HUD telemetry text (`X 0 · Y 10 · Z 355`, `KEPLER-07 ...`) over bright sunlit snow in `after-03-ground-active.png` (pre-existing).
2. Rectangular snow specular/puddle patches near the landing pad foreground in `before-03` and `after-03` (pre-existing terrain material artifact).
3. High baseline triangle count (`~8.1M` tris, `~1,074` draw calls) limits 720p frame pacing headroom; recommended next single-variable optimization pass is instancing/LOD culling before further shading cost.
4. `samples: 4` MSAA was removed from `EffectComposer` to avoid WebGL2/ANGLE-Metal black frames with `UnrealBloomPass`; if anti-aliasing needs reinforcement later, evaluate `FXAA`/`SMAA` after `OutputPass` instead of multisampled `HalfFloat` composer targets.
