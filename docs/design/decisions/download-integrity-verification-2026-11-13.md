---
status: decided
topic: download-integrity
module: engine+shell
date: 2026-11-13
decided-by: 用户 2026-11-13 第 4 条问询「下载可以续传了，现在问题是是否需要下载完成后的完整性检查，以及怎么检查？包括普通下载也需要考虑」。判据部分由仓内既有裁定（BUG-711 / 309 / 420 / 655 / 943 / 945）与现行代码事实直接确定，无需另行选型
decided-at: 2026-11-13
landed-in: 无（裁定档；本轮不改产品代码。两条实现缺口另立 git-bug BUG-949，按 §3 缺陷流程待用户按编号确认后动手）
superseded-by: —
scope: 下载完成后的完整性判据（三条正交问题）、普通下载与 TG/插件下载两条链路的现状与缺口、UI 语义、验收判据。不定义新端点、不新增状态词、不改数据库 schema
enforced-by: 规格＝代码前置。实现须同时对齐 `docs/standards/download-status.md §1`（完整性不是状态）与本文 §4；`docs/design/specs/feature-download.md §7/§13/§14` 是检索入口
ref: git-bug BUG-711 / 309 / 420 / 655 / 712 / 943 / 945 / 949；`docs/standards/download-status.md`；`docs/standards/download-api.md`；`docs/design/specs/feature-download.md`；`download-engine/crates/orig-core/src/engine.rs`；`download-engine/crates/orig-tg/src/grammers.rs`；`download-engine/crates/orig-daemon/src/activity.rs`；`download-engine/crates/orig-media/src/routes.rs`；`download-engine/crates/orig-media/src/hash_backfill.rs`；`tauri-shell/src/domains/download/DownloadDetailSheet.tsx`
---

# 下载完成后的完整性检查：判据、现状与最小改动（2026-11-13）

> **一句话答复**：需要，但**不是**新增一个「下载完再扫一遍」的校验阶段。
> 把「完整性」拆成三条正交问题逐条钉判据即可：现有代码已覆盖其中两条的大半，
> 真正缺的是 **TG 侧的完成长度闸门** 与 **普通下载「已校验」这个措辞的语义越界**。
> 续传落地（BUG-943 / 945 / 931）后这两处从「不显眼」升级为「会把短文件判成已完成」，必须补。

---

## 1. 三条正交问题（判据唯一真源）

「文件完整吗」不是一个布尔值，是三个互不等价的问题。混为一谈正是「已校验」被滥用的根因。

| # | 问题 | 判据 | 凭据来源 |
|---|---|---|---|
| **L** | **长度完整性**：落盘字节数是否等于源声明的总量？ | `actual_bytes == declared_total`，逐字节相等；`declared_total` 未知时**不得**算通过，只能报「长度未知」 | 源声明（HTTP `Content-Length` / TG `Document.size()`） |
| **D** | **内容指纹**：能否算出并留存本地 SHA-256？ | 完成后对最终文件顺序读算 `sha256`，算不出来即失败态，不许降级成看起来合法的假值 | 本地计算，与源无关 |
| **E** | **源侧期望摘要**：源是否给了期望摘要，且本地指纹与之一致？ | 只有在**源显式提供** `Content-MD5` / RFC 9530 `Digest` / 用户填的 `.sha256` 时才成立；比对不等即失败 | 源，不是本地 |

**命名裁定**（这句是全文最关键的约束）：

- **`L ∧ D ∧ E` 全成立** ⇒ 才能写「已校验」。
- **只有 `L ∧ D`** ⇒ 只能写「**已记录指纹（长度已校验）**」。此时我们只知道「长度对上了、算出了一个 hash」，
  **不知道**这些字节是不是源本来要给的那一批 —— 源少给一截但长度声明也跟着错、或源返回了长度相同的错误内容，
  本地 hash 都无法证伪。
- **`L` 不成立或 `D` 算不出** ⇒ 「未校验」，且任务不得进 `completed`。
- **ETag 一律不得当期望摘要**：可能是弱 ETag、可能与压缩/编码相关、可能只是版本戳。白名单之外不比对。

