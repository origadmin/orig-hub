---
status: decided
topic: media-library
module: engine+plugin+shell
date: 2026-12-09
decided-by: 用户裁定（2026-12-02 WM6 / 2026-12-09 复报后的路线裁定）
decided-at: 2026-12-09
landed-in: pending
superseded-by: —
scope: BUG-1250 水印识别剩余链路；独立检测插件契约、宿主接入、候选日常路径；不把原厂/第三方判定权交给机器
enforced-by: 规格先行于代码；机器只列候选；插件不得写 verdict；纯读雪碧图、不触发生成
ref: BUG-1250；BUG-1085；BUG-1230；docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md §4.3；docs/design/specs/feature-watermark-candidate-backend.md
---

# 水印检测插件接入（功能设计书）

## 0. 元数据

| 项 | 值 |
|---|---|
| 功能域 | 媒体库 / 水印判定 |
| 用户入口 | 媒体库 → 条目编辑 →「水印候选」区 |
| 后端入口 | `POST /api/media/items/:id/watermark/detect` |
| 插件入口 | `provides = ["watermark-detect"]` + `[service] base_url` |
| 关联文件 | `orig-media/src/state.rs`、`orig-media/src/routes.rs`、`orig-daemon/src/main.rs`、`tauri-shell/src/api/media.ts`、`tauri-shell/src/components/media/ItemEditDialog.tsx` |
| 关联 BUG | BUG-1250（识别死链）、BUG-1085（首报）、BUG-1230（候选表与裁定端点） |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发时机 |
|---|---|---|---|
| `WM6` | 水印＝长时间存在，字幕＝短期；原厂/第三方由人判断；插件只列表化候选 | 决策档 §4.3；本文 §6 | 2026-12-02 用户裁定 |
| `WM8` | 路线定为 A：独立检测插件，不往 daemon 塞 OCR 重依赖 | 本文 §1 / §4 | 2026-12-09 复报后裁定，不再出选择题 |
| `WM9` | 识别能力是插件责任；宿主只保证契约、聚类、落候选、上屏、裁定收敛 | 本文 §5–§8 | 2026-12-09 |

## 1. 模块定位与边界

- **职责**：① 定义 `watermark-detect` 插件契约；② 从已落盘雪碧图纯读取帧时间轴，调用已启用插件拿逐格 OCR 命中；③ 宿主按「文字 + 位置」跨格聚类并算 `spanSec` / `coverage`；④ 候选落 `media_watermark_candidate` 并在媒体库日常路径可见；⑤ 人工裁定走既有 PATCH/DELETE 端点。
- **不做**：
  - 不判定原厂 / 第三方，不自动写 `media_item.watermark_verdict`；
  - 不调用 `ensure_sprite_manifest()`、不 spawn ffmpeg（M5 / I2）；
  - 不在 daemon 内嵌 OCR 库、不按插件 id 分支；
  - 候选表不参与 `GET /api/media/items?watermarkVerdict=` 筛选谓词（I3）。

## 2. 状态显示清单

| # | 状态 | 显示位置 | 来源 | 异常口径 |
|---|---|---|---|---|
| 1 | 未检测 / 未配置插件 | 条目编辑「水印候选」区 | 检测端点返回码 | 显示 `watermark-ocr-engine-unavailable` 的可操作提示，**不得写「无水印」** |
| 2 | 检测中 / 检测失败 | 同上 | 按钮 busy / 错误文案 | 502 / 504 原样说明插件不可达或超时 |
| 3 | 候选列表 | 同上 | `GET .../watermark/candidates` | 按 `spanSec` 倒序；无候选显示「未找到候选」，不是「无水印」 |
| 4 | 三态裁定 | 候选行按钮 | `PATCH .../candidates/:cid` | 写回 `watermarkVerdict`，筛选即时收敛 |
| 5 | 忽略候选 | 候选行按钮 | `DELETE .../candidates/:cid` | 只写候选表 verdict=3，不写 item、不进筛选 |

## 3. 渲染规范

