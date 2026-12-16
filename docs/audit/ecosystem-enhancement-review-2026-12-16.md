# Neeko 外部借鉴与薄弱项增强评估（2026-12-16）

> 对照对象：`Joye-Co/qqbot`（MIT，QQ 群知识库 + MCP，强在仓库门禁与 CI 工程）与 `moeru-ai/airi`（MIT，Project AIRI，强在记忆 / 多模态 / 工程自动化）。
> 原则：遵守 `AGENTS.md` 防过度设计铁律与 `.agents/skills/lean-issue-design/SKILL.md`（P0 / 进阶预留 / 条件触发）；仅借鉴模式与接口思想，不整包引入外部代码。

## 1. 一句话结论

- **本轮已落地**：仓库卫生门禁 `pnpm ci:hygiene`（零依赖 + 自测）、CI 双 job 拆分（hygiene / verify）、action 锁 SHA、`sync-notion.yml` 补权限/并发/超时、CI 增跑 `eval:golden` 与 `verify:all`、修复 `pnpm test` 并发必现 1 失败的延迟评估抖动、补齐 README / CONTRIBUTING / SECURITY / PR 与 Issue 模板 / Dependabot。
- **最值得做的能力增强（P1，未实现）**：AIRI `chat-importers` 式「历史对话 / 用户画像导入」给记忆冷启动；qqbot 式「只读记忆 MCP 服务」把 Neeko 的笔记 / 日记开放给主人的 coding agent；`neeko_capabilities.json` 清单漂移守卫。
- **其余按条件触发**：沙箱化 HTML→PNG 卡片、摄像头 MediaPipe 驱动、插件 manifest、trace 查看页。

## 2. 借鉴 qqbot 的功能点

| # | 借鉴点 | qqbot 做法 | Neeko 现状与缺口 | 分级 |
| :--- | :--- | :--- | :--- | :--- |
| Q1 | **只读记忆 MCP 服务** | 公开知识库 + 只读 `/mcp`，Claude Code / Cursor / Codex 直接检索社区问答 | `apps/mcp-host` 只是远程任务控制面 MCP Server（`tasks.*` + `remote_task.*` 门面），没有把 `packages/memory` 的 `user_notes` / `diary` / 记忆槽位开放给外部 agent | P1 |
| Q2 | **自动审核、脱敏与知识沉淀** | 过滤闲聊 → 隐去真实群名 / 昵称 → 结构化条目 → 日 / 周简报 | 有 `Dreaming`（`packages/memory/src/dreaming.ts`）与 `scripts/sync-notion.ts`，但同步链无脱敏守卫；无周报聚合 | P1（小） |
| Q3 | **能力清单同步守卫** | `src/site-knowledge.ts` + `pnpm site-knowledge`，改了用户可感知功能必须同步 | 已有 `apps/client/public/models/neeko_capabilities.json`（v2.1.0）被 `voice-action-guard.ts` 与 `App.tsx` 消费，但没有「清单 ↔ 客户端注册表 ↔ protocol 枚举」一致性门禁 | P1（小） |
| Q4 | **沙箱化 HTML→PNG 卡片** | gVisor 无网沙箱渲染对比表 / 示意图，PNG 发回 IM | IM 侧仅文本 + 飞书交互卡片；复杂表格只能纯文本 | 条件触发 |
| Q5 | **CI 路径分类 / 必需检查稳定 / 每周全量发现** | `changed-scope.mjs` 对 docs-only PR 跳过重任务；`if` 跳过仍算通过的必需检查设计；schedule 周跑全量 | 本轮已拆出独立 `hygiene` job；docs-only 跳过 `verify` 留作进阶（见 §5） | 进阶 |
| Q6 | **仓库卫生机械门禁** | `scripts/ci/check-hygiene.mjs`：控制字符、孤儿测试、源码爬取、文档蔓延、隐私、release 守卫，白名单单向棘轮 | Neeko 完全没有仓库级门禁 | **本轮已落地**（按 Neeko 布局重写） |

> Q1 备注：只读服务必须复用现有信任边界——仅 owner token、输出保持 `untrusted` 指针 / 原文摘录，tainted 记忆默认过滤；严禁进语音热路径（与 `docs/IDEAS_BACKLOG.md` 中 LLM Wiki 条目的安全铁律一致）。

## 3. 借鉴 AIRI 的功能点

