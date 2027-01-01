# Planet-Core MVP Merge Spec

## 1. Objective

Merge the reusable single-player planetary engine core from `Eray114514/Deep-Space` directly into `last-light-space` under `frontend/planet-core/` — without referencing an external checkout and without importing orbital ports or non-commercial music assets.

## 2. Included Scope (What We Merge)

- **Procedural universe and seeds**: `src/galaxy.js`, `src/galaxy-layout.js`, `src/astronomy.js`, `src/eclipse.js`, `src/world-config.js`, `worlds/`.
- **Planets, terrain, biomes, and ocean**: quadtree terrain, landform generators (`src/landform/`), procedural vegetation (`src/vegetation/`), surface props/life/explorer, ocean and underwater systems.
- **High-scale LAST LIGHT planets (`余晖星系`)**: generated deterministically via Python (`scripts/generate-last-light-catalog.py`) from canonical identities in `frontend/space-escape/shared/celestial.ts` into `worlds/last-light-planets.json` and `src/last-light/planets-catalog.js`, placing full-scale WebGPU worlds in home system `0,0,0` — Ringed `开普勒-07` (`2,500 km` rendered radius), `水星 · 卡洛里斯` (`1,050 km`), `绿意新星` (`2,800 km`), `盐原星` (`740 km`), `霜晶星` (`700 km`), `火星` (`640 km`), `金星` (`920 km`), and Ringed `土星` (`54,000 km`).
- **Original Leonxlnx-taste UI with GSAP (`vendor/gsap/`)**: replaces upstream `#loading`, `#hero-splash`, `#hero-overlay`, and `#pause-wrist-note` with `src/last-light/last-light-ui.js` and `src/last-light/last-light-ui.css` — an asymmetric Swiss-editorial left rail over live Ringed Kepler-07, hairline world selector with live rendered radii, `PEREGRINE-07` / `VANGUARD-IX` fleet toggle, `回声盆地联机` co-op bridge jump, `gsap.timeline()` + `gsap.matchMedia()` motion, and non-endorsement upstream attribution.
- **Lighting, atmosphere, clouds, and WebGPU/WGSL pipeline**: `src/webgpu/`, `src/atmosphere-*.js`, `src/cloud/`, `src/weather/`, post-processing (FSR/SMAA/bloom/exposure).
- **PBR textures and reflections**:
  - 35 MB of local CC0 1K KTX2 PBR textures (`assets/surfaces/`: albedo `_diff`, OpenGL normal `_nor_gl`, ORM/roughness `_arm`/`_rough`, plus 14 near and 4 aerial ground scan layers under `assets/surfaces/scan/`, bark/leaf/shingle PBR sets) with zero hotlinks to external upstream CDNs (`dp-assets.eray.top` removed).
  - Physically calibrated material profiles (`src/pbr-materials.js`: `bareAlloy`, `glass`, `paintedDielectric`, `ceramic`, `naturalRough`) driven by dynamic HalfFloat PMREM cubemap reflection probes (`src/scene-radiance.js`, `assets/halcyon/probe-*.hdr`) for ship hull, canopy glass, ocean, and wet surface reflections.
- **Camera-relative flight, landing, and streaming architecture**: `src/main.js`, `src/controls.js`, `src/autopilot.js`, `src/transit.js`, `src/frame-work-budget.js`, `src/adaptive-quality.js`, `src/destination-preparation.js`.
- **Audio architecture and original LAST LIGHT audio**: `src/music.js`, `src/radio.js`, `src/audio/`, 5 original LAST LIGHT `.opus` tracks (~1 MB total) plus 2.8 MB interactive SFX (`assets/audio/sfx/`).
- **Own LAST LIGHT Fleet (replaces upstream HALCYON VII)**:
  - Upstream `assets/halcyon/` (54 MB), `assets/props/halcyon/` (5 MB), and `assets/virtual-geometry/` (1.7 MB) are completely removed.
  - `frontend/planet-core/src/halcyon/ship/model.js` loads LAST LIGHT's own authored spacecraft directly from `/shared-assets/` (`frontend/space-escape/public/assets/`): **PEREGRINE-07** (`models/fighter/scene.gltf`, default) and **VANGUARD-IX** (`models/intergalactic/scene.gltf`), with LYGIA-calibrated PBR metallic/roughness/normal/emissive maps (`src/last-light/pbr-reflection-boost.js`), synthetic PMREM probes, and twin drive exhaust plumes.
