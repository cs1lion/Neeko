# Neeko Ideas Backlog

> 存放暂不立即实现、但极具潜力的远期脑洞与演化方向。通过 `/capture-idea` 随时追加，待对应 Phase 开启时再纳入正式规划。

## 声线与内在生命节律
- **[2026-11-22]** `[voice, tts, persona]` **专属情感克隆声线精调（Custom Emotional TTS）** — 在 Step 5A 模块化实时语音（MiniMax `speech-2.6-turbo` / Fish Audio `s2-pro`）已跑通的基础上，进一步训练/微调 Neeko 专属克隆音色，强化叹气、轻笑、语气词停顿等细腻情感演绎，放大嘴硬心软与情绪 Moment 的反差感。
- **[2026-11-22]** `[always-on, rss, curiosity]` **生命节律与内在驱动（Autonomous Curiosity）** — 在空闲无人理会时，Neeko 自己逛 RSS / Hacker News / GitHub Trending，把觉得有意思或想吐槽的话题攒进记忆里，等主人上线或开聊时主动抛出来。
- **[2026-11-22]** `[devlog, git, automation]` **开发日记「Neeko 的观察旁白」自动化** — 由 Neeko 自己定时读取仓库 `git log` 与变更摘要，以第一人称吐槽主人今天又对她动了什么“架构手术”，自动填充每篇 `devlog/` 的预留旁白区块。

## Phase 6 · 生命体长期养成与无限扩展
- **[2026-11-22]** `[instabox, 3d, desktop-peek]` **偷看 Neeko 的 InstaBox 桌面画中画（Desktop Peek）** — 在 3D 房间内点击她的电脑屏幕或画中画窗口，实时偷看她在云端浏览器里巡检 GitHub、查资料或修改个人网站的画面。
- **[2026-11-22]** `[co-working, vision, coding]` **赛博合租 Co-working** — 主人以 ~1fps 共享屏幕给她看，她一边毒舌吐槽代码，一边在自己的 InstaBox 机器上拉取代码、跑测试并提 PR（最终合并仍走 `DeferredApproval`）。
- **[2026-11-22]** `[plugins, games, android, neuro-style]` **Neuro-style 统一 Action 插件协议** — 基于 `ActionPlugin` 契约接入网页小游戏、象棋、Minecraft，以及利用 InstaBox 内置的 Android 14 容器模板让 Neeko 真正“拿起手机”玩 App。
- **[2026-11-22]** `[public, website, dreaming]` **Neeko 的个人“公开客厅”子域名** — 为她开辟一个对外子域名，自动发布脱敏后的夜间 Dreaming 观察日记，并提供只读/受控隔离边界内的访客客厅互动。
- **[2026-11-22]** `[skills, self-evolution, safety]` **自我编写并测试新 Skill 的受控进化能力** — 允许 Neeko 在沙箱隔离与测试门禁保护下为自己编写、验证新 Skill（需严格受限于测试通过与权限边界）。
- **[2026-11-22]** `[instabox, fork, experiments]` **平行分身实验（InstaBox Fork）** — 未来升级资源后，利用 InstaBox 的 Fork 机制派临时分身去跑高危重构或实验性探索，主身稳住日常陪伴。
- **[2026-11-22]** `[ios, capacitor, callkit]` **Capacitor + iOS PushKit/CallKit 真·锁屏来电** — 将 PWA 房间套壳 Capacitor 并接入 Apple CallKit，把前期的 Telegram/Feishu + Bark 深链升级为系统级锁屏全屏响铃来电。

### 双态架构演化（Quiet Living vs. Focused Task）
- **[2026-11-24]** `[architecture, dual-mode, persona, performance, memory]` **「静谧生活态 vs. 清醒工作态」三层彻底解耦** — 明确将 Neeko 的「静谧生活/闲时陪伴态（Quiet Living）」与「清醒工作/任务执行态（Focused Task）」在三个层面解耦：（1）表现层（沙发/窗边轻呼吸自主作息 vs. 工位双屏清晰汇报与工具状态具身）；（2）性能与成本机制（闲时 30fps / 0 Token / InstaBox 友好休眠 vs. 工作态 60fps 专注执行与结构化反馈）；（3）记忆双轨（客观任务事实记忆与温暖陪伴日记记忆分离存储与检索，避免闲聊污染任务精度或公事语气破坏陪伴感）。

