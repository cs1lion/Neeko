# P0 / 阶段 C-1 — 提交历史审计（Commit Audit）

- 审计时间：2026-12-15 22:37–22:55（+0800），只读。
- 审计范围：`origin/main` 缓存点 `91cd2c0` → 当前 `main` `a66ad97`；未合并分支 `feat/m8-orchestration-finale`；远端等价分支；Tag / stash / cindy / 不可达对象。
- 方法：`git log --graph`、`--shortstat`、`git show`、父提交与 blob 哈希比对、`git diff --quiet` 树等价校验。详细逐行分析另见：
  - `D:\neeko-p0-audit\findings\fd4bbb3-b67f630-d93ae4d.md`
  - `D:\neeko-p0-audit\findings\g0-g5-rendering-pipeline.md`
  - `D:\neeko-p0-audit\raw\main_unpushed_stats.txt`（33 个提交完整 message+stat）
  - `D:\neeko-p0-audit\raw\phase-c-resume.txt`（恢复会话新增取证）
- 测试结论：本阶段**未执行**测试；所有“PASS/通过”均为提交信息或仓库文档中的既有声明，阶段 F 才实际复跑并如实记录。

## 1. 总量与提交图

- `91cd2c0..a66ad97` 共 **35 个提交**，其中 **31 个非合并提交 + 4 个合并提交**（`44e4771`、`4a9749d`、`4eb0c26`、`a66ad97`）。
- 当前 `main` 相对实时远端 `origin/main = 91cd2c0` 为 **ahead 35 / behind 0**（22:5x `git ls-remote` 复核远端无新增），形态为可快进。
- 提交图（`*` = 合并节点，缩进为分支侧）：

```text
*   a66ad97 merge: G8 matte hair / stencil bangs shadow / shoulder mesh & texture
|\
| * eac366c feat(rendering): G8 ...（parent 4eb0c26；G8 工作实际提交）
|/
*   4eb0c26 merge: G7 luminous anime LookDev
|\
| * 83ea2d6 feat(rendering): G7 ...
|/
*   4a9749d merge: G0–G6 rendering pipeline + G6 Unity eval + leg-seam fix
|\
| * e9ea099 fix(assets): leg UV-seam
| * 1898487 eval(rendering): G6 Unity URP decision report
| * 5440cc4 feat(client): G5 production integration
| * feb78e2 feat(client): opt-in anime v1_cal profiles
| * 09f1d8d feat(rendering): G4 asset upgrade + eye/face shaders
| * 6affa95 chore(rendering): G3 MatID/doubleSided + P1 anime shader
| * cfedc43 chore(rendering-lab): calibration_v2 / g3_composite_xval
| * 5f08ab5 fix(avatar): calm idle VRMA
| * 5ecb7ff chore(rendering): G0–G3 core/lab/QA/docs checkpoint
* bd56e2a fix(eval): L3 pairedDqa context + token accounting + SMR archive
* fadb8ff docs(state): sync B4 into CURRENT_STATE
* 52c73b6 docs(memory): B4 closure in M7_EVOLUTION_LOG
* 245a0a8 feat(memory,voice): B4 somatic aggregation + live bias
* a61180e docs(memory): archive M7 log, M8 start
* 8150be0 feat(eval,telemetry): 50 SMR probes + 4-arm L3 + escalation-benefit
* 719f32b feat(voice,client): 25ms wake-abort fuse + taint + live 3D somatic
* 68cd1e4 feat(brain): cross-channel memory flow + Stage A membrane
* f3de6fb feat(brain): model routing + Stage B contract + OTel attrs
* c47cd55 feat(memory): evidence hardening + hybrid gate + dreaming/asOfIso
* d93ae4d feat(ui): frontend interaction & visual continuity
* b67f630 docs(plan): close M3.5/M4.3/M4.4/M5.1/M6.1
* fd4bbb3 feat(telemetry): vendor/segment chars/fast-confidence attrs
* c72d511 feat(closure): deterministic M6.1 six-act verification
*   44e4771 feat(m4): SAIBA IR + headless orchestrator + multi-body realizers
|\
| * c9a77bf wip(m4): partial M4.3/M4.4（worktree-agent-a456…）
* 308a7d7 feat(memory): L1 redline gates + CI
* c2e0ade feat(voice): live stress tuning + 10 golden cases
* 3541485 feat(memory): split memory.sqlite production routing
* dc56d21 docs(plan): M1–M5 merges / M6.2 evidence
* 1f717d0 feat(memory): live-delta / mention cooldown / SomaticBias
```

