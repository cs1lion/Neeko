# V1 Task 03 打断识别与声学评测回放工具 - Independent Review

## 复核范围 / 依据

- **被复核文件**
  - `D:\Neeko-project\.trae\specs\v1-03-bargein-acoustic-eval\spec.md`（142 行）
  - `D:\Neeko-project\.trae\specs\v1-03-bargein-acoustic-eval\tasks.md`（61 行）
- **复核基线（已亲自打开核对，不采信作者口述）**
  - `D:\Neeko-project\.agents\skills\lean-issue-design\SKILL.md`（三层分拣 / 单目标 / 验收仅 P0 / 2000 字 / 防加戏）
  - `D:\Neeko-project\docs\HANDOFF_V1_EXPERIENCE_AND_COLAB_20261218.md` §5（Task 03 指标覆盖与 220/260ms 契约）
  - 源码与资产：`apps/gateway/src/voice/fast-decision-provider.ts`、`voice-coordinator.ts`、`instant-command-router.ts`、`apps/client/src/audio/voice-vad.ts`、`packages/protocol/src/fast-decision.ts`、`packages/protocol/src/voice.ts`、`scripts/eval-orchestration-replay.ts`、`scripts/eval-voice-live-stress.ts`、`tests/eval/datasets/`、`.gitignore`、`apps/gateway/package.json`
  - 既有样例：`.trae/specs/remote-closure-b1-b3/review.md`、`review-r3.md`、`.trae/specs/selfdev-coordinator-b5/review.md`
- **复核方式**：逐条核对 lean 规则与 §5 硬约束；实际打开源码核对符号名、行号、常量值、schema 枚举与路径；未修改 spec.md / tasks.md 正文，未执行任何 git 写操作。

## Found Issues

### Blocker

无。

### Major

无。

### Minor

- **V03-M1（篇幅 / 记录项）** — `spec.md` 正文 2365 个汉字（`tasks.md` 882 字），略超 lean 模板「单张 Issue 正文 ≤ 2,000 字」的 Issue 正文指引。两份文件按 spec / tasks 拆分，内容为可追溯的 schema、公式、AC 与证据项，未发现注水或防御性抽象；按本仓库 `.trae/specs` 交付格式可接受。建议交付时在 handoff 中注明篇幅由来。
  - 依据：`SKILL.md` L15「体积与目标红线：单张 Issue 正文严格 ≤ 2,000 字」；字数统计见本次复核 PowerShell 读数。
- **V03-M2（行号标注偏窄）** — `spec.md:27` 称闲态「先走本地兜底、远端分数异步刷新（L2032-2059）」。实际 `voice-coordinator.ts` 闲态分支为 **L2032-2074**：本地兜底 L2036，远端异步 Promise 发起于 L2057-2059，回调落库至 L2069。文字描述（本地兜底优先、远端异步刷新）与源码一致，仅行号区间标注偏窄。
  - 依据：`voice-coordinator.ts` L2032-2074（`localFallbackDecisionProvider.decide` L2036；`invokeBgDecision` L2058；`.then` 回调 L2062-2066）。
- **V03-M3（反向用例清单不全）** — `tasks.md:16` TR-1.1 列了五类反向用例（缺 `groundTruth`、非法标签、重复 id、悬空 `audioRef`、noise 类误标非 `ignore_noise`），但未显式覆盖「非 noise 类标注越类 GT」（如 `backchannel` 样本 GT 标 `interrupt_and_reply`）。`tasks.md:13` Description 要求「分类与 GT 一致性」校验，建议把该越类标注补进反向用例清单，避免校验器只守 noise 单边。
  - 依据：`tasks.md:13`（校验器职责）、`tasks.md:16`（TR-1.1 反向用例枚举）；`spec.md:63`（`ignore_noise` 仅出现在 noise 类）。
