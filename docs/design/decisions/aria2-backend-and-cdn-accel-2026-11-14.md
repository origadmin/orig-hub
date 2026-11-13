---
status: decided
author: 主理人（架构评估）
date: 2026-11-14
topic: delivery
module: engine+shell
decided-by: 用户（2026-11-14 两项需求方向；技术口径由主理人自决，承接 R9 既有裁定）
decided-at: 2026-11-14
landed-in: 引擎与后端产品代码未动（评估/施工契约）；前端 UI 缺陷由 BUG-993 / BUG-994 单独落地
superseded-by: —
---
# 下载后端双轨与 CDN 加速：架构评估 + 施工契约（2026-11-14）

> **性质**：基于真实代码的现状评估 + 两项需求的可执行施工契约。**不改写**既有裁定文档
> （`download-landing-decoupling-2026-11-13.md` R9、`docs/standards/interfaces.md` §1.6/§1.7、
> `bittorrent-extension-assessment-2026-09-29.md` D1/D2/D3、`docs/audit/download-managers-comparison-2026-11-13.md` §7.3）。
> 所有结论附 `文件:行号`，未落地的部分明确写「未落地」，不把草案当实现。

---

## 0. 结论前置

| # | 结论 | 证据 |
|---|---|---|
| **C1** | 当前下载链**只支持 HTTP/HTTPS + 虚拟协议**；BT/磁力/FTP 只有枚举预留位，零实现。 | `main.rs:218-221` 只注册 `VirtualProtocol`/`HttpProtocol`；`protocol.rs:267-273` `SourceKind::Bittorrent/Ftp` 无实现 |
| **C2** | **「装上 aria2 插件」不等于「能下 BT」**。仓里存在**三套同名异物**的「插件」：① 通用 `.ohplug` 注册表（`plugins.rs`）② 协议注册表 `Protocol`/`Source`（`orig-core/src/registry.rs:1` 自称「协议插件」）③ 受管二进制工具（`/api/tools`）。ffmpeg 横跨①③且**没有**走②；三者之间**无任何 trait/enum/桥接**（全仓无 `trait Downloader`）。装包只解决「二进制在哪」，还缺 5 个部件（§2.2）。 | `plugins.rs:38-70` / `routes.rs:1532-1558` / `orig-core/src/registry.rs:1-8` / `installer.rs:20-23` |
| **C3** | **CDN/GitHub 加速的后端其实已经写完了**（BUG-806：候选源 Range 测速、选最快、缓存、全失败回退直连），但**对用户不可达**：默认关闭、无 API、无 UI、前缀清单不可配，且组件安装器完全绕过它直连 GitHub。 | `config.rs:95-107`、`config.rs:475-485`、`resolver.rs:142-163`、`installer.rs:20-23,127-139` |
| **C4** | 用户「原生 BT 稳定前不切」与昨天 R9「Surge 内核恒定不变、HTTP 永不走 Mode B」**不冲突**：aria2 只接管未实现协议，HTTP 路径一行不改；`docs/audit` §7.3「别退化成外挂 aria2」约束的是「永久依赖」，可切换后端正是它的解法。 | `download-landing-decoupling-2026-11-13.md:18,75-76` |
| **C5** | 设计文档与实现的最大偏差不是缺功能，而是**「已裁定 ≠ 已落地 ≠ 可触达」三层断裂**：Mode A 双向推送已定稿但引擎仍是 pull；`provides=["resolver"]` 已被数据模型识别但从未驱动路由。 | `download-landing-decoupling-2026-11-13.md:11`、`protocol.rs:294-299`、`resolver.rs:8-10` |

**一句话**：两项需求都不是「从零加功能」，而是**把已有抽象/已有实现接上执行链**；真正的工程量在「后端执行契约」和「插件供给与后端选路的边界」，不在装包本身。

---

## 1. 整体评估：当前设计与实现

### 1.1 现状分层（实测）

```
Tauri 壳（内嵌 dist）  ──REST+SSE──▶  orig-daemon :19786   （唯一门面 / 唯一写者）
                                      ├─ ② 协议注册表 Registry（编译期）→ VirtualProtocol / HttpProtocol
                                      ├─    probe_url → build_task → Task::new → engine.rs
                                      ├─ ① 通用插件 .ohplug：PluginManifest / PLUGIN_REGISTRY（磁盘安装）
                                      ├─ ③ 受管二进制工具：PLUGINS 常量（3 项身份） + /api/tools（安装）
                                      ├─ resolver.rs（下载前 URL 改写）
                                      └─ orig-tg :19787（service 型插件，供 tasks/health/control）
```

**①②③ 三套「插件」互不桥接**：① 从不被下载引擎查询，② 只按 scheme 分派且自称「协议插件」（`registry.rs:1`），③ 的 `binary` 项在 `plugins_snapshot` 里 `enabled = installed`（`routes.rs:1873-1880`）、无启停语义（`put_plugin_enabled` 对非 service 直接 422，`routes.rs:2540`）。「类型 ffmpeg」在代码里的准确含义 = **③ 的受管二进制 + ① 之外的内置身份条目**，不是 ① 的 `.ohplug` 包。

