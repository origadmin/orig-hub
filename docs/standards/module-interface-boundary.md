---
status: active
scope: 全仓 UI/domain 模块 ↔ 接口模块调用边界
date: 2026-11-06
enforced-by: 本文件为模块↔接口调用边界唯一真源；越权判据见 §5
supersedes: 旧 `context-actions.md` §2 把 `files` 标为「媒体库」的 `files≡媒体库` 表述（与当下「文件/媒体完全切割」冲突，待 BUG-842 裁定后更新）
---

# 模块 ↔ 接口模块归属与跨模块调用边界

> 立项（用户 2026-11-06，入 BUG-842）：「文件管理只允许调用文件管理模块的接口，媒体库也一样，
> 仅允许调用自身模块的接口……接口模块有没有定？还有部分共通模块不设限制，但是这是小部分。」
>
> 现状：文件 / 媒体已**完全切割**为独立模块，但「每个 UI 模块只能调哪套接口模块」的归属地图
> 与「跨模块调用禁止」规则从未成文。`api/*.ts` 接口模块**实体有**，调用边界归属**未定**。
> 本文件补此缺口。

## 0. 铁律（前置）

1. **每个 UI/domain 模块只允许调用其归属接口模块。** 调其它模块的接口模块 = 越权，记 BUG。
2. **共通模块例外**（见 §2 末）：`daemon-common` / `cache` / `download(SSE)` 是「小部分不设限制」的共通层，任何模块可调用。
3. **唯一合法例外是跨视图出口**（如 `hooks/useGoLibrary.ts` 去媒体库查看）：那是导航跳转，只交焦点、不取数，不属数据调用越权。

---

## 1. 接口模块清单（实体已存在）

| 接口模块（前端 `tauri-shell/src/api/*.ts`） | 后端服务 / 端点族 | 职责 |
|---|---|---|
| `files` | daemon `/api/files`、`/api/fs/*` | 受管根成品事实枚举、目录浏览 / 受管根管理 |
| `media` | orig-tg `/api/media/*` | 内容(item) / 剧集(series) / 分集(episode) / 标签(tag) / 导出(export) / 整理(organize) / 扫描(scan) |
| `tg` | orig-tg `/api/tg/*` | TG 登录 / 监控 / 缓存任务编排 / 媒体流 |
| `download` | daemon `/api/downloads` + `/api/events`(SSE) | 下载任务唯一列表与实时 |
| `cache` | daemon `/api/cache/*` | 缓存任务控制 / 统计 / 清理（下载与 TG 都经 daemon 代理，BUG-392） |
| `transcode` | binary 型插件（ffmpeg） | 转码任务 |
| `daemon-common` | daemon `/api/config*`、`/api/plugins*`、`/api/events`(SSE) | 配置 / 插件生命周期 / 全局事件（**共通**） |

> 端点级契约的权威细节在 `docs/standards/interfaces.md`（§2 TG / §3 files / §4 cache / §5 media / §6 download / §7 config）。本文件只定义**模块 ↔ 接口归属**，不重复端点。

---

## 2. 模块 ↔ 接口归属地图（UI/domain 模块 → 允许的接口模块）

| UI/domain 模块 | 代表组件 / 视图 | 允许调用的接口模块 |
|---|---|---|
| **文件管理**（文件域） | `FileListView`、文件域动作组 | 仅 `files` |
| **媒体库**（媒体库视图） | `MediaLibraryPanel`、`hooks/useGoLibrary` | 仅 `media` |
| **剧集**（series 域 / 剧集详情） | `SeriesDetail`、`ContextBarSeriesActions` | 仅 `media`（剧集 / 分集 / 标签本就在 `/api/media`） |
| **下载**（download 域） | `DownloadPanel`、下载动作组 | `download` + `cache` + `daemon-common` |
| **TG 监控**（tg 域） | `TgPanel`、TG 动作组 | `tg` + `daemon-common` |
| **设置 / 全局** | `SettingsPanel` | `daemon-common`（配置 / 插件） |

**共通模块（豁免，不设限制，即用户说的「小部分」）：**
- `daemon-common`：配置 / 插件 / 全局事件，任何模块可读写与订阅。
- `cache`：缓存控制经 daemon 单一入口（BUG-392），下载域与 TG 域都调，属共通。
- `download`：活动快照（`/api/downloads` + SSE `/api/events`）全局消费，属共通。

> 判定「越权」的口径：`模块 A 的组件 / domain 里 import 或调用了模块 B 的接口模块`
> （例：文件管理组件里出现 `api/media.ts` 的 `/api/media/export`、`/api/media/tags` 调用 = 越权，见 BUG-842）。

---

## 3. 跨模块调用禁止（铁律展开）

1. 一个 UI/domain 模块**只允许调用其 §2 归属接口模块**；调用其它模块接口模块 = 越权，记 BUG。
2. §2 末行列出的共通模块例外，任何模块可调用。
3. 共通模块的「可被任意模块调用」不延伸到其**私有**端点：例 `tg` 的私有控制面（取消 / 重试缓存任务）仍须经 daemon 代理（`/api/cache/*`、`POST /api/downloads/:id` + body `{action}`），前端不得直连 orig-tg（BUG-392）—— 这与「模块边界」正交，仍归 `interfaces.md` §0/§8。
4. 新增 UI/domain 模块时，必须先在本文件 §2 登记其归属接口模块，再写代码；无人调用的死接口禁止新增（`interfaces.md` §1.5/§1.8）。

