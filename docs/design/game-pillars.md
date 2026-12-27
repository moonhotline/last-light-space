# Game Pillars: LAST LIGHT / 余晖 — 回声协议

Status: Active v1.0 (2026-12-26) | Reference template: CCGS `game-pillars.md`

## Core Fantasy

在巨环行星与地球升起的天幕之下，与最多三名伙伴凭低重力喷气、抓钩摆荡与飞船协同穿越冰原与地热裂谷，听见世界对每一次落脚与跃迁的物理回响。

## Target MDA Aesthetics

- **Discovery / Awe（发现与敬畏）**：每次越过山脊、走出实验室或冲破大气层，视野与声场都给出全新的尺度揭示。
- **Sensation（身体感）**：低重力抛物线、钩索弧光摆荡、斜坡滑行、后燃推背感与分材质脚步回响。
- **Fellowship（协同感）**：多人同乘游隼号、共享矿材与信标共鸣，互相标记路线。

## The Three Pillars

### Pillar 1: Fluid Low-Gravity Traversal（流体低重力机动）
- **Design**: 跳跃、喷射、冲刺、钩索摆荡与滑板无缝衔接；容忍输入误差（Coyote Time、Jump Buffer、Variable Jump Height）。
- **Art / TA**: 速度感由 FOV、星尘视差流、尾焰与地面接触阴影传达，不靠花哨屏幕干扰。
- **Audio**: 气流风噪、喷气低通滤波与落地冲击音严格随速度和高度连续变化。
- **Violating this pillar**: 硬切动作、不可取消的僵直、缺乏落地确认。

### Pillar 2: Sightline-Driven Wonder（视线驱动的宇宙奇观）
- **Design**: 用北星门、巨环行星、信标光柱和晶体面包屑（Breadcrumbs）引导方向，不堆任务列表卡片。
- **Art / TA**: 60-30-10 色彩脚本、动态 PMREM IBL 消除金属塑料感、克制 3D LUT 调色与地形腔体 AO。
- **Audio**: 抵达关键视角（Earthrise、破云层、信标点亮、发现新星球）触发短暂专属 Stingers。
- **Violating this pillar**: 雾霾糊掉远景、全图过曝没有视觉焦点、满屏文字弹窗打断构图。

### Pillar 3: Physically Grounded Co-op Response（物理与声学有回响的协同）
- **Design**: 服务端权威判定移动、弹药、特技与断线重连；单人规则与多人完全一致。
- **Art / TA**: 统一接触阴影、粒子池、Trauma² 震屏与微顿帧（Hit-stop），关闭声音与震动后结果依然可读。
- **Audio**: 真实室内混响区（曙光实验室 / 观测站 / 地热岩洞）、HRTF 3D 空间音源、真空传导心跳与呼吸。
- **Violating this pillar**: 写死假环境状态、客户端直传作弊分值、静音漏音。

## Anti-Pillars (What This Game Is NOT)

- **不是数值刷子 RPG**：不堆装备词条、不靠日常签到留存。
- **不是喧闹的射击场**：脉冲工具服务于采集、破局与反馈，而不是无休止清怪。
- **不是卡片堆砌仪表盘**：UI 保持低密度，优先世界内提示（Diegetic / World-space Signifiers）。
- **不做欺骗性画质宣传**：FSR 1.0 是空间超分（降内部分辨率保清晰边缘），不冒充 DLSS / FSR 2 时域抗闪烁。

## Emotional Arc & 3-Minute Vertical Slice

停机坪仰望巨环（惊奇） → 沿坠船残骸与刻石走向曙光实验室（好奇，室内混响骤然收紧） → 沿地热熔岩裂谷晶体线抓钩摆荡（紧张与爽感） → 点亮 1 号信标“曙光之门”（成就与 Stinger 释放） → 登船起飞冲破大气层（真空心跳与 Earthrise 高潮）。
