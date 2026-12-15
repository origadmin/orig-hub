---
status: implemented
topic: media-library
module: engine
date: 2026-12-02
decided-by: 用户裁定（2026-12-02 WM6 / 2026-12-09 路线 A）
decided-at: 2026-12-09
landed-in: BUG-1230 候选表与三端点；BUG-1250 插件接入见 feature-watermark-detect-plugin.md
superseded-by: —
scope: BUG-1230 后端范围：水印候选表、雪碧图时间轴聚类、候选/裁定端点；OCR 路线 A 已定，接入规格见 feature-watermark-detect-plugin.md
enforced-by: 规格先行于代码；机器不判原厂/第三方、不写 verdict；裁定权 100% 在人
ref: BUG-1230(2327de3)；BUG-1085(7dc9d68)；BUG-1250；docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md §4.3/WM6
---

# 水印候选检测后端（功能设计书）

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 水印候选检测后端 |
| 入口组件 | 无（本轮零前端） |
| 关联文件 | `download-engine/crates/orig-media/src/schema.rs`、`routes.rs`、`orig-daemon/src/routes.rs` |
| 关联 BUG / 决策档 | BUG-1230 / BUG-1085 / `watermark-detection-plugin-assessment-2026-12-02.md` |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `WM6` | 判据：水印=长时间存在、字幕=短期；原厂/第三方人工判；插件只做候选列表化 | 决策档 §4.3；本文件 §6 | 2026-12-02 用户裁定 |
| `WM5` | 撤回「需人工提供样本/关键词」；证据从视频画面读 | 决策档 §4.2 | 2026-12-02 用户裁定 |
| `M5` | 纯读端点不得触发生成 | 决策档 §3；本文件 §1 不做 | 2026-11-30（BUG-1201） |
| `IMPL-1` | 「忽略」用候选表独立态 3，不与未裁定 0 混同；不写 `media_item` | 本文件 §4.1/§4.2/§6.3 | 2026-12-02 实现期消除「0 同时是未裁定与忽略」的歧义 |

## 1. 模块定位与边界

- **职责**：① 从雪碧图 manifest 读时间轴，把 OCR 文字候选按「文字+位置」跨格聚类并算持续时长/覆盖率；② 候选落库；③ 人工裁定写入 `watermarkVerdict`。
- **不做什么**：
  - **不改 ffmpeg / 不触发生成**：`/sprite/frame/:index` 与 `/sprite/meta` 是纯读端点（M5）。
  - **机器不判原厂/第三方、不自动写 verdict**：判定权 100% 在人（WM6）。
  - **零前端改动**：本单不含候选面板、设置入口（另出评估方案）。
  - **不参与筛选**：候选表只存证据，筛选仍走 `watermarkVerdict` 现有谓词。
- **单一真源**：时间判据阈值 `T_min` / `C_min` / 最小文字长度定义在本文件 §6.2 常量；候选表结构定义在 `schema.rs`。
- **分层归属**：`orig-media` crate（`schema.rs` 建表 + `routes.rs` 业务）；路由在 `orig-daemon/src/routes.rs` 注册。

## 2. 状态显示清单

本轮零前端，无界面显示项。后端返回的状态字段：

| # | 字段 | 含义 | 来源 | 条件 | 异常 |
|---|---|---|---|---|---|
| 1 | `spanSec` | 候选持续秒 = `(lastIndex-firstIndex)*interval` | 聚类计算 | 候选存在 | 单格 ⇒ 0 |
| 2 | `coverage` | 命中格数 / manifest.count | 聚类计算 | 候选存在 | count=0 ⇒ 0 |
| 3 | `verdict` | 候选表 0 未裁定 / 1 原厂 / 2 第三方脏 / 3 忽略 | 候选表 | 裁定后 | 未裁定 = 0；3 只在候选表，不写 item、不进筛选 |
| 4 | `decidedBy` / `decidedAt` | 裁定人/时间 | 候选表 | 人工裁定后 | 未裁定 / 忽略 = null |

## 3. 渲染规范

不适用（零前端）。

## 4. 数据来源与接口

