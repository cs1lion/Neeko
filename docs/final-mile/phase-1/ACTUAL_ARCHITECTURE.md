# Neeko 真实系统架构审计（ACTUAL_ARCHITECTURE）

- **审计基线**：`neeko-monorepo` · 分支 `main` · HEAD `f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **工作树状态**：`modified=0`，`untracked=6`（仅 `12.16temp/` 协议文件，无生产代码未提交改动；保留 3 个历史 worktree 与 `stash@{0}`）
- **审计性质**：只读源码重建，严格对照代码实际导入、入口与运行时接线，不照抄历史架构图。

---

## 1. 工作区真实拓扑（12 个 Workspace 包 / 应用）

`pnpm-workspace.yaml` 实际收录 `packages/*`（6 个）与 `apps/*`（6 个），总计 **12 个模块**，全部启用 TypeScript `strict: true`（Node `>=22.0.0`，`pnpm@11.21.0`）。

| 层级 | 模块路径 | 非测试源文件 | 职责与边界 | 入口 / 出口 / 调用者 | 持有/读写状态 | 生命周期与资源所有权 | 错误/重试/超时/取消 | 信任边界与外部依赖 | 测试与替身现状 | 证据等级 |
| :--- | :--- | ---: | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 叶子协议 | `packages/protocol` | 16 | Zod 契约（avatar/emotion/always-on/providers/realtime/remote-task/room/voice/fast-decision/memory-v2）、情绪引擎、SAIBA IR、纯接口 | 全仓消费；零出站依赖（仅 `zod`） | 无状态纯函数 | 无常驻资源 | Zod 校验抛错；状态机纯函数防终态回退 | 零网络、零 FS、零 OTel、零 AI SDK（AST Rule 1/2 守护） | 6 单测文件；零外部替身 | `UNIT_VERIFIED` |
| 叶子记忆 | `packages/memory` | 21 | `@neeko/memory` 6 方法净核、`SqliteMemoryRepository`（`memory.sqlite`）、`FileMemoryStore`、FastClock、Dreaming v2、WorkingSelf、Open-Loop | `apps/brain` 消费；仅依赖 `protocol`、`zod` | 读写 `memory.sqlite`（WAL）与 Markdown/JSON 档案 | `SqliteMemoryRepository.close()` 归 Brain 管理 | Dreaming 超时受 `AbortSignal` 与 `NEEKO_DREAMING_TIMEOUT_MS` 管控 | 零网络、零 OTel、禁反向导入 `apps/*`（AST Rule 3/13）；`tainted` / `origin` / `visibilityScope` 隔离 | 6 单测 + L1/L2 评测；离线 `node:sqlite` | `INTEGRATION_VERIFIED` |
| 叶子 2D | `packages/live2d` | 15 | 19 维 Live2D 求解器、微生命、物理摆、WebGL2 渲染器、`Live2DBodyRealizer` | `apps/client`、`apps/showcase` 消费；仅依赖 `protocol` | 内存态渲染网格与参数向量 | 随画布挂载/卸载释放 WebGL2 资源 | 资产加载失败返回错误态，不崩溃主循环 | 隔离 `apps/*`、`three`、`react`、`@pixiv/*`、`@neeko/telemetry`（AST Rule 14） | 1 单测文件；无真实 GPU 截图门禁 | `UNIT_VERIFIED` |
| 叶子渲染 | `packages/rendering-core` / `packages/vrm-adapter` | 11 / 5 | Three.js/VRM 材质分类、Anime/Eye/Face-SDF/Brow-Through Shader、KTX2 加载、VRM 姿态预设 | `apps/client`、`apps/rendering-lab` 消费 | GPU 材质/Shader 缓存 | 随场景销毁释放 | Shader/纹理降级回退 | 仅依赖 `three` / `@pixiv/three-vrm`；无网络/秘密 | 1 + 3 单测；渲染 QA 依赖外部无头 Chromium | `UNIT_VERIFIED` |
| 叶子遥测 | `packages/telemetry` | 6 | OTel Node Tracer（`@opentelemetry/api` 固定 `1.9.0`）、按服务异步 JSONL 导出、可选 OTLP、`RedactingSpanProcessor` | 仅 `brain` / `gateway` / `mcp-host` 消费 | 追加写按日轮转 JSONL（50MB/14d） | 进程退出调用 `telemetry.shutdown()` | 导出异常静默降级不阻塞主业务 | AST Rule 4 禁止客户端引入；PII 正则脱敏 | 7 单测 + 2 跨应用集成测试 | `INTEGRATION_VERIFIED` |
| 认知核心 | `apps/brain` | 46 | 常驻单活大脑：`SplitBrainStore`、`BrainCore`（Inbox/Timers/Outbox/Approvals/RemoteTasks）、`GovernedBrain` 双脑、SSRF 工具、`RemoteTaskCoordinator`、`SessionMonitor`、`SelfEvoOrchestrator` | 内部 HTTP（`127.0.0.1:4101`）由 Gateway/Patrol 调用；出站推 Gateway `/internal/brain-events`、调 LLM/MCP/GitHub | 持有 `brain.sqlite`、`memory.sqlite`、`FileMemoryStore`、内存态 `UnifiedProjectionBus` | `systemd` 或本地常驻；`BrainCore` 串行 Promise 链 + `TTL/3` 租约续约；`SessionMonitor` 与 `RemoteTaskReconcileScheduler` 按需启停 | 4 轮工具上限 / 30s 超时；3-strike 防死循环；`SerialReversePusher` 重试；租约丢失回队；**P1-2/P1-3 存在非原子写缺陷** | 内部鉴权 `NEEKO_INTERNAL_TOKEN`；Tier 1 密钥仅存进程 env；SSRF DNS Pinning；L4 安全核 Rule 12；`untrusted` 污点防火墙 | 46 单测 + 5 跨应用集成 + 5 红队 + `verify:closure` | 机制 `INTEGRATION_VERIFIED`；崩溃原子性局部 `CONTRADICTED` |
| 公网边缘 | `apps/gateway` | 37 | Owner Cookie/CSRF 鉴权、静态资源流式分发、`ChannelHub`（飞书 ws/webhook、Telegram、Bark）、`/ws` 与 `/ws/voice` 双桥、`VoiceSessionCoordinator` + Fast Brain v2、邮件代理、InstaBox 唤醒 | 公网 HTTP/WS（`0.0.0.0:4100`）；内部调用 Brain HTTP 与外部 ASR/TTS/Fast LLM/IM | 无持久业务库；内存态 WS 客户端表、语音会话表、`processedVoiceTaskIds` 去重集、`${NEEKO_DATA_DIR}/voice-usage.json` 月度预算 | 常驻边缘；`/ws` 空闲超时（休眠模式 20min）自动断开；`VoiceWsServer` 每连接 FIFO 队列；单盒模式停巡检与 TG polling（**飞书仍默认 ws**） | Fail-closed webhook（缺密钥 503）；登录限流 10 次/15m；`VoiceSessionCoordinator` `turn_id` 围栏与 `AbortController`；`MAX_SNAPSHOT_BUFFERED_DELTAS` 溢出静默截断 | Owner token `>=24` 字符 + `HttpOnly/SameSite=Lax/Secure` + 同源 `Origin` 校验；飞书 AES-256-CBC + `timingSafeEqual` | 29 单测 + `eval:golden` + `verify:closure`；真 IM/实麦 `NOT_VERIFIED` | 协议/编排 `INTEGRATION_VERIFIED`；实网 `NOT_VERIFIED` |
| 具身客户端 | `apps/client` | 87 | 移动优先 3D VRM + 2D Live2D 热切换房间：无头 60fps `engine/`、`ClientSessionOrchestrator`、`BodyHotSwapController`、WebAudio/Worklets + 视觉 Change-Gate、R3F 场景与 HUD | 浏览器/iOS PWA；连接 Gateway `/ws` 与 `/ws/voice`（独立双 socket） | 本地 `localStorage`（bodyMode 等）、内存态 `AvatarRuntime` / `SceneBridge` / `LiveConnectionMachine` | 浏览器页生命周期；60fps 活跃 / 30fps 空闲降频；15s `flushReadyRoomInteractions` 定时器 | `TurnInterruptBus` 单调围栏；WS 退避重连；`dt <= 50ms` 钳位；`CyberCreamLoft.tsx:483,493` 违反零分配约定 | 零 AI SDK、零 OTel SDK、零秘密（AST Rule 1/4）；静态 `/worklets/` 规避 iOS `blob:` CSP | 46 单测 + `eval:orchestration`；`d93ae4d` UI 改版无自动化测试；真机 `NOT_VERIFIED` | 引擎 `UNIT_VERIFIED`；零分配局部 `CONTRADICTED` |
| 远程执行主机 | `apps/mcp-host` | 15 | 无状态 Streamable-HTTP MCP Server（`tasks.submit/status/cancel/steer/approve`）、`JobManager`、`PiDurableSessionDriver`、HMAC 回调；3 级 `BrowserActionPolicy` | Brain `McpActionPlugin` 调用；出站推 Gateway `/api/webhooks/mcp_host`；下发 `coding-sandbox` / `browser-runtime` | `state/` 与 `sessions.sqlite`（durable index DB）、工作区 `<workspace>/<jobId>` | 独立宿主机/Docker Compose；启动执行 `reconcileOnStartup()`；TTL 定时中止；`httpServer.keepAliveTimeout = 0`（P2-1） | `requestId` 幂等、并发上限（429）、`CallbackClient` 指数退避；`close()` 末次 `SQLITE_BUSY` 遗留 timer（P2-2） | 三隔离域（control / coding-sandbox / browser-runtime）分网分卷；`sanitizeChildEnv()` 黑白名单；`assertBrowserUrlSafe()` 拦截私网与重定向 | 7 单测 + 3 跨应用集成 + `verify:chaos`；真容器 `NOT_VERIFIED` | 回环 `INTEGRATION_VERIFIED`；容器 `NOT_VERIFIED` |
| 实验/展示壳 | `apps/rendering-lab` / `apps/showcase` | 7 / 5 | LookDev 对比实验台 / 2D-3D 展示壳 | 本地开发者启动 | 临时截图产物 / 内存态 | 手动启停 | 仅开发态 | **AST `WORKSPACE_PACKAGE_DIRS` 漏扫 `apps/showcase` 与 `packages/live2d`** | 3 + 2 单测；CI 未构建 `showcase` | `UNIT_VERIFIED` |

---

## 2. 实际依赖图与核心状态 / 事件流

### 2.1 包级依赖拓扑（实测无环）

```text
packages/protocol (pure Zod + emotion + IR)
  ├── packages/memory ────────────────────────┐
  ├── packages/live2d ────────────────────┐   │
  ├── apps/brain ◄────────────────────────┼───┘ (+ packages/telemetry)
  ├── apps/gateway ◄──────────────────────┼──── (+ packages/telemetry)
  ├── apps/mcp-host ◄─────────────────────┼──── (+ packages/telemetry)
  ├── apps/client ◄───────────────────────┘     (+ packages/rendering-core + packages/vrm-adapter)
  └── apps/showcase ◄── apps/client + packages/live2d

packages/rendering-core ◄── packages/vrm-adapter ◄── apps/client & apps/rendering-lab
```

- **旁路/穿透检查（真实源码事实）**：
  - `scripts/**` 存在 **54 处**直接穿透 `../apps/{brain,gateway,client}/src/*.js` 内部实现路径（含 `scripts/live-verify-e2e.ts:4` 穿透 `apps/gateway/node_modules/undici`），未受任何 AST 架构不变量守护。
  - 生产包之间未发现循环依赖或服务端反向依赖客户端包。

### 2.2 双存储与双 WebSocket 运行态数据流

```text
[Owner iOS PWA / Web (apps/client)]
   │ (1) /ws (Authoritative Snapshot + seq Delta + RoomAmbient + HUD)
   │ (2) /ws/voice (0x01 PCM Audio / 0x02 Change-Gated Vision / Control JSON)
   ▼
[Public Edge (apps/gateway)] ◄──── IM Channels (Feishu ws|webhook / Telegram / Bark)
   │                                  ▲
   │ HTTP /internal/inbox             │ HTTP POST /internal/brain-events (SerialReversePusher)
   │ HTTP /internal/voice/context     │
   │ HTTP /internal/voice/fast-recall │
   ▼                                  │
[Always-On Brain (apps/brain)] ───────┘
   ├── BrainCore (Single-Active Lease) ──► brain.sqlite (inbox, timers, outbox, approvals, remote_tasks, agent_sessions, system_state)
   ├── SplitBrainStore ──────────────────► memory.sqlite (episodes, episodes_fts, mental_state_slots, user_notes_fts, memory_meta)
   ├── FileMemoryStore ──────────────────► data/memory/*.md & JSON (SOUL/diary/user_notes/mood/task_progress)
   └── RemoteTaskCoordinator ──► Streamable-HTTP MCP ──► [apps/mcp-host]
                                                            ├── coding-sandbox (disjoint net, zero personal secrets)
                                                            └── browser-runtime (CDP + 3-tier BrowserActionPolicy)
                                                            ──► HMAC Webhook POST /api/webhooks/mcp_host ──► Gateway ──► Brain Inbox (untrusted)
```

---

## 3. 设计文档与实际实现差异清单（Architecture Drift）

| 编号 | 差异类型 | 涉事文档与行号 | `f9eca7a` 实际源码现实 | 风险与影响 |
| :--- | :--- | :--- | :--- | :--- |
| `DRIFT-01` | 模块清单过时 | `docs/ARCHITECTURE.md:30-40` | 仅列 7 个包/应用，漏记已合入主干的 `packages/live2d`、`packages/rendering-core`、`packages/vrm-adapter`、`apps/rendering-lab`、`apps/showcase`；且未记录 `SplitBrainStore`、`SelfEvoOrchestrator`、SAIBA `PerformanceScore` 与 Fast Brain v2 | 新会话或审计者若按 `ARCHITECTURE.md` 理解边界会漏审 5 个模块 |
| `DRIFT-02` | 技术路线直接冲突 | `docs/ROADMAP.md:13` | 明文写「stay on VRM 1.0 + WebGL `MToonMaterial` (reject Live2D & neural video diffusion)」，但主干已合入 M8.4/M8.5 `@neeko/live2d`、`Live2DCanvas`、`BodyHotSwapController` 及语音切 2D/3D 指令 | 架构决策记录与现网实现自相矛盾 |
| `DRIFT-03` | 个人绝对路径与可移植性违背 | `docs/ROADMAP.md:22-25`；`apps/client/vite.config.ts:11`；`package.json:46` | `ROADMAP.md` 含 `file:///d:/Neeko-project/...`（`check-hygiene.mjs:205` 跳过 `file:` 协议未拦截）；`vite.config.ts:11` 默认硬编码 `D:/Neeko-Live2D`；`package.json:46` 硬编码 `D:/Program Files/Blender...` | 洁净机器或 CI 构建 Live2D 资源静默缺失，跨机复现受阻 |
| `DRIFT-04` | 双存储与重复代码漂移 | `apps/brain/src/brain-store.ts` vs `packages/memory/src/storage/sqlite-repo.ts`；`apps/brain/src/fts-tokenizer.ts:102-107` vs `packages/memory/src/storage/fts-tokenizer.ts:104-109` | **真实逻辑漂移已发生**：`memory` 版 `buildFtsMatchQuery` 先放 ASCII 专名再放 CJK 2-gram 防 24 词截断，而 `brain` 版仍先放 CJK 2-gram；此外 `env-file.ts`（2 份）、`sqlite-compat.ts`（3 份）、`http-utils.ts`（2 份）、`wrapReasoningProviderWithTracing`（2 份）均存在重复拷贝 | 评测直连 `SqliteBrainStore` 与生产 `SplitBrainStore` 出现分词语义分叉；后续维护易漏改一侧 |
| `DRIFT-05` | AST 架构护栏漏扫 | `tests/architecture/invariants.test.ts:15-26` | `WORKSPACE_PACKAGE_DIRS` 仅含 10 个目录，遗漏 `packages/live2d` 与 `apps/showcase`，导致 Rule 1（零 AI SDK）、Rule 4（零 OTel）与 Rule 6（零显式 `any`）均未覆盖这两个目录 | 新增违规依赖或显式 `any` 不会被 `pnpm lint:arch` 拦截 |
| `DRIFT-06` | 状态文档门禁口径与实跑矛盾 | `docs/CURRENT_STATE.md:9` | 记录 `pnpm verify:all 5/5 pillars PASS`，但在 `f9eca7a` 本机连续两次实跑中 `chaos` 支柱 `chat_p99_overhead_under_4_sessions_ms` 均失败（`50.02ms` / `80.49ms` > `50ms`） | 绿灯声明不能直接代表当前主机可复现通过 |
| `DRIFT-07` | 计划文档停滞 | `docs/FLOW_CLOSURE_PLAN.md` | 指针停留在 `2026-12-14`（`fd4bbb3`），未反映 M7/M8/CI 治理/Fast Brain v2 现状 | 历史计划与主干脱节 |
| `DRIFT-08` | 隐藏单盒休眠缺口 | `docs/ARCHITECTURE.md:86-88, 98` vs `apps/gateway/src/main.ts:154-155, 213-216` | 文档声明单盒模式依靠 webhook 保持 30min 休眠，但代码在 `NEEKO_SINGLE_BOX_MODE=true` 下仅跳过 Telegram polling，飞书缺省仍回退至 `ws` 长连接且无告警 | 未显式配置 `FEISHU_CONNECTION_MODE=webhook` 时会破坏 InstaBox 休眠 |