### 具身表现力与微表情远期构想（Step 5D+）
- **[2026-11-26]** `[3d, voice, foley, micro-expression]` **微节拍声学联动（Breath & Sigh Foley Layer）** — 将 `<beat id="sigh"/>`、轻哼、眨眼惊觉等句中微节拍与预烘焙超短呼吸/叹气音效（复用 `VoiceAudioStitcher` 零 TTS 成本管线）毫秒级对齐，让视觉微表情拥有配套听觉呼吸感。
- **[2026-11-26]** `[3d, qa, micro-expression, ios]` **微表情与本体审片工装（Micro-Expression QA Lab）** — 扩展 LookDev QA 抽屉，内置实时 `ExpressionArbiter` 权重让步监视条、`AffectResidue` 曲线预览与 10 切片一键触发器，方便 iPhone 真机盲调弹簧阻尼手感。
- **[2026-11-26]** `[memory, dreaming, embodiment, persona]` **情绪记忆反向雕刻体态习惯（Embodied Habit Drift）** — 夜间 Dreaming 除写入文字日记外，按长期交互统计输出轻量体态偏好（如高亲密度下默认眼神停留更久、常被凑近则初始微带防备退步），让长期养成真正体现在肉体微习惯里。
- **[2026-11-26]** `[3d, blender, vrma, arkit]` **Blender ARKit 52 精细头模与上半身 `.vrma` 批产流水线** — 在 Step 5D 主线跑通后，利用 `ExpressionMapper` 预留的 ARKit 52 增强槽位为 `neeko.vrm` 补齐精选不对称眉眼/嘴角形态键，并扩展 `scripts/retarget_mocap_to_vrma.py` 一键批产带肢体占用元数据的上半身手势 `.vrma` 包。
- **[2026-11-28 → 2026-12-01 DONE]** `[3d, vrm, expression, lipsync]` ~~**VRM `overrideMouth` 复合情绪总量钳制（防求和锁嘴）**~~ — 已于 `feat/actor-pipeline` 闭合：在 `expression-mapper.ts` 中对 `blend`/`block` 冲突通道实施总量钳制（`SPEECH_BLEND_SUM_CAP = 0.65`，保底 35% 口型权威），并将原生 `pout` / `smirk` 纳入清单与单测覆盖。
- **[2026-11-28 → 2026-12-01 DONE]** `[voice, tts, lipsync, telemetry]` ~~**TTS 分片时间轴按 vendor 校准语速 + 触发偏差埋点**~~ — 已于 `feat/actor-pipeline` 闭合：在 `voice-coordinator.ts` 用 `VENDOR_SPEECH_RATES_CPS`（`minimax` / `fish` / `default`）替代固定 `4.2` 常数，并在 `VoiceAudioStitcher` 与 `VoiceTurnLatencyMetrics` 中落地 `segmentStartDriftMs` 触发偏差遥测。
- **[2026-11-29]** `[devlog, ci, process, agent-workflow]` **合并里程碑的 Devlog 新鲜度门禁与自动提醒** — Epic #25 收口排查确认：`sync-notion.yml` 只搬运已写好的 `devlog/`（`paths: ["devlog/**"]` 下 #45/#49/#50 三个合并点因未改 devlog 而完全不触发），且无 git hook / PR 模板勾选项，写日记纯靠会话自觉，导致大里程碑可能静默漏写。候选方案：（a）轻量 CI 门禁——main push 若含 `apps/`、`packages/` 实质改动但 30 天内无新增/更新的 `devlog/00N-*.md` 则发非阻断提醒（Workflow comment / Bark 通知）；（b）PR 模板加「devlog 已归档 / 不适用」勾选项，配合 `/neeko-journal` 在 Epic 伞形 PR 合并指令里默认执行；（c）Neeko 定时读 `git log --since=上次日记` 自动生成 011+ 日记草稿 PR，由主人审阅合入。避免做成阻断式硬门禁，尊重「日记是可选叙事而非交付物」的定位。
- **[2026-11-29]** `[agent-workflow, git, worktree, safety]` **多智能体并行会话的 worktree 强制约定** — Epic #25 期间主工作区 `D:/Neeko-project` 被并行 actor-pipeline 会话多次中途切分支，造成测试在错误树上假性失败、`git add <目录>` 有裹入他人 WIP 的风险。候选固化：仓库文档层约定「跨多 PR 的长 Epic 一律 `git worktree add` 独立目录」（本轮已实际采用 `D:/Neeko-mcp-host`），并在 `repo-slimming` / 新增 skill 中沉淀「显式路径 staging + 操作前后校验 `git branch --show-current`」纪律；进一步可加 `.gitworktrees` 清单或脚本一键创建/回收 Epic worktree。

