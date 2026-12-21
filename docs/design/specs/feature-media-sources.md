---
status: decided
topic: media-episode
module: shell
date: 2026-11-19
decided-by: 用户（2026-11-19「使用手动操作方案,请修复.」；2026-11-25「我要你推荐了吗？」，撤销系统推荐回归纯手动）
decided-at: 2026-11-25
landed-in: tauri-shell/src/components/media/SeriesDetail.tsx、tauri-shell/src/i18n/locales/{zh-CN,en-US}.json、docs/standards/ui-entries.md、tauri-shell/verify/verify_bug1082_1083_sources.cjs
superseded-by: —
scope: BUG-1082 纯手动切主（系统推荐已撤销）+ BUG-1083 同 hash 来源分组折叠；不改后端、不自动改主版本、不迁移存量
enforced-by: 改来源区渲染 / 画质比较前先对齐本文件 §6 / §8；交互语义见 docs/rules/interaction-change-gate.md
ref: docs/standards/design-doc-standard.md §4；docs/design/specs/series-detail-layout-standard.md；docs/standards/ui-entries.md；git-bug BUG-1082(bca5b66) / BUG-1083(a2fd4ed) / BUG-1081
---

# 媒体来源：推荐切主与同 hash 分组（功能设计书）

## 0. 讨论节点台账（2026-11-25 补）

| 代号 | 结论 | 落点 | 触发原话 |
|---|---|---|---|
| S1 | 「不同内容」分组的唯一身份判据是 `contentHash`；无 hash 时按 `itemId` 独立成组，绝不把「不知道」说成同一内容 | §6.2 / §8 D2=A′ | 2026-11-25「分组应该根据文件内容Hash分组」 |
| S2 | 与 BUG-1125（已 closed）的「无 hash 回退规范化文件路径」冲突：用户 11-21 原话「指向同一文件的不同 TG 来源的是一组」。本轮**不擅自删路径回退**，按 §8 待拍板确认后再改分组键 | §8 待拍板项 | 2026-11-25 新诉求 vs BUG-1125 旧裁定 |
| S3 | 任一时刻同一功能按钮只允许渲染一处；组展开后收起态条必须不再渲染，展开态内容不得与收起态并存 | §5 / §6.2 / §8 D2=B | 2026-11-25「按钮必须存在唯一性…相同功能按钮多次渲染，内容多次渲染」 |
| S4 | **撤销系统推荐切主**：主位由用户手动点备用源「切为主版本」决定，系统不得按画质判优后主动弹「推荐」；D1=B 作废，改 D1=C | §1 / §2 / §6.1 / §8 D1=C | 2026-11-25「凭什么推荐，以什么为准。我要你推荐了吗？你把一个被动按钮改成了主动提示」 |
| S5（2026-12-02 重写） | **文件管理零需求**：文件管理页不得挂载任何内容源标记 / 水印判定功能（筛选、徽标、写入口都没有）。内容源标记只属媒体库：媒体库全域工具条（`view==='items' && !fileDomain`，含默认「全部」分类）保留一份四选项筛选并真收敛行集，详情 · 来源行与 `ItemEditDialog` 是写入口。11-27「两处各一份」的裁定作废——那次把「选项被阉割」误读成「文件域入口必须恢复」 | §6.4 / `M4` / `M16`；BUG-1085 / BUG-1198 | 2026-11-27 先问「为什么文件管理有这个?」，复报纠正「功能阉割了,截图是多少选项?」；2026-12-02「文件管理0需求,不应有任何功能对应. 全部都是媒体库的需求和功能」 |

## 0. 一屏速查（我要查 X → 去哪）

| 我要查 | 看这里 |
|---|---|
| 为什么不自动选主、也不主动推荐 | §1 边界 + §8 D1=C |
| 为什么撤销推荐规则、手动切主入口在哪 | §6.1 + §8 D1=C |
| 同 hash 怎么折叠、子项 testid 会不会变 | §6.2 + §8 D2=A′ |
| 按钮唯一性 / 折叠后内容必须消失 | §5 / §6.2 / §8 D2=B |
| 怎么验没回退 | §9 + `verify_bug1082_1083_sources.cjs --teeth`、`verify_bug1178_source_button_uniqueness.cjs --teeth` |

