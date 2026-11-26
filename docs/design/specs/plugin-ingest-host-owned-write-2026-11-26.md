---
status: draft
topic: plugin-ingest
module: engine+shell
date: 2026-11-26
decided-by: 用户 2026-11-26 提出「不应让插件自己写入数据，hub 应提供路径与读写功能」；本轮只出待办档案与实现设计，未改产品代码
decided-at: —
landed-in: 无（本轮只出文档）
superseded-by: —
scope: 把插件/来源进程的字节落点与入库写入权收归宿主；不含任务契约、catalog、HOOK 等其他插件议题
enforced-by: 待拍板后由 conformance + 静态门禁落地
ref: decisions/module-restructure-2026-10-13/08-plugin-architecture.md §5.2/§7/§8；02-backend-architecture.md §6；decisions/plugin-lifecycle-full-assessment-2026-11-23.md §4 L12/§6.4 D4；decisions/plugin-development-status-roadmap-2026-11-26.md N-02；decisions/telegram-cache-storage-redesign.md §1（ref 语义）
---

# 插件入库写入权收归宿主 · 待办档案与实现设计（2026-11-26）

> **本文定位**：把用户 2026-11-26 的需求（插件不自己写数据、hub 提供路径与读写）落成一份可直接施工的设计。
> **取证方法**：先查代码里真实有什么（§1），再立不变量（§2），再给方案（§3–§8），最后给待办表与验收（§9–§11）。**不把纸面契约当现状**。

---

## 0. 真源与边界

| 类型 | 文档 | 本文取用 |
|---|---|---|
| 契约真源 | `08-plugin-architecture.md` §5.2（`/host/v1/ingest` 唯一入库通道、source=plugin id、ref 全局唯一、路径在交接区、入库后所有权归宿主）、§4/§8（令牌、目录隔离） | 目标形态，不改其意图 |
| 数据写者仲裁 | `02-backend-architecture.md` §6：`library.db` 单写者 = orig-daemon；orig-tg 对库的写只剩 ingest HTTP 一条路 | 硬约束 |
| 缺口登记 | `plugin-lifecycle-full-assessment-2026-11-23.md` §4 L12、§6.4 D4（插件调宿主 API 无鉴权设计） | 本文要闭合的缺口 |
| 状态口径 | `plugin-development-status-roadmap-2026-11-26.md` N-02：`/host/v1/*` 零代码 | 现状基准 |
| ref 语义 | `telegram-cache-storage-redesign.md` §1：`ref TEXT -- 本地=路径哈希；tg=chat:msg` | 不变量：ref 永不存路径 |

**不在本文范围**：任务契约（BUG-1186）、catalog 签名（S3）、HOOK 扩展（S4）、UI 样式、TG 插件化去寄生（BUG-600/601/602）。

---

## 1. 现状取证（三条写入路径，全部违反「宿主唯一写者」）

| # | 写入方 | 进程 | 真实链路 | 证据 | 违反点 |
|---|---|---|---|---|---|
| W1 | TG 缓存入库 | **orig-tg**（经共享 `orig-media` 代码） | daemon 通过 `ORIG_TG_DB` 把 `<data>/media/media_library.db` 路径注入子进程 → TG 用同一个 `Store` 直写：T0 `upsert_media_item("tg",…)`、worker `backfill_item_bytes_with_blob`、T0 失败兜底 `import_cached_file` | `orig-media/src/own_store.rs:22-30`；`orig-daemon/src/state.rs:751,1659-1667`；`orig-media/src/routes.rs:3413-3425,4721-4730,2054-2066,4813-4815` | 外部进程持有库路径并直写（`02-backend §6` 明令禁止） |
| W2 | 转码产物入库 | daemon 进程内 | `transcode.rs` 成功后 `upsert_media_item("local", <产物绝对路径>, …)`；产物落 `<download_root>/transcode/`，不归仓 `.blobs`，无 blob 引用计数 | `transcode.rs:30,661-675,1040-1053,1492-1505` | 自己拼路径 + `ref=绝对路径`（就是 2026-11-26 用户指出的「错误 ref 路径」）；第二条存储路径 |
| W3 | stream-ingest 插件 | 兄弟仓独立 node 进程 | 从 `GET /api/config` 派生 `effective_download_root` → 自己写 `<root>/stream-ingest/output/` → `POST /api/media/items` 送绝对路径，无鉴权头 | `orig-hub-stream-ingest/lib/ingest.js:43-70,133-143,159-173,259-266` | 自己决定落点；无插件令牌；`source='local'` 丢出处 |

