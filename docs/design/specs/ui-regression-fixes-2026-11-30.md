---
status: decided
topic: ux
module: shell
date: 2026-11-30
decided-by: 用户（2026-11-30 附四张截图复报 BUG-1201 交付后回退：「内容溢出了. 我提出的那些问题一个都没有改啊!」「按钮和内容重叠,影响观看效果,回退复发.」「标题逻辑失效,多个组,每个组包含一个或者多个视频,标题猜测完全无效化.」）
decided-at: 2026-11-30
landed-in: tauri-shell/src/domains/download/AddDownloadDialog.tsx,tauri-shell/src/components/TgPanel.tsx,tauri-shell/src/components/TgFilterPanel.tsx,tauri-shell/src/domains/tg/ingestTitle.ts,tauri-shell/verify/accept_ingest_title_guess.cjs,tauri-shell/verify/verify_add_download_dialog_scroll.cjs,tauri-shell/verify/verify_bug668_filter_row_space.cjs
superseded-by: —
scope: 2026-11-30 M6 三项交付后回退的规格前置：下载弹窗纵向溢出与底栏不可达、收集规则行动作层压标题、多组缓存入库标题猜测失效
enforced-by: 改 AddDownloadDialog / tg-filter-row 动作层 / 批量入库标题候选前先对齐本文件 §3–§5
ref: docs/standards/dialog.md；docs/standards/page-structure-standard.md；docs/standards/ingest-dialog-standard.md；docs/design/specs/feature-download.md；docs/design/specs/feature-preview-frames.md；git-bug BUG-1201；git-bug BUG-668；git-bug BUG-900
---

# 2026-11-30 交付后回退三项修复 · 模块规格（M6）

## 0. 一屏速查

| 用户报障 | 根因落点 | 本轮裁定 |
|---|---|---|
| 「内容溢出了…」截图 1：添加下载弹窗 URL / 文件名 / 保存目录 / 最大连接数 / 多网卡 / 代理 / 自动分类 / 覆盖下载 / CDN 加速全部平铺，底部「取消 / 开始下载」被视口裁断 | `AddDownloadDialog.tsx` 的 `DialogShell shellClassName="w-full max-w-md"` + 子面板 `p-4` 都无 `max-h` / `overflow`，body 与 footer 同级平铺 | 弹窗改三段式：header `shrink-0` / body `min-h-0 flex-1 overflow-y-auto` / footer `shrink-0`，底栏恒定可达 |
| 「按钮和内容重叠,影响观看效果,回退复发.」截图 2：收集规则行标题「老妇人走后，我成了一家之主?」尾部被 ✓ / ✕ 动作层压住 | `TgPanel.tsx` `tg-filter-row-actions` 绝对定位覆盖行右端，但标题容器没有在动作层可见时让位；BUG-668/765 的「徽标让位」只处理了徽标，没有处理标题文字 | 动作层可见（hover / focus-within / 当前项）时，标题内容区预留动作层宽度并继续 `truncate`；常态动作层仍不占位 |
| 「标题逻辑失效,多个组,每个组包含一个或者多个视频,标题猜测完全无效化.」截图 3：组行 `EP23 / EP22 / EP21…` + `2条` + `组内序: EP1`；截图 4：组内视频只剩 `EP5 / EP6` | `TgFilterPanel.tsx::unitTitle` 与 `ingest()` 的 `groupDescs.title` 直接取第一条 caption 首行；纯集号 caption（如 `EP23`）被当成剧名。多组时每组各自拿集号当标题，标题猜测整体失效 | 统一走 `domains/tg/ingestTitle.ts` 纯函数：用既有 `cleanTitle()` 剥集号 / 推广语 / 装饰器；剥空则回落到筛选词 / 显示名；批次标题优先显式筛选词，无筛选词才按多组候选多数投票 |

---

## 1. 依据与边界

