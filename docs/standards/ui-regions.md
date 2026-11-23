---
status: active
scope: tauri-shell 全局界面区域专有名词（报障/验收/文档统一用语）
date: 2026-10-29
enforced-by: 本文件为界面区域命名唯一真源；页面内信息层级见 page-structure-standard.md（四件套）
---

# 界面区域术语标准（区域命名真源）

> 立项（用户 2026-10-29）：「经常错误认识位置，现在针对这些位置定义专有名词，入档。」
> 用户原命名：最顶部=顶栏、左边红框=导航栏(Navi)、右边=标题栏/次栏/详情栏、底部=状态栏、
> 左下设置=底栏、标题上的按钮=标题按钮。本文件裁定保留/纠正，并补齐遗漏区域。

## 1. 术语总表（canonical 名称 = 表内第一列）

| 术语 | EN / 代码标识 | 用户原叫法 | 代码真源 | 说明 |
|---|---|---|---|---|
| **顶栏** | TitleBar | 顶栏 ✅ | `shell/TitleBar.tsx` | 窗口壳：应用名 + 最小化/最大化/关闭。**禁称「标题栏」**（该词留给内容区） |
| **导航栏** | Navi / Sidebar | 导航栏、Navi ✅ | `shell/Sidebar.tsx` | 左侧竖条，别名**侧栏**；内含品牌区、三个导航组、设置项 |
| ├ 品牌区 | Brand | （补） | `Sidebar.tsx` 顶部 | 「Orig Hub」+ 菜单按钮 |
| ├ 主导航组 | PrimaryNav | （补） | `Sidebar.tsx` | 文件管理/剧集/视频/音乐/图片/文档/压缩/其他 |
| ├ 下载组 | DownloadNav | （补） | `Sidebar.tsx` | 全部下载/下载中/已暂停/已完成（计数徽标同源三处：BUG-300） |
| ├ 采集组 | IngestNav | （补） | `Sidebar.tsx` | 采集中（Telegram）/外部（共享） |
| └ **设置项** | SettingsEntry | ~~底栏→纠正~~ | `Sidebar.tsx` 尾项 | 左下「⚙ 设置」入口，**归属导航栏**（见 §2 裁定②） |
| **标题栏** | ContextBar | 标题栏 ✅ | `shell/ContextBar.tsx`（testid `context-bar-header`） | 内容区页级头部：页面标题（如「Telegram」）+ 全局搜索框 + 标题按钮。对齐 page-structure-standard「标题区」四件套 |
| ├ 全局搜索框 | GlobalSearch | （补） | `shell/TgGlobalSearch.tsx` / `FilesGlobalSearch.tsx` | 标题栏中部，「搜索全部在线资源…」；跨域聚合搜索 |
| └ **标题按钮** | ContextBarActions | 标题按钮 ✅ | `shell/ContextBarActions*.tsx` | 标题栏右侧动作按钮（监控频源/刷新等），对齐「主按钮」位（page-primary-action） |
| **次栏** | SecondaryColumn | 次栏 ✅ | `components/TgPanel.tsx` 左列 | 选择列：收集规则/订阅分组；内含次栏搜索、次栏操作（+/×/重新扫描订阅） |
| **详情栏** | DetailPane | 详情栏 ✅ | `components/TgPanel.tsx` 右列 | 内容列：详情标题（MyTop (29)）、详情搜索框、详情行（头像/标题/@handle/行开关） |
| **状态栏** | StatusBar | 状态栏 ✅ | `MainLayout.tsx` 底条 | 全局底条，**别名「底栏」（代码既有用法，MainLayout.tsx:504）**；两段构成见 §3 |
| **通知中心** | NotificationCenter | 右下角弹出、右下角通知 | `shell/NotificationCenter.tsx` | 浮层类反馈（错误/信息/成功/警告）的唯一标准宿主；铃铛在状态栏右下角，卡片与查看列表为 `fixed` 覆盖层，不进布局流（BUG-942 / BUG-1050） |

## 2. 撞名裁定（不可违反）

1. **顶栏 ≠ 标题栏**：顶栏 = 窗口壳（TitleBar，系统级）；标题栏 = 内容区页级头部（ContextBar，
   页面级）。报障时二者混称即无法定位——「标题栏的按钮」永远指标题按钮，「顶栏」永远指窗口壳。
2. **「底栏」已被代码占用 = 状态栏的别名**（`MainLayout.tsx:503-504` 注释原文：「底栏」=
   本全局状态栏）。用户原叫法「底栏 = 设置入口」与此撞名 ⇒ **纠正：左下设置入口一律称
   「设置项」**，归属导航栏尾项；「底栏」只允许作为状态栏别名出现。
3. **标题栏对齐既有标准**：page-structure-standard.md 的「标题区/四件套」（page-title /
   page-primary-action / page-secondary-info / page-filter）描述的是标题栏内部的信息层级；
   本文件描述的是区域本体。两文互补不冲突：报位置用本文术语，报层级用四件套 testid。

## 3. 遗漏补充（同类型称呼）

- **状态栏两段**：左 = 统计段（`main.status` 模板：下载中/已暂停/已完成/失败 + `<LibraryReadout/>`
  库占用读数）；右 = 信号段（`<TgCacheEntry/>` 入库流水线 + `<StatusBarDebug/>` 调试/接口 +
  连接指示点——连接点唯一渲染点在右下角，BUG-169 终裁）。
- **搜索框必须带作用域前缀**：全局搜索框（标题栏中，跨域）/ 次栏搜索 / 详情搜索框——
  **禁裸称「搜索框」**，三个作用域并存时裸称无法定位。
- **「次级工具栏」≠「次栏」**（2026-11-23 裁定）：次级工具栏 = 主内容区顶部的页面动作行
  （`*-actions-row` / `PageTemplate.toolbar`），受 `toolbar-content-standard.md` 管；
  次栏 = 本表 §1 的 SecondaryColumn（TgPanel 左列选择区）。两者都带「次」字但完全不同物，
  把动作行叫成「次栏」即错误定位。
- **浮层类通用术语**：对话框（Dialog，几何验收见 dialog-gate.mjs / BUG-321）、抽屉（Drawer）、
  吐司（Toast，报错统一形状 `{error}` wrap）。报障浮层用这三个词，不用「弹窗/弹框/提示」混称。
- **浮层反馈唯一宿主（BUG-1050）**：所有吐司类反馈都在**通知中心**渲染，卡片一律上下布局；
  错误卡片点击不清理、点「清除」才删、不吃 ttl；顶部不再有第二套错误浮层。页面内错误
  `TaskError` 是就地原语（BUG-971），不算浮层。
- **滚动归属**：次栏与详情栏各自独立滚动；顶栏/标题栏/状态栏/导航栏固定不滚。

## 4. 位置描述铁律（BUG-321 教训）

- 一切「贴边/贴顶/贴左」的位置断言与报障描述，一律 **viewport 相对**
  （`getBoundingClientRect()` 对齐 `window.innerWidth/Height`），禁止父容器相对——
  BUG-321 v1 用「相对 main left=0」自证已修、实际封面距 viewport 左缘仍有 240px。
- 报位置格式：「<区域术语> 内的 <元素>，相对 <viewport|所在区域> 偏移 <N>px」。
  区域术语必须出自 §1 总表。

## 5. 使用纪律

- 报障/验收/文档/commit 一律使用 §1 canonical 中文名；首次出现可括注 EN 标识，之后只用中文名。
- 新增区域（新面板/新浮层）必须先在 §1 总表登记术语 + 代码真源，再写代码——与接口标准
  「先入文档再实现」同律（interfaces.md）。
