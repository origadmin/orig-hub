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
# 格式转换重设计·可实施标准（BUG-756/757/758/759/760/761）

- 日期：2026-11-03
- 性质：**可实现标准文档**（接口契约 + 模块归属 + 调度模型 + UI 信息架构 + 样式标准）
- 输入：`docs/design/decisions/transcode-jobs-boundary-review-2026-11-03.md`（边界复核）、
  BUG-756…763、`docs/standards/data-refresh.md`（A/B 刷新裁定，绑定约束）、
  `docs/standards/style.md` / `page-structure-standard.md` / `module.md`
- 用户裁定（2026-11-03）：① 体积预估 = **采样试编码**（A 案）；
  ② 硬解 = **默认继承设置 + 面板可覆写**；③ 并发 = **希望并行，资源充足时自动推测**。

---

## 0. 当前设计问题确认（用户三问的答案）

| 维度 | 结论 | 实证 |
|---|---|---|
| **接口有没有问题** | 有，四处 | ① `POST /jobs` 建+启合一且立即 spawn（无 queued 语义）；② `transcode` 一词承载两个正交语义（播放自愈 `/failures|/repair` vs 格式转换 `/jobs`），靠注释区分；③ 缺预估/重试/清队端点，批量只能逐条 POST；④ 无并发上限，端点契约缺 `queued` 状态的调度语义 |
| **内容有没有越权** | 有，核心越权 | 格式转换实现在 `orig-tg` crate 内，成功路径内联媒体库写入（`upsert_media_item` + `file_items_into_series`）——违反 BUG-600「媒体库迁出 tg」定稿；UI 侧已按独立插件域分类（`nav/index.ts:36`），引擎侧却是 tg 模块，两端分类自相矛盾 |
| **模块化有没有问题** | 有，三层 | ① ffmpeg 进程治理重复实现（`transcode.rs` 自带 spawn/进度/监督，与播放泵 `transcode_pump` 平行漂移）；② `supervise` 三层职责叠加（媒体库写入 + 进程编排 + 易失队列）；③ 队列进程内 `Mutex<Vec<Slot>>` 零持久化，daemon 重启队列蒸发、孤儿 ffmpeg 仍在写盘 |

细节见复核文档 §2；本档不重复论证，直接给可实施终态。

---

## 1. 模块归属与边界（R2/R3/R6/R7 落地形态）

### 1.1 归属声明（写入 `docs/standards/module.md` §4 单一真源）
- **媒体条目写入路径 / 转码作业编排 / ffmpeg 进程治理 / 转码任务队列**
  → 终态归媒体服务（BUG-600）；落地前**暂寄 orig-tg** 并强制标注
  `// TODO(BUG-600): move to media service`（迁移时整块搬，不再散改）。
- `transcode.rs` 顶部 doc 注释补边界声明：「本模块唯一职责 = 接收转码任务请求，
  把源视频转成目标格式的新文件并登记为新条目。ffmpeg 解析/进程监督/条目注册判据/
  队列持久化下移至专属模块。」

### 1.2 ffmpeg 治理统一（R3）
- 新建 `ffmpeg/runner.rs`（与 `ffmpeg_caps.rs` 同族）：唯一拥有
  arg 构造（`build_args`）、`-progress pipe:1` 解析、孤儿安全监督（stderr tail、
  kill 语义）、失败诊断。
- 消费方两个：播放泵 `transcode_pump`、转码作业调度器。**不允许第三份 spawn 实现**。

### 1.3 `supervise` 拆分（R6）
- 成功路径内联的 `upsert_media_item` + `file_items_into_series`
  提炼为媒体模块显式函数 `register_transcoded_output(store, …)`——
  「什么算一条新条目」判据集中在媒体库模块一处，作业监督只调用。

### 1.4 命名收敛（R4）
- 播放代理自愈 → 移出 `transcode` 词：迁往 `/api/media/stream/transcode/repair`
  命名空间（播放链路）。
- 格式转换作业的控制端点（建/取消/重试/清队）**必须走插件控制代理**（`/api/downloads/:id?action=` 或 `/api/plugin/control`，§1.6），不得另立 orig-tg 自有 `/api/media/transcode/jobs` 族（BUG-764）。
- 规范：**一个路径段只承载一个概念**，`transcode` 在 `/stream/` 前缀下只指播放代理。

### 1.5 绑定约束：插件路径 + 共享行渲染（不可违反，BUG-764）

- 格式转换是 `binary` 型插件（已在 `PLUGINS` 注册 `id:"ffmpeg"`，`routes.rs:1214`），**必须走 §1.6 插件路径**：
  队列/并发由 **daemon 统一编排**，转码任务行经 `activity.rows` 内联差分推到前端 store，
  前端用统一 `ActivityTask` 行模板（`kind:"ffmpeg"`）渲染。
