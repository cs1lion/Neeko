# 需用户转交执行的长时间 / 外部依赖实验任务单（USER_EXECUTION_TASKS）

- **状态标记**：`USER_EXECUTION_REQUIRED`（按 `12.16temp/00_INDEX.md` §4 与 `01_PROVE_THE_SYSTEM.md` §9 编制，Agent 严禁擅自启动）
- **绑定代码基线**：`neeko-monorepo` · 分支 `main` · HEAD `f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **安全红线**：所有任务单仅列环境变量名，**严禁写入真实 API Key、Token 或密码**；所有产物统一归档至 `.eval-results/user-handoff/<UET-ID>/`（已在 `.gitignore` 中忽略）。

---

## UET-01：M6.2 远程 MCP Host 真容器物理隔离与重启恢复烟测

1. **实验编号与可证伪假设**：`UET-01`（关联 `CLM-07` / `EXP-05`）。**假设**：在真实 Docker Compose 三网络隔离（`control_net` / `coding_net` / `browser_net`）下启动 `mcp-host` 与 `coding-sandbox`，提交长任务后向容器发送 `SIGKILL` 并重启，`reconcileOnStartup()` 可在 15 秒内恢复会话索引且对外部工作区零重复副作用。
2. **需要转交执行的原因与资源预估**：依赖本地 Docker Desktop 守护进程及外网拉取 apt/npm 基础镜像（此前因外网限速超时阻塞）；预计耗时 **15–30 分钟**，占用约 2–4 GB 容器镜像磁盘，模型费用 **$0.00**（使用本地 stub 或只读测试任务），不触碰生产仓库分支。
3. **环境、Commit 与配置**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`；Docker Engine + Docker Compose v2；编排文件 `deploy/mcp-host/docker-compose.yml`；测试数据集：临时目录 `/tmp/neeko-uet01-ws` 下的孤立 Git 沙盒仓库。
4. **完整可复制启动步骤**：
   ```bash
   mkdir -p .eval-results/user-handoff/UET-01
   docker compose -f deploy/mcp-host/docker-compose.yml build 2>&1 | tee .eval-results/user-handoff/UET-01/build.log
   docker compose -f deploy/mcp-host/docker-compose.yml up -d mcp-host coding-sandbox 2>&1 | tee .eval-results/user-handoff/UET-01/up.log
   docker compose -f deploy/mcp-host/docker-compose.yml ps > .eval-results/user-handoff/UET-01/ps-before.txt
   # 验证 coding-sandbox 容器内不存在任何 NEEKO_MCP_* / NEEKO_LLM_* / GITHUB_TOKEN 环境变量
   docker compose -f deploy/mcp-host/docker-compose.yml exec -T coding-sandbox env > .eval-results/user-handoff/UET-01/sandbox-env-keys.txt
   # 模拟硬崩溃后重启
   docker compose -f deploy/mcp-host/docker-compose.yml kill -s SIGKILL mcp-host
   docker compose -f deploy/mcp-host/docker-compose.yml up -d mcp-host
   sleep 5
   docker compose -f deploy/mcp-host/docker-compose.yml logs --no-color mcp-host > .eval-results/user-handoff/UET-01/mcp-host-restart.log
   ```
5. **运行前检查与环境变量名称**：确认 `docker info` 正常、外网可达镜像源；在临时 env 文件中仅配置测试占位值（勿用生产密钥）：`NEEKO_MCP_HOST_AUTH_TOKEN`、`NEEKO_SANDBOX_WORKER_TOKEN`、`NEEKO_MCP_CALLBACK_SECRET`。
6. **需采集的日志、轨迹与时间戳**：`build.log`、`up.log`、`ps-before.txt`、脱敏后的 `sandbox-env-keys.txt`（回传前请确认已遮蔽任何测试 token 值）、`mcp-host-restart.log`（含 `startup reconciliation: reconnected=...` 时间戳）。
7. **通过 / 失败 / 中止标准**：
   - **PASS**：构建与启动退出码均为 `0`；`coding-sandbox` 环境变量中零命中敏感密钥名；`SIGKILL` 重启后日志明确输出 `startup reconciliation` 完成且无未捕获异常。
   - **FAIL / 中止**：镜像拉取连续超时超过 20 分钟则中止；若沙盒环境中出现任何禁入密钥名或重启后状态库损坏则判 `FAIL`。
