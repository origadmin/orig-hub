---
status: draft
author: 主理人（补标，未考据）
date: 2026-11-03
topic: governance
module: docs
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
---
# 审查：`/api/media/transcode/jobs` 接口边界与设计共识复核

- 日期：2026-11-03
- 对象：`download-engine/crates/orig-tg/src/transcode.rs` + `routes.rs:223-234` 注册 +
  `tauri-shell/src/api/transcode.ts`
- 关联：`docs/design/architecture/tg-plugin-decoupling-2026-10-30.md`（设计定稿/待实施，BUG-600/601/602）、
  `docs/bugs/BUG-754.md`、`docs/standards/module.md`
- 性质：设计/架构复核（文档，不改代码）

---

## 0. 结论先行

`/api/media/transcode/jobs` 在三个维度上违反了既定设计共识：

1. **模块归属越界（最关键）**：格式转换是**媒体库级能力**，却实现在 `orig-tg`（Telegram 采集插件）
   crate 内。其核心依赖全是媒体库写入路径（`AppState.store` / `upsert_media_item` /
   `file_items_into_series` / `resolve_managed_path`）。这直接撞上 **BUG-600（设计定稿）**
   的"媒体库迁出 tg store.db"裁定，且距该设计定稿仅 4 天就反向加深了耦合。
2. **概念与命名摇摆（实现摇摆）**：`/api/media/transcode/*` 路径族下并排住着两个**语义正交**的
   "transcode"——播放代理转码自愈（`/failures|/repair`）与格式转换成新文件（`/jobs`）。
   `routes.rs` 注释自己承认"路径同族是历史原因，语义以 `/jobs` 区分"。
3. **重复造轮子 + 状态不一致**：自写一份 ffmpeg 进程 spawn / `-progress` 解析 / 监督
   （`supervise`），与已有的播放转码泵 `transcode_pump` 平行；任务队列用进程内
   `Mutex<Vec<Slot>>` + 静态自增 id，**不持久化**——daemon 重启后队列蒸发、孤儿 ffmpeg 仍在写盘。

**根因**：项目长期缺一份**有约束力的模块归属清单**（哪一层拥有媒体库写入路径、ffmpeg 治理、
任务队列、播放代理），于是新能力按"代码碰巧在哪"就近落位，边界每次被重新诉讼并被越过。
这正是用户所说的"再次违反"——不是偶发，是缺治理机制的必然复发。

---

## 1. 接口当前职责盘点

端点四件套（来源 `routes.rs:223-234`、`transcode.rs:8058-8105`）：

| 端点 | 动词 | 实际副作用 |
|---|---|---|
| `GET /jobs` | 读 | 列进程内 `slots()` |
| `POST /jobs` | 建 + 启 | 校验 → 取 `media_item` → 查视频/本地/受管路径 → 解析 ffmpeg → `spawn` → 入队 |
| `POST /jobs/:id/cancel` | 取消 | 置终态 + 杀进程 |
| `DELETE /jobs/:id` | 删 | 清已结束任务（运行中拒绝） |

`supervise()`（`transcode.rs:553-674`）在成功路径上**当场**：
- `st.store.upsert_media_item("local", …)` 注册**新条目**（媒体库写入）；
- `st.store.file_items_into_series(&[i])` 把产物落成单集剧集（剧集归属写入）；
- 失败/取消则删半成品 + 记错误。

可见该端点/模块的**有效职责**是三层叠在一起：① 媒体库写入路径（建条目 + 组织剧集）+
② ffmpeg 进程编排 + ③ 一个易失任务队列。**单层动词单一原则在此被击穿**。

---

## 2. 越权分析（核心）

### 2.1 模块归属越界

- `transcode.rs` 物理上属于 `orig-tg`，但真实依赖与 Telegram 毫无关系：
  `resolve_ffmpeg_executable`（跨模块取 `routes.rs`）、`download_root()/library_root()`、
  `cache::resolve_managed_path`、`store.upsert_media_item`、`store.file_items_into_series`。
- crate 名 `orig-tg` = Telegram，却容纳了**整个媒体库**（`media.rs` 的 `upsert_media_item` 在
  `media.rs:3940`、`store.rs` 在 `lib.rs:31`、外加 `export.rs`/`organize.rs`/`transcode.rs`）。
  —— 媒体库（产品核心："主管理=核心媒体"）的实现地点与 crate 名完全背离。
- **撞设计定稿**：`tg-plugin-decoupling-2026-10-30.md` §2.1 / BUG-600 明令
  "媒体库迁出 tg store.db"，理由"媒体库是核心功能，不能因 tg 宕机失明"；§1 现状表已把
  "媒体库由 orig-tg 托管，tg 宕机媒体库整页失明（BUG-176）"列为硬伤。
  BUG-754（2026-11-03）却把更多媒体库写入代码写进 tg，**与定稿方向相反**。
