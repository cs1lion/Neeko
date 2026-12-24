# R3 Follow-up Remediation Round 3 — Log Redaction Manifest (24 份验证日志)

> **状态声明**：实施方自测日志脱敏清单（IMPLEMENTATION SELF-TEST ONLY）。**不是 PASS，不构成 Merge Authorization 或 Stage A Closure**。本清单只记录脱敏前后的字节级哈希、替换规则与恢复方法，不评价测试结论。

- 轮次：R3 Follow-up Remediation Round 3（分支 `fix/r3-followup-remediation-r3`）
- 冻结代码候选：`92b87e4fd94b3a87dcf310c77a62de1782c87640`（所有日志的 `COMMIT_BEFORE` / `COMMIT_AFTER` 均为该 SHA）
- 范围：本目录 `logs/` 下 24 个文件（11 份 `windows-*` + 13 份 `linux-*`）；其中 18 份发生替换、6 份零命中未变（`windows-environment.txt`、`windows-hygiene.log`、`windows-typecheck.log`、`linux-environment.txt`、`linux-hygiene.log`、`linux-typecheck.log`）
- 脱敏原则：**只替换本机特定的绝对路径前缀**，保持其余全部字节（测试输出、断言文本、`EXIT_CODE`、`STATUS_PORCELAIN_COUNT`、`COMMIT_*`、行尾）不变；每份文件替换前后 `EXIT_CODE` 逐份核对一致（22 份 `.log` 均含 `EXIT_CODE`，2 份 `*-environment.txt` 不含）

## 1. 替换规则