- 三项都属于**已交付后的回退**，不是新功能；本文件只固化修复判据，不改 BUG-1201 已定的「生成完成存储」模型。
- 几何基准：`docs/standards/page-structure-standard.md §0` 的 1200×780；弹窗关闭契约仍归 `docs/standards/dialog.md` D1–D3，**遮罩不关闭**不得回退。
- 动作层预算：`page-structure-standard.md §6 P6` 允许行级动作常态不占位、绝对定位；但「不占位」不等于「可以压住标题文字」——可见时必须让内容区让位。
- 标题真源：`cleanTitle()`（`lib/titleClean.ts`）是全仓标题清理唯一实现；本轮不新增第二套正则，不新增后端端点。
- 集号真源仍为 `ingestLanding.ts::buildLandingRows`；本轮只修**标题猜测**，不改集号推断和 `landingRows` 写入链。

---

## 2. 用户裁定与讨论节点

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M6` | 2026-11-30 四张截图 + 三句复报（见头部 `decided-by`） | 三项均为真回退，必须按底层结构修，不接受「已修」口径；BUG-1201 从 `stage:完成` 退回分析/执行 | 本文件；git-bug BUG-1201 复报评论 |
| `M6-1` | 截图 1 +「内容溢出了. 我提出的那些问题一个都没有改啊!」 | 添加下载弹窗必须与缓存入库弹窗同构三段式；底栏按钮在任何长内容 / 小视口下都可达 | §3；`AddDownloadDialog.tsx` |
| `M6-2` | 截图 2 +「按钮和内容重叠,影响观看效果,回退复发.」 | 收集规则行动作层可见时标题必须先让位；BUG-668 的「不占位」不能被曲解成「盖住内容」 | §4；`TgPanel.tsx` + `verify_bug668_filter_row_space.cjs` |
| `M6-3` | 截图 3/4 +「标题逻辑失效,多个组,每个组包含一个或者多个视频,标题猜测完全无效化.」 | 多组入库标题猜测必须以「清理后的公共标题」为候选，纯集号 caption 不得当剧名；显式筛选词优先 | §5；`ingestTitle.ts` + `TgFilterPanel.tsx` |

---

## 3. 添加下载弹窗：三段式几何

### 3.1 原型

```
┌ overlay: fixed inset-0 flex items-center justify-center p-6 ───────┐
│ ┌ panel max-h-[calc(100vh-48px)] flex flex-col overflow-hidden ┐ │
│ │ header shrink-0 px-4 pt-4        标题（右侧留关闭钮 32px）  │ │
│ │ body  min-h-0 flex-1 overflow-y-auto px-4 py-4               │ │
│ │   URL / 文件名 / 保存目录 / 最大连接数 / 多网卡 / 代理 /     │ │
│ │   自动分类 / 覆盖下载 / CDN 加速…                          │ │
│ │ footer shrink-0 border-t px-4 py-3    [取消] [开始下载]     │ │
│ └────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 实现标准

| # | 组件 | testid | 判据 |
|---|---|---|---|
| A1 | 弹窗面板 | `add-download-dialog` | `max-h-[calc(100vh-48px)] w-full max-w-md flex flex-col overflow-hidden` |
| A2 | 唯一滚动体 | `add-download-dialog-body` | `min-h-0 flex-1 overflow-y-auto`；所有表单块都在其内 |
| A3 | 固定底栏 | `add-download-dialog-footer` | `shrink-0`；`add-dialog-start` 位于其中；滚动 body 时 footer 不移动 |
| A4 | 标题 | — | `pr-8` 给 `DialogShell` 的右上 ✕ 让位，不与关闭钮重叠 |
| A5 | 遮罩 | — | 不绑定关闭点击；Esc / ✕ / 「取消」三条路仍可用 |

### 3.3 反向证伪

- 去掉面板 `max-h` / `overflow-hidden` 或把 footer 放回 body ⇒ 长内容夹具下 `add-dialog-start` 底部超出视口，验收 FAIL。
- 把 body 改成 `overflow-visible` ⇒ 滚动高度归零、footer 被裁，验收 FAIL。
- 给遮罩补 `onClick={onClose}` ⇒ `verify_dialog_dismiss.py` FAIL。

---

## 4. 收集规则行：动作层不让标题被压

### 4.1 实现标准