8. **预期产物路径与回传方式**：目录 `.eval-results/user-handoff/UET-01/`，打包为 `UET-01-artifacts.zip` 或直接告知目录已就绪供本地 Agent 读取。
9. **安全停止、清理与恢复**：
   ```bash
   docker compose -f deploy/mcp-host/docker-compose.yml down --remove-orphans
   ```
10. **回传后 Agent 复核步骤**：Agent 校验 `build.log` 与 `mcp-host-restart.log` 退出码及时间戳，扫描 `sandbox-env-keys.txt` 确认零禁入密钥，将 `CLM-07` 容器部署证据从 `NOT_VERIFIED` 升级为 `LIVE_VERIFIED`。

---

## UET-02：Neeko-Mem L3 独立强裁判全量 50 探针（Dev + Holdout）四臂评测

1. **实验编号与可证伪假设**：`UET-02`（关联 `CLM-01` / `CLM-02` / `EXP-01`）。**假设**：在配置与生成器异构的独立强裁判模型及更强 Mind Reasoner 模型下，MindMem（`FastOnly` 与 `ActiveMind`）在 50 条 SMR 探针（含 20 条未见 `holdout`）上的二值检查通过率仍显著高于 Naive FTS Top-5 RAG（提升 ≥ 10 个百分点），且强 Mind 模型可消除 `spark-x2.6-4b` 结构化输出回退，使 `ActiveMind` 在反事实拒绝（`SMR-015/035`）上超越 `FastOnly`。
2. **需要转交执行的原因与资源预估**：50 场景 × 4 臂 × 3 repeats（生成 + 盲评裁判）需上千次商业 LLM API 调用；预计耗时 **30–60 分钟**，预计 API 费用 **$1.50 – $5.00**（取决于所选裁判模型定价）。
3. **环境、Commit 与配置**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`；Node `v22.24.0`；数据集 `tests/eval/datasets/timeline-30d-v1.jsonl`（297 情节）+ `memory-l3-slots-v1.json`（21 槽位）+ `smr-probes-v1.jsonl`（50 探针）；固定参数 `temperature=0`、`repeats=3`。
4. **完整可复制启动步骤**：
   ```powershell
   New-Item -ItemType Directory -Force -Path .eval-results/user-handoff/UET-02 | Out-Null
   pnpm exec tsx scripts/eval-memory-l3.ts --suite=smr --split=all --repeats=3 --concurrency=2 --label=m73-smr-50-strong-judge 2>&1 | Tee-Object -FilePath .eval-results/user-handoff/UET-02/run.log
   Copy-Item docs/eval-reports/memory-l3-smr-4arm.md .eval-results/user-handoff/UET-02/memory-l3-smr-4arm.md
   ```
5. **运行前检查与环境变量名称**：先执行 `pnpm eval:memory:l3 -- --dry-run` 确认数据集完整；在 `.env` 或当前终端注入以下变量名（勿写入文档）：
   - 主生成器与 Mind 推理：`NEEKO_LLM_BASE_URL`、`NEEKO_LLM_API_KEY`、`NEEKO_LLM_MODEL`、`NEEKO_PERSONA_MODEL`
   - 独立强裁判：`NEEKO_L3_JUDGE_BASE_URL`、`NEEKO_L3_JUDGE_API_KEY`、`NEEKO_L3_JUDGE_MODEL`
6. **需采集的日志、轨迹与时间戳**：`run.log`、生成的 `memory-l3-smr-4arm.md`（含 `judgeIndependentConfig=yes`、渲染模板 SHA-256、4 臂 Check Pass / SMR / DQA / Token / 延迟分位数与失败根因聚类）。
7. **通过 / 失败 / 中止标准**：
   - **PASS**：`judgeIndependentConfig=yes`；`holdout` 20 探针全部完成；`ActiveMind` 检查通过率 ≥ 88% 且较 `Baseline-1` 提升 ≥ 10pp；`Evidence Verbatim` ≥ 95%。
   - **FAIL / 中止**：若单次运行 API 错误率超过 10% 或费用异常飙升立即 `Ctrl+C` 中止；若独立裁判下 `Candidate` 不优于 `Baseline-1` 则判 `CONTRADICTED` 并聚类失败原因。
8. **预期产物路径与回传方式**：`.eval-results/user-handoff/UET-02/run.log` 与 `memory-l3-smr-4arm.md`。
9. **安全停止、清理与恢复**：终端 `Ctrl+C` 即可安全中断（评测全程使用只读快照与内存 SQLite，不修改生产记忆库）；如需恢复原报告可执行 `git checkout -- docs/eval-reports/memory-l3-smr-4arm.md`。
10. **回传后 Agent 复核步骤**：Agent 核查 `judgeIndependentConfig=yes`、`dev` vs `holdout` 分项指标与 Mind LLM 升级回退次数，更新 `CLAIM_EVIDENCE_MATRIX.md` 中 `CLM-01` 的证据等级。

---

## UET-03：Fast Brain v2 P1 真实中文语音与托管快决策校准 + iOS 真机验测

1. **实验编号与可证伪假设**：`UET-03`（关联 `CLM-05` / `EXP-02`）。**假设**：开启 `NEEKO_FAST_DECISION_PROVIDER=gemini-decision`（或 `openai-decisions`）与 `NEEKO_VOICE_ADAPTIVE_ENDPOINT=true` 后，在真实中文连麦中，半句预热命中复用率 ≥ 40%、自适应尾静音收窄可降低用户感知 TTFA ≥ 150ms，且 iOS Safari（`390×844`）无字幕遮挡、音频播放正常、月度预算硬熔断精确计费。
2. **需要转交执行的原因与资源预估**：需要真实麦克风/iPhone Safari 设备、商业 ASR（Paraformer）、商业 TTS（MiniMax/Fish）及托管决策模型 API；预计耗时 **30–60 分钟**，预计费用 **¥1–¥5**（受 `NEEKO_VOICE_MONTHLY_BUDGET_CNY=50` 护栏限制）。
3. **环境、Commit 与配置**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`；Gateway + Brain 本地或云端运行；iPhone Safari PWA（通过 HTTPS 或 Tailscale 访问）。
4. **完整可复制启动步骤**：
   ```powershell
   New-Item -ItemType Directory -Force -Path .eval-results/user-handoff/UET-03 | Out-Null
   # 先跑文本端到端压测基线（可选 20 场景抽样）
   pnpm exec tsx scripts/eval-voice-live-stress.ts --limit=20 --concurrency=2 --out-dir=.eval-results/user-handoff/UET-03 2>&1 | Tee-Object -FilePath .eval-results/user-handoff/UET-03/stress-20.log
   # 启动全栈实时服务进行真麦连麦（在独立终端运行）
   # 设置 NEEKO_FAST_DECISION_PROVIDER=gemini-decision 与 NEEKO_VOICE_ADAPTIVE_ENDPOINT=true 后执行：
   pnpm dev:live
   ```
