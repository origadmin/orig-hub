---
status: superseded
topic: ux
module: engine+shell
date: 2026-12-21
decided-by: 用户 2026-12-21（「评估权限,内容,操作,布局. 重新设计优化,实现.」）
decided-at: 2026-12-21
superseded-by: docs/design/decisions/files-managed-redesign-assessment-2026-12-21.md
landed-in: BUG-1389（files.rs 枚举/权限、FileListView/MediaLibraryPanel/ItemDetailDialog、verify_bug1389_files_managed_content.cjs、check-files-fixture-isolation.py）
scope: 文件管理「全部文件」Explorer 列表的受管范围、内容列、操作面与布局；含引擎内部物排除、测试夹具隔离与删除权限加固
enforced-by: tauri-shell/verify/verify_bug1389_files_managed_content.cjs、download-engine/crates/orig-daemon/src/files.rs 单测、scripts/check-files-fixture-isolation.py
ref: git-bug BUG-1389；BUG-299 / BUG-334 / BUG-399 / BUG-400 / BUG-403 / BUG-859 / BUG-1085（M16）/ BUG-1322
created: 2026-12-21
---

# 文件管理列表「非下载文件」问题：四维评估与整体方案（2026-12-21）

## 1. 触发

- 用户原话：「文件管理 中大量的非下载文件在列表中显示,评估权限,内容,操作,布局. 重新设计优化,实现.」
- 命中多人评审规则 T2（整体设计裁定）与 T4（显式要求评估后重新设计）。
- 真栈 `/api/files` 实测（2026-12-21，`D:/OrigDown` 单根 80 条）：
  - 根层 22 条：除 `WinRust.exe`（真实下载任务、0 字节）外，其余 21 条为测试残留或引擎内部物（`*.orighub-resume`、`_wm_*`、`cdn-*`、`probe-*`、`retryprobe.bin`、`slowprobe.bin`）。
  - `transcode/` 21 条：引擎转码产物（`14207-media*.mkv` 与 hash `.mp4`），被 `/api/files` 当成品视频列出。
  - `legacy-downloads/` 37 条：真实旧版下载 33 条 + 单测夹具 4 条（`98-d.zip`、`99-c.zip`、`abc--1-2.mp4`、`photo--1_3.jpg`）。

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（权限 / 内容 / 操作 / 布局）

- **权限（受管范围）**：文件管理只应管理「用户可消费的受管成品」。引擎内部物不属于成品：
  - `<output>.orighub-resume` 是续传身份票（`orig-core/src/engine.rs:277`），不是下载成品；
  - `transcode/` 是转码工作产物（`orig-media/src/transcode.rs` 注释与用户 2026-12-09 裁定冲突），`stream-ingest/` 是插件中转区（`files.rs:201`），二者不应进入文件域；
  - `legacy-downloads/` 是旧根迁移后的下载落点（`store.rs:3325`），里面是真实旧下载，必须保留可见，但应标出来源（旧版下载），不能冒充「下载」。
  - 删除权限：`DELETE /api/files` 只做根边界校验（`files.rs:320-330`），根内 `.orighub` / `.blobs` / `library` / `transcode` / `stream-ingest` 及隐藏路径同样可删，比读端点权限更宽；应拒绝引擎内部路径，并在删除成品时联动清理其 `.orighub-resume` 票。
- **内容**：`FileFact` 缺少来源事实。前端把所有成品硬编码 `source: 'download'`（`MediaLibraryPanel.tsx:1966`），「来源」列必然说谎；类型列 `FileListView.tsx:217` 用 `kindLabelKey(item.kind)`，而 `catAllRows` 把 `doc/archive/other` 归并成 `kind: 'file'`，于是全部显示「文档」；`kindLabel` 已算好却未被使用（`MediaLibraryPanel.tsx:1980`）。行内水印徽标（`FileListView.tsx:201-215`）属媒体库字段，M16 已判存量外溢。
- **操作**：文件域选中后复用媒体库 `items-selection-bar`（`MediaLibraryPanel.tsx:2806-2914`），把加入剧集/批量标签/标原厂/标脏/整理等媒体库动作带进文件域，对负 id 成品行多为禁用或语义错位；文件域只应提供文件本体动作（打开/打开目录/删除所选）。
- **布局**：保持 BUG-399 同一 `FILE_ROW_GRID` 常量与 216px 动作列、BUG-400 的列头排序与标题栏搜索/页脚读数、BUG-403 的单击详情/复选框选中。需要改的是列内容的语义与图标：六类 `kind`（video/photo/audio/doc/archive/other）各有图标与分类文案；来源列显示 origin；详情弹窗封面按类型图标而非恒 📄。

### 2.2 V2 规则/契约视角（FCL 与域界限）

- `docs/standards/feature-contract/examples/files-managed-outputs.contract.json` 只声明 `path/name/ext/category/kind/size/modified_at`，没有 `origin`；`display` 与 `data_sources.provides` 缺来源事实，违反 FCL R1（同一语义无单一真相源）——前端只能硬编码「下载」。
- 域界限规则（`context-actions.md`：`files` 域只拥有文件/目录浏览与定位；`ui-entries.md` M16：文件域零内容源标记）与实现冲突：文件域批量条挂媒体库动作、行内挂水印徽标。规则已写明，代码未收口。
- 最小契约补齐：`FileFact` 增加 `origin`（`managed` | `legacy`）；FCL `display.fields` / `data_sources.provides` 增 `origin`；`actions` 增文件域批量删除动作（受管根边界 + 引擎内部路径拒绝）；`acceptance` 指向新判据。
- 删除守卫的规则口径写入 `files.rs` 注释与单测：根外 403、引擎内部/隐藏路径 403、目录/不存在 404。

