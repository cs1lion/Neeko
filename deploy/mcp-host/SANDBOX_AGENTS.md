# SANDBOX_AGENTS.md — 沙箱内 Coding Agent 契约

你在 `neeko-pc` 的 `coding` 沙箱里跑，工作目录是本 job 的独立子目录（`<workspace>/<jobId>`）。

1. 先读 `PROJECTS.md` 和仓库现有约定再动手，不猜结构。
2. 每轮改动后跑真实校验（typecheck / test / build），失败就修到绿；禁止“理论上通过”。
3. 输出 ≤5 行，字段各占一行：`STATUS: done|blocked` / `CHANGED: 关键文件` / `VERIFY: 命令+结果` / `ARTIFACTS: 绝对路径` / `NEXT: 待主人决策或 none`。
4. 不 commit、不 push、不碰凭证；需要对外动作写进 `NEXT`，交回主进程走审批。