- 入口固定在 `ItemEditDialog`，与标题 / 内容类型 / 水印判定同屏；不为候选新建另一层弹窗。
- 候选行必须同时展示：文字、位置、首次秒、末次秒、持续秒、覆盖率。
- 每行三个动作：标原厂 / 标第三方脏 / 忽略；复用 `watermarkVerdictLabelKey` 文案。
- 空态文案区分「未检测」「无候选」「未配置插件」，禁止折叠成「无水印」。

## 4. 插件契约

### 4.1 清单

```toml
id = "watermark-detect"
label = "水印检测"
provides = ["watermark-detect"]
kind = "service"

[service]
base_url = "http://127.0.0.1:19812"
timeout_ms = 30000
```

`base_url` 必须过 `validate_service_base_url()`：仅回环、无路径 / 查询 / userinfo。启用但无 service 的插件不参与检测；注册表读失败必须报宿主 500，不能伪装成「没插件」。

### 4.2 请求

`POST {base_url}/watermark/detect`

```json
{
  "itemId": 12,
  "spritePath": "<download_root>/.orighub/sprites/<key>.jpg",
  "interval": 10,
  "cols": 10,
  "rows": 3,
  "count": 30,
  "tileW": 384,
  "tileH": 216,
  "frameIndices": [0, 1, 2, 3, 4]
}
```

插件只读 `spritePath`，按 `cols / rows / tileW / tileH` 裁格。宿主已保证文件存在（纯读 manifest 时同步校验 jpg），插件不得触发生成。

### 4.3 响应

```json
{
  "ok": true,
  "pluginVersion": "0.1.0",
  "hits": [
    {
      "frameIndex": 0,
      "text": "example.site",
      "bboxX": 8,
      "bboxY": 196,
      "bboxW": 72,
      "bboxH": 14,
      "confidence": 0.91
    }
  ]
}
```

- `hits[].text` 去空白后长度必须 ≥ `WATERMARK_MIN_TEXT_LEN`。
- 坐标以单格左上角为原点，单位为像素。
- 响应体**不得包含 `verdict` 字段**；宿主解析结构里也不定义该字段，机器裁定不可表达。
- 插件失败 / 超时由宿主映射 502 / 504；没有已启用插件时保留 503 稳定码 `watermark-ocr-engine-unavailable`，绝不静默空候选。

## 5. 数据来源与生命周期

1. 用户显式点「检测」→ `POST /api/media/items/:id/watermark/detect`。
2. 宿主纯读 SpriteManifest 与 jpg；失败按既有 `sprite not generated yet` 提示，不触发生成。
3. 宿主从注册表按能力名拾取 `enabled && provides contains watermark-detect` 的插件，不认插件名。
4. 插件返回逐格 OCR 命中；宿主聚类：`key = trim(text) + quantize(bbox, 8px)`，收集 frameIndices。
5. 每簇调用 `watermark_span()` 与 `watermark_candidate_admits()`；达标者 upsert 候选表。
6. 用户逐条裁定；PATCH 同事务写候选与 `media_item`，DELETE 只写候选忽略态。

## 6. 状态语义与判据

- `spanSec = (max(frameIndex) - min(frameIndex)) * interval`
- `coverage = |frameIndices| / count`
- 入选条件：`spanSec >= 30 && coverage >= 0.6 && text.len >= 2`（常量真源在 `feature-watermark-candidate-backend.md §6.2`）。
- 忽略态 3 只存在候选表，正交于 item 三态。
- 重复检测按 `(item_id, text, bbox)` 更新证据，不产生重复候选；保留已人工裁定的 verdict。

## 7. 接口与前端动作

| 方法 | 路径 | 前端函数 |
|---|---|---|
| GET | `/api/media/items/:id/watermark/candidates` | `listWatermarkCandidates` |
| POST | `/api/media/items/:id/watermark/detect` | `detectWatermarkCandidates` |
| PATCH | `/api/media/items/:id/watermark/candidates/:cid` | `decideWatermarkCandidate` |
| DELETE | `/api/media/items/:id/watermark/candidates/:cid` | `ignoreWatermarkCandidate` |

