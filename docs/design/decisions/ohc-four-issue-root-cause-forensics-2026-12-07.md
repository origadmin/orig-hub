---
status: decided
topic: delivery
module: engine+shell
date: 2026-12-07
decided-by: 用户（2026-12-07「"已入 OHC 合集 · 1" 这里有严重问题……打包为单文件合集（.ohc）弹出没按需求实现……播放没有按规则采用OHC源播放……逻辑换了,大量违规……屡教不改,考虑维度太浅」）
decided-at: 2026-12-07
landed-in: 取证档（本轮只定位四条根因、按查重结果决定建号/追加，不补丁、不选边；修复逐条走规格先行 + 判据先行 + 反向证伪）
superseded-by: —
scope: OHC 打包入口 / 归属标记形态 / 播放源契约 / 设计-实现-判据链断裂的四条根因；不在此拍板具体修复方案
enforced-by: 改 CollectionPackDialog / SeriesDetail 归属标 / VirtualOhcPlayer·CollectionPlayer / OHC 判据前，先对齐本文 §2 各条根因；禁止用「再改一个文案」或「再换一个默认值」代替 §3 的链路收口
ref: docs/standards/ohc-format.md；docs/design/specs/feature-ohc.md；docs/design/decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md §4/§5/§7/§10；docs/standards/status-presentation.md §4.1；docs/standards/status-slots.json；docs/rules/automated-fix-executor.md §4/§8；git-bug BUG-1196(df47b84)/1208(4cad48c)/1209(10ad6c5)/1210(02099e5)
---

# OHC 四点报障根因取证档（2026-12-07）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| F1 | 四点按查重结果分流：`BUG-1209` 已 OPEN 覆盖第 1 点，不重复建号（只追加证据）；第 2/3/4 点新建 `BUG-1289`/`1290`/`1291` | 本文 §1 / §3 | 用户 2026-12-07 四点报障 + git-bug 全量标题查重（1290 条） |
| F2 | 打包弹窗走 OHC1 旧链 `createCollectionJob`，设计要求的 `PackDialog` 五步配置/逐集覆盖/插件能力契约一行未落地 | 本文 §2-P1；`CollectionPackDialog.tsx:31-38,74-86,99-157` | 用户第 1 点 + 2026-11-26 设计档 §5.1 |
| F3 | 「已入 OHC 合集 · 1」= 把提示文案当状态标渲染；`status-slots.json` 无 OHC 槽位，判据只查 testid/i18n key 存在，不查显示形态 | 本文 §2-P2；`SeriesDetail.tsx:3297-3315`、`zh-CN.json:1032`、`verify_bug1208_ohc_marker.cjs C4/C5` | 用户第 2 点 + 状态位规则 §4.1 |
| F4 | 「仍用来源 blob 源文件」有两处真源头：入口 A 走 OHC1 `CollectionPlayer`，以及 schema=2 兼容读分支解析外部 `file`；schema=3 自身 Range 分支是正确的 | 本文 §2-P3；`CollectionPlayer.tsx:9-15,54`、`routes.rs:12135-12176` | 用户第 3 点 + 后端分流源码 |
| F5 | 第 4 点不是新功能需求，是完成定义/判据写窄复发：BUG-1210 CLOSED 后同类「局部绿、用户可见层错」再现 | 本文 §3；BUG-1210 评论 #0–#2、BUG-1196 评论 #3 | 用户第 4 点 + 缺陷评论链 |
| `M18` | 外部代号（OHC 打包设计档）：打包不能只有按钮，需配置浮层（格式/标准/清晰度/码流/音频/逐集覆盖），作业参数不进 `.ohc`，文件只写实测事实 | 本文 §2-P1 引用；原档 `ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md` 讨论节点台账 | 用户 2026-11-26 原话；本文引用外部结论，不重开裁定 |
| `M20` | 外部代号（同档）：格式之外从播放到界面都是空的；全链路 `PackDialog → 作业 → .ohc → /ohc/meta → 集列表 → Range 播放 → 替换回流入库面` | 本文 §2-P1/P3 引用 | 用户 2026-11-26 原话；本文引用外部结论 |
| `M22` | 外部代号（同档）：多视频在转码期统一化，逐集只允许调 CRF | 本文 §2-P1 引用 | 用户 2026-11-26 原话；本文引用外部结论 |
| `M23` | 外部代号（同档）：`.ohc` 内 payload 码流可直读但须新增 `OhcRangeProbe`，播放路径不触发 | 本文 §2-P3 引用 | 用户 2026-11-26 原话；本文引用外部结论 |

