# F — P0 基线验证报告

- 执行时间：2026-12-15 23:24–23:28（Asia/Shanghai）
- 执行位置：主仓库 `D:\Neeko-project`，`main` 工作区干净，HEAD = `b784df1f4e1394c175d0e9ac8c010e7cf9b3e1f2`（E3/E4 文档提交已落地，未含本 F 文档提交）
- 运行环境：Node `v22.23.2`、pnpm `11.21.0`、`CI=true`、Windows / PowerShell
- 原始日志：`D:\neeko-p0-audit\raw\phase-f\F1-verification.log`
- 原则：只验证、如实记录；**未为让测试变绿而修改任何无关代码**；日志中由故障注入用例主动打印的 `failed/error/stderr` 属于预期断言输出，不是测试失败。

## 1. 主线四道门禁（顺序执行）

| # | 命令 | 退出码 | 耗时 | 结果 |
|---|------|-------:|-----:|------|
| 1 | `pnpm typecheck`（全仓） | 0 | 127 s | 通过 |
| 2 | `pnpm lint:arch`（`vitest run tests/architecture/invariants.test.ts`） | 0 | 7 s | 1 个测试文件 / **13 个用例全部通过** |
| 3 | `pnpm test`（全仓单测） | 0 | 82 s（vitest 统计 Duration 79.80 s） | **167 个测试文件 / 958 个用例全部通过** |
| 4 | `pnpm --filter @neeko/client build`（`tsc --noEmit && vite build`） | 0 | 19 s（其中 `vite build` 2.10 s） | 构建成功 |

汇总行（日志末行）：

```
SUMMARY typecheck=0 lintArch=0 test=0 build=0
```

架构门禁覆盖的关键不变量（节选，均通过）：零 AI 厂商 SDK 依赖/导入；`@neeko/telemetry` 与 `@opentelemetry/*` 仅服务端、`@opentelemetry/api` 固定 `1.9.0`；非测试 TS 源码零显式 `any`。

### 1.1 非阻断警告（如实保留，未处理）

- client 生产构建产生 chunk 体积超 `900 kB` 的提示（rolldown code-splitting / `chunkSizeWarningLimit` 建议）。**退出码为 0**，不影响产物正确性；是否做代码分割优化属于后续工作，P0 不擅自改动。
- 测试过程中出现的 `[voice-stitcher] manifest load failed ... TypeError/SyntaxError`、`RemoteTaskCoordinator ... survives per-task host errors`、sandbox `non-zero CLI exit`、Brain redline 等输出，均为对应测试用例**故意注入并断言的错误路径**，最终统计仍为 958 全通过。

## 2. M8.5 定向验证（拆分提交前后）

M8 工作区 `D:\Neeko-m8-orchestration`，在 E1 先备份再测试，并按约束拆成两个可独立编译/测试的逻辑提交。

| 阶段 | 范围 | 结果 | 日志 |
|------|------|------|------|
| 拆分前 | M8.5 两个相关测试文件 | 2 文件 / **8 用例通过**（13.28 s） | `phase-e\E1-m85-targeted-fulltree.log` |
| 提交 c1 `c67ee3e`（`feat(live2d)`：8 文件，+1439/−282） | live2d 定向测试 + `@neeko/live2d` 包级 typecheck | 1 文件 / **4 用例通过**；`TYPECHECK_LIVE2D_EXIT=0` | `phase-e\E1-commit1-live2d.log` |
| 提交 c2 `4d0b4f4`（`feat(client)`：6 文件，+1239/−21） | client 两个测试文件 + client 包级 typecheck | 2 文件 / **8 用例通过**；`TYPECHECK_CLIENT_EXIT=0` | `phase-e\E1-commit2-client.log` |

两个提交各自都能独立通过对应测试与类型检查，因此未合并为单个大提交。M8 分支**未合并 main**，按计划独立推送。

## 3. 本轮未运行 / 不能据此声称通过的项目

为避免把“历史声称”误记为“本轮验证”，明确列出 P0 F 阶段**没有**复跑或受外部条件阻塞的验证：

1. **M8 与 main 的集成验证**：M8（`4d0b4f4`）按约束保持独立分支，未合并、未在合并树上跑全量测试；其验证仅为上述包级/定向测试。
2. **M6.2 镜像重建 / 部署类验证**：依赖外部镜像仓库、Docker/部署环境与密钥，属外部阻塞，本轮未执行；`C_*` 文档中记录的是历史证据，不代表本轮重新部署成功。
3. **`eval:l1`、`verify:all` 等评测/聚合脚本**：历史提交（如 `308a7d7`）与文档中有接入记录，但本轮 F 门禁未逐条复跑这些脚本；本轮可背书的是上面四条主线命令与 M8 定向测试。
4. **G4 渲染 QA FAIL**：`neeko_g4_v1` 的 QA 门禁失败是**留档的质量结论**（美术/渲染指标未达标），不是单元测试失败，也未在 P0 中被修改或掩盖；见 `C_FEATURE_COMPLETENESS_CATALOG.md` 与渲染审计 `findings\g0-g5-rendering-pipeline.md`。
5. **真实第三方联调 / E2E / 真机音视频**：Fish Audio、飞书、Notion、GitHub Actions、ngrok 等外部服务的实时联调不在本地门禁范围内。
6. **性能、显存、包体积阈值**：除构建 chunk 警告外未做专项基准测试。

## 4. 结论

在 **`b784df1`** 这一 main 提交上，可在本地复现的主线工程门禁（typecheck / 架构约束 / 全量单测 / client 生产构建）**全部为绿**；M8.5 两个拆分提交均有独立测试与类型检查背书。上述未运行项与外部阻塞已如实标注，未通过修改无关代码或删除测试来制造绿色结果。
