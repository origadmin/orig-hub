---
status: decided
topic: media-episode
module: shell
date: 2026-11-19
decided-by: 用户（2026-11-19「使用手动操作方案,请修复.」）
decided-at: 2026-11-19
landed-in: tauri-shell/src/lib/mediaSources.ts、tauri-shell/src/components/media/SeriesDetail.tsx、tauri-shell/src/i18n/locales/{zh-CN,en-US}.json、docs/standards/ui-entries.md、tauri-shell/verify/verify_bug1082_1083_sources.cjs
superseded-by: —
scope: BUG-1082 推荐切主（手动）+ BUG-1083 同 hash 来源分组折叠；不改后端、不自动改主版本、不迁移存量
enforced-by: 改来源区渲染 / 画质比较前先对齐本文件 §6 / §8
ref: docs/standards/design-doc-standard.md §4；docs/design/specs/series-detail-layout-standard.md；docs/standards/ui-entries.md；git-bug BUG-1082(bca5b66) / BUG-1083(a2fd4ed) / BUG-1081
---

# 媒体来源：推荐切主与同 hash 分组（功能设计书）

## 0. 讨论节点台账（2026-11-25 补）

| 代号 | 结论 | 落点 | 触发原话 |
|---|---|---|---|
| S1 | 「不同内容」分组的唯一身份判据是 `contentHash`；无 hash 时按 `itemId` 独立成组，绝不把「不知道」说成同一内容 | §6.2 / §8 D2=A′ | 2026-11-25「分组应该根据文件内容Hash分组」 |
| S2 | 与 BUG-1125（已 closed）的「无 hash 回退规范化文件路径」冲突：用户 11-21 原话「指向同一文件的不同 TG 来源的是一组」。本轮**不擅自删路径回退**，按 §8 待拍板确认后再改分组键 | §8 待拍板项 | 2026-11-25 新诉求 vs BUG-1125 旧裁定 |
| S3 | 任一时刻同一功能按钮只允许渲染一处；组展开后收起态条必须不再渲染，展开态内容不得与收起态并存 | §5 / §6.2 / §8 D2=B | 2026-11-25「按钮必须存在唯一性…相同功能按钮多次渲染，内容多次渲染」 |

## 0. 一屏速查（我要查 X → 去哪）

| 我要查 | 看这里 |
|---|---|
| 为什么不自动选主 | §1 边界 + §8 D1=B |
| 推荐规则是什么、为什么点才生效 | §6.1 `recommendPrimaryItemId` + §8 |
| 同 hash 怎么折叠、子项 testid 会不会变 | §6.2 + §8 D2=A′ |
| 按钮唯一性 / 折叠后内容必须消失 | §5 / §6.2 / §8 D2=B |
| 怎么验没回退 | §9 + `verify_bug1082_1083_sources.cjs --teeth`、`verify_bug1178_source_button_uniqueness.cjs --teeth` |

## 1. 功能定位与边界

- **做什么**：在剧集详情来源区给出「推荐切主」建议（用户手动点才切换）；把同一 `contentHash` 的备用源收进一个默认折叠的组，视觉上「一个视频一个条目」。
- **明确不做**：
  - 不自动改 `media_episode.item_id`，不加 `primary_locked` 列，不做存量迁移（用户选手动方案）。
  - 不改 `attach_episode_source` / `switch_episode_source` 后端事务。
  - 不移除或改名任何既有 `episode-source-*` 子项 testid。
  - 不动 BUG-1081 已修的 `episode-source-relation` 三态口径。

## 2. 入口与导航

| 入口 | 位置 | 行为 |
|---|---|---|
| `episode-source-recommend` | 主版本行信息行 | 点一次才把主版本切到推荐源；无更优源时不渲染 |
| `episode-source-recommend-flag` | 展开后的备用源行 | 只标记「这条是推荐」，不承载动作 |
| `episode-source-group` / `episode-source-group-toggle` | 备用源组头 | 默认收起（只折路径与管理动作）；每条来源的「跳转 TG / 查看」在组头常驻 |

## 3. 用户流程

1. 打开剧集详情 → 选中一集 → 来源区主版本行常驻。
2. 若存在画质更优的备用源，主版本行显示「推荐切主」；不点则主版本不变。
3. 用户点「推荐切主」→ 走既有 `switchEpisodeSource` 手动切换 → 详情重取，推荐标记随之消失或重算。
4. 备用源按 `contentHash` 分组；同组默认收起**只折路径与管理动作**，组头常驻逐条来源的「跳转 TG / 查看」入口（用户复报修正，选 C）。
5. 用户展开主版本详情时，顺带展开所有来源组（保持既有「展开看细节」验收路径可用）。

## 4. 动作与按钮清单

