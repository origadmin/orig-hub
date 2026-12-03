---
status: decided
topic: governance
module: engine+shell
date: 2026-12-03
decided-by: 用户
decided-at: 2026-12-03
landed-in: 已建档（BUG-1252），未实施；不在 BUG-1251 ①②③ 范围
superseded-by: —
scope: daemon HTTP 契约中「配置」与「运行态/探测态」的职责边界
enforced-by: /api/config 只回答「当前配置是什么」；plugins[] 保留且只含配置/安装事实，运行态与探测态移入独立只读端点，禁止用二手状态字段冒充实时状态
ref: `download-engine/crates/orig-daemon/src/routes.rs:1615-1723`（get_config）、`:2095-2232`（二进制探测缓存）；`tauri-shell/src/types.ts:213`、`src/store/useStore.ts:417`、`src/api/daemon.ts:460`；BUG-1246 / BUG-358 / BUG-626 / BUG-985
---

# 配置端点与状态端点职责分离（2026-12-03 用户裁定）

> 触发（用户原话）：「有严重问题. /api/config负责配置,不管状态. 这是设计没设计好吧?」
> 收窄（用户原话）：「plugins[]没问题,但是这里应该只保留配置部分,配置存在就是存在,运行冗余.」
>
> 这条裁定的对象是**契约职责**，不是某个字段算错；`plugins[]` 本身不是问题。本文只定判据与落点，不改代码。

## 一、结论

是设计缺陷，且是**数据唯一性**在 HTTP 契约层的破口：`/api/config` 名义是配置读取端点，
实际同时承载了插件运行态、注册表错误、凭证来源、实际监听端口和二进制工具探测结果。
调用方因此把「配置」当成状态真源，二手字段一旦与真实进程脱节就会说假话（BUG-1246 是已报实例）。

裁定（两句话合并）：

1. **`plugins[]` 保留** —— 它是插件配置的清单契约（BUG-358 插件化成果），不得删、不得回退成 `tg_enabled` 写死键；
2. **`plugins[]` 里只留配置部分** —— 配置存在就是存在（注册表/清单里装了、启用了、装的是哪个版本），
   运行部分（`running` / `port` / `lastError` / `health` / `probeError`）是冗余，移出配置端点。

状态另设只读端点，配置端点不得因探测运行态而变慢或失败。

## 二、事实取证

### 2.1 `plugins[]` 字段二分（用户收窄后的核心）

| 分组 | 字段 | 代码落点 | 处置 |
|---|---|---|---|
| **配置 / 安装事实（保留）** | `id` / `label` / `kind` / `provides` / `enabled` / `proxySupport` / `registry` / `installed` / `ui` / `hasService`；binary 型另有 `source` / `version` / `path` | `plugins_snapshot()` `routes.rs:2266-2273`、`:2323-2340`；二进制事实 `:2277-2281` | **留在 `/api/config`**。「配置存在就是存在」：来源是注册表/清单与已安装产物，不从进程状态推导 |
| **运行 / 探测态（移出）** | `running` / `port` / `lastError` / `health`（含 `linkDown`/`downStreak`/`restarts`/`lastRestartAt`/`reason`）/ `probeError` | `routes.rs:2291-2315`（内置 TG）、`:2343-2359`（注册表 service 插件）、`:2286-2288`（ffmpeg/ytdlp 探测失败） | 移到状态端点；前端 `types.ts:213` / `useStore.ts:417` 的原「唯一真源」指向随之改写 |

注意 `enabled` 对 binary 型当前由 `binaries.get(id).installed` 派生（`routes.rs:2260-2262`）——
这是「装了就是启用」，属于**存在事实**，保留；但它的取值来源必须在实施时从「跑子进程探测」改为「读安装记录」，否则 C3 仍红。

### 2.2 端点级其它混装

| 字段 | 代码落点 | 性质 | 处置 |
|---|---|---|---|
| `registryError` | `routes.rs:1713`，`plugins_registry_error()` `:2240` | **读取失败态** | 移到状态端点 |
| `tgCredentialSource.updatedAt` | `routes.rs:1711` | 更新时间戳（状态） | 移到状态端点；`source` + 掩码保留（配置来源，BUG-1095） |
| `port` | `routes.rs:1677` | 运行时实际监听端口 | 移到状态端点；端点文件仍保留作为壳的发现机制 |
| `download_dir` / `classify_rules` / `proxy` / `cors_origins` / `max_connections` | `routes.rs:1678-1704` | 配置 | 留在 `/api/config`，合理 |

历史成因（不是甩锅，是定位改动落点）：

