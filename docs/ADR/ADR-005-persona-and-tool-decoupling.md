---
id: "ADR-005"
title: "人格脑与工具脑解耦防工具人化"
date: "2026-11-22"
status: "active"
superseded_by: null
topics: ["persona", "architecture", "realtime", "barge-in", "tools"]
---

# ADR-005: 人格脑与工具脑解耦防工具人化

## Context
- 许多 AI 伴侣项目一旦接入邮件、GitHub、网页巡检或代码工具，回复就会被冗长的工具执行日志与系统提示词污染，迅速退化为“好的，我已经为您查询到……”的机械客服。
- 同时，实时音视频连麦要求极低延迟（300~600ms）与随时可打断（Barge-in），而后台 GitHub/邮件/写代码任务往往耗时 5~30 秒甚至更久，两者不能在同一个同步阻塞环里运行。

## Decision
1. **双环拆分（Fast Realtime Loop vs. Slow Always-On Worker）**
   - **前台实时环（Realtime Loop）**：专注 300~600ms 低延迟双向音视频、Barge-in 打断与 1fps 手机摄像头视觉抽帧，保持对话呼吸感。
   - **后台任务环（Always-On Worker）**：以 5~30s 异步方式执行重型任务（GitHub 巡检、邮件梳理、代码修改、定时任务）。
   - 两条环路通过共享 **Durable Memory** 与 **Event Bus（Inbox/Outbox）** 合流。
2. **事实与表达分离**
   - 后台 Worker 与工具调用只产出冷静、结构化的事实摘要（Structured Facts）。
   - 前台 Persona 层结合 `soul/SOUL.md`、当前三维情绪向量（`MoodVector`）与稀有 `EmotionMoment`（如深夜写代码关心、被拆穿心虚狡辩），将结构化事实演绎成 Neeko 自己的俏皮口吻，严禁直接吐出客服模板或原始工具报错。

## Consequences
- 工具能力可以持续扩展而不破坏 Neeko 的生命体沉浸感。
- 长耗时后台任务不会卡死实时语音交互，Neeko 可以在“先陪主人斗嘴”的同时等后台结果回来再自然接话。
