# Neeko

Neeko 是一个 always-on 的 3D/2D 数字生命体：运行在 InstaBox 云微主机或本地主机上，通过移动优先的 3D Web/PWA「Cyber-Cream Loft」+ 内置 2D Live2D 立绘，与飞书 / Telegram / Bark 陪伴主人，具备双脑推理、实时语音、长期记忆与夜间 Dreaming。

## 快速开始

前置：**Node.js 22+**、**pnpm 11.21.0**。

```bash
pnpm install
pnpm setup          # 自动生成本地 .env、校验内置双套 Live2D 资产、拉取默认 Neeko v3 3D VRM 模型
# 打开根目录 .env，在 Tier 1 必填区填入 NEEKO_LLM_API_KEY（支持 DeepSeek / OpenRouter / Gemini）
pnpm dev:live       # 单终端一键启动 Brain + Gateway + Web 客户端（http://localhost:5173）
```

> **提示**：
> - `pnpm dev:live` 已同时拉起 `apps/brain`、`apps/gateway` 与 `apps/client`（端口 `5173`），**无需**再额外运行 `pnpm --filter @neeko/client dev`。
> - 本地开发模式默认关闭登录弹窗；若需公网部署或启用鉴权，请在 `.env` 中取消注释 `NEEKO_OWNER_TOKEN`（≥24 位随机字符）并按需配置 `NEEKO_TRUST_PROXY=true`（仅在受信任反向代理后开启）。
> - **零 API Key 体验 2D Live2D + 3D VRM 对照舞台**：直接运行 `pnpm dev:showcase` 并打开 `http://localhost:5180`。

### 角色资产说明（双版本并存，默认新版）

| 资产 | 默认（新） | 可切换经典版 | 切换入口 |
| :--- | :--- | :--- | :--- |
| **3D VRM** | `neeko_v3.vrm`（19,792,976 B / 18.88 MiB，Release `assets-vrm-v3`） | `neeko_g4_v2.vrm`（G7，25,271,104 B / 24.10 MiB，Release `assets-vrm-g7`） | 造物主调试 → 外观 → 角色形象套装（2D+3D 联动）或独立 3D 模型（带未下载体积角标）；URL `?character=v3\|classic` / `?model=v3\|g7` |
| **2D Live2D** | `apps/client/public/neeko-assets/v3/`（v3.6，46 部件，单文件均 < 2 MiB） | `apps/client/public/neeko-assets/classic-v2/`（经典 v2，59 运行时部件 / 62 PNG，10.66 MiB） | 2D 模式左上角「立绘」胶囊；或 URL `?live2d=v3` / `?live2d=classic-v2`（showcase 同步支持联动与拆切） |

- **2D Live2D（开箱内置两套）**：`apps/client/public/neeko-assets/sets.json` 声明平级目录（`v3/` 与 `classic-v2/`）及默认项（`default: "v3"`），`Live2DCanvas` / `Live2DStage` 按 `assetBaseUrl` 加载。仅在外部工作区实时预览时设置 `NEEKO_LIVE2D_V3_ROOT=D:/Neeko-Live2D/v3`（新版）或 `NEEKO_LIVE2D_ROOT=D:/Neeko-Live2D`（经典版）。
- **3D VRM（统一清单 + Release 按需拉取）**：`.vrm` 不入 Git 历史，`apps/client/public/models/vrm-manifest.json` 作为单点真相源；`pnpm setup` / `pnpm assets:vrm` 默认拉取 `neeko_v3.vrm` 并校验 SHA-256（支持单 Tag `assets-vrm` 自动回退），`pnpm assets:vrm --set g7` 拉取经典 G7。启动加载链为 `v3 → g7 → g4 → legacy → FallbackNeeko`，显式切换不误回退，也支持直接拖入本地 `.vrm` 热切换。
- **以后在外面优化后如何更新回 Neeko**：
  - 2D：在 `D:\Neeko-Live2D\v3` 重新导出后执行 `pnpm assets:live2d -- --set v3 --from D:/Neeko-Live2D/v3`（只同步 manifest/meshes 与被引用 PNG，自动清理多余 PNG），再用 `--check` 复核并提交。
  - 3D：在 `D:\charakuru-2.0.0\neeko_v3_base` 导出新 VRM 后覆盖 `apps/client/public/models/neeko_v3.vrm`，上传 `gh release upload assets-vrm-v3 apps/client/public/models/neeko_v3.vrm --clobber`，更新 `apps/client/public/models/vrm-manifest.json` 的 `bytes` / `sha256`，最后 `pnpm assets:vrm --set v3 --check`。

常用门禁与工具命令：

| 命令 | 作用 |
| :--- | :--- |
| `pnpm setup` | 一键初始化 `.env`、校验内置双套 Live2D 资产并拉取默认 `neeko_v3.vrm` |
| `pnpm assets:vrm` | 拉取/校验 3D VRM（默认 `v3`；支持 `--set v3\|g7\|all`、`--check`、`--force`） |
| `pnpm assets:live2d` | 从外部 Live2D 工作区同步内置 2D 资产（默认 `v3`；支持 `--set v3\|classic-v2\|all`、`--from <dir>`、`--check`） |
| `pnpm typecheck` | 全仓 TypeScript 严格类型检查（含 scripts / tests / showcase） |
| `pnpm lint:arch` | 架构不变量测试（`tests/architecture/invariants.test.ts`） |
| `pnpm ci:hygiene` | 零依赖仓库卫生门禁 + 门禁自测（无需安装依赖） |
| `pnpm test` | 单元测试（`test:unit`）+ 隔离 L2 集成（`test:integration:l2`）+ 延迟敏感评估（`test:latency`）+ 平台评估（`test:platform`） |
| `pnpm eval:golden` | 黄金轨迹评测 |
| `pnpm verify:all` | 五支柱定量验证平台（memory / sync / chaos / agent / self_evo） |

## 仓库地图

| 路径 | 职责 |
| :--- | :--- |
| `apps/brain` | 常驻认知核心：SQLite 状态机、双脑推理、工具治理、Dreaming |
| `apps/gateway` | 公网边缘：鉴权 / CSRF、IM 通道（`ChannelHub`）、`/ws` 与 `/ws/voice`、语音快环 |
| `apps/client` | 移动优先 3D VRM / Live2D 客户端（R3F + `@pixiv/three-vrm`） |
| `apps/mcp-host` | 物理隔离的远程任务 MCP Host（`coding-sandbox` / `browser-runtime` 双域） |
| `apps/model-gateway` | 中央模型额度网关（`:4102`，单库配额 / profile 路由 / 双 token 鉴权） |
| `apps/rendering-lab` · `apps/showcase` | LookDev 实验台与零 Key 2D/3D 展示页 |
| `packages/protocol` | Zod 契约、情绪 / Moment 引擎与 Provider 接口（零网络 I/O、零 AI SDK） |
| `packages/memory` | Markdown/YAML 持久记忆与 Dreaming（离线可测） |
| `packages/model-pool` | 多 Key 额度池：模型 / Key 轮转、按日 / 按分回退、主模型兜底 |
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
