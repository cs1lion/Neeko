# Contributing to Neeko

## 分支与 worktree 纪律

- 主工作区 `D:\Neeko-project` 只做集成；跨多个 PR 或耗时较长的改动先在独立 worktree 里做：
  `git worktree add ../Neeko-<topic> -b feat/<topic>`。
- 一 Issue / 一 PR 只做一件事：不要把 bugfix 和大重构捆在一起（见 `AGENTS.md` 防过度设计铁律）。
- 提交前先确认当前分支（`git branch --show-current`），显式路径 `git add <paths>`，避免把别人的 WIP 裹进提交。

## 本地门禁（提交前必跑）

```bash
pnpm typecheck && pnpm lint:arch && pnpm ci:hygiene && pnpm test
```

涉及记忆、编排或长期运行链路时追加：

```bash
pnpm eval:golden && pnpm verify:all
```

## PR 规则

- 套用 `.github/PULL_REQUEST_TEMPLATE.md`；验证部分只写**实际跑过**的命令与数字，未跑项如实列入「需要确认」。
- 不提交真实密钥、Token、个人目录路径或真实聊天记录；示例用占位符。
- 外部输入（邮件、GitHub、网页、`mcp.*` / `remote_task.*` 载荷）一律按 `untrusted` 数据对待；外部写操作必须走 `DeferredApproval`。
- 修改 `docs/CURRENT_STATE.md` 时保持 ≤80 行（`pnpm ci:hygiene` 会检查）。
- 新增二进制或 `.cache/` 产物不要入库：`pnpm ci:hygiene` 会拦住新的 `.cache/` 文件与非证据目录下的 >2 MiB 文件。
- 新增或修改工作流时保持：顶层 `permissions:` 与 `concurrency:`、每个 job 有 `timeout-minutes:`、第三方 action 锁定 40 位 commit SHA（`pnpm ci:hygiene` 会检查）。
- 值得纪念的里程碑补一篇 `devlog/0NN-*.md`（可选叙事，不是硬门禁）。