# Phase 3 代码库精简候选清单与证据（REDUCTION_CANDIDATES）

- **协议依据**：`12.16temp/03_CODEBASE_REDUCTION.md` §2（建立完整候选清单，核验静态引用、动态导入、CLI、事件名、容器入口与部署脚本）
- **基线 Commit**：`main @ 93ea739`（Phase 2 完成态）
- **全仓基线规模（不含 `.claude/` 本地工作树）**：`362` 非测试源码文件（`165,023` 行）+ `194` 测试文件（`67,445` 行）= `556` 文件（`232,468` 行）。

---

## 1. 已核实并执行的低风险高价值候选（Batch P3-1 & P3-2）

| 编号 | 类别 | 文件 / 符号范围 | 静态与运行时证据 | 状态 |
| :--- | :--- | :--- | :--- | :---: |
| **`C-01`** | 重复实现（且已漂移） | `apps/brain/src/fts-tokenizer.ts`（119 行） | 与 `packages/memory/src/storage/fts-tokenizer.ts` 重复且**已落后**（缺失 ASCII 实体优先防 24 词截断修复，对应 Phase 1 `DRIFT-04`）；全仓仅 `apps/brain/src/brain-store.ts` 1 处调用（测试中仅作为路径字符串断言）。 | **已执行（P3-1）** |
| **`C-02`** | 重复实现 | `apps/brain/src/sqlite-compat.ts`（45 行） | 与 `packages/memory/src/storage/sqlite-compat.ts` 100% 重复，且维护独立 `warningFilterInstalled` 闭包状态；`apps/brain` 已依赖 `@neeko/memory`。 | **已执行（P3-1）** |
| **`C-03`** | 无价值转发薄层 | `apps/brain/src/fast-mind-engine.ts`（14 行） | 纯 `export { ... } from '@neeko/memory'` 薄转发文件；仅 4 处引用（`index.ts`、`memreal-bench-kit.ts`、`eval-memory-l2.ts`、`eval-memory-l3.ts`），可直接指向 `@neeko/memory` 并在 `apps/brain/src/index.ts` 保持公共导出兼容。 | **已执行（P3-1）** |
| **`C-04`** | 未使用冗余别名 | `packages/memory/src/storage/migrate-from-brain.ts`（5 处导出） | `migrateFromBrain`、`migrateFromBrainToMemory`、`runBrainMemoryMigration`、`migrateBrainDatabase`、`resolveMemoryPaths` 全仓静态与动态引用均为 **0**（全仓统一调用 `migrateFromBrainV7`）。 | **已执行（P3-1）** |
| **`C-05`** | 重复工具函数 | `apps/gateway/src/{feishu-webhook,owner-auth,webhook-verify,channels/telegram-adapter}.ts`（4 份 `sha256`）及 `{feishu-webhook,channels/feishu-adapter,channels/telegram-adapter}.ts`（3 份 `asRecord`） | `apps/gateway/src/http-utils.ts` 已存在 `sha256` 私有实现；4 份 `sha256` 与 3 份 `asRecord` 行为完全一致。 | **已执行（P3-2）** |
| **`C-06`** | 重复业务逻辑 | `apps/brain/src/{remote-task-coordinator,self-evo-adapters,session-monitor}.ts`（3 份 `parseControlPayload`） | 3 份均为解析 MCP control-plane JSON payload（`structuredContent` / `structured` / `JSON.parse(text)`），以 `session-monitor.ts` 超集实现统一收口至 `apps/brain/src/http-utils.ts`。 | **已执行（P3-2）** |
| **`C-07`** | 重复渲染映射 | `apps/client/src/scene/RenderController.tsx`、`apps/rendering-lab/src/LabViewport.tsx`（2 份 `resolveThreeToneMapping`） | 两处均依赖 `@neeko/rendering-core` 的 `LookDevToneMappingMode` 且映射表 100% 相同，收口至 `@neeko/rendering-core`。 | **已执行（P3-2）** |

---

## 2. 后续可执行候选（低–中风险，待下一批推进）

