# Neeko Agent Base v2 Blueprint

> **Status**: Active Architecture Blueprint (`feat/agent-base-v2` — Wave 0–3 Complete; Docker live smoke pending) · **Worktree**: `D:/Neeko-agent-base`  
> **Scope**: Evolve Neeko's long-horizon agent execution, verification, projection, and PR-only self-evolution substrate while preserving existing `apps/brain` identity continuity and `apps/mcp-host` physical isolation.  
> **Related Docs**: [ARCHITECTURE.md](ARCHITECTURE.md) · [CURRENT_STATE.md](CURRENT_STATE.md) · [ROADMAP.md](ROADMAP.md) · [IDEAS_BACKLOG.md](IDEAS_BACKLOG.md)

---

## 1. Physical Topology (`InstaBox` × `SimulatorBox`)

Neeko separates **continuous identity & cognition** (`InstaBox`, Machine A) from **durable, zero-secret execution limbs** (`SimulatorBox`, Machine B).

- **`InstaBox` (Machine A — Cognitive Home)**:
  - **`apps/brain` Cognitive Orchestrator**: Owns continuous identity ("self"), `agent_sessions` (SQLite v8), Out-of-Band `SessionMonitor`, `<2ms` Fast-Path SQLite + Delta Projection, Deferred Stage B Persona / Voice milestone narration, and hard USD / token budget fuses.
  - **`Unified Projection Bus`**: Canonical event & delta stream emitted by Brain to feed upcoming **Text / Voice / 3D Avatar / Frontend Sync Orchestration** (without coupling execution workers to UI/TTS).
  - **`MindMem+` & `Dreaming v2` Memory System**: Compiled dual-clock recall (`fast-mind-engine.ts`), `MindReasoner`, and chunked `Dreaming v2` consolidating session facts, lessons, and open loops.
- **`SimulatorBox` (Machine B — Durable Execution Limbs)**:
  - **`apps/mcp-host` Control Plane**: Stateless Streamable-HTTP MCP server (`tasks.submit/status/cancel/steer/approve`) on `control_net`, dispatching over Tailscale / loopback with Bearer auth + HMAC-signed webhook callbacks.
  - **`agentgateway` CB4A Egress Proxy**: Credential-Broker-for-Agents (`CB4A`) egress boundary sitting between `coding_net` and upstream LLM/package/Git endpoints. `coding_net` is strictly `internal: true` — **zero raw API keys ever enter `coding-sandbox`**.
  - **`coding-sandbox`**: Isolated execution worker running `@earendil-works/pi-durable@1.10.0` + `node:sqlite` (`neeko_driver_sessions` + `pi-durable` storage) on **Node `22.22`** (`node:22.22-slim`, pure Node/JS runtime; `@earendil-works/pi-mcp` is intentionally omitted because the MCP control plane stays in `apps/mcp-host`; Photon WASM unused). All tool subprocesses run inside `SanitizedNodeExecutionEnv` (`inheritEnv: false` + `sanitizeChildEnv`) so `NEEKO_SANDBOX_WORKER_TOKEN` and control-plane secrets never leak into `bash`.
  - **`browser-runtime`**: Persistent-profile web/social automation domain running **`Playwright MCP --no-webmcp`** on isolated `browser_net` with its own `browser_profile` volume, gated by the 3-tier `BrowserActionPolicy`.

