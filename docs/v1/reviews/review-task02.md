# Review 复核报告 — V1 Task 02（Motion Factory 2.0 Colab GPU 实跑）

- 复核角色：独立 Reviewer（sub-agent `s_000bB7ea73J`），未参与 Task 02 执行
- 复核时间：2026-12-18（UTC+8）
- 复核对象：工作线 B worktree `D:\Neeko-project-v1-02`（分支 `feat/v1-02-motion-factory`，HEAD `959a9a7`）；源脚本 `D:\Neeko-project\scripts\colab\hy_motion_factory_v2.py`（只读）；子代理工作区 `...\agents\s_000bMj1oZQ7\`
- 复核方法：只读命令（git / gh / colab usage / sessions / whoami / web_fetch 官方 README 与 HF Space）；未启动 GPU 会话、未调用 TTS、未修改任何 tracked 文件、未读取/打印任何密钥原文

---

## 1. 总结论

**BLOCKED 结论成立**：Task 02 未产出 bundle，阻塞事实经独立核验基本属实，worktree 交付状态干净合规，三条工作线并行约束被遵守。

阻塞由两层叠加构成：

1. **平台配额层（实测证据）**：Colab 账号 `cs1lion2026@gmail.com` 余额 `0.00 compute units`；L4 / A100 / G4 / H100 四档均被后端 `rejected accelerator`，仅 T4（`15360 MiB`）可分配。
2. **模型显存层（官方依据 + 推算）**：官方 GitHub README Model Zoo 标注 Lite 0.46B 最低 **24GB** VRAM（Standard 1.0B 26GB）；T4 15.36GB 低于官方地板。脚本加载路径会同时加载 CLIP-L 与 Qwen3-8B（bf16 ≈16GB，推算值，非实测 OOM），即便补齐权重也装不进 T4。

需要修正/补充的口径（见 §4.4）：记录在案的崩溃是**权重未 provisioning 的 OSError**，不是观测到的 OOM；Qwen3-8B 显存超限是一致性推算。

---

## 2. Git / 边界核验（命令 + 退出码 + 原始证据）

### 2.1 Task 02 worktree `D:\Neeko-project-v1-02`

| 命令 | 退出码 | 原始证据 / 结果 |
|---|---|---|
| `git -C D:\Neeko-project-v1-02 status --short` | 0 | 输出为空（工作树干净） |
| `git -C D:\Neeko-project-v1-02 log --oneline -3` | 0 | `959a9a7 feat(v1-02): add HY-Motion 1.0 Lite Colab motion factory 2.0 runner` / `bf1607c Merge pull request #101 ...` / `198ea9b chore(vrm): publish ...` |
| `git -C D:\Neeko-project-v1-02 branch --show-current` | 0 | `feat/v1-02-motion-factory` |
| `git -C D:\Neeko-project-v1-02 diff bf1607c..HEAD --stat` | 0 | `scripts/colab/hy_motion_factory_v2.py | 347 ++++`，`1 file changed, 347 insertions(+)` |
| `git -C D:\Neeko-project-v1-02 show --stat --oneline HEAD` | 0 | 单笔提交，仅含 `hy_motion_factory_v2.py`（347 行） |

**脚本一致性 SHA-256 对比**：

- 主仓库源文件 `D:\Neeko-project\scripts\colab\hy_motion_factory_v2.py`
  `903B27CB10D4615B9B196AFDF19B6AFD720A287992CE3B7516A2F048BC4E0E44`
- worktree 副本 `D:\Neeko-project-v1-02\scripts\colab\hy_motion_factory_v2.py`
  `903B27CB10D4615B9B196AFDF19B6AFD720A287992CE3B7516A2F048BC4E0E44`
- 结果：**MATCH**（字节一致）

### 2.2 主仓库 `D:\Neeko-project`（确认未被本工作线污染）

