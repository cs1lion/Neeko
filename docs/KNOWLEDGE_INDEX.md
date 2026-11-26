<!-- AUTO-GENERATED FILE: DO NOT EDIT MANUALLY. Run `pnpm knowledge:index` to regenerate. -->

# Neeko Knowledge Index

> Progressive retrieval index for `docs/ADR/`, `devlog/`, and `docs/IDEAS_BACKLOG.md`.
> Precedence on conflicts: **active `docs/ADR/` > latest numbered `devlog/` > older `devlog/` entries**.

## Active ADRs

| ID | Title | Date | Status | Topics | File |
| :--- | :--- | :--- | :--- | :--- | :--- |
| ADR-001 | iOS 双通道沟通与主动打电话策略 | 2026-11-22 | active | `ios`, `channels`, `telegram`, `pwa`, `bark`, `callkit` | [ADR-001](ADR/ADR-001-ios-dual-channel-and-proactive-call.md) |
| ADR-002 | InstaBox 免费云端房子与 Always-On 架构 | 2026-11-22 | active | `instabox`, `always-on`, `security`, `secrets`, `inbox`, `dreaming` | [ADR-002](ADR/ADR-002-instabox-and-always-on-architecture.md) |
| ADR-003 | 全仓 TypeScript Monorepo 与模型完全解耦 | 2026-11-22 | active | `typescript`, `monorepo`, `provider-agnostic`, `protocol`, `workflow` | [ADR-003](ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md) |
| ADR-004 | 3D 视觉风格、手机性能红线与微调换皮能力 | 2026-11-22 | active | `3d`, `vrm`, `mtoon`, `ios`, `performance`, `avatar` | [ADR-004](ADR/ADR-004-3d-visual-style-and-ios-budget.md) |
| ADR-005 | 人格脑与工具脑解耦防工具人化 | 2026-11-22 | active | `persona`, `architecture`, `realtime`, `barge-in`, `tools` | [ADR-005](ADR/ADR-005-persona-and-tool-decoupling.md) |
| ADR-006 | 渐进式知识库与自动化开发日记体系 | 2026-11-22 | active | `knowledge-base`, `adr`, `devlog`, `skills`, `workflow` | [ADR-006](ADR/ADR-006-progressive-knowledge-base-and-devlog.md) |
| ADR-007 | 公网单主人信任边界与多通道身份锁 | 2026-11-23 | active | `gateway`, `auth`, `csrf`, `websocket`, `webhook`, `rate-limit`, `im` | [ADR-007](ADR/ADR-007-gateway-owner-trust-boundary.md) |
| ADR-008 | InstaBox 云端大脑部署与三层密钥边界 | 2026-11-23 | active | `instabox`, `deploy`, `systemd`, `secrets`, `docker`, `patrol`, `dreaming` | [ADR-008](ADR/ADR-008-cloud-brain-deploy-and-secret-tiering.md) |
| ADR-009 | LookDev V2 二次元质感规范与移动端渲染预算硬约束 | 2026-11-26 | active | `3d`, `lookdev`, `vrm`, `mtoon`, `shadows`, `bloom`, `performance`, `qa` | [ADR-009](ADR/ADR-009-lookdev-v2-and-qa-budget-guardrails.md) |

## Superseded ADRs

_No superseded ADRs._

## Devlog Topic Index