| # | 组件 | testid | 判据 |
|---|---|---|---|
| B1 | 标题文字 | `tg-filter-row-label` | 动作层可见时，`label.right <= actions.left + 2px`（1200×780，容差 ±2px） |
| B2 | 标题内容区 | — | 常态不设右 padding；`active` 或 `group-hover` / `group-focus-within` 时 `pr-[100px]`，仍 `truncate` |
| B3 | 动作层 | `tg-filter-row-actions` | 保持 `absolute right-0` + 原三颗 `icon-sm` 按钮；不得改回常驻占位（BUG-668 C1 必须继续绿） |
| B4 | 徽标 | `tg-filter-new-badge` / `tg-filter-hits-count` / `tg-filter-done-badge` | 动作层可见时继续 `opacity-0`（BUG-765 不回退） |

### 4.2 反向证伪

- 去掉 B2 的让位 padding ⇒ 标签文字矩形与动作层交叠，新断言 C5 FAIL。
- 把动作层改回常驻 ⇒ BUG-668 C1 FAIL。
- 去掉 `group-focus-within` ⇒ BUG-668 C3 FAIL。

---

## 5. 多组入库：标题猜测

### 5.1 纯函数契约

新增 `tauri-shell/src/domains/tg/ingestTitle.ts`（无 React / 无 DOM，可 bundle 单测）：

```ts
guessIngestTitle(raw: string | null | undefined, fallback?: string): string
guessBatchTitle(fallback: string, candidates: readonly string[]): string
```

- `guessIngestTitle` 取首行 → 调 `cleanTitle()`；`result.fellBack || !result.text` 时返回 `fallback`，否则返回清理结果。
- `guessBatchTitle`：`fallback.trim()` 非空直接返回（筛选词是用户显式输入，优先级最高）；否则对候选计数，取出现次数最多的非空标题，平票取首次出现；全空返回 `''`。
- 禁止在组件里另写正则或另算「标题 → 剧名」；禁止用组号 / 消息号当标题。

### 5.2 接线

| 位置 | 改前 | 改后 |
|---|---|---|
| `TgFilterPanel.tsx::unitTitle(u)` | 第一条 caption 首行原样 | `guessIngestTitle(caption / fileName, '')` |
| `TgFilterPanel.tsx::ingest()` 的 `groupDescs[].title` | 第一条 caption 首行原样 | `guessIngestTitle(caption / fileName, fallbackTitle)`，其中 `fallbackTitle = filter.keyword || filter.label` |
| `TgFilterPanel.tsx::ingest()` 的 `defaultTitle` | `filter.keyword || filter.label` | `guessBatchTitle(fallbackTitle, groupDescs.map(g => g.title))` |
| 集号 / `landingRows` | — | 不变；仍由 `buildLandingRows` 单一真源计算 |

### 5.3 反向证伪

- 把 `EP23` 当标题返回 ⇒ `guessIngestTitle('EP23', '老妇人走后')` 断言 FAIL。
- 多组只有集号 caption、无筛选词 ⇒ 不能给 `EP23`；全空时标题输入为空并提示用户填写。
- 显式筛选词存在时，候选里出现频次更高的别标题也**不得**覆盖筛选词。
- 组数变化（1 组 / 多组、每组 1 条 / 多条）不得改变同一 caption 的清理结果。

---

## 6. 验收判据（全部必须可重放）

1. `node tauri-shell/verify/accept_ingest_title_guess.cjs` 全绿；`--teeth` 必须 FAIL + exit 1。
2. `node tauri-shell/verify/verify_bug668_filter_row_space.cjs`（dev 5180 活栈）C1–C5 全绿；把 B2 padding 去掉后 C5 必须 FAIL。
3. `node tauri-shell/verify/verify_add_download_dialog_scroll.cjs`（dev 5180 活栈）在 1200×780 与 1024×680 两档下：`add-dialog-start` 底部在视口内；`elementFromPoint` 命中按钮；滚动 body 后 footer `top` 不变。
4. `npx tsc --noEmit`（`tauri-shell/`）PASS。
5. `python scripts/check_ui_entries.py` 对新增 testid PASS；`python scripts/check-docs.py --changed-only docs/design/specs/ui-regression-fixes-2026-11-30.md` 无本文件 FAIL。
6. 最终交付仍以 `python scripts/check-delivery.py` PASS + 用户双击 `bin/orig-hub.exe` 真机验收为准。

---

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-30 | 用户四图三报，建立 M6 三项规格；规格先于代码 | 用户原话；本文件；git-bug BUG-1201 |
