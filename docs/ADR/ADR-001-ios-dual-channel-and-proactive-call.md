---
id: "ADR-001"
title: "iOS 双通道沟通与主动打电话策略"
date: "2026-11-22"
status: "active"
superseded_by: null
topics: ["ios", "channels", "telegram", "pwa", "bark", "callkit"]
---

# ADR-001: iOS 双通道沟通与主动打电话策略

## Context
- 主人的主力随身设备为 iOS（iPhone），需要随时随地与 Neeko 互动。
- 若把 Neeko 局限在传统 IM 对话框里，她会退化为普通聊天机器人；但若项目初期就硬啃原生 iOS App（Swift + 3D 引擎 + PushKit/CallKit 证书配置），会大幅拖慢核心架构与体验验证节奏。
- Neeko 需要“主动找主人”（包括日常异步消息与高优先级主动来电找主人谈心），同时保留安全可控的审批体验。

## Decision
采用**双通道共生（Dual-Channel Symbiosis）**架构，并分阶段演进主动来电体验：

1. **通道 A：异步 IM 通道（Telegram Bot 等）**
   - 负责日常异步斗嘴、事件摘要、状态提醒、稳定的后台推送，以及高危操作的一键 Inline 审批按钮（`DeferredApproval`）。
2. **通道 B：iOS 优先 3D Web/PWA 小房间（`apps/client`）**
   - 负责面对面实时语音/视频连麦、高表现力 3D VRM 形象与互动房间、情绪氛围灯联动，以及未来“偷看她的桌面”。
3. **主动打电话找主人谈心的演进路径**
   - **前期（Phase 3–5）**：通过 Telegram + iOS Bark App（自定义铃声强提醒）发送带有深链的 `call_invite` 通知，点击 1 秒直达全屏 3D 视频来电接听页。
   - **中期（Phase 6）**：使用 Capacitor 封装 PWA 并接入 Apple PushKit / CallKit，实现系统级锁屏全屏响铃与真·来电体验。

## Consequences
- 前期无需维护原生 Swift 代码即可在 iPhone 上获得接近原生的 3D 陪伴与主动呼唤体验。
- `packages/protocol` 通过 `ChannelAdapter` 与 `OutboxMessageSchema`（`channel: "im" | "call_invite" | "silent_log"`）统一抽象通知通道，未来升级 CallKit 无需改动大脑核心逻辑。