---

## 2. 现状取证（两条链路，逐条到代码行）

### 2.1 普通下载（orig-core → daemon → 下载明细 Sheet）

| 层 | 落点 | 现状 |
|---|---|---|
| 完成闸门 | `orig-core/src/engine.rs:464-478` | 全块 Done 后先取 `block_map.total`，与 `metadata().len()` 比对；`expected > 0 && actual != expected` ⇒ `OrigError::Integrity("length mismatch: expected … got …")`，**不产生 `Completed`**。BUG-711 已修，判据可靠。 ⇒ **L ✓** |
| 指纹 | `engine.rs:483-495`、`compute_sha256()` at `:657` | 长度过了才算 sha256；算不出即 `OrigError::Integrity("sha256 failed: …")`，明确禁止降级成 `sha256-compute-failed` 假值；随 `SseEvent::Completed.hash_sha256` 下发。 ⇒ **D ✓** |
| 落库 | `orig-daemon/src/activity.rs:101`（内存活体 `prog.hash_sha256`）、`:127`（库记录 `r.content_hash`）；`task_store.rs:116/125-143`（老库 ALTER 补列）、`:156/169` upsert | 完成指纹持久化，重启后仍在。BUG-711 的「只发事件不落库」已闭环 |
| 呈现 | `DownloadDetailSheet.tsx:191-203` `data-testid="download-integrity"` | `completed` 时二态：`hash_sha256` 有值 ⇒ 「已校验（前 12 位）」，无值 ⇒ 「未校验」 |
| **期望摘要** | 全仓 grep `Content-MD5` / `expected_digest` / `checksum` / `Digest` 于 `orig-core/src`：仅 `use sha2::{Digest, Sha256}` 一处命中 | **E ✗，且从未实现过**。仓内没有任何「源侧期望摘要」概念。 |

**结论**：普通下载的**工程动作是对的**（长度 + 指纹 + 落库 + 失败不伪造），
**语义表达是错的**：`L ∧ D` 被 UI 说成了「已校验」，而 `E` 恒不成立。这不是要再加一次校验，是**把话说准**。

### 2.2 TG / 插件下载（orig-tg → orig-media → 入库明细 Sheet）

| 层 | 落点 | 现状 |
|---|---|---|
| 期望总长 | `orig-tg/src/grammers.rs:1114-1119` | `total = Media::Photo(p).size() / Media::Document(d).size()` ⇒ `Option<u64>`，开流前已知（`p.set_total(t)` at `:1190`） |
| 续传起点 | `grammers.rs:2010-2025` `aligned_resume()`、`:2090-2098` | 只在**开流前**拒绝 `len > total`（旧残留与当前文件无关 ⇒ 删 `.part` 重来）；`len < total` 是合法续传态 |
| 字节计数 | `grammers.rs:1207` `let mut bytes: u64 = resume_from`、`:1262` `bytes += chunk.len()` | `bytes` 恒等于**已落盘总长度**（含续传前缀），可直接与 `total` 比 |
| 流结束 | `grammers.rs:1252-1253` `Ok(None) => break` → `:1290` `if !stalled { break; }` | **流提前 EOF 不会触发 idle 续传**，直接走收尾 |
| 收尾 | `grammers.rs:1299-1313` `finish_into_blob()` | **没有 `bytes == total` 断言**就 flush → 算 hash → `rename` 到 `<download_dir>/.blobs/ab/cd/<hash>`，并回 `content_hash: Some(…)` |
| 归仓 | `orig-media/src/routes.rs:4356-4370` | 有 hash 就 `mark_downloaded(...)` + `backfill_item_bytes_with_blob(...)` ⇒ 任务判已完成 |
| 指纹 | `grammers.rs:2000-2002`、`:2161-2180` | 内容寻址：**blob 路径本身就是 sha256**；续传路径为 BUG-655 全文重算一次，全新下载走零额外 IO 的流式哈希。存量平铺条目由 `hash_backfill.rs` 补算。 ⇒ **D ✓（且比普通下载更强：路径即指纹）** |
| 聚合视图 | `orig-daemon/src/activity.rs:825` | cache 侧 `content_hash: None`（诚实缺省：那是引擎侧 sha256 字段，TG 走另一条链路），但会被读成「TG 没校验」 |
| **期望摘要** | Telegram `Document` 不提供内容摘要，只有 `size` | **E 不适用**。MTProto 传输已认证，风险是**提前 EOF / 截断**，不是比特翻转 |