- **V03-M4（流程项 / 信息）** — `tasks.md` Task 4（L50-60）为规格复核与证据归档，属本切片收尾流程步骤，不构成 Bug 捆绑或重构；与既有 B1-B3 / B5 复核任务体例一致。

## Lean 规则检查表

| # | 规则（SKILL.md） | 结论 | 证据 |
|---|---|---|---|
| 1 | 先找 1 行现网 Bug；能用确定性代码解决 80% 痛点不搬论文架构 | ✅ 适用通过 | 本切片目标是测量基线（`spec.md:5`「本轮只做测量与基线，不调模型、不调阈值」），Non-Goals 明确不训练/微调、不加 provider（`spec.md:15`）；无论文架构前移。 |
| 2 | 三层严格分拣：P0 必做 / 进阶规格 / 条件触发；验收只列 P0 | ✅ 通过 | P0：标注集+schema 校验器、回放 harness+指标、超时契约守护（`spec.md:33-41`）；进阶：联机远端、声学情绪一致性、VAD 回放、标签体系（`spec.md:43-47`）；条件触发：Jev-Tiny/本地 VAD 微调、NPU/阈值搜索/远场采集（`spec.md:49-51`）。无跨层泄漏：声学情绪评测明确排除出 P0（`spec.md:18`）。AC-1…AC-5 均为 P0 可判项（`spec.md:98-138`）。 |
| 3 | 一 Issue/PR 只干一件事，严禁 Bug 捆绑大重构 | ✅ 通过 | 单目标 = 离线回放评测基线（`spec.md:89`「本切片单目标 = 测量基线；不顺手重构决策层、不捆绑正则/VAD/模型改动」）；只读引用清单（`spec.md:59-60`），业务源码零改动（AC-5 `spec.md:132-138`）。 |
| 4 | 验收可判真假：命令 / 阈值 / 证据 | ✅ 通过 | AC-1 命令 `tsx scripts/eval-voice-bargein-replay.ts`、退出码 0、`report.json` 字段与二次运行一致性（`spec.md:100-107`）；AC-2 正反用例退出非 0、条数分布可核对（`spec.md:108-114`）；AC-3 常量 220/260 断言 + typecheck 入口 + 既有 voice 测试全绿（`spec.md:116-122`）；AC-4 逐条明细可复算（`spec.md:124-130`）。 |
| 5 | 防过度设计 / 防加戏红线 | ✅ 通过 | 不做在线 A/B、阈值搜索、趋势图（`spec.md:38`）；不做训练/验证集划分、不扩多说话人/远场/方言（`spec.md:35`）；harness 不直读环境变量、经工厂注入预留替换点（`spec.md:39`）；NFR-2 禁 vendor SDK / 网络 I/O / 密钥（`spec.md:83`）。 |
| 6 | 篇幅 / 结构 | ⚠️ 记录项 | 见 V03-M1：spec 略超 2000 字指引，结构完整（Overview / Goals / Non-Goals / 分层 / 接口边界 / FR / NFR / AC）。 |

## §5 硬约束逐条核对（HANDOFF 20261218 §5 L96）

