# Phase 3 精简量化指标对照（REDUCTION_METRICS）

- **基线 Commit**：`main @ 93ea739`（Phase 2 完成态）
- **当前已完成批次**：`Batch P3-1`（`c89f5a6`）+ `Batch P3-2`（`284da92`）+ `Batch P3-3`（`d78daba`）+ `Batch P3-4`（`2b1ef1f`）

---

## 1. 全仓代码规模基线（不含 `.claude/`）

| 区域 | 非测试文件数 | 非测试行数 | 测试文件数 | 测试行数 |
| :--- | ---: | ---: | ---: | ---: |
| `scripts/` | 62 | 44,712 | 11 | 3,734 |
| `apps/client` | 91 | 33,593 | 46 | 13,411 |
| `apps/brain` | 47 | 20,970 | 46 | 14,124 |
| `apps/gateway` | 38 | 15,791 | 29 | 14,209 |
| `apps/rendering-lab` | 25 | 12,594 | 3 | 424 |
| `packages/memory` | 21 | 9,477 | 6 | 2,890 |
| `packages/live2d` | 15 | 6,241 | 1 | 411 |
| `apps/mcp-host` | 15 | 6,059 | 7 | 3,260 |
| `packages/rendering-core` | 11 | 5,444 | 1 | 785 |
| `packages/protocol` | 17 | 4,608 | 6 | 1,284 |
| `apps/showcase` | 6 | 2,972 | 2 | 519 |
| `packages/telemetry` | 7 | 1,310 | 7 | 864 |
| `packages/vrm-adapter` | 5 | 1,138 | 3 | 327 |
| `tests/` + `deploy/` + `vitest.config.ts` | 2 | 114 | 26 | 11,203 |
| **合计** | **362** | **165,023** | **194** | **67,445** |

---

## 2. 已落地批次前后对照（P3-1 ~ P3-4）

| 指标 | 基线（`93ea739`） | 当前（`2b1ef1f`） | 变化 | 实质复杂度收益 |
| :--- | ---: | ---: | ---: | :--- |
| 净删除冗余/薄转发文件数 | 0 | **-4 文件**（删 5 增 1） | **-4 文件** | 移除 `apps/brain/src/{sqlite-compat,fts-tokenizer,fast-mind-engine,speculative-working-self,open-loop-engine}.ts`，新增 `packages/live2d/src/engine/math.ts` |
| 净代码行数变化（`P3-1`–`P3-4`） | 165,023 | **164,720** | **-303 行**（`+151 / -454`） | 消除 22 处跨文件重复实现（含 73 行 OTel LLM 包装）+ 5 个零引用别名 |
| `DRIFT-04` 架构漂移（Phase 1） | 存在（双份 `fts-tokenizer` 行为分叉） | **已闭环清零** | **-1 架构漂移** | `apps/brain` 与 `@neeko/memory` 共享同一 FTS5 分词器、SQLite 告警过滤与记忆引擎 |
| `apps/gateway` 重复 `sha256` / `asRecord` | 5 份 / 3 份 | **1 份 / 1 份** | **-6 处重复** | 统一由 `apps/gateway/src/http-utils.ts` 维护 |
| `apps/brain` 重复 `parseControlPayload` / `wrapReasoningProviderWithTracing` | 3 份 / 2 份 | **1 份 / 1 份** | **-3 处重复** | 分别统一至 `http-utils.ts` 与 `mind-reasoner.ts` |
| 渲染端重复 `resolveThreeToneMapping` / `live2d` 数学函数 | 2 份 / 9 份 | **1 份 / 1 份** | **-9 处重复** | 分别统一至 `@neeko/rendering-core` 与 `packages/live2d/src/engine/math.ts` |
| 门禁回归 | `verify:all` 5/5、`typecheck` 14/14 | **全绿**（chaos C4 `7.28–11.32ms`、`typecheck` `23.05–29.17s`） | **零退化** | 行为与性能完全等价 |

---

## 3. 待用户审批批次的潜在体量预估

| 候选批次 | 预计削减规模 | 占非测试总行数比例 | 说明 |
| :--- | ---: | ---: | :--- |
| `P3-5`（历史离线 Blender/G3–G8 脚本 + `anime-material-lab` 归档迁移） | **~21,500 – 25,000 行** | **~13% – 15%** | 需用户拍板归档策略后执行 |