5. **运行前检查与环境变量名称**：检查 `apps/client/public/worklets/` 存在且 `pnpm --filter @neeko/client build` 已完成；确认设置环境变量：`NEEKO_FAST_DECISION_PROVIDER`、`NEEKO_VOICE_ADAPTIVE_ENDPOINT`、`GEMINI_API_KEY`（或对应决策端点变量）、`DASHSCOPE_API_KEY`、`MINIMAX_API_KEY`（或 `FISH_API_KEY`）、`NEEKO_VOICE_MONTHLY_BUDGET_CNY`。
6. **需采集的日志、轨迹与时间戳**：`stress-20.log`、OTel 服务端 JSONL 轨迹（包含 `neeko.voice.turn` 与 `neeko.jev.route` span 的 latency 属性）、`${NEEKO_DATA_DIR}/voice-usage.json` 计费快照及 iPhone 截图/录屏记录。
7. **通过 / 失败 / 中止标准**：
   - **PASS**：语音输出零原始 `<seg/>` 控制符泄露；“别查了/静音/切 2D”即时指令响应正常；打断无重音；`voice-usage.json` 准确记录决策 Token 费用；iOS 竖屏无核心按钮遮挡。
   - **FAIL / 中止**：若单次测试月度预算消耗超过 ¥10 或出现无法打断的死循环播报立即停止服务。
8. **预期产物路径与回传方式**：`.eval-results/user-handoff/UET-03/`（含 `stress-20.log`、脱敏 JSONL 片段、`voice-usage.json` 与真机自检结果）。
9. **安全停止、清理与恢复**：停止 `pnpm dev:live`（`Ctrl+C`）；将 `NEEKO_FAST_DECISION_PROVIDER` 恢复为 `rules` 以避免日常待机消耗托管决策额度。
10. **回传后 Agent 复核步骤**：Agent 运行 `pnpm telemetry:digest` 解析采集的 `neeko.voice.turn` 延迟分布，拆分本地决策/检索耗时与外部 LLM/TTS 等待耗时，为 Phase 2 建立真实语音性能基线。

