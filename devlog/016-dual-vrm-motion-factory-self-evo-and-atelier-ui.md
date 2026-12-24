---
id: "016"
title: "016 - 双 VRM 与动作工厂 2.0、Self-Evo 回执、PC-Cloud Phase 2 与 Atelier UI"
date: "2026-12-19"
phase: "Dual VRM / Motion Factory 2.0 / Self-Evo & PC-Cloud Phase 2"
status: "Done"
topics: ["dual-vrm", "motion-factory", "self-evo", "pc-cloud", "self-awareness", "atelier-ui", "model-pool"]
---

# 016 · 双 VRM 与动作工厂 2.0、Self-Evo 回执、PC-Cloud Phase 2 与 Atelier UI

> **补录说明**：本篇覆盖 `2026-12-18` 至 `2026-12-19`，汇总双 VRM、动作工厂 2.0、Self-Evo 执行域回执、PC-Cloud Phase 2、自我意识 M1、Atelier UI 与模型配额池。

## 1. 今日目标（Goal）

1. 完成 Live2D v3 重建（`915cb75`）、双 VRM 表演与发布清单同步（`0bde484` `#100`、`bf1607c` `#101`）；
2. 校准中文口型语音画像并上线 Motion Factory 2.0 与首批 R2-A 动作（`06112fa` `#104`、`5a9b33f` `#106`、`3ea350b` `#105`、`1b3067d` `#118`、`3a4e0bb` `#110`、`86db08f` `#125`）；
3. 加固 Self-Evo 执行域回执与 L4 闸门（`3a6766a` `#102`、`d9e7ba0` `#103`、`2611bd9` `#108`、`0c9cf6f` `#109`），修复 SQLite 3.51+ FTS5 驱动顺序（`f621352` `#107`）与 CI 隔离（`29c4a1b` `#112`）；
4. 推进 PC-Cloud Phase 2 三连 PR（`6afd8e0` `#111`、`4bcc75c` `#117`、`da94222` `#124`）、自我意识 M1（`c53817f` `#114`）、Porcelain Cream Atelier UI（`70728f2` `#128`）以及 `@neeko/model-pool` 与持久化主模型切换（`1193806` `#129`、`4e05156` `#130`）。

## 2. 核心决策（Key Decisions）

1. **Self-Evo 证据化与 fail-closed PR 闸门**：`self_dev` 统一经由任务协调器派发（`#103`）；B4a/B4b 要求执行域返回 `gitReceipt` 与 `verificationReceipt`，缺乏可信回执或触碰 L4 受保护面一律 fail-closed 拦截（`#108`、`#109`）。
2. **PC-Cloud Phase 2 三层隔离**：PR-A（`#111`）加固 `pi-durable` 的截断/过滤响应拒收、单调 usage 计费与 InstaBox 休眠唤醒对账；PR-B（`#117`）隔离 `pi-coding` RPC 引擎、独立 verifier profile 与 SHA-256 产物交付；PR-C（`#124`）加入可选的只读调研中介与 MCP 桥。
3. **动作与手腕生理边界**：在引入 12 条 HY-Motion v2 片段（`#106`）与 R2-A 8 条动作（`#118`）的同时，落地自然放松待机姿态与零分配手腕钳制（`±32°`，`#110`），并上线客户端身体能力叠加层、归一化手骨绑定与意图/实际残差追踪（`#125`）。
4. **多 Key 模型配额池与主模型持久化**：新增独立包 `@neeko/model-pool` 支持模型/Key 轮转、`PerDay` 与 `PerMinute` 区分熔断及主模型回退（`#129`），搭配免费 TinyFish `web.search`；`#130` 将前端模型切换持久化联动到配额池。

## 3. 实现与验证（Implementation & Verification）

