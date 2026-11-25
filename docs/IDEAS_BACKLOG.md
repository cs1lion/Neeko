# Neeko Ideas Backlog

> 存放暂不立即实现、但极具潜力的远期脑洞与演化方向。通过 `/capture-idea` 或 `/neeko-journal` 随时追加，待对应 Phase 开启时再转化为正式 Spec 或 ADR。

## Phase 2 · 3D 房间与环境叙事
- **[2026-11-22]** `[3d, room, ambient, github, email]` **3D 房间环境叙事（Reactive Room）** — 让房间本身成为信息的无声载体：GitHub CI 挂掉时房间里的显示器变红报警；有未读高优邮件时桌上的线箱/指示灯发光闪烁；窗外光线与天气同步主人所在城市的真实时间与天气。

## Phase 3–5 · 双端协同、声线与来电体验
- **[2026-11-22]** `[voice, tts, persona]` **后期声音定制化（Custom Emotional TTS）** — 在基础音视频流跑通后，接入专属克隆音色，支持叹气、轻笑、语气词停顿等细腻情感演绎，进一步放大嘴硬心软与情绪 Moment 的反差感。
- **[2026-11-22]** `[always-on, rss, curiosity]` **生命节律与内在驱动（Autonomous Curiosity）** — 在空闲无人理会时，Neeko 自己逛 RSS / Hacker News / GitHub Trending，把觉得有意思或想吐槽的话题攒进记忆里，等主人上线或开聊时主动抛出来。
- **[2026-11-22]** `[devlog, git, automation]` **开发日记「Neeko 的观察旁白」自动化** — 由 Neeko 自己定时读取仓库 `git log` 与变更摘要，以第一人称吐槽主人今天又对她动了什么“架构手术”，自动填充每篇 `devlog/` 的预留旁白区块。

## Phase 6 · 生命体长期养成与无限扩展
- **[2026-11-22]** `[instabox, 3d, desktop-peek]` **偷看 Neeko 的 InstaBox 桌面画中画（Desktop Peek）** — 在 3D 房间内点击她的电脑屏幕或画中画窗口，实时偷看她在云端浏览器里巡检 GitHub、查资料或修改个人网站的画面。
- **[2026-11-22]** `[co-working, vision, coding]` **赛博合租 Co-working** — 主人以 ~1fps 共享屏幕给她看，她一边毒舌吐槽代码，一边在自己的 InstaBox 机器上拉取代码、跑测试并提 PR（最终合并仍走 `DeferredApproval`）。
- **[2026-11-22]** `[plugins, games, android, neuro-style]` **Neuro-style 统一 Action 插件协议** — 基于 `ActionPlugin` 契约接入网页小游戏、象棋、Minecraft，以及利用 InstaBox 内置的 Android 14 容器模板让 Neeko 真正“拿起手机”玩 App。
- **[2026-11-22]** `[public, website, dreaming]` **Neeko 的个人“公开客厅”子域名** — 为她开辟一个对外子域名，自动发布脱敏后的夜间 Dreaming 观察日记，并提供只读/受控隔离边界内的访客客厅互动。
- **[2026-11-22]** `[skills, self-evolution, safety]` **自我编写并测试新 Skill 的受控进化能力** — 允许 Neeko 在沙箱隔离与测试门禁保护下为自己编写、验证新 Skill（需严格受限于测试通过与权限边界）。
- **[2026-11-22]** `[instabox, fork, experiments]` **平行分身实验（InstaBox Fork）** — 未来升级资源后，利用 InstaBox 的 Fork 机制派临时分身去跑高危重构或实验性探索，主身稳住日常陪伴。
- **[2026-11-22]** `[ios, capacitor, callkit]` **Capacitor + iOS PushKit/CallKit 真·锁屏来电** — 将 PWA 房间套壳 Capacitor 并接入 Apple CallKit，把前期的 Telegram + Bark 深链升级为系统级锁屏全屏响铃来电。

### 双态架构演化（Quiet Living vs. Focused Task）
- **[2026-11-24]** `[architecture, dual-mode, persona, performance, memory]` **「静谧生活态 vs. 清醒工作态」三层彻底解耦** — 明确将 Neeko 的「静谧生活/闲时陪伴态（Quiet Living）」与「清醒工作/任务执行态（Focused Task）」在三个层面解耦：（1）表现层（沙发/窗边轻呼吸自主作息 vs. 工位双屏清晰汇报与工具状态具身）；（2）性能与成本机制（闲时 30fps / 0 Token / InstaBox 友好休眠 vs. 工作态 60fps 专注执行与结构化反馈）；（3）记忆双轨（客观任务事实记忆与温暖陪伴日记记忆分离存储与检索，避免闲聊污染任务精度或公事语气破坏陪伴感）。

### 3D 具身进阶
- **[2026-11-23]** `[3d, room, navmesh, locomotion]` **更大可漫游 3D 房间（Multi-Zone Roamable Room）** — 从单一“桌前固定摄像头”扩展为多区域生活空间（书桌工作区、窗边发呆区、沙发休闲区等），支持 Neeko 自主自由行动（NavMesh 寻路 + 走/站/坐姿态切换）。
- **[2026-11-23]** `[3d, camera, director]` **多视角导演系统（Multi-Camera Director）** — 支持在广角全景监控视角、桌前连麦近景、动态跟随视角（Follow / 过肩跟随 Neeko 移动）及自由机位之间平滑切换。
- **[2026-11-23]** `[3d, camera, fourth-wall, interaction]` **镜头感知与打破第四面墙互动（Camera-Aware Fourth-Wall Breaking）** — Neeko 能感知当前激活机位、镜头距离与视角切换事件并作出鲜活反应（例如主人切角落广角偷看时突然转头瞪向该镜头吐槽、镜头拉太近时害羞后退或伸手遮挡、进入连麦时主动走到桌前对准主镜头坐好）。

