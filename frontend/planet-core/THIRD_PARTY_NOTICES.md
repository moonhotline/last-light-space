# Third-party notices

## Upstream Engine Attribution

This project is built on and modifies **"Deep Space" / Eray114514**
(<https://github.com/Eray114514/Deep-Space>), licensed under the MIT License
with Additional Attribution Requirement (see `LICENSE`). This attribution does
not imply endorsement by the authors or contributors of Deep Space.

## Scope of Merged Code

This module merges the procedural universe, planetary terrain/biomes, lighting,
WebGPU/WGSL shaders, camera-relative flight/surface controls, and audio engine
from upstream while excluding orbital port assets and code (`assets/station/`,
`assets/zhenhai/`, and port builders), upstream HALCYON VII spacecraft assets
(`assets/halcyon/`, `assets/props/halcyon/`), upstream rover assets (`assets/rover/`),
upstream title/wrist UI, and upstream non-commercial music.
Spacecraft models are loaded dynamically from `frontend/space-escape/public/assets/models/`
(see `frontend/space-escape/public/assets/ATTRIBUTION.md`). Procedural UI/warp
micro-SFX uses ZzFX (MIT License, Frank Force / KilledByAPixel). Original title/boot
UI motion uses GSAP (`vendor/gsap/`).

## Soundtrack & Ship Radio

The upstream non-commercial Lyria / Suno MP3 soundtrack and ship radio tracks
(`assets/audio/*.mp3` and `assets/audio/radio/*.mp3`) have been removed from
this branch and replaced with LAST LIGHT original Opus tracks
(`assets/audio/orbit.opus`, `planet-ambient.opus`, `planet-awake.opus`,
`planet-finale.opus`, and `drone.opus`), which are original assets from the
LAST LIGHT project. Tracks are streamed lazily via `<audio preload="none">` on
first cue. Sound effects under `assets/audio/sfx/` are retained from upstream
(see `assets/audio/sfx/SOURCES.md`).

## Code from other projects

What of other people's code is in here, and how much of it is left as it was.
Unless a row says otherwise it is under the MIT License, whose text follows.

**Used as it is**

| Project | Copyright | What for |
| --- | --- | --- |
| [Three.js](https://github.com/mrdoob/three.js) | (c) 2010-2026 Three.js Authors | The 3D library, in `vendor/`, with the loaders the build adds |
| [meshoptimizer](https://github.com/zeux/meshoptimizer) | (c) 2016-2026 Arseny Kapoulkine | Its decoder comes with Three.js and unpacks the models |
| [Basis Universal](https://github.com/BinomialLLC/basis_universal) | (c) Binomial LLC, Apache License 2.0 | Its transcoder, `assets/vendor/basis/`, unpacks textures (`LICENSE` beside it) |
| [GSAP](https://gsap.com) | (c) 2008-2026 GreenSock / Webflow, Inc., Standard GSAP "No Charge" License | Pure-ESM core animation runtime vendored in `vendor/gsap/` for original LAST LIGHT UI transitions |

**Translated to this game's renderer**

| Project | Copyright | What was done with it |
| --- | --- | --- |
| [FidelityFX SDK](https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK) | (c) 2026 Advanced Micro Devices, Inc. | FSR upscaling, `src/webgpu/post/fsr/`: AMD's shaders rewritten in WGSL and regrouped into fewer passes (`LICENSE-FSR.txt`) |
| [SMAA](https://github.com/iryoku/smaa) | (c) 2013 Jorge Jimenez, Jose I. Echevarria, Belen Masia, Fernando Navarro, Diego Gutierrez | Edge smoothing, `src/webgpu/post/smaa/`: Three.js's version rewritten in WGSL, with its lookup textures unchanged |
| [Three.js](https://github.com/mrdoob/three.js) | as above | Its standard lighting, `src/webgpu/world/standard-wgsl.js` and `three-chunks-wgsl.js`: rewritten in WGSL, then extended |

**Started from, and changed since**

| Project | Copyright | What is left of it |
| --- | --- | --- |
| [Solstice](https://github.com/SamG-Coder/solstice) | (c) 2026 SamG-Coder | Grass (`src/vegetation/procgen/meadow.js`): the numbers of the first four breeds, the flower colours and the way a tuft fans out. The curve of a blade, the other breeds, the leaves seen close up and the levels of detail are this project's. Trees (`src/vegetation/procgen/`): the growers were written anew; from the first version there remain the step by which a shoot wanders, turns up and sags, the ridges of a root flare and some leaf colours. Bark (`src/vegetation/tree-atlas.js`): the painted oak, pine, birch, beech and fir, reworked as maps of brightness |
| [three-geospatial](https://github.com/takram-design-engineering/three-geospatial) | (c) 2024 Shota Matsuda | The function that rounds the top of a cloud and the way cover sets its threshold, a few lines of `src/cloud/production-shape.js` |
| [hextile-demo](https://github.com/mmikk/hextile-demo) | (c) 2022 mmikk | How three neighbouring cells share a point, a few lines of `src/webgpu/world/materials/terrain-wgsl.js` |
| [Hash without Sine](https://www.shadertoy.com/view/4djSRW) | (c) 2014 David Hoskins | One-line random functions in several shaders |

**Ideas only, no code**

Written here from what the papers and talks describe: light scattered more than
once in air (Hillaire), bloom and the colour of light in crevices (Jimenez),
textures laid without a repeat (Heitz and Neyret), how the sea reflects
(Bruneton), choppy waves (Tessendorf), simplex noise (Gustavson), ridges that
erode as they build (Inigo Quilez), and the spacing of a flock of geese (Maeng
and others).

Moss that stands as shoots over a bed of its own, ferns, climbers and air roots
on trunks and stones, and the joints and bloom of bamboo were written here after
seeing how [procedural-webgpu-vegitation](https://github.com/diffusionstudio/procedural-webgpu-vegitation)
(DIffusion Studio Inc., MIT) goes about them. None of its code is used.

The MIT License:

> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

## Recorded movement

How the explorer walks, runs, goes low and goes backwards
(`src/surface/explorer/stride-data.js`) is worked out from recordings of people.
Both were changed: put on another body, averaged into one stride and made to
repeat.

- Ahead and low: the MotionMatching gem of the
  [Open 3D Engine](https://github.com/o3de/o3de), (c) Contributors to the Open 3D
  Engine Project, Apache License 2.0 or MIT; used here under the MIT License above.
- Backwards: the [100STYLE](https://www.ianxmason.com/100style/) dataset by Ian
  Mason, under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Typeface

Barlow and Barlow Semi Condensed, (c) 2017 The Barlow Project Authors, under the
SIL Open Font License 1.1 (`assets/fonts/OFL-Barlow.txt`).

## Quixel Megascans

Upstream referenced Quixel Megascans assets hosted at `https://dp-assets.eray.top`.
In LAST LIGHT, all external fetches to `dp-assets.eray.top` are disabled; local
CC0 1K KTX2 PBR surface textures (`assets/surfaces/`) and procedural fallbacks
are used instead so there are zero external asset dependencies.

## CC0 textures

Some surface and cabin textures are CC0 assets from Poly Haven and ambientCG;
each directory that ships them lists its sources in a `SOURCES.md`.