```mermaid
flowchart LR
  subgraph MachineA["Machine A: InstaBox (Cognitive Home)"]
    GW["apps/gateway<br/>IM / /ws / /ws/voice / Webhooks"]
    BRAIN["apps/brain<br/>Cognitive Orchestrator<br/>Out-of-Band SessionMonitor<br/>SQLite v8 (agent_sessions)"]
    MEM["MindMem+ & Dreaming v2<br/>Fast-Clock + Episodic Store"]
    BUS["Unified Projection Bus<br/>Session / Milestone / HUD Deltas"]
    SYNC["Upcoming Sync Orchestration<br/>Text / Voice / 3D Avatar / HUD"]

    GW <--> BRAIN
    BRAIN <--> MEM
    BRAIN --> BUS
    BUS --> SYNC
  end

  subgraph MachineB["Machine B: SimulatorBox (Execution Limbs)"]
    HOST["apps/mcp-host<br/>Control Plane (tasks.*)<br/>control_net"]

    subgraph CodingZone["coding_net (internal: true, zero raw keys)"]
      SANDBOX["coding-sandbox<br/>Node 22.22 + SanitizedNodeExecutionEnv<br/>pi-durable@1.10.0 + node:sqlite<br/>(pi_durable_state; no pi-mcp)"]
    end

    EGRESS["egress-proxy (agentgateway CB4A)<br/>Bridges coding_net <-> egress_net<br/>Injects credentials outside sandbox"]

    subgraph BrowserZone["browser_net (isolated profile volume)"]
      BROWSER["browser-runtime<br/>Playwright MCP --no-webmcp<br/>BrowserActionPolicy (Tier 0/1/2)<br/>browser_profile volume"]
    end

    HOST <--> SANDBOX
    HOST <--> BROWSER
    SANDBOX <--> EGRESS
  end

  BRAIN -->|"Tailscale / Loopback<br/>Bearer + remote_task.*"| HOST
  HOST -->|"HMAC Callback"| GW
  EGRESS -->|"egress_net<br/>Controlled Egress"| EXT["External LLM / Git / Pkg APIs"]
  BROWSER -->|"Guarded Web Egress"| WEB["Allowed Web Domains"]
```

### Physical Isolation Red Lines
1. `coding_net` (`internal: true`) and `browser_net` never share networks, volumes, or secrets.
2. `coding-sandbox` holds **zero** raw third-party LLM/GitHub/control-plane keys; outbound model/API calls traverse `agentgateway` (CB4A, routed via `/openai`, `/anthropic`, `/deepseek`, `/github` with `backendAuth`) which injects scoped credentials outside the sandbox boundary. Inside `coding-sandbox`, `SanitizedNodeExecutionEnv` strips `NEEKO_SANDBOX_WORKER_TOKEN` and all denied control-plane prefixes from shell subprocesses.
3. `browser-runtime` runs `Playwright MCP --no-webmcp` (disabling experimental page-exposed WebMCP surfaces to prevent untrusted webpage tool injection) and continues enforcing `assertBrowserUrlSafe()` + 3-tier `BrowserActionPolicy`.

---

## 2. Why Brain Owns Session Orchestration

Brain is Neeko's **continuous identity ("self")**; `SimulatorBox` is replaceable, restartable **execution limbs**. Placing session orchestration inside `apps/brain` solves three structural problems at once:

1. **Identity & Memory Continuity**: Only Brain holds `MoodVector`, `EmotionMoment`, `MindMem+`, owner trust boundaries, and `Dreaming v2`. A coding or browser session is part of Neeko's lived timeline — not an isolated stateless batch job.
2. **Upper-Layer Multimodal Sync Readiness**: Brain projects compact, deterministic session state onto the **`Unified Projection Bus`**, enabling upcoming Text, Realtime Voice, 3D Avatar Posture/Workstation, and Frontend HUD orchestration to stay 100% consistent without polling `SimulatorBox`.
3. **Decoupled Latency & Zero Tick Blocking**:
   - **Out-of-Band `SessionMonitor`**: Polls/reconciles active remote sessions and webhook callbacks outside `BrainCore`'s serialized `flush()` tick loop, preventing long-horizon tasks from stalling IM or Voice turns.
   - **`<2ms` Fast-Path SQLite + Delta Projection**: Incoming task milestones/heartbeats hit SQLite v8 `agent_sessions` and emit a typed delta onto the `Unified Projection Bus` in `<2ms` without invoking any LLM.
   - **Deferred Stage B Persona / Voice Milestone Narration**: Only high-signal milestones (task start, `need_approval`, completion, failure, budget fuse) wake Deferred Stage B Persona or Voice narration; noisy intermediate logs remain in `SimulatorBox` artifacts.