## 2. 分组审计（按历史边界，保留粒度）

### 2.1 M3 记忆/语音/CI（2026-12-14 晚）

| Commit | 规模 | 实际内容与证据 | 评估 |
|---|---:|---|---|
| `1f717d0` | +219，3 文件 | `GovernedBrain` 接入 MemoryEngine：0-LLM `applyLiveDelta`（W02 反转/W05 开环）、`recordMention` W09 冷却、`SomaticBiasProfile` 快照；新增 `memory-live-delta-wiring.test.ts`。 | 完整，有测试；在 `main`。 |
| `dc56d21` | +72/−77，2 文档 | `CURRENT_STATE.md`、`FLOW_CLOSURE_PLAN.md` 进度同步。 | 文档；后被多次更新。 |
| `3541485` | +957/−4，5 文件 | `SplitBrainStore`（604 行）双库路由 + 幂等迁移、`main.ts` 启动接线、`scripts/inspect-memory.ts`、`split-brain-store.test.ts`。 | 完整；**agent-a6da worktree 的 3 个文件与其 blob 完全一致**（见工作区审计）。 |
| `c2e0ade` | +13794/−7335，9 文件 | 语音 prompt 约束、live-stress 脚本/报告、10 个边界 golden 用例；删除临时 `probe2/` 报告。大改动主要为 JSON/用例数据。 | 提交信息称 golden 29/29；未复跑。 |
| `308a7d7` | +1636/−3，5 文件 | `scripts/eval-memory-l1.ts`（1593 行）、memory-suite 接线、`pnpm eval:l1`、CI step、baseline。 | 完整；ab45 未跟踪文件为其**修复前草稿**（仅差 3/4 行 scope 断言）。 |

### 2.2 M4 编排与多身体实现

| Commit | 规模 | 实际内容 | 评估 |
|---|---:|---|---|
| `c9a77bf`（侧支） | +2226/−267，21 文件 | `wip(m4)`：M4.3/M4.4 部分性能 IR、会话编排器、client 改造。对应 `worktree-agent-a456…`。 | WIP 节点，作为 `44e4771` 第二父保留。 |
| `44e4771`（合并） | 合并节点 | `feat(m4): finish SAIBA Performance IR, headless session orchestrator, multi-body realizers`。`CURRENT_STATE` 记载含 PerformanceCue/Score IR、SceneBridge 端口、VRM/Live2D BodyRealizer、唇音反向映射、零分配 SomaticBias、AST Rule 5b、`text_voice_action_sync_skew_ms` 6ms 门限与多组测试。 | 已合并；细粒度证据在 `main_unpushed_stats.txt` 与 `CURRENT_STATE.md:21`。 |

### 2.3 M5/M6.1/文档基线/UI

| Commit | 规模 | 审计结论（详见 `findings/fd4bbb3-b67f630-d93ae4d.md`） |
|---|---:|---|
| `c72d511` | +1273/−3，3 文件 | 确定性 `verify-closure.ts` 六幕验证（73 个静态 `c.check`）。注意 Act5 仅覆盖 SessionMonitor/outbox/MCP/delta 的 FakeClock 检查，**不覆盖** `flow-race-audit.md` 的 P0-1/2/3（心跳/reconcile/视觉重置），后者修复在未合并的 M8 `16d4c45`。 |
| `fd4bbb3` | +86/−1，10 文件 | 生产 span 属性接线：`tts_vendor`、`segment_text_chars`、`fast_confidence`、`escalated`，与既有 `TelemetryDigestor` 契约对齐；3 个测试文件扩展。无 producer→digestor 端到端测试。 |
| `b67f630` | +32/−32，2 文档 | M3.5/M4/M5.1/M6.1 证据与绿门基线。存在文档不一致：M5.2 残留 `golden 19/19`（实际 29/29）；M6.1“字幕遮挡”措辞强于实际（未测 live-caption 遮挡）。 |
| `d93ae4d` | +4000/−943，20 文件 | 纯前端交互/视觉连续性大改（`ui/continuity.ts`、CSS 设计令牌、字幕单 owner、HUD dock、焦点/逃逸/手势、审批/来电一次性守卫、showcase 麦克风竞态）。**零测试新增/修改**；提交信息所称 295 前端测试/390×844 扫描无归档证据；静态统计约 235–236 个前端用例声明。后续渲染提交未删除其逻辑。 |

### 2.4 G0–G6 渲染管线（合并 `4a9749d`）

