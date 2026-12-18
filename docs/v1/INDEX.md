# Neeko V1（Task 01–04）产物归档与索引

> 更新时间：2026-12-18（Task 02 账号切换重试进行中，完成后更新本文件）
> 本目录是 V1 工作线的**独立归档快照**，刻意与主线功能开发（PR #102 / #103、闭环线等）隔离；
> 分支：`feat/v1-01-04-archive`，worktree：`D:\Neeko-project-v1-archive`。

## 1. 分支 / Worktree / PR 隔离地图

| 工作线 | 分支 | Worktree | PR | 状态 |
|---|---|---|---|---|
| V1 Task 01 中文口型校准 | `feat/v1-01-lipsync-calibration`（HEAD `04033b6`，基于 `3a6766a`） | `D:\Neeko-project`（主工作树） | https://github.com/cs1lion/Neeko/pull/104（OPEN，未合并） | 完成；独立复核 PASS WITH ISSUES |
| V1 Task 02 Motion Factory 2.0 | `feat/v1-02-motion-factory`（HEAD `959a9a7`，基于 `bf1607c`） | `D:\Neeko-project-v1-02` | 尚未创建（本地 worktree） | 首轮被 Colab 配额阻塞；已切换 `gy59321508@gmail.com`（185.26 CU）重试 |
| V1 Task 03/04 规格 | 不建分支（本地 untracked） | `D:\Neeko-project\.trae\specs\`（原件）+ 本归档快照 | 无（仅文档） | 完成；独立复核 PASS |
| V1 归档索引（本目录） | `feat/v1-01-04-archive`（基于 `origin/main@d9e7ba0`） | `D:\Neeko-project-v1-archive` | 单独 PR（不混入 Task 01 PR） | 本文件 |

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

### 2.2 Task 02 — Motion Factory 2.0（Colab 重试中）

| 产物 | 路径 | SHA-256 | 状态 |
|---|---|---|---|
| Motion Factory v2 脚本（worktree 内已提交） | `D:\Neeko-project-v1-02\scripts\colab\hy_motion_factory_v2.py`（commit `959a9a7`） | `903b27cb10d4615b9b196afdf19b6afd720a287992ce3b7516a2f048bc4e0e44`（初版，待重试后更新） | 待补 3 项缺口（`git lfs pull`、CLIP-L + Qwen3-8B provisioning、py3.12 venv + PyYAML 6.0.1） |
| 基线重定向配置 | `D:\Neeko-project-v1-02\scripts\retarget_config.json` | `95b5468411de837ca819352e6fb70e34cf5860437e2e6a6f3f61f96ee087fa93` | 待合并 `retarget_config_patch.json` |
| 基线能力清单 | `D:\Neeko-project-v1-02\apps\client\public\models\neeko_capabilities.json` | `c7f7852db25ee79f6c69ef7a2b5e021c56870dbb8ff3100f37b45c0a826031ff` | 待合并 `capabilities_patch.json` |
| 动作 bundle / 入库 VRMA / 双 VRM 检查表 | 待生成（`D:\Neeko-project-v1-02\data\` 等） | — | 阻塞：Colab 账号 `gy59321508@gmail.com` 已授权（185.26 CU），正在按 L4 smoke → batch/A100 推进 |

Task 02 独立复核记录：`docs/v1/reviews/review-task02.md`（首轮 BLOCKED 事实独立核验；账号切换重试完成后追加复核并更新）。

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

Task 02 复现/续跑命令（gitignored，不提交）：见 `D:\Neeko-project-v1-02\scripts\colab\hy_motion_factory_v2.py` 顶部说明；Colab 账号须为 `gy59321508@gmail.com`（`wsl -d Ubuntu-26.04 -- bash -lc "colab whoami && colab usage"`）。

## 4. 归档快照文件 SHA-256（`docs/v1/` 内，本分支提交后以 git blob 为准）

| 文件 | SHA-256 |
|---|---|
| `artifacts/task01/neeko-voice-profile.json` | 同 §2.1 规范文件 |
| `artifacts/task01/lipsync-ab-20261218.json` | 同 §2.1 规范文件 |
| `artifacts/task01/lipsync-ab-20261218.md` | 同 §2.1 规范文件 |
| `artifacts/task01/lipsync-ab-timeline.svg` | 同 §2.1 规范文件 |
| `artifacts/task01/wav-manifest.sha256` | `b07a8b8a80c5f780a32c3beef3591fa978ab4bc5a0b9c8fa564680d26ba66fc2`（内含 105 条 WAV 逐文件校验行） |
| `reviews/review-task01.md` | `c92e86a5c6f88b9782c86558ef905155c146b65a598cb75140de87a38b6820a8` |
| `reviews/review-task02.md` | `5f886953e25222b0a2fbac9c1527f1227d82b232e34c5283e844765d86d75484`（首轮核验版；重试后更新） |
| `specs/v1-03-bargein-acoustic-eval/spec.md` | `d32f6cb25b7982d8096f1a7b55ff934f370822a69e7429d36b2b08a0975df19f` |
| `specs/v1-03-bargein-acoustic-eval/tasks.md` | `95c74659799e246b41b0581ca6fd1f9d8098c6ac9e02a8811dee849e03b3ce97` |
| `specs/v1-03-bargein-acoustic-eval/review.md` | `a8fc6df4ec1a18631d5fd71fb9f49216b901cd745b1cc16650c273447234786c` |
| `specs/v1-04-neeko-character-lora/spec.md` | `a84294cb15cefd0f1340143791618f3e86896c7b85fe72e26283558d1c074679` |
| `specs/v1-04-neeko-character-lora/tasks.md` | `8ee279937ad7cc83f4534cac7335739c1cce581462ae122b350748de611e49b6` |
| `specs/v1-04-neeko-character-lora/review.md` | `f957b1d1d95043d23300ec97aadbb9fb8c29d64431bce00e788b15592ef187e2` |

## 5. 当前遗留与下一步

1. **Task 02**：等待 `gy59321508@gmail.com` 上 Colab L4 smoke → batch（OOM 则 A100）实跑结果；补 3 项脚本缺口后产出 bundle / VRMA / 双 VRM 检查，再开独立 PR（不自动合并），并更新本索引。
2. **Task 01 PR #104**：等你确认后合并；合并前可选补一次真实浏览器 VRM+Live2D 同音频录屏 A/B。
3. **Task 03 / 04**：规格已 PASS，可按 `.trae/specs/` 启动实施（受独立 Issue 约束，开工前另立分支）。
4. 归档分支 `feat/v1-01-04-archive` 独立 PR 仅包含 `docs/v1/`，不夹带业务代码。