### 4.1 新表 `media_watermark_candidate`

```
media_watermark_candidate(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  bbox_x INTEGER NOT NULL, bbox_y INTEGER NOT NULL,
  bbox_w INTEGER NOT NULL, bbox_h INTEGER NOT NULL,
  first_t INTEGER NOT NULL, last_t INTEGER NOT NULL,
  span_sec INTEGER NOT NULL,
  coverage REAL NOT NULL,
  frame_indices TEXT NOT NULL,     -- JSON 数组，证据
  verdict INTEGER NOT NULL DEFAULT 0,  -- 0 未裁定/1 原厂/2 第三方脏；3=忽略（IMPL-1，只候选表）
  decided_by TEXT, decided_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(item_id) REFERENCES media_item(id)
)
```

登记进 `schema.rs::MEDIA_RUNTIME_TABLES`（随库复制、不清零的审计数据），**不是 `MEDIA_TABLES`**——后者是「历史库逐表迁移校验」清单，加新表会打破「新库核心表数量」现状断言（`schema.rs:153-156` 的 `media_organize_snapshot` 同款教训）。**不新增 ALTER 历史链**。

### 4.2 端点

| 方法 | 路径 | 职责 |
|---|---|---|
| GET | `/api/media/items/:id/watermark/candidates?includeIgnored=false` | 纯读候选列表，按 `spanSec` 倒序；默认排除 verdict=3，`includeIgnored=true` 查回 |
| POST | `/api/media/items/:id/watermark/detect` | 触发检测：纯读 manifest 时间轴 + 逐格 OCR（引擎见 §7） + 聚类落候选；**无引擎按 I4 返回 503**，不静默空候选 |
| PATCH | `/api/media/items/:id/watermark/candidates/:cid` | body `{verdict: 0\|1\|2}`；唯一人工裁定入口，候选表与 `media_item.watermarkVerdict` 同事务写；写后广播 `MediaChanged` |
| DELETE | `/api/media/items/:id/watermark/candidates/:cid` | 忽略候选：候选表 verdict=3、清 `decidedBy/At`，**不写 item**、不进筛选（IMPL-1） |

全部在 `orig-daemon/src/routes.rs` 注册。GET 响应 `{ok,itemId,candidates:[...]}`；
PATCH / DELETE 响应带 `itemVerdictWritten`（分别 true / false），供前端核对是否真的写了媒体判定。

### 4.3 数据源

- 时间轴：`SpriteManifest`（`orig-media/src/routes.rs:7075-7088`）的 `interval` / `count` / `duration`。
- 帧：`/sprite/frame/:index` 同款纯读裁格逻辑（`:7592-7653`）。
- OCR：见 §7 待拍板。

## 5. 更新频率与刷新模型

- 检测是**用户显式触发**的 POST，不自动跑、不轮询（M5 纯读不得生成）。
- 候选落库后前端按需读；裁定是即时写。
- 重复检测：按 `(item_id, text, bbox)` 去重更新，不产生重复候选。

## 6. 状态语义与判据

### 6.1 时间判据（WM6）

```
firstT = min(frame_indices) * interval
lastT  = max(frame_indices) * interval
spanSec = lastT - firstT
coverage = |frame_indices| / count        # DB 证据列，保留不再作准入
frameCount = |frame_indices|              # 归并后命中帧数
候选入选 = text_len >= MIN_TEXT_LEN && frameCount >= MIN_HITS && spanSec >= T_min
```

字幕/片尾滚动字：单帧出现（frameCount<MIN_HITS）、span 短 ⇒ 自动排除。

> 2026-12-11 A 裁定：`coverage >= C_min` 已**退役为 DB 证据**，不再参与准入。
> 真实水印在画面逐帧可见，但 OCR 对角落艺术字逐帧命中率天然低（实测 5/100），
> 用覆盖率会把真水印全滤掉。改以「归并后命中帧数 + 首末跨度」代理「长时间存在」。
> 同时聚类把同一水印的 OCR 文字变体（`yeguodj.com`/`yeguodpcom`/`野栗短剧`/`野栗天茸剧`）
> 按归一化 LCS 比例 ≥0.5 归为一簇，否则各变体单帧永远准不进。见 §9。

