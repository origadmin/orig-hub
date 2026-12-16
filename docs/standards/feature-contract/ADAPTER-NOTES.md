# FCL 接入实测与断链分诊（orig-hub）

> 本文是 **orig-hub 项目自有** 的 adapter 实测记录与普查分诊，不属于可复制共通集。
> 共通规则见 [`00-STANDARD.md`](00-STANDARD.md)、[`03-ADAPTER-GUIDE.md`](03-ADAPTER-GUIDE.md)、[`04-ENUMERATION.md`](04-ENUMERATION.md)。

## 1. 共通集来源印记

- 来源：`orig-cms-ee`，提交 `0832a5eb6418aa69d9461f7ebc94857d09620723`
- 方向：`ee->project`（单向；本仓不改共通文件，不反向写回）
- 到期：`2026-12-31`（到期须重新评估来源）
- 逐字复制文件（未改内容）：
  - `docs/standards/feature-contract/{00-STANDARD.md,01-SCHEMA.schema.json,02-TEMPLATE.contract.json,03-ADAPTER-GUIDE.md,04-ENUMERATION.md,fcs.adapter.template.json}`
  - `scripts/check-fcs.py`、`scripts/scan-features.py`
- 落位说明：orig-hub 仓根只允许 5 个白名单文件（`AGENTS.md §6` / `scripts/check-pollution.sh`），因此项目自有的 `fcs.*.json` 与样板契约放在 `docs/standards/feature-contract/`，不落仓根；命令统一显式传 `--adapter`。

## 2. 规范命令

```bash
python scripts/check-fcs.py --root . --adapter docs/standards/feature-contract/fcs.adapter.json
python scripts/scan-features.py --root . --adapter docs/standards/feature-contract/fcs.adapter.json \
  --out-json docs/standards/feature-contract/fcs.registry.json \
  --out-md docs/standards/feature-contract/FEATURE_REGISTRY.md \
  --baseline docs/standards/feature-contract/fcs.registry.baseline.json
```

> Windows 上 `scan-features.py` 用 `Path.write_text` 默认换行写出 CRLF，且人读总账文末多一个空行；提交前须把三个生成物转回 LF 并裁掉文末多余空行（仓库 `.gitattributes` 要求 `eol=lf`，否则 `check_eol.py --staged` / `git diff --check` FAIL）。

## 3. adapter 实测值（全部来自代码，未沿用 EE 值）

| 项 | 实测值 | 依据 |
|---|---|---|
| 传输契约源 | `download-engine/crates/orig-daemon/src/routes.rs`，`prefix=/api` | 无 OpenAPI/bindings 生成物；axum `.route(...)` 是端点真源，orig-media / orig-tg 路由由 `handlers.roots` 覆盖 |
| 页面入口 E1 | `tauri-shell/src/nav/index.ts` 的 `BUILTIN_VIEWS` | 7 个内置一级域；正则同时命中 `SETTINGS_SECTIONS` 的同名 `'share'`，故 routes=8（1 条重复） |
| 前端动作 E2 | `tauri-shell/src/api/*.ts`（10 文件） | `daemon/files/guest/media/share/tauri/tg/tgReadDedup/transcode/useDaemonWatchdog` |
| 后端 RPC E3 | 无 proto | `**/*.proto` 实测 0 文件 |
| 后端路由 E4 | 三 crate `src` 下 `**/*.rs` 的 `"/..."` 字面量（234 条） | 含路由文件与少量测试/示例字符串 |
| 数据实体 E5 | 无每实体一文件 | 表定义是 `orig-media/src/schema.rs` 的 SQLite `CREATE TABLE`（业务表 29 张 + 迁移临时表 5 张），E5 按文件 stem 枚举，故置 0 |
| 配置项 E6 | 无 YAML 服务配置 | 配置是仓根 `download-engine.toml`（TOML），E6 只解析 YAML 顶层键，故置 0；无 JWT 消费方 |
| 文案 E7 | `tauri-shell/src/i18n/locales/*.json`，基准 `zh-CN.json` | 扁平点号键，12 语种 |
| 验收 B6 | `tauri-shell/verify`（扁平脚本，非按模块分目录） | 目录只有 `evidence/`、`lib/` |
| 双实现 B2 | 空 | orig-hub 无 CE/EE 双轨根 |

## 4. 普查总账（2026-12-16 实测）

`routes=8`（7 唯一）｜`api_files=10`｜`proto=0`｜`handler_routes=234`｜`entities=0`｜`config_keys=0`

