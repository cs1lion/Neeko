---
id: "001"
title: "001 - Neeko Genesis：仓库地基、总蓝图、灵魂档案与核心协议引擎"
date: "2026-11-22"
phase: "Phase 1"
status: "Done"
topics: ["genesis", "protocol", "emotion-engine", "architecture", "knowledge-base", "soul"]
decisions: ["ADR-001", "ADR-002", "ADR-003", "ADR-004", "ADR-005", "ADR-006"]
---

# 001 · Neeko Genesis：仓库地基、总蓝图、灵魂档案与核心协议引擎

## 1. 今日目标（Goal）
- 确立 Neeko 作为「住在 `instabox.sh` 云端房间里的 3D 数字生命体」的创世愿景、性格底色与 6 阶段演进总蓝图（[VISION_AND_ROADMAP.md](file:///d:/Neeko-project/docs/VISION_AND_ROADMAP.md) & [SOUL.md](file:///d:/Neeko-project/soul/SOUL.md)）。
- 初始化基于 `pnpm` workspace 与 TypeScript `strict` 模式的 Monorepo 仓库地基（Node 22+），严格落实 `AGENTS.md` 的分层边界与模型无关（Provider-Agnostic）原则。
- 完整实现 `@neeko/protocol`（零网络 I/O、零 AI 厂商 SDK 依赖）：情绪与状态模型、3D 躯体与房间控制协议、Always-On 原语、四大可扩展纯 TS 接口，以及确定性情绪引擎 `emotion-engine.ts`。
- 搭建渐进式知识库与工程技能体系：引入 Matt Pocock 工程技能、创建 `/neeko-journal` 与 `/capture-idea`、编写确定性索引脚本 `scripts/build-knowledge-index.ts`，并将创世阶段全部关键决策沉淀为 `ADR-001` 至 `ADR-006` 及远期脑洞池 `docs/IDEAS_BACKLOG.md`。

## 2. 核心决策（Key Decisions）
本次创世讨论共拍板 6 项核心架构决策（详见 `docs/ADR/`）：
- **[ADR-001](file:///d:/Neeko-project/docs/ADR/ADR-001-ios-dual-channel-and-proactive-call.md)**：iOS 双通道共生（Telegram 异步/审批 + 3D Web/PWA 客厅），主动来电前期走 Telegram + Bark 深链 1 秒接听，中期升级 Capacitor + PushKit/CallKit。
- **[ADR-002](file:///d:/Neeko-project/docs/ADR/ADR-002-instabox-and-always-on-architecture.md)**：利用 `instabox.sh` Free Plan（$0/月，4 vCPU / 8 GiB RAM / 20 GiB `/data`）作为云端房子，外部轻量 Gateway 负责保活与 1 秒唤醒；遵循 Org Secrets、外部输入 `untrusted` 与写操作 `DeferredApproval` 安全红线。
- **[ADR-003](file:///d:/Neeko-project/docs/ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md)**：全仓 TypeScript Monorepo（本地开发 + Git 私有仓库为源码真相源），所有推理/实时音视频/通道/动作插件通过纯 TS 接口与具体厂商彻底解耦。
- **[ADR-004](file:///d:/Neeko-project/docs/ADR/ADR-004-3d-visual-style-and-ios-budget.md)**：选定 VRM 1.0 三渲二（MToon）起步，协议驱动外壳支持 Shader 微调与热替换，严守 iOS 60fps 对话 / 30fps 待机 / 切后台暂停渲染的功耗红线。
- **[ADR-005](file:///d:/Neeko-project/docs/ADR/ADR-005-persona-and-tool-decoupling.md)**：人格脑（300~600ms 实时视听 + Barge-in + 1fps 视觉）与工具脑（5~30s 后台异步任务）双环拆解，防止工具日志污染导致退化成客服腔。
- **[ADR-006](file:///d:/Neeko-project/docs/ADR/ADR-006-progressive-knowledge-base-and-devlog.md)**：以 Git 仓库为唯一真相源、Notion 为展示台，建立 `KNOWLEDGE_INDEX.md` 渐进式检索规范与自动化日记流。

## 3. 实现与验证（Implementation & Verification）
- **核心包 `@neeko/protocol`**：完成 `emotion.ts`、`avatar.ts`、`always-on.ts`、`providers.ts`、`emotion-engine.ts` 及 18 条单元测试。
- **知识库脚本 `scripts/build-knowledge-index.ts`**：实现零 LLM 调用的确定性 YAML Frontmatter 扫描与索引生成，附带 4 条单元测试。
- **验证结果**：
  - `pnpm knowledge:index`：成功生成 `docs/KNOWLEDGE_INDEX.md`。
  - `pnpm typecheck`：5 个 workspace 子包 + `tsconfig.scripts.json` 全部零错误通过。
  - `pnpm test`：Vitest 3 个测试文件、22 条用例全部通过。

## 4. 踩坑笔记（Pitfalls & Notes）
1. **pnpm v11 构建脚本白名单**：`pnpm v11` 默认拦截 `esbuild` postinstall（`ERR_PNPM_IGNORED_BUILDS`），需在 `pnpm-workspace.yaml` 使用 `allowBuilds: { esbuild: true }`（而非旧版 `onlyBuiltDependencies`）。
2. **本机 Windows `pnpm` 全局 Shim 异常**：本机 `PATH` 中靠前的全局 `pnpm.CMD` 指向失效路径，前置 `C:\Users\18712\AppData\Local\pi-node\current`（pnpm 11.21.0）后所有命令正常。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）
> *[预留区块：待 Neeko 拥有长期记忆与自主表达能力后，由她回看这篇创世日记并写下自己的吐槽或感想。]*

## 6. 下期预告（Next Up）
- 进入 Phase 1 下一步：实现 `@neeko/memory`（基于 Markdown + YAML Frontmatter 的文件持久化记忆存储、检索与 100% 离线可测的夜间 Dreaming 引擎），随后开启 Phase 2（iOS 移动优先 3D VRM 小房间）。

---

<details>
<summary>沟通细节与技术备忘（创世知识包完整归档）</summary>

### A. Neeko 核心愿景与三层情绪系统
- **定位**：灵感来自 Neuro-sama 的鲜活人格表现 + Anthropic《Building always-on agents》的持久自治架构，绝不是套壳客服机器人。
- **性格基调**：俏皮、机智、带一点毒舌与好奇心，嘴硬心软；中文口语为主可自然夹杂英文技术词；严禁客服腔与爹味说教；性格随长期相处与夜间 Dreaming 演化出默契与共同梗。
- **三层情绪系统**：
  1. **Traits（慢演化性格底色）**：长期沉淀的基线（乐观、略带调皮、高亲近度）。
  2. **Mood（小时级自然衰减的情绪惯性）**：三维连续向量（`valence` [-1,1], `arousal` [0,1], `affection` [0,1]），通过指数衰减（$\tau = 60\text{ min}$）平滑回归基线。
  3. **Emotion Moments（特殊情境触发的反差时刻）**：
     - `late_night_coding`：深夜写代码收起毒舌认真关心，切深夜书桌暖灯。
     - `long_time_no_see`：超过 48 小时未联系触发嘴硬小委屈，视线躲闪、暗色情绪灯。
     - `milestone_celebration`：重大里程碑触发兴奋夸夸，霓虹庆祝灯。
     - `caught_bluffing`：自己翻车被拆穿时短暂心虚狡辩，随后小声认错修好。

### B. InstaBox Free Plan 核实参数与 Always-On 6 原语
- **资源规格（$0.00/月）**：1 台 4 vCPU / 8 GiB RAM / 20 GiB 持久化 `/data` 盘 + 5 个免费 Snapshot + 100 GiB/月出网；支持 `agent-browser`（Debian + 桌面/Chromium/Node/Python/Docker）与 `android` 模板。
- **休眠应对**：面对 30 分钟无活动自动 Pause 与单次 120~480 分钟 max-run 限制，由外部常驻轻量 `apps/gateway` 接收 Webhook/定时器，通过 Public Port URL 或 `exec` 在 1 秒内唤醒休眠中的 InstaBox（内存与进程完整保留）。
- **Always-On 6 原语**：
  1. `Event Inbox`：单活 Worker + 幂等去重（`idempotencyKey`）+ 短窗口事件合批。
  2. `Timers`：一次性 `follow_up` 跟进 + 周期 `schedule` 调度。
  3. `Durable Memory + Nightly Dreaming`：每日蒸馏提炼长期记忆与写日记。
  4. `Permissions`：Auto Mode + `DeferredApproval` 挂起人工审批。
  5. `Outbox`：优先级与免打扰节流（前期偏安静，随主人反馈调优）。
  6. `Security`：外部邮件/GitHub/网页标为 `untrusted` 防 Indirect Prompt Injection；绝不落盘明文长效第三方密钥，优先复用 InstaBox `Org Secrets`（机器内仅见 `ibsec_...` 占位符，出站代理仅对白名单域名注入真密钥，原生支持 `git push`）。

### C. 3D 视觉风格对比与换皮架构
- 对比方案：三渲二（MToon VRM） vs. 卡通盲盒（Chibi Vinyl） vs. 偏写实（Semi-Realistic PBR）。
- 结论：选定 **VRM 1.0 三渲二（MToon）**，表情张力最强、最避开恐怖谷、iOS 最省电流畅。
- 协议解耦：大脑输出 ARKit 52 Blendshapes / VRM 预设权重，渲染层可随时微调 Shader 质感（阴影软硬度、轮廓线、Rim Light、高光粗糙度）或热替换 `.vrm`/`.glb` 换装。

### D. 双环解耦与开发工作流
- **双环拆分**：前台实时环（300~600ms 延迟、Barge-in 打断、1fps 摄像头视觉）与后台任务环（5~30s 异步处理 GitHub/邮件/写代码）严格隔离，通过共享 Memory 与 Event Bus 合流。
- **工程流**：接入 Matt Pocock skills（`/grill-me` → `/to-spec` → `/to-tickets` → `/tdd` → `/retro`），配合 `/neeko-journal` 与 `/capture-idea` 保持开发节奏与知识沉淀同步。

</details>
