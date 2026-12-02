# Neeko Element Catgirl Universe & Hunyuan3D Assets

> **创作起点**：由主人提出——围绕「Gemini 猫娘」主视觉研究方向，结合**元素周期表惰性气体命名体系**孵化多角色家族设定，使用 **Google Flow（`Nano Banana 2.1`）** 产出角色原画与纯白底局部/道具图，并联动 **腾讯混元 3D（`图生低模 - V3.0` 四边面）** 生成轻量化 `.glb` 几何资产（源文件统一归档于本地 `assets/redesign/`，不纳入 Git 体积）。

---

## 1. 惰性气体猫娘群像设定（Element Catgirl Squad）

| 角色名 | 对应元素 | 视觉锚点与性格设想 | 本地原画资产（`assets/redesign/concept/element_squad/`） |
| :--- | :---: | :--- | :--- |
| **Neeko**（主角） | **`10 Ne`（氖 / Neon）** | 蓝紫渐樱粉双丸子头 + 粉金异色瞳 + 星形发夹；嘴硬心软、赛博奶油阁楼常驻陪伴体 | [neeko_v2_turnaround.png](../assets/redesign/concept/neeko_v2_turnaround.png) · [squad_neeko_loft_group_c1.png](../assets/redesign/concept/element_squad/squad_neeko_loft_group_c1.png) |
| **Helia** | **`2 He`（氦 / Helium）** | 太阳金珀双马尾 + 太阳发饰 + 奶油金运动夹克与百褶裙；元气轻盈、热心应援型 | [element_duo_helia_aris_c1.png](../assets/redesign/concept/element_squad/element_duo_helia_aris_c1.png) · [c3.png](../assets/redesign/concept/element_squad/element_duo_helia_aris_c3.png) |
| **Aris** | **`18 Ar`（氩 / Argon）** | 冰靛蓝单侧长编发 + 荧光青全息护目镜 + 机能长风衣；冷静沉着、系统排障极客 | [element_duo_helia_aris_c1.png](../assets/redesign/concept/element_squad/element_duo_helia_aris_c1.png) · [c3.png](../assets/redesign/concept/element_squad/element_duo_helia_aris_c3.png) |
| **Xenia** | **`54 Xe`（氙 / Xenon）** | 银白挑染电光紫长发 + 紫青异色瞳 + 露肩机能短外套；神秘电光系高挑酷姐 | [element_solo_xenia_xe_c1.png](../assets/redesign/concept/element_squad/element_solo_xenia_xe_c1.png) · [c2.png](../assets/redesign/concept/element_squad/element_solo_xenia_xe_c2.png) |
| **Kira** | **`36 Kr`（氪 / Krypton）** | 奶油白渐荧光翠绿不对称短波波头 + 声学猫耳麦 + 翠灰机能卫衣；敏捷侦察型 | [element_solo_kira_kr_c1.png](../assets/redesign/concept/element_squad/element_solo_kira_kr_c1.png) |

- **三人/四人互动与 Q 版素材**：
  - 赛博奶油 Loft 四人夜聊原画（`Ne / He / Ar / Xe`）：`assets/redesign/concept/element_squad/squad_neeko_loft_group_c1..c4.png`
  - 四人 Q 版 2x2 表情贴纸：`assets/redesign/concept/element_squad/element_chibi_stickers_squad_c1..c4.png`
  - 白底单件参考图（Flow 输出 -> 直喂混元 3D）：`assets/redesign/hunyuan_inputs/flow_parts/{gloves_cyber_5finger,prop_catpaw_boba_cup,prop_holo_cat_headset}_c1..c4.png`

---

## 2. 混元 3D `图生低模 - V3.0`（四边面）今日 5/5 资产清单

以下 5 个 `.glb` 已全部在腾讯混元 3D 生成并保存于 `assets/redesign/hunyuan_inputs/replacements/`，均通过 Blender 5.3 无头导出检验（无粘连、四边面拓扑干净）：

| 资产文件名 | 目标用途 | 面数（Blender 实测） | 文件大小 | 后续接入手册 |
| :--- | :--- | :---: | :---: | :--- |
| `OutfitB_Gloves.glb` | Neeko 下班装分指明确赛博露指手套 | `2,034` faces (`1,058` verts) | 37 KB | 单手原型；配对镜像后由 `swap_hunyuan_part_stage2.py` 替换 Stage 2 手套 |
| `Prop_CatPawBobaCup.glb` | Cyber Loft 桌面饮品道具（配 `drink_sip`） | `2,428` faces (`1,211` verts) | 43 KB | 可作为房间桌前交互道具挂接 |
| `Prop_HoloCatHeadset.glb` | 桌面无线发光猫耳耳机 + 支架 | `3,711` faces (`1,705` verts) | 65 KB | 可配合 `sing_sway` / 音乐播放状态点亮 |
| `ElementCatgirl_Xenia_Xe.glb` | 元素姐妹 **`54 Xe` Xenia** 3D A-pose 初版低模 | `15,096` faces (`7,670` verts) | 268 KB | 后续若拓展双角色/皮肤切换可直接用于绑骨 |
| `ElementCatgirl_Kira_Kr.glb` | 元素姐妹 **`36 Kr` Kira** 3D A-pose 初版低模 | `15,125` faces (`7,733` verts) | 269 KB | 同上，作元素猫娘多角色 3D 备选胚 |