关键链路：`POST /api/downloads` → `add()`（`routes.rs:624-904`，阶段 A 落 `ST_RESOLVING` 占位、阶段 B 后台跑）→
`resolver::resolve_url`（`routes.rs:733-735`）→ `probe_url()`（`routes.rs:446-462`，按 `url.split("://")` 取 scheme）→
`Registry::find_by_scheme`（`registry.rs:23-30`）→ `proto.probe` → `build_task`（`routes.rs:419-443`）→
`Task::new(id, output, total_size, block_size, sources, …)`（`engine.rs:286-319`；`Task` 结构 `engine.rs:260-280` 持有单 `output`/单 `block_map`）。

**这条链强绑定「一个任务 = 一个输出文件 + 一组能按块吐字节的 Source」**，是后面所有判断的地基。

### 1.2 已裁定 vs 已落地（对照表）

| 既有裁定 | 文档锚点 | 代码现状 | 判定 |
|---|---|---|---|
| Surge 内核恒定不变；HTTP 永不走 Mode B | R9（`…11-13.md:74-76`） | `main.rs:220-221` 仅注册 HTTP/Virtual | ✅ 一致 |
| Mode A = 双向主动推送 + 有界通道 + 持久 bitfield | R7 定稿（同文档 `:125-135`） | `Source::fetch_block(..., writer)` 仍是 **pull**（`protocol.rs:294-299`）；engine 固定 1MB 块 + WWR 认领 | ❌ **未落地**（草案层） |
| 插件四型 `{service,binary,library,script}` + `provides` 路由 | `interfaces.md §1.6/§1.7` | `PLUGINS` 有 `kind`（`routes.rs:1520-1525`）；`PluginManifest.provides` 含 `resolver`（`plugins.rs:50`），但 `resolve_url` 从不查注册表 | ⚠️ 半落地 |
| BT 抽象预留 + 种子库 + 做种默认关 + 不入媒体库 | `bittorrent-extension-assessment…:31-46,231-251,349-380` | `SourceKind::Bittorrent`、`CapabilitySet::DHT/PINNING` 存在且零使用；`Cargo.lock` 无 torrent crate；`AddReq` 无 torrent 判别字段（`routes.rs:53-70`） | ❌ 未落地 |
| M-P2：binary 型转码任务经 §1.6 push 在 `/api/downloads` 可见 | `plugin-system-roadmap…:33` | `binary` 项 `provides=[]`（`routes.rs:1547,1555`），全仓无 `POST /api/plugins/:id/push` 注册点 | ❌ 未落地 |
| GitHub 加速任意失败不阻断下载 | BUG-806（`resolver.rs:1-10`） | `derive_candidates`/`probe_candidates`/LRU 全实现并有 4 个单测 | ✅ 后端已落地 |
| CDN 加速是增强方向（6 抓手） | R9（`:77-84`） | 抓手①「边缘即 Source」未落地；`AddReq.mirrors` 仅支持手工传入备用 URL（`orig-protocol-http/src/lib.rs:661`） | ⚠️ 部分 |

### 1.3 五个结构性问题（不是 bug，是设计-实现断裂）