- **Two-Project Dynamic Bridge (`space-escape` <-> `planet-core`)**:
  - Shared bridge state (`lastlight.bridge.v1` in `localStorage` + URL handoff) via `frontend/planet-core/src/last-light/project-bridge.js` and `frontend/space-escape/src/project-bridge.ts` synchronizes active fleet ship (`light_fighter` / `intergalactic`) and cosmos seed across both runtimes.
  - Unified launcher `npm run dev` (`scripts/unified-dev.mjs`) boots both `space-escape` (`:5180`) and `planet-core` (`:8000`) concurrently with in-game jump buttons on both title/pause menus.
- **18-Library Integration Modules (`frontend/planet-core/src/last-light/`)**:
  - Active in `planet-core`: Three.js (`0.188.0` WebGPU), native WGSL post-processing (FSR/SMAA/Bloom/Exposure), LYGIA-calibrated PBR Fresnel/reflections (`pbr-reflection-boost.js`), procedural terrains (`src/landform/`), procedural trees/flora (`src/vegetation/`), WGSL ocean/cloud/weather fluid fields (`src/cloud/`, `src/webgpu/`), deterministic WaveFunctionCollapse outpost solver (`wfc-outpost.js`), ZzFX procedural SFX (`zzfx.js`), smooth camera/eased UI transition motion (`ui-motion.js` + `OrbitControls`).
  - Active in `space-escape`: Three.js (`0.185.1` WebGL), `EffectComposer` post-processing, Rapier (`@dimforge/rapier3d-compat`), GSAP.
  - Excluded competing engines: Babylon.js, PlayCanvas, LittleJS, Q1K3 (never mix competing engines into Three.js).
  - Phase 2 optional hooks: Spark (3DGS), 00GameDevs VFX, nipplejs.

## 3. Explicit Exclusions (What We Do NOT Merge)

- **Zero upstream title UI, wrist hologram map, or rover**:
  - Suppress `#loading`, `#hero-splash`, `#hero-overlay`, and `#pause-wrist-note`; replace with original GSAP-powered `#ll-boot` and `#ll-title`.
  - Disable wrist hologram map (`Tab` no longer raises wrist hologram; `M` opens the star map directly on foot and in space; `N` opens Ship Radio directly; pause menu keeps map/album/radio/photo accessible on foot).
  - Delete `assets/rover/` (13 MB) and disable `motorPool` / `Y 呼叫全地形车` prompts.
- **Zero author spacecraft (`HALCYON VII`)**:
  - Exclude `assets/halcyon/` (54 MB), `assets/props/halcyon/` (5 MB), and `assets/virtual-geometry/` (1.7 MB); load LAST LIGHT's own `PEREGRINE-07` and `VANGUARD-IX` models directly via `/shared-assets/`.
- **Zero orbital ports**:
  - Exclude `assets/station/` (246 MB) and `assets/zhenhai/` (257 MB).
  - Disable port registration (`PORTS = []`, `OPENING_SITE = null`, `stationOpening = false`) so the game opens directly in home-planet orbit and transitions via orbital pull-back into free flight and seamless planetary landing.
- **Zero upstream non-commercial music**:
  - Exclude `assets/audio/*.mp3` and `assets/audio/radio/*.mp3` (325 MB).
- **Zero 1.8 GB upstream git history or offline cinema tooling**:
  - Merge only runtime code, minimal verification tools (`server.js`, `brand.mjs`, `i18ncheck.js`, `musictest.js`, `radiotest.js`, `browser.js`, `test-renderer.js`, `orbit-playtest.js`), and port-free runtime assets.

## 4. Ecosystem Reuse Matrix (Avoid Reinventing Wheels)