## 1. 功能定位与边界

- **做什么**：在剧集详情来源区保留备用源的「切为主版本」被动手动按钮（用户点才切换）；把同一 `contentHash` 的备用源收进一个默认折叠的组，视觉上「一个视频一个条目」。
- **明确不做**：
  - 不自动改 `media_episode.item_id`，不加 `primary_locked` 列，不做存量迁移；
  - **不按画质判优、不渲染「推荐切主」或「推荐」标记**（2026-11-25 用户撤销，见 §8 D1=C）。
  - 不改 `attach_episode_source` / `switch_episode_source` 后端事务。
  - 不移除或改名任何既有 `episode-source-*` 子项 testid。
  - 不渲染 `episode-source-relation` 关系标题（2026-11-26 BUG-1187/R8：卡片间零插入，标题根本不需要；BUG-1081「不陈述未发生合并」内核保留）。

## 2. 入口与导航

| 入口 | 位置 | 行为 |
|---|---|---|
| ~~`episode-source-recommend`~~ | — | **已删除**（D1=C）：系统不主动推荐，不再渲染该按钮 |
| ~~`episode-source-recommend-flag`~~ | — | **已删除**（D1=C）：不再标记「这条是推荐」 |
| 备用源行「切为主版本」 | 展开后的备用源行 | 唯一切主入口：用户点该条来源才切换（`episode-source-alt-switch`） |
| `episode-source-group` / `episode-source-group-toggle` | 备用源组头 | 默认收起（只折路径与管理动作）；每条来源的「跳转 TG / 查看」在组头常驻 |

## 3. 用户流程

1. 打开剧集详情 → 选中一集 → 来源区主版本行常驻。
2. 主版本行**不显示任何推荐提示**；画质信息只作展示，不构成系统建议。
3. 用户自行展开备用源、点该条的「切为主版本」→ 走既有 `switchEpisodeSource` 手动切换 → 详情重取。
4. 备用源按 `contentHash` 分组；同组默认收起**只折路径与管理动作**，组头常驻逐条来源的「跳转 TG / 查看」入口（用户复报修正，选 C）。
5. 用户展开主版本详情时，顺带展开所有来源组（保持既有「展开看细节」验收路径可用）。

## 4. 动作与按钮清单

| 按钮 | 位置 | 可见条件 | 去向 |
|---|---|---|---|
| ~~`episode-source-recommend`~~ | — | **已删除**（D1=C） | 系统不再推荐；手动切主见下方既有 `episode-source-switch` |
| `episode-source-group-toggle` | 组头 | 组已展开 | 收起该组 |
| `episode-source-alt-toggle`（兼容） | 组头（收起态） / 子项（展开态） | 有备用源 | 展开组 / 展开该条详情 |
| 既有 `episode-source-switch` / `-detach` / `-move` | 子项展开态 | 同既有 | 不变 |

## 5. 展示说明

- 主版本行保持既有三段结构；**不渲染任何推荐按钮或推荐标记**（D1=C）。
- 备用源区由「逐条平铺」改为「组头 + 组内列表」：
  - 组头显示短 hash（无 hash 显示「hash 未计算」）+ `{n} 个来源` + 展开/收起；收起态下一行渲染每条来源的标识 + 「跳转 TG / 浏览器查看」（`episode-source-group-quick*`，带 `data-item-id`）—— 复报修正：两个来源的功能不能因折叠丢失。
  - **按钮唯一性（S3）**：收起态条只在 `!open` 时渲染；展开后它整块不渲染，来源身份与跳转/查看只在展开项的唯一一行出现。任何时刻同一 `itemId` 的「跳转 TG / 浏览器查看」在 DOM 中只出现一次。
  - 组内 `<ul>` 始终在 DOM 中，收起态用 `hidden` 隐藏的只是**路径 + 切主/摘除/移动/跳转动作行**；子项 testid 不变。BUG-1110 的「display 隐藏而非 hidden 属性」判据保留，不改成卸载 `<ul>`。
  - 未算 hash 的源按 `item:<itemId>` 独立成组，不合并到「未知」大组。
