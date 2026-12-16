# 刷新按钮契约（BUG-1175，2026-11-25 用户裁定「设计先行」）

> 状态：设计定稿。本文件是刷新按钮「作用 / 反馈 / 禁用」的唯一真源，实现与验收都以此为准。
> 用户原话：「刷新按钮形同虚设，各个模块刷新按钮常驻，功能为 0，点击没有任何模块有效。
> 按钮作用是什么？设计、规范、规则在哪里？」

## 一、三要素不变量（每个刷新按钮都必须同时满足）

1. **作用域明确（做什么）**：每颗按钮必须在下方清单登记它刷新的端点与失效的缓存键。
   禁止「叫刷新但不发请求/不清缓存」的常驻按钮。
2. **成功可见反馈（做完了）**：点击成功后必须产生用户可见反馈——右下角 toast
   `已刷新 · <作用域>`（`common.refreshed` + 作用域名）。禁止「请求发了但界面零变化」。
   等值短路（数据未变不 setState）时仍出反馈，让用户知道按钮生效了。
3. **禁用可见原因（为何点不动）**：按钮被禁用时 `title` 必须给出原因（如「刷新中」、
   「TG 未连接」），禁止无解释的灰按钮。

## 二、反馈唯一真源

`tauri-shell/src/lib/refreshFeedback.ts` 的 `refreshWithFeedback(scope, task)`：
- 先 `await task()`（真实刷新动作），成功后 `pushNotification({kind:'success', message:t('common.refreshed')+" · "+scope, ttl})`；
- 失败**原样抛出**（错误由各域既有错误通道呈现，helper 不吞、不重复造错误内容，遵守 BUG-975）；
- 所有刷新按钮统一经它接入，禁止各自拼 toast。

## 三、按钮清单（作用域真源）

| 按钮 | 文件 | 作用域（刷什么 / 失效什么） | 反馈 |
|---|---|---|---|
| 全局刷新 `global-refresh` | `shell/MainLayout.tsx` | downloads + TG 态 + 入库快照 + **媒体库全部缓存**（`invalidateCache()` + `notifyMediaChanged()`）+ **订阅频道列表重扫**（`bumpTgDialogsRefreshRev()` → `TgPanel` 的 `fetchDialogs(true)`，BUG-1364 / M37） | toast 已刷新 |
| 缓存刷新 `cache-refresh` | `components/CacheManagerDialog.tsx` | `listAllCacheTasks()` 重取 | toast 已刷新 |
| ffmpeg 检查刷新 | `domains/plugins/TranscodePanel.tsx` | `fetchTgTools()` 重取 | toast 已刷新 |
| 转码刷新 `transcode-refresh` | `domains/plugins/TranscodePanel.tsx` | `runPollLaneNow('transcode-jobs')` + queue cfg | toast 已刷新 |
| 分享事件刷新 `share-refresh-events` | `domains/share/SharePanel.tsx` | `getShareAccessEvents()` 重取（仅启用态） | toast 已刷新 |
| 诊断刷新 | `shell/StatusBarDebug.tsx` | `fetchDownloads('all')` + `health()` | toast 已刷新 |
| 账号诊断刷新 | `components/AccountsPanel.tsx` | `tgDiag()` + `tgLogs()` | toast 已刷新 |

> BUG-1364 / M37：原「重新扫描订阅」独立按钮（`components/TgPanel.tsx`）已删，其 `fetchDialogs(true)` 能力并入全局刷新（见上表第一行）。订阅列表重扫不再是独立手动入口，避免与全局刷新重复；「收藏」入口占据该按钮位，属导航不属刷新。

## 四、判据（验收）

1. 静态门：每颗按钮的 onClick 都经 `refreshWithFeedback`；全局刷新含 `invalidateCache()` + `notifyMediaChanged()`。
2. 真机门：点击按钮 → 对应端点被真实 GET + toast「已刷新 · <作用域>」出现；媒体库域点全局刷新触发详情重取。
3. 反向突变：摘掉反馈或全局失效链，静态门与真机门必须判红。