| 编号 | 类别 | 文件 / 符号范围 | 规模 / 证据 | 风险 |
| :--- | :--- | :--- | :--- | :---: |
| **`C-08`** | 包内重复数学函数 | `packages/live2d/src/`（`clamp`×5、`clampUnit`×2、`smoothstep`×2） | 分布在 `deformer.ts`、`pendulum-physics.ts`、`avatar-runtime.ts`、`audio-lipsync.ts`、`mouth-solver.ts`、`live2d-body-realizer.ts`、`signal-bus.ts`，可收敛至 `packages/live2d/src/engine/math.ts`。 | 低 |
| **`C-09`** | 重复 SQLite 告警过滤 | `apps/mcp-host/src/sqlite-warning.ts`（34 行） | 与 `packages/memory/src/storage/sqlite-compat.ts` 的 `installSqliteWarningFilter` 完全相同；因 `apps/mcp-host` 当前未依赖 `@neeko/memory`，暂保留独立文件避免引入跨界依赖。 | 低（暂保留） |
| **`C-10`** | 未引用内部导出收窄 | `packages/protocol/src/{always-on,room,remote-task,avatar,voice,performance,choreography}.ts` 等 | 扫描发现部分细粒度子 Schema / 常量仅在同文件内部被聚合引用；收窄为非 `export` 需确认无外部消费者或测试反射依赖。 | 中 |
| **`C-11`** | 超大单文件职责拆分 | `apps/gateway/src/voice/voice-coordinator.ts`（3,902 行）、`apps/brain/src/governed-brain.ts`（3,861 行）、`apps/brain/src/brain-store.ts`（2,722 行） | 属于高耦合核心编排模块，按 §6 排在最后阶段小步拆分（严禁为降文件数而反向合并）。 | 高 |

---

## 3. 历史脚本与实验产物候选（需用户拍板归档或删除）

全仓 `scripts/` 占非测试代码总量的 **27.1%（62 文件 / 44,712 行）**，`apps/rendering-lab/experiments/anime-material-lab/` 另占实验代码，其中存在大量一次性历史资产烘焙 / LookDev 研究脚本：

| 编号 | 范围 | 规模 | 静态引用证据 | 建议处置 |
| :--- | :--- | ---: | :--- | :--- |
| **`C-12`** | 10 个零引用脚本：`scripts/live-verify-e2e.ts`（711 行）、`scripts/derived/g8_fix_mesh_and_textures.py`（571 行）、`scripts/derived/g7_build_anime_assets.py`（451 行）、`scripts/derived/g7_build_face_sdf.py`（228 行）、`scripts/derived/fix-leg-seam-textures.py`（199 行）、`scripts/inspect-memory.ts`（192 行）、`scripts/blender/g7_bake_body_ao.py`（144 行）、`scripts/rendering-lab/g3-defacet-albedo.py`（143 行）、`scripts/derived/g7_tune_vrm_materials.mjs`（126 行）、`scripts/rendering-lab/g4_bake_mask_feather.py`（73 行） | **2,838 行** | 在代码、配置、`package.json` 与 CI 中均为 0 引用；但部分可能为人工按需执行的离线 3D 资产重建或排障工具。 | **需用户确认**哪些已由 `neeko_g4_v1.vrm` 冻结替代可删除/归档至独立资产仓，哪些需保留为人工运维工具。 |
| **`C-13`** | `scripts/blender/` 历史建模/绑骨脚本（如 `extract_and_fit_hunyuan_parts.py` 3,165 行、`build_gemini_catgirl_garments.py` 2,228 行、`build_neeko_stage2_cel.py` 2,210 行等） | **~18,000+ 行** | 离线 Blender 资产生成流水线，不参与在线服务运行与 CI。 | **需用户确认**是否迁移至独立资产仓库（如 `D:\Neeko-Live2D` / 资产归档仓）以将主应用仓代码量直接削减 ~15–20%。 |
| **`C-14`** | `apps/rendering-lab/experiments/anime-material-lab/`（含 `scene-lab.ts` 1,187 行及 2 个零引用 Python 审计脚本 480 行） | **~3,500+ 行** | G3/G4 材质研究实验目录，已沉淀至 `packages/rendering-core`。 | **需用户确认**是否归档移除。 |

---

## 4. 明确排除删除的项（防误删核验）

1. **`apps/mcp-host/src/sandbox-worker-main.ts`（11 行）**：虽无 TypeScript 静态导入，但为 `coding-sandbox` 容器独立入口，刻意与控制面 `main.ts` 隔离以守住安全边界（**绝对保留**）。
2. **`apps/brain/src/http-utils.ts`（87 行）与 `apps/gateway/src/http-utils.ts`（106 行）**：两文件高度相似，但公共共享包 `@neeko/protocol` 被浏览器端 `apps/client` 直接导入，严禁引入 `node:crypto` / `node:http`（受 `tests/architecture/invariants.test.ts` 守护）。为避免新增纯 Node 工具包增加包数量，**刻意保持各自独立**。
3. **`apps/gateway` 的 `undici` 依赖**：虽 Node 22 内置 `fetch`，但 `proxy-fetch.ts` 与 `voice/ws-proxy.ts` 显式依赖 `undici.EnvHttpProxyAgent` 与 `undici.WebSocket` 处理代理通道（**绝对保留**）。