- 禁止（当前实现全部命中，即 BUG-764 实证）：
  ① 在 orig-tg 另立 `/api/media/transcode/jobs` + `/queue` 轮询端点（`data-refresh.md` §4.6「前端零新端点」）；
  ② `TranscodePanel` 自建行卡（应复用下载行模板 `IngestGroupRow`/`useIngestGroups`）；
  ③ orig-tg 内 `Mutex<Vec<Slot>>` 自管队列（队列归 daemon，§1.7.1）。
- 即使逻辑暂寄 orig-tg，数据面也必须经统一 `activity.rows` 出境；落地前必须先补 M-P2 地基：
  daemon 侧把 ffmpeg 转码行接入 `activity`（pull `GET /api/plugin/tasks` 聚合 或 转码管理器 push 差分），
  否则前端无第二通路、只能退化轮询（即 BUG-763 根因）。

---

## 2. 接口契约（一动词一端点；非法/空 422）

> **绑定约束（覆盖本表，优先级高于下方各行）**：全域数据刷新裁定
> `docs/standards/data-refresh.md`（2026-10-29 ruling，判定钉死）。转码任务行属**离散事件型**，
> **经 SSE `activity` B 通道推送、前端读 store，不得新增轮询端点**（§4.6「前端零新端点」）；
> 配置类（`queue`）**进入域单次拉取 + 用户动作后刷新一次**，禁止 `setInterval` 轮询
> （§0.1/§0.4，频率上限 5s）。下列 GET 行的「读」语义一律改为「SSE 推送 / 单次拉取」，
> 不再作为轮询源。违反即回归，登记 BUG-763。

| 端点 | 动词 | 语义 | 变化 |
|---|---|---|---|
| `GET /api/media/transcode/jobs`（**撤销轮询端点**） | — | 任务行经 SSE `activity` 推送（data-refresh §4.6，BUG-763），前端读 store，**零新端点** | 持久化后重启存活 |
| `POST /api/media/transcode/jobs` | 建 | 校验 → **入队（queued）**，不立即 spawn | 调度器负责起跑 |
| `POST /api/media/transcode/jobs/:id/cancel` | 取消 | queued 直接终态；running 杀进程+清半成品 | 不变 |
| `DELETE /api/media/transcode/jobs/:id` | 删 | 清已结束任务 | 不变 |
| `POST /api/media/transcode/jobs/:id/retry` | 重试 | 仅 failed/canceled 可重试，复用参数快照 | **新增** |
| `POST /api/media/transcode/jobs/clear-finished` | 清 | 删除全部 done/failed/canceled 记录 | **新增** |
| `POST /api/media/transcode/estimate` | 推 | 采样试编码 → 预估体积/码率（§4） | **新增** |
| `PATCH /api/media/transcode/queue` | 配 | `{ concurrency: "auto" \| n }`（1..=4）；其读端 `GET /queue` 仅**进入域单次拉取 / PATCH 后刷新**（data-refresh §0.1/§0.4，BUG-763），禁止轮询 | **新增** |

- 任务状态机：`queued → running → done | failed | canceled`，**queued 由调度器兑现**。
- `TranscodeJob` 增字段：`eta_sec`（调度器按 speed 推导）、`estimated_bytes`
  （estimate 写入，任务卡展示）、`pid`（孤儿治理用）。

## 3. 调度器与并发（裁定③：自动推测并行）

- **资源类**：`hw`（NVENC 系）与 `sw`（软编）两档。
- **auto 推测**（默认）：
  - hw 槽位 = NVENC 探测命中 ? 2 : 0（消费级 GPU 会话数 ≥3，留 1 给播放泵）；
  - sw 槽位 = 1（软编吃满 CPU，并行只互相拖慢）；
  - 播放泵永远有资源优先权（作业让路：播放开始时 hw 作业可暂不派新帧——首版只做
    「播放泵优先派队列」，不做运行中抢占）。
- `PATCH queue` 可覆写为固定 1..=4；覆写值不跨越 hw 探测硬上限
  （探测不到 NVENC 时 hw 请求 422）。
- **持久化**：jobs 表落 store.db（暂寄 tg，随 BUG-600 迁）；启动期孤儿回收：
  扫描 `running` 记录 → pid 不存活/输出被锁 → 清半成品置 `failed`（对齐 §D7）。

## 4. 推导能力（裁定①：采样试编码；BUG-758）

- `POST estimate`：ffprobe 读源（时长/码率/分辨率/编码）→ 取 3 段各 5s 的
  代表性片段（10%/50%/90% 位置）按目标参数实编 → 样本体积按时长外推
  （音频轨精确计算）→ `{ estimated_bytes, estimated_bitrate_kbps, sample_count,
  method: "sample" }`。误差标称 ±15%，UI 必须带「预估」字样。
- **推荐规则**（同端点返回 `recommendation`）：
  - 源码率 ≤ 4 Mbps 且 H.264/AAC → `no_need`（无需转码，直出理由）；
  - 高码率/HEVC 源 → `compress`（hevc_nvenc 命中 ? NVENC : libx265 + 档位 CRF）；
  - 兼容诉求（容器/编码不兼容探测）→ `compatible`。