断链：**HARD=9（B7）** ｜ **CANDIDATE=977**（B1=47、B5=920、B6=10）

### 4.1 B7 缺契约（HARD，已入棘轮基线）

9 个有前端动作的模块尚无 `*.contract.json`：`daemon`、`files`、`guest`、`share`、`tauri`、`tg`、`tgreaddedup`、`transcode`、`usedaemonwatchdog`。

- 样板契约：`examples/studio-upload.contract.json`（`identity.domain=media`，覆盖 `media` 模块；`check-fcs.py` 1 contract / 0 violation）。
- 9 条签名已写入 `fcs.registry.baseline.json`：存量债，只许减不许增；后续每补一份契约须同步缩减基线。
- 已按流程登记缺陷：见 §6。

### 4.2 B1 幽灵端点（CANDIDATE=47，复核后 0 条真幽灵）

逐条与三 crate 实际 `.route(...)` 比对（把 `:id` 归一为 `{}` 后）：

| 类别 | 数量 | 说明 |
|---|---:|---|
| `:id` 参数形态差 | 36 | 前端模板 `${id}` 归一成 `{}`，后端 axum `:id` 不被共通 `urls_normalize` 归一（脚本限制，非端点缺失） |
| 模板尾缀未归一 | 4 | `/media/episodes/{}/sources/{}${q}`、`/media/export/preview${qs}`、`/media/items/{}/watermark/candidates${qs}`、`/cache/clear/preview${qs}`（`${qs}` 无前导 `/`，脚本不归一） |
| 注释/示例字面量 | 7 | `/config.tgCredentialSource`、`/downloads/native`（BUG-466 已删端点的注释）、`/raw`、`/sprite`、`/sprite/meta`、`/thumb`、`/media/collection/:id/...` |

结论：**无真实幽灵端点**。不新增缺陷；脚本归一化限制留待共通集升级。

### 4.3 B5 文案缺失（CANDIDATE=920，存量延期债）

- `zh-CN.json` 与 `en-US.json` 完全一致（2278 键）。
- 其余 10 语种各 2187 键：各缺 92 键（10×92=920），且各多 1 个死键 `tg.ungrouped`（代码零引用）。
- `scripts/check-i18n-keys.py` 实跑 922 violations = 920 + `tg.ungrouped` 在 en-US / zh-CN 各缺 1。
- 口径：`docs/design/specs/locale-expansion-12.md §6`（2026-12-08 用户裁定）明确当前只维护 zh-CN / en-US，其余 10 语种缺键记为后续统一补足债务，不阻塞当前修复。**不新开 BUG**，以本分诊为准；统一补足时按此清单一次清账。

### 4.4 B6 缺验收（CANDIDATE=10，adapter 形态不匹配）

`acceptance.root` 只识别「每模块一目录」，orig-hub 是扁平 verify 脚本，故 10 个模块全部命中。按脚本文件名关键字实测覆盖：

| 模块 | 命中脚本数 | 模块 | 命中脚本数 |
|---|---:|---|---:|
| tg | 52 | media | 18 |
| files | 5 | transcode | 5 |
| daemon | 3 | share | 3 |
| guest | 0 | tauri | 0 |
| tgreaddedup | 0 | usedaemonwatchdog | 0 |

结论：前 6 个模块有对应验收脚本；后 4 个是薄 API/helper 模块，按文件名无直接脚本，补契约时一并核对真实覆盖归属（不凭文件名直接判缺陷）。

## 5. 规则落地位置

- 门禁清单：`docs/standards/gates.md` 已增「功能契约守卫」「功能普查总账」两行。
- 入口契约：`AGENTS.md §6` 加一行判据 + 链接（不复制细则）。
- 文档地图：`docs/README.md` 标准清单补 FCL 指针。
- 项目自有文件：`fcs.adapter.json`、`fcs.deviations.json`、`fcs.registry.json`、`fcs.registry.baseline.json`、`FEATURE_REGISTRY.md`、`examples/studio-upload.contract.json`、本文件。

## 6. 检出缺陷与处置

| 编号 | 内容 | 处置 |
|---|---|---|
| BUG-1381（`d225769`） | FCL 接入后 9 个前端动作模块无 `*.contract.json`（B7 HARD 基线） | 已建档 git-bug；按模块分批补契约，每补一份缩减基线 |
| — | B1 47 条候选 | 复核 0 真幽灵，不建档（脚本归一化限制记录于 §4.2） |
| — | B5 920 条候选 | 存量延期债（`locale-expansion-12.md §6`），不建档 |
| — | B6 10 条候选 | adapter 形态不匹配，不建档（真实覆盖见 §4.4） |