### 6.2 常量（规格单一真源）

| 常量 | 初值 | 含义 |
|---|---|---|
| `T_min` | 30 秒 | 持续多少秒算「长时间存在」（保留） |
| `C_min` | 0.6 | 覆盖率阈值——**仅 DB 证据列兼容，不作准入**（A 裁定退役） |
| `MIN_HITS` | 2 | 归并后命中帧数下限（A 裁定，替代 C_min 准入） |
| `MIN_TEXT_LEN` | 2 | OCR 最小文字长度（滤噪点） |
| `LCS_SIM_MIN` | 0.5 | OCR 文字变体归并相似度阈值（A 裁定） |

### 6.3 不变量

- I1：机器绝不写 `watermarkVerdict=0/1/2`，只有 PATCH 人工裁定端点能写；DELETE 忽略态 3 只写候选表。
- I2：检测端点不调用 `ensure_sprite_manifest()`、不 spawn ffmpeg，只读既有 manifest。
- I3：候选表不参与 `GET /api/media/items?watermarkVerdict=` 筛选谓词。
- I4：无 OCR 引擎时返回带稳定 code `watermark-ocr-engine-unavailable` 的 503，不静默出空候选。

## 7. OCR 路线（已裁定）

路线 **A：独立检测插件**。`provides = ["watermark-detect"]`，插件自带本机回环 `[service]`，
宿主按能力名现读注册表并调用固定 `POST /watermark/detect`；插件只返回逐格文字命中，
宿主用 §6 时间判据聚类落候选。原厂 / 第三方仍 100% 人工裁定，机器不写 verdict。

契约、请求 / 响应、失败语义与前端日常路径见
[`feature-watermark-detect-plugin.md`](feature-watermark-detect-plugin.md)。
本规格保留候选表与三端点定义；「无插件」仍是带 `watermark-ocr-engine-unavailable` 的 503，
不静默出空候选。

## 8. 验收判据

- 静态：表 DDL 在 `CORE_DDL` 且登记进 `MEDIA_RUNTIME_TABLES`（**不在 `MEDIA_TABLES`**）、四个端点注册、忽略态 3 与三态正交、I1–I4 断言。
- 单测（A 口径）：`[0,1,2,9]`+interval=10 ⇒ span=90s、frameCount=4 ⇒ 准入（coverage 0.4 不再滤）；真实 5 帧 `[0,26,29,90,92]` ⇒ span=920s ⇒ 准入；单帧字幕 `[5]` ⇒ frameCount=1 ⇒ 排除；OCR 变体 `yeguodj.com`/`yeguodpcom`、`野栗短剧`/`野栗天茸剧` 归并，`HUANGHUO.TV` 不误并。
- 反向证伪（teeth，12 组）：改 `T_min` / 去命中帧判据 / 错登记表 / 删 DDL / 机器写 verdict / 摘裁定端点 / 静默空候选 / 检测触发生成 / 放过非法 verdict / 忽略写回 item / 候选表接进筛选 / 忽略态混同 0 ⇒ 各自 FAIL + exit 1。
- 实跑：`verify_bug1230_watermark_candidate_backend.cjs --teeth` 29/29 PASS；`verify_watermark_variant_merge.cjs --teeth` 12/12 PASS；`cargo test -p orig-media --lib watermark` 13/13 PASS。
- 登记 `tauri-shell/verify/MANIFEST.md`。

## 9. 2026-12-11 准入口径变更台账（A 裁定）

| 代号 | 结论 | 触发原话或时机 |
|---|---|---|
| `A` | 水印「长时间存在」改用「归并后命中≥2 帧 + 首末跨度≥30s」判定，coverage 退役为 DB 证据 | 用户 2026-12-11 选 A：放大后仅 5/100 帧读出真水印，coverage=0.05 仍被 0.6 全滤、链路不可用 |
| `A-merge` | 同一水印的 OCR 文字变体按归一化 LCS≥0.5 归为一簇（否则 5 变体各成单帧簇仍全滤）；不同水印不误并 | 用户 2026-12-11 选「按文字相似度归并簇」 |
| `A-scope` | 保持 WM6/BL2：机器只列候选+黑名单标识、人确认；归并只改候选形成，不写 verdict、不自动拦截 | 用户 2026-12-11 选「保持规格：识别+标识、人确认」 |

