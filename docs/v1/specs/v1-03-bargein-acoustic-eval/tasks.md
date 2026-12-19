# V1 Task 03 中文打断识别与声学情绪评测回放工具 - 实施计划

> 边界：本切片只新增回放 harness、校验器与冻结数据集，不改 `apps/gateway` / `apps/client` / `packages/protocol` 业务代码；不执行任何 git 操作。所有任务在主工作树或独立 worktree 中完成后，文件清单须与 spec「接口与文件边界」一致。

## Task 1: 冻结首批中文打断标注集并实现 schema 校验器
- **Status**: `pending`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 新建 `tests/eval/datasets/voice-bargein-v1.jsonl`：逐条标注 transcript、`category`、`isFinal`、`assistantBusy`、`playedMs`、`vadProfile`、`audioRef`（可选）、`groundTruth`、`note`。
  - 覆盖分布：总数 ≥ 60；`explicit_bargein` ≥ 18、`backchannel` ≥ 14、`yield_partial` ≥ 14、`noise` ≥ 14；`ignore_noise` 仅用于 `noise` 类。
  - 标注样例需覆盖现有正则词表中的显式打断（等等/停/不对/换一个…）、附和（嗯嗯/对/哈哈/继续…）、半成品语音与噪声/口癖；易混淆边界（如「不对」在附和语境 vs 打断语境）在 `note` 中说明判定依据。
  - 新建 `scripts/validate-voice-bargein-dataset.ts`，导出 `validateVoiceBargeinDataset()`：校验 Zod schema、标签枚举、id 唯一、`audioRef` 文件存在（若提供）、分类与 GT 一致性；非法条目给出可读错误并退出非 0。
- **Acceptance Criteria Addressed**: AC-2, AC-4
- **Test Requirements**:
  - `rule` TR-1.1: 校验器单测覆盖正向合法集，以及缺 `groundTruth`、非法标签、重复 id、悬空 `audioRef`、`noise` 类误标非 `ignore_noise`、非 `noise` 类越类 GT（如 `backchannel` 样本 GT 标 `interrupt_and_reply`）六类反向用例，均拒绝且退出非 0。
  - `rule` TR-1.2: 报告/校验输出可核对四类条数与总数，满足 spec P0 条数下限。
- **Notes**: 不做训练/验证集划分；音频背书为可选字段，不强制首批全量 WAV；不引入网络或凭证。

## Task 2: 实现离线回放 harness 与指标计算
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 新建 `scripts/eval-voice-bargein-replay.ts`：经注入方式构造 provider（`fallback` 为默认；远端 provider 走可脚本化 fetch 替身，支持固定延迟与可注入超时/错误）；逐条按 `FastDecisionInputSchema` 构造输入并调用 `decide()`。
  - 按 spec 公式统计：误打断率、漏打断率、噪声误触发率、回退率、超时率、P50/P95、CPU ms/决策、峰值 RSS MB；记录逐条明细（id、category、GT、pred、source、latencyMs、timedOut）。
  - 输出 `.eval-results/voice-bargein-v1/report.json` 与控制台摘要；CLI 支持 `--dataset`、`--provider`、`--out-dir`。
  - 离线替身不得触达公网；harness 不读取 `*_API_KEY`，不 import AI vendor SDK。
- **Acceptance Criteria Addressed**: AC-1, AC-4, AC-5
- **Test Requirements**:
  - `rule` TR-2.1: 用构造的小数据集 + 脚本化替身跑通 harness，断言六类指标字段、分母与逐条明细存在；替身固定时二次运行指标一致。
  - `rule` TR-2.2: 指标单测用已知 GT/pred 对算例复算误打断/漏打断/噪声误触发/回退/超时，公式结果与脚本一致。
  - `rule` TR-2.3: 静态检查确认 harness 无 `fetch(http` 直连远端、无凭证读取、无 vendor SDK import；protocol/gateway 决策路径零新增依赖。
- **Notes**: 不做 provider 在线 A/B、不做阈值搜索或趋势图；远程联机跑分属进阶项。

## Task 3: 超时契约守护与基线回归
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - 新增/补充守护测试：断言 `DEFAULT_FAST_DECISION_TIMEOUT_MS === 220`、`DEFAULT_HOSTED_DECISION_TIMEOUT_MS === 260`，工厂默认预算选择（jev/http→220，gemini/openai-decisions→260）与现有实现一致。
  - 运行既有 gateway voice 测试与 typecheck，确认 harness 未造成回归；归档首份基线报告到 `.eval-results/voice-bargein-v1/`。
  - 核对写入文件清单，确认业务源码零改动、无 git 操作、无密钥入库。
- **Acceptance Criteria Addressed**: AC-3, AC-5
- **Test Requirements**:
  - `rule` TR-3.1: 超时常量与工厂预算选择断言通过；既有 `apps/gateway/src/__tests__/voice-*.test.ts` 全绿，无跳过、无放宽断言。
  - `rule` TR-3.2: typecheck 入口退出 0；基线 `report.json` 落盘且字段齐全；`git status --short` 显示业务源码零改动。
- **Notes**: 若既有测试因环境原因失败，保留原始错误并标记为环境阻塞，不得谎报通过或改阈值。

## Task 4: 规格复核与证据汇总
- **Status**: `pending`
- **Priority**: medium
- **Depends On**: Task 3
- **Description**:
  - 对照 spec 每条 AC 复核证据：报告字段、校验器正反用例、契约守护、文件边界。
  - 汇总首份基线读数（误打断/漏打断/噪声误触发/回退/超时/P50/P95/CPU/RSS）与未覆盖项（声学情绪、VAD 回放、联机远端），明确标注进阶/条件触发归属。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-3, AC-4, AC-5
- **Test Requirements**:
  - `rule` TR-4.1: 每条 AC 有对应证据条目；未覆盖项在汇总中注明触发条件与 backlog 位置（`docs/IDEAS_BACKLOG.md` 既有 Jev-Tiny 中文数据集条目）。
- **Notes**: 本任务只做复核与归档，不补做模型评测或阈值调优。
