# oodaispace OKF 变更溯源日志 (Audit & Provenance Log)

本文档由 CI/CD 自动化工作流与 `scripts/update-okf.mjs` 自动维护。每次提交 Pull Request 或合并至 `main` 时，会自动比对代码差异、提取更新内容并在此记录变更上下文。

| 日期 (UTC+8) | PR / 提交编号 | 作者 | 涉及模块 | 变更摘要 |
| :--- | :--- | :--- | :--- | :--- |
| 2026-10-31 17:35 | PR #10 (dfc1212) | leek | tests/space-escape | feat(qa): 全栈星际远征与多智能体集成验证、P99 基准测试审计与回归套件 |
| 2026-10-31 17:34 | PR #9 (32d1ac4) | leek | shared/simulation.ts | feat(net): 高频 Tick 仿真引擎与 Hermite 三次样条快照状态插值器 |
| 2026-10-31 17:33 | PR #8 (7c0be61) | leek | shared/celestial.ts | feat(economy): 行星地质共振扫描机制、莫氏硬度采集与样本图鉴系统 |
| 2026-10-31 17:32 | PR #7 (a000353) | leek | shared/entity-system.ts | feat(arch): 模块化 ECS Lite 实体组件系统与解耦组合索引 |
| 2026-10-31 17:32 | PR #6 (564170d) | leek | shared/adventure.ts | feat(gameplay): 跨行星科考远征系统、NPC 智能体载具登乘与座位分配 |
| 2026-10-31 17:31 | PR #5 (651c247) | leek | shared/lod-culling.ts | feat(graphics): 动态视锥体剔除引擎、分级 LOD 与并发受限资产调度器 |
| 2026-10-31 17:30 | PR #4 (a5167e5) | leek | shared/celestial.ts | feat(rendering): 开普勒母星海拔标定翻倍、动态平滑过渡宇宙真空雾效 |
| 2026-10-31 17:28 | PR #3 (b091e06) | leek | shared/interplanetary-nav.ts | feat(nav): 行星间自动驾驶仪、霍曼轨道转移计算与巡航走廊路径规划 |
| 2026-10-31 17:27 | PR #2 (c8a8932) | leek | shared/npc-ai.ts | feat(ai): 高级 NPC 雷诺转向行为库与分层战术决策树状态机 |
| 2026-10-31 17:22 | PR #1 (2699d41) | leek | shared/perf-benchmark.ts | feat(perf): 60Hz 高频物理循环微秒级基准测试套件与 P99 抖动度量 |
| 2026-10-31 21:32 | Commit 9c83abe | developer | 全库/配置同步 | docs(audit): comprehensive analysis & technical audit report for last-light-spac |
| 2026-10-31 14:04 | Commit 9ad4b90 | moonhotline | 全库/配置同步 | fix(ci): provide default party.oodai.space endpoint for Vercel CICD room configu |
| 2026-10-31 14:06 | Commit e1ca57a | moonhotline | 天体物理与大气, 渲染管线与 LOD | Merge pull request #24: 修复升空高度、开普勒坐标与 30km 视距 |
| 2026-10-31 14:59 | PR #25 (50d9e6a) | moonhotline | 星际轨道导航, 渲染管线与 LOD, 权威多人仿真 | feat(space): wire interplanetary flight, companion expedition, and real lazy ass |
| 2026-10-31 15:00 | Commit 72c0b79 | moonhotline | 星际轨道导航, 渲染管线与 LOD, 权威多人仿真 | Merge pull request #25 from moonhotline/feat/interplanetary-companion-flight-pip |
| 2026-10-31 16:35 | PR #26 (c8fb247) | moonhotline | 渲染管线与 LOD | fix(rendering): restore skybox planets and implement camera frustum culling for  |
| 2026-10-31 16:58 | PR #27 (4638a0b) | moonhotline | 渲染管线与 LOD | fix(space): preserve Kepler and solar planets with frustum culling and dock spac |
| 2026-10-31 17:00 | PR #27 (70d1c52) | moonhotline | 渲染管线与 LOD | fix(space): preserve Kepler and solar planets with frustum culling and dock spac |
| 2026-10-31 17:01 | Commit d36c367 | moonhotline | 渲染管线与 LOD | fix(space): preserve Kepler and solar planets with frustum culling and dock spac |
| 2026-11-01 21:33 | Commit 3e4c200 | developer | 网络架构与服务, 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | chore(okf): update OKF knowledge bundle on push (d36c367e42e612cae3c67ef454696dc |
| 2026-11-01 13:36 | PR #28 (6c96427) | moonhotline | 网络架构与服务, 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | feat(space): character unarmed posture, clean ship text labels, celestial blendi |
| 2026-11-01 13:39 | Commit ec9f903 | moonhotline | 全库/配置同步 | chore(okf): dynamically update OKF knowledge bundle for PR #28 |
| 2026-11-01 14:49 | Commit 6c5506a | moonhotline | 网络架构与服务 | Merge pull request #1 from moonhotline/feat/partykit-multiplayer |
| 2026-11-01 16:48 | Commit a514465 | moonhotline | 渲染管线与 LOD | Fix ship dual mesh clipping, boost vertical ascent thrust, and remove weapon han |
| 2026-11-04 03:08 | PR #29 (aef59f0) | moonhotline | 渲染管线与 LOD | fix(scene): extend both camera clipping ranges to 30 km |
| 2026-11-04 08:29 | Commit 73fe42c | moonhotline | 渲染管线与 LOD | Merge pull request #29 from moonhotline/fix/deep-space-view-distance |
| 2026-11-07 08:18 | Commit c35da08 | moonhotline | 渲染管线与 LOD | Merge pull request #30 from moonhotline/fix/spawn-fleet-scaling-and-frustum |
| 2026-11-07 13:54 | Commit 9d96089 | moonhotline | 天体物理与大气, 运动物理系统, 权威多人仿真, 渲染管线与 LOD | Merge pull request #31 from moonhotline/feat/rsi-fleet-celestial-cosmos |
| 2026-11-07 16:09 | Commit f75097c | moonhotline | 全库/配置同步 | Merge pull request #32 from moonhotline/fix/preserve-authored-ship-models |
| 2026-11-08 05:00 | Commit a011e36 | moonhotline | 渲染管线与 LOD | Merge pull request #33 from moonhotline/fix/ship-vibration-and-celestial-renderi |
| 2026-11-08 05:49 | Commit 833b1ef | moonhotline | 天体物理与大气, 运动物理系统, 渲染管线与 LOD | Merge pull request #34 from moonhotline/fix/purge-procedural-models-and-restore- |
| 2026-11-08 05:52 | Commit 78034e8 | moonhotline | 全库/配置同步 | docs(readme): showcase cinematic Last Light identity and motion artwork |
| 2026-11-08 11:53 | Commit ca0ef52 | moonhotline | 渲染管线与 LOD | Merge pull request #35 from moonhotline/fix/kepler-overhead-model-and-x-descent |
| 2026-11-08 12:28 | PR #36 (6e79c02) | moonhotline | 全库/配置同步 | Docs/remove placeholder art and agent rules |
| 2026-11-08 12:50 | PR #36 (2015529) | moonhotline | 全库/配置同步 | Docs/remove placeholder art and agent rules |
| 2026-11-09 01:04 | Commit 1589198 | moonhotline | 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | Merge pull request #36 from moonhotline/docs/remove-placeholder-art-and-agent-ru |
| 2026-11-08 17:18 | Commit 94c8dbc | moonhotline | 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | Merge pull request #37 from moonhotline/feat/kepler-warpgates-hyperframe-audio-t |
| 2026-11-15 10:06 | PR #38 (40bda6a) | moonhotline | 渲染管线与 LOD | fix: correct ship heading, propulsion alignment and adjacent gate travel |
| 2026-11-15 12:50 | PR #38 (f9c8734) | moonhotline | 渲染管线与 LOD | fix: correct ship heading, propulsion alignment and adjacent gate travel |
| 2026-11-15 12:56 | PR #38 (54a4797) | moonhotline | 渲染管线与 LOD | fix: correct ship heading, propulsion alignment and adjacent gate travel |
| 2026-11-15 15:05 | PR #39 (f497a24) | moonhotline | 渲染管线与 LOD | fix: align heavy ship propulsion, enable 600 m/s flight and restore Kepler landi |
| 2026-11-15 15:36 | PR #39 (2e1e669) | moonhotline | 渲染管线与 LOD | fix: align heavy ship propulsion, enable 600 m/s flight and restore Kepler landi |
| 2026-11-20 16:20 | PR #40 (d1eb966) | moonhotline | 天体物理与大气, 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat: upgrade flight feel, propulsion VFX/audio, planetary visuals, and world co |
| 2026-11-20 18:29 | PR #41 (b8dbcc0) | moonhotline | 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat: 添加可手动放置的双向传送门 |
| 2026-11-21 13:55 | PR #41 (58b0e32) | moonhotline | 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat: 添加可手动放置的双向传送门 |
| 2026-11-21 14:47 | PR #42 (b0d7eb8) | moonhotline | 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat: 全局传送枪与游枭号召回 |
| 2026-11-21 15:06 | PR #42 (898021d) | moonhotline | 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat: 全局传送枪与游枭号召回 |
| 2026-11-22 05:53 | PR #43 (4790f9b) | moonhotline | 运动物理系统, 权威多人仿真, 渲染管线与 LOD | 优化传送门和武器反馈，提高飞船加力上限 |
| 2026-11-22 06:36 | PR #44 (6389960) | moonhotline | 全库/配置同步 | fix: 恢复线上合作远征建房 |
| 2026-11-22 16:21 | PR #47 (4b684db) | moonhotline | 渲染管线与 LOD | fix: 调整相机朝向并改为手动保存照片 |
| 2026-11-23 01:24 | PR #46 (e5c9bd6) | moonhotline | 运动物理系统, 渲染管线与 LOD | fix: merge Kepler spawn basin into continuous spherical home terrain |
| 2026-11-23 01:29 | Commit b23f755 | moonhotline | 运动物理系统, 渲染管线与 LOD | fix: stitch Kepler spawn basin into continuous collidable home planet (#46) |
| 2026-11-28 13:35 | PR #48 (13eda88) | moonhotline | 网络架构与服务, 天体物理与大气, 运动物理系统, 权威多人仿真, 渲染管线与 LOD | refactor(arch): converge space-escape modules, unify multiplayer protocol, elimi |
| 2026-11-28 13:36 | Commit 4c0b120 | moonhotline | 网络架构与服务, 天体物理与大气, 运动物理系统, 权威多人仿真, 渲染管线与 LOD | refactor(arch): converge space-escape modules, unify multiplayer protocol, elimi |
| 2026-11-28 14:29 | PR #49 (b296522) | moonhotline | 全库/配置同步 | chore(arch): harden guardrails, throttle room chat, fix runtime edge cases, and  |
| 2026-11-28 14:31 | Commit ba4c314 | moonhotline | 全库/配置同步 | chore(arch): harden guardrails, throttle room chat, fix runtime edge cases, and  |
| 2026-11-28 15:31 | PR #50 (93a1b6b) | moonhotline | 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | feat(space-escape): meshopt asset compression, baked PBR home planet visuals, an |
| 2026-11-28 15:34 | Commit 626a530 | moonhotline | 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | feat(space-escape): meshopt asset compression, baked PBR home planet visuals, an |
| 2026-11-28 16:40 | PR #51 (9603ae4) | moonhotline | 运动物理系统 | feat(space): astrophysics formula engine, 3D spherical home planet relief, and m |
| 2026-11-28 16:42 | Commit 2babd86 | moonhotline | 运动物理系统 | feat(space): astrophysics formula engine, 3D spherical home planet relief, and m |
| 2026-11-28 17:11 | PR #52 (f474f11) | moonhotline | 天体物理与大气, 运动物理系统 | feat(cosmos): singularity genesis evolution and 3D procedural exoplanets (PR 2) |
| 2026-11-28 17:13 | Commit cf2656a | moonhotline | 天体物理与大气, 运动物理系统 | feat(cosmos): singularity genesis evolution and 3D procedural exoplanets (PR 2)  |
| 2026-11-29 03:47 | PR #53 (8379b1d) | moonhotline | NPC 战术决策, 权威多人仿真, 渲染管线与 LOD | feat(npc): deterministic autonomous AI NPC ecosystem across home and exoplanets  |
| 2026-11-29 03:48 | Commit 6c3e4da | moonhotline | NPC 战术决策, 权威多人仿真, 渲染管线与 LOD | feat(npc): deterministic autonomous AI NPC ecosystem across home and exoplanets  |
| 2026-11-29 04:19 | PR #54 (96da96a) | moonhotline | 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat(space): full home-globe exploration, universal ship recall, guard drone rem |
| 2026-11-29 04:21 | Commit c2d74c8 | moonhotline | 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat(space): full home-globe exploration, universal ship recall, guard drone rem |
| 2026-11-29 08:57 | PR #55 (06247ab) | moonhotline | 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | feat(cosmos): minimal HUD, 18-body star system with moons, and spherical ecologi |
| 2026-11-29 08:59 | Commit 87ea7e9 | moonhotline | 天体物理与大气, 权威多人仿真, 渲染管线与 LOD | feat(cosmos): minimal HUD, 18-body star system with moons, and spherical ecologi |
| 2026-11-29 09:21 | PR #56 (ed7c7d8) | moonhotline | 权威多人仿真, 渲染管线与 LOD | feat(space-escape): procedural NPC genomes, habitat herds, and food-web AI |
| 2026-11-29 09:23 | Commit 2ae3187 | moonhotline | 权威多人仿真, 渲染管线与 LOD | feat(space-escape): procedural NPC genomes, habitat herds, and food-web AI (#56) |
| 2026-11-30 09:02 | PR #57 (937f8b3) | moonhotline | 运动物理系统, 渲染管线与 LOD | Refine expedition rifle and grapple feedback |
| 2026-12-03 15:33 | Commit 12e8a01 | moonhotline | 天体物理与大气, 运动物理系统, 权威多人仿真, 渲染管线与 LOD | feat(space): remove legacy enemy models/bloat and add ArrowUp/ArrowDown ship pit |
| 2026-12-03 16:12 | Commit 482fa17 | moonhotline | 渲染管线与 LOD | feat(space): overhaul Homeworld Beneath the Rings glacial cliffs, lava rift, mis |
| 2026-12-03 16:27 | Commit 80f516a | moonhotline | 权威多人仿真 | feat(space): add 6-stage deterministic WorldGen pipeline and high-relief exoplan |
| 2026-12-03 16:52 | Commit e357358 | moonhotline | 渲染管线与 LOD | feat(space): add dynamic planetary weather, wind drag, and non-hostile ecology/f |
| 2026-12-04 13:54 | PR #62 (6798633) | moonhotline | 天体物理与大气, 渲染管线与 LOD | feat(cosmos): Planet Tech v4 matter-state biomes, local high-density terrain pat |
| 2026-12-11 16:57 | PR #62 (868539e) | moonhotline | 天体物理与大气, 渲染管线与 LOD | feat(cosmos): Planet Tech v4 matter-state biomes, local high-density terrain pat |
| 2026-12-13 03:42 | PR #62 (9f3f5ed) | moonhotline | 天体物理与大气, 渲染管线与 LOD | feat(cosmos): Planet Tech v4 matter-state biomes, local high-density terrain pat |
| 2026-12-13 05:58 | Commit 692b55e | moonhotline | 天体物理与大气, 渲染管线与 LOD | feat(cosmos): Planet Tech v4 matter-state biomes, local high-density terrain pat |
| 2026-12-19 15:14 | PR #63 (1cd3042) | moonhotline | 渲染管线与 LOD | feat(space): AAA atmosphere director, Houdini PCG living world, Opus soundscape, |
| 2026-12-19 15:17 | Commit 3822e95 | moonhotline | 渲染管线与 LOD | feat(space): AAA atmosphere director, Houdini PCG living world, Opus soundscape, |
| 2026-12-19 15:41 | PR #64 (a0f3aa3) | moonhotline | 渲染管线与 LOD | perf(assets): compress public/assets from 95.12 MB to 8.37 MB (< 10 MB budget) |
| 2026-12-19 15:42 | Commit c41d53a | moonhotline | 渲染管线与 LOD | perf(assets): compress public/assets from 95.12 MB to 8.37 MB (< 10 MB budget) ( |
| 2026-12-19 16:10 | PR #65 (7bfc315) | moonhotline | 渲染管线与 LOD | feat(cosmos): spherical quadtree CDLOD terrain driven by world_kernel.wasm |
| 2026-12-19 16:11 | Commit 7753af9 | moonhotline | 渲染管线与 LOD | feat(cosmos): spherical quadtree CDLOD terrain driven by world_kernel.wasm (#65) |
| 2026-12-19 16:58 | PR #66 (d39772a) | moonhotline | 全库/配置同步 | feat(ui): AAA zero-scrollbar live-canvas title screen |
| 2026-12-19 16:59 | Commit f28841c | moonhotline | 全库/配置同步 | feat(ui): AAA zero-scrollbar live-canvas title screen (#66) |
| 2026-12-19 17:16 | PR #67 (b0f4b17) | moonhotline | 渲染管线与 LOD | feat(flight): 3D nose-vector thrust, layered damping, VTOL VFX, and relativistic |
| 2026-12-19 17:17 | Commit f7ed1ad | moonhotline | 渲染管线与 LOD | feat(flight): 3D nose-vector thrust, layered damping, VTOL VFX, and relativistic |
| 2026-12-20 14:58 | Commit de5f955 | moonhotline | 权威多人仿真, 渲染管线与 LOD | feat(title,lava,flight): interstellar camera director, ui-taste redesign, Vorono |
| 2026-12-26 15:01 | PR #69 (3deb92a) | moonhotline | 网络架构与服务, 权威多人仿真, 渲染管线与 LOD | fix(core): resolve P0/P1 audit findings across input, authority, audio, renderin |
| 2026-12-26 15:03 | Commit ebfd040 | moonhotline | 网络架构与服务, 权威多人仿真, 渲染管线与 LOD | fix(core): resolve P0/P1 audit findings across input, authority, audio, renderin |
| 2026-12-26 17:00 | PR #70 (84c6a70) | moonhotline | 天体物理与大气 | feat(cosmos): add cloud_sea planet with 3D domain-warped shader and gilded conto |
| 2026-12-26 17:04 | Commit 85f68fe | moonhotline | 天体物理与大气 | feat(cosmos): add cloud_sea planet with 3D domain-warped shader and gilded conto |
| 2026-12-26 17:40 | Commit 3e1387a | moonhotline | 天体物理与大气, 渲染管线与 LOD | feat(cosmos): add diamond_dust planet with packed micro-flake shader and optical |
| 2026-12-27 04:24 | PR #72 (08ba771) | moonhotline | 运动物理系统, 渲染管线与 LOD | feat(aaa): vertical slice bibles, dynamic IBL, 3D LUT, HRTF audio, game feel, an |
| 2026-12-27 06:09 | Commit 0fdb7e0 | moonhotline | 运动物理系统, 渲染管线与 LOD | feat(aaa): vertical slice bibles, dynamic IBL, 3D LUT, HRTF audio, game feel, an |
| 2026-12-27 06:10 | Commit dfa2773 | moonhotline | 天体物理与大气 | feat(cosmos): add salt_plateau biome and normalized dual-scale terrain shading ( |