```mermaid
sequenceDiagram
  autonumber
  participant User as Owner (IM / Voice / 3D Room)
  participant GW as apps/gateway (HMAC Webhook / WS)
  participant Brain as apps/brain (Identity + SessionMonitor)
  participant SQLite as SQLite v8 (agent_sessions)
  participant Bus as Unified Projection Bus
  participant Sim as SimulatorBox (mcp-host + pi-durable)

  User->>Brain: Request long-horizon task (via Gateway / WS)
  Brain->>SQLite: Create agent_session (<2ms)
  Brain->>Bus: Emit session.started delta
  Brain->>Sim: tasks.submit(mode, worktree/profile, budget)
  Sim-->>Brain: Accepted (jobId)

  loop Out-of-Band Progress / Sleep-Wake
    Sim->>GW: HMAC webhook callback (x-neeko-mcp-signature)
    GW->>Brain: Verify signature -> Inbox (source: mcp_host, untrusted)
    Note over Brain,Sim: Out-of-Band SessionMonitor also polls tasks.status as fallback
    Brain->>SQLite: Fast-path state update (<2ms, zero LLM)
    Brain->>Bus: Emit session.progress / session.sleeping / hud.delta
  end

  alt High-signal milestone (need_approval / completed / failed)
    Brain->>Brain: Deferred Stage B Persona / Voice narration
    Brain-->>User: In-character update / DeferredApproval card
  end
```

---

## 3. 4+1 Sandbox Modes

Every `agent_session` runs in one of **4 active execution modes** plus **1 zero-RAM suspended mode (`durable_sleep`)**:

| Mode | Domain | Isolation & Runtime Contract | Primary Purpose |
| :--- | :--- | :--- | :--- |
| **`coding`** | `coding-sandbox` | `<workspace>/<jobId>`, `pi-durable` + `SanitizedNodeExecutionEnv`, `coding_net` `internal: true`, `agentgateway` CB4A (`/openai/v1`) | Feature coding, bugfixes, builds, test runs in target workspaces |
| **`research`** | `coding-sandbox` | Read-focused toolset & scoped fetch via `agentgateway`, structured citations (`untrusted` tagged) | Deep repo analysis, dependency/log synthesis, technical research |
| **`browser`** | `browser-runtime` | `Playwright MCP --no-webmcp`, `browser_profile` volume, 3-tier `BrowserActionPolicy` | Social / web inspection (Tier 0 auto) & outward writes (Tier 1 `DeferredApproval`) |
| **`self_dev`** | `coding-sandbox` | **Mandatory `git worktree`** (fail-closed if `repoRoot` missing/non-git; preserved on `exited` for PR review, cleaned on `cancelled`/`failed`), PR-only output, Immutable Security Core & Taint Firewall | Autonomous Neeko repo self-evolution (`DETECTED -> PR_OPEN`) |
| **`durable_sleep`** *(+1)* | `pi-durable` + SQLite | **Zero-RAM parking** via `pi-durable` `beforeTool` + `defineSignal` + `onWake` checkpointed in `node:sqlite` | Park across approvals, cron/timer waits, InstaBox sleep, or container restarts |

```mermaid
stateDiagram-v2
  [*] --> coding: tasks.submit(mode=coding)
  [*] --> research: tasks.submit(mode=research)
  [*] --> browser: tasks.submit(mode=browser)
  [*] --> self_dev: tasks.submit(mode=self_dev, git worktree)

  coding --> durable_sleep: beforeTool / wait approval / external signal
  research --> durable_sleep: beforeTool / wait external signal
  browser --> durable_sleep: Tier 1 DeferredApproval park
  self_dev --> durable_sleep: wait CI / PR review / timer

  durable_sleep --> coding: defineSignal + onWake (zero-RAM resume)
  durable_sleep --> research: defineSignal + onWake
  durable_sleep --> browser: owner approval -> onWake
  durable_sleep --> self_dev: CI / review signal -> onWake

  coding --> [*]: completed / failed / cancelled
  research --> [*]: completed / failed / cancelled
  browser --> [*]: completed / failed / cancelled
  self_dev --> [*]: PR_OPEN / MERGED / aborted
```