1. **装了 ≠ 生效 / 三套同名异物**：① `.ohplug` 磁盘注册表（`plugins.rs:38-70,279-323`）与 ③ `PLUGINS` 内置常量（`routes.rs:1532-1558`）是两套注册表、两个 `id` 命名空间（内置首方甚至**不进** `plugins.toml`，`plugins.rs:283-291`）；`provides` 在 `interfaces.md §1.6` 写 `{tasks,health,control}`、`plugins.rs:50` 写四个含 `resolver`、`routes.rs:1523-1525` 又是第三个 `&'static [&'static str]` 定义；`kind` 全程是 `String` 而非枚举，`plugin.toml` 缺省 `library`（`plugins.rs:151-153`）与 `interfaces.md §1.7` 缺省 `service` 相反。⇒ 装一个声明 `resolver` 的包，当前**没有任何执行路径会读它**；`PluginManifest.entry`（`plugins.rs:55`）后端也**完全没被使用**（只被读进结构体，全仓无 `manifest.entry` 读取点），即装包后连「怎么启动这个插件」都没有接线。另：`POST /api/plugins/:id/update` 只见于 `plugin-standalone-and-db-separation` 文档 §4.1、代码无注册点。
2. **实现了 ≠ 可触达**：`ResConfig.enabled` 默认 false（`config.rs:98`），toml 只解析 `enabled`/`probe_timeout_ms`（`config.rs:475-485`），`mirror_prefixes` **不可配**；唯一开启入口是 env `ORIG_RESOLVER_ENABLED`（`config.rs:551-555`），无 `/api/config/resolver` 端点（路由表 `routes.rs:3437-3469`），前端 grep `resolver` 只命中无关注释。⇒ 用户拿不到这个能力。且 `resolve_url` 全仓**只被调 1 处**（`routes.rs:733-735`）。
3. **抽象 ≠ 落袋**：aria2 是「自己写完整文件」的 file-producer（Mode B），塞不进 `Source::fetch_block`（Mode A pull）。现有唯一扩展点 `Registry` 只按 scheme 找 `Protocol`（`routes.rs:451-455`），没有 `DownloadBackend` 层。且**下载侧根本没有任务队列/优先级**（`activity.rs:208-210` 明示「下载侧无队列优先级」，priority 恒 0）—— §1.7.1 要求的「binary 型队列由 daemon 统一编排」在下载域目前是空的，P1 须一并补上。
4. **组件安装绕过加速**：`installer.rs:20-23` 两个 URL 都是 `github.com/.../releases/...`，`run_install` 直接 `client.get(url)`（`:127-139`），900s 超时、无镜像、无重试。用户说的「GitHub 国内慢」**最痛的正是这一处**（装 ffmpeg/yt-dlp），而它恰好没接 resolver。
5. **续传口径三处互相矛盾**：`engine.rs:435` 用 `mark_done_by_len`（按已有文件长度推位图），`routes.rs:317-318` 注释却写「引擎无真续传，retry 返回 `resume:false`」，`download-engine/README.md:103` 仍写旧口径「断点续传」。R7 草案（`:17`）已裁定「乱序落盘下长度推不出已落块 ⇒ 必须持久 bitfield sidecar」，但代码未落地。aria2 的 `.aria2` 控制文件恰是同款形态，P1 收编时可直接对齐。

---

## 2. 需求 1：aria2 作底层插件 + 原生 BT 双轨，稳定前不切

### 2.1 回答「插件安装后就可以支持 BT 这些下载了吧？」

**不能。** 装包只解决「二进制在不在」，以下 5 件都还没有：

| # | 缺口 | 为什么必须补 |
|---|---|---|
| 1 | **`DownloadBackend` 抽象**（Mode B） | `build_task` 无条件调 `proto.create_sources` 再 `Task::new(sources,…)`（`routes.rs:428-442`）；aria2 不产 `Source`，产文件。不改这条链就无处安放 |
| 2 | **多文件任务模型** | 多种子 = N 文件 + 目录树，`Task` 只有单 `output`/单 `block_map`（`engine.rs:260-280`）；`magnet:` 还需 BEP-9 元数据交换才有总大小。结构差异的完整枚举见 `bittorrent-extension-assessment-2026-09-29.md` B2（§1.2 / §2.2，**注意该文引用的代码行号已过时**，以本表现有行号为准） |
| 3 | **进程与进度映射** | 按任务 spawn 时要解析 `--summary-interval=1` 的控制台状态行 `[#GID 23MiB/47MiB (48%) CN:4 DL:… ETA:…]`；退出码/`--on-download-*` hook 映射成 `DownloadStatus` 与 SSE 差分 |
| 4 | **落盘收编（单根铁律）** | aria2 自己写盘，必须 `-d` 指向受管根内 staging（R7-6 草案写 `library/.staging/<task>`，`…11-13.md:64`；**现行代码库根是 `<download_root>/.orighub/library`，由 `library_root_of` 派生（`orig-core/src/paths.rs:137`）**，施工以现行派生为准，不照抄草案字面），完成后 rename 收编；`.aria2` 控制文件与种子库 `<download_root>/torrents/<info_hash>.torrent` 归位（D2 裁定） |
| 5 | **切换开关** | `[download] bt_backend = aria2 \| native`，且需定义「新建生效、在途锁定」边界 |

前端侧另有两项：magnet 粘贴框 / `.torrent` 文件选择（D2-3），协议徽章（B8，daemon 已下发 `Progress.protocol` 但前端从未消费）。

### 2.2 裁定：插件与后端**两层分离**（核心技术口径）

> 用户说「类型 ffmpeg」，在本仓 `interfaces.md §1.7` 里 `binary` 型的定义是
> **短命、按任务 spawn、无自有端口、队列由 daemon 统一编排**（`interfaces.md:190,196-199`）。
> 这与 aria2 的命令行单任务形态**恰好吻合**（`aria2c <URI|MAGNET|.torrent>` 无需 RPC 即可下完退出），
> 但与 Motrix/Rayburst 惯用的「常驻 6800 JSON-RPC」形态不吻合 —— 后者是 `service` 型。

