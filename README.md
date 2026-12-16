# Neeko

Neeko 是一个 always-on 的 3D 数字生命体：运行在 InstaBox 云微主机或本地主机上，通过移动优先的 3D Web/PWA「Cyber-Cream Loft」与飞书 / Telegram / Bark 陪伴主人，具备双脑推理、实时语音、长期记忆与夜间 Dreaming。

## 快速开始

前置：**Node.js 22+**、**pnpm 11.21.0**。

```bash
pnpm install
cp .env.example .env          # 填入本地配置；真实密钥永不入库
pnpm dev:live                 # 本地启动 Gateway + Brain 联调（读取根目录 .env）
pnpm --filter @neeko/client dev   # 启动 3D Web 客户端
```

常用门禁命令：

| 命令 | 作用 |
| :--- | :--- |
| `pnpm typecheck` | 全仓 TypeScript 严格类型检查（含 scripts / tests） |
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
| `apps/rendering-lab` · `apps/showcase` | LookDev 实验台与展示页 |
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