**闭环实证（真栈 daemon 19786 + 插件 19832，item 4332）**：新口径前 `candidates=0`；
变更后 `POST /api/media/items/4332/watermark/detect` ⇒ `candidates=52, hits=474`，
其中「野栗短剧」span=208s、3 帧落候选；加入黑名单「野栗短剧」后重读候选 ⇒
`blacklisted=true`、`matchedText="野栗短剧"`（实时派生、无需重跑 OCR）；删黑名单项后恢复。
验证产生的黑名单项与 52 条候选已清理，媒体库回到验证前状态。

**协同变更**：`orig-media` 是 daemon/tg 共用 crate，代码改动后须重编 `bin/orig-daemon.exe`
与 `bin/orig-tg.exe` 并同步 `tauri-shell/src-tauri/target/release/`，否则真栈仍跑旧口径。
本轮曾因只更新 `bin/`、从 `tauri-shell/src-tauri/target/release/` 启动旧 daemon 而复现
「源码改了没送到运行物」的假红，已纠正。

## 10. 人工补录与纠正（BUG-1377）

### 10.1 证据字段

候选表在既有 OCR 证据外新增三列：`source TEXT NOT NULL DEFAULT 'ocr'`、`confidence REAL NOT NULL DEFAULT 0`、
`original_text TEXT`。新库写入 `CORE_DDL`，旧库由 `migrate()` 逐列 pragma 探测后 ALTER，不并入建表批。

- `source`：`ocr` = 机器识别；`manual` = 人工补录或纠正。机器通道永远不写 `manual`。
- `confidence`：0–100 有限数，人工录入；OCR 候选默认 0 表示未知，不冒充机器概率。
- `original_text`：纠正前的原识别文字；自然识别候选为 `null`。

候选视图下发 `source` / `confidence` / `originalText`；`blacklisted` / `listState` 仍按修正后的 `text`
与当前名单实时派生，不落候选表。人工候选在列表排序中置前，避免落在滚动区外。

### 10.2 端点与写入边界

| 方法 | 路径 | 行为 |
|---|---|---|
| POST | `/api/media/items/:id/watermark/candidates/manual` | body `{text, confidence}`；只写候选表；重复文字按 `blacklist_fold(text)` 更新已有候选可信度。 |
| PATCH | `/api/media/items/:id/watermark/candidates/:cid` | 可选 `{text, confidence}` 只改证据；可选 `{verdict}` 沿用原人工裁定事务写 item。 |

- 空文字、纯标点、非数字、NaN、越界 confidence 返回 422；不落库、不广播成功。
- 同一条目内纠正成已有文字时合并到既有候选，删除被纠正的原候选行，保留 `originalText` 证据。
- 补录/纠正响应 `itemVerdictWritten: false`；只有携带合法 `verdict` 才写 `media_item.watermark_verdict`。
- 可信度只作展示与排序证据，不参与候选准入、名单派生或 verdict 自动判定（WM6 / BL2 / BL15 不变）。

### 10.3 界面与验收

媒体库条目编辑候选区提供固定锚点：`watermark-manual-text`、`watermark-manual-confidence`、
`watermark-manual-add`、`watermark-candidate-correct`、`watermark-candidate-correct-text`、
`watermark-candidate-correct-confidence`、`watermark-candidate-correct-save`、`watermark-candidate-original`。
补录/纠正成功只刷新候选列表，用户仍用既有三按钮裁定 verdict。

验收：旧库三列迁移与幂等、纯函数合法/非法输入、`blacklist_fold` 幂等合并、补录/纠正不写 item verdict、
静态 teeth 装回旧契约必红、真浏览器补录 `xunse.org` 与纠正 `xuns e.org` 可见；构建与文档门禁通过。