| 层 | 职责 | 落地形态 |
|---|---|---|
| **插件层**（`binary`，照 ffmpeg 的③形态） | 提供 `aria2c.exe`：发现（PATH / 受管 bin / 手动路径三档）、版本探测、受管安装、诊断 | `PLUGINS` 增一行 `{id:"aria2", kind:"binary", provides:[], proxy_support:Optional}`；`installer.rs` 增 `ARIA2_URL` 与 `targets`；复用 `BinaryToolStatus` 探测（`routes.rs:1562-1580`）。**「装了即可用」不是开关**：binary 项在快照里 `enabled = installed`（`routes.rs:1873-1880`），`put_plugin_enabled` 对非 service 直接 422（`routes.rs:2540`），与 ffmpeg 完全一致 |
| **后端层**（`DownloadBackend`，新抽象） | 真正执行 BT 任务：spawn / 进度 / 取消 / 收编 / 状态映射 / **任务队列编排** | daemon 内 trait `DownloadBackend { add, pause, resume, cancel, status }`，实现 `Aria2Backend`（Mode B）与未来的 `NativeBtBackend`（Mode A）；HTTP 仍走现有 `Protocol` 链，**一行不改**。队列编排在下载域目前为空（`activity.rs:208-210`），P1 一并补齐 |

**为什么不选 service 型常驻 RPC**：① §1.7.1 明确 binary 型「插件不自管队列」，常驻 RPC 会让队列归属出现第二个真源；② 本机已实测 Windows 排除端口段会吞端口（WinError 10013），新增常驻端口是已知风险面；③ 过渡后端不该引入需要 supervisor/探活自愈的长生命周期组件。**代价如实写明**：每个 BT 任务独立 DHT 冷启动（aria2 的 DHT/PEX 默认开启、路由表 per-process），首任务找 peer 会慢；过渡期用 `--bt-tracker` 公共 tracker + `--seed-time=0` 缓解（D1「做种默认关闭」），原生后端稳定后这一切自然消失。

### 2.3 切换契约（「稳定前不切」的可执行形态）

- 配置键：`[download] bt_backend`，取值 `aria2`（缺省） / `native`；`native` 后端未就绪时 PUT 该值直接 **422**，不允许切到空实现。
- **HTTP 路径永不受此开关影响**（R9 铁律）；开关只作用于 `magnet:` / `.torrent` 新建任务。
- **在途任务锁定创建时后端**：任务记录加 `backend` 字段，切换不影响已有任务，避免「切一半」的双写。
- 切换不改数据面：两种后端都经 §1.6 push 把差分并入 activity，前端零新增端点、零轮询（§1.8 门禁第 2/3 条）。**但 push 端点本身现在还没落地**（M-P2 未完成，全仓无 `POST /api/plugins/:id/push` 注册点），P1 须同时补上，否则 BT 任务在前端不可见。
- 「稳定」的判据见 §6 —— 这是本轮唯一需要拍板项。

### 2.4 施工顺序（依赖有序，不并列铺清单）

```
P0  插件层：aria2 注册/探测/受管安装/开关 + bt_backend 配置读写（零行为变更，HTTP 完全不碰）
 └─ P1  后端层：DownloadBackend trait + Aria2Backend（单文件 magnet/.torrent → staging → 收编 → 状态映射）
     └─ P2  多文件任务模型 + 种子库（兑现 bittorrent-assessment D2）+ 前端入口/协议徽章（D2-3 / B8）
         └─ P3  原生 BT（librqbit 封装，Mode A）+ 四场景基准 → 达门槛后默认切 native，aria2 退为可回退后端
```

P0 与 P3 可并行开工（P3 不依赖 aria2）；这正是用户「同时进行原生 bt 开发流程」的落地形态。

---

## 3. 需求 2：CDN 加速（2 模块 / 2 实现 / 2 插件）

### 3.1 现状取证：「同类型 TG 插件有没有」

**没有。** `PLUGINS` 只有 3 项：`tg`（`service`，`provides=[tasks,health,control]`）、`ffmpeg`/`ytdlp`（`binary`，`provides=[]`）（`routes.rs:1532-1558`）。TG 插件不管 URL，也不提供任何加速能力。

但**等价能力已经以 daemon 内置 Rust 形式存在**（BUG-806）：

| 能力 | 位置 | 状态 |
|---|---|---|
| GitHub 系直链派生镜像候选（3 个国内前缀） | `config.rs:100-104`、`resolver.rs:75-91` | ✅ 内置清单，**不可配** |
| `Range: bytes=0-1023` 测速 + 断点支持校验 + 选最快 | `resolver.rs:98-135` | ✅ 串行探测（逐个 await） |
| LRU 缓存（TTL 3600 / 2048 条，续传不换源） | `state.rs:322-323,424` | ✅ |
| 下载前调用点 + 结果持久化 | `routes.rs:733-735`、`routes.rs:871-882`（`r.url = download_url`，requeue/retry 复用同源） | ✅ 但 `enabled` 默认 false |
| 全候选失败回退直连 | `resolver.rs:156-162` | ✅ 且有单测 |
| 协议层多源回退/重试（既有能力，非 CDN） | `orig-protocol-http/src/lib.rs:199,218,255,299,649-695`：`MAX_RETRIES=6` + 429/503 退避 + `cfg.mirrors` 顺序回退；`orig-net/src/pool.rs:26` 网卡专属镜像 | ✅ 已落地，**但 mirrors 需请求方手工传入** |
| **组件自身下载（装 ffmpeg/yt-dlp/aria2）** | `installer.rs:20-23,127-139`；端点 `/api/tools/:id/install` 挂在 **orig-tg 进程**（`orig-tg/src/routes.rs:155`） | ❌ **直连 GitHub，无加速**；`build_client` 900s 超时、无重试、无退避（`installer.rs:250-263`），`ORIG_*_SHA256` 只在注释里预留 |
| `.ohplug` 插件包 | `plugins.rs:566` 本地导入 zip（64MB 上限），**无下载 URL 字段** | — 不经网络，不是加速对象 |
| **CDN 边缘 IP → 多 Source**（R9 抓手①②⑥） | `orig-protocol-http/src/lib.rs:649-691` 只建主源 + 手工 mirrors | ❌ 未落地 |