- **撞前端分类**：`tauri-shell/src/nav/index.ts:36` 用户裁定
  "`transcode` 是插件域的一员而不是新一级分组"；`api/transcode.ts:2` 自述
  "格式转换插件 API（orig-tg 9877 …）"。即 UI 侧已把它当**独立插件域**，引擎侧却仍是
  **tg 的一个模块**——同一特征在两端分类自相矛盾。

### 2.2 概念与命名摇摆

`routes.rs:216-222` 的注释原文：
> "与上面的 `/transcode/failures|repair` **不是同一件事**：那两条是「播放代理转码失败的自愈」，
> 属播放链路；这里是把整片转成另一个文件，属插件能力。路径同族是历史原因（都叫 transcode），
> 语义以 `/jobs` 这一段区分。"

两个正交概念共享 `transcode` 一词、共享路径族，靠"路径最后一段"隐式区分——这正是用户反复批评的
"实现摇摆"：没有稳定词汇表，靠注释在代码里打补丁。

### 2.3 重复造轮子（ffmpeg 进程治理）

- `transcode.rs` 自带 ffmpeg spawn + `-progress pipe:1` 解析（`ProgressBlock::feed`）+ 监督
  （`supervise`）；`routes.rs` 已有播放转码泵 `transcode_pump`。
- `transcode.rs:1-8` 的模块注释专门写了一段"为什么不复用播放转码泵"，把"产物/生命周期/失败语义不同"
  当作分叉理由。但诚实的设计答案应是：**一个** ffmpeg 进程治理模块（arg 构造 + 进度解析 + 孤儿安全
  监督 + 失败诊断）被两处消费，而非各写一份、靠注释解释为何不同。两份实现必然漂移
  （arg 构造、失败语义、孤儿处理各自演进）。

### 2.4 状态管理越界 / 不一致

- 队列 = 进程内 `OnceLock<Mutex<Vec<Slot>>>` + 静态 `next_id()`（`transcode.rs:326-337`），
  **零持久化**。
- daemon 重启：任务记录蒸发，但**孤儿 ffmpeg 仍在写 `output_path`**；新进程对旧进程无 kill 句柄
  （句柄只在同进程 `slots` 内）。`supervise` 的 cancel-kill 仅在同一进程生命周期内有效。
- 而任务的**结果**（新 `media_item`）却是持久化的——"易失队列"与"永久副作用"不匹配，
  与 `AGENTS.md` §D7「启动期依赖失败必须显式失败 / 孤儿进程须治理」的精神相悖。
- 另：作业**无并发上限**（`start()` 直接 spawn，无信号量/配额），播放泵却有 K=4 纪律（§D3）。
  多任务并行转码可无约束占满整机。

### 2.5 单端点职责过宽

`POST /jobs` = 建 + 启合一（UI 便利可接受），但 `supervise` 又把**媒体库写入**（建条目 +
组织剧集）内联为其成功路径的副作用。媒体条目"如何算一条新条目"的判据应集中在媒体库模块一处
（呼应 `module.md` §4 单一真源），而非作为转码监视器的副作用散落。

---

## 3. 项目长期缺乏整体架构设计与统一实现规范（元层）

可证伪的证据：

1. **无"媒体库写入路径"归属清单**：`module.md` §4 单一真源列了分档谓词、路径出网形态等，但**没有**
   任何条目声明"`upsert_media_item` / 转码编排 / 任务队列 / ffmpeg 治理 归谁"。于是能力按
   `upsert_media_item` 所在位置就近生长 → 全挤进 `orig-tg`。
2. **`module.md` §5 准入形同虚设**：要求"先回答既有的哪个模块已经是它"——但"媒体库写入"没有正式
   归属，该问题无标准答案，每次靠临时裁决。
3. **定稿设计被旁路**：`tg-plugin-decoupling`（BUG-600/601/602）状态=设计定稿/待实施，
   但 BUG-754 仍把代码写进 tg。定稿未成为门禁。
4. **crate 名与职责背离无治理**：`orig-tg` 实为"媒体库 + 一切"兜底舱，此事长期处于"大家都知道但不修"
   的状态。

这正是"再次违反"的机理：没有绑定归属规范，每个新特征都重新诉讼边界并大概率输掉。

---

## 4. 重构建议（明确接口边界、消除摇摆）

> 按依赖顺序。R1/R4/R7 是低风险的边界声明与治理；R2/R3/R5/R6 是结构性归位，应与 BUG-600 协同。

### R1 — 重定接口职责声明（边界契约）
声明该端点的**唯一职责**：*"接收一个转码任务请求，把源视频转成目标格式的新文件，完成后登记为新
媒体条目。"* 其余（ffmpeg 解析、进程监督、条目注册、剧集组织、队列持久化）一律**不是本端点职责**，
必须下移或外移。写进 `routes.rs` 该段的 doc 注释 + `module.md` 单一真源。