**结论（确定性缺口）**：TG 侧 **`L` 在收尾处缺失**。
`total` 已知、`bytes` 已知，但两者从不在完成时比对；`aligned_resume` 只管「起点超长」，不管「终点不足」。
于是「流提前 EOF + 没触发 idle 超时」这条路径会把一个**短文件** `rename` 成正式 blob、写 `content_hash`、判 `downloaded`。
BUG-943/945/931 让 `.part` 成为续传载体后后果更重：短 `.part` 不再被丢弃，而是会被当作「已完成的续传结果」归仓。

---

## 3. 为什么必须补，而不是「已经有 hash 了就够了」

1. `D`（本地指纹）回答的是「**这份字节的指纹是多少**」，不是「**这份字节全不全**」。
   给一截短文件算 sha256 同样能算出 64 位合法 hex，内容寻址 blob 同样能 `rename` 成功 —— 自洽但残缺。
2. 普通下载靠 `L` 挡住了这件事（BUG-711），TG 没有。两条链路判据不对等，
   同一个「已完成」在下载面板里代表两种可信度，正是 BUG-711 当初要消灭的「无法确定是否完成」。
3. 续传把「短文件」从异常态变成了**合法的中间态**，
   因此「什么时候允许 finalize」必须有一个显式、可测的终点条件，不能靠「流返回了 None」。
4. 反向看，**不需要**的是「下载完再整片读一遍做二次校验」：
   普通下载完成后已顺序读一次算 hash；TG 全新下载零额外 IO、续传路径已为 BUG-655 全文重算一次；
   再加一遍 = 双倍 IO 且零新增信息（`D` 已成立）。抽检读回 blob 与路径 hash 比对可作后台任务，不进完成关键路径。

---

## 4. 裁定与最小改动清单（实现按 BUG-949 走缺陷流程）

| # | 优先级 | 动作 | 代码落点 | 说明 |
|---|---|---|---|---|
| **A1** | 必做 | 完整性槽从二态改三态：`已校验（源摘要匹配）` / `已记录指纹（长度已校验）` / `未校验`；`data-verified` 扩成 `verified / fingerprint-only / unverified` 三值 | `DownloadDetailSheet.tsx:191-203` + `zh-CN.json` / `en-US.json` 双语 key | 语义校正，不动引擎。当前无源摘要 ⇒ 默认落「已记录指纹」。反向证伪：把文案装回二态必红 |
| **A2** | 必做 | `finish_into_blob` 之前加完成长度闸门：`total = Some(t)` 且 `bytes != t` ⇒ **不 flush / 不 rename / 不回 `content_hash`**，保留非空 `.part` 供下次续传，返回带 `expected/got` 的可重试错误；`total = None` ⇒ 如实标「长度未知」，**不得**当通过 | `grammers.rs:1299` 之前；`aligned_resume()` 单测邻位补终点条件单测 | 与 BUG-931「同条目内续传」语义一致：短文件应继续续传，不是被判完成。风险：`media_for_stream` 的 size 变体必须与 `total` 同源，先用单测钉住 `Photo/Document` 两种 media 再上闸门 |
| **A3** | 可选 | 源侧期望摘要：仅当显式拿到 `Content-MD5` / RFC 9530 `Digest` / 用户填 `.sha256` 时，在 `Completed` 前与 `hash_sha256` 比对，不等 ⇒ `OrigError::Integrity` | `orig-core/src/engine.rs` 完成段；`SseEvent::Completed` 增可选字段 | 白名单之外不比对；ETag 禁用。缺期望摘要时行为与今天完全一致，只是 UI 措辞按 A1 变准 |
| **A4** | 不做 | 不在每条完成路径新增「二次全片读校验」 | — | 见 §3.4，纯成本无新增信息 |
| **A5** | 必做 | 失败要可行动：完整性不通过时详情里给「从断点续传 / 重新下载」入口，不是只显示红字；完整性结论仍**只在条目详情**，不进状态列、不造第 7 个状态词 | `DownloadDetailSheet.tsx`；`docs/standards/download-status.md §1` | 守既有裁定「完整性校验不是状态」 |