| 命令 | 退出码 | 原始证据 / 结果 |
|---|---|---|
| `git -C D:\Neeko-project status --short` | 0 | 仅 3 个未跟踪项：`?? .trae/`、`?? docs/HANDOFF_V1_EXPERIENCE_AND_COLAB_20261218.md`、`?? scripts/colab/hy_motion_factory_v2.py`；**无任何 `M`/`A`/`D` tracked 改动** |
| `git -C D:\Neeko-project diff --stat` | 0 | 空（工作区无 tracked 修改） |
| `git -C D:\Neeko-project diff --cached --stat` | 0 | 空（暂存区无改动） |
| `git -C D:\Neeko-project log --oneline -3` | 0 | `04033b6 chore(client): remove dead mfccOptions ...` / `01386a6 fix(client): calibrate lipsync profile ...` / `8834744 feat(client): calibrate Mandarin lip-sync ...` |
| `git -C D:\Neeko-project branch --show-current` | 0 | `feat/v1-01-lipsync-calibration`（Task 01 并行工作线分支，符合预期） |
| `git -C D:\Neeko-project check-ignore -v .trae/ ...` | — | `.trae/` 命中 `.gitignore:63`；handoff 文档与 Colab 脚本未被忽略，但均为未跟踪、**未进入提交** |

归属核对：未跟踪的 `.trae/`（gitignored）与 handoff 文档属于并行编排快照（见 `docs/HANDOFF_V1_EXPERIENCE_AND_COLAB_20261218.md` §1/§2），不是 Task 02 写入仓库的诊断产物；Task 02 排除项 `scripts/colab/hy_motion_factory_v2.py` **未在主仓库提交**。

### 2.3 未 push / 未开 PR

| 命令 | 退出码 | 原始证据 / 结果 |
|---|---|---|
| `git -C D:\Neeko-project-v1-02 ls-remote --heads origin feat/v1-02-motion-factory` | 0 | 输出为空 → 分支**未推送到远端** |
| `gh pr list --state all --limit 20` | 0 | OPEN 仅 `#104 feat(client): calibrate Mandarin lip-sync ...`（Task 01）；**无 v1-02 对应 PR**；其余 PR 均为已 MERGED/CLOSED，Task 02 未发起任何合并请求 |
| `git -C D:\Neeko-project worktree list` | 0 | Task 02 自有 worktree 仅 `D:/Neeko-project-v1-02  959a9a7 [feat/v1-02-motion-factory]`；未额外新建 worktree（其余 b1/b2/b3/b5/final/integrated/main-check 均为既有工作线） |

---

## 3. 阻塞事实核验（子代理工作区日志 + 轨迹）

### 3.1 鉴权健康（独立复核）

- 命令：`wsl -d Ubuntu-26.04 -- bash -lc "colab whoami 2>&1 | grep -v Warning"`；退出码 0。
- 原始证据（轨迹 line 519）：

  ```
  Auth provider: oauth2
  Email:         cs1lion2026@gmail.com
  Audience:      764086051850-6qr4p6gpi6hn506pt8ejuq83di341hur.apps.googleusercontent.com
  Scopes:
    - email
    - https://www.googleapis.com/auth/cloud-platform
    - https://www.googleapis.com/auth/colaboratory
    - https://www.googleapis.com/auth/drive.file
    - https://www.googleapis.com/auth/userinfo.email
    - https://www.googleapis.com/auth/userinfo.profile
    - openid
    - profile
  ```

  含 `colaboratory` scope，鉴权链路正常；CLI 的 keyring 警告为无后端良性提示，不影响功能。

### 3.2 配额实测（独立复核）

- 命令：`wsl -d Ubuntu-26.04 -- bash -lc "colab usage ...; colab sessions ..."`；退出码 0。
- 复核时原始输出：

  ```
  Current balance: 0.00 compute units
  Usage rate: 1.32/hr
  Active assignments: 1
  --- sessions ---
  [colab] No active sessions found on server.
  ```

- 轨迹内历史读数（line 329 / 361 / 513）：余额均为 `0.00 compute units`；速率 0.00→1.32/hr；活跃会话 0→1。
- 备注（存疑项）：`usage` 面板显示 `Active assignments: 1`，而 `sessions` 列表为空。可能是 CLI 侧未回收的分配记录；复核时无任何 VM 被列为活跃。建议收尾后再 `colab sessions` 复核一次，确认无残留计费运行时。

### 3.3 加速器拒绝矩阵（原始日志摘录）