- 错误/空态：无备用源时不渲染分组区；不存在「推荐为空」态。

## 6. 组件排布与前端逻辑

### 6.1 画质展示（推荐判据已撤销）

- **D1=C：系统不判优、不推荐。** 画质字段仅用于 `sourceQualityText` 展示，
  不得派生「谁更优」的按钮、标记或提示；主版本由用户在备用源行手动点「切为主版本」决定。
- 旧实现 `lib/mediaSources.ts::recommendPrimaryItemId`（短边 → 码率 → 字节）已从 UI 移除；
  函数体可保留作历史参考，但**任何调用点都视为违反 D1=C**，验收脚本必须判红。
- 无 `useEffect` 自动调用 `switchSource`；点击备用源「切为主版本」是唯一写入口。

### 6.2 来源分组

- 分组键：`contentHash ? 'hash:'+hash : 'item:'+itemId`。
- `openSourceGroups: Record<string,boolean>` 本地 state，默认全部 `false`；换集时重置。
- 主版本 `episode-source-toggle` 展开时把所有组置为 `true`（兼容既有「展开看细节」路径）。
- 子项 `<li>` 的 `altSourceTestId(SRC_TID.*)` / `episode-source-alt-toggle` / `-switch` / `-detach` / `-move` / `-actions` 一律逐字保留。
- **开合单位与入口命中面积（BUG-1183，2026-11-25 用户裁定）**：展开单位是**按 `contentHash` 分组的组**（组键 `hash:<contentHash>`），每组独立开合，不同 hash 不合组。用户点的是组卡本体，不是卡片内 15px 指纹文字：组头整行与收起态 quick 行空白区都必须切换**本组**开合；原 `episode-source-group-toggle` 文字按钮保留但不再是唯一命中区；组内「在 TG 中查看 / 在浏览器打开 / 切为主版本」等动作控件不得误触发开合。
- **来源行就地标记（BUG-1184 / BUG-1254；BUG-1264 恢复）**：「问题」是把 TG 域「修正归属」搬进媒体来源行，不是删除标记能力本身。剧集详情主源/备用源必须恢复同一 `SourceFunctionMarks` 入口（三态 verdict + 自定义 `media_tag`），写入仍只走 `PATCH /api/media/items/:id` 与 `PUT /api/media/items/:id/tags`；来源行仍禁止出现 TG 域动作。
- **6.4 判定入口边界（S5，2026-12-02 重写）**：**文件管理页零功能**——Explorer 工具条不渲染 `media-watermark-verdict-select`，文件行不渲染判定徽标，文件域行集不做 verdict 过滤。四选项下拉只在**媒体库全域工具条**（`view==='items' && !fileDomain`，含默认「全部」分类）渲染一份，选项来自 `WATERMARK_VERDICTS`：全部内容源 / 未标注 / 原厂·优质 / 第三方脏水印，服务端按 `watermarkVerdict` 真收敛行集。详情 · 来源行与 `ItemEditDialog` 是写入口，卡片 / 来源行徽标是读数。2026-11-27「两处各一份」的裁定因把「选项被阉割」误读成「文件域入口必须恢复」而作废；真栈证据：文件域按路径对齐 `media_item` 恒失败（2210 条仅 3 条非零判定且全在 `.blobs/<hash>`，`/api/files` 跳过 `.` 目录），旧口径的「真收敛」在现数据模型下无解。
- **来源区严重回退纠正（BUG-1259，2026-12-03；BUG-1262/1264 边界收敛）**：① 主版本行的「预览 / 展开」是内容查看动作，不进全局「更多操作」，默认态必须可见；② 文件大小/码率若 `media_item.size` 为 null，详情出口按 `file_path` 解析后 stat 落盘字节回退，`sourceQualityText` 只消费这个单一派生值；③ 来源动作条恢复媒体域「功能标记」（BUG-1264），主备同口径；④ **来源行动作条只保留媒体来源域动作**（预览 / 展开 / 功能标记 / 在 TG 中查看 / 切为主版本 / 移除 / 移到指定集），禁止挂 TG 域「修正归属」弹窗或跨模块导入 `TgPanel` / `TgFilterPanel`（BUG-1262 裁定仍有效）。

