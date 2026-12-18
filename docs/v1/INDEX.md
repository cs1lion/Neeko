# Neeko V1（Task 01–04）产物归档与索引

> 更新时间：2026-12-18（Task 02 已在 `gy59321508@gmail.com` / L4 跑通并开 PR #106；Task 02 独立复核 r2 = PASS WITH ISSUES，归档已同步）
> 本目录是 V1 工作线的**独立归档快照**，刻意与主线功能开发（PR #102 / #103、闭环线等）隔离；
> 分支：`feat/v1-01-04-archive`，worktree：`D:\Neeko-project-v1-archive`。

## 1. 分支 / Worktree / PR 隔离地图

| 工作线 | 分支 | Worktree | PR | 状态 |
|---|---|---|---|---|
| V1 Task 01 中文口型校准 | `feat/v1-01-lipsync-calibration`（HEAD `04033b6`，基于 `3a6766a`） | `D:\Neeko-project`（主工作树） | https://github.com/cs1lion/Neeko/pull/104（OPEN，未合并） | 完成；独立复核 PASS WITH ISSUES |
| V1 Task 02 Motion Factory 2.0 | `feat/v1-02-motion-factory`（HEAD `bb28cd8`，基于 `bf1607c`；3 提交 `959a9a7`→`8697331`→`bb28cd8`） | `D:\Neeko-project-v1-02` | https://github.com/cs1lion/Neeko/pull/106（OPEN，未合并，MERGEABLE，CI PASS） | 完成；L4 12/12 动作 + 12 VRMA + 双 VRM 12/12；独立复核 r2 PASS WITH ISSUES |
| V1 Task 03/04 规格 | 不建分支（本地 untracked） | `D:\Neeko-project\.trae\specs\`（原件）+ 本归档快照 | 无（仅文档） | 完成；独立复核 PASS |
| V1 归档索引（本目录） | `feat/v1-01-04-archive`（基于 `origin/main@d9e7ba0`） | `D:\Neeko-project-v1-archive` | https://github.com/cs1lion/Neeko/pull/105（OPEN，未合并；仅 `docs/v1/`） | 本文件 |

> 说明：PR #102（`3a6766a`）与 PR #103（`d9e7ba0`）属于其他功能开发，已先在 origin/main 合入，不属于 V1 工作线产物；V1 各分支均从对应的 main 基线独立切出，不互相混提交。

## 2. 产物总表（路径 · SHA-256 · 生成方式 · 状态）

### 2.1 Task 01 — 中文口型校准（已入 PR #104）

规范位置（PR #104 分支 `feat/v1-01-lipsync-calibration@04033b6`）：

| 产物 | 规范路径 | SHA-256 | 生成方式 / 说明 | 状态 |
|---|---|---|---|---|
| 客户端 MFCC 校准入口 | `apps/client/src/audio/mfcc-lipsync.ts` | `23ed080a553bbfa5f47058333787c9a1d825aa2ccaf17f2138c146643687aea1` | 既有 + `applyCustomCentroids`/`extractNormalizedMfcc` 热更新 | 已入 PR #104 |
| 客户端 profile 校验/加载器 | `apps/client/src/audio/neeko-voice-profile.ts` | `96625001c2e0fe68f48a48300febdd376b2c503ba2cd8edd6c5befa5e6281986` | v1 schema fail-closed + 采样率兼容判定 `isVoiceProfileCompatibleWithSampleRate`（容差 15%） | 已入 PR #104 |
| 播放采样器采样率门槛 | `apps/client/src/audio/audio-lipsync.ts` | `b94e0a608d5d190ae084d4059d740ea02ba52a2731f2ad1dda25a31f73e5f0aa` | `setVoiceProfile()` + `attach()` 按真实 AudioContext 采样率启用/回退 | 已入 PR #104 |
| 会话控制器接线 | `apps/client/src/audio/voice-session-controller.ts` | `d9fdc235a15af5dd7c754aeb74e0197cf5ef9f90ab60ab8ee5771ac0bc87083a` | 仅 TTS 播放采样器注入 profile，麦克风隔离 | 已入 PR #104 |
| 客户端测试 | `apps/client/src/audio/__tests__/neeko-voice-profile.test.ts` | `87b5da2f689ed3cc97d8da3f4be84e83aefb16f122c3e282dd59f83e3734aa69` | Vitest 3 文件 21/21 | 已入 PR #104 |
| 校准脚本 | `scripts/calibrate-lipsync-profile.ts` | `f39c75f876e16b143b64bbd297f07add7d0b24313565bb8a620271320bf30a02` | 见 §3 命令；24 kHz TTS PCM → 48 kHz 重采样后校准 | 已入 PR #104 |
| A/B 对比脚本 | `scripts/compare-lipsync-ab.ts` | `23f7ee75cc2e7afa45fc825a86ce220525a2656abb0f05d7c8ee58cd837c10b2` | 同一真实音频离线复算 VRM `LipSyncEngine` + Live2D `mapVisemeWeightsToLive2DLipSync`/`solveMouthPose` | 已入 PR #104 |
| Live2D 口型形状导出 | `packages/live2d/src/engine/mouth-solver.ts` | `5d6ded7ae57495b88d40cd1c46a4c7d9b622925f31195adcb7be96bc4f7b3298` | 导出 `VOWEL_SHAPES` 供 A/B 复用 | 已入 PR #104 |
| 校准 profile（真实 Fish TTS） | `apps/client/public/profiles/neeko-voice-profile.json` | `80dc8480ed7823a88203cdd0799144cbd8cb75823ecbd242454ceab6f52ffeda` | `--all` 校准；`sampleRateHz=48000`；保留集 20.0% → 54.3%，bilabial 0.019 | 已入 PR #104；归档快照 `docs/v1/artifacts/task01/neeko-voice-profile.json` |
| A/B 评测 JSON | `docs/eval-reports/lipsync-ab-20261218.json` | `615bc6afd6662f61187b2b5a29a247f52380bded9506d3bb0909abb99ede7fae` | `compare-lipsync-ab.ts` 产出 | 已入 PR #104；归档快照同名 |
| A/B 评测报告 | `docs/eval-reports/lipsync-ab-20261218.md` | `66c8571d88ae0e6517a9727552513ad42cbbf758a87d069b356e15667f296dbc` | 同上 | 已入 PR #104；归档快照同名 |
| A/B 时间线 SVG | `docs/eval-reports/lipsync-ab-timeline.svg` | `9ea2088ad24419e578a354ce1fe7264f25587ae9bb9a7ca473ef001e821bb41c` | 同上 | 已入 PR #104；归档快照同名 |
| 真实 TTS 语料（本地，gitignored） | `D:\Neeko-project\data\lipsync-calibration\*.wav`（105 个）+ `run.log` | 逐文件见 `docs/v1/artifacts/task01/wav-manifest.sha256` | Fish TTS (`s2.1-pro-free`) 合成，24 kHz PCM | 仅本地；不进 git |

Task 01 独立复核记录：`docs/v1/reviews/review-task01.md`（Organizer 工作区原件已同步；3 轮复核，最终 **PASS WITH ISSUES**，无 Blocker；保留项：真实浏览器 VRM+Live2D 实机渲染录屏 A/B 未做、整句目标元音标注口径、Fish reference voiceId 是否公开待确认、校准集内 78.6% 仅供参考）。

### 2.2 Task 02 — Motion Factory 2.0（已入 PR #106，Colab `gy59321508@gmail.com`）

Colab 实跑：账号 `gy59321508@gmail.com`；硬件 **L4**；同一会话先 `--mode smoke` 再 `--mode batch --seeds 1`，**12 成功 / 0 失败**（`batch_summary.txt`）；余额 185.26 → 183.07 CU，`Active assignments 0`，会话已全部 `colab stop --all`。精确 Colab 墙钟分钟数未记录（不臆造）。

规范位置（PR #106 分支 `feat/v1-02-motion-factory@bb28cd8`）：

| 产物 | 规范路径 | SHA-256 | 生成方式 / 说明 | 状态 |
|---|---|---|---|---|
| Motion Factory v2 runner | `scripts/colab/hy_motion_factory_v2.py` | `ef3537a54be458f1ce81295a922e9cff9ef90e446f282c3245e622e65427f535` | 初版 `959a9a7`；`8697331` 补 3 项缺口：`git lfs install && git lfs pull`、`USE_HF_MODELS=1`（CLIP-L `openai/clip-vit-large-patch14` + Qwen3-8B `Qwen/Qwen3-8B`）、Python 3.12 venv + PyYAML 6.0.1 | 已入 PR #106 |
| 重定向配置（合并后） | `scripts/retarget_config.json` | `4ed5ba478e81f6e009e79e9caf300f2f175bbbf4647d190a64f41d12546ad724` | 合并 `retarget_config_patch.json`；retarget clips 31 | 已入 PR #106 |
| 能力清单（合并后） | `apps/client/public/models/neeko_capabilities.json` | `a66677a381694ccead48a01ff10bc82633cc007786d182e48640ea4d03929597` | 合并 `capabilities_patch.json`；cap slots 30 | 已入 PR #106 |
| 动画 manifest | `apps/client/public/animations/manifest.json` | `270954f390c70cb3ffd8f5c4574cb4c77f8b9e3501cb4357e41c103616c55520` | 新增 12 slots（30 total） | 已入 PR #106 |
| 12 个 VRMA | `apps/client/public/animations/<slot>.vrma` | 逐文件见 §4 / `artifacts/task02/vrma-sha256.txt` | Blender 5.3.1 无头 `pnpm bake:vrma`（v3 VRM 本地 gitignored）；均为真实 GLB（53 通道 / 23 人形骨骼） | 已入 PR #106 |
| 协议/注册表/测试同步 | `packages/protocol/src/performance.ts`、`apps/client/src/engine/{types,embodiment-arbiter,choreography-engine}.ts`、`apps/client/src/scene/vrma-loader.ts`、`scripts/ci/check-capabilities.test.mjs`、`package.json`（bake Blender 路径解析） | —（见 PR #106 diff） | 12 新 slot 枚举与 3 条 `handFaceContact: true`（facepalm_sigh、cover_mouth_laugh、rub_eye_sleepy，带 `triggerContext`） | 已入 PR #106 |
| 动作 bundle（本地，gitignored） | `D:\Neeko-project-v1-02\data\neeko_motion_v2_bundle.tar.gz`（187,097,196 B） | `5fed80eee5eb8a4e636d0c695452728657ef838087a8da31ea12535f3b77e920` | Colab batch 打包下载；解压 `data\bundle_out\neeko_motion_v2_out\`（12 动作子目录 + 两 patch + batch results/summary，65 条目） | 仅本地；核心快照见下 |
| 12 个 FBX 源（本地，gitignored） | `D:\Neeko-project-v1-02\apps\client\assets\mocap_inbox\*.fbx` | 见 bundle 内；与 inbox SHA-256 全匹配 | 从 bundle 复制并按 slot 命名；`pnpm bake:vrma` 输入 | 仅本地；不入库 |
| 双 VRM 验收报告 | `data\dual_vrm_REPORT.md` | `7b6549db80d8eadf64ce0eec391bae4fe666f70903df5dbfbbe6688bb8c9547b` | Blender 5.3.1 无头黏土渲染；v3（131 bones）12/12、G7（124 bones）12/12 通过；如实标注 KTX2 贴图无法解码、接触动作需带贴图运行时复核 | 本地 + 归档快照 `artifacts/task02/dual_vrm_REPORT.md` |
| 双 VRM 触览表（24 张 PNG） | `D:\Neeko-project-v1-02\data\dual_vrm_sheets\{v3,g7}_<clip>_sheet.png`（逐帧源图 `C:\data\dual_vrm\`） | —（图片，未入 git） | 每动作 3 正面帧 + 1 侧 + 接触加胸像；24 张逐张审阅 | 仅本地；单独复核抽看 6 张一致 |
| 渲染/合并/检查脚本（本地，gitignored） | `data\render_motion_frames.py`、`data\inspect_vrma.py`、`data\merge_v1_motions.mjs` | — | 无头双 VRM 渲染 / VRMA 抽检 / 确定性 JSON 合并 | 仅本地 |

12 条动作（全部合格入库，无剔除）：`look_away_shy`（2.97s）、`arms_cross_pout`（3.47s）、`facepalm_sigh`（3.47s，**handFaceContact**）、`lean_forward_curious`（2.97s）、`nod_fast_twice`（1.97s）、`shoulder_shrug`（2.47s）、`cover_mouth_laugh`（2.97s，**handFaceContact**）、`rub_eye_sleepy`（3.47s，**handFaceContact**，priority 1）、`head_tilt_confused`（2.47s）、`small_fist_pump`（2.47s）、`wave_dismissive`（2.47s）、`hand_on_chest`（2.97s）。离线 npz 统计：xz 漂移除 `small_fist_pump` 0.193m 外 ≤0.045m，高度起伏 ≤0.045m，补丁带 `clearHorizontalDrift: true`。

归档快照（`docs/v1/artifacts/task02/`）：`dual_vrm_REPORT.md`、`retarget_config_patch.json`、`capabilities_patch.json`、`batch_summary.txt`、`batch_results.json`、`vrma-sha256.txt`（12 个新增 VRMA 逐文件 SHA-256）。

Task 02 门禁（独立复核 r2 复跑记录）：`pnpm typecheck` 14/14（exit 0）、`pnpm capabilities:check` 32/32（exit 0）、`pnpm test:unit --maxWorkers=2` 196 文件 / 1167 用例 PASS（exit 0）、`pnpm lint:arch` 14/14（exit 0）、`pnpm ci:hygiene` 14/14（exit 0）、GitHub CI 两检查 SUCCESS；`pnpm test:platform` 本机 1/5 失败（memory 卡片时序，diff 零交集，基线既有，未捆绑修复）。

Task 02 独立复核记录：`docs/v1/reviews/review-task02.md`（r1 阻塞事实核验 + r2 交付物复核；**最终 PASS WITH ISSUES**，无阻塞项；遗留：① 3 条手脸接触动作需客户端带 KTX2 贴图运行时连续帧复核；② 本机 platform 红测为基线既有，建议另立项排查）。

### 2.3 Task 03 / 04 — 需求规格（docs-only）

| 产物 | 本地原件路径 | 归档快照 |
|---|---|---|
| Task 03 spec | `D:\Neeko-project\.trae\specs\v1-03-bargein-acoustic-eval\spec.md` | `docs/v1/specs/v1-03-bargein-acoustic-eval/spec.md` |
| Task 03 tasks | `D:\Neeko-project\.trae\specs\v1-03-bargein-acoustic-eval\tasks.md` | `docs/v1/specs/v1-03-bargein-acoustic-eval/tasks.md` |
| Task 03 review | `D:\Neeko-project\.trae\specs\v1-03-bargein-acoustic-eval\review.md` | `docs/v1/specs/v1-03-bargein-acoustic-eval/review.md` |
| Task 04 spec | `D:\Neeko-project\.trae\specs\v1-04-neeko-character-lora\spec.md` | `docs/v1/specs/v1-04-neeko-character-lora/spec.md` |
| Task 04 tasks | `D:\Neeko-project\.trae\specs\v1-04-neeko-character-lora\tasks.md` | `docs/v1/specs/v1-04-neeko-character-lora/tasks.md` |
| Task 04 review | `D:\Neeko-project\.trae\specs\v1-04-neeko-character-lora\review.md` | `docs/v1/specs/v1-04-neeko-character-lora/review.md` |

独立复核结论：v1-03 **PASS**（r2）；v1-04 **PASS**（r3，r1 的 1 条 Major 与全部 Minor 已闭环）。快照的 SHA-256 见 §4。

### 2.4 流程文档（仅本地，不入库）

- `D:\Neeko-project\docs\HANDOFF_V1_EXPERIENCE_AND_COLAB_20261218.md`（前序会话交接；按约束未提交）。
- 复核报告原件（Organizer 工作区）：`C:\Users\18712\AppData\Local\DoubaoWork\User Data\Profile 4\.doubaowork\agent_mode\workspace\.sessions\38461154076836354\agents\o_000bMj1Ovq7\review-task01.md`、`review-task02.md`；已同步副本到 `docs/v1/reviews/`。

## 3. 复现命令

```powershell
# Task 01：离线重新校准（复用本地已合成的 105 条真实 TTS WAV；不消费外部额度）
cd D:\Neeko-project
npx tsx scripts/calibrate-lipsync-profile.ts --calibrate --input-dir data/lipsync-calibration `
  --out data/lipsync-calibration/recheck-profile.json
# 期望：analysisSampleRateHz=48000, default 20.0% -> calibrated 54.3%, bilabial 0.019, acceptancePassed=true

# Task 01：合成兜底自测（纯本地）
npx tsx scripts/calibrate-lipsync-profile.ts --dry-run-synthetic
# 期望：65.7% -> 100.0%, bilabial 0.076

# Task 01：同音频 VRM + Live2D A/B 复算
npx tsx scripts/compare-lipsync-ab.ts --input-dir data/lipsync-calibration `
  --profile apps/client/public/profiles/neeko-voice-profile.json `
  --out data/lipsync-calibration/recheck-ab.json `
  --markdown data/lipsync-calibration/recheck-ab.md `
  --svg data/lipsync-calibration/recheck-ab.svg

# Task 01：门禁
node scripts/ci/run-typecheck.mjs
node ./node_modules/vitest/vitest.mjs run --root apps/client `
  src/audio/__tests__/neeko-voice-profile.test.ts `
  src/audio/__tests__/mfcc-lipsync.test.ts `
  src/audio/__tests__/voice-session-controller.test.ts