## §1 四点原文与映射

| # | 报障 | 查重结论 | 处置号 |
|---|---|---|---|
| P1 | 「打包为单文件合集（.ohc）弹出没按需求实现」 | `BUG-1209`（OPEN，`stage:分析`）正文与评论 #1 已覆盖，且已指出 A/B 链路分叉；不重复建号 | 追加证据到 `BUG-1209`(10ad6c5) |
| P2 | 「"已入 OHC 合集 · 1" 没按规则显示 "OHC" 标，显示错误提示内容」 | `BUG-1208`(CLOSED) 原诉求是「无标记」；本次是新形态错误（复报），不是同一现象 | `BUG-1289`(aff3b7e) 新建（引用 `BUG-1208`） |
| P3 | 「播放没有按规则采用 OHC 源播放，内容仍然采用来源 blob 的源文件」 | `BUG-1196`(OPEN) 管字节层，未覆盖 UI 入口选错播放链；需独立跟踪 | `BUG-1290`(074202f) 新建（引用 `BUG-1196`/`BUG-1209`） |
| P4 | 「逻辑换了，大量违规，违反需求的设计实现。屡教不改，考虑维度太浅」 | `BUG-1210`(CLOSED) 的「完成定义失守」同类复发；不是功能点 | `BUG-1291`(7524aec) 新建治理单（引用 `BUG-1210`） |

> 查重方法：无代理 GraphQL `repository.allBugs` 拉全量 1290 条标题，按 `ohc|合集|打包|状态标|播放源` 过滤；`scripts/check-bugs.py` 因 git-bug 为唯一真源而 SKIP，不作为查重依据。下一个空闲号为 `1289`（`scripts/gb_create.py --dry-run`，webui 端口 `3658`）。

## §2 逐条根因

### P1 — 打包弹窗走错链路，五步配置从未落地（追加 BUG-1209）

- `tauri-shell/src/components/media/CollectionPackDialog.tsx:31-38` 的组件注释自述「不弹复杂参数面板：切片只有『段长』一个可调维度」，这是 OHC1（BUG-851 模式 B）的设计，不是 2026-11-26 的 schema=3 `PackDialog`。
- 实测控件只有 4 个：标题 `:107-111`、切片预设 `:114-127`、自定义段长 `:129-142`、压缩勾选 `:144-152`；ffmpeg 预览 `:154-157`。**无** container_format / video_codec / profile / resolution_preset / rate_control / fps / audio / 逐集覆盖。
- 提交走 `createCollectionJob(itemIds, slice, compressParams)`（`:77`），即 `routes.rs::create_collection_job` 的 OHC1 切片作业；而 schema=3 入口是 `POST /api/media/ohc`（`transcode.ts:312-321`），两者从未合并。
- 后端 `CreateOhcReq`（`routes.rs:11687-11700`）只有 `_title` + `items[]`（`item_id` / `season` / `episode` / `base` / `total`），**没有作业参数字段**，即便改 UI 也无落点。
- 设计真源 `ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md §4.1/§4.2/§5.1/§5.2/§10 P2/P4` 要求五步 `PackDialog`、逐集覆盖、能力协商、未安装降级、未保存确认与每集实测信息；现行实现全部缺失。
- 结论：这不是「设置项漏了几个」，是**入口 A（OHC1）与链路 B（schema=3）并存**，用户点到 A、历次修复改的是 B。BUG-1209 评论 #1 已于 2026-11-30 记录该事实，但 `stage:分析` 至今无处置。