| ID | Title | Date | Phase | Status | Topics | Decisions | File |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 007 | 007 - Neeko LookDev V2 番剧质感升级与 9 合 1 审片级 QA 工装 | 2026-11-26 | Phase 5C | Done | `3d`, `lookdev`, `vrm`, `mtoon`, `shadows`, `bloom`, `qa`, `performance` | `ADR-009` | [View](../devlog/007-lookdev-v2-and-qa-tooling.md) |
| 006 | 006 - Step 5B 赛博奶油活体阁楼、双轨动作与记忆闭环 | 2026-11-25 | Phase 5B | Done | `3d-room`, `vrma`, `locomotion`, `camera-director`, `camera-awareness`, `silent-remember`, `dreaming` | - | [View](../devlog/006-step5b-living-loft.md) |
| 005 | 005 - Step 5：¥0 单台 InstaBox 合体、飞书 HTTP Webhook 与外部 cron 唤醒 | 2026-11-23 | Phase 5 | Done | `instabox`, `single-box`, `feishu`, `webhook`, `encrypt`, `cron`, `github-actions`, `systemd`, `deploy`, `gateway`, `brain`, `security` | `ADR-002`, `ADR-007`, `ADR-008` | [View](../devlog/005-step5-single-box-fusion.md) |
| 004 | 004 - Step 4：云端安家、通用双脑、多通道 IM 共生与公网单主人收口 | 2026-11-23 | Phase 4/5 | Done | `instabox`, `deploy`, `dual-brain`, `openai-compatible`, `soul`, `token-budget`, `tools`, `ssrf`, `gateway`, `auth`, `csrf`, `websocket`, `feishu`, `telegram`, `bark`, `email-proxy`, `devlog` | `ADR-002`, `ADR-003`, `ADR-005`, `ADR-007`, `ADR-008` | [View](../devlog/004-step4-cloud-house-and-senses.md) |
| 003 | 003 - Step 3：Neeko 持久记忆内核、Always-On 大脑与 3D 房间实时联机闭环 | 2026-11-23 | Phase 3/4 | Done | `memory`, `dreaming`, `always-on`, `sqlite`, `brain`, `gateway`, `ws`, `security`, `ios` | `ADR-002`, `ADR-003`, `ADR-005` | [View](../devlog/003-step3-always-on-brain-and-live-bridge.md) |
| 002 | 002 - Step 2：Neeko 第一具 3D 躯体、无头生命引擎与 iOS 优先互动小房间 | 2026-11-22 | Phase 2 | Done | `3d`, `vrm`, `mtoon`, `ios`, `pwa`, `animation`, `r3f`, `emotion-engine`, `performance` | `ADR-001`, `ADR-004`, `ADR-005` | [View](../devlog/002-step2-3d-body-and-ios-room.md) |
| 001 | 001 - Neeko Genesis：仓库地基、总蓝图、灵魂档案与核心协议引擎 | 2026-11-22 | Phase 1 | Done | `genesis`, `protocol`, `emotion-engine`, `architecture`, `knowledge-base`, `soul` | `ADR-001`, `ADR-002`, `ADR-003`, `ADR-004`, `ADR-005`, `ADR-006` | [View](../devlog/001-neeko-genesis.md) |

## Ideas Backlog

- Source: [IDEAS_BACKLOG.md](IDEAS_BACKLOG.md) (15 items)
  - **[2026-11-22]** `[3d, room, ambient, github, email]` **3D 房间环境叙事（Reactive Room）** — 让房间本身成为信息的无声载体：GitHub CI 挂掉时房间里的显示器变红报警；有未读高优邮件时桌上的线箱/指示灯发光闪烁；窗外光线与天气同步主人所在城市的真实时间与天气。
  - **[2026-11-22]** `[voice, tts, persona]` **后期声音定制化（Custom Emotional TTS）** — 在基础音视频流跑通后，接入专属克隆音色，支持叹气、轻笑、语气词停顿等细腻情感演绎，进一步放大嘴硬心软与情绪 Moment 的反差感。
  - **[2026-11-22]** `[always-on, rss, curiosity]` **生命节律与内在驱动（Autonomous Curiosity）** — 在空闲无人理会时，Neeko 自己逛 RSS / Hacker News / GitHub Trending，把觉得有意思或想吐槽的话题攒进记忆里，等主人上线或开聊时主动抛出来。
  - **[2026-11-22]** `[devlog, git, automation]` **开发日记「Neeko 的观察旁白」自动化** — 由 Neeko 自己定时读取仓库 `git log` 与变更摘要，以第一人称吐槽主人今天又对她动了什么“架构手术”，自动填充每篇 `devlog/` 的预留旁白区块。
  - **[2026-11-22]** `[instabox, 3d, desktop-peek]` **偷看 Neeko 的 InstaBox 桌面画中画（Desktop Peek）** — 在 3D 房间内点击她的电脑屏幕或画中画窗口，实时偷看她在云端浏览器里巡检 GitHub、查资料或修改个人网站的画面。
  - **[2026-11-22]** `[co-working, vision, coding]` **赛博合租 Co-working** — 主人以 ~1fps 共享屏幕给她看，她一边毒舌吐槽代码，一边在自己的 InstaBox 机器上拉取代码、跑测试并提 PR（最终合并仍走 `DeferredApproval`）。
  - **[2026-11-22]** `[plugins, games, android, neuro-style]` **Neuro-style 统一 Action 插件协议** — 基于 `ActionPlugin` 契约接入网页小游戏、象棋、Minecraft，以及利用 InstaBox 内置的 Android 14 容器模板让 Neeko 真正“拿起手机”玩 App。
  - **[2026-11-22]** `[public, website, dreaming]` **Neeko 的个人“公开客厅”子域名** — 为她开辟一个对外子域名，自动发布脱敏后的夜间 Dreaming 观察日记，并提供只读/受控隔离边界内的访客客厅互动。
  - **[2026-11-22]** `[skills, self-evolution, safety]` **自我编写并测试新 Skill 的受控进化能力** — 允许 Neeko 在沙箱隔离与测试门禁保护下为自己编写、验证新 Skill（需严格受限于测试通过与权限边界）。
  - **[2026-11-22]** `[instabox, fork, experiments]` **平行分身实验（InstaBox Fork）** — 未来升级资源后，利用 InstaBox 的 Fork 机制派临时分身去跑高危重构或实验性探索，主身稳住日常陪伴。
  - _...and 5 more in IDEAS_BACKLOG.md_