---

## UET-04：InstaBox 云端单盒 45 分钟空闲休眠与长稳 Soak 测试

1. **实验编号与可证伪假设**：`UET-04`（关联 `CLM-04` / `CLM-08` / `EXP-03` / `EXP-05`）。**假设**：在 `NEEKO_SINGLE_BOX_MODE=true` 且飞书配置为 `FEISHU_CONNECTION_MODE=webhook` 时，系统在一次正常交互后静默 45 分钟，无任何后台定时唤醒或常驻心跳打断 InstaBox 30 分钟 auto-pause 窗口；且进程内存 RSS 与打开文件描述符在长稳窗口内零单调泄漏。
2. **需要转交执行的原因与资源预估**：需真实云微虚拟机（InstaBox）或完整单盒部署环境与连续 **45–90 分钟**静默观察窗口；模型费用 **< $0.05**（仅 1 轮热身对话）。
3. **环境、Commit 与配置**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`；单盒 `systemd` 服务（Gateway `0.0.0.0:4100` + Brain `127.0.0.1:4101`）；环境变量 `NEEKO_SINGLE_BOX_MODE=true`、`FEISHU_CONNECTION_MODE=webhook`、`NEEKO_WS_IDLE_TIMEOUT_MS=1200000`。
4. **完整可复制启动步骤**：
   ```bash
   # 在单盒主机上记录基线并完成 1 次 IM 热身消息后停止一切客户端操作，静默观察 45 分钟
   mkdir -p /tmp/neeko-uet04
   ps -C node -o pid,rss,etimes,args > /tmp/neeko-uet04/proc-start.txt
   journalctl -u neeko-gateway -u neeko-brain --since "now" -f > /tmp/neeko-uet04/systemd-soak.log &
   SOAK_PID=$!
   sleep 2700
   kill $SOAK_PID
   ps -C node -o pid,rss,etimes,args > /tmp/neeko-uet04/proc-end.txt
   ```
5. **运行前检查与环境变量名称**：确认关闭本地开发者浏览器标签页与定时唤醒 cron（测试窗口内暂停 `.github/workflows/neeko-patrol.yml` 触发）；检查 `NEEKO_SINGLE_BOX_MODE`、`FEISHU_CONNECTION_MODE`、`NEEKO_INTERNAL_TOKEN`、`NEEKO_OWNER_TOKEN`。
6. **需采集的日志、轨迹与时间戳**：`proc-start.txt`、`proc-end.txt`、`systemd-soak.log` 及 InstaBox 控制台的机器自动休眠/唤醒时间线截图或状态记录。
7. **通过 / 失败 / 中止标准**：
   - **PASS**：在最后一次用户交互 + 20 分钟（WS 空闲断开）之后，连续 30 分钟内 `systemd-soak.log` 零周期性业务轮询/重连日志，InstaBox 成功进入 `auto-pause`（或空转网络包为 0）。
   - **FAIL / 中止**：若发现每 25s/300s 仍有周期心跳或进程 RSS 异常暴涨则判 `FAIL` 并定位唤醒源。
8. **预期产物路径与回传方式**：`/tmp/neeko-uet04/` 打包回传至 `.eval-results/user-handoff/UET-04/`。
9. **安全停止、清理与恢复**：确保后台 `journalctl` 监听进程已终止，恢复 GitHub Actions `neeko-patrol.yml` 正常调度。
10. **回传后 Agent 复核步骤**：Agent 逐行扫描 `systemd-soak.log` 时间戳间隔，核验是否复现已知的 `P2-3`（飞书默认 ws）或残余定时器问题，并将 `CLM-08` 升级为 `LIVE_VERIFIED`。

---

## UET-05：G7/G8 角色渲染 QA 基准重捕与 `qa-gate` 正式门禁归档

1. **实验编号与可证伪假设**：`UET-05`（关联 `CLM-06` / `EXP-04`）。**假设**：当前主干使用的派生模型 `neeko_g4_v2.vrm` 在 9 视角 LookDev QA 套件中消除历史 G4 像素溢出与肤色/发丝色差失败项，且移动端与桌面端 Draw Call 与帧率符合预算。
2. **需要转交执行的原因与资源预估**：派生 `.vrm` 模型文件被 `.gitignore` 排除（未入 Git），且无头 WebGL2 渲染截图需完整本地构建与图形环境；预计耗时 **15–30 分钟**，费用 **$0.00**。
3. **环境、Commit 与配置**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`；本地模型 `apps/client/public/models/neeko_g4_v2.vrm`；脚本 `scripts/rendering-lab/qa-gate.mjs` 与 `scripts/audit-vrm.mjs`。
4. **完整可复制启动步骤**：
   ```powershell
   New-Item -ItemType Directory -Force -Path .eval-results/user-handoff/UET-05 | Out-Null
   node scripts/audit-vrm.mjs apps/client/public/models/neeko_g4_v2.vrm > .eval-results/user-handoff/UET-05/vrm-audit.json
   # 使用 rendering-lab 捕获当前候选截图并运行 qa-gate 对比基线
   node scripts/rendering-lab/qa-gate.mjs --help > .eval-results/user-handoff/UET-05/qa-gate-help.txt
   ```