- BUG-358 把 `tg_enabled`/`tg_running`/`tg_port` 收进通用 `plugins[]`，**消除了写死的插件名**，但没有把状态从配置端点挪走；
- BUG-626 用 stale-while-revalidate 把二进制探测挡在 TTL 之外，稳态不再阻塞，**首次仍在请求路径上**；
- BUG-614 / BUG-616 又把 `/api/config` 立为「排除僵尸实例」的健康判据，于是探活也必须等状态探测。

这就是本次 dev 栈「`/health` 200 但 `/api/config` 1.5s 超时 ⇒ 20s 未健康」的直接链条：
不是端口没起来，是**配置端点在替状态端点干活**。

## 三、判据（C1–C5）

- **C1**：`/api/config` 的 `plugins[]` **仍然存在**且逐项含 §2.1 的配置白名单字段；响应中不再出现
  `running` / `port` / `lastError` / `health` / `probeError` / `registryError` / 凭证 `updatedAt`。
  允许出现的派生配置值（`library_root` / `effective_download_root` / `manual_download_root`）继续保留，它们由配置单值算出，不是状态。
- **C2**：存在独立只读端点（建议 `GET /api/status`，插件粒度可 `GET /api/plugins/:id/status`）承载
  `running/port/lastError/health/probeError`、`registryError`、凭证 `updatedAt`、实际监听端口；前端服务层状态改从该端点读。
- **C3**：`/api/config` 的请求路径上零子进程探测、零插件探活；首次调用与稳态调用同量级（判据：冷启动首次 < 300ms，本机实测）。
- **C4**：状态真源只有一个：进程是否存在由 daemon 监督器的实况决定，`running` 不得来自注册表文件或内存缓存的副本（BUG-1246 的判据）。
- **C5**：健康判据链改为 `/health` 筛候选 + `/api/status` 证明可用；`/api/config` 不再承担僵尸识别。

反向证伪：把 `plugins[].running` 写回 `/api/config`，C1 必须红；把二进制探测塞回 `get_config()`，C3 必须红。

## 四、范围与不做项

- 本裁定**不并入 BUG-1251 ①②③**：那三项解决 TG 面板的数据流与信息分层，落点在 `TgPanel` / `orig-media`，契约分离落点在 daemon 路由与前端 `api/daemon.ts` / `useStore.ts`。
- 不在本条里重做 BUG-358 的插件化契约：仍然按 `id` 取插件，不得回退成 `tg_enabled` 这类写死键。
- 不删除 `GET /api/config/resolver`：它是只读加速点与能力配置，属于配置域。
- 实施前须先给 BUG-1246 与本条确定同一份状态真源，禁止两端各修一份。

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话/时机 |
|---|---|---|---|
| `M1` | `/api/config` 混装状态是设计缺陷，不是单点字段错误；配置端点不得管状态 | 本文 §一、BUG-1252 | 用户原话「/api/config负责配置,不管状态. 这是设计没设计好吧?」（2026-12-03） |
| `M2` | dev 栈 20s 未健康的直接原因不是端口/迁移，而是首次 `/api/config` 同步探测状态字段（~2.5s）超过 1.5s 探活超时 | 本文 §二、§三 C3 | 2026-12-03 同条命令内起栈 + curl 逐秒取证：`/health` 11.4s 后 200，`/api/config` 首次 2.48s |
| `M3` | 与 BUG-1246 同根因但不同范围：1246 是 `running` 二手字段的现象，本条是端点职责的契约破口；两者共用同一份状态真源 | 本文 §四；BUG-1246 评论关联 | 2026-12-03 git-bug 查重（1253 条）后确认无重复实体 |
| `M4` | **范围收窄**：`plugins[]` 没问题、必须保留；只删其中的运行部分，「配置存在就是存在，运行冗余」。配置白名单/运行黑名单见 §2.1，C1 改为白名单断言 | 本文 §一、§2.1、C1–C2；BUG-1252 评论 | 用户原话「plugins[]没问题,但是这里应该只保留配置部分,配置存在就是存在,运行冗余.」（2026-12-03） |
| `M5` | **BUG-1246 复报实证**：用户 22:21:54 报启动 `on_error / running=false / port=19789`。日志证实：孤儿 daemon@19788 + tg@19787 占位且 `/health` 不应答 → 新 daemon@19786 迁移到 19789；启动窗口内 `/api/config` 的 `running` 未回写，前端 `resolveTgSwitch` 据此判错；同期 10 条 session 失败未进 `lastError`（诊断串仍显示 `-`）。调查时 19789 已健康、`running=true`、`lastError=null` ⇒ 启动期错态不持久、用户无法回看 | BUG-1246 `d95316f` 评论 + `stage:分析`；本节 §二 · 2026-12-03 22:21Z 证据 | 用户原话「查日志,看失败原因. 启动失败了,建立BUG,调查.」+ 诊断串（2026-12-03 14:21:54Z） |