| # | 借鉴点 | AIRI 对应 | Neeko 现状与缺口 | 分级 |
| :--- | :--- | :--- | :--- | :--- |
| A1 | **历史对话 / 用户画像导入（记忆冷启动）** | `packages/chat-importers`：ChatGPT / Claude / DeepSeek / Grok / SillyTavern 导出 → 统一 `chats/groups/memory` 形状；`profilePromptFor()` 让其他 AI 输出带证据的 5 类事实 | 记忆只来自线上交互与 `Dreaming`，换机 / 新装只能从零开始 | P1 |
| A2 | **`neeko_capabilities.json` 之外的「声明式能力清单」** | `plugin-protocol` / `plugin-sdk` / `extension-protocol` | `ActionPlugin` 仍是进程内 TS 接口；单机阶段无需插件协议 | 条件触发 |
| A3 | **摄像头面部 / 姿态驱动** | `model-driver-mediapipe` | 客户端输入只有触摸 / 麦克风 / 相机视觉（≤1fps）；未用本机摄像头驱动 `AvatarRuntime` 眼动 / 头部 | 条件触发 |
| A4 | **Trace 可视化** | `trace-kit` / `ui-trace` / `ui-timeline` | 有 JSONL 遥测 + `pnpm telemetry:digest` 文本摘要，无本地时间线查看页 | 进阶 |
| A5 | **工程自动化与依赖治理** | `renovate.json`、PR triage / review labels、`agent-scan.yml`、`knip.json`、`cspell`、ESLint suppressions、lockfile provenance | 本轮补 Dependabot + 模板；ESLint / knip / 拼写 / provenance 均无 | 本轮部分落地，其余进阶 |

> A1 备注：导入结果必须先落为候选事实（`origin` 标外部来源 / `tainted` 或 `untrusted`，附 evidence 原文），经 `DeferredApproval` 或用户确认后才进入可信记忆（`user_notes`），遵守 Rule 11 与 R02。

## 4. Neeko 薄弱项（实测证据）与本轮处理

| 薄弱项 | 证据（本次实测） | 本轮处理 |
| :--- | :--- | :--- |
| **`pnpm test` 并发必现 1 失败** | 本机全量 `pnpm test`：`Test Files 1 failed \| 177 passed (178)`、`Tests 1 failed \| 999 passed (1000)`；失败点 `tests/eval/platform/__tests__/platform.test.ts:282`（memory 支柱 `REGRESSION`），根因是 `tests/eval/platform/suites/memory-suite.ts:354` 的 `fast_recall_p95_ms <= 5`（ratchet 容差 1.5ms）在 178 个文件并行抢 CPU 时抖出阈值；`docs/CURRENT_STATE.md:9` 也记录了「154/155 concurrent + platform.test.ts 5/5 isolated」 | 拆为 `pnpm test` = `test:unit`（排除该文件）+ `test:platform`（`--maxWorkers=1` 隔离运行）；未放宽任何延迟阈值，门禁语义不变 |
| **CI 无仓库卫生门禁** | 无控制字符 / 死链 / 秘密文件 / 大二进制 / 工作流规范任何检查 | 新增 `scripts/ci/check-hygiene.mjs` + `check-hygiene.test.mjs`（14 条自测），`pnpm ci:hygiene` 零依赖可跑 |
| **Actions 未锁版本** | `.github/workflows/ci.yml`、`sync-notion.yml` 全部 `@v4` 标签引用 | 三个 action 全部锁定 40 位 commit SHA，并由 hygiene 门禁强制 |
| **`sync-notion.yml` 缺最小权限 / 并发 / 超时** | 无 `permissions:`、`concurrency:`、`timeout-minutes:` | 已补齐；hygiene 门禁强制所有工作流满足 |
| **CI 漏跑关键门禁** | `eval:golden`、`verify:all` 只在本地跑，CI 只有 typecheck / lint:arch / memory L1/L2 / test / build | `verify` job 增跑 `pnpm eval:golden` 与 `pnpm verify:all`（本机分别 7.9s / 18.5s） |
| **GitHub 治理文件全缺** | 无 README / CONTRIBUTING / SECURITY / PR 模板 / Issue 模板 / Dependabot（逐项 `Test-Path` 为 False） | 已补齐 8 个文件；另新增独立 `hygiene` job |
| **仓库体积膨胀且无门禁** | 1017 个跟踪文件共 92.4 MiB；`apps/rendering-lab/experiments/anime-material-lab/.cache/` 下 24 个 `.cache/` 文件被跟踪（8 个 >2 MiB，最大 4.8 MiB）；`deepresearch/` 5 个 PDF 约 15 MiB | `.cache/` 冻结 24 项白名单 + >2 MiB 文件只允许 evidence / deepresearch 目录（单向棘轮，只减不增） |
| **文档漂移与隐私残留** | `devlog/007-lookdev-v2-and-qa-tooling.md` 指向不存在的 `docs/ADR/ADR-009-...md`；`devlog/001-neeko-genesis.md:38` 含个人主目录绝对路径；`docs/CURRENT_STATE.md` 仍写「M8.1 待做」而 `main` 已合并 M8.1–M8.5（`900f59b`） | 死链 `.md` 链接与个人路径加入门禁（存量文件冻结白名单）；CURRENT_STATE 内容未改，留给主线更新 |
| **遗留 worktree / 分支** | `git worktree list`：主工作区外还有 7 个 `D:\Neeko-*` 与 `.claude/worktrees/agent-*` 共 15 个 worktree；7 个 `worktree-agent-*` 分支停在旧 commit | 未清理（不擅自删用户分支）；建议加 `scripts/worktree-audit.mjs` 列出已合并 / 失联 worktree |
| **无 lint / 覆盖率 / 密钥扫描** | 仅有 `lint:arch` 架构不变量；无 ESLint / knip / gitleaks / coverage | 进阶：先接 `gitleaks`（diff 模式）与 `knip`（未使用依赖） |