| 档位 | 会话/探测 | 退出码 | 后端原始文本 | 证据位置 |
|---|---|---|---|---|
| L4 | `run-b24461` | EXIT=1 | `[colab] Backend rejected accelerator 'L4'. You may not have quota or entitlement for this accelerator on your account. Try a different one (e.g. --gpu T4) or omit --gpu/--tpu for a CPU runtime.` | `colab_smoke.log` line 4 |
| A100 | `run-f8d600` | EXIT=1 | `[colab] Backend rejected accelerator 'A100'. You may not have quota or entitlement ...` | `colab_a100_smoke.log` line 4 |
| G4 | `probe-g4` | CLI 0（拒绝） | `[colab] Backend rejected accelerator 'G4'. You may not have quota or entitlement ...` | 轨迹 line 385 |
| H100 | `probe-h100` | CLI 0（拒绝） | `[colab] Backend rejected accelerator 'H100'. You may not have quota or entitlement ...` | 轨迹 line 387 |
| T4 | `run-959890` / `motion-t4` | 可分配 | 硬件 T4，`nvidia-smi`: `memory.total [MiB], memory.used [MiB] / 15360 MiB, 0 MiB`；torch 探测 `total_mib: 14912.7` | `colab_t4_smoke.log` line 5；轨迹 line 503 |

说明：probe 脚本内 `colab new` 在被拒绝时 CLI 退出码为 0（拒绝文本即判定依据）；两条 smoke 日志以 `EXIT=1` 结束。四档高端/中端卡均无 entitlement，与“余额 0.00”相互印证。

### 3.4 T4 会话内卡点（轨迹 line 453 / 457 / 479 / 495 / 503）

1. **Python / 依赖兼容**：Colab 系统镜像 Python 3.13，requirements 锁 `torch==2.5.1` / `torchvision==0.20.1` 无 cp313 wheel；会话内 `python3.12.3`，apt 装 `python3.12-venv` 建 `/content/venv12`，`PyYAML==6.0` 无 cp312 wheel → 放宽到 `6.0.1`。轨迹 line 453 显示 torch 2.5.1 / torchvision 0.20.1 cp312 已可解析；line 457 后续依赖（transformers 4.53.3、diffusers 0.26.3、accelerate 0.30.1、tokenizers 0.21.4、scipy 1.17.1 等）下载安装。子代理记录 `PIP_EXIT=0`（依赖在 3.12 venv 内可装）。
2. **LFS 网格指针**：`git clone --depth 1` 未拉 LFS，`.bin` 为 128B 指针；`git lfs pull` 后恢复真实二进制（line 495）：`v_template.bin 291072 B`、`skinWeights.bin 388096 B`、`faces.bin 290376 B` 等。
3. **文本编码器加载失败（会话内实际报错）**：LFS 修复后第二次启动推理，报错链（line 503）：

   ```
   File ".../hymotion/network/text_encoders/text_encoder.py", line 76, in __init__
       self.sentence_emb_tokenizer = SENTENCE_EMB_LAYOUT[...]["tokenizer_class"].from_pretrained(...)
   File ".../transformers/utils/hub.py", line 502, in cached_files
       raise OSError(
   OSError: ckpts/clip-vit-large-patch14 is not a local folder and is not a valid model identifier
   listed on 'https://huggingface.co/models'
   ```

   子进程随后 `died with <Signals.SIGSEGV: 11>`（fbxsdkpy/原生层，非主因）；崩溃时 **GPU 占用 0 MiB**，未进入扩散推理。
4. **权重 provisioning 缺口（脚本侧）**：复核本地脚本 `hy_motion_factory_v2.py`（`ensure_repo_and_weights`，line 200–230）确认：runner 仅下载 Lite ckpt（`latest.ckpt`，1.84GB），**未下载 CLIP-L（`openai/clip-vit-large-patch14`）与 Qwen3-8B 编码器权重**。这是复跑前必须补齐的脚本缺口之一（与子代理自列缺口 #2 一致）。

### 3.5 官方 24GB 依据（独立 web_fetch）

- 来源：官方 GitHub `https://github.com/Tencent-Hunyuan/HY-Motion-1.0` README Model Zoo 表（复核于 2026-12-18）：

  | Model | Description | Size | VRAM (min) |
  |---|---|---|---|
  | HY-Motion-1.0 | Standard Text2Motion | 1.0B | **26GB** |
  | HY-Motion-1.0-Lite | Lightweight Text2Motion | 0.46B | **24GB** |

  表注：`--num_seeds=1`、prompt <30 词、动作 <5s 可降低显存；表内数字**不含** LLM prompt-engineering 功能的显存。
- 对照：T4 15.36GB 低于 Lite 官方地板 24GB，差约 8.6GB。Qwen3-8B bf16 ≈ 8B×2B ≈ 16GB 为参数体量推算，叠加 CLIP-L 与扩散模型后超 T4 容量，方向与官方下限一致；**但该 OOM 未在会话内实测触发**（崩溃停在编码器权重加载阶段，GPU 0 MiB）。
- 第三方聚合站 `hunyuanmotion.net` 称 Lite 14GB+、Full 24GB+，与官方 README 不一致；本复核以官方 README 为准。

