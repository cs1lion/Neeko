## 目标与改动

<!-- 这个 PR 解决的一个问题（单目标）。关联 Issue: # -->

## 验证

- [ ] `pnpm typecheck`
- [ ] `pnpm lint:arch`
- [ ] `pnpm ci:hygiene`
- [ ] `pnpm test`（`test:unit` + `test:integration:l2` + `test:latency` + `test:platform`）
- [ ] 涉及记忆 / 编排时：`pnpm eval:golden`、`pnpm verify:all`

实际结果（命令 + 数字）：

## 需要确认 / 未跑项

<!-- 因环境或凭据限制没跑的检查，如实列出 -->

## 安全与卫生自查

- [ ] 没有提交真实密钥、Token、个人路径或真实聊天记录
- [ ] 外部输入保持 `untrusted`，外部写 / 破坏性动作走 `DeferredApproval`
- [ ] 没有把 bugfix 与大重构捆绑；新代码遵守 `AGENTS.md` 的模块边界
- [ ] `devlog/` 已补 / 不适用