按时间：`5ecb7ff`（G0–G3 大包，167 文件/+261293，含 `@neeko/rendering-core`、`@neeko/vrm-adapter`、`apps/rendering-lab`、QA 脚本与文档；约 42 MB 重复纹理被提交进 `anime-material-lab/.cache`）、`5f08ab5`（calm-idle 修复+测试，仅覆盖 `idle` 槽）、`cfedc43`（校准证据，JSON 巨大）、`6affa95`（G3 MatID/双面收尾 + 1041 行 anime shader + 测试）、`09f1d8d`（G4 资产升级 + eye/face shader；**提交的 G4 QA 报告为 FAIL**：`qa_g4_v1` 1/27、`qa_g4_anime` 26/27，附文字说明；本地 VRM 与审计哈希不一致）、`feb78e2`（opt-in v1_cal 预设）、`5440cc4`（G5 默认切到 g4_anime/`neeko_g4_v1.vrm` + FaceShadowMask/EyeShader 生产接线；模型缺失时完整性测试静默 skip）、`1898487`（G6 Unity URP 对比与决策报告，79 文件）、`e9ea099`（腿部 UV 接缝修复脚本/纹理），由合并 `4a9749d` 整合。

详细文件级行为、资产哈希、忽略 PNG/VRM 清单、潜在 dispose 顺序缺陷与文档漂移，见 `findings/g0-g5-rendering-pipeline.md`（结论仍适用于当前 `a66ad97`，G7/G8 为叠加而非推翻）。

### 2.5 M7 / B4 / 评测（2026-12-15 下午）

| Commit | 规模 | 实际内容 |
|---|---:|---|
| `c47cd55` | +1757/−154，17 文件 | 记忆引擎证据加固、混合升级门、dreaming、`asOfIso` 因果截止。 |
| `f3de6fb` | +1362/−57，11 文件 | 灵活模型路由、Stage B realization 契约、OTel `gen_ai.request.model`/成本属性。 |
| `68cd1e4` | +855/−54，6 文件 | 跨通道记忆流闭合、Stage A 缓存安全膜、远端任务事实清理。 |
| `719f32b` | +383/−16，8 文件 | 25ms 唤醒中止熔断、卡片重置、taint 传播、实时 3D 体感同步。 |
| `8150be0` | +525/−91，5 文件 | 50 条 SMR 探针、4 臂 L3 差距报告、L2 escalation-benefit 校准。 |
| `a61180e` | +129/−11，2 文档 | 归档 `M7_EVOLUTION_LOG.md`，更新 CURRENT_STATE 进入 M8。 |
| `245a0a8` | +596/−17，8 文件 | B4：聚合体感事件并实时更新 `user.somatic_trace` 偏置。 |
| `52c73b6` / `fadb8ff` | 文档 | B4 闭合记录与 CURRENT_STATE 同步。 |
| `bd56e2a` | +170/−13，3 文件 | L3 pairedDqa 灵魂上下文、失败 reasoner token 统计修正、SMR 报告归档。 |

### 2.6 G7（合并 `4eb0c26`）

- `83ea2d6`（39 文件，+6089/−133）：G7 发光动漫 LookDev——`neeko_g4_v2.vrm` 管线、brow-through 模板遮罩、雕塑 Face SDF、ILM AO、5 张提交的 sidecar PNG、profile/schema 与测试增量；默认 profile/model 切换为 `g7_anime`/v2，并保留 v1/legacy 回退。合并节点 `4eb0c26`。
- 已知漂移（未修）：Loft 硬编码光照倍数与 profile 不一致（key 1.42 vs 1.46、fill 0.52 vs 0.56、方位角差异）；架构/README 文档停留在 G5/G6；QA PNG 被忽略，仅存于工作区。

### 2.7 G8（冻结后、恢复会话前由用户侧完成，合并 `a66ad97`）

- `eac366c`（19 文件，+2072/−1053）：哑光发丝、实时模板刘海阴影、肩部网格与纹理打磨；新增 `scripts/derived/g8_fix_mesh_and_textures.py`（570 行），修改 brow-through/anime/eye shader、normalizer、QA 测试、profile、ILM PNG 与 QA 指标。
- `a66ad97`：`--no-ff` 合并节点（两 parent，tree 同 `eac366c`），**保留了 G8 历史边界**。
- 哈希证据：冻结备份中 G8 全部 15 个代码/脚本/PNG 文件与 `eac366c` 对应 blob **逐一相同**；4 个 QA/状态文档为备份后再生成（见 A 补记 §9.1）。
- 合并后原 G8 分支与 linked worktree 被删除；这些提交现仅在 `main`（远端尚未推送）与 22:38 bundle 中。

