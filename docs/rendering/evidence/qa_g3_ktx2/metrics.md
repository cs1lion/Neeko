# QA 图像指标（脚本生成）

- 采集时间：2026-12-14T14:42:26.265Z
- 运行时错误：console `0` / exception `0`
- 口径说明：
  - † “背景差分占比 / 背景差分均值 / 背景差分 p95 / 过曝像素%” 均基于 `与左上角中位背景色 max-channel 差 >14` 的场景背景差分区域；Loft 地面与背景光晕也会计入，**不是角色抠像掩膜**（bbox 因此常贴边）。
  - ‡ `hairCrown 固定框中性亮斑%` 为固定归一化矩形框内**全部像素**的均值（luma>0.42 且 sat<0.38），框内含背景、猫耳与皮肤像素，**不是头发语义分割**；`faceSkin` 框为 (0.38,0.52,0.62,0.66)。

| case | 尺寸 | 背景差分占比%† | 背景差分均值 RGB† | 背景差分 p95† | 过曝像素%† | 面部皮肤均值 RGB | 皮肤 R 通道截顶% | hairCrown 固定框中性亮斑%‡ |
| --- | --- | ---: | --- | ---: | ---: | --- | ---: | ---: |
| front_full | 1080×852 | 43.69% | 73.19/75.44/99.43 | 0.557 | 0.0 | - | - | - |
| face_closeup | 1080×852 | 46.47% | 86.83/89.05/109.85 | 0.5753 | 0.0 | 127.18/113.76/113.33 | 0.0 | 8.793 |
| left_45 | 1080×852 | 43.87% | 73.89/75.53/97.69 | 0.5675 | 0.0 | - | - | - |
| back | 1080×852 | 43.85% | 74.45/77.51/98.66 | 0.5088 | 0.0 | - | - | - |
| hair_closeup | 1080×852 | 38.57% | 75.22/79.46/104.08 | 0.575 | 0.0 | - | - | 6.406 |
| eye_closeup | 1080×852 | 69.92% | 81.46/83.68/105.89 | 0.5598 | 0.0 | - | - | - |
| expr_happy | 1080×852 | 46.46% | 86.73/88.82/109.68 | 0.5751 | 0.0 | 128.36/114.07/113.73 | 0.0 | 8.793 |
| night_lamp_rim | 1080×852 | 41.74% | 111.7/104.01/122.74 | 0.5348 | 0.0 | - | - | - |

## 对照差异（pairs）

| pair | meanAbsDiff | 变化像素(>2)% |
| --- | ---: | ---: |
| face_closeup__vs__expr_happy | 0.326 | 1.27 |

未计算的 pairs（本次 manifest 缺少对应用例）：

- face_closeup__vs__expr_blink: 'expr_blink' not in manifest
- face_closeup__vs__expr_mouth_aa: 'expr_mouth_aa' not in manifest
- face_closeup__vs__face_light_sweep_neg60: 'face_light_sweep_neg60' not in manifest
- face_closeup__vs__face_light_sweep_pos60: 'face_light_sweep_pos60' not in manifest
- face_light_sweep_neg60__vs__pos60: sweep cases not both in manifest
