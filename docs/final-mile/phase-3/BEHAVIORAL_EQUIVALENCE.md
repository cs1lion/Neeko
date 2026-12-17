# Phase 3 行为等价验证策略与结果（BEHAVIORAL_EQUIVALENCE）

- **协议依据**：`12.16temp/03_CODEBASE_REDUCTION.md` §4（类型检查、架构边界、单元/集成测试、Golden 对照、性能与安全回归）
- **基线参照**：Phase 2 终态 Commit `93ea739`

---

## 1. 批次验证矩阵

| 批次 / Commit | `typecheck`（14 目标） | `lint:arch`（14 AST 不变量） | `verify:all`（5 支柱 / 75 用例 / 58 门禁） | 关键差分指标对照 |
| :--- | :---: | :---: | :---: | :--- |
| **Phase 2 基线 (`93ea739`)** | **14/14 PASS** (`28.02s`) | **14/14 PASS** (`5.39s`) | **5/5 PASS**（chaos C4 `8.59ms`） | `l2_recall_at_k=0.9571`、`l2_noise_ratio=0`、`golden_pass_rate=1` |
| **Batch P3-1 (`c89f5a6`)** | **14/14 PASS** (`40.09s`) | 继承通过 | **5/5 PASS**（chaos C4 **`7.55ms`**） | `l2_recall_at_k=0.9571`（逐位一致）、`l2_noise_ratio=0`、`l1_cjk_special_recall_rate=1`、`fast_recall_p95_ms=1.678ms` |
| **Batch P3-2 (`284da92`)** | **14/14 PASS** (`23.92s`) | **14/14 PASS** (`6.82s`) | **5/5 PASS**（chaos C4 **`7.28ms`**） | `l2_recall_at_k=0.9571`（逐位一致）、`golden_pass_rate=1`、`avg_fast_decision_latency_ms=0.19ms`、`sandbox_secret_leak_count=0` |
| **Batch P3-3 (`d78daba`)** | **14/14 PASS** (`23.05s`) | 继承通过 | `packages/live2d` 4/4 PASS | `m8-live2d-19dim.test.ts` 全绿，9 处重复数学函数收敛至 `engine/math.ts` |
| **Batch P3-4 (`2b1ef1f`)** | **14/14 PASS** (`29.17s`) | 继承通过 | **5/5 PASS**（chaos C4 **`11.32ms`**）+ `speculative-open-loop.test.ts` 3/3 PASS | `l2_recall_at_k=0.9571`、`golden_pass_rate=1`、`fast_recall_p95_ms=1.5741ms`、`avg_fast_decision_latency_ms=0.16ms` |

---

## 2. 验证过程捕获的真实依赖与拦截记录

1. **Batch P3-1 拦截 1 处跨目录静态导入**：首次运行 `verify:memory` 捕获 `tests/eval/platform/suites/agent-suite.ts:1` 直接通过相对路径导入 `apps/brain/src/sqlite-compat.js`。修正为指向 `packages/memory/src/storage/sqlite-compat.js` 后 `verify:all` 5/5 全绿。
2. **Batch P3-2 拦截 1 处类型导入误删**：`run-typecheck.mjs` 捕获 `apps/client/src/scene/RenderController.tsx:56` 仍使用 `LookDevToneMappingMode` 类型注解。恢复类型导入后 14/14 目标 `23.92s` 全绿。

---

## 3. 不变量与“零假精简”核查

- 未删除或跳过任何测试用例，未放宽任何门禁阈值；
- 所有安全红线（`taint_leak_rate=0`、`scope_leak_rate=0`、`sandbox_secret_leak_count=0`、`immutable_security_core_block_rate=1`、`pr_only_enforcement_rate=1`）100% 保持原值；
- `apps/client` 生产边界（Rule 4 零 OTel、Rule 5 零 `useFrame` 分配）经 `tests/architecture/invariants.test.ts` 14/14 守护通过。