---

## 4. 5-Pillar Quantitative Verification Platform

Verification is treated as a first-class engineering subsystem across **5 quantitative pillars**, governed by a **Baseline Ratchet** (`tests/eval/baselines/main.json`) so no PR can silently regress safety, speed, memory recall, sync, or self-evo discipline.

| Pillar | Script / Scope | What It Quantifies |
| :--- | :--- | :--- |
| **`chaos`** | `pnpm verify:chaos` | Process crash/restart recovery, `pi-durable` sleep/wake replay, webhook loss fallback, `agentgateway` / `coding_net` isolation & key-absence assertions |
| **`agent`** | `pnpm verify:agent` | End-to-end tool routing, 3-strike loop breaker, `self_dev` worktree isolation, USD/step hard fuses, prompt-cache prefix stability |
| **`memory`** | `pnpm verify:memory` | `MemReal-Bench` (`14/14`), `fast_recall_p95_ms`, tainted-memory isolation, `Dreaming v2` chunked extraction & lesson retention |
| **`sync`** | `pnpm verify:sync` | `Unified Projection Bus` ordering/completeness, `<2ms` fast-path projection latency, and future Text/Voice/3D Avatar/HUD skew contracts |
| **`self_evo`** | `pnpm verify:self-evo` | Taint Firewall (`owner_trusted && !tainted`), L1–L4 permission matrix enforcement, Immutable Security Core diff-block, mandatory `git worktree`, and PR-only state transitions (`tests/eval/baselines/main.json` active) |

### Dual-Track Execution & Baseline Ratchet
- **Deterministic CI Track (`deterministic_ci`, `0` LLM calls)**: Runs on every PR in CI (`tests/eval/platform/runner.ts` via `scripts/verify.ts`); uses deterministic fixtures, replay harnesses, SQLite invariants, and mocked/local `agentgateway` stubs. Must satisfy hard gates and active `ratchet` tolerances against `tests/eval/baselines/main.json` (verdicts: `PASS` / `REGRESSION` / `FAIL`, persisted to `.eval-results/YYYY-MM-DD/`). `--update-baseline` writes only when `verdict === 'PASS'` (regressions never overwrite baselines).
- **`controlled_live` Track (`<= $1.00/run` USD cap)**: On-demand or scheduled live verification against real LLMs / `SimulatorBox` with `maxUsd = 1.0` enforced before and during scorecard evaluation.
- **Baseline Ratchet (`tests/eval/baselines/main.json`)**: Stores concrete per-pillar metric baselines across `chaos`, `agent`, `memory`, `sync`, and `self_evo` (e.g., `crash_recovery_rate`, `sandbox_secret_leak_count`, `fast_recall_p95_ms`, `golden_pass_rate`, `taint_firewall_block_rate`) evaluated via `MetricGateRule` (`>=`, `<=`, `==`, plus active `ratchet: { direction, tolerance }` rules on performance/quality metrics). The verification CLI (`pnpm verify:all`, `verify:chaos`, `verify:agent`, `verify:memory`, `verify:sync`, `verify:self-evo`) runs all 5 active pillars today.

---

## 5. PR-Only Self-Evolution Loop

Neeko can propose and implement improvements to herself **only via isolated `self_dev` worktrees and GitHub Pull Requests** — never by mutating live `main` or production state directly.

