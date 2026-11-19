---
status: decided
topic: tg
module: shell
date: 2026-11-20
decided-by: 用户（2026-11-20「加载资料库与配置… 过去不去了,卡了好几分钟. 错误: 来源服务未连接（TG）：库内内容照常可播可管理，仅「重新缓存」暂不可用。」）
decided-at: 2026-11-20
landed-in: tauri-shell/src/store/useStore.ts、tauri-shell/src/api/tg.ts、tauri-shell/verify/verify_bug1096_boot_gate_tg_timeout.cjs
superseded-by: —
scope: BootGate 放行边界与 TG 链路超时的裁定；不改动 daemon 进程所有权、不改插件代理与媒体库来源语义。
enforced-by: 启动闸门不得等待 TG 会话态；/api/tg/session 必须有界超时；来源离线提示只影响「重新缓存」。
ref: BUG-1096（git-bug shortId 486919c）；docs/design/architecture/frontend-perf-modularization-2026-10-30.md §3.5/§3.6；docs/design/architecture/media-service-deployment-decision-2026-09-28.md F7
---

# 启动闸门不被 TG 会话阻塞 · 裁定（BUG-1096）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 用户报启动卡在「加载资料库与配置…」数分钟，并伴随 TG 来源离线提示。裁定为两条独立链路：闸门被非关键 TG 会话请求阻塞是真缺陷；来源离线提示只影响「重新缓存」，不得背启动卡住的锅 | 本档 §1 / §2 / §3 | 「加载资料库与配置… 过去不去了,卡了好几分钟. 错误: 来源服务未连接（TG）：库内内容照常可播可管理，仅「重新缓存」暂不可用。」 |
| `M2` | 根因落在 `useStore.init()` 的 `await refreshTgState()`：它在 TG `enabled && running` 时打 `/api/tg/session`，而该请求无超时。`BootGate` 又在闸门里 `await init()`，于是「服务层说在跑、会话接口不回」即可长时间钉住首屏 | 本档 §1；`useStore.ts` / `tg.ts` | 本轮代码路径取证 + release 栈 probe（19787 session 200 / 3.9ms，19788 不可达） |
| `M3` | 修复选 A+B：启动期 TG 状态改由既有有界退避 `probeTg()` 接管（不作为放行前置）；同时给 `getTgSession()` 真请求加 5s 超时。来源存活探测继续按 `/api/tg/diag.available` 判，不用进程存活冒充可用 | 本档 §2 / §3；verifier S1–S6 | 既有设计 §3.6 要求 TG 链路态与启动解耦、走轻量端点 |

## 1. 触发与根因

### D1. 启动期 TG 链路不得绑架启动闸门

请求：APP 启动必须在 daemon 就绪 + 资料库/配置加载完成后放行，TG 会话是否拿到不得成为前置条件；来源离线提示只能禁用「重新缓存」。

设计锚点：`docs/design/architecture/frontend-perf-modularization-2026-10-30.md` §3.5/§3.6（TG 服务态与 config 解耦；链路态走轻量端点），`docs/design/architecture/media-service-deployment-decision-2026-09-28.md` F7（`media.sourceOfflineHint` 只影响重缓存）。

选项：
**A. 采纳**：`init()` 只做 daemon 就绪后的关键加载（downloads/config/accounts），TG 状态交给 `probeTg()` 的有界退避；同时给 `/api/tg/session` 加有界超时，超时按 TG 网络原因分类留痕。

**B. 不采纳**：保留 `await refreshTgState()`，只把它的失败加 `.catch()`。缺点：catch 不能打断 hang，闸门仍会卡住，是把「无界等待」伪装成「已处理」。

**C. 不做**：让 `MediaLibraryPanel` 的来源离线提示去承担启动进度。缺点：那是「重新缓存」的局部语义，拿它解释首屏卡住会掩盖真正的闸门阻塞。

## 2. 修复后行为

1. `BootGate` 的放行条件不变：daemon 就绪 → 校准端口 → `init()` → ready。
2. `useStore.init()` 里删掉 `await get().refreshTgState()`，保留 `get().probeTg()`；后者立即探一次，未就绪按既有 5×1.5s 退避，不向闸门返回 promise。
3. `getTgSession()` 每次真实请求用 `AbortController` 设 5s 上限，超时映射为既有 `tg.reasonNetwork`，原文只进日志；在途去重仍有效，成功/失败/超时都释放。
4. 媒体库来源探活仍用 `/api/tg/diag.available`，失败只在通知中心给「重新缓存暂不可用」的非致命提示，不阻塞资料库浏览。

## 3. 判据（可反向证伪）

- S1：`init()` 不再 `await refreshTgState()`，且有 `probeTg()`。
- S2：`getTgSession()` 有超时常量、`AbortController`、`signal` 透传、`clearTimeout`。
- S3：超时经 `tgFailureMessage` 走既有分类，不新增裸英文错误文案。
- S4：BootGate 仍以 `await init()` 为闸，但没有直接引用 TG 状态刷新。
- S5：来源探活判 `available`，来源离线提示仍是通知中心非致命项。
- 反向证伪：把 S1/S2/S3 任一装回旧实现，verifier 必须 FAIL + exit 1。

## 4. 不做

- 不改 daemon 的插件进程所有权与端口分配；
- 不把 TG 会话探测改到 daemon 新路由（轻量端点迁移是 BUG-598 Phase 2，另案）；
- 不改 `media.sourceOfflineHint` 的文案语义与「重新缓存」局部影响面；
- 不为插件代理引入任何固定第四渠道（插件代理注册支持既有裁定已定案）。