⇒ 用户「考虑到 GitHub 国内下载速度问题」的两个真实落点：**① 装 ffmpeg/yt-dlp/aria2 时的下载；② 用户下 GitHub release 文件**。② 后端已有但不可触达，① 完全没有。**TG 媒体拉取走 MTProto，协议层与 GitHub/CDN 无交集，不在本需求范围内**（「同类型 TG 插件」查证结论：TG 是 `service` 型、只供 `tasks/health/control`，无加速能力，也不应套用 HTTP 镜像）。

### 3.2 FluxDown 参照（外部事实，2026-11-14 检索）

| 能力 | FluxDown 形态 | 对我们的取舍 |
|---|---|---|
| `fluxdown-plugin-github-accel` 插件 | 解析前对各加速源**并行 Range 采样 64KB** 实测，一次探测同时验证可用性 | 我们已有等价串行实现 ⇒ **改为并行**，并把「候选源清单」交给插件供给 |
| 官网 `/api/download/[filename]` | CN 按 `cf-ipcountry` 302 到国内镜像；`manifest.json` 健康检查（2.5s 超时 / 60s 缓存）；`?source=github\|mirror` 手动覆盖 | 我们无官网分发，但「健康检查 + 显式覆盖 + 失败回直连」三件套值得照搬；`resolver.rs` 已有后两件 |
| 设置「多 CDN 节点并发下载（实验性）」 | 同一文件多边缘并发，仅 HTTPS 直链、开代理自动禁用 | 对应 R9 抓手①②⑥（边缘即 Source），归入模块 2，**暂不做代理共存** |

### 3.3 「2 模块 / 2 实现 / 2 插件」的落地映射

> 「2 模块 / 2 实现 / 2 插件」是**用户 2026-11-14 原话，不是项目既有术语**（全仓检索无先例）。
> 按现有代码边界，唯一自洽的落地解读：**模块 = 被加速的两条数据通道**，
> **实现 = 每条通道各自的接入实现**，**插件 = 供给候选源/策略的两个可装卸单元**。

| 模块（代码边界） | 实现 | 插件（注册表 id / kind / provides） |
|---|---|---|
| **M1 分发通道**：受管二进制自身下载（`orig-media/installer.rs`，端点在 orig-tg 进程） | `run_install` 在 `client.get(url)` 前先经共享选路函数挑候选；全失败回直连；进度仍走 `InstallProgress`，状态机不变 | `github-accel`（`script` / `["resolver"]`）：供给国内 GitHub 镜像前缀、优先级、健康检查清单 |
| **M2 任务通道**：用户下载直链（`orig-daemon/resolver.rs` + `orig-protocol-http`） | ① `resolve_url` 接上 `provides=["resolver"]` 注册表路由（替换硬编码内置清单为「插件优先 + 内置兜底」，与 `config.rs:88` 注释已写的设计一致）；② probe 阶段枚举 CDN 边缘 IP 合成多 `Source`，权重=实测吞吐（R9 抓手①②） | `cdn-edge`（`script` / `["resolver"]`）：供给边缘节点发现/权重策略；不开自有端口、不改执行路径（`resolver.rs:8-10` 已声明这条边界） |

**M1 的硬前置（本次评估最容易被漏掉的一条）**：`installer.rs` 属于 `orig-media` crate（只依赖 `orig-core`，`orig-media/Cargo.toml:7-22`），其端点挂在 **orig-tg :19787**（`orig-tg/src/routes.rs:155`），而 `resolver.rs` 属于 **orig-daemon :19786** —— **跨 crate 且跨进程，不能直接函数调用**。故共享件不能做成「daemon 内单一选路服务」，必须**把候选派生 + 并行探测 + 选优抽成 `orig-net`（已有 crate）的无状态函数**，配置与候选清单由调用方注入，两个进程各自读同一份 toml `[resolver]` 段调用；不新增跨进程端点、不让安装依赖 daemon 在线。

**其余共享件**：候选探测由串行改并行（对齐 FluxDown 64KB Range 采样）；新增 `PUT /api/config/resolver`（`enabled` / `probe_timeout_ms` / `source_override`），写成功复用已落地的 `SseEvent::ConfigChanged` 广播（BUG-985），前端设置页一个开关 —— **零新增轮询**（§1.8 第 2/6 条）。