### R2 — 模块归位（落地 BUG-600 方向，消除越界）
- **终态**：媒体库写入路径（`upsert_media_item` / `file_items_into_series` / `store`）迁到
  核心媒体服务/crate（daemon 自有），tg 只负责"TG 来源导入"。转码作业调用媒体服务，而非直写 tg 的
  store。
- **过渡（未全迁前）**：格式转换能力**不得**作为 `orig-tg` 的模块实现。至少二选一：
  (a) 抽出共享 crate/module（如 `media-transcode`），由 orig-tg 与未来媒体服务共同依赖；
  (b) 若暂留 tg，必须显式 `// TODO(BUG-600): move to media service` 标注，且 API 路径与 UI 分类
  已须反映"media"而非"tg"。
- **路径所有权**：URL 已是 `/api/media/transcode/jobs`（命名正确），问题在于**由谁路由**。
  收紧所有权：该路由应归属媒体服务路由器，而非 tg 的 `routes.rs` 表。

### R3 — 统一 ffmpeg 进程治理（消除重复）
新建唯一 ffmpeg 治理模块（如 `ffmpeg/runner.rs`，或并入 `ffmpeg_caps.rs`）：统一拥有
arg 构造（`build_args`，当前 2 处调用）、`-progress` 解析、孤儿安全监督（pidfile/锁 +
重启回收）、失败诊断（stderr tail）。播放泵 `transcode_pump` 与作业 `transcode.rs` 双双复用。
消除"为何不复用"的注释与漂移风险。

### R4 — 解决命名摇摆（词汇表固化）
让路径编码被注释掩盖的区分：
- 播放代理自愈 → 移出 `transcode` 词：归入播放/流链路命名空间
  （如 `/api/media/stream/transcode/repair` 或 `/api/playback/transcode/*`），它属播放链路而非"格式转换"。
- 格式转换作业 → 保留 `/api/media/transcode/jobs`（已是媒体级正确命名）。
- 约定：**`transcode` 一词不得用于两个正交操作**；一个路径段只承载一个概念。

### R5 — 任务队列持久化 + 孤儿进程治理（消除状态不一致）
- 任务记录（status / params / output_path / pid）落核心 store 或专用 jobs 表，撤掉进程内静态。
- daemon 启动时扫描孤儿 ffmpeg（pid 不存活 / 输出文件被锁）：重挂或清半成品——对齐 §D7 的
  "启动须显式失败/恢复"。
- 加并发上限（镜像 §D3 的 K=4 纪律），避免无约束占机。

### R6 — 拆分 `supervise` 职责（动词单一）
成功路径的 `upsert_media_item` + `file_items_into_series` 提炼为媒体库模块的显式函数
"register_transcoded_output"，由作业监督调用而非内联——保证"什么是新条目"的判据集中一处。

### R7 — 治理机制（防止"再次"）
- 把 `tg-plugin-decoupling` 从"定稿待实施"升级为**门禁**：任何在 `orig-tg` 内新增媒体库写入
  （`grep upsert_media_item` 越界）触发 review/CI 红灯。
- 在 `module.md` §4 单一真源补一行：**"媒体条目写入路径 / 转码编排 / ffmpeg 治理 / 任务队列 —
  归媒体服务（BUG-600 落地前暂寄 tg 并标注 TODO）"**，让 §5 准入有标准答案。
- 补一份**模块归属地图**（哪 crate 拥有：媒体库、ffmpeg 治理、任务队列、播放代理）——项目当前缺它，
  归属全靠"代码碰巧在哪"推断。

---

## 5. 验收判据建议（非恒绿）

- `grep -rn "upsert_media_item" crates/orig-tg` 随 BUG-600 落地**趋势归零**（越界写入清零）。
- ffmpeg 进程治理模块**仅 1 处**（grep 两个实现 → 1 个）。
- 不存在两个语义不同的 API 共用 `transcode` 一词。
- 任务队列 daemon 重启后存活（持久化 + 孤儿回收），由 `verify_*` 脚本断言。

---

## 6. 下一步

本文件为设计复核，**不改代码**（遵循本仓 doc-first / 默认只做文档纪律）。建议：

1. 据此登记一个**架构债追踪 BUG**（边界越界 / 命名摇摆 / 重复治理），挂接 BUG-600/601。
2. 优先落地 R7（归属地图 + 门禁），让 R2–R6 有目标与约束；R1/R4 可立即并入 `module.md`。
3. 待 BUG-600 给出媒体服务落脚点后，按 R2/R3/R5/R6 一次性归位。

需要我执行上述任一重构（先建归属地图与门禁，再动代码）时告知即可。