### 6.3 共享画质摘要

- `sourceQualityText` 与推荐排序共用同一个短边函数，避免「显示 1080p、排序却按 height=1920」的口径漂移。

## 7. 展示内容与字段

| 字段 | 来源 | 用途 |
|---|---|---|
| `contentHash` | `EpisodeSourceRef.contentHash` | 分组键 + 指纹 |
| `width/height` | `EpisodeSourceRef` | 推荐第一优先级（短边） |
| `bitrateKbps` | `EpisodeSourceRef` | 推荐第二优先级 |
| `size` | `EpisodeSourceRef` | 推荐第三优先级 |
| `itemId` | `EpisodeSourceRef` | 推荐切换目标 / 无 hash 分组键 |

i18n 现有 6 个键：`media.source.recommend` / `.recommendFlag` / `.recommendHint` / `.groupCount` / `.groupExpand` / `.groupCollapse`。前 3 个为 D1=B 历史残留，**不再被 UI 引用**；后 3 个服务分组折叠。

## 8. 状态定义（D1 / D2 硬判据）

| 代号 | 结论 | 判据 |
|---|---|---|
| **D1=C（2026-11-25 取代 D1=B）** | 纯手动切主：不判优、不推荐、不自动改 | 无自动 `switchSource` effect；无 `primary_locked`；无 `episode-source-recommend` / `-flag` 节点；无 `recommendPrimaryItemId` 调用点；唯一写入口 = 用户点备用源「切为主版本」 |
| ~~D1=B~~ | ~~只推荐、不自动改~~ | **已作废**：用户 2026-11-25「我要你推荐了吗？」撤销系统推荐 |
| **D2=A′** | 同 hash 分组、默认收起**仅指路径与管理动作**；收起态常驻每条来源的跳转/查看 | 分组区 `data-open=0`；组内 `<ul hidden>`；`episode-source-group-quick` 在折叠态渲染、展开态不渲染；子项 testid 不变 |
| **D2=B（新增）** | 同一功能按钮全局唯一；展开态与收起态内容不同屏并存 | 任一 `itemId` 的跳转/查看按钮数恒为 1；组 `open=1` 时 quick 块节点数为 0；`<ul>` 仍以 display 隐藏保留 BUG-1110 判据 |

## 9. 接口请求

无新增端点；复用 `switchEpisodeSource(episodeId, itemId)` 与 `applyChange` 刷新链。

## 10. 刷新频率

无轮询。分组/推荐均在详情数据变化时 `useMemo` 派生；格式探测沿用 BUG-981 既有并发 3 的有界预热，不因本改动增频。

## 11. 后端逻辑

不适用（本轮零后端改动、零迁移）。

## 12. 原型与视觉稿

- 旧：主版本框 + N 个同边框备用 `<li>` 平铺。
- 新：主版本框（多一颗推荐按钮）+ 一个或多个组头；组内条目缩进且默认隐藏。

## 13. 验收判据（反向证伪必须 FAIL + exit 1）

1. 常态 `node tauri-shell/verify/verify_bug1082_1083_sources.cjs` 全绿。
2. `--teeth`：①删推荐按钮；②推荐改自动 effect；③改回逐条平铺；④组默认展开；⑤子项 testid 改名 —— 每组必须判红。
3. 回归：`npx tsc --noEmit`、`check-i18n-keys.py`、`check_ui_entries.py`、`check-docs.py --changed-only`、来源相关既有静态脚本不回退。
4. 用户 dev/bin 验收：同 hash 两来源只显示一个组；展开可见两条路径且动作可用；有更优源时出现推荐按钮，不点主版本不变，点后切换。

## 14. 已知缺口与冲突

