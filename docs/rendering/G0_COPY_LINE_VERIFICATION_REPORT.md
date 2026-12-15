# G0 副本线复跑验收报告（rendering-lab-g0-e7989f）

- **日期**：2026-12-14
- **副本 worktree**：`D:\Neeko-project\.claude\worktrees\rendering-lab-g0-e7989f`（分支 `claude/rendering-lab-g0-e7989f`，基于 `main@4deb840`）
- **来源**：从 `D:\Neeko-rendering-lab`（`feat/character-rendering-lab@652f46e`，落后 `main` 7 个提交、G0 改动均为未提交状态）复制 G0 源码与 `docs/rendering/`；`pnpm-lock.yaml` 未覆盖，改为在副本 worktree 重新 `pnpm install`（仅新增 3 个 workspace importer，+90 行）。
- **资产**：`apps/client/public/models/*.vrm` 被 `.gitignore` 忽略，副本 worktree 单独拷贝了 `neeko.vrm`（42,350,076 B，未入库）；其余 3 个原始/样例 VRM 未拷贝。
- **未改动**：`D:\Neeko-project`（main）、`D:\Neeko-rendering-lab` 及其原始 VRM/`.blend` 资产均未触碰；副本 worktree 内改动也**未提交**。

## 1. 门禁结果（副本 worktree 实测）

| 检查项 | 结果 | 备注 |
| --- | --- | --- |
| `pnpm typecheck` | 通过（exit 0） | 11/12 workspace 工程 + `tsconfig.scripts.json` + `tsconfig.tests.json` |
| `pnpm test` | 通过（exit 0） | **122 文件 / 756 用例**全部通过（较原报告 113/681 多出的是当前 `main` 新增的 agent-base 等用例） |
| G0 新增单测 | 通过 | `rendering-core` 7、`vrm-adapter` 4、`rendering-lab` 相机 5，合计 16 |
| `pnpm --filter @neeko/client build` | 通过（767 ms） | 有 `r3f` chunk >900 kB 的 Vite 提示，非错误 |
| `pnpm --filter @neeko/rendering-lab build` | 通过（625 ms） | 同上（r3f 931 kB 提示） |
| `invariants.test.ts` | 通过 | 已把 `packages/rendering-core`、`packages/vrm-adapter`、`apps/rendering-lab` 合入当前 `main` 版的 `WORKSPACE_PACKAGE_DIRS` |

## 2. 独立 Lab 运行实测（`http://127.0.0.1:5178`，测后已停服）

- 成功加载 `/models/neeko.vrm`；**控制台 0 error**，仅 2 条 warning：
  - `THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.`
  - `THREE.WebGLShadowMap: PCFSoftShadowMap has been removed. Using PCFShadowMap instead.`
- 界面读数：`DC 61`、`Tris 167,293`、`FPS 20–26`（预览浏览器内波动）。
- 结构检查面板：`VRM 1.0` · 总面数 `83,959` · Mesh/Skinned `23/23` · 身高/HeadY `1.67/1.48 m` · `MToon/PBR 35/0`（G1 纠偏：实际为 18 个本体 MToon 材质 + 17 个逐 primitive Outline 克隆 = 35；G0 原文记作“17 个本体材质 + 18 个 Outline”有误，总数与面板读数不变）· 贴图/骨骼 `12/54` · 表情/弹簧骨 `47/48`；全部材质 `OPAQUE`、双面。
- 交互验证：9 个固定机位逐一切换成功，并通过「截图 PNG」导出无损 PNG（`toDataURL('image/png')` 直出）。点击了「导出 Profile JSON」，返回为浏览器 blob 下载，未逐字节校验导入/导出往返。

## 3. 截图基线（`docs/rendering/evidence/`，均为 1162×1260 RGBA PNG）

| 机位 | 文件 | 大小 |
| --- | --- | --- |
| 正面全身 | `rendering-lab_neeko_vrm_front_full.png` | 869,683 B |
| 面部特写 | `rendering-lab_neeko_vrm_face_closeup.png` | 1,624,734 B |
| 左 45° | `rendering-lab_neeko_vrm_left_45.png` | 1,110,925 B |
| 右 45° | `rendering-lab_neeko_vrm_right_45.png` | 1,130,838 B |
| 左侧面 | `rendering-lab_neeko_vrm_left_side.png` | 610,219 B |
| 右侧面 | `rendering-lab_neeko_vrm_right_side.png` | 601,440 B |
| 背面 | `rendering-lab_neeko_vrm_back.png` | 786,314 B |
| 头发特写 | `rendering-lab_neeko_vrm_hair_closeup.png` | 982,864 B |
| 眼部特写 | `rendering-lab_neeko_vrm_eye_closeup.png` | 1,795,064 B |

## 4. 画面直读发现（按 G1 优先级）

1. **头发高光油腻/斑块化**（眼部特写、头发特写、面部特写最明显）：刘海与头顶出现大面积灰白/浅灰色高光斑块，边界生硬，发束层次被压平。
2. **外套三角形刻面感**（正面、左/右 45°、背面）：袖子与衣身的高光呈硬三角面片化，而非平滑绗缝质感。待验证假设：当前 VRM 无 `TANGENT` 属性，法线贴图走导数切线导致逐面片切线跳变（G1 用 Blender 检查法线/Tangent 后确认）。
3. **袖带悬浮脱节**：正面/左 45°/右 45°/背面均可见袖口下方多根深色绑带悬空，与袖子无连接。
4. **尾巴飘带与穿模**：尾根附近两根暗色直条僵硬地竖插在尾巴上；左/右 45° 与左右侧面可见橙色尾尖从外套下摆穿出（Lab 为原生 T-Pose，未注入 `apps/client` 的放松站姿与弹簧骨）。
5. **腿部红色竖线**：左右 45° 与左右侧面的腿部沿纵向有一条红色细线，疑似蒙皮/贴图接缝或法线问题，需在 G1 资产体检中定位。
6. **头发特写机位构图偏低**：头部落在画面下半部、上半幅大片空白（`targetYMode: 'hair'` 的瞄准点偏高），属于 Lab 机位参数问题而非模型问题。
7. **背面观感**：头发大块高光斑与外套背部重叠处偏糊，发梢和衣领交界层次不清。

## 5. 未覆盖项

- `apps/client` 在浏览器中的完整交互（语音、麦克风、房间状态）本轮未拉起重测；仅验证其类型检查、单测与生产构建通过。
- 原始 `.blend` / Charakuru 2.0 资产与 KTX2 体积收敛（`<= 30 MB`）未在本轮执行，属 G1 范围。
- 本报告第 1 行的门禁数据全部来自副本 worktree 当前 HEAD（`main@4deb840` + G0 改动），不是从原报告照抄。
