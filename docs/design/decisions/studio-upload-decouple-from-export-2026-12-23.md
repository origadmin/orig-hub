---
status: decided
topic: delivery
module: engine+shell
date: 2026-12-23
decided-by: 用户 2026-12-23「导出和上传有什么关系? 完全是不同功能」+ 拍板「A」（解耦）
decided-at: 2026-12-23
landed-in: BUG-1401（039c1f7）：上传直连媒体库字节，导出退为独立「导出到本地」，待实施
supersedes: hub-studio-upload-plan-2026-12-16.md（输入从 P6 导出目录改为库内剧/集）、studio-upload-orchestration-2026-12-16.md（上传入口从导出弹窗拆出）；ee-export-p6-2026-09-25.md 的「导出供 studio 上传」目的作废，导出保留为独立功能
---

# 导出 / 上传解耦设计（方向 A，2026-12-23）

## 0. 需求真源与裁定

- 用户 2026-12-23：「导出和上传有什么关系? 而且导出的设计和实现都有问题,完全是不同功能,甚至是异常功能,设计和实现完全有问题。」
- 用户裁定：**A — 解耦**。上传按剧/分集从媒体库原始字节直取（`cache::resolve_item_path`），不再依赖 `export_dir`/`manifest.json`/`content.json`；导出若保留则为独立「导出到本地」功能；上传另立独立入口与请求契约。
- 关联缺陷：`BUG-1401`（`039c1f7`，本轮从 `stage:记录` 推进）；`BUG-1399`（token 续期）、`BUG-1400`（零配置契约）为既有前置，不受本设计影响。

## 1. 问题（为什么解耦）

旧链把两件不同的事焊成串行流水线：导出（`export_bundle` 全量复制视频+写 `orighub-export/1` manifest/content）→ 上传（`studio_upload` 读导出副本逐片传）。实证：

1. `studio_upload.rs:288-291` 请求必带 `export_dir`，`:313,342` 读 `manifest.json`/`content.json`，`:153,165,188` 按 `export_dir.join(...)` 拼路径。
2. `ExportPreviewDialog.tsx:264`：上传面板仅 `exportResult` 存在时渲染；用户必须先选空目录、全量复制视频、写清单，才能上传。
3. 库内已有 `cache::resolve_item_path` + `Store::download_root()` 可按 item 直取原始字节，导出中转是一次全量冗余磁盘复制 + 额外空目录约束（`BadTarget`）。
4. 完备性闸口 `export_readiness` 挂在导出端点（`routes.rs:6259`），上传链路并不复用，归属错位。

## 2. 目标契约

### 2.1 上传端点（改）

`POST /api/media/studio/upload`：

```json
{
  "baseUrl": "https://<授权站点>",        // 可选：缺省取已授权会话 base_url（同源）
  "seriesIds": [967],                     // 可选：剧集 id 列表；缺省 = 全库
  "episodeIds": [1201, 1202]              // 可选：分集 id 列表；与 seriesIds 交集取并集
}
```

- **不再有 `exportDir` 字段**；服务端按 `seriesIds` / `episodeIds` 查 `media_series JOIN media_episode JOIN media_item`，取 `media_item.file_path`，经 `cache::resolve_item_path(lib_root, file_path)` 得字节绝对路径。
- `seriesIds` 与 `episodeIds` 均缺省 = 全库；给其一按其一过滤；两者都给取并集（去重）。
- 就绪判定：条目无 `file_path` 或字节文件不可读 → 进 `UploadFailure`（`series_id`/`episode_id`/`local_path`/`reason`），不中断整批；**不再有导出完备性闸口 422**（那是导出的职责，不属上传）。
- 文件元信息：`filename` = `file_path` 末段；`title` = episode.title 或回落「剧名 + 集号」；`description` = item 描述或剧描述；`file_size`/`expected_sha256` 由 `sha256_file(绝对路径)` 现算（不依赖导出时清单的 sha256）。
- 鉴权、分片编排（initiate→parts→complete）、失败列表语义、`ensure_valid_token` 续期（BUG-1399）全部保留，零配置客户端契约（BUG-1400）不变。

