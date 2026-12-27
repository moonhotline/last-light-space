# Sound Bible: LAST LIGHT / 余晖

Status: Active v1.0 (2026-12-26) | Reference template: CCGS `sound-bible.md`

## 1. Sonic Identity & Pillars

- **声音指纹**：“空旷星穹的静谧呼吸 + 航天机械的冷峻质感 + 地表材质的真实触碰。”
- **三条声学支柱**：①大气/真空连续滤波（呼吸感与孤寂感） ②空间定位可判断方位（HRTF） ③关键叙事节点拥有独特和声记忆点（Stingers）。
- **基准节拍与调式**：`76 BPM` / `D Dorian`（兼顾敬畏感与前进感，避免阴暗恐怖）。

## 2. Music Architecture (Single Owner: `PlanetarySoundscapeEngine`)

- **唯一音乐母线**：`musicBus`（默认 headroom trim `0.26`），加载 3 条原生 `.opus` 分层音轨（`planet-ambient.opus` / `planet-awake.opus` / `planet-finale.opus`），加载失败时自动回退程序化合成音轨。
- **Vertical Remixing（垂直分层）**：按海拔、风暴强度与速度平滑推拉各层增益。
- **Stingers（叙事短乐句，均过 `musicBus` + 轻微闪避）**：
  - `earthrise`：首次北上望见地球升起（温暖五度泛音上扬）。
  - `atmosphere_break`：驾船突破大气层进入真空（低频 sub-drop + 高频泛音消散）。
  - `beacon_lit`：点亮信标（D-minor-9th 钟琴琶音）。
  - `planet_discovered`：收录新生态/星球地标（双声部空灵五度）。

## 3. Spatial Acoustics & Real Zones

- **真实室内混响判定（`isInsideAcousticStructure`）**：读取 `LAB` (`LAB_BOXES`)、观测站拱廊（`BEACON_SITES[1]` 北侧 `-28m`）与地热裂谷岩洞包围盒，真正触发 `indoorReverb` 与低通声学遮挡，禁止硬编码 `false`。
- **HRTF 3D 空间化（`PannerNode`, `panningModel: "HRTF"`）**：营火噼啪声、瀑布水声、信标共鸣与飞船引擎低频均锚定真实世界坐标，听者位姿每帧与主相机同步。
- **真空传导层**：当 `atmoFactor < 0.25` 时平滑切入宇航服内传导的低频心跳（约 `58 BPM`）与克制的低通呼吸音；高大气压下彻底静音。

## 4. Mix Bus & Snapshots

| 快照 | 真空低通 | 混响湿声 | 音乐母线 | 标志声层 |
| --- | ---: | ---: | ---: | --- |
| 地表开放 (`ground`) | 18 kHz | 0.06 | 0.26 | 风声 / 6 材质拟音 / 营火与瀑布 HRTF |
| 室内/洞穴 (`indoor`) | 10 kHz | 0.52 | 0.22 | 反射长尾 / 外部风声低通衰减 |
| 真空轨道 (`vacuum`) | 420 Hz | 0.015 | 0.20 | 宇航服传导心跳 / 呼吸 / 推进器共鸣 |
| 撞击/跃迁闪避 (`duck`) | 动态 | 保持 | `0.26 × duckBoost` | 碰撞、信标、跃迁瞬时闪避后平滑恢复 |

## 5. Technical Rules & Accessibility

- 拟音必须带音高与音量微抖动（防机关枪效应），所有一次性 `OscillatorNode`/`BufferSourceNode` 在 `onended` 断开释放。
- 静音按钮必须同时控制 `view.listener`、`cosmicAudio` 与 `planetarySoundscape` 三处通道；关闭音频后所有关键玩法反馈仍须有视觉可读指示。
