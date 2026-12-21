---
status: decided
topic: tg
module: shell
date: 2026-12-22
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 主理人 2026-12-22 自行定案 R5-A（R5-B 缩命中区违反 BUG-1360 M39；R5-C 只出 bin 不补判据会再次回退）
decided-at: 2026-12-22
landed-in: tauri-shell/verify/verify_bug1387_tg_panel_capacity.cjs；docs/design/specs/feature-tg.md；bin/orig-hub.exe
scope: TG 剧集条「内容没撑满却出横向滚动条」复报；只覆盖收缩态伪元素虚假溢出与判据缺口，不改三行 h-10、剧集槽数值序、统计同源、命中区尺寸
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py
ref: docs/design/decisions/tg-episode-bar-width-assessment-2026-12-21.md；docs/design/specs/feature-tg.md §9.13；git-bug BUG-1387 `f1f7242`、BUG-1391 `68365a2`
created: 2026-12-22
---

# TG 剧集条「内容没撑满，滚动条倒是出来了」复报评审（2026-12-22）

> 用户原话：「设计原则性问题,内容没撑满,滚动条倒是出来了. 这什么奇葩逻辑,改了无数次了!」并附截图。
>
> 截图事实：717×42 剧集条，内容仅 `剧集 S1E1(12) S1E2(11) S1E3(8) S1E4(1) 取消按集` 占左侧一小段；下方灰段 y=33..38 x≈23..332（滚动条 thumb 宽约 310px，仅占整行 43%），右侧大片空白。
>
> 本轮命中 `multi-review.md` T1（宽度问题第四次报障，上一轮 `f42a653b` 修复后用户再次判 NG）+ T3（判据假绿：上一轮判据只断言「内层宽度=可用宽度」，未断言「内容不溢出时不得出滚动条」，漏掉收缩态伪元素虚假溢出）。三视角独立评审。**判据先行证红后才动产品代码。**

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T1 二次 NG 复报 + T3 判据假绿 |
| 用户原话 | 「设计原则性问题,内容没撑满,滚动条倒是出来了. 这什么奇葩逻辑,改了无数次了!」 |
| 截图对象 | TG 命中工作台剧集条（第二行），4 个剧集槽 + 取消按集 |
| 本轮口径 | 从「容器宽度 + 伪元素命中区 + scrollWidth」的真实派生链重评，不从「再调一个 flex 类」补丁出发 |
| 取证基线 | `_diag_scroll_compare.cjs` 真 DOM class 动态对比、`styles.css:27-30/173-193`、`TgFilterPanel.tsx:1764-1765`、`verify_bug1387_tg_panel_capacity.cjs:190-214`、`bin/orig-hub.exe` sha256 |
| 查重结论 | 复报 BUG-1387（`f1f7242`）；本轮追加，不另开号 |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（收缩态 + 伪元素水平 inset = 虚假溢出）

- `.tg-compact-hit::after`（`styles.css:27-30`）为把透明命中区扩到 ≥36px 用 `inset: -8px -3px`，其中水平 `-3px` 让每颗按钮的伪元素向右超出 3px。
- 旧 bin 收缩态（内层无 `flex-1 min-w-0`，`flex-grow:0` shrink-to-fit）：`_diag_scroll_compare.cjs` 真 DOM 实测 `innerW=211, scrollW=213, overflowPx=2`。内容宽 211px < 可用 936px，本不该滚动，但伪元素多出 2px 使 `scrollWidth > clientWidth`，于是 `overflow-x-auto` 渲染出横向滚动条；thumb 宽约等于内容宽（截图 310px），而非整行宽——用户所见「内容没撑满，滚动条倒是出来了」逐字吻合。
- 上一轮 `f42a653b` 已把内层改为 `flex-1 min-w-0`：真 DOM 实测 `innerW=936, scrollW=936, overflowPx=0`，多行余量吸收了伪元素的 3px，**无滚动条**。源码已根治，但桌面 `bin/orig-hub.exe` 仍是 `3e4eae0c...`（未含 `f42a653b`），故用户复现旧行为。

### 2.2 V2 规则 / 契约视角（原则应是「内容不溢出即无滚动条」，判据只守了宽度）

