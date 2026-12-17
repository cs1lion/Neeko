# Neeko Final Mile 阶段 3 总结报告（PHASE_3_REPORT）

- **报告版本**：v1.1（Phase 3 — Codebase Reduction，全部低风险安全精简批次 P3-1 ~ P3-4 已全绿落盘）
- **基线 Commit**：`main @ 93ea739`
- **已落地提交**：
  - `c89f5a6`：`refactor(memory,brain): remove duplicate sqlite/fts/fast-mind shims and unused migration aliases (P3-1)`
  - `284da92`：`refactor(gateway,brain,rendering): deduplicate sha256, asRecord, parseControlPayload, and resolveThreeToneMapping (P3-2)`
  - `d78daba`：`refactor(live2d): consolidate duplicate clamp, clampUnit, and smoothstep into engine/math (P3-3)`
  - `2b1ef1f`：`refactor(brain): remove remaining memory pass-through shims and deduplicate LLM tracing wrapper (P3-4)`

---

## 1. 阶段状态：`PASS — LOW-RISK BATCHES COMPLETE`（P3-1 ~ P3-4 共 4 批独立提交全部全绿验证，大体积离线脚本归档 P3-5 待用户决策）

1. **已完成并全绿验证的实质精简（共净删 4 文件、`-454 / +151` 行、消除 22 处重复实现 + 5 个死别名）**：
   - **Batch P3-1（`c89f5a6`）**：移除 `apps/brain/src/{sqlite-compat,fts-tokenizer,fast-mind-engine}.ts` 及 5 个零引用迁移别名，彻底闭环 Phase 1 `DRIFT-04`。
   - **Batch P3-2（`284da92`）**：统一 `gateway` 的 `sha256`/`asRecord`、`brain` 的 `parseControlPayload` 与 `rendering-core` 的 `resolveThreeToneMapping`。
   - **Batch P3-3（`d78daba`）**：将 `packages/live2d` 内部 9 处重复数学函数收敛至 `packages/live2d/src/engine/math.ts`。
   - **Batch P3-4（`2b1ef1f`）**：移除 `apps/brain/src/{speculative-working-self,open-loop-engine}.ts` 剩余记忆薄转发层，合并 `mind-reasoner.ts` 与 `dreaming-v2.ts` 中 73 行重复 `wrapReasoningProviderWithTracing`。
   - **全量回归门禁**：`typecheck`（14/14，`23.05–29.17s`）、`lint:arch`（14/14）、`packages/live2d`（4/4）、`speculative-open-loop`（3/3）与 `verify:all`（5/5 支柱 / 75/75 用例 / 58/58 门禁，chaos C4 `7.28–11.32ms`、`l2_recall_at_k=0.9571`）全部 PASS。
2. **防误删与边界守护**：
   - 全仓 13 个 `package.json` 依赖扫描确认 0 个无用运行时依赖；明确保留 `sandbox-worker-main.ts`（容器入口）、`undici`（代理感知 fetch/WS）以及 `brain`/`gateway` 各自的 `http-utils.ts`（守住 `@neeko/protocol` 浏览器安全边界）。

---

## 2. 未处理项与待用户拍板事项

1. **需用户拍板的大体积归档候选（`P3-5`，约 `21,500–25,000` 行，占全仓非测试代码 ~13%–15%）**：
   - `scripts/blender/` 与 `scripts/derived/` 中的历史一次性 3D 资产烘焙/绑骨脚本（含 10 个零引用脚本 `2,838` 行）；
   - `apps/rendering-lab/experiments/anime-material-lab/` 历史 G3/G4 材质研究实验目录。
   - 建议打归档 Tag 后迁出或移除，避免在线主仓长期背负离线建模脚本。
2. **高耦合大文件拆分（`C-11`，留待后续专题）**：`voice-coordinator.ts`（3,902 行）、`governed-brain.ts`（3,861 行）、`brain-store.ts`（2,722 行）涉及核心状态机，须在行为锁死的前提下按子职责分批拆解。

---

## 3. 阶段 3 交付物清单（`docs/final-mile/phase-3/`）

1. `REDUCTION_CANDIDATES.md` — 全仓候选与静态/运行时证据
2. `DELETION_PROPOSALS.md` — 分批删除提案、风险等级与回滚方式
3. `BEHAVIORAL_EQUIVALENCE.md` — 行为等价验证矩阵与实测结果
4. `DEPENDENCY_REDUCTION.md` — 13 个工作区 `package.json` 依赖审计
5. `REDUCTION_METRICS.md` — 基线与精简前后量化指标
6. `PHASE_3_REPORT.md` — 本总结报告
