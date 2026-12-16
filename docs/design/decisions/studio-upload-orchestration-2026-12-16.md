---
status: decided
topic: delivery
module: engine+shell
date: 2026-12-16
decided-by: 用户 2026-12-16 在 G4 已落地后选择「做 G6 后一起出 bin」
decided-at: 2026-12-16
landed-in: BUG-1379（7c86f7e）G6
---

# BUG-1379 / G6 Hub → Studio 上传编排（2026-12-16）

## 1. 范围与契约

G4 已交付上传计划纯函数；G6 把计划变成真实上传：登录 → 逐文件 initiate → 按响应 `chunk_size` 逐片 → complete。契约自包含于 `hub-studio-upload-plan-2026-12-16.md §2`，来自 EE 交接稿 `28fbf2c7 §3/§4`，studio 侧零改动。

**用户授权**：2026-12-16 明确选择「做 G6 后一起出 bin」，授权范围包括登录态承载 UI、逐片 HTTP 编排、上传结果回传与 bin 交付。

## 2. 判据（不可退让）

1. 每批只登录一次 `POST /api/v1/auth/signin`，取 `access_token`，后续请求带 `Authorization: Bearer <token>`。
2. 每个 `episode.video` 一个上传会话：`POST /api/v1/uploads/multipart` 的 `filename/file_size/content_type/title/description` 来自 G4 计划；`category_id/channel_id` 走 studio 默认。
3. **分片大小只认 initiate 响应下发的 `chunk_size`**，hub 不硬编码 5MB；每片 `data` 为原始字节切片的 base64，`part_number` 从 1 起。
4. 每片响应必须收 `etag` 与 `size`；complete 传**全部**片（含 etag），并传 G4 已算好的**整个源文件** SHA-256 hex。
5. 单个文件失败不中断整批：失败项进结果列表并带原因；缺文件早在 G4 已进 failures，不重复造去重。
6. 凭据按请求传入，不写 hub 主配置、不落代码；会话内临时持有。
7. 前端导出成功视图提供上传入口与逐文件结果；不新增第二套去重逻辑，不改 P6 导出本体。

## 3. 与 EE 交接稿的形态差异（已裁定）

交接稿 §2 期望「hub 插件 + session 能力字段」，但本仓 `feature-plugins.md §4.3` 的通用能力消费层仍标「待建」，且 §7 反模式明确「新插件接入需要改 hub 源码：判红」。本期因此在宿主内实现同一 HTTP 契约的编排，凭据按请求传入；**不新建插件能力、不改插件注册表**。这是形态差异，不是契约差异；后续能力层落地后可把同一编排挂到 `session` 能力槽，判据不变。

## 4. 明确不改

- 不改 studio 接口（EE 侧零改动）；不改 EE BUG-467 的源片去重。
- 不改 G4 纯函数契约、`studio_upload.rs` 的字段映射与失败列表语义。
- 不改 P6 导出目录结构/manifest schema，不改媒体库字节归属。
- 不把凭据写进 `config.json` / 日志 / 任务视图；结果只显示文件名、状态与错误摘要。

## 5. 验收落点

- 后端：`orig-media/src/studio_upload.rs` 的请求体构造 / 响应解析纯函数 + 本地 stub HTTP 的真跑测试。
- 判据：`download-engine/verify/verify_bug1379_studio_upload_orchestration.py`（含反向证伪）。
- 前端：`ExportPreviewDialog` 的上传入口与结果面板；`tsc --noEmit` 与前端判据。
- 交付：`scripts/deliver.sh` + `check-delivery.py`，用户已授权出 bin。
