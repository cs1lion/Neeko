# Phase 3 依赖精简与边界审计（DEPENDENCY_REDUCTION）

- **协议依据**：`12.16temp/03_CODEBASE_REDUCTION.md` §2 & §8
- **扫描范围**：全仓 13 个有效工作区 `package.json`（根仓 + 6 个 `apps/*` + 6 个 `packages/*`）

---

## 1. 全仓依赖扫描结论

对全部 13 个 `package.json` 的 `dependencies` 与 `devDependencies` 进行源码 `import` / `require` 与 `scripts` 交叉扫描，结果：**当前工作区存在 0 个完全未被引用的运行时依赖（`unusedDeps = 0`）**，说明前期依赖治理已较为克制。

---

## 2. 重点依赖必要性复核（防误删）

| 工作区 | 依赖项 | 审计结论 | 核验证据 |
| :--- | :--- | :---: | :--- |
| `apps/gateway` | `undici` | **保留** | `src/proxy-fetch.ts` 与 `src/voice/ws-proxy.ts` 依赖 `EnvHttpProxyAgent` 与代理感知的 `WebSocket`，Node 22 原生 `fetch` 无法直接替代 `EnvHttpProxyAgent` 细粒度调度。 |
| `apps/gateway` | `@larksuiteoapi/node-sdk`、`imapflow`、`nodemailer`、`ws` | **保留** | 分别承载飞书通道、IMAP/SMTP 邮件通道与语音实时 WebSocket 网关。 |
| `apps/mcp-host` | `@earendil-works/pi-{ai,durable,schema}`、`chord`、`playwright-core` | **保留** | 承载 Pi Durable 会话驱动与隔离浏览器执行器。 |
| `packages/telemetry` | `@opentelemetry/*`（8 个包） | **保留** | 服务端 OTel 遥测与脱敏 SpanProcessor；受 `lint:arch` Rule 4 强制钉版本 `1.9.0` 且严格禁止渗入 `apps/client`。 |
| 根 `package.json` | `@notionhq/client`（devDep） | **保留** | `scripts/sync-notion.ts`（`pnpm devlog:sync`）直接依赖。 |

---

## 3. 架构边界与未来依赖收口方向

- **已消除的隐式耦合（P3-1）**：消除 `apps/brain` 对本地副本 `sqlite-compat.ts` / `fts-tokenizer.ts` 的自循环维护，统一由 `@neeko/memory` 作为唯一依赖方。
- **明确不引入的新依赖**：不让 `apps/mcp-host` 仅为复⽤ 34 行 `sqlite-warning.ts` 而新增对 `@neeko/memory` 的依赖；不让 `@neeko/protocol` 引入 `node:http` / `node:crypto` 以守住浏览器端零 Node 内置模块边界。
