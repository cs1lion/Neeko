# Phase 3 分批删除与合并提案（DELETION_PROPOSALS）

- **协议依据**：`12.16temp/03_CODEBASE_REDUCTION.md` §3 & §6（逐批记录范围、调用者、边界影响、等价假设、验证命令与回滚方式）

---

## Batch P3-1（已完成，Commit `c89f5a6`）：消除 `apps/brain` 中重复记忆/分词/SQLite 薄层与 `@neeko/memory` 死别名

- **范围**：
  - 删除 `apps/brain/src/sqlite-compat.ts`、`apps/brain/src/fts-tokenizer.ts`、`apps/brain/src/fast-mind-engine.ts`
  - 修改 `packages/memory/src/storage/migrate-from-brain.ts`（移除 5 个零引用别名导出）、`apps/brain/src/{brain-store,main,index,memreal-bench-kit}.ts`、`scripts/eval-memory-l{2,3}.ts`、`tests/eval/platform/suites/agent-suite.ts`
- **当前职责与调用者**：此前为 M3.1 独立抽取 `@neeko/memory` 后的历史残留副本与转发层；调用者仅限 `brain-store.ts`、`main.ts`、`memreal-bench-kit.ts`、2 个评测脚本与 `agent-suite.ts`。
- **公共接口与持久化影响**：`apps/brain/src/index.ts` 保留所有原有导出符号（改为直接从 `@neeko/memory` 重导出），公共 API 与 SQLite Schema 100% 兼容。移除的 5 个迁移别名全仓 0 调用。
- **行为等价假设**：`@neeko/memory` 的 `sqlite-compat.ts`、`fts-tokenizer.ts` 与 `fast-clock.ts` 为权威单一事实源；且统一 `fts-tokenizer` 顺带修复了 Phase 1 登记的 `DRIFT-04` 漂移。
- **风险等级**：**低**
- **验证命令**：`node scripts/ci/run-typecheck.mjs`、`node --disable-warning=ExperimentalWarning --import tsx scripts/verify.ts --pillar=all`
- **回滚方法**：`git revert c89f5a6`

---

## Batch P3-2（已完成，Commit `284da92`）：收口 `gateway` / `brain` / `rendering` 跨文件重复核心工具函数

- **范围**：
  - `apps/gateway/src/http-utils.ts` 导出共享 `sha256`、`asRecord`，删除 `feishu-webhook.ts`、`owner-auth.ts`、`webhook-verify.ts`、`channels/feishu-adapter.ts`、`channels/telegram-adapter.ts` 中的 7 处重复实现
  - `apps/brain/src/http-utils.ts` 导出共享 `parseControlPayload`，删除 `remote-task-coordinator.ts`、`self-evo-adapters.ts`、`session-monitor.ts` 中的 3 处重复实现
  - `packages/rendering-core/src/rendering-profile.ts` 导出共享 `resolveThreeToneMapping`，删除 `apps/client/src/scene/RenderController.tsx` 与 `apps/rendering-lab/src/LabViewport.tsx` 中的 2 处重复实现
- **公共接口与持久化影响**：仅新增内部模块导出、无外部协议与持久化格式变化；保留 `RenderController.tsx` 与 `LabViewport.tsx` 的外部 props/行为不变。
- **行为等价假设**：`sha256`、`asRecord`、`resolveThreeToneMapping` 与既有实现逐行等价；`parseControlPayload` 采用 `session-monitor.ts` 的超集实现（兼容 `structuredContent` 与 `structured`，保留非法非对象 payload 抛错语义）。
- **风险等级**：**低**
- **验证命令**：`node scripts/ci/run-typecheck.mjs`、`vitest run tests/architecture/invariants.test.ts`、`node --disable-warning=ExperimentalWarning --import tsx scripts/verify.ts --pillar=all`
- **回滚方法**：`git revert 284da92`

---

## Batch P3-3（已完成，Commit `d78daba`）：收敛 `packages/live2d` 内部重复数学函数

- **范围**：新增 `packages/live2d/src/engine/math.ts` 统一 `clamp`、`clampUnit`、`smoothstep`，替换 `deformer.ts`、`pendulum-physics.ts`、`avatar-runtime.ts`、`audio-lipsync.ts`、`mouth-solver.ts`、`live2d-body-realizer.ts`、`signal-bus.ts` 中的 9 处局部重复定义（`+22 / -35` 行）。
- **风险等级**：**低**
- **验证命令**：`vitest run packages/live2d`（4/4 PASS）、`node scripts/ci/run-typecheck.mjs`（14/14 PASS，`23.05s`）
- **回滚方法**：`git revert d78daba`

---

## Batch P3-4（已完成，Commit `2b1ef1f`）：移除 `apps/brain` 剩余记忆转发薄层并合并重复 LLM OTel 包装

- **范围**：
  - 删除 `apps/brain/src/speculative-working-self.ts` 与 `apps/brain/src/open-loop-engine.ts`（纯 `@neeko/memory` 转发层），更新 `brain-core.ts`、`governed-brain.ts`、`memreal-bench-kit.ts`、`speculative-open-loop.test.ts` 与 `index.ts`（保持公共导出 100% 兼容）
  - 将 `mind-reasoner.ts` 与 `dreaming-v2.ts` 中两份几乎完全一致的 70+ 行 `wrapReasoningProviderWithTracing` 参数化为 `stage: 'mind_reasoner' | 'dreaming'` 统一复用（`+26 / -108` 行）
- **风险等级**：**低**
- **验证命令**：`node scripts/ci/run-typecheck.mjs`（14/14 PASS，`29.17s`）、`vitest run apps/brain/src/__tests__/speculative-open-loop.test.ts`（3/3 PASS）、`node --disable-warning=ExperimentalWarning --import tsx scripts/verify.ts --pillar=all`（5/5 PASS，chaos C4 `11.32ms`）
- **回滚方法**：`git revert 2b1ef1f`

---

## Batch P3-5（需用户审批，中–高风险）：离线资产脚本与历史材质实验归档迁移

- **范围**：`scripts/derived/`、`scripts/blender/` 历史一次性烘焙脚本（~20,000+ 行）及 `apps/rendering-lab/experiments/anime-material-lab/`（~3,500+ 行）。
- **为何需审批**：不参与在线运行与 CI，但可能被用于人工复现 3D VRM 烘焙或 LookDev 对比；删除前需用户确认保留清单或目标归档仓库（如 `D:\Neeko-Live2D`）。
- **回滚方法**：归档前打 Git Tag（如 `archive/pre-p3-scripts-cleanup`）再迁移或移除，随时可恢复。