5. **运行前检查与环境变量名称**：确认 `apps/client/public/models/neeko_g4_v2.vrm` 存在；无需外部 API 密钥。
6. **需采集的日志、轨迹与时间戳**：`vrm-audit.json`（确认文件体积 ≤ 30 MiB、KTX2 纹理格式、骨骼与 BlendShape 完整度）及 `qa-gate` 输出的 JSON 报告。
7. **通过 / 失败 / 中止标准**：
   - **PASS**：`audit-vrm` 退出码 `0` 且模型体积 ≤ 30 MiB；`qa-gate` 零运行时错误、零像素溢出且 Draw Call 未超预算。
   - **FAIL**：若仍复现 G4 26/27 失败项，则留档为现网渲染质量缺口。
8. **预期产物路径与回传方式**：`.eval-results/user-handoff/UET-05/`。
9. **安全停止、清理与恢复**：清理临时渲染服务器进程；不将大体积 `.png` 截图提交进 Git（受 `.gitignore` 规则 `docs/rendering/evidence/**/*.png` 约束）。
10. **回传后 Agent 复核步骤**：Agent 解析 `vrm-audit.json` 与 `qa-gate` 报告，更新 `CLM-06` 渲染证据状态。

---

## UET-06：大规模 Property Fuzz 与全仓定向变异测试（Phase 4 / 5 预备）

1. **实验编号与可证伪假设**：`UET-06`（关联 Phase 4/5 测试有效性验证）。**假设**：在引入 `fast-check` 后，对解析器、分词器、L4 安全核与远程任务状态机执行 10,000+ 次随机属性探索与定向代码变异，能够稳定检出人为注入的回归缺陷且零未捕获反例。
2. **需要转交执行的原因与资源预估**：高迭代次数 Fuzz（10,000+ runs）与多文件变异测试预计持续占满多核 CPU **45–120 分钟**，按协议 §4 严禁 Agent 擅自启动。
3. **环境、Commit 与配置**：在 Phase 4 获批引入 `fast-check` 后的对应 Commit 上运行；Node `v22.24.0`；环境变量 `FC_NUM_RUNS=10000`。
4. **完整可复制启动步骤**：待 Phase 4 批准引入 `fast-check` 并创建 `tests/properties/*.property.test.ts` 后，执行：
   ```powershell
   $env:FC_NUM_RUNS = "10000"
   pnpm exec vitest run tests/properties --reporter=verbose 2>&1 | Tee-Object -FilePath .eval-results/user-handoff/UET-06/fuzz-10k.log
   ```
5. **运行前检查与环境变量名称**：确认 `FC_NUM_RUNS` 与可选 `FC_SEED`（用于复现失败反例）已设置；无需网络或密钥。
6. **需采集的日志、轨迹与时间戳**：`fuzz-10k.log`（含若失败时的 `Counterexample` 与 `seed` 值）。
7. **通过 / 失败 / 中止标准**：10,000 次运行全部通过退出码 `0`；若发现反例则立即保存最小化 `seed` 纳入永久确定性回归集。
8. **预期产物路径与回传方式**：`.eval-results/user-handoff/UET-06/fuzz-10k.log`。
9. **安全停止、清理与恢复**：`Ctrl+C` 中止，移除 `FC_NUM_RUNS` 环境变量恢复默认快跑模式。
10. **回传后 Agent 复核步骤**：Agent 复现并分析所有捕获的反例种子，转化为永久回归用例。
