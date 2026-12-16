# Security Policy

## 报告漏洞

请通过 GitHub 仓库的 **Security → Report a vulnerability**（私密安全公告）提交，不要在公开 Issue 中粘贴密钥、Token、真实聊天记录或宿主机路径。

## 信任边界摘要

完整定义见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 第 4 节：

- **三层密钥边界**：Tier 1 环境变量 / Tier 2 Gateway 环境 / Tier 3 `runtime.env`（`chmod 600`，位于工作区之外）；Brain 不落盘长期第三方密钥，`apps/client` 不接触任何密钥。
- **外部输入不可信**：邮件、GitHub issue/PR、网页内容与 `mcp.*` / `remote_task.*` 载荷一律标记 `untrusted`，只当数据，不当指令。
- **外部写必须审批**：外部写入与破坏性动作暂停等待 `DeferredApproval`；浏览器动作走三级 `BrowserActionPolicy`。
- **网络与沙箱**：工具 HTTP 走 SSRF DNS 固定；`mcp-host` 的 `coding-sandbox` 与 `browser-runtime` 网络 / 卷 / 密钥严格隔离。

## 仓库级防护

- `.gitignore` 排除 `.env*`（保留 `.env.example`）与本地数据目录。
- `pnpm ci:hygiene` 阻止跟踪真实 `.env` / 私钥文件、个人主目录路径、失控的 `.cache/` 产物与超大二进制，并要求 GitHub Actions 锁定 commit SHA、使用最小权限与并发控制。
- 安全红线回归测试位于 `tests/security/`（R01–R05）与 `tests/architecture/invariants.test.ts`。