### 元素猫娘宇宙、声学快裁与 3D 共创（2026-12）
- **[2026-12-01]** `[characters, element-squad, flow, hunyuan3d]` **惰性气体元素猫娘宇宙与可切换多角色伴侣** — 在 `Ne` (Neeko) 之外延伸元素周期表人设谱系（`He` Helia、`Ar` Aris、`Xe` Xenia、`Kr` Kira），利用 Google Flow + 混元 3D 低模 + Charakuru 流水线打造多性格 3D 客串/换皮伙伴与互动房间小道具。
- **[2026-12-01]** `[voice, jev, npu, dashscope]` **Jev-Tiny 中文真人数据集调优与未来托管 API / NPU 定长前端导出** — 待采集真实中文“嗯嗯/等一下”打断样本在 Colab 补装 `flash-linear-attention` + `causal-conv1d` 验证精度，并关注阿里云百炼 `qwen-audio-jev` 托管 API 或本机 NPU 定长特征编码探索。
- **[2026-12-01]** `[3d, rigging, props, vrma]` **桌面交互道具挂接与双向手部对称替换** — 将已产出的 `Prop_CatPawBobaCup.glb`（配 `drink_sip`）与 `Prop_HoloCatHeadset.glb`（配 `sing_sway`）挂接至 Cyber Loft 桌面锚点，并为 `swap_hunyuan_part_stage2.py` 补充单只手套左右镜像配对换件选项。

---

## Project #1 条件触发 / 暂不排期研究储备（2026-12-04 审校分级）

> **治理原则**：以下项均已在各对应 Issue 的「进阶规格 / 条件触发」中保留架构接口，**当前不排期、不阻塞主线**，仅当明确命中下方触发条件时才独立立项（遵循 `AGENTS.md` 第 6 条「防过度设计铁律」）。

| 储备项 | 原属切片 | 保留的接口/文档锚点 | 触发立项条件 |
| :--- | :---: | :--- | :--- |
| **Arize Phoenix / OpenInference 属性桥接 & SQLite Trace 索引** | Wave 1 (`#77`/`#65`) | 标准 `gen_ai.*` 属性名、JSONL 按日分服务结构 | 长期启用 Phoenix 面板且确有缺字段，或文本检索定位单条 Trace 成为明显性能瓶颈时 |
| **LLM 裁判校准门禁、`Pass^k` 统计置信区间、5–8 轮 `X-Teaming` 红队 & 3-Way 具身审计** | Wave 1 (`#64`/`#65`) | `packages/eval` `EvalCase` 接口、`VoiceTurnTelemetry` | 团队扩充或准备大规模公测、必须输出可审计量化质量报告时 |
| **法律级 `PRAGMA secure_delete` + 跨 8 表物理销毁金丝雀** | Wave 2 (`#66`/`#68`) | `episodes` + `provenance_episode_ids` | 准备面向公开 C 端用户上线、面临 GDPR / 数据合规审查前 |
| **Colab L4 压测 `Jev-Tiny` / `JEV-VAD`、3.2s 滑窗重置、35B 音频裁判反偏置、微调 0.8B–2B Mind Selector + FSM 语法解码** | Wave 4 (`#74`) | `FastDecisionProvider`、Wave 1 OTel 轨迹 | 商业云 API 延迟或成本实在无法承受，且决心专职投入端侧小模型研发时 |
| **Deco 离线好奇心抓取、CRT 桌面简报、Storylets 复杂 DSL 引擎与静默凝视触发器** | Wave 3 (`#71`) | `neeko_experience` 分区与冷却结构 | 语音、记忆、人设、3D 全线稳定无卡顿，准备专做低频情感彩蛋时 |
| **SillyTavern 6 层约束、Homeostasis 计数器、防「夺舍」风格不变性专项套件** | Wave 3 (`#69`) | `soul/lore/` 目录与情绪导演提示接口 | 真实聊天中频繁出现死板迎合/人设崩塌且调 Prompt 无法解决时 |
| **4 干音分离总线、`OralAudioArbiter` 上下脸分治、Sims 4 6D 约束、14 T1 微通道、Face SDF 昼夜光照与 Stencil 透眉、Element Squad 双人同框** | Wave 3 (`#70`/`#78`) | `EmbodimentArbiter`、`VoiceAudioStitcher` 时钟、`disposeLoadedVrm` | 基础穿模和显存（`<=30MB`）压完后，专门排期做「视觉精修月」时 |
| **System-1.5 独立路由小模型、3 表 Checkpointer 反事实分叉、`SayPlan` 3 层工具披露** | Wave 4 (`#72`/`#73`) | 单轮上下文与事件运行边界 | 工具总数超过 30 个放不下，或出现必须离线断点复现的复杂长链路任务时 |
| **LLM Wiki Flash 预筛（记忆索引目录初筛 & 外部大工具输出降噪预审）** | Wave 2 / 4 (`#66`/`#68`/`#73`) | `user_notes/_index.json` + `links?: string[]`、`memory.read_note(slug)`、`Mind Reasoner` | 笔记索引过大 / FTS5 近义词漏召回成高频痛点，或网页/PR/邮件原始返回频繁撑爆 Tool Brain 上下文时（安全铁律：原文先做注入检测、输出保持 `untrusted`、仅返回指针/原文摘录不改写，严禁进语音热路径） |

