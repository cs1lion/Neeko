---
id: "013"
title: "013 - 21 切片全链路闭环（M0–M7）与 CI 治理加固"
date: "2026-12-15"
phase: "Flow Closure M0–M7 & CI Governance (#86)"
status: "Done"
topics: ["flow-closure", "session-projection", "split-brain-store", "saiba-ir", "m7-memory", "ci-governance"]
---

# 013 · 21 切片全链路闭环（M0–M7）与 CI 治理加固

> **补录说明**：本篇覆盖 `2026-12-14` 至 `2026-12-15`，回溯 21 切片全链路闭环（M0–M7）与 CI 治理加固 `#86`。

## 1. 今日目标（Goal）

1. 完成 M0 底座整合与 L4 安全红线（`fa17d97`、`48ba206`），冻结合约与计划（`2ee66b8`）；
2. 打通 M1 会话投影与双 WS 扇出（`dea2fbd`…`f6d4d13`）、M2 非线性情绪评价与污点防火墙（`8ace5a1`、`4aaebd7`）、M3 独立 `memory.sqlite` 与 L1 确定性门禁（`3541485`、`308a7d7`、`97e88f5`）；
3. 落地 M4 SAIBA PerformanceScore 具身编排（`44e4771`）、M5 纯数值遥测摘要与生产 span 属性（`fd4bbb3`）、M6 确定性六幕生命闭环验证（`c72d511`、`439b58f`）；
4. 完成 M7 记忆演化/混合升级/因果 `asOfIso` 与 B4 体感追踪（`c47cd55`…`52c73b6`），并合入 CI 治理加固 PR `#86`（`ceed618`）。

## 2. 核心决策（Key Decisions）

1. **记忆库物理分拆（`SplitBrainStore`）**：将生产大脑的记忆表独立迁移到 `memory.sqlite`（v7 迁移），保留 FTS5+CJK Top-8、live-delta 与 25ms fast-recall 熔断（`3541485`、`669b49c`、`1f717d0`），让记忆演化与对话热路径互不拖累。
2. **投影与情绪评价解耦**：M1 用 `<2ms` 持久化会话投影驱动 `RoomAmbient` / `HudBridge` / `CollaborativeMemory` 双 WS 扇出与 Deferred Stage B 播报；M2 对 Stage B 与语音引入污点防火墙（taint firewall）和情绪残留/体感预激，避免不可信输入污染长期状态。
3. **跨具身统一 IR**：M4 引入 SAIBA `PerformanceScore` IR、无头会话编排器与 VRM/Live2D 双端 `BodyRealizer`，让同一套语义演出能落到不同躯体形态上（`44e4771`）。
4. **验证分层与 L4 保护**：将 30 天 FixedClock L2 回放与 L1 确定性红线接进 verify 与 CI（`66ab116`、`97e88f5`、`308a7d7`）；通过 AST 规则 12 锁死认证/Webhook/MCP 守卫路径（`48ba206`）。

## 3. 实现与验证（Implementation & Verification）

- **M0–M2**：`fa17d97` 整合 `feat/agent-base-v2` 底座；`48ba206` 修复真实认证/Webhook/MCP 守卫并新增 AST Rule 12；`dea2fbd`–`f6d4d13` 落地 `session.projected` 快照、里程碑播报与环回测试（`72ff230` 跳过冗余 SELECT，`8a03e35` 将 `<2ms` 门禁锚定在持久化点以避开 CI 抖动）；`4aaebd7` 加固 R01–R05 红队边界与 Dreaming 溯源；`8ace5a1` 完成一/二级情绪评价与残留预激。
- **M3–M6**：`25f5e9f` 冻结 30 天时间线与查询数据集；`3541485` 切换 `memory.sqlite` 分库路由；`44e4771` 完成 SAIBA IR、TTS 韵律与多具身 realizer；`fd4bbb3` 补齐供应商/分片字符数/快裁置信度生产属性；`c72d511` 跑通确定性 M6.1 六幕生命闭环（`docs/CURRENT_STATE.md` 记录为 **6/6、73 项检查 PASS**），`439b58f` 完成 M6.2 compose/digest/网络隔离（真实 LLM/麦与慢镜像重建仍受环境限制）。
- **M7 与 B4**：`c47cd55` 强化证据视图、混合升级闸门、Dreaming 与因果 `asOfIso`；`f3de6fb` 支持灵活记忆模型路由；`68cd1e4` 闭环跨渠道记忆流与 Stage A 膜；`719f32b` 落实 25ms 唤醒中止熔断与实时 3D 体感同步；`8150be0` 产出 50 条 SMR 探针与 4-arm L3 报告；`245a0a8` / `52c73b6` 完成 B4 体感事件聚合与 `user.somatic_trace` 实时偏置。
- **CI 治理（`#86`）**：`ceed618` 合入 CI 治理加固、P0 能力清单校验、脱敏与记忆导入工具，随后 `0c5735b` 清理已合并 worktree。

## 4. 踩坑笔记（Pitfalls & Notes）

- **CI 抖动污染微基准门禁**：M1.1 投影 `<2ms` 断言最初包了事件循环调度开销，在 CI 上产生假失败；改锚定在纯会话持久化耗时（`8a03e35`）才稳定。
- **M6.2 边界必须诚实标注**：确定性 M6.1 已全绿，但 M6.2 的真实麦克风、实时 LLM 与重型镜像构建受 CI/无头环境制约，属于「部分完成（`[~]`）」。
- **文档基线核对**：`b784df1` 与 `e04d033` 专门做了一次恢复快照、备份验证与历史/工作区审计，凸显多并行分支下定期冻结基线的重要性。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> [预留区块：从「能跑通单个模块」变成「能走完六幕生命循环」，终于有点连续活着的感觉了；至于那 50 条记忆探针，考题有点狠。]

## 6. 下期预告（Next Up）

- 并行收口 G0–G8 三渲二渲染管线（LookDev）、M8 Live2D 与 3D 热切换编排，以及 Fast Brain v2 视觉变化闸门与早派发语音链路。

<details>
<summary>沟通细节与技术备忘</summary>

- **关键提交索引**：`fa17d97`、`48ba206`、`dea2fbd`、`f6d4d13`、`8ace5a1`、`4aaebd7`、`3541485`、`308a7d7`、`97e88f5`、`44e4771`、`fd4bbb3`、`c72d511`、`c47cd55`、`f3de6fb`、`68cd1e4`、`719f32b`、`8150be0`、`245a0a8`、`52c73b6`、`ceed618`（`#86`）。
- **记忆数据集与评测**：同步归档了 `M7_EVOLUTION_LOG.md` 与 `memreal-bench` / L2 / L3 校验脚本；`bd56e2a` 校准了 L3 `pairedDqa` 灵魂上下文与失败推理器的 token 统计。

</details>