| 按钮 | 位置 | 可见条件 | 去向 |
|---|---|---|---|
| `episode-source-recommend` | 主版本行 L1 | 有严格更优源 | `switchSource(cur, recommendedItemId)` |
| `episode-source-group-toggle` | 组头 | 组已展开 | 收起该组 |
| `episode-source-alt-toggle`（兼容） | 组头（收起态） / 子项（展开态） | 有备用源 | 展开组 / 展开该条详情 |
| 既有 `episode-source-switch` / `-detach` / `-move` | 子项展开态 | 同既有 | 不变 |

## 5. 展示说明

- 主版本行保持既有三段结构；只在信息行多一颗「推荐切主」按钮（有推荐才出现）。
- 备用源区由「逐条平铺」改为「组头 + 组内列表」：
  - 组头显示短 hash（无 hash 显示「hash 未计算」）+ `{n} 个来源` + 展开/收起；收起态下一行渲染每条来源的标识 + 「跳转 TG / 浏览器查看」（`episode-source-group-quick*`，带 `data-item-id`）—— 复报修正：两个来源的功能不能因折叠丢失。
  - **按钮唯一性（S3）**：收起态条只在 `!open` 时渲染；展开后它整块不渲染，来源身份与跳转/查看只在展开项的唯一一行出现。任何时刻同一 `itemId` 的「跳转 TG / 浏览器查看」在 DOM 中只出现一次。
  - 组内 `<ul>` 始终在 DOM 中，收起态用 `hidden` 隐藏的只是**路径 + 切主/摘除/移动/跳转动作行**；子项 testid 不变。BUG-1110 的「display 隐藏而非 hidden 属性」判据保留，不改成卸载 `<ul>`。
  - 未算 hash 的源按 `item:<itemId>` 独立成组，不合并到「未知」大组。
- 错误/空态：无备用源时不渲染分组区；推荐为空时不渲染推荐按钮。

## 6. 组件排布与前端逻辑

### 6.1 画质推荐（纯函数）

- 单一实现：`lib/mediaSources.ts::recommendPrimaryItemId(sources, currentItemId)`。
- 排序键严格按用户裁定：**短边分辨率 → 码率 kbps → 字节数**，缺失按 0；
  三项全等时不推荐（避免无意义切换）；候选必须**严格优于**当前主版本才返回其 `itemId`，否则返回 `null`。
- 短边定义复用 `sourceQualityText`：`min(width,height)`，竖屏不虚报 1920p。
- 无 `useEffect` 自动调用 `switchSource`；推荐只在用户点击时触发（D1=B 硬判据）。

### 6.2 来源分组

- 分组键：`contentHash ? 'hash:'+hash : 'item:'+itemId`。
- `openSourceGroups: Record<string,boolean>` 本地 state，默认全部 `false`；换集时重置。
- 主版本 `episode-source-toggle` 展开时把所有组置为 `true`（兼容既有「展开看细节」路径）。
- 子项 `<li>` 的 `altSourceTestId(SRC_TID.*)` / `episode-source-alt-toggle` / `-switch` / `-detach` / `-move` / `-actions` 一律逐字保留。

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

i18n 新增 6 个键：`media.source.recommend` / `.recommendFlag` / `.recommendHint` / `.groupCount` / `.groupExpand` / `.groupCollapse`，双语齐备。

## 8. 状态定义（D1 / D2 硬判据）

| 代号 | 结论 | 判据 |
|---|---|---|
| **D1=B** | 只推荐、不自动改 | 无自动 `switchSource` effect；无 `primary_locked`；点推荐按钮才切换 |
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
| BUG-1081 关系三态 | 保留，`episode-source-relation` 不改 |
| `BUG-671/593/664 折叠态动作约束` | 保持：子项动作仍只在子项展开态出现；组头新增的快捷入口是用户复报后新裁定，不改子项约束 |
| 用户复报「两个来源的跳转TG/查看功能丢失」 | 已修：D2=A′ 组头常驻入口；`episode-source-group-quick*` 可在折叠态点击 |
| 沙箱不能跑 WebView2 GUI | 真机终验交用户双击 bin |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 旧结论：推荐 A（自动选主 + 锁定）→ 新结论：D1=B 手动推荐切主、D2=A 同 hash 分组折叠 → 为什么：用户指定手动方案 | git-bug BUG-1082/1083「方案确认（2026-11-19 用户拍板）」；本文件 §6 / §8 | 「使用手动操作方案,请修复.」 |
| `M2` | 旧结论：D2=A 默认收起隐藏整张 `<ul>`（连跳转/查看一起藏）→ 新结论：D2=A′ 只折路径与管理动作，组头常驻每条来源的跳转 TG / 查看 → 为什么：用户复报「2个组的功能不能丢失」，当场选 C（组头聚合入口） | git-bug BUG-1082/1083「复报与方案修正（2026-11-19）」；本文件 §5 / §6.2 / §8 | 「我需要明确两个来源(跳转TG,查看),所以不能删掉功能(2个组的功能不能丢失)」 |