**宿主侧能力缺口（代码事实）**：

| 缺口 | 事实 | 证据 |
|---|---|---|
| `/host/v1/*` 零实现 | 命中全在 docs；代码零命中 | `feature-plugins.md:243-247`；`PLUGIN_DEV_GUIDE.md:19,90,218` |
| 无插件令牌 | 只有一条全局 daemon token（`config.rs:266-267`）；`ORIG_PLUGIN_ID` 仅环境变量、不参与鉴权 | `orig-daemon/src/routes.rs:95-116`；`state.rs:1246` |
| 无交接区/授予目录 | `handoff/staging/grant` 代码零命中 | 代码检索 |
| 入库端点不设防 | `POST /api/media/items` 接受任意 `source` 字符串与绝对路径，无白名单、无鉴权区分 | `orig-media/src/routes.rs:6245-6269,6290,6349-6358` |

> 结论：契约在 2026-10-13 已裁定，代码一行未落；现状是「插件各写各的字节 + 各拼各的路径 + 两个进程共写一个 DB」。

---

## 2. 设计目标与不变量（违反即 FAIL，不靠纪律靠结构）

| # | 不变量 | 落地机制 |
|---|---|---|
| I1 | `media_library.db` 只有 orig-daemon 一个写者；任何外部进程拿不到库路径 | 撤销 `ORIG_TG_DB` 注入；W1/W3 全改 `/host/v1/ingest` |
| I2 | 字节落点由 hub 决定，插件只在授予目录内写 | `GET /host/v1/paths` 下发专属交接区；daemon `canonicalize` 前缀校验 |
| I3 | **ref 永不存路径**：TG=`chat:msg`，插件=`<plugin-id>:<opaque>`，本地=`path:<hash>` | ingest 校验 ref 格式；路径只进 `file_path` |
| I4 | 归仓唯一入口 = `house_local_item_bytes`；所有入库字节落 `.blobs/ab/cd/<hash>` | ingest 在写 DB 前先归仓；归仓失败不建条目 |
| I5 | 同一 `(source, ref)` 幂等；重复 ingest 返回同一 item id | 复用 `UPSERT ... ON CONFLICT`；返回 `created` 标志 |
| I6 | 入库即转移所有权；此后插件不得改/删字节，GC 只回收未交接字节 | hub copy 到 blob；交接区按交接标记回收 |
| I7 | 插件不可冒充其他插件 | token ↔ plugin id 绑定；ref 前缀必须等于自身 id |
| I8 | 入口统一、错误统一 | 唯一入库端点；错误体 `{error:{code,message_key,retryable}}` |
| I9 | 不破坏既有读判据（`source==='tg'`、by-ref、缓存任务） | source 保持二值，plugin id 独立列（见 §6.2） |

---

## 3. 整体方案

```
插件进程（tg / stream-ingest / 未来任意来源）
  ① 握手：启动时由 daemon 注入 ORIG_PLUGIN_TOKEN（一次性，与 plugin id 绑定）
  ② 取路径：GET /host/v1/paths  →  { handoffDir, dataDir }   （仅本插件专属）
  ③ 写字节：只在 handoffDir 内落字节                        （路径决定权归 hub）
  ④ 交接：POST /host/v1/ingest { source, ref, path, ... }    （唯一入库通道）
                    │
                    ▼
orig-daemon（宿主，唯一写者）
  token 校验 ─→ ref/source 校验 ─→ 路径越界校验 ─→ 归仓 .blobs ─→ upsert(DB) ─→ {id, created, housed}
                    │
                    ▼
  前端继续只读 /api/media/*（零改动）；库内播放与插件进程解耦（kill 插件不影响）
```