### 3.4 不可破的三条约束

1. **任何探测失败都回退直连，绝不阻断下载**（BUG-806 验收牙齿，M1 接入后同样适用）。
2. **HTTP 内核不变**：边缘 IP 只是多建 `Source`，不动 `engine.rs`/WWR/多网卡聚合（R9）。
3. **插件只供清单，不改执行路径**：daemon 保持纯 Rust 选路；不为一个 resolver 引入 JS 运行时（`resolver.rs:8-10` 已裁定）。

### 3.5 验收口径（防恒绿）

- 反向变异：把 `resolve_url` 调用从 `installer.rs` 摘掉 ⇒ M1 断言必红；把插件路由摘掉 ⇒ `provides` 断言必红；把并行改回串行 ⇒ 并发断言必红。
- 真栈：起本地「快镜像 / 慢镜像 / 无 Range / 全挂」四台桩服务，`GET /api/config` 与安装端点读真实响应体；**全挂时安装仍成功**（回退直连）。
- 稳态：`GET /api/config` 12s 内请求数不增长（沿用 `verify_polling_singleton.cjs` R5）。
- 注册表回归：新增 `aria2` 身份条目后，`verify_bug578_unified_plugins.cjs`（现断言 3 个 id 且 `binary` 项无端口/无启停）须同步扩展，否则恒绿风险；改任一 `data-testid` 前先全量扫验收脚本（BUG-604 纪律）。

---

## 4. 与既有裁定的冲突核对

| 既有裁定 | 本契约 | 结论 |
|---|---|---|
| R9「Surge 内核恒定不变，HTTP 永不走 Mode B」「aria2 只留给未实现协议 BT/磁力」 | aria2 只接管 BT/磁力；CDN 只在协议层多建 Source | ✅ **完全一致，本契约就是 R9 的施工图** |
| `docs/audit/download-managers-comparison-2026-11-13.md` §7.3 / `:124,133`「不要退化成外挂 aria2」「BT 也应走自研封装 librqbit 而非外挂完整客户端」 | 过渡期明确引入 aria2 作 BT 后端 | ❌ **直接冲突**。但 R9（用户 2026-11-13 晚）+ 本轮（2026-11-14）是**后裁定**，按「后裁定覆盖前裁定」执行；不删旧文，仅为该 audit 追加变更记录指向本文与 R9（BUG-082 追加节惯例） |
| bittorrent D1 做种默认关 | `--seed-time=0` 为过渡后端默认值 | ✅ 一致 |
| D2 种子库目录 / D3 不入媒体库 | P2 兑现；aria2 产物只落 `download_root` 派生目录 | ✅ 一致 |
| `interfaces.md §1.8` 新域门禁 | 两后端都走 §1.6 push / 统一 `ActivityTask` 行模板 / daemon 编排队列 | ✅ 一致 |
| `docs/README.md` 索引 C3 | 本文入库后由 `check-docs.py --fix` 刷新 | ✅ 已处理 |

---

## 5. 本轮边界（明确不做什么）

- **不改任何产品代码**：本轮交付评估与契约，施工从 P0/M1 起按 §2.4、§3.3 顺序执行。既有裁定文档**只追加变更记录、不改写正文**（`docs/audit/download-managers-comparison-2026-11-13.md` 已按后裁定覆盖追加一条）。
- 不引入 JS 沙箱运行时（script 型插件的宿主是 M-P4 既有计划，本文只要求 `provides=["resolver"]` 的**清单路由**，第一版以内置等价实现 + 注册表声明满足）。
- 不 fork aria2、不引入常驻 RPC 端口、不动 `engine.rs`、不动 HTTP 选路。
- 不做官网/更新分发 CDN（项目当前无该通道）。

---

## 6. 待拍板（唯一一项，按 AGENTS.md §8 三段式）

**「原生 BT 稳定」的切换门槛**

- **因果**：用户裁定「原生 BT 稳定前不切」，但「稳定」现在没有可执行判据。不定义 ⇒ 要么永远停在 aria2（R9 的增强路线失去终点），要么凭感觉提前切换（把在途 BT 任务交给未验证后端，是数据完整性风险）。
- **处置**：在 `download-landing-decoupling-2026-11-13.md` 的**四场景基准 harness**（R8/R9 已列为 P0 前置，`:100`）里加一条 BT 门槛：单文件种子 + 多文件种子 + magnet 冷启动三类各跑通，四场景基准无回退，且连续 30 天无 P0 缺陷；达标后由配置默认值从 `aria2` 改为 `native`（仍保留一键回切）。改动面 = 1 份基准 harness + `bt_backend` 默认值 + 一条验收断言；不触及在途任务。
- **请求**：批准按「三类种子跑通 + 四场景基准 + 30 天无 P0」作为自动切换门槛？（其余技术口径已按 §2.2/§3.3 自决，不需再确认。）