## 7. 功能契约覆盖表（方案 A · 第 1 批：tg 与 share）

> 每份契约 `identity.anchor` 指向既有 spec；路径与行号全部实测自当前工作树。

| 契约文件 | 功能 | 规格锚点 | 入口文件 | 主要路由 |
|---|---|---|---|---|
| `tg-account.contract.json` | TG 账号登录、凭证与诊断 | `docs/design/specs/feature-tg.md` | `TgPanel.tsx` / `AccountsPanel.tsx` / `tg/TgCredentialPanel.tsx` | `/api/tg/session`、`/api/tg/start`、`/api/tg/code`、`/api/tg/diag`、`/api/tg/logs`、`/api/config` |
| `tg-monitor.contract.json` | TG 频道监控 | `docs/design/specs/feature-tg.md` §5.1 | `TgPanel.tsx` / `shell/ContextBar.tsx` | `/api/tg/monitor/channels*`、`/api/tg/monitor/backfill`、`/api/tg/monitor/sync`、`/api/tg/monitor/stat-reset` |
| `tg-filter.contract.json` | TG 收集规则与命中预检 | `docs/design/specs/feature-tg.md` §5.3、`feature-tg-precheck.md` | `TgPanel.tsx` / `TgFilterPanel.tsx` | `/api/tg/monitor/filters*`、`/api/tg/monitor/probe*` |
| `tg-ingest.contract.json` | TG 内容入库与修正归属 | `docs/design/specs/feature-ingest.md` | `TgFilterPanel.tsx` / `tg/TgMediaCard.tsx` / `TgPanel.tsx` | `/api/tg/cache/tasks`、`/api/media/items/by-refs`、`/api/media/item/:itemId/move-to-slot`、`/api/media/episodes/:id/images`、`/api/media/series` |
| `tg-playback.contract.json` | TG 内容流播放序列与投递 | `docs/design/specs/feature-tg.md` | `TgPanel.tsx` / `MediaViewer.tsx` | `/api/tg/file/:chat_id/:message_id`、`/api/tg/local/:chat_id/:message_id`、`/api/tg/thumb/:chat_id/:message_id` |
| `tg-cache.contract.json` | TG 缓存任务与字节管理 | `docs/design/specs/feature-ingest.md` | `CacheManagerDialog.tsx` / `CacheBytesPanel.tsx` | `/api/tg/cache/tasks/all`、`/api/cache/stats`、`/api/cache/clear/preview`、`/api/cache/clear`、`/api/fs/roots` |
| `tg-read-dedup.contract.json` | TG 只读请求并发去重 | `docs/design/specs/feature-tg.md` §5.1 | `api/tgReadDedup.ts` | 包装 `/api/tg/dialogs` 等只读端点（无独立 URL） |
| `share-service.contract.json` | 共享服务开关与配置 | `docs/design/specs/feature-share.md` | `domains/share/SharePanel.tsx` / `ShareSettings.tsx` | `/api/share/status`、`/api/share/config`、`/api/share/firewall/allow`、`/api/interfaces` |
| `share-token.contract.json` | 共享访问令牌与邀请链接 | `docs/design/specs/feature-share.md` | `domains/share/SharePanel.tsx` | `/api/share/token`、`/api/share/token/rotate`、`/api/share/invite` |
| `share-access-events.contract.json` | 共享访问记录 | `docs/design/specs/feature-share.md` | `domains/share/SharePanel.tsx` | `/api/share/access-events` |
| `daemon-downloads.contract.json` | 下载域统一列表与任务控制 | `docs/design/specs/feature-download.md` | `domains/download/DownloadPanel.tsx` / `AddDownloadDialog.tsx` | `/api/downloads`、`/api/downloads/:id`、`/api/downloads/bulk`、`probe-path`、`retry`、`redownload` |
| `daemon-config.contract.json` | daemon 配置读写与设置面 | `docs/design/specs/config-layering-release-artifacts.md` | `components/SettingsPanel.tsx` | `/api/config`、`/api/config/*`、`/api/proxy/verify`、`/api/interfaces`、`/api/fs/dirs` |
| `daemon-plugins.contract.json` | 插件生命周期与插件页数据代理 | `docs/design/specs/feature-plugins.md` | `SettingsPanel.tsx` / `components/plugins/PluginTable.tsx` / `shell/PluginPage.tsx` | `/api/plugins/*`、`/api/plugin/:id/*rest` |
| `transcode-jobs.contract.json` | 格式转换任务、合集打包与 .ohc 索引 | `docs/design/specs/feature-transcode-budget.md` | `domains/plugins/TranscodePanel.tsx` | `/api/media/transcode/jobs*`、`/api/media/transcode/queue`、`/api/media/transcode/active`、`/api/media/collection/:id/meta`、`/api/media/ohc` |
| `tauri-daemon-lifecycle.contract.json` | 桌面壳守护的 daemon 生命周期与窗口置顶 | `docs/design/specs/daemon-keepalive.md` | `shell/BootGate.tsx` / `shell/EngineStatusPopover.tsx` | IPC：`daemon_status`、`ensure_daemon`、`restart_daemon`、`stop_daemon`、`set_window_always_on_top` |
| `daemon-watchdog.contract.json` | 壳侧 daemon 保活看门狗恢复提示 | `docs/design/specs/daemon-keepalive.md` | `shell/MainLayout.tsx` / `api/useDaemonWatchdog.ts` | Tauri 事件 `daemon-watchdog-recovered` + IPC `daemon_status` |
| `files-managed-outputs.contract.json` | 受管下载根成品文件枚举与删除 | `docs/design/specs/feature-download.md` | `domains/files/FilesPanel.tsx` | `/api/files`（GET/DELETE） |
| `guest-readonly-browse.contract.json` | 共享访客只读浏览 | `docs/design/specs/feature-share.md` | `tauri-shell/src/guest.tsx` | `/s/browse`、`/s/items/:id/raw` |
| `media-library.contract.json` | 媒体库条目、剧集、标签与标记 | `docs/design/specs/feature-media-library-visibility.md` | `components/MediaLibraryPanel.tsx` / `components/media/SeriesDetail.tsx` | `/api/media/items*`、`/api/media/stats`、`/api/media/series`、`/api/media/tags`、`/api/media/marks`、`/api/media/scan` |
| `media-watermark.contract.json` | 水印候选识别、人工补录/纠正与名单三态 | `docs/design/specs/feature-watermark-blacklist.md` | `components/media/ItemEditDialog.tsx` / `SettingsPanel.tsx` | `/api/media/items/:id/watermark/*`、`/api/media/watermark-blacklist*` |

