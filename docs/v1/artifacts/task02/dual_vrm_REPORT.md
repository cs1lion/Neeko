# V1 Task 02 — 双 VRM 动作穿模/漂移验收记录

- 日期：2026-12-18
- 渲染器：Blender 5.3.1 headless（`data/render_motion_frames.py`），分别导入
  `neeko_v3.vrm`（131 bones）与 `neeko_g4_v2.vrm`（G7，124 bones），再导入对应烘焙 `.vrma`。
- 抽样帧：每条动作 3 帧正面（时长 30% / 55% / 80%）+ 1 帧侧面（中段）；
  手脸接触类（facepalm_sigh / cover_mouth_laugh / rub_eye_sleepy）额外加 1 帧胸像（中段）。
- 触览表：`data/dual_vrm_sheets/{v3,g7}_<clip>_sheet.png`；原始帧：`C:\data\dual_vrm\`。
- **验收口径与限制**：本机 Blender 无法解码 VRM 内嵌的 KTX2/BasisU 贴图（`image.read
  unknown file-format (<packed data>)`），渲染为哑光黏土剪影。结论依据是**骨架姿态、mesh 轮廓与
  脚底落地**，可发现 gross 穿胸/穿围裙/肢体穿插/脚底漂移；手-脸毫米级贴合与贴图细节需在
  客户端带贴图运行时复核（下文标注「需运行时复核」）。

## 逐条结论

| # | 动作 | v3 结论 | G7 结论 | 依据（所见帧） |
|---|------|---------|---------|----------------|
| 1 | look_away_shy | 通过 | 通过 | 背面/侧转姿态，双臂垂落，双腿落地无悬空；侧面仅轻微侧身，无肢体穿插 |
| 2 | arms_cross_pout | 通过 | 通过 | 双臂前抬横于胸前（抱臂/撇嘴姿态），侧面交叠于身前；腿部落地，未见穿胸 |
| 3 | facepalm_sigh | 通过（需运行时复核手-额贴合） | 通过（同左） | 正面手臂抬至额前、头微低；侧面前臂贴近下颌；胸像见手/臂覆盖面部区域。剪影未见手臂贯穿头部；手-额精细接触黏土层无法确认 |
| 4 | lean_forward_curious | 通过 | 通过 | 侧面清晰腰节前倾；正面微含胸；双腿落地，裙摆/身体轮廓完整 |
| 5 | nod_fast_twice | 通过 | 通过 | 头部小幅点动（headGaze 通道），双臂垂落；侧面躯干直立，无抬臂穿插；脚落地 |
| 6 | shoulder_shrug | 通过 | 通过 | 首帧双肩耸起、双手摊开，后两帧回落；侧面手臂微前；腿部落地无漂移 |
| 7 | cover_mouth_laugh | 通过（需运行时复核手-嘴贴合） | 通过（同左） | 侧面手掌抬至下颌/脸颊高度、手指上抬；胸像为后脑勺/耳侧，手近太阳穴；正面双臂低置于胸腹前。未见穿胸；手-嘴精细接触需运行时复核 |
| 8 | rub_eye_sleepy | 通过（需运行时复核手-眼贴合） | 通过（同左） | 侧面手臂前伸至眼部高度；胸像见手近耳侧/太阳穴；正面手臂屈于胸前。腿部落地；手-眼精细接触需运行时复核 |
| 9 | head_tilt_confused | 通过 | 通过 | 头部微倾，双臂自然垂落；侧面直立；无肢体穿插，脚落地 |
| 10 | small_fist_pump | 通过 | 通过 | 前两帧右臂抬至头侧做握拳庆祝，第三帧回落；侧面手臂前上举；手臂轮廓在头外，未见穿头；双腿落地、重心微移 |
| 11 | wave_dismissive | 通过 | 通过 | 中段右手抬至肩/胸前摆手；侧面手近胸前；腿部落地，无穿插 |
| 12 | hand_on_chest | 通过 | 通过 | 正面右手搭于上胸/肩；侧面手按胸前；未见手掌贯穿胸腔；双腿落地 |

## 汇总

- v3：12/12 通过（3 条接触类标注需运行时贴图复核）。
- G7：12/12 通过（同上 3 条需运行时复核）。
- 未发现：穿胸、穿围裙/裙摆、脚底悬空或横向漂移的 gross 问题。
- 待办（不在本 PR 阻塞项内）：客户端带 KTX2 贴图运行时，对 3 条手脸接触动作做连续帧复核；
  如出现手脸穿插，优先在 retarget 配置 `armSpaceOffsetDeg` / 通道占用上微调，不在本 PR 内改。

## 产物与命令留档

- bake：`pnpm bake:vrma`（Blender 5.3.1，C: 安装路径；脚本 `package.json`
  已改为 `BLENDER_PATH` 优先、C:/D: 路径回退）。
- 本地门禁（2026-12-18 复核）：
  - `pnpm typecheck` — 14/14 targets PASS（exit 0）。
  - `pnpm capabilities:check` — 32/32 PASS（exit 0）；`node --test scripts/ci/check-capabilities.test.mjs` — 32/32 PASS。
  - `pnpm test:unit --maxWorkers=2` — 196 文件 / 1167 用例 PASS（exit 0，781.75s）。
  - `pnpm lint:arch` — 14/14 PASS；`pnpm ci:hygiene` — 14 PASS。
  - `pnpm test:platform` — 1/5 失败（exit 1）：memory 卡片 verdict FAIL（DQA recall / p95 时序在本机偏慢）。
    本 PR 未改动 brain / memory / platform / tests 任何文件；该测试文件自基线 `345bff3` 起未变。
    GitHub CI 两条检查（hygiene；typecheck/test/eval/client build）均 PASS。
- Colab 产物：bundle 归档 `D:\Neeko-project-v1-02\data\neeko_motion_v2_bundle.tar.gz`
  （187,097,196 字节）；解压目录 `D:\Neeko-project-v1-02\data\bundle_out\neeko_motion_v2_out\`；
  FBX 源码 `apps/client/assets/mocap_inbox/*.fbx`（gitignored）；VRMA 产物
  `apps/client/public/animations/*.vrma`（12 个新增，已入库）。
- 渲染留档：脚本 `data/render_motion_frames.py`；逐帧源图 `C:\data\dual_vrm\`；
  触览表 `data/dual_vrm_sheets/{v3,g7}_<clip>_sheet.png`（24 张）。

## 提交与 PR

- 分支：`feat/v1-02-motion-factory`（基线 `bf1607c`）。
- 提交：`959a9a7`（runner）、`8697331`（provision 3.12 venv / LFS pull / HF 编码器）、
  `bb28cd8`（12 slots 入库与注册表合并）。
- PR：https://github.com/cs1lion/Neeko/pull/106 （base `main`，OPEN，未 merge；MERGEABLE）。
