---
status: decided
topic: ux
module: shell
date: 2026-11-18
decided-by: 用户（2026-11-18「BUG-1050按照你推荐的…页面内错误不是全部…弹窗的全部右下角，改为上下模式…播放时不应该有错误弹窗」）
decided-at: 2026-11-18
landed-in: tauri-shell/src/store/useStore.ts、tauri-shell/src/shell/MainLayout.tsx、tauri-shell/src/shell/NotificationCenter.tsx、tauri-shell/src/store/notifications.ts、tauri-shell/src/components/media/VideoPlayer.tsx、tauri-shell/src/i18n/locales/{zh-CN,en-US}.json
superseded-by: —
scope: BUG-1050 错误/通知反馈分层收敛；只改浮层通道与播放期静默，不推翻页面内 TaskError 就地原语（BUG-971）
enforced-by: 改任何 toast / notification / 播放期错误提示前先对齐本文件 §6 / §8
ref: docs/standards/design-doc-standard.md §4；docs/standards/ui-regions.md §1 / §3；docs/standards/ui-entries.md；git-bug BUG-1050（4c007f8）/ BUG-971 / BUG-942 / BUG-953 / BUG-384 / BUG-1261
---

# 错误与通知反馈（功能设计书）

## 0. 一屏速查（我要查 X → 去哪）

| 我要查 | 看这里 |
|---|---|
| 为什么有三种提示、哪些保留 | §1 边界 + §8 状态定义 |
| 右下角卡片为什么是上下布局 / 点不清理 | §5 展示说明 + §6.3 `NotificationCenter` |
| 顶部 toast 为什么消失、旧调用去哪了 | §6.2 `useStore` 兼容转发 |
| 播放时为什么不再弹错误 | §6.4 播放期静默 + §8 E4 |
| 怎么验没回退（顶部 toast / ttl 自动清 / 假绿） | §9 验收判据 + `tauri-shell/verify/verify_bug1050_error_feedback.cjs --teeth` |

## 1. 功能定位与边界

- **做什么**：把「弹窗/浮层类」反馈统一到右下角通知中心；统一卡片形态与生命周期；让播放会话内不出现错误弹窗。
- **明确不做**：
  - 不把页面内 `TaskError` 改成浮层。用户原话「页面内错误不是全部」= 页面内就地错误是**另一层**，保留（BUG-971 门禁保护）。
  - 不改 `describeUiError` / `describeCacheTaskError` 脱敏摘要（BUG-971/974）。
  - 不改业务逻辑范围，不新增播放入口。

## 2. 入口与导航

| 入口 | 位置 | 去向 |
|---|---|---|
| 铃铛 `notification-bell` | 状态栏右下角 | 展开通知查看列表（既有） |
| `setError` / `setToast` | 全局 store 兼容入口 | 转发到右下角通知中心；错误态受 E4 约束 |
| 播放器内联遮罩 | 播放器主体 | 真解码失败仍就地显示，不升级为浮层 |

## 3. 用户流程

1. 用户点按钮失败 → `setError` → 右下角错误卡片（上下布局、点击不清理、点「清除」才删）。
2. 用户操作成功/提示 → `setToast` → 右下角信息卡片（同形态；非错误可保留 ttl）。
3. 用户播放视频 → 探测/降级/计时结论不写全局错误通道；真解码失败留在播放器内联遮罩。
4. 用户点右下角卡片本体 → 不删除；只有点卡片上的「清除」或铃铛列表里的消除按钮才删。

## 4. 动作与按钮清单

| 入口 | 受体 | 状态 | 行为 |
|---|---|---|---|
| `notification-toast-clear` | 这一条通知卡片 | 常驻（每条卡片一个） | 文案「清除」；只删本条，不因点卡片本体触发 |
| `notification-clear` | 整份通知列表 | 铃铛展开时 | 清空全部（既有） |
| 卡片内复制诊断 | 这一条通知 | 错误/信息卡片 | 保留 BUG-384「可复制诊断串」能力，随卡片上下布局重排 |

## 5. 展示说明

- 右下角卡片统一为**上下布局**：第一行 = 类型圆点 + `message`；第二行起 = `detail`（若有）、动作按钮、「清除」按钮。外层仍 `fixed bottom-9 right-3`，不改布局流（BUG-953 锚点保持）。
- 错误卡片：**不吃 ttl**，不因点击消失、不因超时消失；只有「清除」/列表消除才删。
- 非错误卡片可保留历史 ttl 语义，但同样不因点卡片本体消失。
- 页面内 `TaskError` 保持就地渲染，不属于本章浮层。

## 6. 组件排布与前端逻辑（单一真源）

### 6.1 通道真源

- `store.notifications` 是浮层反馈唯一真源；右下角卡片与铃铛列表都从它派生。
- 所有旧 `toast` 写入口统一转发，不再有第二套可见浮层。

### 6.2 `useStore.ts` 兼容转发

- `setError(e)`：写 `error` 诊断字段；当**没有播放会话**时，推一条 `kind:'error'` 通知；有 `viewer` 时按 E4 抑制全局错误浮层。
- `setToast(msg)`：推 `kind:'info'` 通知（信息/成功不染成错误样式）。
- 相同文案用稳定 id 原地替换，避免轮询/重复请求堆出一串同款错误卡片。
- store 内部原 `set({ toast: ... })` 全部改走 `pushNotification`，`toast` 字段只保留给调试抽屉读取，不再渲染成浮层。

### 6.3 `NotificationCenter.tsx`