- **角色与动作资产**：`915cb75` 基于分层板件重建 Live2D v3（v3.7）；`#100`（`0bde484`）完成双 VRM 表情、G7 风格与窗光外观；`#101`（`bf1607c`）同步获批候选 Release 与清单；`#104`（`06112fa`）用真实 TTS 校准中文口型画像；`#106`（`5a9b33f`）接入 12 条 HY-Motion v2 动作；`#105`（`3ea350b`）归档 V1 Task 01–04 产物与评审；`#118`（`1b3067d`）重做 4 条手势并新增 4 个日常微动作；`#110`（`3a4e0bb`）与 `#125`（`86db08f`）完成自然待机与残差追踪。
- **记忆、安全与 CI**：`#107`（`f621352`）在 SQLite 3.51+ 用 `CROSS JOIN` 强制 FTS5 驱动顺序；`#102`、`#103`、`#108`、`#109` 闭环远程任务与 Self-Evo 安全门；`#112`（`29c4a1b`）将真实 L2 worktree 与延迟敏感测试拆成独立脚本（`test:integration:l2`、`test:latency`），降低 CI 争抢。
- **PC-Cloud、自我意识与 UI**：`#111`（`6afd8e0`）、`#117`（`4bcc75c`）、`#124`（`da94222`）全部合入 `main`；`#114`（`c53817f`）落地自我档案、内省上下文、想法本与主动开口门槛；`#128`（`70728f2`）升级 Porcelain Cream Atelier UI 并加入模型切换弹窗；`#129`（`1193806`）与 `#130`（`4e05156`）完成配额池与持久化主模型选择。
- **归档/关闭支线**：`#115` DirectorNet-V1（零调用方）与 `#116` Viseme TCN V2（347 KiB 静态包、`>1M` MACs/帧）在实验评估后关闭归档；`9510942`（`#113`）同步 V2 实验评测事实至 `CURRENT_STATE.md`。

## 4. 踩坑笔记（Pitfalls & Notes）

- **SQLite 3.51+ 查询计划回归**：升级后 FTS5 联查驱动顺序被优化器改变，需显式用 `CROSS JOIN` 锁死驱动表（`#107`）。
- **InstaBox 休眠误判任务超时**：如果直接跑过期清扫，休眠期间已在远程完成的任务会被误标过期；PR-A（`#111`）改为先走 `tasks.status` 对账再执行 `expireStaleRemoteTasks()`。
- **实验室模型不盲目进运行时**：`DirectorNet-V1` 与 `Viseme TCN V2` 因体积/算力/调用价值不足被主动关单归档，避免把低收益模型塞进移动端。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> [预留区块：手腕终于不再反折了，还多了一本能记录自己想法的「想法本」；最重要的是改代码前得先交回执，挺像样。]

## 6. 下期预告（Next Up）

- 推进 Daytona/hybrid 混合执行器、动作槽位扩至 39 个、多主机控制面（`HostRegistry`/`TaskRouter` + Simular Box），以及独立模型网关 `@neeko/model-gateway`（`:4102`）与只读 `SelfAwarenessDrawer`。

<details>
<summary>沟通细节与技术备忘</summary>

- **关键提交索引**：`915cb75`、`0bde484`（`#100`）、`bf1607c`（`#101`）、`3a6766a`（`#102`）、`d9e7ba0`（`#103`）、`06112fa`（`#104`）、`3ea350b`（`#105`）、`5a9b33f`（`#106`）、`f621352`（`#107`）、`2611bd9`（`#108`）、`0c9cf6f`（`#109`）、`29c4a1b`（`#112`）、`6afd8e0`（`#111`）、`4bcc75c`（`#117`）、`da94222`（`#124`）、`c53817f`（`#114`）、`1b3067d`（`#118`）、`3a4e0bb`（`#110`）、`86db08f`（`#125`）、`70728f2`（`#128`）、`1193806`（`#129`）、`4e05156`（`#130`）。
- **草稿栈取代说明**：旧的自我意识 Draft PR 栈 `#119`/`#122`/`#127`/`#131`/`#132`/`#133` 随后在 `#143` 中被正式替代并关闭。

</details>
