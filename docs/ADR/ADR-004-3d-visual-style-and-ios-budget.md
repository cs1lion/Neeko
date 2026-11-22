---
id: "ADR-004"
title: "3D 视觉风格、手机性能红线与微调换皮能力"
date: "2026-11-22"
status: "active"
superseded_by: null
topics: ["3d", "vrm", "mtoon", "ios", "performance", "avatar"]
---

# ADR-004: 3D 视觉风格、手机性能红线与微调换皮能力

## Context
- Neeko 的视觉躯体主要运行在 iOS Safari / PWA 环境下，需要在“表情张力/情感共鸣”、“避免恐怖谷效应”以及“iPhone 发热与续航预算”之间取得最佳平衡。
- 在决策过程中对比了三种主流风格：
  1. **三渲二（MToon VRM）**：二次元卡通渲染，表情张力强、社区模型与 `@pixiv/three-vrm` 生态成熟、Shader 计算轻量。
  2. **卡通盲盒（Chibi Vinyl）**：可爱讨喜但面部比例受限，复杂微表情表现力较弱。
  3. **偏写实（Semi-Realistic PBR）**：材质与骨骼开销高，移动端易发烫且极易落入恐怖谷。

## Decision
1. **选定 VRM 1.0 三渲二（MToon）起步**：兼顾最强表情张力、最避开恐怖谷，以及 iOS 端最省电流畅的渲染特性。
2. **协议驱动外壳，支持微调与热替换**：
   - 将大脑/情绪/口型协议（基于 ARKit 52 Blendshapes 与 VRM 预设表情，抽象为 `AvatarCommandSchema`）与 3D 渲染外壳彻底解耦。
   - 后续可通过参数化微调 MToon Shader 质感（阴影软硬度、轮廓线粗细、Rim Light、高光粗糙度），或直接热替换 `.vrm` / `.glb` 模型实现换装与风格切换。
3. **iOS 性能红线**：
   - 严格控制模型面数、Draw Call 与纹理显存体积。
   - 目标帧率：**活跃对话 60fps / 待机 30fps / 切至后台标签页自动暂停渲染循环**。

## Consequences
- Phase 2 可先在完全离线模式下打磨 3D 躯体、视线跟随、微表情与房间氛围灯，不阻塞任何模型供应商联调。
- 未来无论更换模型美术风格或升级更高精度造型，上层 `emotionToAvatarHint` 与实时语音驱动协议均无需推翻。