- `ToastCard` 内部改上下布局；「清除」按钮 `min-h-9`（≥36px）。
- 错误通知跳过 ttl 计时；卡片本体不挂 dismiss。
- 保留 BUG-384 时间 + 复制诊断串，放到卡片下部动作区。

### 6.4 `VideoPlayer.tsx` 播放期静默

- 解码探测的 `strained` / `budget-exhausted` / `awaiting-bytes` / `metadata-pending` 等计时或能力结论，不得写全局错误通知。
- `player-decode-error-hint` 只在**非播放中**显示；播放中不再有底部异常提示浮字（E4）。
- 致命遮罩 `player-decode-error` / `player-decode-error-halted` 保留：它们是播放器就地诊断，且只在真失败时出现。

## 7. 展示内容与字段

| 字段 | 来源 | 展示 |
|---|---|---|
| `message` | `AppNotification.message` | 卡片第一行，必显 |
| `detail` | `AppNotification.detail` | 卡片第二行，有则显 |
| `kind` | `AppNotification.kind` | 决定边框/圆点；`error` 额外决定「不吃 ttl」 |
| `createdAt` | `AppNotification.createdAt` | `HH:MM:SS`，供 BUG-384 跟踪 |

i18n 新增 `notifications.dismiss`；复制诊断复用 `global.copyDiag` / `global.copied`，双语齐备。

## 8. 状态定义（E1–E4 硬判据）

| 代号 | 结论 | 判据 |
|---|---|---|
| **E1** | 右下角形态 = 浮层错误唯一标准 | 顶部 `global-toast` 渲染块不存在 |
| **E2** | 右下角卡片上下布局 | 圆点+消息与清除按钮不在同一行 |
| **E3** | 点击不清理，点「清除」才删；错误不吃 ttl | 卡片本体无 dismiss；`kind==='error'` 时无自动移出计时 |
| **E4** | 播放会话内无错误弹窗 | `viewer` 存在时 `setError` 不推通知；播放中无 `player-decode-error-hint` |

## 9. 接口请求

无新增端点。仅前端 store 内部通道变更；`/api/*` 契约不变。

## 10. 刷新频率

- 通知栈由 store 订阅驱动，无轮询。
- `decodeHealth` 仍 500ms 采样、带迟滞；本改动只约束其**呈现出口**，不改探测频率（避免影响性能诊断）。

## 11. 后端逻辑

不适用（无后端写操作）。

## 12. 原型与视觉稿

- 旧：顶部红条 `global-toast` + 右下角左右布局卡片 + 页面内 `TaskError`。
- 新：页面内 `TaskError`（就地）+ 右下角上下布局卡片（唯一浮层）；顶部红条整块删除。

## 13. 验收判据（反向证伪必须 FAIL + exit 1）

1. 常态脚本 `node tauri-shell/verify/verify_bug1050_error_feedback.cjs` 全绿。
2. `--teeth` 变异：①恢复顶部 toast 渲染；②错误卡片恢复左右布局；③恢复错误 ttl 自动清；④去掉 `viewer` 抑制；⑤恢复播放中 hint —— 每组必须判红。
3. 回归：`npx tsc --noEmit`、`check-i18n-keys.py`、`check_ui_entries.py`、`check-docs.py --changed-only`、播放器既有门禁（`verify_bug996_loop.cjs` / `verify_error_no_raw_leak.cjs`）不回退。
4. 用户 dev/bin 真机验收：操作失败只在右下角出现；播放期间不再反复弹错误；点卡片不消失、点「清除」才消失。

## 14. 已知缺口与冲突

| 项 | 状态 |
|---|---|
| BUG-971 页面内错误必须走 `TaskError` | 保留，本规格不碰 |
| BUG-942 通知中心统一 | 继承，右下角仍为唯一浮层宿主 |
| BUG-1261 缺口通知乱跳（2026-12-03 用户裁定） | 字节缺失（`series-cache-missing`）与组清单真缺口（`series-gap`）分属两条通知，禁止同一 id 在两种口径间换文案；`pushNotification` 对同 id 同语义保持原 `createdAt`，不重置 TTL、不重推动画。数字只取各自真源，manifest 异步到位不得把另一条通知替换掉 |
| BUG-1276 组缺口不是告警（2026-12-04 用户第四轮 NG，收窄 BUG-1261） | **通知只有一条**：`series-cache-missing`（分集无字节 = 真·不可播）。组清单 `gap`（未编入 − 挂图）语义是「组内还有几条内容没归位」，不是「这部剧缺几集」，**禁止**再以 `series-gap` 通知或「缺 N 条」文案呈现；改为详情页内联信息行 `series-gap-inline`（中性配色、不阻断流程、不与通知抢位），动作仍是 `series-gap-inline` 内的「补缓存缺失」。判据：`verify_bug1261_notification_jitter.cjs`（S2 装回通知必红） |
| BUG-953 toast 锚点 `bottom-9` | 保持 |
| BUG-384 错误可跟踪（时间戳+复制） | 迁到右下角卡片，不丢 |
| 沙箱不能跑 WebView2 GUI | 真机终验交用户双击 bin |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M10` | 旧结论：仅 E1/E2/E3 已定，另两种提示待拍板 → 新结论：采纳 A 分层收敛，并追加 E4 播放期静默 → 为什么：用户明确选推荐方案并追加实机现象 | git-bug BUG-1050「方案确认（2026-11-18 用户拍板）」；本文件 §6 / §8 | 「BUG-1050按照你推荐的. 同意你说的,页面内错误不是全部. 但是弹窗的全部右下角,改为上下模式. 还有播放时不应该有错误弹窗,当前播放时一直弹错误弹窗.」 |
