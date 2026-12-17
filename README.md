# Neeko

Neeko 是一个 always-on 的 3D/2D 数字生命体：运行在 InstaBox 云微主机或本地主机上，通过移动优先的 3D Web/PWA「Cyber-Cream Loft」+ 内置 2D Live2D 立绘，与飞书 / Telegram / Bark 陪伴主人，具备双脑推理、实时语音、长期记忆与夜间 Dreaming。

## 快速开始

前置：**Node.js 22+**、**pnpm 11.21.0**。

```bash
pnpm install
pnpm setup          # 自动生成本地 .env、校验内置 Live2D 资产、拉取默认 G7 3D VRM 模型
# 打开根目录 .env，在 Tier 1 必填区填入 NEEKO_LLM_API_KEY（支持 DeepSeek / OpenRouter / Gemini）
pnpm dev:live       # 单终端一键启动 Brain + Gateway + Web 客户端（http://localhost:5173）
```

> **提示**：
> - `pnpm dev:live` 已同时拉起 `apps/brain`、`apps/gateway` 与 `apps/client`（端口 `5173`），**无需**再额外运行 `pnpm --filter @neeko/client dev`。
> - 本地开发模式默认关闭登录弹窗；若需公网部署或启用鉴权，请在 `.env` 中取消注释 `NEEKO_OWNER_TOKEN`（≥24 位随机字符）并按需配置 `NEEKO_TRUST_PROXY=true`（仅在受信任反向代理后开启）。
> - **零 API Key 体验 2D Live2D + 3D VRM 对照舞台**：直接运行 `pnpm dev:showcase` 并打开 `http://localhost:5180`。

### 角色资产说明
- **2D Live2D（开箱内置）**：完整 64 个运行时资产（清单 + 62 张部件 PNG，共 10.66 MiB）已内置在 `apps/client/public/neeko-assets/`，外机克隆即可切换 2D 模式。仅在本地重绘外部 rig 工作区时才需设置 `NEEKO_LIVE2D_ROOT`。
- **3D VRM（Release 按需拉取）**：默认 G7 模型 `neeko_g4_v2.vrm`（24.10 MiB）不入 Git 历史，由 `pnpm setup` 或 `pnpm assets:vrm` 自动从 GitHub Release 拉取并校验 SHA-256；离线或未拉取时客户端会自动降级为内置 3D 角色 `FallbackNeeko`，也支持直接拖入本地 `.vrm` 文件热切换。

常用门禁与工具命令：

| 命令 | 作用 |
| :--- | :--- |
| `pnpm setup` | 一键初始化 `.env`、校验内置 Live2D 资产并拉取默认 VRM |
| `pnpm assets:vrm` | 单独拉取或校验 `apps/client/public/models/neeko_g4_v2.vrm`（支持 `--check` / `--force`） |
| `pnpm typecheck` | 全仓 TypeScript 严格类型检查（含 scripts / tests / showcase） |
| `pnpm lint:arch` | 架构不变量测试（`tests/architecture/invariants.test.ts`） |
| `pnpm ci:hygiene` | 零依赖仓库卫生门禁 + 门禁自测（无需安装依赖） |
| `pnpm test` | 单元测试（`test:unit`）+ 隔离运行的延迟评估（`test:platform`） |
| `pnpm eval:golden` | 黄金轨迹评测 |
| `pnpm verify:all` | 五支柱定量验证平台（memory / sync / chaos / agent / self_evo） |

## 仓库地图

| 路径 | 职责 |
| :--- | :--- |
| `apps/brain` | 常驻认知核心：SQLite 状态机、双脑推理、工具治理、Dreaming |
| `apps/gateway` | 公网边缘：鉴权 / CSRF、IM 通道（`ChannelHub`）、`/ws` 与 `/ws/voice`、语音快环 |
| `apps/client` | 移动优先 3D VRM / Live2D 客户端（R3F + `@pixiv/three-vrm`） |
| `apps/mcp-host` | 物理隔离的远程任务 MCP Host（`coding-sandbox` / `browser-runtime` 双域） |
| `apps/rendering-lab` · `apps/showcase` | LookDev 实验台与零 Key 2D/3D 展示页 |
| `packages/protocol` | Zod 契约、情绪 / Moment 引擎与 Provider 接口（零网络 I/O、零 AI SDK） |
| `packages/memory` | Markdown/YAML 持久记忆与 Dreaming（离线可测） |
| `packages/live2d` · `packages/rendering-core` · `packages/vrm-adapter` | 2D/3D 表现层适配 |
| `packages/telemetry` | OTel 追踪、JSONL 导出与脱敏（仅服务端） |
| `soul/` · `devlog/` | 人格文件与编号开发日记 |
| `docs/` | 架构、路线图、当前态与审计报告 |

## 文档入口

- [AGENTS.md](AGENTS.md) — 工程宪法：模块边界、非协商规则、防过度设计铁律
- [docs/CURRENT_STATE.md](docs/CURRENT_STATE.md) — 当前进度快照（≤80 行，先读这个）
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 架构与信任边界（SSOT）
- [docs/ROADMAP.md](docs/ROADMAP.md) · [docs/IDEAS_BACKLOG.md](docs/IDEAS_BACKLOG.md)
- [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md)
