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
- **[2026-11-28]** `[3d, vrm, expression, lipsync]` **VRM `overrideMouth` 复合情绪总量钳制（防求和锁嘴）** — #38 的软上限是**逐通道独立**封顶，但 `@pixiv/three-vrm` 的 `_calculateWeightMultipliers()` 把所有 `overrideMouth:'blend'` 情绪权重**相加**去压口型（`mouth = max(0, 1 - Σw)`）。因此第三方/Booth 资产上，pout 回退（sad+angry≈1.10）或 blush 回退（happy+relaxed≈0.95）这类**复合情绪帧**会把口型压到 0%~5%，即「笑着说话变哑巴」；#38 里 block→blend 运行时降级在多情绪帧同样可能被求和击穿。修法约 15 行 + 3 条用例：逐通道封顶后，对 blend/block 冲突通道再做**总量钳制**（Σ ≤ 0.65，保底 35% 口型权威），超出按权重比例回缩。当前自有资产（`neeko.vrm` / `gemini_catgirl_base.vrm` 全部 `overrideMouth:'none'`）不触发此路径，故休眠；待接入任何使用 blend/block 的第三方 VRM，或阶段 2/3 决定给情绪启用 blend 时再落。同步把原生 `pout` / `smirk`（若带 `overrideMouth:'blend'`）纳入 #38 的嘴部软上限通道清单——它们目前不在 `SPEECH_CONFLICT_EMOTION_CHANNELS` 里，只有其回退注入的 sad/angry 会被封顶。
- **[2026-11-29]** `[devlog, ci, process, agent-workflow]` **合并里程碑的 Devlog 新鲜度门禁与自动提醒** — Epic #25 收口排查确认：`sync-notion.yml` 只搬运已写好的 `devlog/`（`paths: ["devlog/**"]` 下 #45/#49/#50 三个合并点因未改 devlog 而完全不触发），且无 git hook / PR 模板勾选项，写日记纯靠会话自觉，导致大里程碑可能静默漏写。候选方案：（a）轻量 CI 门禁——main push 若含 `apps/`、`packages/` 实质改动但 30 天内无新增/更新的 `devlog/00N-*.md` 则发非阻断提醒（Workflow comment / Bark 通知）；（b）PR 模板加「devlog 已归档 / 不适用」勾选项，配合 `/neeko-journal` 在 Epic 伞形 PR 合并指令里默认执行；（c）Neeko 定时读 `git log --since=上次日记` 自动生成 011+ 日记草稿 PR，由主人审阅合入。避免做成阻断式硬门禁，尊重「日记是可选叙事而非交付物」的定位。
- **[2026-11-29]** `[agent-workflow, git, worktree, safety]` **多智能体并行会话的 worktree 强制约定** — Epic #25 期间主工作区 `D:/Neeko-project` 被并行 actor-pipeline 会话多次中途切分支，造成测试在错误树上假性失败、`git add <目录>` 有裹入他人 WIP 的风险。候选固化：仓库文档层约定「跨多 PR 的长 Epic 一律 `git worktree add` 独立目录」（本轮已实际采用 `D:/Neeko-mcp-host`），并在 `repo-slimming` / 新增 skill 中沉淀「显式路径 staging + 操作前后校验 `git branch --show-current`」纪律；进一步可加 `.gitworktrees` 清单或脚本一键创建/回收 Epic worktree。

- **[2026-11-28]** `[voice, tts, lipsync, telemetry]` **TTS 分片时间轴按 vendor 校准语速 + 触发偏差埋点** — #31 的 `estStartMs` 目前是固定 `charsBefore / 4.2 chars-per-sec` 文本估算，只在「串行合成」vendor 上被 `startByte` 精确下界兜住；fire-and-forget WSS vendor（Fish / MiniMax WSS）在句子入队时 `startByte≈0`，触发点几乎完全由该常数决定，因此比 4.2 慢的 vendor 会提前变脸、比 4.2 快则整体偏晚 20%~45%。接入第二个 TTS vendor 之前：按 vendor 配置实际语速（或直接采用 vendor 原生 duration/时间戳），并埋点记录 `segment_start` 触发时刻与实际首音节的偏差分布，替代固定常数。