- `feature-tg.md` §9.13 与契约 D5 `episodeBarWidth` 只钉死「内层 clientWidth = 父容器可用宽度」，未钉死「内容宽度 < 容器时 scrollWidth == clientWidth、不得出现滚动条」。
- 上一轮判据同理：只断言 `innerW ≈ epAvailable`，对收缩态 `innerW=211` 必红，但**没有「虚假滚动条」断言**；且 `f42a653b` 未出 bin，交付定义（AGENTS.md §2「以 bin/ 产物更新为准」）未满足，于是「判据绿 + 源码修 + 桌面仍坏」再次发生。

### 2.3 V3 验收判据视角（补「不溢出即无滚动条」断言与牙齿）

- 现有 `verify_bug1387_tg_panel_capacity.cjs` L3 `geo` 量了 `innerW/epAvailable/epOverflowY/epScrollH/epClientH`，缺 `innerScrollW` 与「内容明显未撑满时 scrollWidth == clientWidth」的组合断言。
- 修复判据必须：① 真 DOM 断言「内容右边界 < 容器可用宽 - 8px 时，inner.scrollWidth <= inner.clientWidth（无虚假滚动条）」；② teeth 反向变异（去掉 `flex-1 min-w-0` 回收缩态）必红 + exit 1；③ 保留三行 h-10、无纵向滚动、撑满、排序、统计同源作回归基线。

---

## 3. 根因归一

三视角共识的唯一根因：**桌面 `bin/orig-hub.exe` 仍是旧包 `3e4eae0c...`（上一轮 `f42a653b` 的 `flex-1 min-w-0` 未出 bin），内层处于 `flex-grow:0` 收缩态；`.tg-compact-hit::after` 的水平 `-3px` 透明命中区使 `scrollWidth = clientWidth + 2`，凭空造出横向滚动条，thumb 只覆盖内容宽度、右侧大片留白。** 源码层 `f42a653b` 已根治，缺的是「内容不溢出即无滚动条」的判据牙齿与出 bin 闭环。三行 `h-10`、剧集槽数值序、统计同源、命中区尺寸均未回退。

---

## 4. 整体方案

| 层 | 方案 |
|---|---|
| 源码 | `f42a653b` 已加 `flex-1 min-w-0` 撑满，不动命中区尺寸（BUG-1360 M39 定稿）；本轮无新增产品代码改动 |
| 契约 | `feature-tg.md` §9.13 补「内容不溢出即无滚动条」原则；D5 `episodeBarWidth` 同口径 |
| 判据 | `verify_bug1387_tg_panel_capacity.cjs` L3 加真 DOM 虚假滚动条断言 + teeth 反向必红；先证红再确认 |
| 交付 | 出 bin 让 `f42a653b`（宽度撑满）+ `6b6d648e`（标签返回）生效，`check-delivery PASS` |
| 验证 | 跑 1387/1392/统计判据 + 构建 + 门禁；提交并回填 BUG-1387 / BUG-1391 / CONFIRM |

---

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **R5-A（推荐）** | 保留 `flex-1 min-w-0` 撑满源码，补「内容不溢出即无滚动条」判据牙齿，出 bin 让桌面生效 | 根治原则；不动命中区；判据锁死回退；桌面与源码一致 |
| R5-B | 把 `.tg-compact-hit::after` 水平 inset 从 `-3px` 收到 `0` 消除伪元素溢出 | 违反 BUG-1360 M39「±18px 真实命中区」定稿，命中区缩水，不推荐 |
| R5-C | 只出 bin，不补判据 | 桌面此轮恢复，但「虚假滚动条」无判据守，下次收缩回退仍会漏检，不推荐 |

**推荐 R5-A**：源码已对，缺的是判据牙齿与交付闭环；补断言 + 出 bin 一次收口，不碰已定稿的命中区。

---

## 6. 证据

- 截图：717×42，灰段 y=33..38 x≈23..332（thumb 宽 ~310px，43%），内容 `S1E1(12) S1E2(11) S1E3(8) S1E4(1) 取消按集`。
- `_diag_scroll_compare.cjs` 真 DOM：旧收缩态 `innerW=211 scrollW=213 overflowPx=2`；当前 `flex-1 min-w-0` `innerW=936 scrollW=936 overflowPx=0`；`w-full min-w-0` 同 `overflowPx=0`。
- `::after` `inset: -8px -3px`（`styles.css:27-30`），按钮 `getComputedStyle(::after).width` 比自身宽约 3px。
- bin 现状：`bin/orig-hub.exe` = `3e4eae0c...`（`f42a653b` 之后未出 bin）。
