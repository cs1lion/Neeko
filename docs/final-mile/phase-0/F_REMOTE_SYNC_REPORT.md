# F — 远端同步与推送核验报告

- 远端：`origin` = `https://github.com/cs1lion/Neeko`
- 推送窗口：2026-12-15 23:32–23:36（Asia/Shanghai）
- 推送原则（对应用户约束 8/9）：每次推送前重新 `fetch`；只允许普通快进或新增引用；**不 force、不删除远端引用、不恢复未经确认的旧分支**；每个引用推送后用 `ls-remote` 与本地 SHA 双向核验。
- 原始证据：
  - `D:\neeko-p0-audit\raw\phase-f\F2-prepush-gate.txt`
  - `D:\neeko-p0-audit\raw\phase-f\F3-push-main.log`
  - `D:\neeko-p0-audit\raw\phase-f\F3-push-m8.log`
  - `D:\neeko-p0-audit\raw\phase-f\F3-push-tags.log`
  - `D:\neeko-p0-audit\raw\phase-f\F4-postpush-verify.txt`

## 1. 推送前门禁与计划外远端差异（已暂停并获用户决策）

23:28 `git fetch origin --prune` 与 `git ls-remote` 发现：

- `origin/main` 仍为 `91cd2c00bca2e74a6fac7890f7d5be4a414b293e`，本地 `main=b784df1…`，`merge-base --is-ancestor` 证明为**纯快进**（left/right = 0/37）。
- 远端实际**只剩 `main` 一个 head**；以下 4 个旧远端分支在 fetch `--prune` 时移除了本地远端跟踪引用（说明远端已不存在这些 head）：
  - `feat/agent-base-v2`（原 `c5be89f`；**本地分支与 `D:\Neeko-agent-base` worktree 保留**）
  - `feat/wave2-memory-v2`（原 `80fd4e5`；树等价于 main squash `436a23c`）
  - `feat/wave3-persona-3d`（原 `d855bfe`；树等价于 main squash `9f970c8`）
  - `fix/ktx2-loader-linux-test`（原 `bf3449a`；树等价于 main squash `23908f8`）
- 远端**没有任何 tag**（`git ls-remote --tags` 为空），包括 3 个历史 `archive/step*` tag 与本次 4 个 `archive/p0/*` tag。

因“远端旧分支被删”属于计划外引用差异，按约束 8/10 **暂停推送并询问**。用户决策（2026-12-15 23:31 前后）：

1. **按计划继续，不恢复已删除的旧远端分支**；
2. **推送 M8 分支**（独立新分支，不合并 main）。

> 说明：wave2/wave3/fix 的成果已通过树等价的 squash 提交进入 main，原始 tip SHA 与 bundle 均有留档；本次不向远端重建这些分支。`archive/step3/4/5b` 三个更早的本地 tag 不在本次授权推送集合内，**仍只保留在本地与 bundle 中**，未擅自推送。

## 2. 实际推送序列与远端核验

### 2.1 `main`：快进推送

- 推送前重新 `fetch origin main`：`origin/main=91cd2c0…`，祖先校验通过。
- 命令：`git push origin main`（无 `--force`）。
- 结果：

```
91cd2c0..b784df1  main -> main
PUSH_MAIN_EXIT=0（约 59 s）
```

- 推送后 `ls-remote`：

```
b784df1f4e1394c175d0e9ac8c010e7cf9b3e1f2  refs/heads/main   ✅ 与本地一致
```

### 2.2 `feat/m8-orchestration-finale`：新增分支

- 推送前 `fetch --prune`，`ls-remote` 确认远端不存在同名 head（若存在且 SHA 不同会立即中止，不覆盖）。
- 命令：`git push -u origin feat/m8-orchestration-finale`。
- 结果：

```
* [new branch]  feat/m8-orchestration-finale -> feat/m8-orchestration-finale
branch 'feat/m8-orchestration-finale' set up to track 'origin/feat/m8-orchestration-finale'.
PUSH_M8_EXIT=0（约 8 s）
```

- 推送后核验：

```
4d0b4f4f655a7a691791888370855224dd536dad  refs/heads/feat/m8-orchestration-finale  ✅
```

### 2.3 四个 `archive/p0/*` 归档 tag：逐个新增并核验

首次执行时，PowerShell 把 `"refs/tags/$t:refs/tags/$t"` 中的 `$t:refs` 误解析为作用域变量，产生 4 次本地 `fatal: invalid refspec`（exit 128）。**该错误发生在本地参数解析阶段，未产生任何网络写入，推送前后 `ls-remote` 均确认远端无这些 tag。** 修正为按 tag 名 `git push origin <tag>` 后逐个成功，tag 对象 SHA 与 peel 目标均核验一致：

| Tag | 远端 tag 对象 SHA | 指向提交 |
|-----|-------------------|----------|
| `archive/p0-m12-wip-projection-subscribers` | `f43755b81029702b2eed61274d2429a8e24508f0` | stash `81979138d61d5fd598cab375dc2db74c7ca38523` |
| `archive/p0-wip-m73-memory-flow-e4e698d` | `b6c9b1a23d3ff54a548b05d3ae75ef5d80a2776f` | `e4e698d2e8d178d7d4f0c42ac1a3c1ce5e6b326e` |
| `archive/p0-archive-pre-desktop-lookdev-c0c8b0b` | `a67810090de27d37b3270739774f77c05bf70583` | `c0c8b0bfac08afc056c3c854e37949a60512bdd6` |
| `archive/p0-checkpoint-performance-orchestrator-d45ec02` | `06113db5e32cc59c4a68451e85875541ff29f739` | `d45ec027b13fa89a7233caefa29cd98727ef55d0` |

每个 tag 远端均同时返回 tag 对象行与 `^{}` peel 行，`VERIFY_TAG_SHA_MATCH`，汇总 `ALL_TAGS_OK=True`。**原始 stash 与三个不可达提交对象均未删除**（`git stash list` 仍有 `stash@{0}: On main: m12-wip-projection-subscribers`）。

## 3. 推送后最终同步状态（F4，23:37）

`git fetch --all --prune` 后：

```
main                            b784df1f4e1394c175d0e9ac8c010e7cf9b3e1f2
origin/main                     b784df1f4e1394c175d0e9ac8c010e7cf9b3e1f2
feat/m8-orchestration-finale    4d0b4f4f655a7a691791888370855224dd536dad
origin/feat/m8-orchestration…   4d0b4f4f655a7a691791888370855224dd536dad
rev-list --left-right --count origin/main...main = 0  0
status -sb: ## main...origin/main（工作区无未提交改动，F 文档提交前）
```

远端 heads 恰为：

```
b784df1…  refs/heads/main
4d0b4f4…  refs/heads/feat/m8-orchestration-finale
```

远端 `archive/p0/*` 四个 tag 与上表一致。未对任何远端引用执行删除或强制更新。

## 4. 文档收尾提交的说明（自引用 SHA 限制）

本报告与 `F_BASELINE_VERIFICATION.md`、`FINAL_HANDOFF.md` 按约束 5 组成**第二个 P0 文档提交**。该提交会使本地 `main` 从 `b784df1` 再前进一个提交，并按同样的“推送前 fetch + 仅快进 + 推送后核验”流程推送。

由于一个提交无法在自身内容中稳定写入自己的 SHA（写入即改变 SHA），**文档提交后的最终 main SHA 与最后一次快进推送核验结果**记录在仓库外回执：

```
D:\neeko-p0-audit\P0_FINAL_RECEIPT.md
```

并在最终对话交付摘要中给出。在该收尾提交之前，已完成并核验的**代码/历史基线为 `b784df1`**。