### 3.6 本机不可跑（独立复核）

- 命令：`nvidia-smi --query-gpu=...`（退出码 1）→ `nvidia-smi: The term 'nvidia-smi' is not recognized ...`。
- `Get-CimInstance Win32_VideoController`（退出码 0，轨迹 line 435）：`AMD Radeon 780M Graphics`（另有 `MuMu Virtual Display Adapter`）。无 NVIDIA CUDA 栈，本地无法运行 HY-Motion Lite。

### 3.7 Colab 会话收尾（合规）

| 会话 | 停止证据 |
|---|---|
| `run-959890`（T4 smoke） | 轨迹 line 427：`[colab] Stopping session 'run-959890'...` / `Session terminated.` / `--- after ---` / `No active sessions found on server.` |
| `probe-g4` / `probe-h100` | probe 脚本内自检自停；后端未实际分配（`Session 'probe-*' not found`） |
| `motion-t4`（第二个 T4） | 轨迹 line 515：`Stopping session 'motion-t4'...` / `Session terminated.` / `No active sessions found on server.` |
| 复核时 | `colab sessions`：`No active sessions found on server.` |

无残留计费闲置 VM（`usage` 的 `Active assignments: 1` 存疑项见 §3.2）。

---

## 4. 是否漏掉合理可行路径

### 4.1 HF Space 免费额度 —— 实测受阻，不算漏掉

- 独立 web_fetch `https://huggingface.co/spaces/tencent/HY-Motion-1.0`：页面标题 `HY-Motion-1.0: Text-to-Motion Playground`，运行状态标注 **`Running on Zero`**（零硬件）。
- 结论：官方 Space 当前未分配可用 GPU/CPU 算力，无法承担 24GB 模型；免费 HF 路径在现有状态下不通。子代理将其列为“容量/门槛未实测”的选项 C，复核补证：当前即 Zero 硬件。

### 4.2 量化 / 低显存方案 —— 理论可行，当前不具备落地条件

- 理论账：Qwen3-8B 4-bit ≈ 4.5–6GB，CLIP-L ≈ 0.6GB，DiT 0.46B bf16 ≈ 1GB，合计或可压到 12–15GB 区间。
- 落地障碍：官方仓库与本 runner 均**未暴露 bitsandbytes/4-bit 量化加载开关**；`hymotion/network/text_encoders/text_encoder.py` 的编码器构造路径不支持直接量化注入。要走量化需改动模型加载代码，属于超出“runner 最小可用”范围的自定义工程；且官方 README 未提供低显存量化推理支持。
- 合规判断：按“遇真实平台限制先停下由用户决策、不提前过度设计”铁律，**不应在本轮自行实现量化方案**；作为决策项保留（§5.2）。

### 4.3 本地 `bake:vrma` / `capabilities:check` 预校验 —— 轻微遗漏，非阻塞

- 验收链路要求 bundle 回本地后跑 `pnpm bake:vrma` + `pnpm capabilities:check`。无生成资产时 bake 无输入可跑，子代理未执行是合理的。
- 但 `pnpm capabilities:check` 可在当前基线配置上做低成本只读/构建级校验，子代理只核对了基线 JSON 与 `mocap_inbox/` 目录在位（轨迹 line 517），未实际运行。属可选补做项，不影响 BLOCKED 判定。

### 4.4 Track B（视频 → MediaPipe/GVHMR → BVH）—— 独立可行替代路线

- 官方 README 社区集成提到 FlowHMR（Video2Motion，12+GB 消费级 GPU 可跑）；绕过 HY-Motion 文本编码器，路线可在本地 CPU 或免费 T4 上推进。
- 定位：这是另一条动作生产管线，不是当前阻塞的修复项；是否切换由用户决策。子代理已在选项 C 列出。

### 4.5 第三方 CUDA GPU 租赁 —— 可行，待授权

- AutoDL / RunPod / Modal 等 ≥24GB 实例可复用同一 runner；属于花费外部费用的路径，需用户明确授权后再执行。

---

## 5. 边界合规清单