### P2 — 提示文案被当状态标，且槽位未登记（新建，引用 BUG-1208）

- `tauri-shell/src/components/media/SeriesDetail.tsx:3297-3315`：从 `ep.packedOhcIds` 聚合 `ohcIds`，有值就渲染 `<span data-testid="series-ohc-packed-badge">`。
- 显示内容是 `{t('media.series.packedInOhc')} · {ohcIds.size}`（`:3312`），`title` 也是同一句（`:3310`）；`zh-CN.json:1032` 的值为 `"已入 OHC 合集"`，`en-US.json:1032` 为 `"In OHC collection"`。用户看到的就是「已入 OHC 合集 · 1」。
- 用户口径是「按规则显示 `OHC` 标」——这是**固定状态位**，不是说明句。现行 `docs/standards/status-slots.json` 只登记 `episode-source-function-mark`，**没有 OHC 槽位**，违反 `status-presentation.md §4.1`「先登记 `status-slots.json`，再编码」及项目长期约定「固定状态位 1:1 唯一确认」。
- 判据写窄：`tauri-shell/verify/verify_bug1208_ohc_marker.cjs` C4 只查 `data-testid="series-ohc-packed-badge"` 与 `ohcIds.size === 0) return null` 字符串，C5 只查两个 locale 有 `media.series.packedInOhc` 键；**没有任何一条检查槽位文本等于 `OHC`、检查 `status-slots.json` 登记、检查不得显示长文案/计数**。所以 7/7 全绿而用户可见层仍是错的。
- 结论：BUG-1208 修的是「从无到有」的归属事实出口；本次是「有了但形态错」，且判据没有牙齿。需按状态位规则先登记再改渲染，并把形态断言写进判据（含反向证伪：装回长文案必须 FAIL）。

### P3 — 播放源未走 schema=3：两处真实分叉（新建，引用 BUG-1196/BUG-1209）

- 正确的链路确实存在：`VirtualOhcPlayer.tsx:54` 取 `/ohc/segment/:id/:n`；后端 `routes.rs:12141-12158` 对非 `0x7B` 首字节解析 schema=3，并 `serve_local_subrange(&path_str, it.base, it.total, ...)`，`path_str` 恒为 `.ohc` 自身。F13「删源后仍可播完」的反向判据针对的就是这条。
- 但用户从「打包为单文件合集（.ohc）」入口进来走的是另一条：`CollectionPlayer.tsx:9-15` 注释写「`<video>` 不能直接解 `.ohc`，逐段取『自包含 mp4』」，`:54` 的 src 是 `/api/media/collection/:jobId/segment/:seg`。这段字节来自**源文件切片**，不是 `.ohc` 容器 payload——这正是用户说的「仍然采用来源 blob 的源文件」。
- 第二条分叉在 schema=2 兼容读：`routes.rs:12160-12176` 对首字节 `0x7B` 解析外部 manifest，取 `item.file` 经 `resolve_item_path` 后 `serve_local_subrange(legacy_str, ...)`。旧 `.ohc` 文件仍会真实回源播放；这是**设计允许的只读兼容**，但用户没有被告知「你手上这个包是 schema=2」。
- 口径污染加剧误判：`transcode.ts:311` 注释仍写「生成虚拟索引 `.ohc`（零字节复制）」，`VirtualOhcPlayer.tsx:8-14` 仍写「schema=2 虚拟索引 / 零字节复制 / manifest 指向已有文件」，而 `ohc-format.md` 的现行真源是 schema=3 自包含容器。人读代码得出「本来就该读源文件」的结论，与规格相反。
- 结论：不能只改一个播放器 URL。必须先收口**唯一播放入口**：schema=3 恒以 `.ohc` 自身为源，schema=2 只在明确标注「兼容包」时按外部 file 读；入口 A/B 合并按 BUG-1209 的裁定执行。

