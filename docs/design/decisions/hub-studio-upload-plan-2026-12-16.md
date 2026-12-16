---
status: decided
topic: delivery
module: engine
date: 2026-12-16
decided-by: 用户（EE G3 + BUG-1379 正文方案已拍板；路线 A 服务器切片 / hub 插件 / 批量 / chunk_size 由 studio 下发）
decided-at: 2026-12-16
landed-in: BUG-1379：本期 G4 上传计划纯决策函数；G6 编排实现待用户授权
scope: P6 导出目录 → studio 上传计划的纯决策逻辑；不含登录态承载 UI 与逐片 HTTP 编排（G6）
enforced-by: build_upload_plan() 纯函数逐 episode.video 生成会话计划；缺文件进失败列表；分片边界严格跟随 initiate 下发的 chunk_size，hub 不硬编码
ref: git-bug BUG-1379 (7c86f7e)；EE 仓 docs/modules/media/shared/HUB_STUDIO_UPLOAD_INTEGRATION.md (28fbf2c7 §3 HTTP 契约 / §4 映射)；docs/design/decisions/ee-export-p6-2026-09-25.md
created: 2026-12-16
---

# Hub → Studio 批量上传：上传计划纯决策（BUG-1379 / 2026-12-16）

## 1. 需求来源与边界

BUG-1379（`7c86f7e`）由 EE 侧代提，正文即需求规格；精确 HTTP 契约在 EE 仓交接稿 `docs/modules/media/shared/HUB_STUDIO_UPLOAD_INTEGRATION.md`（提交 `28fbf2c7` §3/§4），本仓不镜像 EE 文档，契约要点自包含于本文 §2/§3。

**EE / hub 边界**（BUG-1379 评论 #1）：EE 只在 EE 仓交付需求与契约，不参与 hub 代码实现 / 测试 / 状态流转；studio 侧零改动，全部实现在 hub。studio 源片 hash 去重已由 EE BUG-467 完成，hub 不重复造。

**本期范围**：G4 —— 从 P6 导出目录生成上传计划的纯决策函数 + 红灯测试。登录 UI、逐片 HTTP 编排、任务中心进度回传（G6）需用户授权后实施；本文 §2 契约是 G6 的输入，不提前实现网络层。

## 2. Studio HTTP 契约（G6 输入，自包含）

Base URL = studio 网关；业务端点带 `Authorization: Bearer <access_token>`。

| 步骤 | 端点 | 请求 | 响应要点 |
|---|---|---|---|
| 登录 | `POST /api/v1/auth/signin` | `{username,password}` | `{access_token,refresh_token,expires_at,user}` |
| 开会话 | `POST /api/v1/uploads/multipart` | `filename,file_size,content_type,title,description,category_id,channel_id,thumbnail,tags` | `{upload_id,total_parts,chunk_size}` |
| 逐片 | `POST /api/v1/uploads/{upload_id}/parts/{n}`（n 从 1 起） | `{upload_id,part_number,data:<base64>}` | `{etag,size}` — **etag 必须收集** |
| 完成 | `POST /api/v1/uploads/{upload_id}/complete` | `{upload_id,parts:[{part_number,etag,size}],sha256:<whole-file hex>}` | `{media}` |

- `chunk_size` 由 studio initiate 响应下发（EE `internal/conf/upload.go` 默认 5MB），**hub 读该值分块，不硬编码**。
- `sha256` 对**视频文件原始字节**流式算（转码前），complete 时传；去重由 studio 按 sha256 + user 命中，hub 不造去重。
- 可选：`GET .../parts`（ListParts）、`POST .../abort`（本期不做）。

## 3. P6 导出 → 上传计划映射（本期实现）

P6 `manifest.json` schema `orighub-export/1`；`content.json` 为 `ExportedSeries`（camelCase）：`seriesId/title/description/kind/episodes[]`，每集 `episodeId/episodeNo/title/description/video(相对路径)/images[]`（`media.rs::ExportedEpisode` :7120）。

映射规则（EE 交接稿 §4 + BUG-1379 判据）：

- 每个 `episode.video` → **一个上传会话计划**。
- `filename` = 视频文件名（取相对路径末段）；`title/description` = episode 同名；`content_type` 按扩展名（如 mp4 → `video/mp4`）。
- `sha256` = 对视频文件**原始字节**流式 SHA-256（本期纯函数接收已算好的 sha256 或提供流式计算，G6 编排时读盘）。
- `category_id/channel_id` 走 studio 默认（不传或 0/空）。
- 视频文件**缺失** → 进失败列表，不静默吞；**无 video 的 episode** 跳过。
- 分片边界严格跟随 initiate 的 `chunk_size`：计划阶段只记录「按 chunk_size 应分几片」的纯计算（传入 chunk_size），不对字节硬编码 5MB。

## 4. 判据（verifier-first）

- 红灯 T1：判据引用尚未实现的 `studio_upload::build_upload_plan()` → 编译失败（证明判据有牙齿）。
- 转绿 T2：实现纯函数后 → 判据通过。
- 结构：给定一份 P6 导出目录（manifest + content.json + 视频），每条计划含本地路径 / 远端文件名 / title / description / expected_sha256 / file_size；字段一一映射。
- 失败：引用不存在的视频文件 → 进失败列表而非跳过、不静默吞。
- 边界：空 episodes → 空计划；`chunk_size` 变化 → 分片数按 `ceil(file_size/chunk_size)` 变化（不硬编码）；相同字节两次 → 相同 sha256。
- 反向证伪：把缺文件分支改成静默跳过、把分片写死 5MB、把 sha256 换成文件名 hash，任一判据必红。

## 5. 明确不改

- studio 侧零改动；hub 不新增去重逻辑（studio BUG-467 已做）。
- 不改 P6 导出本体（`export_bundle` 复制语义、manifest schema）。
- 不改 `media_item` / 字节归属；上传计划是纯派生，不写 DB。
- 登录态承载 UI / HTTP 编排 / 任务中心回传属 G6，本期不实现。

## 6. 台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `S1` | 2026-12-16 用户「从 BUG-1379 + 交接稿取需求；每个 episode.video → 一个上传会话，sha256 对原始字节算；缺文件进失败列表；分片不硬编码 5MB」 | 本期实现上传计划纯函数 + 红灯判据；HTTP 编排待授权 | 本文 §3/§4；`download-engine/crates/orig-media/src/studio_upload.rs`；`download-engine/verify/`；git-bug BUG-1379 `7c86f7e` |