**两阶段 ingest**（覆盖 TG 的「T0 先登记、字节到位再回填」现实）：同一个端点用 `path` 有无区分——
- `path` 缺省 → 元数据登记（`file_path=NULL`，等价 T0）；
- `path` 给出 → 归仓 + 回填字节（等价 worker backfill）。

---

## 4. 模块职责

| 模块 | 职责 | 不做 |
|---|---|---|
| `orig-daemon` | 签发/校验插件 token；`/host/v1/paths`、`/host/v1/ingest`；交接区 GC；唯一 DB 写者；归仓调度 | 不读插件业务库、不代理字节流 |
| `orig-media`（共享 crate） | `upsert_media_item` 唯一 SQL 写点；`house_local_item_bytes` 唯一归仓函数；ingest 校验层（ref/source/path） | 不做进程管理、不持有插件配置 |
| `orig-tg` | MTProto 取字节 → 写交接区 → ingest（两阶段）；不再持有库路径 | 不 `upsert_media_item`、不 `backfill_item_bytes_with_blob` |
| `stream-ingest`（兄弟仓） | 取流 → 写交接区 → ingest；ref 用 `<plugin-id>:<opaque>` | 不拼下载根、不直连 DB |
| `transcode`（daemon 内） | 产物落交接区 → 走 ingest 注册；不再自己写 `media_item` | 不自造 `ref=绝对路径` |
| 前端 `tauri-shell` | 保持 `/api/media/*` 只读 + 既有 PATCH | 不感知插件来源列（除非要展示 provenance） |

---

## 5. 关键流程

### 5.1 启动与授权

1. daemon `registry_plugin_start` 生成随机 token（32B，存内存 hash 表 `plugin_id → token_hash`），经 env `ORIG_PLUGIN_TOKEN` 注入（对齐 `08:116` 的启动参数口径，env 与参数二选一，实现时取其一并写死）。
2. 插件所有 `/host/v1/*` 带 `Authorization: Bearer <token>`。
3. 进程重启/插件重启即轮换 token；旧 token 立即失效。

### 5.2 交接区分配

1. `GET /host/v1/paths` → `{ handoffDir: "<data>/plugins/<id>/handoff", dataDir: "<data>/plugins/<id>/data" }`。
2. daemon 确保目录存在且属主为该插件；插件拿不到下载根/库根（`08:157`）。
3. 交接区配额按 `manifest.permissions`（`08:99,235`），超限 429/413。

### 5.3 交接（核心）

1. 插件把字节写到 `handoffDir/<opaque-name>`，记下相对路径。
2. `POST /host/v1/ingest`，daemon 依次校验：
   - token 有效且绑定该 plugin id（否则 401）；
   - `source` 在白名单（`tg` 或本 plugin id）；
   - `ref` 非空、格式合法、前缀 = 本 plugin id（`tg` 则 `chat:msg`）；
   - `path` 相对、无 `..`、canonicalize 后在 `handoffDir` 内（否则 403/422）；
   - `contentType` 在 `ITEM_CONTENT_TYPES` 七值内（沿用既有 422 纪律）。
3. 若 `path` 存在：`hash_file` → `house_local_item_bytes` 归仓 → 失败则**不写 DB**，返回 `retryable:true`，交接字节保留供重试。
4. `upsert_media_item(source, ref, …, file_path=blob路径)` → 得 id（幂等）。
5. 标记交接字节「已交接」（GC 只回收未标记的），返回 `{id, created, housed}`。

### 5.4 所有权与 GC

- ingest 成功后 hub 已 copy 到 blob；插件再改/删交接区字节不影响库内字节。
- GC 扫交接区：未标记且超过 TTL（建议 24h，配置项）的字节回收；已交接的字节在下一次 ingest 成功后由 daemon 主动清理（幂等）。
- 插件卸载：先停进程（`lifecycle D5` 已做）→ hub 清理该插件交接区 → 库内条目与 blob 不动。