| 硬约束 | 规格落地 | 源码复核 |
|---|---|---|
| 误打断率 | `spec.md:66` falseInterrupt 公式 + 分母 `¬I` | — |
| 漏打断率 | `spec.md:67` missedInterrupt 公式 + 分母 `I` | — |
| 噪声误触发率 | `spec.md:68` noiseFalseTrigger 公式；`spec.md:96` backchannel_only 对噪声同样计误触发 | — |
| P50/P95 延迟 | `spec.md:71` 全部条目 `latencyMs` P50/P95，远程条目单列（可选） | 输出 schema 含 `latencyMs: z.number().nonnegative()`（`fast-decision.ts:81`）✓ |
| 超时率 | `spec.md:70` timeoutRate；`timedOut` 由熔断/超时错误或 `latencyMs ≥ 预算` 判定 | 熔断路径：`AbortSignal.timeout(this.timeoutMs)`（`fast-decision-provider.ts:362,568,1036,1243`）；catch 后 `runFallback`（L456/651/1169/1354）✓ |
| 回退率 | `spec.md:69` fallbackRate，分母 N；`source=fallback` | schema `source ∈ {remote, fallback}`（`fast-decision.ts:23,82`）✓ |
| CPU / RSS | `spec.md:72` `process.cpuUsage()` 差值 + `process.memoryUsage().rss` 峰值，CPU ms/决策、峰值 RSS MB | Node API，本机可采（NFR-4 `spec.md:85`）✓ |
| 220ms / 260ms 契约保持 | `spec.md:12,40,78,116-122`；FR-4 守护断言两个常量与工厂默认预算 | 常量 `DEFAULT_FAST_DECISION_TIMEOUT_MS = 220`（L15）、`DEFAULT_HOSTED_DECISION_TIMEOUT_MS = 260`（L16）✓；Http/Jev 默认 220（L333, L539），Gemini/OpenAI 默认 260（L1006, L1213）；工厂选择 L1417-1420 ✓ |

## 事实准确性核对（spec 引用 vs 仓库现状）

| spec 引用 | 复核结果 |
|---|---|
| `packages/protocol/src/fast-decision.ts`：`FastDecisionInputSchema` / `FastDecisionOutputSchema` / `FastDecisionProvider.decide(input, signal?)`；`turnAction` 四值、`source` 两值、`latencyMs`、`confidence` | ✅ 一致（`fast-decision.ts:15-21,23,58-101,108-112`） |
| `fast-decision-provider.ts` L15-16 两个常量；四类 provider 默认预算；超时 `AbortSignal.timeout(...)` 熔断后走 deterministic fallback | ✅ 一致（L15-16, L333/L539/L1006/L1213, L362/L568/L1036/L1243, `DeterministicFastDecisionFallback` L136-248） |
| `voice-coordinator.ts` 忙态同步等待 provider；闲态本地兜底 + 远端异步刷新 | ✅ 忙态 `await decide()` L1959-1960；闲态 L2032-2074（行号区间见 V03-M2） |
| `instant-command-router.ts` 在 provider 之前先匹配 `barge_in_stop` | ✅ 一致（`matchInstantCommand` L1655-1658，早于 L1956 起的 provider 决策块；`barge_in_stop` 路由 `instant-command-router.ts:84`） |
| 客户端 `AdaptiveVadEngine`（headset ~180ms / speaker ~320ms 确认窗 + EMA 噪声底） | ✅ 一致（`voice-vad.ts:14-16,88` `triggerWindowMs = conservative ? 320 : 180`；EMA 噪声底 L103-104） |
| 既有回放/压力脚本 `scripts/eval-orchestration-replay.ts`、`scripts/eval-voice-live-stress.ts`；数据集目录 `tests/eval/datasets/`（`timeline-30d-v1.jsonl`） | ✅ 均存在（`scripts/` 下 6 个 eval 脚本；`tests/eval/datasets/` 6 个数据集文件） |
| `.eval-results/` 与 `/data/` 已 gitignore | ✅ 一致（`.gitignore:18` `.eval-results/`；`.gitignore:29` `/data/`） |
| 数据集 schema 字段：`sessionId`/`inputTurnId`/`activeOutputTurnId` 必填 | ✅ 一致（`fast-decision.ts:59-61`；FR-5 `spec.md:79` 由 harness 填确定性占位值） |
| 既有 voice 测试 glob `apps/gateway/src/__tests__/voice-*.test.ts` | ✅ 命中 10 个测试文件（含 `voice-duplex-and-decision.test.ts`、`voice-providers.test.ts`、`voice-coordinator.test.ts` 等） |
| 正则名 `EXPLICIT_BARGE_IN_RE` / `INLINE_BARGE_IN_RE` / `BACKCHANNEL_RE` | ✅ 一致（`fast-decision-provider.ts:116,119,122`） |