# 期望：typecheck 14/14；vitest 3 files / 21 tests passed

# Task 01：如需重新合成真实 TTS（消费 Fish 额度）
# npx tsx scripts/calibrate-lipsync-profile.ts --all
```

Task 02 复现/续跑命令（`D:\Neeko-project-v1-02` 下执行）：

```powershell
cd D:\Neeko-project-v1-02
# 1) 本地依赖（如未装）
pnpm install --frozen-lockfile
# 2) 复制 bundle 内 FBX 到 apps/client/assets/mocap_inbox/<slot>.fbx（gitignored）并确保 v3 VRM 在本地 data 目录
# 3) Blender 5.3.1 无头烘焙 12 个新动作 -> apps/client/public/animations/*.vrma
pnpm bake:vrma
# 4) 能力清单与注册表一致性门禁（期望 32/32）
pnpm capabilities:check
node --test scripts/ci/check-capabilities.test.mjs
# 5) 双 VRM 黏土剪影渲染（本机 Blender 无头，产物在 data\dual_vrm_sheets\ 与 C:\data\dual_vrm\）
python data\render_motion_frames.py
# 6) Colab 重跑（消费额度；账号须为 gy59321508@gmail.com，余额查询见 WSL）
wsl -d Ubuntu-26.04 -- bash -lc "colab whoami && colab usage"
# runner CLI 入口与参数见 scripts/colab/hy_motion_factory_v2.py 顶部说明（--mode smoke / --mode batch --seeds 1）
```

## 4. 归档快照文件 SHA-256（`docs/v1/` 内，本分支提交后以 git blob 为准）

| 文件 | SHA-256 |
|---|---|
| `artifacts/task01/neeko-voice-profile.json` | 同 §2.1 规范文件 |
| `artifacts/task01/lipsync-ab-20261218.json` | 同 §2.1 规范文件 |
| `artifacts/task01/lipsync-ab-20261218.md` | 同 §2.1 规范文件 |
| `artifacts/task01/lipsync-ab-timeline.svg` | 同 §2.1 规范文件 |
| `artifacts/task01/wav-manifest.sha256` | `b07a8b8a80c5f780a32c3beef3591fa978ab4bc5a0b9c8fa564680d26ba66fc2`（内含 105 条 WAV 逐文件校验行） |
| `reviews/review-task01.md` | `c92e86a5c6f88b9782c86558ef905155c146b65a598cb75140de87a38b6820a8` |
| `reviews/review-task02.md` | `b48f96aa6b73a1d9ffe77a6dff822c4fe37fd4eb6444241e1bfbbc163e0e0efd`（r1 阻塞核验 + r2 交付复核，最终 PASS WITH ISSUES） |
| `artifacts/task02/dual_vrm_REPORT.md` | `7b6549db80d8eadf64ce0eec391bae4fe666f70903df5dbfbbe6688bb8c9547b` |
| `artifacts/task02/retarget_config_patch.json` | `ff4764f20a787016601bc0337f53ace330c02e36da5b9aa08f35ce5f3c5d5d22` |
| `artifacts/task02/capabilities_patch.json` | `93db77cd995d1b8b2ae64147c3c5d34e284e27e92f1087bfcec052cd8ea7a147` |
| `artifacts/task02/batch_summary.txt` | `af64b3fa4673ef1dd486c16ca93ed2d14579b761bfe98ebc61895ef862a023ca` |
| `artifacts/task02/batch_results.json` | `b4975578502fda19da3f64444f5d130d270d973aa74cf9a0c5c7691bfecbc05e` |
| `artifacts/task02/vrma-sha256.txt` | `b9deb52fd90e7520d55d9e0b6e0c7d6b6a52bf8a6be1b4aa42c4b0988a2ab94a`（内含 12 个新增 VRMA 逐文件 SHA-256：`arms_cross_pout.vrma` `f1150b7067501d5021f5f1f67bb022c0e1af86adc737b18e3489c5ea0444f8dc`；`cover_mouth_laugh.vrma` `9c79083e80c4635d4a48efdb25ebd7566bed3a7675f80aa0c1e42d8e4824dde3`；`facepalm_sigh.vrma` `2c2c8a7941e6e62257fd0da637472552e02434c3cb7b05d56daa8514db9d1770`；`hand_on_chest.vrma` `9d32d9c483d97a96848d5430417b255d932220048dd57a26955fa068f908534d`；`head_tilt_confused.vrma` `0785ca0be0ca908212b984842c6423e1640c8566c26b43d4c905e43fee3806b1`；`lean_forward_curious.vrma` `df31ec11653b270ee9187f7eba367a5b8560ab517d2ccd7360dafc9dd8e1e004`；`look_away_shy.vrma` `08df06ce28acb1cb88dc56d1a88903d7a1e87c688e2bcdcd154e0c6f5f63ba54`；`nod_fast_twice.vrma` `288a9ee043262389788dc29e536bbd4b94c10bcf459e309a6b4c12bd8dc515f4`；`rub_eye_sleepy.vrma` `a85a929b8d4f97b379ce153763a7e60bb14cb02c407cd0644e03b763ac2dbe3b`；`shoulder_shrug.vrma` `0437965cde0fca17bf290995064febac977d7528c577b6f29b9c68e6c7647233`；`small_fist_pump.vrma` `ddfeed753a27440ea0384cb9390a1a54bfd4fad58094f15a35047440ae9ba8b2`；`wave_dismissive.vrma` `bc541bf1532243b396a223290913658ee2616fcb0cef1ca0a05e6eaeb39688f6`） |
| `specs/v1-03-bargein-acoustic-eval/spec.md` | `d32f6cb25b7982d8096f1a7b55ff934f370822a69e7429d36b2b08a0975df19f` |
| `specs/v1-03-bargein-acoustic-eval/tasks.md` | `95c74659799e246b41b0581ca6fd1f9d8098c6ac9e02a8811dee849e03b3ce97` |
| `specs/v1-03-bargein-acoustic-eval/review.md` | `a8fc6df4ec1a18631d5fd71fb9f49216b901cd745b1cc16650c273447234786c` |
| `specs/v1-04-neeko-character-lora/spec.md` | `a84294cb15cefd0f1340143791618f3e86896c7b85fe72e26283558d1c074679` |
| `specs/v1-04-neeko-character-lora/tasks.md` | `8ee279937ad7cc83f4534cac7335739c1cce581462ae122b350748de611e49b6` |
| `specs/v1-04-neeko-character-lora/review.md` | `f957b1d1d95043d23300ec97aadbb9fb8c29d64431bce00e788b15592ef187e2` |

## 5. 当前遗留与下一步

1. **等待用户确认合并（未自动 merge）**：PR #104（Task 01）、PR #106（Task 02）、PR #105（本归档）。#106 分支落后 main 2 提交，但改动与 main 新增（brain/mcp-host/remote-task）零重叠，未 rebase。
2. **Task 02 运行时遗留**：3 条手脸接触动作（`facepalm_sigh`、`cover_mouth_laugh`、`rub_eye_sleepy`）需在客户端 three.js 带 KTX2 贴图环境播连续帧复核手-脸是否穿插；若穿模再调 retarget `armSpaceOffsetDeg`，不在 PR #106 捆绑。
3. **本机 platform 红测**：`pnpm test:platform` 1/5 失败（`platform.test.ts` memory 卡片 DQA recall/p95 时序），与 V1 diff 无关、GitHub CI 通过；建议在基线 main 复跑确认后单独立项，不在 #106 捆绑修复。
4. **Task 01 PR #104**：合并前可选补一次真实浏览器 VRM+Live2D 同音频录屏 A/B（保留 Minor）。
5. **Task 03 / 04**：规格已 PASS，可按 `.trae/specs/` 启动实施（受独立 Issue 约束，开工前另立分支）。
6. 归档分支 `feat/v1-01-04-archive` 独立 PR 仅包含 `docs/v1/`，不夹带业务代码；V1 各分支/worktree/PR 与其他功能开发（PR #102 / #103、闭环线）严格隔离。