### P4 — 完成定义与判据双重失守（新建治理单，引用 BUG-1210）

四条违规可逐条核对，不是泛泛的「逻辑换了」：

| # | 违规 | 真源 | 实证 |
|---|---|---|---|
| V1 | 设计档要求 `PackDialog` 五步 + 逐集覆盖 + 插件能力协商，代码一行未落地 | `ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md §4/§5/§6/§10` | `CollectionPackDialog.tsx:31-38,99-157` |
| V2 | 固定状态位未登记就编码，且 1:1 槽位显示说明句 | `status-presentation.md §4.1`、`status-slots.json` | `SeriesDetail.tsx:3312`；slots 只有 1 项 |
| V3 | 播放源契约与 `ohc-format.md` schema=3 真源相反 | `ohc-format.md`（`decided`）、`specs/feature-ohc.md` | `CollectionPlayer.tsx:9-15,54`；`transcode.ts:311`、`VirtualOhcPlayer.tsx:8-14` 注释 |
| V4 | 判据只验证「存在」，不验证用户可见形态与源字节，7/7 绿仍出错 | `automated-fix-executor.md §4` G3「反向证伪」、R04 | `verify_bug1208_ohc_marker.cjs C4/C5` 无任何文本/槽位断言 |

`BUG-1210` 评论 #0 已定性「局部（字节层）完成被当作整单完成」，#2 已由用户批量确认关闭；本次同样形态再次出现，说明当时只纠正了标签，未把「用户可见层全部落地 + 判据覆盖可见形态」写成不可绕过的闸门。

## §3 建号与查重结论

1. **不重复建号**：P1 归 `BUG-1209`（OPEN / `stage:分析`），只追加本次证据与「A/B 链路必须先裁定」的前置条件。
2. **已新建 3 条**：P2 归属标形态 = `BUG-1289`(aff3b7e)、P3 播放源未走 schema=3 = `BUG-1290`(074202f)、P4 完成定义/判据复发（治理单）= `BUG-1291`(7524aec)。均由 `scripts/gb_create.py` 在 `GITBUG_GRAPHQL=http://127.0.0.1:3658/graphql` 自动编号，`stage:记录`；第 1 点以评论形式追加到 `BUG-1209`(10ad6c5)。
3. **不自行关闭任何缺陷**：三条新单只推进到 `stage:记录`；修复后按 `bug-lifecycle.md` 走 `stage:完成` + `WAIT:USER`，`closed` 只由用户 bin 签收产生。
4. **本轮不改产品代码**：取证档 + 建号完成后，才按用户指定顺序逐 ID 走 G1→G4；P1 的 A/B 合并涉及方向裁定，命中执行器硬停点①，需用户拍板后才动代码。

## §4 自我证伪

- **可能错在「P3 的 OHC1 播放器是被误点的」**：若用户实际点的是 `VirtualOhcPlayer`，则后端 schema=3 分支本身正确，问题会退化为「看到的是旧 schema=2 包」或「刷新/缓存没更新」。判据必须真栈抓 `GET /ohc/segment/...` 与 `GET /api/media/collection/.../segment/...` 的实际请求，不能只靠源码推断。
- **可能错在「文案应显示 OHC」**：用户原话「没按规则显示"OHC"标」未指明是否保留数量。本档按固定状态位规则取「槽位文本 = OHC」；若用户要求保留计数，需在 G1 复述时纠正，且仍须先登记槽位。
- **可能错在「BUG-1209 完全覆盖 P1」**：1209 正文聚焦「打包设置」，本次第 1 点还包含「弹出没按需求实现」的交互流程（浮层/关闭/几何）。追加证据时须把 §5.1–§5.4 的交互契约一并列入，不能只追需求字段。
