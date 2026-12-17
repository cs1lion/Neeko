# Neeko Final Mile 阶段 3 总结报告（PHASE_3_REPORT）

- **报告版本**：v1.0（Phase 3 — Codebase Reduction，已完成首批安全去重与全仓审计）
- **基线 Commit**：`main @ 93ea739`
- **已落地提交**：
  - `c89f5a6`：`refactor(memory,brain): remove duplicate sqlite/fts/fast-mind shims and unused migration aliases (P3-1)`
  - `284da92`：`refactor(gateway,brain,rendering): deduplicate sha256, asRecord, parseControlPayload, and resolveThreeToneMapping (P3-2)`

---

## 1. 阶段状态：`IN PROGRESS — SAFE BATCHES VERIFIED & LANDED`（低风险高价值批次已全绿落盘，大体积历史脚本归档待用户拍板）

1. **已完成并全绿验证的实质精简**：
   - **Batch P3-1（`-201 / +30` 行，删除 3 个冗余文件）**：移除 `apps/brain/src/{sqlite-compat,fts-tokenizer,fast-mind-engine}.ts` 及 `packages/memory/src/storage/migrate-from-brain.ts` 中 5 个零引用别名导出，彻底闭环 Phase 1 登记的 `DRIFT-04`（双份 FTS5 分词器实现漂移）。
   - **Batch P3-2（`-110 / +73` 行，13 个文件）**：将分散在 `apps/gateway` 的 4 份 `sha256` 与 3 份 `asRecord`、分散在 `apps/brain` 的 3 份 `parseControlPayload`、以及分散在 `apps/client` 与 `apps/rendering-lab` 的 2 份 `resolveThreeToneMapping` 分别收口为单一权威实现。
   - **全量回归门禁**：`typecheck`（14/14，`23.92s`）、`lint:arch`（14/14，`6.82s`）与 `verify:all`（5/5 支柱 / 75/75 用例 / 58/58 门禁，chaos C4 `7.28ms`、`l2_recall_at_k=0.9571`）全部 PASS。
2. **防误删与边界守护**：
   - 全仓 13 个 `package.json` 依赖扫描确认 0 个无用运行时依赖；明确保留 `sandbox-worker-main.ts`（容器入口）、`undici`（代理感知 fetch/WS）以及 `brain`/`gateway` 各自的 `http-utils.ts`（守住 `@neeko/protocol` 浏览器安全边界）。

---

## 2. 未处理项与待用户拍板事项

1. **低风险可继续执行（`P3-3`）**：`packages/live2d/src/` 内部 9 处重复数学函数（`clamp`×5、`clampUnit`×2、`smoothstep`×2）收敛至 `packages/live2d/src/engine/math.ts`。
2. **需用户拍板的大体积归档候选（`P3-4`，约 `21,500–25,000` 行，占全仓非测试代码 ~13–15%）**：
   - `scripts/blender/` 与 `scripts/derived/` 中的历史一次性 3D 资产烘焙/绑骨脚本（含 10 个零引用脚本 `2,838` 行）；
   - `apps/rendering-lab/experiments/anime-material-lab/` 历史 G3/G4 材质研究实验目录。
   - 建议明确哪些可打 Tag 归档并迁出主仓（例如移至资产仓），避免在线主仓长期背负离线建模脚本。
3. **高耦合大文件拆分（`C-11`，留待后续专题）**：`voice-coordinator.ts`（3,902 行）、`governed-brain.ts`（3,861 行）、`brain-store.ts`（2,722 行）涉及核心状态机，须在行为锁死的前提下按子职责分批拆解。

---

## 3. 阶段 3 交付物清单（`docs/final-mile/phase-3/`）

1. `REDUCTION_CANDIDATES.md` — 全仓候选与静态/运行时证据
2. `DELETION_PROPOSALS.md` — 分批删除提案、风险等级与回滚方式
3. `BEHAVIORAL_EQUIVALENCE.md` — 行为等价验证矩阵与实测结果
4. `DEPENDENCY_REDUCTION.md` — 13 个工作区 `package.json` 依赖审计
5. `REDUCTION_METRICS.md` — 基线与精简前后量化指标
6. `PHASE_3_REPORT.md` — 本总结报告