---

## 6. 数据结构与接口约定

### 6.1 端点

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| GET | `/host/v1/paths` | — | `{handoffDir, dataDir, quotaBytes}` |
| POST | `/host/v1/ingest` | 见 6.3 | `{id, created, housed}` |
| POST | `/host/v1/logs` / `/notify` | 沿用 `08:153-154`，本期可只做日志 | 202 |

全部环回 + Bearer；错误统一 `{error:{code,message_key,retryable}}`（`08:145`）。

### 6.2 source 与 provenance（**设计决定**）

`08:151` 写「source=plugin id」。但代码现实是：`source` 只有 `tg`/`local` 二值，前端类型锁死 `source?: 'local'|'tg'`（`media.ts:1206`），且 `source==='tg'` 是 recache / by-ref / 缓存任务 / 播放器回源的核心判据。直接把 source 改成 plugin id 会让这些判据静默失明（与 BUG-1164/1165 同类）。

**采用方案**：`source` 保持 `tg`/`local` 二值，**新增 `source_plugin TEXT NULL`** 承载 plugin id；`ref` 带 `<plugin-id>:` 前缀保证全局唯一。这样 provenance 与去重都不丢，且既有判据零改动。`source_plugin` 是纯事实列，不进任何业务分支。

> 这是对 `08:151` 字面的一致性收敛（达成其 provenance 意图，字段落点不同）。若坚持字面改 source，则需同步改造前端全部 `source==='tg'` 判据与 by-ref 查询——列为 §12 待拍板。

### 6.3 `IngestReq`

```ts
{
  source: 'tg' | 'local',        // 二值；插件的字节用 'local'，provenance 放 sourcePlugin
  sourcePlugin?: string,         // 必须与 token 绑定的 plugin id 一致（tg 来源留空）
  ref: string,                   // tg: "<chat>:<msg>"；插件: "<plugin-id>:<opaque>"；非空
  path?: string,                 // 相对 handoffDir；缺省=仅登记元数据
  title?: string, description?: string,
  kind?: 'video'|'photo'|'audio'|'file'|'collection',
  size?: number, duration?: number,
  contentType?: 'main'|'pv'|'pt'|'omake'|'trailer'|'special'|'other',
  contentHash?: string           // 插件若已算，hub 复用（仍需归仓校验）
}
```

### 6.4 DB 变更

- `media_item` 增列 `source_plugin TEXT`（NULL 默认）。
- **同步两处建表入口**：`schema.rs::migrate` 的 `CORE_DDL` 与 `store.rs::open` 的 `execute_batch`（`unified-format-retention §2 D7`：漏一处会导致另一进程开库缺表）。
- 加列同步两处验收夹具；`cargo test -p orig-media --lib` 必跑。

### 6.5 ref 规范（写死，不变量 I3）

| 场景 | ref 形态 | 例 |
|---|---|---|
| TG | `<chat_id>:<message_id>` | `-100123:4821` |
| 插件 | `<plugin-id>:<opaque>` | `stream-ingest:s12-e3` |
| 本地手工导入 | `path:<hash>`（≥4 位） | `path:ab12cd34` |

**禁止**：绝对路径、相对路径、文件名的 ref 新写入。存量 `ref=绝对路径` 的条目不迁移（见 §8 R3），`byPath` 映射继续兼容两种键（`MediaLibraryPanel.tsx:1798-1805` 已有先例）。

---

## 7. 边界情况