**明确不改**：`download-status.md` 的 6 个状态词集合、`ActivityTask.status` 语义、
`content_hash` 字段含义、`media_item` / `engine_task` schema、`/api/activity` 与 `/api/downloads` 的合流契约。

---

## 5. 验收判据（须可反向证伪，FAIL + exit 1）

**普通下载**

1. 注入末块写短（`actual < expected`）⇒ 不产生 `Completed`、任务失败且错误文案含
   `length mismatch: expected … got …`；`download-integrity` 不出现「已校验」。
2. 无源期望摘要的正常完成 ⇒ 显示「**已记录指纹**（长度已校验）」+ 前 12 位 hash，
   **不得**显示「已校验」。
3. 注入 `Content-MD5` 且把内容改掉（长度不变）⇒ 比对失败、不进 `completed`（A3 落地后）。
4. 指纹计算失败（读盘 I/O 注入）⇒ 失败态，不得出现看起来合法的假 hash 值。

**TG / 插件下载**

5. 模拟流提前 EOF（`bytes < total`，且不触发 idle 超时）⇒ 不 `rename`、不 `mark_downloaded`、
   非空 `.part` 保留；下一次尝试从该偏移续传。
6. 恢复到 `bytes == total` ⇒ 才落 blob、才写 `content_hash`、才判完成。
7. `total = None`（媒体未给 size）⇒ 如实给「长度未知」，不得冒充校验通过。

**反向证伪（真 A/B，非 CSS 假牙）**

8. 装回无 `bytes == total` 闸门的旧收尾 ⇒ 判据 5 必须 FAIL。
9. 装回 `download-integrity` 二态文案 ⇒ 判据 2 必须 FAIL。
10. 有界等待、不用固定 sleep；每条判据都要有「被测前提在场」的前置断言（防打到空气恒绿）。

---

## 6. 关联

- **既有裁定**：git-bug `BUG-711`（文件完整性无法确认：长度 + sha256 落库）、`BUG-309`（内容寻址 blob / 无 hash 去重）、
  `BUG-420`（存量 hash 回填，`hash_file` 从死代码接上）、`BUG-655`（TG 断点续传 + 续传路径全文重算 hash）、
  `BUG-712`（`.part` 判空用内部持久计数）、`BUG-943`（retry 从偏移续）、`BUG-945`（按字节连续进度）、
  `BUG-931`（idle 同条目内续传）。
- **本轮实现缺口**：git-bug `BUG-949`（TG 完成长度闸门 + 普通下载完整性三态语义）。
- **强制标准**：`docs/standards/download-status.md §1`（完整性不是状态 / 禁造第 7 个词）、
  `docs/standards/download-api.md`、`docs/standards/ui-entries.md:130`（`download-integrity` 登记项）。
- **检索入口**：`docs/design/specs/feature-download.md §7`（字段）/ §13（验收）/ §14（缺口）。

---

## 7. 变更记录

- 2026-11-13 初版：回答用户第 4 条问询。把完整性拆成 L/D/E 三条正交判据；
  逐行取证普通下载与 TG 两条链路；确认普通下载 L/D 已覆盖、E 恒不成立且 UI 语义越界，
  TG 侧完成长度闸门缺失；给出 A1–A5 最小改动清单与 10 条可反向证伪判据。
  **本轮只写裁定档与同步导航，不改产品代码**（规格＝代码前置；实现按 BUG-949 走缺陷流程）。