| 项 | 状态 |
|---|---|
| BUG-1081 关系三态 | 标题已删（BUG-1187/R8），保留「不陈述未发生合并」内核 |
| `BUG-671/593/664 折叠态动作约束` | 保持：子项动作仍只在子项展开态出现；组头新增的快捷入口是用户复报后新裁定，不改子项约束 |
| 用户复报「两个来源的跳转TG/查看功能丢失」 | 已修：D2=A′ 组头常驻入口；`episode-source-group-quick*` 可在折叠态点击 |
| 沙箱不能跑 WebView2 GUI | 真机终验交用户双击 bin |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 旧结论：推荐 A（自动选主 + 锁定）→ 新结论：D1=B 手动推荐切主、D2=A 同 hash 分组折叠 → 为什么：用户指定手动方案 | git-bug BUG-1082/1083「方案确认（2026-11-19 用户拍板）」；本文件 §6 / §8 | 「使用手动操作方案,请修复.」 |
| `M2` | 旧结论：D2=A 默认收起隐藏整张 `<ul>`（连跳转/查看一起藏）→ 新结论：D2=A′ 只折路径与管理动作，组头常驻每条来源的跳转 TG / 查看 → 为什么：用户复报「2个组的功能不能丢失」，当场选 C（组头聚合入口） | git-bug BUG-1082/1083「复报与方案修正（2026-11-19）」；本文件 §5 / §6.2 / §8 | 「我需要明确两个来源(跳转TG,查看),所以不能删掉功能(2个组的功能不能丢失)」 |
| `M3` | 旧结论：D1=B 手动推荐切主（系统按短边→码率→字节判优后主动弹按钮）→ 新结论：**D1=C 纯手动**，系统不判优、不推荐；为什么：用户认定「被动按钮改成主动提示」违背需求 | 本文件 §0 S4 / §6.1 / §8 D1=C；`docs/rules/interaction-change-gate.md` | 2026-11-25「凭什么推荐，以什么为准。我要你推荐了吗？」 |
| `M4` | **已被 M16 推翻**。旧结论：把用户质疑「为什么文件管理有这个」解读成「列表不渲染水印筛选」→ 结论：**恢复四选项筛选并保留来源行写入口** → 该结论把「选项被阉割」误读成「文件域入口必须恢复」，写进规格 S5 与判据 A4/A15，现予推翻 | 本文件 §0 S5 / §6.4；git-bug BUG-1198 评论 3 | 2026-11-27「功能阉割了,截图是多少选项? 现在呢? 而且截图选项可能都有缺失,更不要说只有一个不能选择的死按钮了」 |
| `M16` | 旧结论（M4）：文件管理 Explorer 工具条与媒体库网格各一份内容源筛选 → 新结论：**文件管理零需求、零功能**，内容源标记只属媒体库全域工具条一份；为什么：用户第 5 次纠正字段归属，且文件域按路径对齐 `media_item` 恒失败、旧判据 A15 在现数据模型下无解 | 本文件 §0 S5 / §6.4；`MediaLibraryPanel.tsx`；判据 `verify_bug1085_watermark_verdict.cjs` A4/A15/T7/T9；git-bug BUG-1198 | 2026-12-02「文件管理0需求,不应有任何功能对应. 全部都是媒体库的需求和功能」 |
| `M17` | 用户纠正 AI 汇报口径：**水印→标记仍是定稿需求**；「恢复旧入口」是 M4 已否方案，没有详细理由推翻不得重提。真实问题是 `verify_bug1085` C 段把旧媒体网格筛选落点冒充标记链路，且落进文件域违反 S5/M16；只修判据，不改产品需求 | 本文件 §0 S5 / §6.4；`docs/design/decisions/files-managed-redesign-assessment-2026-12-21.md` §4.1；`tauri-shell/verify/verify_bug1085_watermark_verdict.cjs` C 段；`docs/bugs/CONFIRM.md` §七十三 | 2026-12-21「不对, 水印->标记,这是定稿需求. 你说的问题是什么? 方案是已否的拒绝方案...」 |
| `M18` | 用户报「错误集无法删除 / 播放 E3X2 / 想删集点删除剧集全局误删」，定性「基础逻辑不完整、整条逻辑链错乱」；拍板 **R-A 全链根治**：建 EpisodeSlot 聚合真源 + 删除作用域声明 + 确认框回显，后端 remove_episode 按槽位删同号全部 part | `docs/design/decisions/episode-delete-play-ingest-logic-chain-assessment-2026-12-22.md` §5；本文件「删除作用域与确认回显」；`docs/design/specs/feature-episode-slot.md` | 2026-12-22「1. 错误集无法删除. 2. ...播放出现了E3X2... 3. 想删集,点了删除剧集,全局被错误删除了」+ 拍板「R-A 全链根治（推荐）」 |