| 情况 | 处理 | 判据 |
|---|---|---|
| ref 空/格式错/前缀冒用 | 422，不建条目 | 无脏 `media_item` 行 |
| path 越界（`..`、绝对、非交接区） | 403/422 | canonicalize 前缀校验必红 |
| source 非白名单 | 422 | 插件不能写 `source='tg'` 伪条目 |
| token 失效/不匹配 | 401 | 旧 token 重用被拒 |
| 重复 ingest 同 `(source,ref)` | 幂等返回同 id，`created=false` | 行数不增 |
| 归仓失败（源读不到/磁盘错） | 不写 DB，交接字节保留，`retryable:true` | 无「有条目无字节」半截态 |
| 插件 ingest 后改交接字节 | 库内 blob 不受影响 | 播放字节 hash 不变 |
| 插件崩溃/停用 | 未交接字节 GC；已交接不动 | 插件 kill 后库内播放不中断 |
| 已存在同 hash 字节 | `house_local_item_bytes` 复用 blob、`refcount++` | 不产生第二份拷贝 |
| 存量 ref=绝对路径条目 | 不迁移；新写入用新格式 | `byPath` 双键兼容，文件域不失明（BUG-1160 教训） |

---

## 8. 风险点与对策

| # | 风险 | 后果 | 对策 |
|---|---|---|---|
| R1 | TG 三写点改造（T0 / backfill / 兜底）与缓存任务强耦合 | 改错即「入库失明」或重复条目 | 最后做；先在 stream-ingest（外部插件）上闭环；`08:265` 纪律：先宿主与 conformance，再改 TG |
| R2 | source 字面改动破坏前端判据 | recache / by-ref / 缓存任务静默失明 | 采用 §6.2 双列方案，不动 source 二值 |
| R3 | 存量 `ref=绝对路径` 若强迁移会断 by-ref / 去重 / 剧集绑定 | 数据链断裂 | 存量不动，只改新写入；双键兼容；backfill 作为独立后续项 |
| R4 | stream-ingest 在兄弟仓 | 跨仓提交、版本对齐 | 先定接口版本，兄弟仓按契约升级；hub 侧保留旧端点直到迁移完成 |
| R5 | transcode 产物脱离 `.blobs` 现状，改归仓可能触发 BUG-1160 类回归 | 文件域整页失明 | 归仓后 `byPath` 双键仍登记旧路径；回归脚本必跑 |
| R6 | token 轮换与插件重启时序 | 重启瞬间 ingest 401 | token 在 spawn 前生成并随 env 注入；重试由插件退避，不当失败 |
| R7 | 大文件归仓 copy+hash 变慢 | 入库延迟、UI「即时可见」受损 | 先登记条目（`path` 缺省 ingest）即时可见，字节归仓后台推进；迁移失败显式报错不静默 |

---

## 9. 落地顺序与依赖

```
S0 契约定稿 ──→ S1 宿主端点+闸门 ──┬─→ S2 stream-ingest 迁移（首个验证插件）
   （本文）        （token/paths/ingest）  ├─→ S3 transcode 收口
                                         │
              S2 + S3 ───────────────────┴─→ S4 TG 三写点迁移 ──→ S5 conformance + 门禁
```

**纪律**：先在外部插件上跑通宿主能力，再动 TG（承接 `08:265` 与用户「不要边抽象边拿 TG 试」的裁定）。任何阶段不动产品代码前按 BUG 流程取号。

---

## 10. 待办档案（简明）

状态字段：`TODO` / `DOING` / `BLOCKED` / `DONE`。优先级：`P0` 阻断 / `P1` 安全边界 / `P2` 收尾。

