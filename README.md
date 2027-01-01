# LAST LIGHT / 余晖 — 回声协议

![Beneath the Rings — an unmarked astronaut overlooking an icy alien basin beneath a ringed gas giant](assets/readme/beneath-the-rings.png)

**A signal worth chasing. A world worth exploring.**

[Play the expedition](https://last-light-space.vercel.app) · [Expedition guide](docs/space-escape/echo-design.md) · [Verification](docs/space-escape/echo-verification.md)

A cooperative browser expedition built with TypeScript, Three.js, Rapier, Colyseus and Blender.

**v0.3.0 · Beneath the Rings**: the Echo Protocol expedition now unfolds across a 3.58 km authored basin, five times the prior explorable area. Polar snowfields, red-rock rifts, ice plateaus, distant towers and the ringed giant frame the original cooperative chapter. The PEREGRINE-07 explorer is rebuilt as a 16-bone Blender Armature with articulated runtime motion and three authored animation clips. Up to four players, one pilot and three passengers. Solo uses the same game rules locally.

[Play](https://last-light-space.vercel.app) · [Chapter rules and controls](docs/space-escape/echo-design.md) · [Verification](docs/space-escape/echo-verification.md) · [v0.1.0 baseline](https://github.com/moonhotline/last-light-space/releases/tag/v0.1.0)


## The world beyond the signal

A hand-authored polar basin, 3.58 km across, where blue ice shelves meet red-rock fractures. Traverse abandoned research sites, chase the Echo Protocol's signal, upgrade at optional beacons, and pilot the **PEREGRINE-07** with friends. The ringed giant is your compass; the expedition is yours to make.


## Run locally

```sh
npm ci
npm run space:dev
# In a second terminal:
npm run space:server
```

Open http://127.0.0.1:5180. To serve a production build and rooms from one origin:

```sh
npm run space:build
npm run space:server
# http://127.0.0.1:2567
```

```sh
npm run space:test
npm run space:ui -- --trace off
# To test an existing built server:
SPACE_WEB_URL=http://127.0.0.1:2567 SPACE_ROOM_URL=ws://127.0.0.1:2567 npm run space:ui -- --trace off
```

Q toggles the grapple, C dashes, Space jumps/jets, left mouse or T fires the pulse tool, E reads/repairs/boards, Tab opens inventory and lore, G uses repair gel, V changes camera. Aboard: WASD thrust, Space ascent, X descent, Shift brake, E safe disembarkation. B recalls to the latest beacon with your inventory.

The landscape retains three optional upgrade beacons, Earthrise, a ringed giant, and Moonrise. New Blender source assets include an articulated suit, a twin-engine skiff, and a walkable abandoned laboratory. Generated GLBs, original music, attribution, and source asset scripts are included.

The playable terrain is now 3.58 km across (about 12.82 km², five times the prior area). Regenerate the current astronaut GLB, editable Blender source and Cycles portrait with `blender --background --python frontend/space-escape/scripts/generate_explorer_v3.py`; inspect its hierarchy, bounds and sampled actions with `inspect_explorer_v3.py`.

The live frontend uses Vercel; multiplayer still depends on a local Node room server and a temporary Cloudflare tunnel. It is not a permanently hosted multiplayer service. Expeditions are not saved across sessions. Building, farming, persistent worlds, reconnect, and a second planet remain future work.

Vercel Git deployments use the repository-root `vercel.json` to build the game and publish only `frontend/space-escape/dist`. Set `SPACE_ROOM_URL` in each deployed Vercel environment to the public `wss://` endpoint; the build writes `connection.json` without caching. After restarting the temporary tunnel, update that variable and redeploy. Missing or invalid room configuration fails the build instead of publishing an unusable multiplayer endpoint.

`docs/source-snapshot.json` describes the original v0.1.0 import; it is not a checksum manifest for later versions. Baseline verification and screenshots remain under `docs/space-escape/planet-*`; chapter evidence uses `echo-*`.

With the built room server running, `npm run space:record` records the complete chapter and exports an MP4 with FFmpeg. Set `SPACE_WEB_URL` if the built room server uses another origin.


## Unified Two-Project Dynamic Stack (`space-escape` + `planet-core`)

`frontend/planet-core` merges the WebGPU procedural universe, planetary terrain/biomes, local 1K KTX2 PBR textures, PMREM reflections, lighting/atmosphere, seed/galaxy generation, camera-relative flight, WFC outpost solver, ZzFX procedural audio, and audio engine directly into this repository — without orbital ports (`station`/`zhenhai`), without upstream `HALCYON VII` ship assets (replaced by LAST LIGHT's shared `PEREGRINE-07` / `VANGUARD-IX` fleet via `/shared-assets/`), without upstream title UI, wrist hologram map, or rover (`assets/rover/`), and without upstream non-commercial MP3 music. It features an original GSAP-animated Swiss-editorial UI (`src/last-light/last-light-ui.js`) and full-scale WebGPU versions of the LAST LIGHT planets (`余晖星系`: Ringed `开普勒-07`, `水星 · 卡洛里斯`, `绿意新星`, `盐原星`, `霜晶星`, `火星`, `金星`, and Ringed `土星`) generated from `frontend/space-escape/shared/celestial.ts` via `scripts/generate-last-light-catalog.py`. Both projects dynamically bridge ship selection and cosmos seed across in-game jump controls. See [docs/architecture/planet-core-mvp-spec.md](docs/architecture/planet-core-mvp-spec.md).

```sh
pnpm dev              # launch BOTH space-escape (:5180) and planet-core (:8000) dynamically linked (or npm run dev)
pnpm planet:dev       # http://127.0.0.1:8000 (WebGPU desktop Chrome/Edge)
pnpm planet:check     # Python catalog, brand, i18n, music, and radio contract checks
pnpm planet:e2e       # hardware WebGPU 3-perspective GSAP UI + Ringed Kepler-07 + PEREGRINE-07 PBR + surface E2E
pnpm verify:all       # full polyglot check + 253 regression tests + WebGPU E2E
```

### Upstream Attribution

`frontend/planet-core` incorporates and modifies substantial portions of **"Deep Space" / Eray114514** (<https://github.com/Eray114514/Deep-Space>), licensed under the MIT License with Additional Attribution Requirement (see [frontend/planet-core/LICENSE](frontend/planet-core/LICENSE) and [frontend/planet-core/THIRD_PARTY_NOTICES.md](frontend/planet-core/THIRD_PARTY_NOTICES.md)). This attribution does not imply that the authors of Deep Space endorse this project.