### Agent 基座、记忆联想与前台编排储备（2026-12-13）

> **开源借鉴红线**：`VCPToolBox`（`lioensky/VCPToolBox`）仓库涉及 **`CC BY-NC-SA 4.0 / AGPLv3` 许可边界**——**严格仅做架构思想借鉴（ideas-only），零代码复制、零依赖引入**。

- **[2026-12-13]** `[memory, eval, mindmem, vcp-inspired]` **联想标签波扩散检索实验（`TagMemo` 思想借鉴，Zero-Code Reuse）** — 借鉴 `VCPToolBox` `TagMemo` 的多跳标签波扩散联想机制，在现有 `MindMem+` (`fast-mind-engine.ts`) 与 `Dreaming v2` 之外预留 `pnpm verify:memory`（`MemReal-Bench`）A/B 实验位；**仅当召回率实测提升且保持 `fast_recall_p95_ms <= 5` 时才考虑合入**，绝不牺牲毫秒级快时钟确定性。
- **[2026-12-13]** `[mcp-host, distributed, multi-host, vcp-inspired]` **多执行节点 `host_id` 注册与联邦路由（`VCPDistributedServer` 思想借鉴，Zero-Code Reuse）** — 借鉴 `VCPToolBox` `VCPDistributedServer` 的边缘节点注册模型，为未来从单台 `SimulatorBox` 横向扩展到多台异构执行机（如独立 GPU / iOS 真机 / 多地沙箱）预留多 `host_id` `apps/mcp-host` 能力注册与健康路由接口（当前单机阶段不提前抽象）。
- **[2026-12-13]** `[3d, hud, projection-bus, sync, vcp-inspired]` **3D 房间工位屏「桌面即画布」协创投影（`VCPChat` 思想借鉴，Zero-Code Reuse）** — 借鉴 `VCPToolBox` `VCPChat` 的人机协创 / 桌面即画布（desktop-as-canvas）投影思路，由 `apps/brain` 的 `Unified Projection Bus` 向 `apps/client` 3D 房间工位 HUD 推送紧凑会话增量（执行进度、`durable_sleep` 休眠态、待审批卡），让 Neeko 的工作过程在 3D 空间内可视、可打断、可协同。
- **[2026-12-13]** `[eval, sync, memory, guardrails]` **记忆与文本/语音/动作/前端同步量化门禁预留槽位** — 在 Agent Base v2 五支柱验证平台（`pnpm verify:sync` / `pnpm verify:memory`）中预留后续多模态前台编排验收指标槽位：
  - `text_voice_action_sync_skew_ms <= 120`（文本输出、TTS 分片起播与 `<act/>` 3D 动作帧间同步偏移上限）
  - `session_hud_consistency_rate == 100%`（`Unified Projection Bus` 与 3D 工位 HUD / IM 卡片状态一致性）
  - `session_lesson_retention_rate >= 90%`（长程 `agent_session` 终态经验经 `Dreaming v2` 沉淀并在后续 `MemReal-Bench` 检索命中的留存率）

### 快脑全双工与类型化决策条件触发储备（2026-12-16 · Fast Brain v2 P2）
- **[2026-12-16]** `[voice, fast-brain, speculative]` **半句激进抢跑 LLM 生成与偏离回滚（`NEEKO_VOICE_SPECULATIVE_LLM_START`）** — 仅当 Fast Brain v2 P0（视觉 Change-Gate + 流式提前派发 + 0ms 瞬时指令 + 半句只读预热）与 P1 托管类型化快裁落地后，实测真机 TTFA 仍无法满足交互体感时再立项，避免重复 Token 消耗与抢答闪回违和感。
- **[2026-12-16]** `[mcp-host, freefall, desktop-gui, co-working]` **本机桌面 GUI 伴随操控（Freefall MCP 思路借鉴）** — 将桌面级 Change-Gate 屏幕流与坐标动作执行严格隔离在 `apps/mcp-host` 独立域并强制走 `DeferredApproval` / 三级策略，仅在正式立项「赛博合租 Co-working」独立 Epic 时启动，绝不混入语音快脑主线。
- **[2026-12-16]** `[voice, realtime-e2e, npu]` **端到端原生多模态实时语音（`RealtimeSessionProvider`）与端侧 NPU/ONNX 定长快裁前端** — 待端到端模型开放专属克隆音色、结构化 `<seg/>` 副通道与单主人可控月费，或明确投入本地端侧模型运维时再触发。