| ID | 任务 | 优先级 | 依赖 | 状态 | 验收标准（自动化判据） |
|---|---|---|---|---|---|
| T01 | 本文契约定稿（source 双列方案、ref 规范、两阶段 ingest） | P0 | — | TODO | 契约评审通过；§12 待拍板项有结论 |
| T02 | `media_item` 增 `source_plugin` 列（两处 DDL + 两处夹具） | P0 | T01 | TODO | `cargo test -p orig-media --lib` PASS；两进程开库均无缺表 |
| T03 | 插件 token 签发/校验 + `ORIG_PLUGIN_TOKEN` 注入 | P1 | T02 | TODO | 无 token 401；旧 token 失效；token↔plugin id 错配 401（反向脚本） |
| T04 | `GET /host/v1/paths` + 交接区目录/配额 | P1 | T03 | TODO | 插件只拿到自身目录；下载根/库根不在响应中 |
| T05 | `POST /host/v1/ingest` + ref/source/path 闸门 + 幂等 | P0 | T03,T04 | TODO | 越界 path 403、脏 ref 422、冒用 source 422、重复 ref 幂等；fixture 全绿 |
| T06 | ingest 前归仓（复用 `house_local_item_bytes`），失败不建条目 | P0 | T05 | TODO | 归仓失败 fixture：DB 零新增行、retryable=true |
| T07 | 交接区 GC + 所有权转移标记 | P1 | T05 | TODO | 已交接字节不被 GC；未交接超 TTL 被回收 |
| T08 | stream-ingest 迁移（兄弟仓）：交接区写入 + ingest + 新 ref | P1 | T05,T06 | TODO | 真 daemon 栈抓 wire：`ref` 非路径、`path` 为交接区相对；kill 插件后播放不中断 |
| T09 | transcode 收口：产物走交接区 + ingest，移除自写 upsert | P1 | T05,T06 | TODO | `grep upsert_media_item transcode.rs` = 0；新条目 ref 非绝对路径；文件域回归 PASS |
| T10 | TG 三写点迁移（T0 / backfill / 兜底）→ ingest，撤销 `ORIG_TG_DB` | P0 | T08,T09 | TODO | `ORIG_TG_DB` 注入点 = 0；TG 进程直写 grep = 0；TG 入库端到端即时可见 |
| T11 | conformance + 静态门禁（全链路） | P0 | T08,T09,T10 | TODO | 门禁反向证伪全红→全绿；装回旧实现必败 |
| T12 | 存量 `ref=绝对路径` backfill 策略（独立评估） | P2 | T11 | TODO | 不进本期；需单独映射表与断链评估 |

---

## 11. 验收总纲（反向证伪，缺一即 FAIL）

1. **静态**：全仓生产代码 `grep 'ORIG_TG_DB|INSERT INTO media_item|upsert_media_item'` 在 orig-tg / 兄弟插件中计数 = 0；只有 daemon 侧保留写点。
2. **路径**：抓 `POST /host/v1/ingest` 真实 body，断言 `ref` 不含 `/` 或 `\`，`path` 为交接区相对路径；绝对路径 ref 新写入 = 0。
3. **越界**：构造 `path: "../x"`、`"C:\\..."`、非交接区路径 → 全部 403/422，DB 零新增行。
4. **幂等**：同 `(source,ref)` 连发两次 → 返回同 id、`created` 先 true 后 false、DB 行数不增。
5. **归仓**：新入库字节 100% 在 `.blobs/ab/cd/<hash>`；不存在 `<download_root>/transcode|stream-ingest/output` 的第二份运行字节。
6. **解耦**：入库后 kill 插件进程，库内播放与详情不中断（复用 `08:247` 基线工具）。
7. **鉴权**：无 token / 错 token / 冒用他人 ref 前缀 → 401/422，无副作用。
8. **回归**：`cargo test -p orig-media --lib`、文件域/来源卡片既有验收脚本全绿；反向装回旧实现每条判据必红。

---

## 12. 待拍板（三段式）

- **S1 · source 字段落点**
  - 因果：`08:151` 写「source=plugin id」，但代码现实是 source 二值 + 前端与 by-ref 全靠 `source==='tg'` 判据；照字面改会静默打断缓存任务与回源。
  - 处置：方案 A（本文采用）= source 保持二值、新增 `source_plugin` 列、ref 带插件前缀；方案 B = 照 `08` 字面改 source 并同步改造所有前端判据与 by-ref 查询，影响面大。
  - 请求：确认采用 **A** 还是 **B**；未确认前 T02 不进入代码阶段。
- **S2 · 存量 ref 处理**
  - 因果：存量 `ref=绝对路径` 条目若迁移会断 by-ref / 去重 / 剧集绑定；不迁移则新旧两种 ref 并存。
  - 处置：本文默认「存量不动 + 双键兼容」，backfill 独立评估（T12）。
  - 请求：确认本期是否接受新旧并存；若要强制迁移，需另立契约与回滚方案。