### 2.2 导出端点（保留，独立）

`POST /api/media/export` 与 `GET /api/media/export/preview` 保持原契约（`targetDir` + 完备性闸口 + `orighub-export/1` manifest），但**语义收窄为「导出到本地备份/交接」**，不再作为上传前置；`ExportPreviewDialog` 移除上传面板，只做预览+导出。

### 2.3 上传入口（新增，独立但复用外层选择）

- 在剧集墙底部选择条新增「批量上传」动作（`data-testid="series-bulk-upload"`），保留媒体库上下文动作条「上传到 OAuth 服务」入口（`data-testid="media-studio-upload"`，复用 `media.studioUpload.title` 文案）；两者都与剧集墙外层选择联动（卡片勾选 / `series-selection-bar`），**不再在弹窗内自建全库勾选列表**。
- 上下文入口读取当前外层已选剧集：未勾选任何剧集时提示先选择、不打开空弹窗；有选择时打开上传面板并传入当前选择集。
- 上传面板组件：只读展示外层已选剧/分集 → 显示待上传剧集清单 → 「开始上传」按钮 → `POST /api/media/studio/upload`，请求直接携带外层选择的 `seriesIds`（不要求选本地目录、不复制字节）。弹窗内不收集任何账号密码。
- 未连接 OAuth 时按钮可用，后端返回 401 明确原因（同旧行为）。

> 2026-12-23 用户修正（BUG-1405）：「上传到 OAuth 服务 应该和外面的选择联动,而不是自己新开一个功能吧?」——原实现把全库 `series` 传进弹窗并在内部重建 checkbox/全选，违反本节「复用库选择态」，已改为外层选择联动；判据 `scripts/verify_bug1405_upload_uses_selection.py`。

## 3. 数据与边界

| 项 | 旧（导出中转） | 新（库内直取） |
|---|---|---|
| 上传输入 | `export_dir` + manifest/content.json | `seriesIds`/`episodeIds` + 库内 `file_path` |
| 字节来源 | 用户目录里的全量副本 | 媒体库原始字节（`resolve_item_path`） |
| 磁盘成本 | 全量复制 + 空目录约束 | 零复制 |
| sha256 | 导出清单记录 | `sha256_file` 现算 |
| 完备性闸口 | 导出端点 422 | 移除（上传按条目失败列表呈现） |
| 入口 | 导出弹窗内嵌 | 独立上下文动作 |

**边界**：
- `seriesIds`/`episodeIds` 都空 = 全库；重复 id 去重；不存在的 id 不产生失败项（静默跳过，与导出 `WHERE id IN` 语义一致）。
- 视频文件缺失/不可读 → 进 failures（reason 明确），不静默、不中断整批。
- 库根相对路径必须经 `resolve_item_path`（P2 唯一解析器），不得直接 `Path::new(file_path)`。
- 导出产物若被用户手工删改，不影响上传（上传不再读导出目录）。

## 4. 判据（方案定稿后落成可执行验收）

- **上传契约**：`StudioUploadReq` 无 `export_dir`、有 `series_ids`/`episode_ids`；服务端按库内路径取字节；判据 `scripts/verify_bug1401_upload_decoupling.py`。
- **无冗余复制**：上传链路不调用 `export_bundle`、不读 `manifest.json`/`content.json`；Rust 单测断言按 id 取字节与失败列表。
- **入口独立且联动外层选择**：前端上传入口不在 `ExportPreviewDialog` 内、有独立 testid；`ExportPreviewDialog` 不再 import `studioUpload`；选择条上传动作把外层已选剧集传入弹窗，弹窗无内部 checkbox/全选控件，判据 `scripts/verify_bug1405_upload_uses_selection.py`。
- **回归**：BUG-1390/1398/1399/1400 判据全绿；token 续期与零配置契约不被本设计破坏；脱敏红线不回潮。

## 5. 评审结论

用户 2026-12-23 裁定 **A**，方向确定，不再是待拍板项。端点字段命名（`seriesIds`/`episodeIds`）、入口 placement（上下文动作条）、失败列表语义属方案内执行细节，按 `AGENTS.md §7` 工程师自决，不回抛。