| Category | Evaluated Library | Decision for LAST LIGHT | Rationale |
| --- | --- | --- | --- |
| Core 3D Engine | Three.js | Active (merged `0.188.0` WebGPU) | Self-contained in `frontend/planet-core/vendor/` |
| Competing Engines | Babylon.js, PlayCanvas, LittleJS, Q1K3 | Skip | Do not mix competing 3D/2D engines |
| Postprocessing & Shaders | pmndrs/postprocessing, LYGIA, WebGL Fluid | Covered by native WGSL pipeline | `frontend/planet-core/src/webgpu/` already provides native WebGPU FSR, SMAA, bloom, atmosphere, clouds, and ocean; WebGL-only postprocessing cannot attach to WebGPU |
| Procedural World & Flora | EZ-Tree, Procedural Terrains | Covered by merged planet-core | `src/vegetation/` (102 files) and `src/landform/` (43 files) already stream seeded trees, grass, rivers, craters, and mountains from orbit to ground |
| Procedural POI / Scans | WaveFunctionCollapse, Spark (3DGS), 00GameDevs VFX | Phase 2 optional | Useful later for procedural outpost layouts, scanned hero landmarks, and custom anomaly VFX |
| Physics & Motion | Rapier, GSAP / Anime.js | Active (`rapier3d-compat` in `space-escape`; `gsap@3.15.0` vendored in `planet-core/vendor/gsap/`) | GSAP drives original Leonxlnx-taste UI timelines with `prefers-reduced-motion` support |
| Camera / Micro-SFX / Mobile | Camera Controls, ZzFX, nipplejs | Defer / Skip | `OrbitControls` and 2.8 MB SFX already work; desktop WebGPU only (no mobile touch joystick) |

## 5. Module Ownership and Boundaries

- `frontend/planet-core/`: owns the merged WebGPU single-player planetary engine, self-contained `vendor/`, port-free `assets/`, `LICENSE`, and `THIRD_PARTY_NOTICES.md`.
- `frontend/space-escape/`: remains completely untouched; existing `space:check`, `space:test`, and `space:build` behavior must not regress.
- Root `package.json` and `scripts/`: adds `dev`, `planet:dev`, `planet:check`, `planet:e2e`, and `verify:all` (`scripts/verify-all.sh` + `scripts/generate-last-light-catalog.py`).
- Legal attribution: preserves visible attribution to `"Deep Space" / Eray114514` (`https://github.com/Eray114514/Deep-Space`, MIT License with Additional Attribution Requirement, non-endorsement) in UI, `README.md`, `frontend/planet-core/LICENSE`, and `frontend/planet-core/THIRD_PARTY_NOTICES.md`.
- Quality rules: zero emoji in UI, code, and docs; no placeholder primitive-art replacements.

## 6. Verifiable Acceptance Criteria

1. **Exclusion audit**: Zero files matching `assets/station/**`, `assets/zhenhai/**`, `assets/rover/**`, `assets/halcyon/**`, `assets/props/halcyon/**`, `assets/audio/*.mp3`, or `assets/audio/radio/**` exist in `frontend/planet-core/` or the git index.
2. **Existing repo guardrails**: `python3 scripts/generate-last-light-catalog.py --check`, `npm run space:check`, `tsc --noEmit`, and `npm run space:test` pass on branch `feat/planet-core-merge`.
3. **Planet-core contract checks**: `npm run planet:check` passes (`generate-last-light-catalog.py --check`, `brand.mjs --check`, `i18ncheck.js`, `musictest.js`, `radiotest.js`).
4. **Hardware WebGPU E2E (`npm run planet:e2e` / `npm run verify:all`, balanced quality with PBR + reflections + clouds + post-processing)**:
   - Boots `frontend/planet-core` on WebGPU with 0 console/page errors, 0 HTTP 404 responses, 0 rover/Halcyon asset requests, and 0 external requests to `dp-assets.eray.top`.
   - Displays original `#ll-title` (`LAST LIGHT`) over live Ringed `开普勒-07` in `余晖星系` with all 7 high-scale LAST LIGHT planets, live rendered radii, `PEREGRINE-07` fleet badge, hidden upstream `#hero-splash`/`#hero-overlay`, `ports.length === 0`, `homePort === null`, and visible `Engine base: Deep Space / Eray114514` attribution link.
   - Clicking `#ll-launch-btn` completes orbital pull-back into `state === 'space'` (never entering `hangar`).
   - Opens Ship Radio (`KeyN`), plays `ll-orbit`, switches to `ll-planet-awake`, and closes via `Escape` with 0 ID3 Range fetches and 0 runtime errors.
   - Seamlessly lands on `开普勒-07` (`NMS.land(0, 0, 'meadow')`) into `state === 'walk'` with active terrain chunks, verifies local KTX2 PBR textures (`surfaceMaterials.ready === 6`), live PMREM reflection probes (`sceneRadiance.enabled === true`), `Tab` does not activate wrist hologram (`wrist-up === false`), `NMS.rover === null`, and `#walk-hud` contains zero wrist-map or rover-call prompts.
5. **Visual verification**: Capture and inspect title-over-planet, orbital flight, and planetary surface screenshots.
6. **Independent Red/Blue Review**: Separate-context reviewer verifies the real diff and test evidence with 0 unresolved P0/P1 findings.