| 规则 | 平台 | 原文模式（不写本机用户名） | 替换为 | 涉及文件数 |
|---|---|---|---|---:|
| W1 | Windows | `D:/` 前缀的 R3 worktree 绝对路径 | `<windows-worktree>` | 10 |
| W2 | Windows | `D:\` 反斜杠形式的 R3 worktree 绝对路径 | `<windows-worktree>` | 0（合并计入 W1 效果） |
| W3 | Windows | Windows 临时目录（反斜杠形式，`…\AppData\Local\Temp`） | `<windows-temp>` | 1（`windows-test-unit.log` 4 处：L627、L637、L1030、L1153） |
| W4 | Windows | Windows 临时目录（正斜杠形式） | `<windows-temp>` | 0 |
| L1 | Linux | WSL2 的 R3 worktree 绝对路径 | `<linux-worktree>` | 12 |
| L2 | Linux | WSL2 的 Linux 原生 Node 安装目录 | `<linux-node-dir>` | 1（`linux-test-unit.log` 2 处：L1144、L1156） |
| L3 | Linux | WSL2 用户 home 目录（兜底规则） | `<home-dir>` | 0 |

> 说明：W2、W4、L3 为零命中兜底规则；每份文件的各规则命中计数（W1..W4 / L1..L3）见 §2–§4 的“替换计数”列。规则按顺序依次 `split/join`，`W3` 在 `W1` 之后执行不受影响。测试夹具中的公开仓库标识（如 `target=cs1lion/Neeko`）与用户名无关，按 R2 清单同一口径保留未改。

## 2. Windows 11 日志（11 份）

列含义：`origBytes` 原始字节数；`origSha256` 原始文件 SHA-256；`redDiskSha256` 脱敏后写盘字节 SHA-256；`lfBytes` / `lfSha256` 为 LF 换行归一化后的字节数 / SHA-256（等于提交到 Git 的 blob 内容）；`gitBlobSha1` 为 `git hash-object` 计算的 Git blob SHA-1；`CRLF` 为写盘文件中的 `\r\n` 数量；`EXIT` 为日志 footer 的 `EXIT_CODE`（`—` 表示该文件无此字段）。

| # | 文件 | origBytes | origSha256 | redDiskSha256 | lfBytes | lfSha256 | gitBlobSha1 | CRLF | 替换计数 | 变更行号 | EXIT |
|---:|---|---:|---|---|---:|---|---|---:|---|---|---|
| 1 | `windows-apps-brain-full.log` | 64650 | `b2c493aa9d6b0cb81162d27ad3f8daecc87be4bfded50f391b96ba8384604f34` | `e021f550575639ec330ea20e11c42732e8f89d364bdf415dd9407d18be2eb7e9` | 64614 | `e021f550575639ec330ea20e11c42732e8f89d364bdf415dd9407d18be2eb7e9` | `242800bb2752942bf8a6a18e63d948b9a87060c0` | 0 | W1=1 | 10 | 0 |
| 2 | `windows-environment.txt` | 233 | `127568c6d0cf888ebfaa2cb4cbcb02e9ff87ce11b6e510291b33591fa00c83d1` | `127568c6d0cf888ebfaa2cb4cbcb02e9ff87ce11b6e510291b33591fa00c83d1` | 233 | `127568c6d0cf888ebfaa2cb4cbcb02e9ff87ce11b6e510291b33591fa00c83d1` | `7e9d3993e3f2ad5e1c8bb50cb4e70348beb7ceb3` | 0 | — | — | — |
| 3 | `windows-hygiene.log` | 4394 | `4beaaa07ec36e12013d9f49f43cc0a511c2f860000e9250e175efa02f22af703` | `4beaaa07ec36e12013d9f49f43cc0a511c2f860000e9250e175efa02f22af703` | 4394 | `4beaaa07ec36e12013d9f49f43cc0a511c2f860000e9250e175efa02f22af703` | `20b95f5fe2e5a6411a1364700e817230ebf9393d` | 0 | — | — | 0 |
| 4 | `windows-l2.log` | 981 | `c87ac9482cc9b07300b5ab045af2f40933f4edda80abd7d48b32f4a8d0ef3fc1` | `190acbc31192be6ae51e6944abfd9d4d66ca718f2c0a9296bd4219bb0056622b` | 945 | `190acbc31192be6ae51e6944abfd9d4d66ca718f2c0a9296bd4219bb0056622b` | `846f3b28eaadd0673a09b7e4074c228afd47aaa0` | 0 | W1=1 | 10 | 0 |
| 5 | `windows-latency.log` | 1350 | `7f15fbad898e49c1fd60467b649bfc7b7796d6fe825bd1bbe7647ba95597f808` | `ef10bcb37f750a9397ef3a723505a1a8434e52e1556ecb20befd99b5d4821f6a` | 1314 | `ef10bcb37f750a9397ef3a723505a1a8434e52e1556ecb20befd99b5d4821f6a` | `9065601fcd0ae72fee1dbef07993ed0bfe0fb662` | 0 | W1=1 | 10 | 0 |
| 6 | `windows-lint-arch.log` | 1494 | `9c9db6bc5376c6ab00c32825f8ddcb0b3c3b8be8b3ce626c41e156b5671f2a0a` | `2ad1718bc8e38b579e717a75eed5ca9c80c4338f91387e2f9374a147c47a1374` | 1458 | `2ad1718bc8e38b579e717a75eed5ca9c80c4338f91387e2f9374a147c47a1374` | `ab7114b1692dbb3286d93892e52848f31b79b141` | 0 | W1=1 | 10 | 0 |
| 7 | `windows-platform.log` | 2210 | `dff60f9c875d3602532cc6ba339c3fd1cf71726bc417c26274525221dbce8aff` | `adb2c7eb9ac16c7119fe5048fced2c516abcc83657b143fa511c9aecb32e2bf8` | 2174 | `adb2c7eb9ac16c7119fe5048fced2c516abcc83657b143fa511c9aecb32e2bf8` | `fc74315ddde99e0d8586482c6516f6ab4494ecea` | 0 | W1=1 | 10 | 0 |
| 8 | `windows-related.log` | 14273 | `dd5f85bd529b41881d58cf912f4db6c8017ab7b1bc4e0159a8764e78a9233974` | `7b04bf6e37c48bfcef8e3753aeaca9e5e86c3efb3a51d27fb74fee031b20cf07` | 14237 | `7b04bf6e37c48bfcef8e3753aeaca9e5e86c3efb3a51d27fb74fee031b20cf07` | `3fb3815fe223fe5e9af283a7b69bb675e7dac8e9` | 0 | W1=1 | 10 | 0 |
| 9 | `windows-targeted.log` | 18242 | `217200a68346ff74f006db90a1c07b110a5ede3a911f4c5227345d92a735271b` | `cae2eb0ea91d03f45656e6dfe197a4c247a03a60925273cd5bc27e8371c180ba` | 18206 | `cae2eb0ea91d03f45656e6dfe197a4c247a03a60925273cd5bc27e8371c180ba` | `6f9fc3d7dbc07efb2e0a72f1408d0f521a2d8511` | 0 | W1=1 | 10 | 0 |
| 10 | `windows-test-unit.log` | 185435 | `fe28fbb94de8c50c9fa468e0cec870d204db66223e25e0274918dbff77b93543` | `7a748dc62b4c9b59a1a1be057e9977a0e3c23d3e6954c5d4af269bd6cb1e22df` | 185300 | `dc622b582ca657c5edad24c6100b0121e6d760991d7d60e0c08e411eab20e6b3` | `ce77d10b1df5443d61a84fe11479724b63809115` | 23 | W1=1, W3=4 | 10, 627, 637, 1030, 1153 | 1 |
| 11 | `windows-typecheck.log` | 1170 | `eb2ab573b58a2ab969a3df770c386882b0f4a86681750d55f72070c9b2b678d3` | `eb2ab573b58a2ab969a3df770c386882b0f4a86681750d55f72070c9b2b678d3` | 1170 | `eb2ab573b58a2ab969a3df770c386882b0f4a86681750d55f72070c9b2b678d3` | `4ce348bbf23e158d2e32eaa911032fcd05e8edf4` | 0 | — | — | 0 |

**`windows-test-unit.log` 的 CRLF 说明**：该文件是唯一写盘内容含 23 个 `\r\n` 的日志（Vitest/tinypool 崩溃输出混入 CRLF 行），因此存在两个哈希：写盘字节 SHA-256 = `7a748dc6…cb1e22df`（写盘字节数 = `lfBytes 185300 + CRLF 23 = 185323`；`origBytes 185435` 为未脱敏原始字节数，差值 112 字节来自 5 行路径占位符替换造成的长度变化），LF 归一化（`\r\n → \n`）后 SHA-256 = `dc622b58…20e6b3`（`lfBytes = 185300`）。表格中 `lfBytes` / `lfSha256` / `gitBlobSha1` 均基于 LF 归一化后的内容计算：`gitBlobSha1 = ce77d10b1df5443d61a84fe11479724b63809115` 即该 LF 内容的 Git blob SHA-1（等价于 `git hash-object --path=...` 对 LF 版本的结果）。其余 23 份文件不含 CRLF，写盘字节与 LF 版本一致（`redDiskSha256 == lfSha256`）。

**`windows-test-unit.log` 的脱敏行号含义**：L10 为 Vitest `RUN v3.2.7 <windows-worktree>` 行；L627、L637、L1030、L1153 为含 Windows 临时目录的 `[sandbox-worker]` / 测试临时目录行（替换为 `<windows-temp>`），均已逐行替换且 `EXIT_CODE=1` 前后一致。

## 3. Linux / WSL2 日志（13 份）

| # | 文件 | origBytes | origSha256 | redDiskSha256 | lfBytes | lfSha256 | gitBlobSha1 | CRLF | 替换计数 | 变更行号 | EXIT |
|---:|---|---:|---|---|---:|---|---|---:|---|---|---|
| 12 | `linux-apps-brain-full-default.log` | 64095 | `f7f3aba288f5bbfd1a895a2cca2a8333945bd9de5b4ad966ed04d885a771239f` | `126af6d494fbc510bc0947e2fc7a1d5907fd045208b00676de4a1bae4e581c75` | 64077 | `126af6d494fbc510bc0947e2fc7a1d5907fd045208b00676de4a1bae4e581c75` | `73071125d10e74ad0a6185377000923c399736dd` | 0 | L1=1 | 10 | 1 |
| 13 | `linux-apps-brain-full-mw2.log` | 62747 | `fc00dac237173dc4c1dabb83d149264e5d800bd7ac4d54e80f7d5d82d5a075ea` | `36107e25af5ec0e6f9c881ef0df34ac4b79f953e34230f8437f56199b7d46a48` | 62729 | `36107e25af5ec0e6f9c881ef0df34ac4b79f953e34230f8437f56199b7d46a48` | `211817be0e062ce29e36191901bdbec5a528758f` | 0 | L1=1 | 10 | 0 |
| 14 | `linux-environment.txt` | 266 | `39ffebda0b9271bb24bf600c04185721f321adc79c93c93e8394eb812bbece38` | `39ffebda0b9271bb24bf600c04185721f321adc79c93c93e8394eb812bbece38` | 266 | `39ffebda0b9271bb24bf600c04185721f321adc79c93c93e8394eb812bbece38` | `9a05abe608fd26f342a244c27377787c95871940` | 0 | — | — | — |
| 15 | `linux-hygiene.log` | 4465 | `3cbd0c4ec6c268778c7767ae352881f0e845250c49e9f92ad52ac9afd6feef3a` | `3cbd0c4ec6c268778c7767ae352881f0e845250c49e9f92ad52ac9afd6feef3a` | 4465 | `3cbd0c4ec6c268778c7767ae352881f0e845250c49e9f92ad52ac9afd6feef3a` | `b82684d19f27c83e5436197c87259276ef8329bc` | 0 | — | — | 0 |
| 16 | `linux-l2.log` | 985 | `a97e007c582526833f03f4d4a648ab9749fd868a06a8f7a474be2727f002fcc2` | `b7af06401c8657165eca017928697eab6b7633c826aa6d7d9e865081d4787541` | 967 | `b7af06401c8657165eca017928697eab6b7633c826aa6d7d9e865081d4787541` | `32718d959744db6c10020f86dbf02559712573da` | 0 | L1=1 | 10 | 0 |
| 17 | `linux-latency.log` | 1186 | `ca907e0eeefea98e72595c9d400b6837c935b86d749ddaa22afd567b552ce2fd` | `a8c95a8fbc03cd04f80899729b9dac85f20357e755269aa7115b757c8925bc05` | 1168 | `a8c95a8fbc03cd04f80899729b9dac85f20357e755269aa7115b757c8925bc05` | `c9774df8c8d852c3836edb7de9ce6fbb0ff61b57` | 0 | L1=1 | 10 | 0 |
| 18 | `linux-lint-arch.log` | 1160 | `e604281160ab2de25916c040a6451c9b742af504fdf18a17805ea518a52d5ecf` | `3768def3251d0b3527bf27254d3316e956de5b4bdefdf79a487a70142e930b81` | 1142 | `3768def3251d0b3527bf27254d3316e956de5b4bdefdf79a487a70142e930b81` | `0d04d778b29a955f936215c303b5a13a484361a8` | 0 | L1=1 | 10 | 0 |
| 19 | `linux-pi-coding-verbose.log` | 4360 | `4c71e86c599982246d8cf9c385a5f12090dd3742572fe224dbc4c07418a3e563` | `90c0a08bf4551205aeccee5ee26db992b89f464850d4c3ad2f6a4cb5c724e60e` | 4342 | `90c0a08bf4551205aeccee5ee26db992b89f464850d4c3ad2f6a4cb5c724e60e` | `dd5494ca5ee1368f82796507d41dd8c854b1da62` | 0 | L1=1 | 10 | 0 |
| 20 | `linux-platform.log` | 2217 | `cfd130965f76f6ab6e4c8c1d5355182035487e671d772770a3a3900d613ccb03` | `c0eb8e9ba91502588a887b9913164faa5a590f29c06491bf240568665f369f3e` | 2199 | `c0eb8e9ba91502588a887b9913164faa5a590f29c06491bf240568665f369f3e` | `dfc7dda084641b309d33e75fb436603eda7c60fe` | 0 | L1=1 | 10 | 0 |
| 21 | `linux-related.log` | 17353 | `0f5cbff912a0ab871966eb7e74c615b5ce0b6bc9e07e03eea4b2a4ee199edf67` | `108c6cd105d0acc93332fb2f18fe3530f1fee6e686f1b3ab541aba966cdbef9f` | 17335 | `108c6cd105d0acc93332fb2f18fe3530f1fee6e686f1b3ab541aba966cdbef9f` | `61ccdca41f850e3117da95733a8faf22af13e686` | 0 | L1=1 | 10 | 1 |
| 22 | `linux-targeted.log` | 17557 | `e7f5b05461e23e07b66f4b71012b0e79bb697d7068b79ac532ea6e12d0246ac6` | `8db36c2f126e2886b55cbd79f9012177511694453f5c1df1b1d881b3816247d3` | 17539 | `8db36c2f126e2886b55cbd79f9012177511694453f5c1df1b1d881b3816247d3` | `c834b9cbc5bea270b5796e621e2d8ed19d08d787` | 0 | L1=1 | 10 | 0 |
| 23 | `linux-test-unit.log` | 153881 | `8cde25b72e0a270d52277d7e7479ff208503ad9234ea0c68cf4b9581cb1c041f` | `2157122524d9dbd8b677af9882e69a925ed6d5d852b94b9fdd6208d3f78121ee` | 153815 | `2157122524d9dbd8b677af9882e69a925ed6d5d852b94b9fdd6208d3f78121ee` | `755f5c2e16657f2516983d0a76762b060398992a` | 0 | L1=1, L2=2 | 10, 1144, 1156 | 1 |
| 24 | `linux-typecheck.log` | 1198 | `db1e05b07bbbe2548df775d2f4a0dc9f15cd0a20a0e907a270a31d9042080466` | `db1e05b07bbbe2548df775d2f4a0dc9f15cd0a20a0e907a270a31d9042080466` | 1198 | `db1e05b07bbbe2548df775d2f4a0dc9f15cd0a20a0e907a270a31d9042080466` | `009e1c90d1be6780517151c50dbfa45d79a973ca` | 0 | — | — | 0 |

**Linux 变更行号说明**：所有 12 份有替换的 `.log` 的第 10 行均为 `WORKTREE: <linux-worktree>`（原为 worktree 绝对路径）；`linux-test-unit.log` 另有 L1144、L1156 两处为 `<linux-node-dir>`（Node 安装目录路径，替换为 `<linux-node-dir>`）；`linux-environment.txt` 本身使用占位符，零替换。

## 4. 未变文件（6 份，零替换命中）

| 文件 | 说明 |
|---|---|
| `windows-environment.txt` | 原始采集即用占位符 `<windows-worktree>`，零命中 |
| `windows-hygiene.log` | 输出不含本机绝对路径，零命中 |
| `windows-typecheck.log` | 输出仅 target 名称与耗时，零命中 |
| `linux-environment.txt` | 原始采集即用占位符，零命中 |
| `linux-hygiene.log` | 零命中 |
| `linux-typecheck.log` | 零命中 |

## 5. 完整性核对

- **逐文件哈希**：上表 `redDiskSha256` 均实测自 `logs/` 写盘文件；`lfSha256` 为写盘内容做 `\r\n → \n` 归一化后的 SHA-256（23 份与写盘一致，`windows-test-unit.log` 单独列出两个值）；`gitBlobSha1` 为 LF 内容按 `blob <len>\0` 计算的 Git blob SHA-1；`git add -f` 后可用 `git ls-files -s logs/<file>` 的 index blob 与之逐项比对（`windows-test-unit.log` 的 index blob 为 LF 归一化后的 `ce77d10b…`）。
- **EXIT_CODE 不变**：脱敏前后从正文 footer 解析的 `EXIT_CODE` 逐份一致（4 份为 1：`windows-test-unit.log`、`linux-related.log`、`linux-apps-brain-full-default.log`、`linux-test-unit.log`；其余 18 份 `.log` 为 0；2 份 `environment.txt` 无该字段）。
- **个人标识残留扫描**：对 24 份文件执行个人 home/worktree/temp 绝对路径与用户名的增强正则扫描，结果为空（`<windows-worktree>`、`<linux-worktree>`、`<windows-temp>`、`<linux-node-dir>` 为仅有的路径占位符；公开夹具 `cs1lion/Neeko` 按约定保留）。
- **自包含头尾**：22 份 `.log` 顶部含 `COMMAND` / `WORKTREE` / `COMMIT_BEFORE: 92b87e4…` / `OS` / `NODE` / `PNPM` / `START`，底部含 `EXIT_CODE=` / `COMMIT_AFTER: 92b87e4…` / `STATUS_PORCELAIN_COUNT: 0` / `END`；`*-environment.txt` 记录 commit/branch/os/status/date。

## 6. 历史披露与恢复方法

- **历史披露**：R3 的 24 份日志**从未以未脱敏形式进入 Git 历史**；脱敏后的版本是本轮新增（首份包含它们的提交即本目录的最终审计快照 commit 与/或其前置提交）。原始未脱敏文件位于仓外临时目录（Windows 侧 `%TEMP%\neeko-r3-verify-win-raw` 与 WSL2 侧 `<home-dir>/neeko-r3-verify-linux-raw`，均不随仓库分发）以及本清单 §2/§3 的 `origSha256` 记录。R2 的原始未脱敏文件仍在 R2 历史 commit 中（见 `state-machine-redesign/logs/R2_LOG_REDACTION_MANIFEST.md`）。
- **恢复方法（按需核对原件，不要提交原件）**：
  1. 若要核对某份日志的原始字节：用清单中的 `origBytes` 与 `origSha256` 校验仓外原始目录中的同名文件。
  2. 若要从脱敏文件反推原始内容：把占位符按 §1 规则逆向替换回本机绝对路径前缀（不推荐，哈希不再匹配 `origSha256` 时以原始文件为准）。
  3. 若要核对提交内容：`git show <snapshot-sha>:docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/logs/<name> | sha256sum` 应等于 `lfSha256`（`windows-test-unit.log` 在 Windows CRLF checkout 下写盘为 `redDiskSha256`）。