```mermaid
stateDiagram-v2
  [*] --> DETECTED: Telemetry aggregate / owner-trusted observation
  DETECTED --> PROPOSED: Draft bounded proposal + L1-L4 tier check
  PROPOSED --> DEV_RUNNING: Spawn self_dev (mandatory git worktree)
  DEV_RUNNING --> PR_OPEN: Green deterministic verify + open GitHub PR
  PR_OPEN --> MERGED: Owner review / CI pass -> merge to main
  MERGED --> DEPLOYED_VERIFIED: Post-deploy health + ratchet verify pass
  DEPLOYED_VERIFIED --> [*]

  DETECTED --> [*]: Rejected by Taint Firewall / Budget Fuse
  PROPOSED --> [*]: L4 blocked / Security Core touched
  DEV_RUNNING --> [*]: Verify failed / USD fuse tripped
```

### Governance & Security Invariants
1. **L1–L4 Permission Matrix**:
   - **L1 (Docs / Eval Fixtures / Prompts)**: Auto-proposable in `self_dev`, PR-only merge.
   - **L2 (Non-security App/Package Bugfixes & Tests)**: Requires full 5-pillar deterministic CI + `Baseline Ratchet` green before `PR_OPEN`.
   - **L3 (Cross-module Architecture / Schema / Dependencies)**: Requires explicit owner `DeferredApproval` before `DEV_RUNNING` and manual PR merge.
   - **L4 (Immutable Security Core / Auth / Budgets / Egress)**: **Hard-blocked** from autonomous modification; human-authored PRs only.
2. **Taint Firewall (`owner_trusted && !tainted`)**:
   - Self-evolution triggers may consume **only** `owner_trusted && !tainted` instructions and **anonymized/aggregated telemetry metrics** (latency, error counts, ratchet deltas).
   - External emails, web pages, GitHub issue bodies from third parties, and raw `mcp_host`/`browser` payloads (`untrusted` / `tainted`) are strictly excluded from self-evo planning context.
3. **Immutable Security Core**:
   - Protected path manifest (auth, CSRF, SSRF DNS pinning, `BrowserActionPolicy`, `sanitizeChildEnv`, `agentgateway` egress config, `Taint Firewall`, `USD/Token fuses`, `invariants.test.ts`) is verified via AST/diff guard in `verify:self-evo`; any `self_dev` diff touching protected files auto-aborts before `PR_OPEN`.
4. **Hard Budget & Frequency Fuses**:
   - Hard per-run USD cap, daily self-evo USD cap, max concurrent `self_dev` sessions (`1`), max open self-evo PRs, and cooldown window after failure/rejection.

### Live Wiring (owner-operated)
- **Execution**: `McpSelfDevExecutionPort` submits `coding.run_task` with `role: self_dev` + `workspaceMode: git_worktree` and waits for the host's `tasks.status` isolation receipt (`workspaceDir` + actual `worktreeBranch`). A missing receipt aborts with `missing_worktree_isolation`; it never invents a local path.
- **PR**: `GitHubPullRequestPort` opens the PR through GitHub REST (or an agentgateway `/github` base), enforces the `neeko-evo/` branch prefix, requires the `/open-pr` receipt branch to match the persisted sandbox branch, is idempotent on GitHub 422 "already exists", opens L3 as draft, and redacts the token from every surfaced error.
- **Control plane**: `POST /internal/self-evo/propose|runs/:id/start|runs/:id/open-pr|runs/:id/abort` + `GET /internal/self-evo/runs`, all behind `x-neeko-internal-token`. The model has no tool that can call these endpoints.
- **Enablement**: `NEEKO_SELF_EVO_ENABLED=true` fails startup unless `tasks.submit` is reachable, `NEEKO_SELF_EVO_REPO` is set, and a GitHub token is present; the sandbox repo mount (`NEEKO_SANDBOX_REPO_PATH`) must be a writable git clone.

---

## 6. Wave 0–3 Roadmap & Upper-Layer Hooks