## 3. 未合并分支：M8（唯一 `main` 非祖先分支）

`feat/m8-orchestration-finale` @ `dd06e9c`，merge-base 为 `a61180e`；恢复会话计数 **main 独有 18 / M8 独有 4**：

| Commit | 主题（`git log`） |
|---|---|
| `16d4c45` | `fix(m8.1): resolve flow/sleep races, snapshot ordering, and useFrame zero-alloc`（含 `flow-race-audit` P0-1/2/3 修复，待与 main 合并验证） |
| `9a69fa2` | `feat(m8.2): slim voice prompt, unlock 7 new expressions & deterministic auto-fit solver` |
| `74a8388` | `feat(m8.3): oral audio arbiter, dual-TTS prosody, weighted WSS tracker & IM/milestone cues` |
| `dd06e9c` | `feat(m8.4): extract @neeko/live2d package and upgrade BodyRealizer v2` |

其上还有**未提交的 M8.5 工作区改动**，详见 `C_WORKSPACE_CHANGE_AUDIT.md`。该分支**无远端跟踪分支**（`branch -avv` 无 `origin/feat/m8-*`），是当前最需要保护与决策的活工作。

## 4. 远端分支 / Tag / 特殊引用

- 远端跟踪：`origin/main=91cd2c0`、`origin/feat/agent-base-v2=c5be89f`、`origin/feat/wave2-memory-v2=80fd4e5`、`origin/feat/wave3-persona-3d=d855bfe`、`origin/fix/ktx2-loader-linux-test=bf3449a`。
- 树等价复核（`git diff --quiet` 退出码 0）：
  - `436a23c`（main 上 wave2 squash）与 `origin/feat/wave2-memory-v2` 内容一致；
  - `9f970c8` 与 `origin/feat/wave3-persona-3d` 一致；
  - `23908f8` 与 `origin/fix/ktx2-loader-linux-test` 一致。
  即这三个远端分支无独立未整合内容，P0 不删除、不强推，仅登记。
- Tag（3，均在 bundle）：`archive/step3-brain-memory-bridge→1184544`、`archive/step4-cloud-house-and-senses→3ab4e73`、`archive/step5b-living-loft→2c391f6`。
- 特殊引用：`refs/stash→8197913`（M12 WIP，含 index 父 `7a0a74a` 与 untracked 父 `1a99eb0`）；两个 `refs/cindy/savepoints/*`（`f945c5c`、`515c3cb`）。
- 不可达对象：冻结时 `git fsck --no-reflogs --unreachable` 报 105 个不可达 commit。重点三个（完整 `.git` 备份保护，22:12/22:38 bundle **不**含）：
  - `e4e698d`（2026-12-15 20:36，`WIP on main: 4a9749d`，+196：memory prompt-contract 测试、openai provider、memory-flow-v2 测试、fast-clock）——疑似 M7.3 过程稿，需判断是否被 `c47cd55`/`bd56e2a` 取代；
  - `c0c8b0b`（2026-12-14 17:05，`archive(lookdev): 留档桌面合并前实验实现`，18 文件/+1966，含 `docs/NEEKO_BLENDER_REMODEL_CHECKLIST.md` 与旧 `apps/client/src/scene/vrm/*` shader 路径）——G0 抽取前的实验实现/设计清单；
  - `d45ec02`（2026-12-14 20:16，`chore(orchestrator): checkpoint ... before main rebase`，23 文件/+1568）——`feat/performance-orchestrator` rebase 前检查点；现 tip `3f575f9` 已在 main 历史，但该旧 tip 可能含被 rebase 改写的细节。

## 5. 审计结论

1. `91cd2c0..a66ad97` 的 35 个提交均有明确主题与文件归属，合并节点保留了 M4/G0–G6/G7/G8 的历史边界；未发现需要在 P0 改写的重复提交（wave2/wave3/fix 为“远端原支 + main squash”并存，树等价）。
2. 真正尚未进入任何提交/远端的有效工作集中在：**M8 工作区（M8.5）**、**M12 stash**、**3 个重点不可达 WIP/归档提交**、**若干 ignored 本地资产与早期独立原型目录**。详见后续两份 C 文档。
3. 所有提交级对象在 22:12 + 22:38 两个 bundle 与完整 `.git` 备份中至少有一份保护；但**尚未推送远端**，远端仍停在 `91cd2c0`。