| 合规项 | 结论 | 证据 |
|---|---|---|
| 未修改主仓库任何 tracked 文件 | ✅ | §2.2：`diff --stat` / `diff --cached --stat` 均空，status 仅未跟踪项 |
| 未把排除项脚本提交进主仓库 | ✅ | `scripts/colab/hy_motion_factory_v2.py` 为未跟踪 `??`，未进入 index/commit |
| 未自动 merge 任何 PR | ✅ | 未开 PR（§2.3）；#104 保持 OPEN，未被合并 |
| 未把临时诊断/日志放进仓库 | ✅ | 诊断脚本与日志全部在 agent 工作区 `AppData\...\s_000bMj1oZQ7\`；worktree `status --short` 干净，`data/` 为空（0 文件） |
| 未额外新建 worktree | ✅ | §2.3 `worktree list` 仅 Task 02 自有 v1-02 |
| 所有 Colab 会话已停止 | ✅（附存疑项） | §3.7；`usage` assignments 1 与 sessions 空不一致，建议复核 |
| 未重跑耗算力长任务 / 未调 TTS | ✅ | 复核全程只读；轨迹内 smoke 仅动作生成，无 TTS 调用 |
| 未打印密钥/token 原文 | ✅ | 子代理脚本只读取 scope/邮箱；复核命令未触碰 token 文件内容 |
| 三条工作线并行约束 | ✅ | 主仓库保持 Task 01 分支 `feat/v1-01-lipsync-calibration`，Task 02 未切换/未 rebase/未清理未跟踪文件 |

---

## 6. 发现的问题 / 漏项（按严重度）

1. **（口径修正，非阻塞）** 子代理最终汇报将“编码器权重缺失 OSError”与“Qwen3-8B bf16 超 T4 容量”合并表述。复核分层：会话内观测到的是**权重未 provisioning 的加载失败**（GPU 0 MiB，未 OOM）；8B bf16 ≈16GB 超限是基于参数体量与官方 24GB 下限的推算，未实测。后续汇报应区分“实测报错”与“推算瓶颈”。
2. **（脚本缺口，复跑前必补）** runner 不下载 CLIP-L / Qwen3-8B 编码器权重；复跑前需在 `ensure_repo_and_weights` 补齐编码器权重（或预置本地 `ckpts/`），并补 `git lfs pull`、3.12 venv + PyYAML 6.0.1 放宽三项（与子代理自列缺口一致）。
3. **（存疑计费项）** `colab usage` 显示 `Active assignments: 1` 而 `sessions` 为空；建议收尾后再次 `colab sessions` / `colab usage` 复核，确认无未释放运行时。
4. **（轻微遗漏）** 基线 `pnpm capabilities:check` 未在本地预跑；可在不消耗外部额度的前提下补做工具链校验。
5. **（事实备注）** 第三方聚合站称 Lite 14GB+，与官方 README 24GB 不一致；以官方为准，避免后续被聚合站数字误导选型。

---

## 7. 给用户的决策项（供编排层转交）

- **A. 补齐 Colab 算力**：充值 Colab Pro/credits，或换持有 L4/A100 entitlement 的账号（≥24GB）；先补齐脚本 3 项缺口，再按 `--mode smoke` → `--mode batch` 复跑。
- **B. 第三方 GPU 租赁**：AutoDL/RunPod/Modal 等 ≥24GB 实例复用同一 runner（需明确授权外部花费）。
- **C. 切换 Track B**：手机/视频 → MediaPipe 3D / GVHMR → BVH 路线，本地 CPU 或免费 T4 可跑，绕开 HY-Motion 编码器；属于新管线投入。
- **D. 量化低显存路线**：需自定义模型加载代码（4-bit），官方未提供支持；投入大、不确定，建议在 A/B/C 均不可行后再评估。
- **E. 延后动作资产**：Task 02 暂挂，先推进其他工作线；worktree 分支 `feat/v1-02-motion-factory` @ `959a9a7` 保持未 push/未 PR。
- **F. 可选预校验**：本地基线跑一次 `pnpm capabilities:check`，确认验收工具链在位。

---

## 8. 复核未覆盖 / 限制

- 未实际启动任何 Colab GPU 会话、未下载模型权重、未执行推理（遵循不消耗额度约束）。
- 未比对 HF 模型卡内部权重清单；编码器具体体积以官方仓库 `config.yml` 与 transformers 加载为准。
- `Active assignments: 1` 的后端语义未进一步向下钻取（避免触碰计费状态变更），列为待复核项。
- 主仓库未跟踪的 handoff 文档与 `.trae/` 归属并行编排，本次仅核验其未被 Task 02 提交，未审查其内容完整性。
