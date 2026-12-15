# P0 / 阶段 C-3 — 功能级成果清单（Feature Completeness Catalog）

- 不按文件罗列，而按“实际完成的工程工作单元”归类。证据列为 commit / 文件 / 备份。
- “验证状态”严格区分：**有测试文件**、**文档声称通过（未复跑）**、**P0 未验证**。阶段 F 才实际执行门禁；本清单不把声称写成事实。

## 1. 总览

| # | 工作单元 | 主要 commit / 位置 | 当前归属 | 完整度 | 验证状态（P0 口径） | 重复/覆盖/遗漏风险 |
|---:|---|---|---|---|---|---|
| U1 | M3 记忆生产路由 SplitBrainStore + 迁移 + CLI | `3541485`；`apps/brain/src/split-brain-store.ts`、`scripts/inspect-memory.ts` | 已在 `main` | 完整 | 有 `split-brain-store.test.ts`；未复跑 | a6da 旧 worktree 副本与提交完全相同，非新工作 |
| U2 | M3 实时记忆增量/W02/W05/W09/SomaticBias | `1f717d0` | 已在 `main` | 完整 | 有 `memory-live-delta-wiring.test.ts`；未复跑 | — |
| U3 | M3.5 L1 确定性红线评测 + CI | `308a7d7`；`scripts/eval-memory-l1.ts`、`.github/workflows/ci.yml` | 已在 `main` | 完整 | 文档称 6/6；CI 含 `eval:l1`；未复跑 | ab45 未跟踪文件为修复前草稿，已被取代 |
| U4 | 语音 live-stress 调优 + 10 边界 golden | `c2e0ade` | 已在 `main` | 完整 | 文档称 golden 29/29；未复跑 | 大段 JSON/用例数据；旧 `probe2/` 报告被该提交删除（git 历史可找回） |
| U5 | M4 SAIBA 性能 IR / 无头编排器 / 多身体 Realizer | `c9a77bf`（WIP 侧支）+ 合并 `44e4771` | 已在 `main` | 完整（含 WIP 父节点） | 文档列举 performance-ir/orchestrator/realizer 等测试；未复跑 | M8 分支在此之后又改 Live2D 身体层，合并时需对齐 |
| U6 | M5 遥测摘要器 + 生产 span 属性 | `b6fc107`/`3985c20`（更早）、`fd4bbb3` | 已在 `main` | 完整 | 3 个测试扩展；无 producer→digestor 端到端测试 | `escalation_benefit` 单测信号后由 M7 补齐（`c47cd55`/`8150be0`） |
| U7 | M6.1 确定性六幕闭环验证 | `c72d511`；`scripts/verify-closure.ts` | 已在 `main` | 部分（范围受限） | 文档称 6/6·73 检查；脚本静态计数吻合；未复跑 | **不覆盖** flow-race P0-1/2/3；其修复在未合并 M8 `16d4c45` |
| U8 | M6.2 容器/云部署硬化 | `439b58f`、合并 `91cd2c0`（远端 main 当前点） | 已在 `main`/`origin/main` | 部分阻塞 | 文档：配置/网络/鉴权 live 检查通过；当前代码镜像重建被外部下载限速阻塞 | 未完成项，勿在 P0 伪装完成 |
| U9 | 前端交互连续性/可访问性大改 | `d93ae4d`；`apps/client/src/ui/continuity.ts` 等 20 文件 | 已在 `main` | 代码完整、**自动化验证缺口** | **零测试改动**；提交信息称 typecheck/build/295 测试/390×844 扫描，无归档日志；P0 未验证 | 审批卡无超时回退、焦点返回重复路径、输入框内 Esc 关闭等已知风险（findings） |
| U10 | G0–G3 渲染包拆分/Lab/QA/动漫材质 P1 | `5ecb7ff`、`5f08ab5`、`cfedc43`、`6affa95` | 已在 `main`（经 `4a9749d`） | 完整但有文档/资产缺口 | 多组单测 + QA 门限报告；未复跑；QA 未接 CI | 664 张证据 PNG 与派生 VRM 仅存 worktree/备份；`.cache` 42MB 重复纹理入库；profile JSON 与 TS 常量 SSS 色漂移 |
| U11 | G4 资产升级 + Eye/Face Shader | `09f1d8d` | 已在 `main` | 完整，QA 报告为 FAIL（附预期说明） | `qa_g4_v1` 1/27、`qa_g4_anime` 26/27 失败已入库；未复跑 | 本地 VRM 哈希/大小与审计不一致；模型被忽略，干净克隆缺失；dispose 顺序潜在缺陷 |
| U12 | G5 生产集成（G4 模型/FaceShadow/Eye） | `feb78e2`、`5440cc4` | 已在 `main` | 完整（默认切换） | 报告称构建/测试通过、离线预览 0 错误；未复跑 | 模型缺失时资产完整性测试 skip；硬编码 mask 强度/ID 字符串耦合 |
| U13 | G6 Unity URP 同模型评估 + 腿缝修复 | `1898487`、`e9ea099`，合并 `4a9749d` | 已在 `main` | 完整（结论：留在 Three.js） | Unity metrics 入库；13 张 PNG/VRM 仅 worktree | `QualitySettings.asset` 关闭副作用仍在 g0 worktree 未提交 |
| U14 | M7 记忆引擎加固/模型路由/跨通道/语音熔断/SMR/B4 体感 | `c47cd55`、`f3de6fb`、`68cd1e4`、`719f32b`、`8150be0`、`245a0a8`、`52c73b6`、`bd56e2a` | 已在 `main` | 完整（M7.3 holdout 未跑） | 文档称 155 文件/882 测试等；SMR 为 30 开发探针，holdout 20 未运行；P0 未复跑 | `e4e698d` 为同期不可达 WIP，需确认无独有改动 |
| U15 | G7 发光动漫 LookDev（brow-through/Face SDF/ILM/ Loft） | `83ea2d6`，合并 `4eb0c26` | 已在 `main` | 完整，文档滞后 | 27 例 QA manifest/metrics（0 异常）；无 gate 报告；未复跑 | Loft 硬编码光照与 profile 漂移；架构/README 未更新；证据 PNG 被忽略 |
| U16 | G8 哑光发丝/模板刘海阴影/肩颈网格纹理 | `eac366c` + 合并 `a66ad97` | 已在 `main`（**未推送**） | 完整；含 570 行 Python 修复脚本与测试增量 | 提交含 `rendering-core.test.ts` +57 行；未复跑；提交信息的 DCC/DC 指标无独立日志 | 冻结后 4 个 QA/状态文档在备份后再生成；活动 worktree 已删，忽略派生资产仅存 22:15 备份 |
| U17 | M8.1–M8.4 流程/睡眠竞态、表情求解、语音仲裁、`@neeko/live2d` 抽取 | `16d4c45`、`9a69fa2`、`74a8388`、`dd06e9c` | **仅在 M8 分支（未合并、无远端）** | 完整度按提交信息为 M8.1–8.4；P0 未验证 | 分支自带测试（如 19 维测试在未提交区）；未复跑 | 与 main 18 个提交在 `App.tsx`/`vite.config.ts`/偏好/渲染线上可能冲突；含 flow-race P0 修复，长期未合并 |
| U18 | **M8.5 Live2D 19 维 + 客户端热切换（未提交）** | M8 工作区 10 改 + 4 新；`body-hotswap.ts`、`Live2DCanvas.tsx`、2 个测试文件 | **仅在 M8 工作区 + P0 补丁/备份** | 代码与 8 个测试用例成对，但未提交/未运行 | P0 未验证 | 最高优先级“形成明确归属”的未提交成果；拆分提交时需保证中间提交可类型检查 |
| U19 | M12 投影订阅/同步 WIP（stash） | `stash@{0}=8197913`；sync-suite +231、gateway/brain/protocol | stash（未在任何分支） | WIP，完整度未知 | 含测试扩充；未应用/未运行 | 直接 pop 到当前 main 可能冲突（main 已多次改 gateway/brain）；建议先建归档分支 |
| U20 | 早期独立原型：Neeko-Mem、Neeko-Live2D、桌面合并前 LookDev | `D:\Neeko-Mem`（无 commit）、`D:\Neeko-Live2D`（非 git）、`c0c8b0b`（不可达） | 外部备份 + 不可达对象 | 实验/历史参考，非当前主线 | 无 | 易被当作废弃目录删除；含早期设计文档与独立 Live2D 原型，建议归档引用而非丢弃 |
| U21 | 性能编排器 rebase 前检查点 | `d45ec02`（不可达）；现 tip `3f575f9` 已合并 | 完整 `.git` 备份 | 历史检查点 | 无 | rebase 后旧 SHA 不在分支；建议归档 tag 保留 |
| U22 | P0 恢复/审计文档本身 | `docs/final-mile/phase-0/*` | 当前未跟踪 | 进行中（A–D），E/F 待批准后产生 | 不适用 | 需在 E 阶段决定提交粒度并推送 |