## 可执行性评估

- 下一个会话仅凭 `spec.md` + `tasks.md` 可直接开工：新增文件路径、CLI 参数（`--dataset` / `--provider` / `--out-dir`）、schema 字段、指标公式、正反用例与证据出口均已钉死；任务依赖 Task 1 → 2 → 3 → 4 单目标串行（`tasks.md:8,23,39,53`）。
- 离线确定性约束可落地：provider 经注入构造，远端走可脚本化 fetch 替身（固定延迟/可注入错误），不触达公网、不读凭证（FR-1 `spec.md:75`；TR-2.3 `tasks.md:33`）。
- 遗留动作：落地时按 V03-M2 订正行号区间，按 V03-M3 补一条越类 GT 反向用例；均不阻塞开工。

## 结论

**PASS WITH ISSUES**

- 无 Blocker、无 Major；§5 要求的六类指标 + P50/P95 + CPU/RSS 全部覆盖，220/260ms 超时契约有守护断言且与源码一致；三层分拣、单目标、P0 验收与防加戏红线符合 lean 规则。
- 待办均为 Minor：M2 行号区间订正、M3 反向用例补全、M1 篇幅说明、M4 流程项记录。

## 第二轮复核（r2）

- **复核方式**：重读修订后 `spec.md`（143 行）/ `tasks.md`（61 行），逐条核对 r1 findings 关闭状态；重新打开 `voice-coordinator.ts` 核对修订后的行号引用；未改动 spec/tasks，未执行 git 操作。

### Finding 关闭状态

| Finding | 级别 | r2 状态 | 证据 |
|---|---|---|---|
| V03-M1 篇幅说明 | Minor | **Closed** | `spec.md:92` Constraints 新增「篇幅说明」，明确按 `.trae/specs` 格式编写、正文略超 2000 字指引、无注水或防御性抽象。 |
| V03-M2 行号区间偏窄 | Minor | **Closed** | `spec.md:27` 改为「L2032-2074：本地兜底 L2036，远端异步 Promise 发起 L2057-2059，回调落库 L2062-2066」。复核源码：L2036 `localFallbackDecisionProvider.decide`、L2057-2059 `invokeBgDecision`/`bgPromise`、L2062-2066 `.then` 回调落库 `latestAsyncFastReaction`，逐一吻合。 |
| V03-M3 反向用例不全 | Minor | **Closed** | `spec.md:113` AC-2 反向用例补入「非 `noise` 类标注越类 GT（如 `backchannel` 样本 GT 标 `interrupt_and_reply`）」；`tasks.md:16` TR-1.1 同步列为第六类反向用例，退出非 0。 |
| V03-M4 流程项记录 | Info | **Closed（无需动作）** | Task 4 仍为复核归档流程步骤，与体例一致；未构成捆绑。 |

### 新发现问题

- **Blocker**：无。
- **Major**：无。
- **Minor**：无。

### 一致性复核

- 三层分拣未变：P0（标注集/校验器、harness/指标、超时守护）、进阶（联机远端、声学情绪、VAD 回放、标签体系）、条件触发（微调、NPU/阈值搜索/远场）无跨层泄漏；声学情绪评测仍排除出 P0（`spec.md:18`）。
- 未发现新增前后矛盾：AC-1…AC-5 仍为本机可判 P0；指标公式、schema 字段、220/260 契约守护与 r1 复核一致；`spec.md:63` 条数下限 18+14+14+14=60 自洽。
- 源码事实复核：`fast-decision-provider.ts` L15-16 常量 220/260、四类 provider 默认预算、`fast-decision.ts` schema 枚举均与 r1 结论一致，未发现新的引用错误。

### r2 结论

**PASS**

r1 全部 Minor/Info 项已关闭，无新增 Blocker/Major/Minor；规格可直接进入实施。