## 5. 后续路线（按 lean-issue-design 分层）

**P0（下一轮建议直接做）**
1. **Q3 能力清单漂移门禁**：新增 `pnpm capabilities:check`，校验 `apps/client/public/models/neeko_capabilities.json` 的 expressions / animationSlots / combos 与 `apps/client` 注册表、`packages/protocol` 枚举一致。
2. **A1 记忆冷启动导入（最小切片）**：先做 `scripts/import-chat-history.ts`，只支持 Claude / ChatGPT 导出 + 输出「候选事实 JSONL（带 evidence + provenance=external_import）」，写入必须走既有 `DeferredApproval`；不做 UI、不做多格式。
3. **Q2 同步链脱敏**：给 `scripts/sync-notion.ts` 的文本落地加脱敏函数（主目录路径、邮箱、长数字 ID）并补单测；每周摘要复用 `Dreaming` 产出的 diary 列表。

**进阶规格（保留设计，暂不排期）**
- Q1 只读记忆 MCP（`memory.search` / `memory.read_note` 两个工具足够，Streamable HTTP，owner Bearer，tainted 过滤）；范围与 `docs/ARCHITECTURE.md` §4 信任边界对齐。
- Q5 `changed-scope`：PR 仅改 `docs/**` / `*.md` / `.agents/**` 时跳过 `verify`，保留 `hygiene`；注意必需检查跳过语义（跳过即通过）。
- A4 本地 trace 查看页（读 JSONL，不引 OTel UI）；A5 接 `knip` + 最小 ESLint（仅 `no-floating-promises` / `no-explicit-any` 已由 Rule 6 覆盖的部分不重复）。

**条件触发（写清触发条件再立项）**
- Q4 HTML→PNG 卡片：飞书长表格回复成为高频痛点，且能挂到既有 sandbox 边界时。
- A2 插件 manifest：需要加载非仓库内第三方插件时。
- A3 MediaPipe 摄像头驱动：语音 / 3D 主线稳定且真机帧预算有余量时。

## 6. 本轮验证记录

| 命令 | 结果（2026-12-16 本机，改动后） |
| :--- | :--- |
| `pnpm ci:hygiene` | PASS：`hygiene ok (1028 tracked files checked)` + 14/14 自测（1.8s） |
| `pnpm lint:arch` | PASS：14/14（7.5s） |
| `pnpm typecheck` | PASS（116.4s） |
| `pnpm test` | PASS（156s）：`test:unit` 177 files / 995 tests + `test:platform` 1 file / 5 tests，共 178 files / 1000 tests；改动前同一命令为 `1 failed \| 999 passed` |
| `pnpm eval:golden` | PASS 29/29（5.7s） |
| `pnpm verify:all` | PASS 5/5 支柱（14.2s） |