### 2.3 V3 验收判据视角（verifier-first）

- 现有判据漏检：
  - `verify_bug334_managed_only.cjs` 只断言行路径在受管根内、不在 `.orighub/library/.blobs`，未覆盖 `transcode/`、`stream-ingest/`、`.orighub-resume`；因此 80 行里 43 行噪声全绿。
  - `verify_bug299` / `verify_bug334` 用 `data-source="download"` 当「有字节行」锚点，反而固化了硬编码来源；需要增加 `data-origin` 锚点区分受管目录/旧版下载。
  - `verify_bug1085` A8 仍断言 `file-list-watermark-verdict` 存在，与 M16「存量外溢待清理」相反；A6 断言文件域按路径对齐 `media_item`，同样与 M14/M16 域界限相反。
  - 没有判据检查文件域选中条的按钮集合，也没有判据检查 `DELETE /api/files` 对引擎内部路径的拒绝。
- 新判据 `verify_bug1389_files_managed_content.cjs`：
  - S1 源码/单测：`files.rs` 排除 `transcode`、`stream-ingest`、`.orighub-resume`，并有 `origin` 与删除守卫单测；
  - S2 静态：`FileListView` 不再渲染 `file-list-watermark-verdict`，类型使用 `kindLabel`/六类图标，来源按 `origin`；
  - S3 静态：文件域选择条只含文件删除动作，不含媒体库动作 testid；
  - L1 真栈：`/api/files` 无 `transcode/`、`stream-ingest/`、`.orighub-resume` 行；页面行集与 API 一致；
  - L2 真栈：类型/来源列文本与 `data-origin` 正确；勾选文件行后 `items-selection-bar` 只有删除动作；
  - L3 反向牙齿：源码变异（放回徽标 / 放回媒体库动作 / 去掉 transcode 排除 / 去掉删除守卫）必红。
- 夹具隔离判据 `scripts/check-files-fixture-isolation.py`：扫 `tauri-shell/verify/*.cjs` 中对 `/api/downloads` 的 POST，缺 `output_path` 即 FAIL；含反向 `--self-test`。

## 3. 根因归一

不是「过滤一下列表」，而是**文件域的事实模型缺两层**：① 后端枚举没有「引擎内部物 vs 受管成品」的结构性边界，删除权限也未按同一分类收口；② 前端把「受管成品」当媒体条目的一种合成行，来源/类型/批量动作/徽标全部借用媒体库语义。再加上验收脚本自己把夹具写进真实受管根，三者叠加导致列表大量非下载文件且判据全绿。

## 4. 整体方案

| 层 | 动作 | 落点 |
|---|---|---|
| 后端枚举 | `walk()` 根层排除 `transcode`、`stream-ingest`；`TEMP_EXTS` 增 `orighub-resume`；`FileFact` 增 `origin`（根层 `legacy-downloads/` 下为 `legacy`，其余 `managed`） | `download-engine/crates/orig-daemon/src/files.rs` |
| 后端权限 | `delete_file()` 拒绝引擎内部目录（`.orighub`/`.blobs`/`library`/`transcode`/`stream-ingest`）、隐藏路径与续传票；删除成品联动清理 `<output>.orighub-resume` | `files.rs` |
| 前端类型 | `FileFact.origin`；`catAllRows` 去掉水印/路径对齐的媒体库残留，带 origin；`kindLabel` 接入行内与详情 | `tauri-shell/src/api/files.ts`、`MediaLibraryPanel.tsx` |
| 前端呈现 | 六类图标 + 分类文案；来源列按 origin（受管目录/旧版下载）；移除行内水印徽标；详情封面/类型/来源同步 | `FileListView.tsx`、`ItemDetailDialog.tsx`、`lib/mediaSources.ts`、12 个 locale |
| 前端操作 | 文件域选择条只保留「删除所选」真实文件动作；媒体库选择条原样保留 | `MediaLibraryPanel.tsx` |
| 测试夹具 | 修复写受管根的 verify 脚本（临时 `output_path` + 清理）；存量测试残留隔离到 `.workbuddy-ai/quarantine/2026-12-21/` 并哈希校验；水印样本迁至 `verify_shots/fixtures/` | `verify_cdn_retry_semantics.cjs`、`verify_bug322_retry_ui.cjs`、`verify_watermark_ocr_upsample.cjs`、新增隔离检查脚本 |
| 契约/文档 | 更新 FCL 示例、`ui-entries.md`（移除水印徽标行）、`docs/design/decisions` 本文档、`docs/bugs/CONFIRM.md` | 见上 |
| 判据 | 新增 `verify_bug1389`；更新 `verify_bug1085`（删 A6/A8 及对应牙齿）、`verify_bug299/334` 补 `data-origin` 与内部目录断言；先红后绿 | `tauri-shell/verify/` |

## 5. 待拍板项

用户原话已含「实现」，按推荐项 A 执行；下列选项保留为决策记录。

| 选项 | 内容 | 取舍 |
|---|---|---|
| **A（推荐）** | 四维全套实施：后端枚举与权限收口 + 前端内容/操作/布局 + 夹具隔离与判据重写 | 一次治根；改动面覆盖前后端与判据，工作量最大 |
| B | 只修后端枚举过滤（排除内部目录/续传票）+ 前端类型/来源显示，不动批量条与权限守卫 | 列表变干净，但权限面仍宽、操作越权仍在，判据仍可能假绿 |
| C | 只清理受管根残留文件，不改代码 | 最小操作，但下次测试/转码仍会重新污染，根因未除，不建议 |
