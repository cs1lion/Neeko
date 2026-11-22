---
id: "ADR-002"
title: "InstaBox 免费云端房子与 Always-On 架构"
date: "2026-11-22"
status: "active"
superseded_by: null
topics: ["instabox", "always-on", "security", "secrets", "inbox", "dreaming"]
---

# ADR-002: InstaBox 免费云端房子与 Always-On 架构

## Context
- Neeko 需要一个持久化、有桌面与文件系统、能运行代码与浏览器的云端“房子”，同时尽量压低长期运行的服务器成本。
- 经核实，`instabox.sh` Free Plan 为 **$0.00/月**：提供 1 台 **4 vCPU / 8 GiB RAM / 20 GiB 持久化 `/data` 盘 + 5 个免费 Snapshot + 100 GiB/月出网流量**，支持 `agent-browser`（Debian + 桌面/Chromium/Node/Python/Docker）和 `android` 模板。
- 免费版存在 **30 分钟无活动自动 Pause** 与 **单次 120~480 分钟 max-run** 限制，不能直接作为公网常驻 Webhook 入口。
- 同时，Always-On Agent 在云端运行必须防范密钥泄露与间接提示词注入（Indirect Prompt Injection）。

## Decision
1. **边缘唤醒拓扑（Gateway + InstaBox）**
   - 将极轻量的 `apps/gateway` 部署在外部常驻节点，负责接收 IM Webhook、外部定时器触发与实时音视频桥接。
   - `apps/brain` 住在 `instabox.sh` 内；平时休眠零开销且完整保留内存与进程，需要时由 `apps/gateway` 访问其 Public Port URL 或发送 `exec` 在 **1 秒内自动唤醒**。
2. **安全红线与零信任边界**
   - **绝不在本地 VM 磁盘存放明文第三方长效密钥**。优先复用 InstaBox 原生 `Org Secrets`（机器内仅见 `ibsec_...` 占位符，出站代理仅对白名单域名注入真密钥，原生支持 `git push`）+ `apps/gateway` 策略代理层。
   - 所有外部写操作/高危动作（发邮件、合并 PR、改线上站点等）强制生成 `DeferredApproval` 挂起等待人工审批。
   - 所有外部邮件、GitHub Issue/PR、网页内容在进入 Inbox 时一律标记 `trustLevel: "untrusted"`，仅作数据不作指令。
3. **Always-On 6 大核心原语**
   - **Event Inbox**：单活 Worker（Single-Active Worker）+ 幂等去重 + 短窗口事件合批。
   - **Timers**：支持一次性 `follow_up` 跟进与 `schedule` 周期调度。
   - **Durable Memory + Nightly Dreaming**：持久文件记忆、夜间蒸馏提炼默契与自动写日记。
   - **Permissions**：Auto Mode 边界控制 + Deferred Tool Calls 审批挂起。
   - **Outbox 节流**：按优先级与免打扰策略节流输出（前期偏安静，随主人反馈调优）。

## Consequences
- 以接近零固定基础设施成本跑通具备完整云端桌面与浏览器能力的数字生命体。
- Gateway 与 Brain 职责清晰解耦，即使未来迁移出 InstaBox，只需替换 Wake Controller 与 Secret Proxy 适配层。
