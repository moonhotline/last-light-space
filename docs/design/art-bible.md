# Art Bible: LAST LIGHT / 余晖

Status: Active v1.0 (2026-12-26) | Reference template: CCGS `art-bible.md`

## 1. Visual Identity Statement

“冷峻深空工程与温润异星地热并存的写实低重力科考世界。”金属载具与科研舱体现航天工程秩序；冰原、赤岩、晶簇与熔岩裂谷体现宏大地质尺度。

## 2. Shape Language

- **人类科技（Human Engineering）**：倒角几何体、对称翼面、直线导轨、舱门框架（战机、星舰、曙光实验室、信标底座）。
- **异星自然（Alien Geology）**：非对称层状岩壁、六方 Voronoi 玄武岩裂纹、有机分枝晶簇与流动极光。

## 3. Color System (60-30-10 Rule)

- **60% Dominant（环境主基调）**：深石板蓝 `#0d1824`、极地雪灰 `#b8cad8`、玄武岩冷灰 `#2a343d`。
- **30% Secondary（结构次色）**：航天钛白 `#d4dce2`、赤岩褐 `#7d5244`、冰架钴青 `#3b6982`。
- **10% Accent（交互与焦点高亮）**：能源晶体青 `#65daff`、地热熔岩琥珀 `#ff8f32`、营火与安全灯暖黄 `#ffd08a`、危险/撤回红 `#ff4d58`。

## 4. Four Core Mood Frames

| 情绪帧 | 时段/预设 | 主光与环境色 | 关键对比 |
| --- | --- | --- | --- |
| 01 停机坪暮光 (Title / Pad) | 天文黄昏 `19:35` | 极光冷青 + 远方星环琥珀余晖 | 战机剪影与北星门形成纵深 |
| 02 曙光实验室 (Indoor Lab) | 室内阴翳 | 顶部冷白漫射 + 控制台暖光 | 明暗过渡克制，墙角接触阴影清晰 |
| 03 熔岩裂谷 (Geothermal Rift) | 暮色/夜色 | 玄武岩暗部 + Voronoi 熔岩黑体辐射 | 10% 暖琥珀切割 60% 冷黑玄武岩 |
| 04 破云轨道 (Earthrise Orbit) | 高空真空 | 锐利太阳白光 + 深空近黑 | 大气边缘散射弧光 + 金属真实天色反射 |

## 5. Lighting, Material & Grounding Standards

- **全局动态 IBL**：`scene.environment` 由 `DynamicIblController` 根据当前 `EvaluatedAtmosphere` 生成节流 `PMREM` 环境贴图（禁止只有第一人称武器独享反射而世界金属发塑料）。
- **阴影与接地**：方向光阴影采用纹素对齐 + 随飞行高度动态扩展视锥范围（地面 `150m` → 低空 `320m`，高于 `420m` 自动休眠）；玩家与停靠飞船配置贴地 **Contact Shadow** 接触阴影贴片消除漂浮感；陡峭地形叠加坡度/噪声腔体 AO。
- **调色与抗闪烁**：后处理采用 ACES Filmic + 克制的 **3D LUT**（16x16x16 打包为 256x16 2D 条带 `DataTexture`，GLSL ES 1.00 手动三线性切片插值，Teal/Amber 轻分色调 + 暗部微抬 + 柔和 S 曲线）；细法线远景闪烁通过 **Shader 屏幕空间法线导数粗糙度方差（Specular AA）** 抑制，不依赖空间放大。
- **后续预算预留**：多级联阴影（`CSM`）因需要向自定义 `onBeforeCompile` 地形与异步 GLTF 注入着色器宏，待独立材质管线验证后再启用。
- **资产规范**：无 emoji、无原生多边形冒充高精模型；`public/assets/` 总包体 ≤ 10 MB。

## 6. FSR 1.0 Spatial Upscaling — Honest Capability Boundary

提供 4 档可切换预设（`off`: `1.00x`、`quality`: `0.67x`、`balanced`: `0.59x`、`performance`: `0.50x`），使用真正的 **12-tap EASU（边缘自适应空间放大）+ 5-tap RCAS（对比度自适应锐化）** 实现。

- **能带来的好处**：降低内部 3D 渲染与后处理像素量（`0.5x` 时片元工作量理论降为 25%），边缘锐度显著优于普通双线性放大。
- **做不到的事**：FSR 1.0 是纯空间超分，不是时域重建；不能像 DLSS / FSR 2 那样消除远景高频闪烁（Shimmer）或无中生有恢复亚像素细节；当瓶颈在 CPU / JS / Draw Call / 物理而非 GPU fill-rate 时，开启超分几乎不会提帧。