---

## 7. 补充评估：安装器统一 HTTP 与下载弹窗加速选择块（2026-11-14 后裁定）

> 本节是**追加**，不改写 §1–§6 正文。承接 BUG-991 / BUG-992（git-bug，自包含）。
> 用户以疑问句征询「这个想法有问题吗」「这样的逻辑有问题吗」，故本节只固化评估结论，
> **不动产品代码**；实施须拍板后按本节顺序开工。

### 7.1 用户主张（原文口径）

`installer.rs` 装 ffmpeg/yt-dlp/aria2 应「走我们的 HTTP」——复用下载栈已有的 HTTP 能力；
**任务不进下载队列**；插件单独控制；接口调用等使用同一套；若 CDN 加速插件已安装则走该插件，
**前提是该插件先安装**。另：下载弹窗应有「CDN 加速」选择块（开启/关闭、加速点多选等）。

### 7.2 裁定：方向成立，但必须先固化四条约束（BUG-991）

1. **复用粒度 = `orig-net` 策略层，不是 `Source`/`Task` 层。** `orig-core/src/protocol.rs`
   的 `Source::fetch_block` 绑定 `Block`/`BlockMap`/单 `output`，installer 要的是「一次性
   GET 到完整文件」。复用 `orig-protocol-http::Source` 就必须构造 `Task`，等于把引擎任务
   模型拖进安装器，直接违反「任务不进下载」。落地形态：抽 `orig-net` 无状态共享函数
   （client / 代理 / 超时 / 重试退避 / 候选探测 / 回退直连），installer 与协议层各自调用。
2. **跨进程插件发现不可用函数调用。** `/api/tools/:id/install` 挂在
   `orig-tg/src/routes.rs:155`（orig-tg :19787），而 `resolver.rs` / `plugins.rs` 在
   orig-daemon :19786。必须新增 daemon 侧只读能力端点，installer 侧**短超时探测 +
   失败即回退直连**；插件查询失败绝不能阻断工具安装（「取不到」≠「没有」）。
3. **900s 硬超时拆成「候选短探测 + 主体分段重试」**，与 `resolver.rs::probe_candidates`
   现有语义对齐（Range 采样、全失败回退直连）；串行探测改为并行（§3 FluxDown 对照）。
4. **开关作用域分层**：插件级 = 全局能力开关；弹窗级 = 单任务覆盖。两者不得写同一个
   `enabled`，否则「唯一状态点」分裂。真源在引擎配置，前端只是镜像。

⇒ 「任务不进下载」与「走同一套 HTTP」**不矛盾**：共享的是传输策略，不是任务模型。
这是用户主张成立的关键，也是唯一容易被实现阶段做错的地方。

### 7.3 裁定：弹窗选择块方向成立，但当前后端支撑不了（BUG-992）

| 缺口 | 现状 | 必须补齐 |
|---|---|---|
| 「加速点」不是实体 | `ResConfig.mirror_prefixes` 只是 `Vec<String>`，3 个硬编码前缀、不可配、无 API | daemon 真源端点，返回 id / label / 健康度 / 来源（内置 vs 插件供给）+ `sources` 与失败原因；前端零硬编码 |
| 多选语义冲突 | `probe_candidates` 是**串行测速选最快一个** | 契约写死：多选 = **限定候选集**，引擎仍从中选最优（或按 R9 抓手合成多 `Source`）；不得让 UI 暗示「并发 N 路」 |
| 作用域分裂 | 已有全局 `[resolver] enabled`；`AddReq` 无加速字段 | 全局 = 默认，弹窗 = 单任务覆盖（跟随全局 / 强制开 / 强制关），落 `AddReq` 新字段 |

**附加硬约束**：插件未安装时选择块**常显但禁用**，直出原因 + 安装入口，不得隐藏或渲染成
空列表（「取不到」≠「没有」）；关闭时加速点列表保留但不生效且状态可读。

### 7.4 施工顺序（拍板后）

① `orig-net` 抽共享下载策略 → ② daemon 暴露只读加速点/能力端点 → ③ installer 接探测 +
回退直连 → ④ `AddReq` 增单任务覆盖字段 → ⑤ 弹窗选择块 → ⑥ 验收脚本（新断言装回旧实现必败）。
**严禁 UI 先于后端**：BUG-988 是「后端已实现但用户不可达」，反向的「UI 先于后端」同样会
造出不可表达状态。

### 7.5 「先 aria2」拍板（覆盖 §6）

用户原话：「拍板的 2 条，先 aria2 和批准删除。因为当前原生还没开始做。」

- §6 把「原生 BT 稳定门槛」列为唯一待拍板项。**后裁定：原生 BT 当前尚未开工，不以稳定
  门槛作为当前阻塞；先按 aria2 过渡后端推进。** §6 正文按历史锚定不改写，以本条为准。