### 7.1 第 1 批执行记录（2026-12-16）

- 新增 10 份契约（含既有样板 `studio-upload.contract.json` 共 11 份），`check-fcs.py` **PASS 11 contract(s) / 0 violations**，`--self-test` PASS。
- `scan-features.py` B7 HARD：**9 → 6**（已解除 `tg`、`share`、`tgreaddedup`；剩余 `daemon`、`files`、`guest`、`tauri`、`transcode`、`usedaemonwatchdog` 归第 2/3 批）。
- 说明：B7 判定是 `mod in domain or domain in mod` 的子串匹配，`identity.domain="tg"` 会连带掩盖 `tgreaddedup`。为免子串误绿，本批同步产出 `tg-read-dedup.contract.json`（`domain="tgreaddedup"`），该条基线缩减是真实覆盖而非误匹配。
- 待补批次：第 2 批 `daemon`、`transcode`（并核对 `tauri` / `useDaemonWatchdog` 归属）；第 3 批 `media` 其余功能、`files`、`guest`。

### 7.2 第 2 批执行记录（2026-12-16）

- 新增 6 份契约：`daemon-downloads`、`daemon-config`、`daemon-plugins`、`transcode-jobs`、`tauri-daemon-lifecycle`、`daemon-watchdog`（`tauri` / `useDaemonWatchdog` 归属：均为桌面壳 IPC 薄封装，各立一份功能契约，不并入 daemon 域）。
- `check-fcs.py` **PASS 17 contract(s) / 0 violations**。
- `scan-features.py` B7 HARD：**6 → 2**（已解除 `daemon`、`transcode`、`tauri`、`usedaemonwatchdog`；剩余 `files`、`guest`）。

### 7.3 第 3 批执行记录（2026-12-16）

- 新增 4 份契约：`files-managed-outputs`、`guest-readonly-browse`、`media-library`、`media-watermark`（`tgReadDedup` 已在第 1 批补齐；`media` 其余功能按既有 spec 继续分批，B7 模块级缺口已闭合）。
- `check-fcs.py` **PASS 21 contract(s) / 0 violations**。
- `scan-features.py` B7 HARD：**2 → 0**（基线 `fcs.registry.baseline.json` 已缩为空数组）；全仓 CANDIDATE=977 维持 §4 分诊结论（B1/B5/B6 存量，无新增）。