前端裁定成功后更新本地 `watermarkVerdict` 与候选列表，并触发 `notifyMediaChanged()`，与既有筛选链同源收敛。

## 8. 验收判据

- **L1 单测**：时间判据与聚类纯函数；短期字幕不入候选；阈值边界；同簇去重。
- **L2 静态**：`provides` 含 `watermark-detect`；检测函数含插件调用且不再恒 503；响应 DTO 无 verdict；检测函数不写 `watermark_verdict`；前端四个 API 函数与候选区 testid 存在。
- **L3 反向证伪**：删插件调用 / 插件 response DTO 加 verdict / 检测函数写 item verdict / 前端候选区删掉 / 裁定改成本地假写，对应判据必须 FAIL + exit 1。
- **L4 真栈**：以显式测试插件跑「检测 → 候选 >0 → UI 可见 → 人工裁定 → 筛选收敛」；未配置插件时 503 code 稳定且界面不显示「无水印」。
- **判据脚本**：`tauri-shell/verify/verify_watermark_ocr_plugin.cjs`，登记 `tauri-shell/verify/MANIFEST.md`。

## 9. 不变量

- I1：机器不写 `watermarkVerdict`。
- I2：检测纯读雪碧图，不触发生成。
- I3：候选表不参与筛选谓词。
- I4：无插件不静默空候选。
- I5：候选 UI 空态不得说「无水印」。

## 10. 失败语义

| 失败 | HTTP | 前端表现 |
|---|---|---|
| item 不存在 | 404 | 常规错误提示 |
| 雪碧图未生成 | 404 | 「先生成浏览图」提示 |
| 注册表损坏 | 500 | 显示宿主读取失败原因 |
| 无启用插件 | 503 | 显示未配置检测插件，不显示无水印 |
| 插件不可达 / 超时 | 502 / 504 | 显示插件地址与原因 |
| 插件响应非法 | 502 | 显示契约错误，不落候选 |

## 11. 更新频率

- 检测仅用户显式触发，不轮询、不自动跑。
- 候选列表在打开条目编辑时读一次；裁定后局部刷新。
- 插件注册表每次检测现读，让装 / 卸 / 启停立即生效。

## 12. 迁移与兼容

- 存量候选表、三态筛选、人工标记入口零迁移。
- 未装插件的现有环境行为从「恒 503 骨架」变为「同码 503 + 明确未配置原因」，不制造假候选。
- 既有 `watermarkVerdict` 非零但 `has_watermark=false` 的存量已由 BUG-1250 上一轮 PATCH 修复。

## 13. 反向证伪清单

| 编号 | 改坏动作 | 必红判据 |
|---|---|---|
| T1 | 删除插件调用，恢复恒 503 | L2 检测函数含插件调用 |
| T2 | 响应 DTO 暴露 verdict | L2 DTO 无 verdict |
| T3 | 检测函数写 item verdict | L2 检测函数不写 verdict |
| T4 | 前端删候选区 | L2 testid 存在 |
| T5 | 裁定改为前端本地态、不打 PATCH | L2 前端调用 PATCH |
| T6 | 无插件返回空候选 200 | L4 503 code 稳定 |

## 14. 落点台账

| 层 | 文件 |
|---|---|
| 规格 | 本文 + `feature-watermark-candidate-backend.md` |
| 宿主状态 | `download-engine/crates/orig-media/src/state.rs` |
| 检测 / 聚类 / 落库 | `download-engine/crates/orig-media/src/routes.rs` |
| 插件调用实现 | `download-engine/crates/orig-daemon/src/main.rs` |
| 前端 API | `tauri-shell/src/api/media.ts` |
| 前端 UI | `tauri-shell/src/components/media/ItemEditDialog.tsx` |
| 判据 | `tauri-shell/verify/verify_watermark_ocr_plugin.cjs` |
| 缺陷回填 | git-bug BUG-1250 |