- 成本护栏：采样期间不阻塞队列；NVENC 采样秒级，软编 x265 数十秒——
  estimate 请求 202 + 轮询同任务记录（复用 jobs 表，`kind: "estimate"`）。

## 5. UI 信息架构（BUG-756/760）与样式标准

### 5.1 页面结构（对照 `page-structure-standard.md`）
```
┌ ContextBar：格式转换（唯一标题）
├ [未就绪时] ffmpeg 处置框（BUG-760）：原因 + 「打开 ffmpeg 设置」+「重新检测」
├ 主栏（全宽）＝ 转换任务流
│   ├ 工具行：[选择片源去转换]（主按钮） · [清空已完成] · 并发徽标「自动 · 硬件×2 / 软件×1」
│   └ 任务卡列表（全宽卡片，复用 download-row 的行卡骨架）
└ 折叠区「参数与预设」：4 预设按钮一行 + 「高级」展开（编码器/CRF/分辨率/容器/音频/
  硬解覆写）；命令预览收进「高级」底部
```
- **就绪态不渲染任何 ffmpeg 状态卡**（DOM 无 `transcode-ffmpeg-status`）；
  版本号仅出现在「高级」折叠区一行灰字。
- 未就绪处置框：warning 色（`border-warning/40 bg-warning/10`），阻断入队，
  与 TG 不可用处置框同一交互形态（banner + 动作按钮，非仅文案）。

### 5.2 任务卡样式标准（对照 `style.md` tone 约定）
- 卡骨架：`rounded-md border border-border-subtle bg-surface-0 px-3 py-2`；
  行 1 = 标题（truncate）+ 状态词（tone：done=success / failed=danger /
  queued|running=muted）+ 动作（取消/重试/移除）。
- 行 2 = Progress（running=accent animated，done=success）。
- 行 3 = 指标行（`text-[10px] text-muted`）：`百分比 · 已转/总时长 · 倍速 ·
  ETA 剩余 mm:ss · 预估 ≈ X MB`（有 estimate 时）。
- 行 4 = 产物链接（done：跳转新条目）或错误尾（failed：stderr tail，限高滚动）。

### 5.3 选择器标准（BUG-759）
- 弹窗 ≥640px：筛选条（编码 / 分辨率 / 体积阈值）+ 全选过滤结果 +
  默认按体积降序 + 行尾显示「源码率 · 预估转后体积」（estimate 批量可关）。
- 媒体库卡片/分集行菜单新增「转码」（带当前预设直接入队，不弹面板）。

### 5.4 testid 清单（验收锚点）
`transcode-panel` / `transcode-remediation`（处置框）/ `transcode-pick-source` /
`transcode-queue` / `transcode-job-*` / `transcode-job-retry-*` /
`transcode-clear-finished` / `transcode-concurrency` / `transcode-presets` /
`transcode-advanced`（折叠）/ `transcode-command`（高级区内）/ `transcode-estimate-*`。
改动任何旧 testid 前先 `grep -rl` 全量迁移验收脚本（BUG-604 铁律）。

---

## 6. 分期实施与验收

| 期 | 内容 | 验收判据（非恒绿） |
|---|---|---|
| P0 | 调度器+持久化+孤儿回收（BUG-759 引擎侧 / BUG-761 R5）、ETA、retry/clear 端点 | 批量入队 5 个实测同时 running = 上限；daemon 重启后队列存活且孤儿被回收；`cargo test` 调度器单测 |
| P1 | IA 重排（756）+ ffmpeg 处置框（760）+ 硬解继承（757）+ 选择器/媒体库直转（759 壳侧） | 就绪态无状态卡（DOM 断言）；hwaccel=off 时命令无硬解参数、auto 时有（反向证伪）；媒体库直转入队可核；CDP 截图自看 |
| P2 | estimate 端点 + 推荐行（758）+ ffmpeg/runner 统一（761 R3/R4/R6） | 预估 vs 实测偏差 ≤20%；`grep` ffmpeg spawn 实现仅 1 处；播放自愈路径迁移后旧路径 404 断言 |

- 依据规则：新断言验牙（装回旧实现必败）；UI 改动 CDP 真实截图自看；
  verify 脚本入 MANIFEST；引擎改动 `sync-sidecars.sh` + 先停栈再 build release。

- **BUG-763（2026-11-03）**：P0/P1 落地的 `GET /jobs` + `GET /queue` 轮询端点违反
  `data-refresh.md` §0.1/§0.4/§4.6，须按本档 §2 绑定约束归位——即时止血：撤 `TranscodePanel`
  的 `setInterval`（每 1.5s 同拍打两请求）；根因归位：转码任务行经 SSE `activity` B 通道推送
  （orig-tg → daemon → `rows`），前端读 store，**撤销两个轮询端点**（保留 POST/PATCH/DELETE 动作端点）。