---

## 4. 与既有规范的关系

- `module.md` §3 **分层依赖方向**（components→domains→shell、api 被调用）是**纵向**约束；本文件是**横向**模块↔接口归属约束，互为补充，不冲突。
- `interfaces.md` §8 **跨域铁律**是**端点级**约束（单列表端点 / 端口零硬编码 / 错误形状等）；本文件是**模块调用边界**约束。冲突以本文件 + `interfaces.md` 共同为准。
- 旧 `context-actions.md` §2 把 `files`（媒体库）当一个域、将导出 / 标签管理钉死在 `files` 域 —— 那是「`files ≡ 媒体库`」的旧思想，与当下「文件 / 媒体完全切割」冲突，需随切割更新（裁定见 BUG-842）。**更新前以本文件 §2 的切割后归属为准。**

---

## 5. 机器可核

| 判据 | 怎么核 |
|---|---|
| 文件管理组件不调 media 接口 | `grep -rn "api/media\|from '.*api/media'\|media\.export\|media\.tags" tauri-shell/src/components/media/FileListView.tsx tauri-shell/src/shell/ContextBarFilesActions.tsx` 必须为 0 |
| 媒体库组件不调 files 接口（除非目录浏览共通路径） | `grep -rn "api/files\|api/fs" tauri-shell/src/components/MediaLibraryPanel.tsx` 须为 0 或仅 `/api/fs` 受管根只读事实 |
| 共通模块调用合法 | `daemon-common` / `cache` / `download(SSE)` 调用不计入越权 |
| 新增模块已登记归属 | 本文件 §2 含该模块一行 |

---

## 6. 跨视图焦点信号的消费生命周期（BUG-1296 / 1298，2026-12-07）

> 用户裁定：「跳转 → 媒体库 → 剧集详情」是一条完整意图，只到媒体库墙 = 没完成。
> 这条出口被反复关闭、反复复报，根因不在落点分支，而在**消费信号的生命周期**。

`useGoLibrary` → `pendingMediaFocus` → `MediaLibraryPanel` 是**应用级一次性意图**，
不是某个面板实例的局部 state。消费端必须遵守：

1. **禁止在 effect body 里清自己的依赖。** `setPendingMediaFocus(null)` 若与读取
   `pendingMediaFocus` 的 effect 同处一个 body，state 一变即触发 cleanup，
   `alive=false` 会把后续所有异步落点结果丢弃 —— 视图切过去了，详情永远不打开。
   信号只能在异步**结束后**清，且仅当本轮仍是当前消费者。
2. **一次性标记放在模块级**，不放组件 `useRef`。面板会因域切换（下载域 ⇄ 剧集域）
   重新挂载，dev 下 StrictMode 还会双挂载；组件级标记会随实例丢失「已消费」事实。
3. **消费 effect 不返回 cleanup、不做 alive 门控。** 意图一旦发出必须走完；
   实例换了由下游真源补齐。
4. **详情内容由 `view + activeSeriesId` 真源独立加载**，不得只在某一条调用栈里
   `setDetail`。旧实例的设置落不到新实例，mode 回流只设视图与 id。

判据：`verify_bug1296_go_library_landing.cjs`（静态 / 反向牙齿 / 真栈落点）。

### 6.1 同构推广：`pendingTgFocus`（BUG-1298）

上述四条对**所有** `store` 承载的跨视图一次性焦点信号一视同仁。仓库里第二处是
`pendingTgFocus`（"在 TG 中查看" ⇒ `TgPanel`），旧实现踩的是同一坑：

- effect body 里 `setPendingTgFocus(null)`（该值正是自身依赖）；
- `channels` / `monitoredSet` 也在依赖里 —— 首次跳转要先 `addTgMonitoredChannel` +
  `refreshMonitored`，这次异步**必然**改动 `monitoredSet` ⇒ 依赖 churn 触发 cleanup ⇒
  `cancelled=true` ⇒ `if (cancelled) return` 把"选中频道 + 定位消息"丢弃。

修法与四条契约一致：模块级 token（按 `chatId:messageId` 键一次性消费）、
effect 不返回 cleanup、信号只在异步结束后由本轮清、`channels` 未加载时不占 token
（等依赖到位重跑）。判据：`verify_bug1298_tg_focus_landing.cjs`（静态 / 反向牙齿）。

**防复发扫描口径**：新增任何 `pending*Focus` / 跨视图信号时，必须逐条对照 §6 四条；
验收判据必须含"恢复旧实现必红"的反向牙齿，而不是只断言新代码长什么样。

---

## 关联

- BUG-842（文件管理挂载媒体库动作 · 模块↔接口边界缺失）
- BUG-1296（跨视图焦点被 effect cleanup 撤销 ⇒ 只到墙不到详情）
- BUG-044 / 048 / 049 / 116（图片不入剧集，接口归属同一切割逻辑）
- `docs/standards/module.md` §3、`docs/standards/interfaces.md` §8、`docs/standards/context-actions.md` §2