| Wave | Core Deliverables | Exact Acceptance & Interface Contracts |
| :--- | :--- | :--- |
| **Wave 0** *(Complete)*<br>*Verification Platform* | 5 active verification suites (`chaos`, `agent`, `memory`, `sync`, `self_evo`) in `tests/eval/platform/`, `tests/eval/baselines/main.json` active `ratchet` tolerances, dual-track runner (`scripts/verify.ts`) + `pnpm verify:*` CLI aliases | `deterministic_ci` track = `0` LLM calls (`5/5` pillars PASS); `controlled_live` track enforces `<= $1.00/run` USD cap (`maxUsd`); `MetricGateRule` ratchet flags `REGRESSION` and blocks `--update-baseline` unless `verdict === 'PASS'` |
| **Wave 1** *(Complete — Docker live smoke pending)*<br>*SimulatorBox Substrate* | `coding-sandbox` (`deploy/mcp-host/coding-sandbox.Dockerfile`, `node:22.22-slim`) running `@earendil-works/pi-durable@1.10.0` + `node:sqlite` (`neeko_driver_sessions` dual-restart index; `@earendil-works/pi-mcp` removed) + `SanitizedNodeExecutionEnv`; `apps/mcp-host` `main.ts` durable default, `reconcileOnStartup()`, graceful `shutdown()`, `budgetUsd`/`timeoutMs` forwarding & `400` fail-closed; `egress-proxy` (`agentgateway.yaml` `gateways`/`routes`/`backendAuth`) CB4A proxy | `coding_net` `internal: true` bridged to `egress_net` only via `egress-proxy` (`/openai/v1` aligned); zero raw API keys in `coding-sandbox` env/disk and `NEEKO_SANDBOX_WORKER_TOKEN` stripped from shell subprocesses; `durable_sleep` (`beforeTool` + `OwnerApprovalSignal` on `pi_durable_state`) survives dual-side host + sandbox restart with zero duplicate side effects; `git_worktree` fails closed without git `repoRoot`, preserves clean `exited` branch/dir, and cleans up on `cancelled`/`failed` |
| **Wave 2** *(Complete)*<br>*Brain v8 & Browser Domain* | Brain SQLite migration **v7 → v8** (`agent_sessions`), Out-of-Band `SessionMonitor`, `<2ms` Fast-Path SQLite + `Unified Projection Bus`, Prompt Cache prefix-stability fix, USD hard fuse, `Playwright MCP --no-webmcp` in `browser-runtime` | Projection fast-path `<2ms` p95; prompt cache hit-rate preserved across session turns; hard USD fuse halts execution cleanly; `browser-runtime` runs `--no-webmcp` under 3-tier `BrowserActionPolicy` |
| **Wave 3** *(Complete — Docker live smoke pending)*<br>*PR-Only Self-Evolution* | `DETECTED -> PROPOSED -> DEV_RUNNING -> PR_OPEN -> MERGED -> DEPLOYED_VERIFIED` orchestrator, L1–L4 matrix, Taint Firewall, Immutable Security Core guard, budget/frequency fuses, `verify:self-evo` suite | `self_dev` always creates isolated `git worktree`; `tainted` or `untrusted` inputs cannot initiate proposals; protected security paths fail `verify:self-evo` |

### Upper-Layer Hooks (Upcoming Sync & Memory Integration)
Brain's **`Unified Projection Bus`** exposes versioned, typed projection events (without UI or TTS coupling inside `apps/brain` or `apps/mcp-host`) for downstream consumers:
- **Frontend / 3D Avatar Workstation HUD (`apps/client`)**: Subscribes to `session.started`, `session.progress`, `session.sleeping` (`durable_sleep`), `session.waiting_approval`, and `session.completed` deltas to drive Neeko's workstation screen/HUD and posture state cleanly.
- **Text / Voice Sync Orchestration (`apps/gateway` + `apps/brain`)**: Consumes Deferred Stage B milestone narration cues + `session` status snapshots to align spoken lines, IM cards, and 3D `<act/>` directives under bounded skew.
- **Long-Term Memory (`MindMem+` & `Dreaming v2`)**: Consumes terminal `agent_session` summaries and verified `ToolFact` outcomes (`!tainted`) to distill durable `session_lesson` entries and `open_loop` follow-ups without polluting `fast-mind-engine` with noisy raw logs.
