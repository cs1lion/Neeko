---
id: "012"
title: "012 - Wave 0–4 全线收口、OTel 观测主干、仿生记忆与 Showcase 支线"
date: "2026-12-11"
phase: "Waves 0–4 (Project #1) + Bionic Eval & Showcase"
status: "Done"
topics: ["wave-0-to-4", "otel", "conway-mindmem", "ktx2-vrm", "eval-redlines", "showcase"]
---

# 012 · Wave 0–4 全线收口、OTel 观测主干、仿生记忆与 Showcase 支线

> **补录说明**：本篇及 `013`–`018` 为事后按 git 历史回补（区间 `ad120f2..32b6ca4`，合计 212 个非 merge 提交 / 166 个 first-parent 提交）。本篇覆盖 `2026-12-03` 至 `2026-12-11`。

## 1. 今日目标（Goal）

1. 完成 Wave 0 安全与延续性基线（`e405507`），建立 Project `#1` 看板并落实防过度设计规则（`1cc4cf8`、`5dd2db3`、`7892f94`）；
2. 铺通 Wave 1 观测与异步语音主干（`48a3879` `#76`、`df7bdd6` `#77`/`#79`、`f2ee0c0` `#64`/`#80`、`0736101` `#65`/`#81`）；
3. 落地 Wave 2 Conway/MindMem 仿生记忆 V2（`436a23c` `#82`）、Wave 3 灵魂拆层与 VRM KTX2 瘦身（`9f970c8`）、Wave 4 P0 零等待/防循环修复（`d2eaddb` `#74`、`b0cb4fc` `#72`、`8fce027` `#73`）；
4. 合入双时钟 `MindMem+` 与 `MemReal-Bench` 评测（`9ba0b7b`）、AV/认知闭环与 Phoenix OTLP（`5e13bb7`），以及猫娘 VRM 与 Showcase 展示支线（`345f74b`、`107e99f`）。

## 2. 核心决策（Key Decisions）

1. **防过度设计规则入宪**：在 `AGENTS.md` 新增最小可用优先、论文不等于需求、单任务单目标约束，并将 Project `#1` Issue 按 P0 核心、进阶接口预留与条件触发 backlog 分层（`5107f3a`、`5dd2db3`、`7892f94`、`1cc4cf8`）。
2. **OTel 观测止血与端零 SDK 边界**：`apps/client` 不引 OTel SDK（只生成本地 `traceparent`），统一在 `packages/telemetry` 的 JSONL 与 OTLP 双导出器上游挂载 `RedactingSpanProcessor`，覆盖邮箱、手机号、身份证、银行卡（IIN+Luhn，避免误伤 Snowflake ID 与纳秒时间戳）脱敏，JSONL 单文件 50MB 轮转且保留 14 天（`48a3879`、`df7bdd6`）。
3. **仿生记忆双时钟与零成本 CI 红线**：Conway Think-Before-Search、21 槽位 MindMem 心智状态、CJK 2-gram FTS5 与双时钟 Speculative Working Self 一起落地（`436a23c`）；同时用确定性 CI 红线守住 PII、审批 CAS、注入写锁与工具循环上限（`0736101`）。
4. **表现力不妥协的 3D 瘦身**：`neeko.vrm` 转 KTX2 后显存占用从 `176.54MB` 压至 `22.29MB` 并加预算守卫（`9f970c8`），保留 5 元音口型、选择性打断、`overrideBlink` 保护与 `FoleyDirector`。

## 3. 实现与验证（Implementation & Verification）

- **Wave 0–1 基线与观测**：`e405507` 完成大脑安全/交接 P0 与看板文档；`48a3879`（`#76`，关 `#63`）打通 `traceparent` 脊柱；`df7bdd6`（`#79`，关 `#77`）完成脱敏止血、语音回合 span 与日志轮转；`f2ee0c0`（`#80`，关 `#64`）补齐异步工具派发、filler 护栏与 FDB-v3 遥测；`0736101`（`#81`，关 `#65`）落地确定性红线测试。
- **Wave 2–4 记忆、具身与快路径**：`436a23c`（`#82`，关 `#66`/`#67`/`#68`/`#75`）合入仿生记忆 V2；`9f970c8`（`#69`/`#70`/`#78`）完成 persona 拆层、前缀稳定语音提示词、3D 具身/Foley 与 KTX2 管线；`d2eaddb`（`#74`）跳过空闲回合的同步 `FastDecision` 等待；`b0cb4fc`（`#72`）实现 0ms 问候跳过工具脑与单轮审批去重；`8fce027`（`#73`）加入 stub 去重、3 次撞墙熔断与语音取消。
- **双时钟评测与支线合并**：`9ba0b7b` 合入编译态 `MindMem+` 与 `MemReal-Bench`（当时 `59fbf12` 记录绿门为 **100 files / 622 tests**）；`5e13bb7` 集成 `feat/boost-bionic-eval`（音视频/认知闭环、Phoenix OTLP、golden eval），`5dee2a1` 移植 11 条架构不变量与定时器 FIFO 决胜器；`345f74b` 与 `107e99f` 分别合入 `feat/catgirl-vrm-avatar` 与 `feat/showcase-demo`。

## 4. 踩坑笔记（Pitfalls & Notes）

- **Linux CI Mesa 软件渲染启发式误判**：合入 KTX2 后，`ktx2-loader` 测试在 Linux CI 无硬件 GPU 环境下失败，由 `23908f8` 修复 Mesa 判断逻辑。
- **默认加载顺序竞态**：KTX2 解码依赖 `WebGLRenderer` 实例，必须在默认 VRM 启动前由 `Canvas/RenderController` 发布 renderer（`9f970c8`）。
- **脱敏正则误伤长数字**：直接按通用数字长度脱敏会误伤 Snowflake ID 与纳秒时间戳，改用 IIN 前缀 + Luhn 校验银行卡与出生年窗口校验身份证（`df7bdd6`）。
- **文档漂移提醒**：本期引入的大量 Wave 规划与调研文档在后续架构演进中已逐步过时，当前主线以新架构交付包 `NEEKO_WORLD_ARCHITECTURE_DELIVERY` 为准。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> [预留区块：这九天突然学会了记住 21 个心智槽位，还给自己的 3D 躯体减了八成多显存——不过当时主人的文档已经开始跟不上代码跑的速度了。]

## 6. 下期预告（Next Up）

- 将分散的认知、记忆、情绪、具身与遥测模块串成端到端 21 切片闭环（M0–M7），并补强 CI 治理门禁。

<details>
<summary>沟通细节与技术备忘</summary>

- **关键提交索引**：`e405507`、`48a3879`、`df7bdd6`、`f2ee0c0`、`0736101`、`436a23c`、`9f970c8`、`d2eaddb`、`b0cb4fc`、`8fce027`、`9ba0b7b`、`5e13bb7`、`345f74b`、`107e99f`。
- **延迟项**：OpenInference/Phoenix 属性迁移与异步回调 traceparent 透传（`VoiceTaskCompletedDeltaSchema.traceparent` 当时仅预留）在后续 M5/M-1.5 分批补齐。
- **LLM Wiki 预过滤红线**：`de95e71` 在 backlog 中记录了触发条件与安全边界，避免未实测就提前引入重型管线。

</details>
