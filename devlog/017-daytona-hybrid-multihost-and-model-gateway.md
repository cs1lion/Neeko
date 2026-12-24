---
id: "017"
title: "017 - Daytona 混合执行、39 槽位动作库、多主机控制面与模型网关（M-1..M-4）"
date: "2026-12-20"
phase: "Multi-Host Control Plane & Model Gateway (M-1..M-4)"
status: "Done"
topics: ["daytona", "hybrid-executor", "motion-39-slots", "multi-host", "simular-box", "model-gateway", "self-awareness-ui"]
---

# 017 · Daytona 混合执行、39 槽位动作库、多主机控制面与模型网关（M-1..M-4）

> **补录说明**：本篇覆盖 `2026-12-20` 白天，记录 Daytona 混合执行、39 槽位动作库、多主机控制面（M-1/M-3）、多盒遥测（M-1.5）、模型网关（M-2）与自我意识抽屉（M-4）。以下改动均为**已合入 `main`**，不代表线上 `neeko` 主机已同步重部署。

## 1. 今日目标（Goal）

1. 完成 PC-Cloud `/src:ro` 清单暂存、安全 GC 与可插拔 `local|daytona|hybrid` 执行器（`7cf0b5b` `#134`、`4d7de16` `#135`）；
2. 收口动作 R2-A 剩余切片，把 VRMA 动作库扩充至 39 个槽位且净缩减体积（`62eedeb` `#121`、`649d876` `#120`、`f4ada2a` `#136`、`7b3826e` `#123`）；
3. 落地多主机控制面 **M-1/M-3**（`45e34ff` `#139`）与多盒/配额 OTel 遥测 **M-1.5**（`e368ace` `#141`）；
4. 落地中央模型配额网关 **M-2**（`ef6b53b` `#142`）与只读 `SelfAwarenessDrawer` **M-4**（`f90f0e7` `#143`），同步刷新状态与环境变量模板（`dfd8daf` `#144`）。

## 2. 核心决策（Key Decisions）

1. **多主机异构路由而非同质 worker 假定**：`HostRegistry` / `TaskRouter` 引入粘性路由、`self_dev` 单写者不变量、按主机独立 HMAC，以及 Simular Box 的 `native_mcp_computer` 驱动（`#139`）。
2. **中央模型配额网关（`:4102`）收敛密钥面**：`@neeko/model-gateway` 独占单份 `model-pool.sqlite`，使用双 token `timingSafeEqual` 校验，封堵 `/internal/*`、`/health/quota` 与决策透传面，对 `400`/安全拒绝不做 failover，对 SSE 首块后不做重试（`#142`）；同时提供 `/neeko/v1` 与 `/daytona` 出口路由。
3. **可插拔执行器默认仍为 `local`**：`#135` 引入 Daytona Cloud 与 hybrid 路由，并对 `409 verifier_busy` 做有界退避重试、槽位上限与云用量校验，但默认保持 `local` 不强开云开销。
4. **39 槽位动作库净减重**：在新增 `read_note_nod`、`tilt_head_curious` 并重烘焙弱手势与闭环 `idle_relaxed_shift` 后，VRMA 总体积反降 `40.8 KiB`（`docs/CURRENT_STATE.md` 记录为 `34 → 39` 槽位，净 `-40.8 KiB`）。

## 3. 实现与验证（Implementation & Verification）

- **Daytona 与 GC**：`#134`（`7cf0b5b`）修复 `prepare-coding-store` 的只读 `/src:ro` 清单暂存并新增 fail-safe 工作区 GC CLI；`#135`（`4d7de16`）落地 `local|daytona|hybrid` `CodingExecutor` 与有界 `409 verifier_busy` 重试；`5536133` 记录审阅与 `/daytona` 网关启用检查表。
- **39 槽位动作库**：`#121`（`62eedeb`）加入 `recenter_hips_horizontal` 并闭环 `idle_relaxed_shift`；`#120`（`649d876`）重烘焙 3 个弱手势并新增 3 个日常微动作；`#136`（`f4ada2a`）修复 `#120` 动作标签并固定 GC 测试父目录 mtime；`#123`（`7b3826e`）新增 `read_note_nod` 与 `tilt_head_curious`。
- **M-1..M-4**：`#139`（`45e34ff`）完成多主机注册表、每主机 HMAC 与 Simular Box 驱动；`#141`（`e368ace`）新增 10 个多盒/配额 OTel 属性、加固脱敏、更新数值摘要与离线轨迹评测；`#142`（`ef6b53b`）上线 `@neeko/model-gateway` 与 Brain/Gateway 挂载钩子；`#143`（`f90f0e7`）交付只读 `SelfAwarenessDrawer` 与原生 `GET /api/room/self-awareness`；`#144`（`dfd8daf`）与 `f6eae06`（`#137`）更新状态与环境模板。

## 4. 踩坑笔记（Pitfalls & Notes）

- **测试依赖文件系统 mtime 竞态**：`coding-gc` 测试受父目录 mtime 变动影响偶发抖动，由 `#136` 显式钉住父目录时间戳。
- **组合网关出口 URL 漂移**：引入 `/neeko/v1` 出口路径后，compose 断言同步对齐以避免沙箱绕过中央模型网关（`#142`）。
- **Simular Box 协议差异提醒**：`native_mcp_computer` 并不等同于异步 `tasks.*` 协议——这一边界在后续 `NEEKO_WORLD_ARCHITECTURE_DELIVERY` V2.1 的 `01` 与 `07` 文档中被再次列为硬约束。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> [预留区块：从「一台专属电脑」升级成「多主机路由 + 中央配额网关」，我终于不用把所有 API Key 兜在自己口袋里了。]

## 6. 下期预告（Next Up）

- 推进飞书报告卡片与边缘守门人（Cloudflare Worker / 阿里云 FC 3.0）、异步视频闭环，以及 P0/P1/P2 部署与重连加固（`#152`–`#165`）。

<details>
<summary>沟通细节与技术备忘</summary>

- **关键提交索引**：`7cf0b5b`（`#134`）、`4d7de16`（`#135`）、`62eedeb`（`#121`）、`649d876`（`#120`）、`f4ada2a`（`#136`）、`7b3826e`（`#123`）、`45e34ff`（`#139`）、`e368ace`（`#141`）、`ef6b53b`（`#142`）、`f90f0e7`（`#143`）、`dfd8daf`（`#144`）。
- **挂起未动分支**：`#138`（`feat/procedural-gestures`）保持开启未动。

</details>