## 删除作用域与确认回显（BUG-1394 R-A）

> 来源分层从「谁当主版本」扩展到「删的是哪一层对象」：内容（item）/ 槽位（episode 行，含 part）/ 剧集（series）三层身份与删除作用域必须显式声明，不得靠按钮位置与颜色让用户猜。

- **集级删除**（`data-testid="episode-remove"`、`data-scope="episode"`）：`DELETE /api/media/episodes/:id` → `Store::remove_episode` 按 `(series_id, season, episode_no)` 删同号全部 part 行、写墓碑并重排后续集号；删 part=1 不再留 part=2 占住 E3（「错误集无法删除」根因）。
- **剧级删除**（`data-testid="series-delete"`、`data-scope="series"`）：`confirmDelete` 状态机带 `scope: 'series'`，确认框回显 `data-testid="confirmDeleteTarget" data-scope="series"` 的作用域声明与将删剧名/集数；用户误点删剧时可在确认前看清影响面并取消（`media.confirmDeleteScopeSeries`）。
- **禁止**：两个层级删除按钮无作用域声明；剧级确认框不回显目标剧名与集数；删集只删裸行导致同号残留 part。
- **契约 / 判据**：`docs/standards/feature-contract/examples/media-episode-slot.contract.json` D3；`tauri-shell/verify/verify_episode_slot_logic_chain.cjs` A3/B1/B2/T4/T5；后端单测 `remove_episode_deletes_whole_slot_no_residue_bug1394`。

| `M19` | **推翻 BUG-1069 的「多源点预览弹选择层」**：旧结论为消掉折叠态重复按钮把多来源选择并入「预览」，导致主版本预览弹窗、备用源/拆分预览直播 ⇒ 同名「预览」动作不一致；新结论 **各自源预览直接播放、零弹窗**，多来源选择只留在「重新缓存」动作 | `docs/design/decisions/episode-source-preview-direct-assessment-2026-12-22.md`；本文件「预览动作一致性」；`SeriesDetail.tsx`；`verify_episode_source_preview_direct.cjs` | 2026-12-22「预览->仍然弹出错误确认框,无直接播放. 各自源->预览->播放,没有任何弹窗需求…预览动作不一致,预览动作冲突」 |

## 预览动作一致性（BUG-1395）

> 「预览」是作用于某一具体来源内容（itemId）的只读查看动作，输入在用户点下那一刻已由所在行确定；再弹「选择要浏览的来源」等于丢弃已确定的输入，是动作身份错位。

- **主版本预览**（`data-testid="episode-source-preview"`）：`onClick={() => browseSourceItem(cur.itemId)}`，直接打开查看器，无弹窗。
- **备用源预览**（`episode-source-preview-alt`）、**拆分对话框源预览**（`series-split-source-preview`）：均 `props.onPreviewSource?.(s.itemId)` 直接播放，不改写主版本。
- **父层唯一出口**：`MediaLibraryPanel.tsx::previewSourceItem(itemId)` 按 itemId 直开查看器，零弹窗、零写主版本。
- **禁止**：主版本预览按 `altSources.length > 0` 弹「选择要浏览的来源」；同名「预览」在主版本 / 备用源 / 拆分入口出现不同行为；把重缓存的 `sourcePick` 与预览混淆。
- **保留**：重新缓存（`recacheEpisode` / `sourcePick`）作用于「这一集的可用来源坐标」，用户未指定具体源时仍弹来源选择，标题 `media.episode.pickSourceTitle` 不变。
- **判据**：`tauri-shell/verify/verify_episode_source_preview_direct.cjs`（S1–S6/W1/T 双向变异）；`verify_bug1069_1071_media_detail.cjs` S3 同步为无弹窗口径。
