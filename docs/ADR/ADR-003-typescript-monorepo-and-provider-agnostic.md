---
id: "ADR-003"
title: "全仓 TypeScript Monorepo 与模型完全解耦"
date: "2026-11-22"
status: "active"
superseded_by: null
topics: ["typescript", "monorepo", "provider-agnostic", "protocol", "workflow"]
---

# ADR-003: 全仓 TypeScript Monorepo 与模型完全解耦

## Context
- 项目涵盖前端 3D Web/PWA（Three.js / `@pixiv/three-vrm`）、边缘网关、云端大脑、协议契约与记忆引擎，需要由 Coding Agent 高频协作迭代。
- 实时视听模型与后台推理模型生态演进极快，现阶段尚未最终锁定单一厂商，未来也可能混用多厂商或接入自定义克隆情感 TTS。

## Decision
1. **全仓 TypeScript Monorepo（`pnpm` + Node 22+ + `strict: true` + Zod）**
   - 现阶段不上 Rust，全仓统一 TypeScript，最大化 Coding Agent 研发效率、跨端类型共享（`packages/protocol`）与单测验证速度。
   - 源码永远在本地开发并通过 Git 私有仓库管理，通过部署脚本同步至 InstaBox，绝不把 InstaBox 当作唯一源码存放地。
2. **模型与厂商完全解耦（Provider-Agnostic）**
   - `packages/protocol` 与 `packages/memory` 保持零网络 I/O、零 AI 厂商 SDK 依赖。
   - 所有底层能力通过纯 TS 接口抽象：`ReasoningModelProvider`、`RealtimeSessionProvider`、`ChannelAdapter`、`ActionPlugin`。
   - 前期优先保证语音/视频流畅度与快速跑通，后续可无痛切换或混用不同供应商或自研情感 TTS。

## Consequences
- 协议变更可在编译期与 `vitest` 单测中瞬间暴露所有影响面。
- 新增模型供应商只需在 `apps/gateway` 或 `apps/brain` 编写轻量适配器，核心情绪引擎、记忆系统与 3D 客户端零改动。