- §2.4 的 P0→P3 顺序不变，但 **P3（原生 BT 实现）标注「暂不开工」**；`bt_backend` 的
  `native` 分支保留座位、未就绪时 `PUT` 继续 422、HTTP 永不走 Mode B、在途任务锁定创建时
  后端 —— 这些契约全部不变（R9）。
- 另一条「批准删除」= BUG-986 音频告警，已单独执行（见 BUG-986 拍板评论）。

---

## 变更记录

- 2026-11-14：首次成文。用户提出两项需求，主理人完成真代码取证、整体评估与施工契约；产品代码未动。
- 2026-11-14（后裁定 ①）：用户拍板「先 aria2 / 批准删除」。§6 待拍板项由 §7.5 覆盖；
  §1–§6 正文不改写。关联 BUG-986 / BUG-987 `stage:确定` 评论。
- 2026-11-14（后裁定 ②）：用户补充 installer 统一 HTTP 与下载弹窗 CDN 选择块两项主张。
  §7 追加自包含评估结论（四条约束 / 三个缺口 / 施工顺序），关联 BUG-991 / BUG-992。
  两项均为疑问句征询，**产品代码未动**，挂 `WAIT:USER`。
- 2026-11-14（后裁定 ③）：用户提出三项 UI/规范问题，分别由 BUG-993（次工具栏
  tabs.md T6/T7/T8 违规）、BUG-994（媒体库侧栏 chevron 缺失）、BUG-995（格式转换
  是否迁移为侧栏 TAB 模式，待拍板）承接。前两项本轮修复，第三项挂 `WAIT:USER`。
- 2026-11-14（施工 ①，BUG-991）：共享 HTTP 下载策略已从 `resolver.rs` 抽到
  `orig-core::http_resolve`（`MirrorSource` + `derive_candidates` + `probe_candidates`
  + `build_http_client`），resolver 改为委托调用（4 测试保持绿）；installer 去掉裸
  `client.get`，改为候选短超时探测 + 回退直连 + 分段重试（900s 单超时拆为 5s 探测 +
  3×300s），镜像源暂由 env `ORIG_INSTALLER_MIRRORS` 提供。**更正 §7.4 措辞**：文档称
  「抽 orig-net」是概念误用——`orig-net` 实为网卡枚举/多网卡分流 crate，与 HTTP 策略
  无关，故不混入，独立成 `http_resolve`。cargo check + 457 单测全绿，提交 `ced89a48`。
  BUG-995 裁定为 A（保持页内 TAB，布局范式对齐 tabs.md，已由 BUG-993 落地；不升为侧栏
  第 7 个一级 TAB——违反 BUG-314 主 NAVI 数量标准化）。BUG-991 ② 已落地（daemon
  `GET /api/config/resolver` 只读端点 + installer 经 `ORIG_DAEMON_URL` 探测接管 env、
  失败回退直连；提交 `ee00bfc6`，460 单测绿）；插件供给源延至 BUG-988（当前仅 builtin）。
  BUG-992（弹窗 CDN 选择块 + `AddReq` 单任务字段）待续，含前端，需运行栈集成验收。
- 2026-11-14（施工 ②，BUG-992）：弹窗 CDN 加速选择块 + `AddReq` 单任务覆盖字段全链路落地。
  后端：`AddReq` 增 `accel: Option<bool>`（`None`=跟随全局 / `Some(true)`=强制开 / `Some(false)`=强制关）
  与 `accel_sources: Option<Vec<String>>`（多选=限定候选集，非并发 N 路）；`resolver.rs` 新增
  `effective_mirror_source()` 折叠三态与候选子集，`resolve_url` 签名改为收 `&MirrorSource`；`routes.rs`
  调用点折叠出生效加速源。`orig-daemon` 单测 110 绿（含 `effective_mirror_source_folds_override` 覆盖
  跟随/强制关/强制开/子集限定）。前端：`AddDownloadDialog` 新增常显 CDN 块（三态档位 + 加速源多选，
  无源时禁用+直出原因，关闭时列表保留可读），`types.ts`/`daemon.ts` 增 `accel?`/`accel_sources?` 与
  `getResolverConfig()`，`/api/config/resolver` 纳入契约对账；双语 i18n 齐备。验收：`tauri-shell/verify/
  verify_bug992_cdn_accel.cjs` 零依赖 CDP 真实浏览器跑通（块常显 / 三态 / 多选 / 跟随全局不传字段 /
  强制开 `accel:true` / 强制关 `accel:false` / 子集 `accel_sources:[id]`，含装回旧实现必败反向变异），
  截图留证 `verify_shots/bug992/`。「真实端点不可达」已在脚本内只读探测留痕（运行栈为旧 debug 构建，
  尚未注册 991② 端点；端点形状已由 `resolver_config_value_shape_bug991` 单测覆盖）。插件供给源与选择块
  的「安装入口」仍属 BUG-988（当前仅 builtin，无 CDN 插件可装，故选择块在空源时仅直出原因+提示，不渲染死按钮）。