## 2. 设计/决策类材料保护清单（不能只留最终代码）

- 记忆设计与评测：`docs/memory/DESIGN.md`、`EVAL_PROTOCOL.md`、`SPEC_SCENARIOS.md`、`M7_EVOLUTION_LOG.md`、`docs/eval-reports/memory-l3-*.md`；以及 `D:\Neeko-Mem\docs\*` 的 12/11 早期版本（内容不同，已外部备份）。
- 渲染决策：`docs/rendering/` 下 G0–G6 报告、`ASSET_PROVENANCE_AND_AUDIT.md`、`CHARACTER_RENDERING_ARCHITECTURE.md`、`VRM_3D_LOOKDEV_PLAN.md`、`G6_UNITY_URP_EVALUATION.md`、profile JSON；被忽略的 664 张证据 PNG 仅在 worktree/备份。
- 流程风险台账：`docs/audit/flow-race-audit.md`（P0-1/2/3 未在 main 修复，修复在 M8 `16d4c45`）。
- 旧实现与清单：不可达 `c0c8b0b` 中的 `docs/NEEKO_BLENDER_REMODEL_CHECKLIST.md` 与 G0 前 `apps/client/src/scene/vrm/*` 实现；`D:\Neeko-Live2D\studio` 独立原型。
- 部署/云：`docs/CLOUD_SETUP_GUIDE.md`、M6.2 compose/部署改动（`439b58f` 等）。

## 3. 明确“未完成/未验证”的事项（不得在后续报告中标记为通过）

1. M8.5 未提交且未在 P0 运行 typecheck/test；M8 分支未与当前 main 整合。
2. M6.2 当前代码镜像重建受外部下载阻塞；真实商业 LLM/麦克风/直播字幕遮挡未演练（文档自述）。
3. `d93ae4d` UI 大改无自动化测试与归档截图。
4. G4 QA 为 FAIL 留档；G7/G8 无正式 gate 报告；QA 门限未接入 CI。
5. M7 SMR 仅 30 开发探针，20 holdout 未运行。
6. 阶段 F 的实际门禁结果尚未产生；本目录所有“PASS”均为历史声称。
