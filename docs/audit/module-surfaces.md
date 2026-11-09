# 模块入口台账（NG 审计分母）

> 生成：`python scripts/audit_surfaces.py`（**行由脚本生成，状态列由人填**；重跑会保留已填的判定）
> 判据：`docs/rules/acceptance-flow.md`
> 状态列只允许 `OK` / `NG` / `待验`；`NG` 必须带 bug 号，`OK` 必须带可重放的证据。

## 为什么要全量

用户 2026-11-02 判定「媒体库全 NG / 设置全 NG / TG 插件全 NG」。
「全 NG」不是一个可以抽样验证的结论：抽样只能证明抽到的那几条，剩下的照旧。
所以先把**分母**固定下来（本台账），再逐行判分子。分母漏一条，就是漏掉一个
用户能点到的面 —— 这正是 2026-10 以来反复出现「修了一个、冒出三个」的机制。

## 状态填写规则

| 状态 | 含义 | 必填 |
| --- | --- | --- |
| `待验` | 还没人看过（默认值，也是唯一允许的空状态） | — |
| `OK` | 在当前构建上点过、行为符合判据 | 证据（脚本路径 + 截图 + 数值） |
| `NG` | 点过且不符合判据 | bug 号（`docs/bugs/BUG-xxx.md`） |

判定必须写清 N1–N5 中的哪一类（`acceptance-flow.md` §2），只写「不好看」不算 NG。

## 台账

| 模块 | testid | 文件:行 | 状态 | 依据 |
| --- | --- | --- | --- | --- |
| 媒体库 | `confirm-grouped-warn` | components/MediaLibraryPanel.tsx:2782 | 待验 |  |
| 媒体库 | `dir-manage-add` | components/media/ManagedRootsDialog.tsx:189 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-done` | components/media/ManagedRootsDialog.tsx:206 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-new-picker` | components/media/ManagedRootsDialog.tsx:170 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-open-import` | components/media/ManagedRootsDialog.tsx:216 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-remove` | components/media/ManagedRootsDialog.tsx:160 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-root-row` | components/media/ManagedRootsDialog.tsx:121 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-set-primary` | components/media/ManagedRootsDialog.tsx:148 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `episode-action-secondary` | components/media/SeriesDetail.tsx:2991 | 待验 |  |
| 媒体库 | `episode-attach-images` | components/media/EpisodeExpanded.tsx:255 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-deck-count` | components/media/Deck.tsx:285 | 待验 |  |
| 媒体库 | `episode-deck-flat-tile` | components/media/Deck.tsx:182 | 待验 |  |
| 媒体库 | `episode-deck-open` | components/media/Deck.tsx:228 | 待验 |  |
| 媒体库 | `episode-desc-input` | components/media/EpisodeEditPanel.tsx:468 | 待验 |  |
| 媒体库 | `episode-desc-toggle` | components/media/SeriesDetail.tsx:3158 | 待验 |  |
| 媒体库 | `episode-desc-zone` | components/media/SeriesDetail.tsx:3137 | 待验 |  |
| 媒体库 | `episode-edit` | components/media/EpisodeExpanded.tsx:245 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-edit` | components/media/SeriesDetail.tsx:2769 | 待验 |  |
| 媒体库 | `episode-edit-images` | components/media/EpisodeEditPanel.tsx:409 | 待验 |  |
| 媒体库 | `episode-edit-images-empty` | components/media/EpisodeEditPanel.tsx:403 | 待验 |  |
| 媒体库 | `episode-edit-panel` | components/media/EpisodeEditPanel.tsx:270 | 待验 |  |
| 媒体库 | `episode-end-input` | components/media/EpisodeEditPanel.tsx:325 | 待验 |  |
| 媒体库 | `episode-expanded` | components/media/EpisodeExpanded.tsx:100 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-focus-desc` | components/media/SeriesDetail.tsx:3179 | 待验 |  |
| 媒体库 | `episode-focus-desc-label` | components/media/SeriesDetail.tsx:3142 | 待验 |  |
| 媒体库 | `episode-focus-source` | components/media/SeriesDetail.tsx:2752 | 待验 |  |
| 媒体库 | `episode-focus-title` | components/media/SeriesDetail.tsx:2723 | 待验 |  |
| 媒体库 | `episode-focus-top` | components/media/SeriesDetail.tsx:2844 | 待验 |  |
| 媒体库 | `episode-goto-item` | components/media/EpisodeExpanded.tsx:313 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-goto-item` | components/media/SeriesDetail.tsx:3025 | 待验 |  |
| 媒体库 | `episode-image-detach` | components/media/EpisodeEditPanel.tsx:435 | 待验 |  |
| 媒体库 | `episode-image-open` | components/media/EpisodeExpanded.tsx:390 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-image-option` | components/media/EpisodeImagePickerDialog.tsx:100 | 待验 |  |
| 媒体库 | `episode-image-picker` | components/media/EpisodeImagePickerDialog.tsx:69 | NG | BUG-666 · N1 行为错：点遮罩即关，选图进度丢失 |
| 媒体库 | `episode-image-picker-confirm` | components/media/EpisodeImagePickerDialog.tsx:135 | 待验 |  |
| 媒体库 | `episode-image-remove` | components/media/EpisodeExpanded.tsx:399 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-images` | components/media/EpisodeExpanded.tsx:160 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-images-manage` | components/media/EpisodeEditPanel.tsx:450 | 待验 |  |
| 媒体库 | `episode-images-toggle` | components/media/EpisodeExpanded.tsx:181 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-list-fix-*` | components/media/EpisodeList.tsx:315 | 待验 |  |
| 媒体库 | `episode-list-header` | components/media/EpisodeList.tsx:164 | 待验 |  |
| 媒体库 | `episode-list-item-*` | components/media/EpisodeList.tsx:226 | 待验 |  |
| 媒体库 | `episode-list-play-state-*` | components/media/episodePlayState.tsx:216 | 待验 |  |
| 媒体库 | `episode-move-down` | components/media/EpisodeExpanded.tsx:281 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-move-down` | components/media/SeriesDetail.tsx:3077 | 待验 |  |
| 媒体库 | `episode-move-up` | components/media/EpisodeExpanded.tsx:271 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-move-up` | components/media/SeriesDetail.tsx:3051 | 待验 |  |
| 媒体库 | `episode-no-input` | components/media/EpisodeEditPanel.tsx:314 | 待验 |  |
| 媒体库 | `episode-nobytes` | components/media/SeriesDetail.tsx:2578 | 待验 |  |
| 媒体库 | `episode-nobytes-cache` | components/media/SeriesDetail.tsx:2616 | 待验 |  |
| 媒体库 | `episode-photo-grid` | components/media/EpisodePhotoGrid.tsx:29 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `episode-photo-remove-*` | components/media/EpisodePhotoGrid.tsx:72 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `episode-photo-tile-*` | components/media/EpisodePhotoGrid.tsx:46 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `episode-pick` | components/media/SeriesDetail.tsx:2329 | 待验 |  |
| 媒体库 | `episode-picker` | components/media/SeriesDetail.tsx:2287 | 待验 |  |
| 媒体库 | `episode-play` | components/media/EpisodeExpanded.tsx:303 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-play-state` | components/media/episodePlayState.tsx:208 | 待验 |  |
| 媒体库 | `episode-poster-clear` | components/media/SeriesDetail.tsx:2940 | 待验 |  |
| 媒体库 | `episode-poster-pick` | components/media/SeriesDetail.tsx:2918 | 待验 |  |
| 媒体库 | `episode-prefer-download` | components/media/SeriesDetail.tsx:2625 | 待验 |  |
| 媒体库 | `episode-preview-frame` | components/media/SeriesDetail.tsx:2873 | 待验 |  |
| 媒体库 | `episode-preview-poster` | components/media/SeriesDetail.tsx:2883 | 待验 |  |
| 媒体库 | `episode-preview-probe` | components/media/SeriesDetail.tsx:2891 | 待验 |  |
| 媒体库 | `episode-primary-zone` | components/media/SeriesDetail.tsx:2963 | 待验 |  |
| 媒体库 | `episode-recache` | components/media/EpisodeExpanded.tsx:326 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-recache` | components/media/SeriesDetail.tsx:3101 | 待验 |  |
| 媒体库 | `episode-remove` | components/media/EpisodeExpanded.tsx:291 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-remove` | components/media/SeriesDetail.tsx:3119 | 待验 |  |
| 媒体库 | `episode-row-duration` | components/media/SeriesDetail.tsx:2657 | 待验 |  |
| 媒体库 | `episode-row-play` | components/media/SeriesDetail.tsx:2464 | 待验 |  |
| 媒体库 | `episode-row-transcode` | components/media/SeriesDetail.tsx:2504 | 待验 |  |
| 媒体库 | `episode-save` | components/media/EpisodeEditPanel.tsx:521 | 待验 |  |
| 媒体库 | `episode-season-input` | components/media/EpisodeEditPanel.tsx:304 | 待验 |  |
| 媒体库 | `episode-secondary-zone` | components/media/SeriesDetail.tsx:3213 | 待验 |  |
| 媒体库 | `episode-select-check` | components/media/SeriesDetail.tsx:2387 | 待验 |  |
| 媒体库 | `episode-skip-add` | components/media/SkipSegmentEditor.tsx:268 | 待验 |  |
| 媒体库 | `episode-skip-end-*` | components/media/SkipSegmentEditor.tsx:140 | 待验 |  |
| 媒体库 | `episode-skip-end-clock-*` | components/media/SkipSegmentEditor.tsx:144 | 待验 |  |
| 媒体库 | `episode-skip-handle-${edge}-*` | components/media/SkipSegmentEditor.tsx:226 | 待验 |  |
| 媒体库 | `episode-skip-no-duration` | components/media/SkipSegmentEditor.tsx:258 | 待验 |  |
| 媒体库 | `episode-skip-remove-*` | components/media/SkipSegmentEditor.tsx:159 | 待验 |  |
| 媒体库 | `episode-skip-source-*` | components/media/EpisodeEditPanel.tsx:490 | 待验 |  |
| 媒体库 | `episode-skip-sources` | components/media/EpisodeEditPanel.tsx:483 | 待验 |  |
| 媒体库 | `episode-skip-start-*` | components/media/SkipSegmentEditor.tsx:119 | 待验 |  |
| 媒体库 | `episode-skip-start-clock-*` | components/media/SkipSegmentEditor.tsx:123 | 待验 |  |
| 媒体库 | `episode-skip-track` | components/media/SkipSegmentEditor.tsx:173 | 待验 |  |
| 媒体库 | `episode-skip-track-duration` | components/media/SkipSegmentEditor.tsx:254 | 待验 |  |
| 媒体库 | `episode-slot-chip-*` | components/media/EpisodeEditPanel.tsx:373 | 待验 |  |
| 媒体库 | `episode-slot-merge-hint` | components/media/EpisodeEditPanel.tsx:338 | 待验 |  |
| 媒体库 | `episode-slots` | components/media/EpisodeEditPanel.tsx:360 | 待验 |  |
| 媒体库 | `episode-slots-toggle` | components/media/EpisodeEditPanel.tsx:355 | 待验 |  |
| 媒体库 | `episode-source-alt-actions` | components/media/SeriesDetail.tsx:3495 | 待验 |  |
| 媒体库 | `episode-source-alt-toggle` | components/media/SeriesDetail.tsx:3464 | 待验 |  |
| 媒体库 | `episode-source-attach` | components/media/SeriesDetail.tsx:3265 | 待验 |  |
| 媒体库 | `episode-source-attach-empty` | components/media/SeriesDetail.tsx:3563 | 待验 |  |
| 媒体库 | `episode-source-attach-list` | components/media/SeriesDetail.tsx:3557 | 待验 |  |
| 媒体库 | `episode-source-attach-pick` | components/media/SeriesDetail.tsx:3578 | 待验 |  |
| 媒体库 | `episode-source-detach` | components/media/EpisodeExpanded.tsx:228 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-source-detach` | components/media/SeriesDetail.tsx:3517 | 待验 |  |
| 媒体库 | `episode-source-extract` | components/media/SeriesDetail.tsx:3509 | 待验 |  |
| 媒体库 | `episode-source-fingerprint` | components/media/SeriesDetail.tsx:3299 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-info` | components/media/SeriesDetail.tsx:3254 | 待验 |  |
| 媒体库 | `episode-source-jump-tg` | components/media/SeriesDetail.tsx:3379 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-option` | components/media/SeriesDetail.tsx:3843 | 待验 |  |
| 媒体库 | `episode-source-origin` | components/media/SeriesDetail.tsx:3318 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-origin-detail` | components/media/SeriesDetail.tsx:3358 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-path` | components/media/SeriesDetail.tsx:3352 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-picker` | components/media/SeriesDetail.tsx:3820 | 待验 |  |
| 媒体库 | `episode-source-picker-subject` | components/media/SeriesDetail.tsx:3832 | 待验 |  |
| 媒体库 | `episode-source-preview` | components/media/SeriesDetail.tsx:3329 | 待验 |  |
| 媒体库 | `episode-source-preview-alt` | components/media/SeriesDetail.tsx:3452 | 待验 |  |
| 媒体库 | `episode-source-primary` | components/media/EpisodeExpanded.tsx:204 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-source-primary-actions` | components/media/SeriesDetail.tsx:3371 | 待验 |  |
| 媒体库 | `episode-source-primary-info` | components/media/SeriesDetail.tsx:3290 | 待验 |  |
| 媒体库 | `episode-source-primary-row` | components/media/SeriesDetail.tsx:3283 | 待验 |  |
| 媒体库 | `episode-source-quality` | components/media/SeriesDetail.tsx:3308 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-relation` | components/media/SeriesDetail.tsx:3400 | 待验 |  |
| 媒体库 | `episode-source-switch` | components/media/EpisodeExpanded.tsx:220 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-source-switch` | components/media/SeriesDetail.tsx:3501 | 待验 |  |
| 媒体库 | `episode-source-toggle` | components/media/SeriesDetail.tsx:3339 | 待验 |  |
| 媒体库 | `episode-source-view-tg` | components/media/SeriesDetail.tsx:3391 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-title-input` | components/media/EpisodeEditPanel.tsx:288 | 待验 |  |
| 媒体库 | `episode-transcode-attempts` | components/media/SeriesDetail.tsx:2794 | 待验 |  |
| 媒体库 | `episode-transcode-banner` | components/media/SeriesDetail.tsx:2784 | 待验 |  |
| 媒体库 | `episode-transcode-exhausted` | components/media/SeriesDetail.tsx:2816 | 待验 |  |
| 媒体库 | `episode-transcode-failed` | components/media/SeriesDetail.tsx:2787 | 待验 |  |
| 媒体库 | `episode-transcode-reason` | components/media/SeriesDetail.tsx:2807 | 待验 |  |
| 媒体库 | `episode-transcode-reset` | components/media/SeriesDetail.tsx:2837 | 待验 |  |
| 媒体库 | `episode-transcode-retry-at` | components/media/SeriesDetail.tsx:2820 | 待验 |  |
| 媒体库 | `episode-view-image` | components/media/SeriesDetail.tsx:3008 | 待验 |  |
| 媒体库 | `export-action` | components/media/ExportPreviewDialog.tsx:288 | 待验 |  |
| 媒体库 | `export-preview-dialog` | components/media/ExportPreviewDialog.tsx:151 | NG | BUG-666 · N1 行为错：点遮罩即关，导出参数丢失 |
| 媒体库 | `export-preview-result` | components/media/ExportPreviewDialog.tsx:223 | 待验 |  |
| 媒体库 | `export-preview-run` | components/media/ExportPreviewDialog.tsx:171 | 待验 |  |
| 媒体库 | `export-ready-*` | components/media/ExportPreviewDialog.tsx:245 | 待验 |  |
| 媒体库 | `export-result-success` | components/media/ExportPreviewDialog.tsx:199 | 待验 |  |
| 媒体库 | `export-run` | components/media/ExportPreviewDialog.tsx:304 | 待验 |  |
| 媒体库 | `file-list` | components/media/FileListView.tsx:333 | 待验 |  |
| 媒体库 | `file-list-check-*` | components/media/FileListView.tsx:182 | 待验 |  |
| 媒体库 | `file-list-delete-*` | components/media/FileListView.tsx:248 | 待验 |  |
| 媒体库 | `file-list-empty` | components/MediaLibraryPanel.tsx:2252 | 待验 |  |
| 媒体库 | `file-list-header` | components/media/FileListView.tsx:345 | 待验 |  |
| 媒体库 | `file-list-open-*` | components/media/FileListView.tsx:210 | 待验 |  |
| 媒体库 | `file-list-reveal-*` | components/media/FileListView.tsx:220 | 待验 |  |
| 媒体库 | `file-list-row` | components/media/FileListView.tsx:158 | 待验 |  |
| 媒体库 | `file-list-view-tg-*` | components/media/FileListView.tsx:238 | 待验 |  |
| 媒体库 | `hint-bubble-text` | components/media/HintBubble.tsx:60 | 待验 |  |
| 媒体库 | `hint-bubble-toggle` | components/media/HintBubble.tsx:46 | 待验 |  |
| 媒体库 | `item-cache-zone` | components/media/ItemEditDialog.tsx:267 | 待验 |  |
| 媒体库 | `item-clear-cache` | components/media/ItemEditDialog.tsx:306 | 待验 |  |
| 媒体库 | `item-clear-cache-confirm` | components/media/ItemEditDialog.tsx:276 | 待验 |  |
| 媒体库 | `item-clear-cache-na` | components/media/ItemEditDialog.tsx:269 | 待验 |  |
| 媒体库 | `item-clear-cache-no` | components/media/ItemEditDialog.tsx:295 | 待验 |  |
| 媒体库 | `item-clear-cache-yes` | components/media/ItemEditDialog.tsx:286 | 待验 |  |
| 媒体库 | `item-delete` | components/media/MediaCard.tsx:610 | 待验 |  |
| 媒体库 | `item-detail-close` | components/media/ItemDetailDialog.tsx:122 | 待验 |  |
| 媒体库 | `item-detail-delete` | components/media/ItemDetailDialog.tsx:219 | 待验 |  |
| 媒体库 | `item-detail-dialog` | components/media/ItemDetailDialog.tsx:110 | NG | BUG-666 · N1 行为错：点遮罩即关 |
| 媒体库 | `item-detail-edit` | components/media/ItemDetailDialog.tsx:210 | 待验 |  |
| 媒体库 | `item-detail-name` | components/media/ItemDetailDialog.tsx:115 | 待验 |  |
| 媒体库 | `item-detail-open` | components/media/ItemDetailDialog.tsx:182 | 待验 |  |
| 媒体库 | `item-detail-reveal` | components/media/ItemDetailDialog.tsx:191 | 待验 |  |
| 媒体库 | `item-detail-view-tg` | components/media/ItemDetailDialog.tsx:200 | 待验 |  |
| 媒体库 | `item-edit` | components/media/MediaCard.tsx:623 | 待验 |  |
| 媒体库 | `item-edit-desc` | components/media/ItemEditDialog.tsx:251 | 待验 |  |
| 媒体库 | `item-edit-dialog` | components/media/ItemEditDialog.tsx:129 | NG | BUG-666 · N1 行为错：点遮罩即关，编辑中的标题/描述丢失 |
| 媒体库 | `item-edit-save` | components/media/ItemEditDialog.tsx:321 | 待验 |  |
| 媒体库 | `item-edit-source` | components/media/ItemEditDialog.tsx:172 | 待验 |  |
| 媒体库 | `item-edit-source-title` | components/media/ItemEditDialog.tsx:187 | 待验 |  |
| 媒体库 | `item-edit-title` | components/media/ItemEditDialog.tsx:213 | 待验 |  |
| 媒体库 | `item-kind` | components/media/MediaCard.tsx:502 | 待验 |  |
| 媒体库 | `item-nobytes` | components/media/MediaCard.tsx:455 | 待验 |  |
| 媒体库 | `item-recache` | components/media/MediaCard.tsx:478 | 待验 |  |
| 媒体库 | `item-source` | components/media/MediaCard.tsx:558 | 待验 |  |
| 媒体库 | `item-tags` | components/media/MediaCard.tsx:566 | 待验 |  |
| 媒体库 | `item-title-clean` | components/media/ItemEditDialog.tsx:227 | 待验 |  |
| 媒体库 | `item-title-clean-empty` | components/media/ItemEditDialog.tsx:232 | 待验 |  |
| 媒体库 | `item-view-tg` | components/media/MediaCard.tsx:597 | 待验 |  |
| 媒体库 | `items-add-to-series` | components/MediaLibraryPanel.tsx:2441 | 待验 |  |
| 媒体库 | `items-bulk-remove` | components/MediaLibraryPanel.tsx:2471 | 待验 |  |
| 媒体库 | `items-bulk-tag` | components/MediaLibraryPanel.tsx:2452 | 待验 |  |
| 媒体库 | `items-selection-clear` | components/MediaLibraryPanel.tsx:2481 | 待验 |  |
| 媒体库 | `lightbox` | components/media/Lightbox.tsx:61 | 待验 |  |
| 媒体库 | `lightbox-close` | components/media/Lightbox.tsx:71 | 待验 |  |
| 媒体库 | `lightbox-detach` | components/media/Lightbox.tsx:114 | 待验 |  |
| 媒体库 | `lightbox-next` | components/media/Lightbox.tsx:98 | 待验 |  |
| 媒体库 | `lightbox-position` | components/media/Lightbox.tsx:129 | 待验 |  |
| 媒体库 | `lightbox-prev` | components/media/Lightbox.tsx:86 | 待验 |  |
| 媒体库 | `managed-roots-dialog` | components/media/ManagedRootsDialog.tsx:107 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `media-backend-down-banner` | components/MediaLibraryPanel.tsx:1956 | 待验 |  |
| 媒体库 | `media-backend-retry` | components/MediaLibraryPanel.tsx:1968 | 待验 |  |
| 媒体库 | `media-card` | components/media/MediaCard.tsx:378 | 待验 |  |
| 媒体库 | `media-card-cover` | components/media/MediaCard.tsx:408 | 待验 |  |
| 媒体库 | `media-card-select` | components/media/MediaCard.tsx:515 | 待验 |  |
| 媒体库 | `media-card-title` | components/media/MediaCard.tsx:539 | 待验 |  |
| 媒体库 | `media-confirm-no` | components/MediaLibraryPanel.tsx:2793 | 待验 |  |
| 媒体库 | `media-confirm-yes` | components/MediaLibraryPanel.tsx:2809 | 待验 |  |
| 媒体库 | `media-dedupe-action-row` | components/media/DedupeDialog.tsx:127 | 待验 |  |
| 媒体库 | `media-dedupe-actions` | components/media/DedupeDialog.tsx:109 | 待验 |  |
| 媒体库 | `media-dedupe-applied` | components/media/DedupeDialog.tsx:168 | 待验 |  |
| 媒体库 | `media-dedupe-apply` | components/media/DedupeDialog.tsx:191 | 待验 |  |
| 媒体库 | `media-dedupe-close` | components/media/DedupeDialog.tsx:182 | 待验 |  |
| 媒体库 | `media-dedupe-cross` | components/media/DedupeDialog.tsx:137 | 待验 |  |
| 媒体库 | `media-dedupe-cross-row` | components/media/DedupeDialog.tsx:146 | 待验 |  |
| 媒体库 | `media-dedupe-dialog` | components/media/DedupeDialog.tsx:83 | 待验 |  |
| 媒体库 | `media-dedupe-empty` | components/media/DedupeDialog.tsx:103 | 待验 |  |
| 媒体库 | `media-dedupe-error` | components/media/DedupeDialog.tsx:99 | 待验 |  |
| 媒体库 | `media-dedupe-loading` | components/media/DedupeDialog.tsx:95 | 待验 |  |
| 媒体库 | `media-empty-dir-manage` | components/MediaLibraryPanel.tsx:1764 | 待验 |  |
| 媒体库 | `media-files-down-banner` | components/MediaLibraryPanel.tsx:1982 | 待验 |  |
| 媒体库 | `media-grid` | components/MediaLibraryPanel.tsx:2282 | 待验 |  |
| 媒体库 | `media-loading` | components/MediaLibraryPanel.tsx:2237 | 待验 |  |
| 媒体库 | `media-organize` | components/MediaLibraryPanel.tsx:2462 | 待验 |  |
| 媒体库 | `media-service-down` | components/MediaLibraryPanel.tsx:2024 | 待验 |  |
| 媒体库 | `media-source-offline-banner` | components/MediaLibraryPanel.tsx:1999 | 待验 |  |
| 媒体库 | `media-tag-chip-*` | components/MediaLibraryPanel.tsx:1896 | 待验 |  |
| 媒体库 | `media-tag-list` | components/MediaLibraryPanel.tsx:1841 | 待验 |  |
| 媒体库 | `media-tag-toggle` | components/MediaLibraryPanel.tsx:1933 | 待验 |  |
| 媒体库 | `media-viewer` | components/MediaViewer.tsx:578 | 待验 |  |
| 媒体库 | `next-episode-preload` | components/MediaViewer.tsx:728 | 待验 |  |
| 媒体库 | `organize-apply` | components/media/OrganizeWizard.tsx:270 | 待验 |  |
| 媒体库 | `organize-conflict-*` | components/media/OrganizeWizard.tsx:230 | 待验 |  |
| 媒体库 | `organize-preset-*` | components/media/OrganizeWizard.tsx:145 | 待验 |  |
| 媒体库 | `organize-preview` | components/media/OrganizeWizard.tsx:261 | 待验 |  |
| 媒体库 | `organize-row-action-*` | components/media/OrganizeWizard.tsx:214 | 待验 |  |
| 媒体库 | `organize-sum-*` | components/media/OrganizeWizard.tsx:194 | 待验 |  |
| 媒体库 | `organize-summary` | components/media/OrganizeWizard.tsx:184 | 待验 |  |
| 媒体库 | `organize-target` | components/media/OrganizeWizard.tsx:171 | 待验 |  |
| 媒体库 | `organize-template` | components/media/OrganizeWizard.tsx:129 | 待验 |  |
| 媒体库 | `organize-wizard` | components/media/OrganizeWizard.tsx:112 | NG | BUG-666 · N1 行为错：点遮罩即关，多步向导直接退出 |
| 媒体库 | `organize-written` | components/media/OrganizeWizard.tsx:200 | 待验 |  |
| 媒体库 | `photo-strip-item` | components/MediaViewer.tsx:1012 | 待验 |  |
| 媒体库 | `player-buffering` | components/media/VideoPlayer.tsx:2548 | 待验 |  |
| 媒体库 | `player-buffering-hint` | components/media/VideoPlayer.tsx:2553 | 待验 |  |
| 媒体库 | `player-debug-overlay` | components/media/VideoPlayer.tsx:1113 | 待验 |  |
| 媒体库 | `player-decode-error` | components/media/VideoPlayer.tsx:2643 | 待验 |  |
| 媒体库 | `player-frame-preview` | components/media/VideoPlayer.tsx:866 | 待验 |  |
| 媒体库 | `player-next` | components/media/VideoPlayer.tsx:2828 | 待验 |  |
| 媒体库 | `player-nobytes` | components/media/VideoPlayer.tsx:2609 | 待验 |  |
| 媒体库 | `player-open-original` | components/media/VideoPlayer.tsx:2630 | 待验 |  |
| 媒体库 | `player-pip` | components/media/VideoPlayer.tsx:3009 | 待验 |  |
| 媒体库 | `player-prev` | components/media/VideoPlayer.tsx:2795 | 待验 |  |
| 媒体库 | `player-raw-fallback` | components/media/VideoPlayer.tsx:2567 | 待验 |  |
| 媒体库 | `player-recache` | components/media/VideoPlayer.tsx:2620 | 待验 |  |
| 媒体库 | `player-skip-band` | components/media/VideoPlayer.tsx:922 | 待验 |  |
| 媒体库 | `player-time-text` | components/media/VideoPlayer.tsx:419 | 待验 |  |
| 媒体库 | `player-time-text-secondary` | components/media/VideoPlayer.tsx:425 | 待验 |  |
| 媒体库 | `player-timeline-hover` | components/media/VideoPlayer.tsx:844 | 待验 |  |
| 媒体库 | `player-timeline-mark` | components/media/VideoPlayer.tsx:944 | 待验 |  |
| 媒体库 | `series-actions` | components/media/SeriesDetail.tsx:1866 | 待验 |  |
| 媒体库 | `series-actions-row` | components/media/SeriesDetail.tsx:1863 | 待验 |  |
| 媒体库 | `series-album` | components/media/SeriesAlbum.tsx:39 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group` | components/media/SeriesAlbum.tsx:48 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group-count` | components/media/SeriesAlbum.tsx:59 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group-head` | components/media/SeriesAlbum.tsx:56 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group-row` | components/media/SeriesAlbum.tsx:63 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-item` | components/media/SeriesAlbum.tsx:70 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-back` | components/media/SeriesHero.tsx:77 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-bulk-export` | components/MediaLibraryPanel.tsx:2366 | 待验 |  |
| 媒体库 | `series-bulk-remove` | components/MediaLibraryPanel.tsx:2379 | 待验 |  |
| 媒体库 | `series-bulk-tag` | components/MediaLibraryPanel.tsx:2357 | 待验 |  |
| 媒体库 | `series-card` | components/media/SeriesCard.tsx:193 | 待验 |  |
| 媒体库 | `series-card-delete` | components/media/SeriesCard.tsx:278 | 待验 |  |
| 媒体库 | `series-card-root` | components/media/SeriesCard.tsx:144 | 待验 |  |
| 媒体库 | `series-card-select` | components/media/SeriesCard.tsx:163 | 待验 |  |
| 媒体库 | `series-confirm-delete-item` | components/MediaLibraryPanel.tsx:2760 | 待验 |  |
| 媒体库 | `series-confirm-delete-list` | components/MediaLibraryPanel.tsx:2754 | 待验 |  |
| 媒体库 | `series-confirm-keep-items` | components/MediaLibraryPanel.tsx:2771 | 待验 |  |
| 媒体库 | `series-content-kinds` | components/media/SeriesCard.tsx:259 | 待验 |  |
| 媒体库 | `series-cover` | components/media/SeriesDetail.tsx:1739 | 待验 |  |
| 媒体库 | `series-cover` | components/media/SeriesHero.tsx:155 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-cover-empty` | components/media/SeriesDetail.tsx:3786 | 待验 |  |
| 媒体库 | `series-cover-episode` | components/media/SeriesDetail.tsx:3750 | 待验 |  |
| 媒体库 | `series-cover-episodes` | components/media/SeriesDetail.tsx:3740 | 待验 |  |
| 媒体库 | `series-cover-layer-*` | components/media/SeriesDetail.tsx:3722 | 待验 |  |
| 媒体库 | `series-cover-layers` | components/media/SeriesDetail.tsx:3711 | 待验 |  |
| 媒体库 | `series-cover-loading` | components/media/SeriesDetail.tsx:3782 | 待验 |  |
| 媒体库 | `series-cover-option` | components/media/SeriesDetail.tsx:1335 | 待验 |  |
| 媒体库 | `series-cover-option-pending` | components/media/SeriesDetail.tsx:1361 | 待验 |  |
| 媒体库 | `series-cover-options` | components/media/SeriesDetail.tsx:1316 | 待验 |  |
| 媒体库 | `series-cover-pick` | components/media/SeriesDetail.tsx:1782 | 待验 |  |
| 媒体库 | `series-cover-picker` | components/media/SeriesDetail.tsx:3662 | 待验 |  |
| 媒体库 | `series-cover-reset` | components/media/SeriesDetail.tsx:3800 | 待验 |  |
| 媒体库 | `series-cover-target` | components/media/SeriesDetail.tsx:3674 | 待验 |  |
| 媒体库 | `series-cover-target-auto` | components/media/SeriesDetail.tsx:3703 | 待验 |  |
| 媒体库 | `series-cover-target-cover` | components/media/SeriesDetail.tsx:3678 | 待验 |  |
| 媒体库 | `series-cover-target-episode` | components/media/SeriesDetail.tsx:3691 | 待验 |  |
| 媒体库 | `series-create-dialog` | components/media/SeriesDialog.tsx:59 | NG | BUG-666 · N1 行为错：点遮罩即关，多步合并向导直接退出 |
| 媒体库 | `series-delete` | components/media/SeriesDetail.tsx:1926 | 待验 |  |
| 媒体库 | `series-delete` | components/media/SeriesHero.tsx:136 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-desc-edit` | components/media/SeriesDetail.tsx:2100 | 待验 |  |
| 媒体库 | `series-desc-edit` | components/media/SeriesHero.tsx:236 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-desc-input` | components/media/SeriesEditPanel.tsx:166 | 待验 |  |
| 媒体库 | `series-desc-label` | components/media/SeriesDetail.tsx:2057 | 待验 |  |
| 媒体库 | `series-desc-toggle` | components/media/SeriesDetail.tsx:2074 | 待验 |  |
| 媒体库 | `series-desc-toggle` | components/media/SeriesHero.tsx:225 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-description` | components/media/SeriesDetail.tsx:2087 | 待验 |  |
| 媒体库 | `series-description` | components/media/SeriesHero.tsx:215 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-edit` | components/media/SeriesDetail.tsx:1914 | 待验 |  |
| 媒体库 | `series-edit` | components/media/SeriesHero.tsx:88 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-edit-panel` | components/media/SeriesEditPanel.tsx:118 | 待验 |  |
| 媒体库 | `series-fav-filter` | components/MediaLibraryPanel.tsx:2131 | 待验 |  |
| 媒体库 | `series-fav-toggle` | components/media/SeriesDetail.tsx:1688 | 待验 |  |
| 媒体库 | `series-gap-bar` | components/media/SeriesDetail.tsx:2180 | 待验 |  |
| 媒体库 | `series-hero` | components/media/SeriesHero.tsx:69 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-hero-export` | components/media/SeriesHero.tsx:125 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-hero-tags` | components/media/SeriesDetail.tsx:1842 | 待验 |  |
| 媒体库 | `series-hero-tags` | components/media/SeriesHero.tsx:198 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-merge` | components/media/SeriesDetail.tsx:1888 | 待验 |  |
| 媒体库 | `series-merge` | components/media/SeriesHero.tsx:111 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-merge-confirm-warn` | components/media/SeriesDialog.tsx:483 | 待验 |  |
| 媒体库 | `series-merge-keep-option` | components/media/SeriesDialog.tsx:417 | 待验 |  |
| 媒体库 | `series-merge-merge-in-list` | components/media/SeriesDialog.tsx:462 | 待验 |  |
| 媒体库 | `series-merge-multi-back` | components/media/SeriesDialog.tsx:536 | 待验 |  |
| 媒体库 | `series-merge-multi-cancel` | components/media/SeriesDialog.tsx:524 | 待验 |  |
| 媒体库 | `series-merge-multi-confirm` | components/media/SeriesDialog.tsx:545 | 待验 |  |
| 媒体库 | `series-merge-multi-dialog` | components/media/SeriesDialog.tsx:390 | NG | BUG-666 · N1 行为错：点遮罩即关，多步合并向导直接退出 |
| 媒体库 | `series-merge-multi-next` | components/media/SeriesDialog.tsx:561 | 待验 |  |
| 媒体库 | `series-merge-result` | components/media/SeriesDialog.tsx:507 | 待验 |  |
| 媒体库 | `series-merge-target-badge` | components/media/SeriesDialog.tsx:439 | 待验 |  |
| 媒体库 | `series-merge-wall` | components/MediaLibraryPanel.tsx:2346 | 待验 |  |
| 媒体库 | `series-meta` | components/media/SeriesDetail.tsx:1802 | 待验 |  |
| 媒体库 | `series-meta` | components/media/SeriesHero.tsx:190 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-multi-exit` | components/media/SeriesDetail.tsx:1996 | 待验 |  |
| 媒体库 | `series-multi-play` | components/media/SeriesDetail.tsx:2021 | 待验 |  |
| 媒体库 | `series-normalize` | components/media/SeriesDetail.tsx:1877 | 待验 |  |
| 媒体库 | `series-normalize-apply` | components/media/SeriesDetail.tsx:3999 | 待验 |  |
| 媒体库 | `series-normalize-close` | components/media/SeriesDetail.tsx:3986 | 待验 |  |
| 媒体库 | `series-normalize-dialog` | components/media/SeriesDetail.tsx:3871 | 待验 |  |
| 媒体库 | `series-normalize-empty` | components/media/SeriesDetail.tsx:3895 | 待验 |  |
| 媒体库 | `series-normalize-error` | components/media/SeriesDetail.tsx:3888 | 待验 |  |
| 媒体库 | `series-normalize-loading` | components/media/SeriesDetail.tsx:3884 | 待验 |  |
| 媒体库 | `series-normalize-path-row` | components/media/SeriesDetail.tsx:3966 | 待验 |  |
| 媒体库 | `series-normalize-paths` | components/media/SeriesDetail.tsx:3956 | 待验 |  |
| 媒体库 | `series-normalize-plan` | components/media/SeriesDetail.tsx:3899 | 待验 |  |
| 媒体库 | `series-normalize-renumber` | components/media/SeriesDetail.tsx:3906 | 待验 |  |
| 媒体库 | `series-normalize-renumber-row` | components/media/SeriesDetail.tsx:3916 | 待验 |  |
| 媒体库 | `series-normalize-title-row` | components/media/SeriesDetail.tsx:3938 | 待验 |  |
| 媒体库 | `series-normalize-titles` | components/media/SeriesDetail.tsx:3928 | 待验 |  |
| 媒体库 | `series-overview` | components/media/SeriesDetail.tsx:1716 | 待验 |  |
| 媒体库 | `series-play-selected` | components/media/SeriesDetail.tsx:2270 | 待验 |  |
| 媒体库 | `series-recache-gap` | components/media/SeriesDetail.tsx:2215 | 待验 |  |
| 媒体库 | `series-recache-missing` | components/media/SeriesDetail.tsx:2202 | 待验 |  |
| 媒体库 | `series-save` | components/media/SeriesEditPanel.tsx:214 | 待验 |  |
| 媒体库 | `series-select-all` | components/media/SeriesDetail.tsx:2258 | 待验 |  |
| 媒体库 | `series-select-bar` | components/media/SeriesDetail.tsx:2244 | 待验 |  |
| 媒体库 | `series-select-count` | components/media/SeriesDetail.tsx:2248 | 待验 |  |
| 媒体库 | `series-selection-clear` | components/MediaLibraryPanel.tsx:2392 | 待验 |  |
| 媒体库 | `series-split` | components/media/SeriesDetail.tsx:1903 | 待验 |  |
| 媒体库 | `series-split-confirm` | components/media/SeriesDetail.tsx:4132 | 待验 |  |
| 媒体库 | `series-split-dialog` | components/media/SeriesDetail.tsx:4014 | 待验 |  |
| 媒体库 | `series-split-option` | components/media/SeriesDetail.tsx:4033 | 待验 |  |
| 媒体库 | `series-split-source` | components/media/SeriesDetail.tsx:4068 | 待验 |  |
| 媒体库 | `series-split-source-preview` | components/media/SeriesDetail.tsx:4091 | 待验 |  |
| 媒体库 | `series-split-title` | components/media/SeriesDetail.tsx:4111 | 待验 |  |
| 媒体库 | `series-tab-episodes` | components/media/SeriesDetail.tsx:1948 | 待验 |  |
| 媒体库 | `series-tab-intro` | components/media/SeriesDetail.tsx:1962 | 待验 |  |
| 媒体库 | `series-tag-edit` | components/media/SeriesHero.tsx:99 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-title` | components/media/SeriesDetail.tsx:1679 | 待验 |  |
| 媒体库 | `series-title` | components/media/SeriesHero.tsx:184 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-title-clean` | components/media/SeriesEditPanel.tsx:147 | 待验 |  |
| 媒体库 | `series-title-clean-empty` | components/media/SeriesEditPanel.tsx:152 | 待验 |  |
| 媒体库 | `series-title-input` | components/media/SeriesEditPanel.tsx:131 | 待验 |  |
| 媒体库 | `series-title-row` | components/media/SeriesDetail.tsx:1675 | 待验 |  |
| 媒体库 | `series-transcode-notice` | components/media/SeriesDetail.tsx:2280 | 待验 |  |
| 媒体库 | `series-video-count` | components/media/SeriesCard.tsx:233 | 待验 |  |
| 媒体库 | `series-view-tabs` | components/media/SeriesDetail.tsx:1940 | 待验 |  |
| 媒体库 | `series-wall-scroll` | components/MediaLibraryPanel.tsx:2117 | 待验 |  |
| 媒体库 | `series-year-input` | components/media/SeriesEditPanel.tsx:190 | 待验 |  |
| 媒体库 | `skip-segment-editor` | components/media/SkipSegmentEditor.tsx:101 | 待验 |  |
| 媒体库 | `tag-manager-search` | components/media/TagManagerDialog.tsx:336 | 待验 |  |
| 媒体库 | `tag-new-input` | components/media/TagManagerDialog.tsx:313 | 待验 |  |
| 媒体库 | `tag-new-submit` | components/media/TagManagerDialog.tsx:321 | 待验 |  |
| 媒体库 | `tag-option-*` | components/media/TagManagerDialog.tsx:117 | 待验 |  |
| 媒体库 | `tag-picked` | components/media/TagManagerDialog.tsx:71 | 待验 |  |
| 媒体库 | `tag-picked-*` | components/media/TagManagerDialog.tsx:78 | 待验 |  |
| 媒体库 | `tag-picker-create` | components/media/TagManagerDialog.tsx:135 | 待验 |  |
| 媒体库 | `tag-picker-input` | components/media/TagManagerDialog.tsx:99 | 待验 |  |
| 媒体库 | `tag-row-*` | components/media/TagManagerDialog.tsx:348 | 待验 |  |
| 媒体库 | `viewer-info` | components/MediaViewer.tsx:928 | 待验 |  |
| 媒体库 | `viewer-next` | components/MediaViewer.tsx:841 | 待验 |  |
| 媒体库 | `viewer-play-alert` | components/MediaViewer.tsx:660 | 待验 |  |
| 媒体库 | `viewer-play-alert-detail` | components/MediaViewer.tsx:667 | 待验 |  |
| 媒体库 | `viewer-play-alert-fix` | components/MediaViewer.tsx:684 | 待验 |  |
| 媒体库 | `viewer-play-alert-reason` | components/MediaViewer.tsx:675 | 待验 |  |
| 媒体库 | `viewer-play-alert-word` | components/MediaViewer.tsx:663 | 待验 |  |
| 媒体库 | `viewer-play-fix-msg` | components/MediaViewer.tsx:695 | 待验 |  |
| 媒体库 | `viewer-play-state` | components/media/episodePlayState.tsx:242 | 待验 |  |
| 媒体库 | `viewer-position` | components/MediaViewer.tsx:617 | 待验 |  |
| 媒体库 | `viewer-prev` | components/MediaViewer.tsx:747 | 待验 |  |
| 媒体库 | `viewer-side` | components/MediaViewer.tsx:863 | 待验 |  |
| 媒体库 | `viewer-side-tabs` | components/MediaViewer.tsx:868 | 待验 |  |
| 媒体库 | `viewer-side-toggle` | components/MediaViewer.tsx:637 | 待验 |  |
| 媒体库 | `viewer-tab-info` | components/MediaViewer.tsx:894 | 待验 |  |
| 媒体库 | `viewer-tab-list` | components/MediaViewer.tsx:880 | 待验 |  |
| 媒体库 | `viewer-text` | components/MediaViewer.tsx:980 | 待验 |  |
| 媒体库 | `viewer-title` | components/MediaViewer.tsx:599 | 待验 |  |
| 设置 | `${testPrefix}-*` | components/SettingsPanel.tsx:162 | 待验 |  |
| 设置 | `about-engine` | components/SettingsPanel.tsx:2251 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-build` | components/SettingsPanel.tsx:2276 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-build-mismatch` | components/SettingsPanel.tsx:2311 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-restart` | components/SettingsPanel.tsx:2291 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-restart-error` | components/SettingsPanel.tsx:2322 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-stale` | components/SettingsPanel.tsx:2303 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-started` | components/SettingsPanel.tsx:2282 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-logs` | components/SettingsPanel.tsx:2473 | 待验 |  |
| 设置 | `about-logs-dir` | components/SettingsPanel.tsx:2490 | 待验 |  |
| 设置 | `about-logs-hint` | components/SettingsPanel.tsx:2497 | 待验 |  |
| 设置 | `about-logs-open` | components/SettingsPanel.tsx:2483 | 待验 |  |
| 设置 | `about-plugin-*` | components/SettingsPanel.tsx:2352 | 待验 |  |
| 设置 | `about-plugin-binary-*` | components/SettingsPanel.tsx:2443 | 待验 |  |
| 设置 | `about-plugin-list` | components/SettingsPanel.tsx:2342 | 待验 |  |
| 设置 | `about-plugin-tg-error` | components/SettingsPanel.tsx:2435 | 待验 |  |
| 设置 | `about-plugin-tg-service` | components/SettingsPanel.tsx:2407 | 待验 |  |
| 设置 | `about-plugins` | components/SettingsPanel.tsx:2335 | 待验 |  |
| 设置 | `about-plugins-runtime` | components/SettingsPanel.tsx:2402 | 待验 |  |
| 设置 | `about-plugins-unknown` | components/SettingsPanel.tsx:2344 | 待验 |  |
| 设置 | `clear-cache-files` | components/SettingsPanel.tsx:1617 | 待验 |  |
| 设置 | `clear-cache-orphan-hint` | components/SettingsPanel.tsx:1601 | 待验 |  |
| 设置 | `clear-cache-usage` | components/SettingsPanel.tsx:1591 | 待验 |  |
| 设置 | `download-dir-apply` | components/SettingsPanel.tsx:1189 | 待验 |  |
| 设置 | `download-dir-apply-scope` | components/SettingsPanel.tsx:1196 | 待验 |  |
| 设置 | `download-dir-effective` | components/SettingsPanel.tsx:1202 | 待验 |  |
| 设置 | `download-dir-picker` | components/SettingsPanel.tsx:1165 | 待验 |  |
| 设置 | `ffmpeg-effective` | components/SettingsPanel.tsx:1799 | 待验 |  |
| 设置 | `ffmpeg-enabled` | components/SettingsPanel.tsx:1677 | 待验 |  |
| 设置 | `ffmpeg-hwaccel-device` | components/SettingsPanel.tsx:1718 | 待验 |  |
| 设置 | `ffmpeg-hwaccel-hint` | components/SettingsPanel.tsx:1685 | 待验 |  |
| 设置 | `ffmpeg-hwencode` | components/SettingsPanel.tsx:1735 | 待验 |  |
| 设置 | `ffmpeg-manual-fallback` | components/SettingsPanel.tsx:1762 | 待验 |  |
| 设置 | `ffmpeg-missing` | components/SettingsPanel.tsx:1773 | 待验 |  |
| 设置 | `ffmpeg-path` | components/SettingsPanel.tsx:1753 | 待验 |  |
| 设置 | `ffmpeg-proxy-max` | components/SettingsPanel.tsx:1795 | 待验 |  |
| 设置 | `ffmpeg-resolved` | components/SettingsPanel.tsx:1767 | 待验 |  |
| 设置 | `ffmpeg-settings` | components/SettingsPanel.tsx:1661 | 待验 |  |
| 设置 | `ffmpeg-settings-unavailable` | components/SettingsPanel.tsx:1804 | 待验 |  |
| 设置 | `lib-root-readonly` | components/SettingsPanel.tsx:1225 | 待验 |  |
| 设置 | `managed-root-add` | components/SettingsPanel.tsx:1354 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-new-picker` | components/SettingsPanel.tsx:1335 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-remove` | components/SettingsPanel.tsx:1325 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-row` | components/SettingsPanel.tsx:1282 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-set-primary` | components/SettingsPanel.tsx:1311 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots` | components/SettingsPanel.tsx:1259 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots-error` | components/SettingsPanel.tsx:1272 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `network-apply` | components/SettingsPanel.tsx:1943 | 待验 |  |
| 设置 | `plugins-binary-unavailable` | components/SettingsPanel.tsx:1647 | 待验 |  |
| 设置 | `plugins-registry-error` | components/SettingsPanel.tsx:1810 | 待验 |  |
| 设置 | `settings-conn-error` | components/SettingsPanel.tsx:1378 | 待验 |  |
| 设置 | `settings-lib-hint` | components/SettingsPanel.tsx:1244 | 待验 |  |
| 设置 | `settings-lib-open` | components/SettingsPanel.tsx:1236 | 待验 |  |
| 设置 | `settings-reset-downloads` | components/SettingsPanel.tsx:1526 | 待验 |  |
| 设置 | `settings-reset-network` | components/SettingsPanel.tsx:1960 | 待验 |  |
| 设置 | `settings-tab-*` | components/SettingsPanel.tsx:1122 | 待验 |  |
| 设置 | `ytdlp-boundary` | components/SettingsPanel.tsx:1850 | 待验 |  |
| 设置 | `ytdlp-enabled` | components/SettingsPanel.tsx:1828 | 待验 |  |
| 设置 | `ytdlp-path` | components/SettingsPanel.tsx:1845 | 待验 |  |
| 设置 | `ytdlp-settings` | components/SettingsPanel.tsx:1815 | 待验 |  |
| 设置 | `ytdlp-settings-unavailable` | components/SettingsPanel.tsx:1856 | 待验 |  |
| TG 插件 | `album-cache-ingest` | components/TgPanel.tsx:5579 | 待验 |  |
| TG 插件 | `album-collapse` | components/TgPanel.tsx:5340 | 待验 |  |
| TG 插件 | `album-cover` | components/TgPanel.tsx:5381 | 待验 |  |
| TG 插件 | `album-cover-count` | components/TgPanel.tsx:5403 | 待验 |  |
| TG 插件 | `album-cover-single` | components/TgPanel.tsx:5419 | 待验 |  |
| TG 插件 | `album-done` | components/TgPanel.tsx:5603 | 待验 |  |
| TG 插件 | `album-grid` | components/TgPanel.tsx:5472 | 待验 |  |
| TG 插件 | `album-open` | components/TgPanel.tsx:5611 | 待验 |  |
| TG 插件 | `album-progress` | components/TgPanel.tsx:5545 | 待验 |  |
| TG 插件 | `album-queued` | components/TgPanel.tsx:5541 | 待验 |  |
| TG 插件 | `bubble-cache-ingest` | components/TgPanel.tsx:4408 | 待验 |  |
| TG 插件 | `bubble-item-bytes` | components/TgPanel.tsx:4305 | 待验 |  |
| TG 插件 | `bubble-open` | components/TgPanel.tsx:4367 | 待验 |  |
| TG 插件 | `bubble-open-system` | components/TgPanel.tsx:4356 | 待验 |  |
| TG 插件 | `cache-batch-bar` | components/CacheManagerDialog.tsx:1070 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-cancel` | components/CacheManagerDialog.tsx:1144 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-counts` | components/CacheManagerDialog.tsx:1074 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-delete` | components/CacheManagerDialog.tsx:1154 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-prefer-download` | components/CacheManagerDialog.tsx:1098 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-retry` | components/CacheManagerDialog.tsx:1126 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-unpin` | components/CacheManagerDialog.tsx:1108 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-close` | components/CacheManagerDialog.tsx:944 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch` | components/CacheManagerDialog.tsx:1166 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch-no` | components/CacheManagerDialog.tsx:1188 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch-yes` | components/CacheManagerDialog.tsx:1179 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline` | components/CacheManagerDialog.tsx:462 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline-no` | components/CacheManagerDialog.tsx:482 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline-yes` | components/CacheManagerDialog.tsx:473 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-ingest-summary` | components/CacheManagerDialog.tsx:992 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-manager` | components/CacheManagerDialog.tsx:930 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-manager-overlay` | components/CacheManagerDialog.tsx:920 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-more-toggle` | components/CacheManagerDialog.tsx:1240 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-scope-*` | components/CacheManagerDialog.tsx:1026 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-all` | components/CacheManagerDialog.tsx:1049 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-bar` | components/CacheManagerDialog.tsx:1038 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-row` | components/CacheManagerDialog.tsx:300 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-selected-count` | components/CacheManagerDialog.tsx:1053 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-tab-*` | components/CacheManagerDialog.tsx:971 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-tabs` | components/CacheManagerDialog.tsx:954 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-cancel` | components/CacheManagerDialog.tsx:396 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-cancel-prefer` | components/CacheManagerDialog.tsx:363 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-delete` | components/CacheManagerDialog.tsx:408 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-golibrary` | components/CacheManagerDialog.tsx:374 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-notinlib` | components/CacheManagerDialog.tsx:454 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-prefer-download` | components/CacheManagerDialog.tsx:350 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-prioritized` | components/CacheManagerDialog.tsx:317 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-reason` | components/CacheManagerDialog.tsx:434 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-retry` | components/CacheManagerDialog.tsx:385 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-row` | components/CacheManagerDialog.tsx:283 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `channel-collapse-toggle` | components/TgPanel.tsx:3417 | 待验 |  |
| TG 插件 | `filter-collapse-toggle` | components/TgPanel.tsx:2965 | 待验 |  |
| TG 插件 | `ingest-summary-active` | components/CacheManagerDialog.tsx:998 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-done` | components/CacheManagerDialog.tsx:994 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-failed` | components/CacheManagerDialog.tsx:1002 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `monitor-collapse-toggle` | components/TgPanel.tsx:2458 | 待验 |  |
| TG 插件 | `tg-album-tile-*` | components/TgPanel.tsx:5489 | 待验 |  |
| TG 插件 | `tg-avatar` | components/TgAvatar.tsx:50 | 待验 |  |
| TG 插件 | `tg-cache-manager-entry` | components/TgCacheEntry.tsx:47 | 待验 |  |
| TG 插件 | `tg-channel-header` | components/TgPanel.tsx:3759 | 待验 |  |
| TG 插件 | `tg-channel-monitor-switch-slot` | components/TgPanel.tsx:3739 | 待验 |  |
| TG 插件 | `tg-filter-add` | components/TgPanel.tsx:3147 | 待验 |  |
| TG 插件 | `tg-filter-back` | components/TgFilterPanel.tsx:467 | 待验 |  |
| TG 插件 | `tg-filter-cache-cancel` | components/TgPanel.tsx:5179 | 待验 |  |
| TG 插件 | `tg-filter-cache-dialog` | components/TgPanel.tsx:4789 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup` | components/TgPanel.tsx:5114 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-new` | components/TgPanel.tsx:5138 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-use` | components/TgPanel.tsx:5129 | 待验 |  |
| TG 插件 | `tg-filter-cache-empty` | components/TgPanel.tsx:4845 | 待验 |  |
| TG 插件 | `tg-filter-cache-error` | components/TgPanel.tsx:5147 | 待验 |  |
| TG 插件 | `tg-filter-cache-forecast` | components/TgPanel.tsx:5024 | 待验 |  |
| TG 插件 | `tg-filter-cache-memory` | components/TgPanel.tsx:4813 | 待验 |  |
| TG 插件 | `tg-filter-cache-meta` | components/TgPanel.tsx:4798 | 待验 |  |
| TG 插件 | `tg-filter-cache-name` | components/TgPanel.tsx:4833 | 待验 |  |
| TG 插件 | `tg-filter-cache-num-*` | components/TgPanel.tsx:5074 | 待验 |  |
| TG 插件 | `tg-filter-cache-num-start` | components/TgPanel.tsx:5090 | 待验 |  |
| TG 插件 | `tg-filter-cache-numbering` | components/TgPanel.tsx:5019 | 待验 |  |
| TG 插件 | `tg-filter-cache-order` | components/TgPanel.tsx:4936 | 待验 |  |
| TG 插件 | `tg-filter-cache-order-kind` | components/TgPanel.tsx:4973 | 待验 |  |
| TG 插件 | `tg-filter-cache-order-row` | components/TgPanel.tsx:4954 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename` | components/TgPanel.tsx:4918 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-input` | components/TgPanel.tsx:4896 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-save` | components/TgPanel.tsx:4904 | 待验 |  |
| TG 插件 | `tg-filter-cache-season` | components/TgPanel.tsx:5101 | 待验 |  |
| TG 插件 | `tg-filter-cache-series` | components/TgPanel.tsx:4867 | 待验 |  |
| TG 插件 | `tg-filter-cache-submit` | components/TgPanel.tsx:5188 | 待验 |  |
| TG 插件 | `tg-filter-cache-target` | components/TgPanel.tsx:5161 | 待验 |  |
| TG 插件 | `tg-filter-chip` | components/TgPanel.tsx:3240 | 待验 |  |
| TG 插件 | `tg-filter-dialog` | components/TgPanel.tsx:3101 | 待验 |  |
| TG 插件 | `tg-filter-done` | components/TgPanel.tsx:3353 | 待验 |  |
| TG 插件 | `tg-filter-done-badge` | components/TgPanel.tsx:3290 | 待验 |  |
| TG 插件 | `tg-filter-edit` | components/TgPanel.tsx:3338 | 待验 |  |
| TG 插件 | `tg-filter-edit-dialog` | components/TgPanel.tsx:3035 | 待验 |  |
| TG 插件 | `tg-filter-edit-hint` | components/TgPanel.tsx:3071 | 待验 |  |
| TG 插件 | `tg-filter-edit-keyword` | components/TgPanel.tsx:3067 | 待验 |  |
| TG 插件 | `tg-filter-edit-label` | components/TgPanel.tsx:3053 | 待验 |  |
| TG 插件 | `tg-filter-edit-save` | components/TgPanel.tsx:3090 | 待验 |  |
| TG 插件 | `tg-filter-fold-toggle` | components/TgPanel.tsx:3389 | 待验 |  |
| TG 插件 | `tg-filter-hits` | components/TgFilterPanel.tsx:487 | 待验 |  |
| TG 插件 | `tg-filter-hits-count` | components/TgPanel.tsx:3274 | 待验 |  |
| TG 插件 | `tg-filter-ingest` | components/TgFilterPanel.tsx:747 | 待验 |  |
| TG 插件 | `tg-filter-input` | components/TgPanel.tsx:3117 | 待验 |  |
| TG 插件 | `tg-filter-label-input` | components/TgPanel.tsx:3129 | 待验 |  |
| TG 插件 | `tg-filter-list` | components/TgPanel.tsx:3187 | 待验 |  |
| TG 插件 | `tg-filter-load-more` | components/TgFilterPanel.tsx:715 | 待验 |  |
| TG 插件 | `tg-filter-member` | components/TgFilterPanel.tsx:623 | 待验 |  |
| TG 插件 | `tg-filter-member-link` | components/TgFilterPanel.tsx:660 | 待验 |  |
| TG 插件 | `tg-filter-members` | components/TgFilterPanel.tsx:605 | 待验 |  |
| TG 插件 | `tg-filter-new` | components/TgPanel.tsx:3012 | 待验 |  |
| TG 插件 | `tg-filter-new-badge` | components/TgPanel.tsx:3257 | 待验 |  |
| TG 插件 | `tg-filter-notice` | components/TgFilterPanel.tsx:755 | 待验 |  |
| TG 插件 | `tg-filter-origin-link` | components/TgFilterPanel.tsx:590 | 待验 |  |
| TG 插件 | `tg-filter-panel` | components/TgFilterPanel.tsx:460 | 待验 |  |
| TG 插件 | `tg-filter-remove` | components/TgPanel.tsx:3371 | 待验 |  |
| TG 插件 | `tg-filter-row` | components/TgPanel.tsx:3207 | 待验 |  |
| TG 插件 | `tg-filter-row-actions` | components/TgPanel.tsx:3316 | 待验 |  |
| TG 插件 | `tg-filter-scope-hint` | components/TgPanel.tsx:3179 | 待验 |  |
| TG 插件 | `tg-filter-search` | components/TgPanel.tsx:3168 | 待验 |  |
| TG 插件 | `tg-filter-search-toggle` | components/TgPanel.tsx:2989 | 待验 |  |
| TG 插件 | `tg-filter-select-all` | components/TgFilterPanel.tsx:729 | 待验 |  |
| TG 插件 | `tg-filter-selected-count` | components/TgFilterPanel.tsx:738 | 待验 |  |
| TG 插件 | `tg-filter-submitted` | components/TgFilterPanel.tsx:553 | 待验 |  |
| TG 插件 | `tg-global-search` | components/TgGlobalSearch.tsx:52 | 待验 |  |
| TG 插件 | `tg-global-search-clear` | components/TgGlobalSearch.tsx:104 | 待验 |  |
| TG 插件 | `tg-global-search-input` | components/TgGlobalSearch.tsx:82 | 待验 |  |
| TG 插件 | `tg-global-search-searching` | components/TgGlobalSearch.tsx:88 | 待验 |  |
| TG 插件 | `tg-group-channel-open` | components/TgPanel.tsx:3716 | 待验 |  |
| TG 插件 | `tg-group-row` | components/TgPanel.tsx:3462 | 待验 |  |
| TG 插件 | `tg-group-search-clear` | components/TgPanel.tsx:3685 | 待验 |  |
| TG 插件 | `tg-group-search-scope` | components/TgPanel.tsx:3669 | 待验 |  |
| TG 插件 | `tg-hit-cache-ingest` | components/TgPanel.tsx:3640 | 待验 |  |
| TG 插件 | `tg-link-embed` | components/TgPanel.tsx:4160 | 待验 |  |
| TG 插件 | `tg-link-open-app` | components/TgPanel.tsx:4191 | 待验 |  |
| TG 插件 | `tg-located-pin` | components/TgPanel.tsx:3896 | 待验 |  |
| TG 插件 | `tg-locating` | components/TgPanel.tsx:3873 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bar` | components/TgPanel.tsx:2716 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bounds` | components/TgPanel.tsx:2663 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-cancel` | components/TgPanel.tsx:2650 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-close` | components/TgPanel.tsx:2785 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-date` | components/TgPanel.tsx:2771 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-days` | components/TgPanel.tsx:2684 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-done` | components/TgPanel.tsx:2700 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-form` | components/TgPanel.tsx:2753 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-last` | components/TgPanel.tsx:2740 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-latest` | components/TgPanel.tsx:2708 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-open` | components/TgPanel.tsx:2542 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-progress` | components/TgPanel.tsx:2634 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reached` | components/TgPanel.tsx:2670 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reading` | components/TgPanel.tsx:2693 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-remaining` | components/TgPanel.tsx:2676 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-start` | components/TgPanel.tsx:2798 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-target` | components/TgPanel.tsx:2667 | 待验 |  |
| TG 插件 | `tg-monitor-list` | components/TgPanel.tsx:2493 | 待验 |  |
| TG 插件 | `tg-monitor-new-badge` | components/TgPanel.tsx:2528 | 待验 |  |
| TG 插件 | `tg-monitor-overlay` | components/TgPanel.tsx:3502 | 待验 |  |
| TG 插件 | `tg-monitor-row` | components/TgPanel.tsx:2513 | 待验 |  |
| TG 插件 | `tg-monitor-row-switch-slot` | components/TgPanel.tsx:2573 | 待验 |  |
| TG 插件 | `tg-onboard-bind` | domains/tg/TgOnboarding.tsx:183 | 待验 |  |
| TG 插件 | `tg-onboard-diag` | domains/tg/TgOnboarding.tsx:137 | 待验 |  |
| TG 插件 | `tg-onboard-diag-copy` | domains/tg/TgOnboarding.tsx:142 | 待验 |  |
| TG 插件 | `tg-onboard-enable` | domains/tg/TgOnboarding.tsx:167 | 待验 |  |
| TG 插件 | `tg-onboard-last-error` | domains/tg/TgOnboarding.tsx:154 | 待验 |  |
| TG 插件 | `tg-panel-broken` | components/TgPanel.tsx:2852 | 待验 |  |
| TG 插件 | `tg-panel-broken-title` | components/TgPanel.tsx:2854 | 待验 |  |
| TG 插件 | `tg-panel-root` | components/TgPanel.tsx:2820 | 待验 |  |
| TG 插件 | `tg-retry` | components/TgPanel.tsx:2873 | 待验 |  |
| TG 插件 | `tg-retry-hint` | components/TgPanel.tsx:2879 | 待验 |  |
| TG 插件 | `tg-search-result-keyword` | components/TgPanel.tsx:3550 | 待验 |  |
| TG 插件 | `tg-search-result-title` | components/TgPanel.tsx:3543 | 待验 |  |
| 下载 | `dl-batch-cancel` | domains/download/DownloadPanel.tsx:488 | 待验 |  |
| 下载 | `dl-batch-clear` | domains/download/DownloadPanel.tsx:454 | 待验 |  |
| 下载 | `dl-batch-retry` | domains/download/DownloadPanel.tsx:469 | 待验 |  |
| 下载 | `dl-batch-retryable` | domains/download/DownloadPanel.tsx:478 | 待验 |  |
| 下载 | `dl-empty` | domains/download/DownloadPanel.tsx:510 | 待验 |  |
| 下载 | `dl-error` | domains/download/DownloadPanel.tsx:408 | 待验 |  |
| 下载 | `dl-tg-unavailable` | domains/download/DownloadPanel.tsx:498 | 待验 |  |
| 下载 | `download-integrity` | domains/download/DownloadDetailSheet.tsx:135 | 待验 |  |
| 下载 | `download-item-stamp` | domains/download/DownloadItem.tsx:193 | 待验 |  |
| 下载 | `ingest-detail-sheet` | domains/download/IngestDetailSheet.tsx:327 | NG | BUG-666 · N1 行为错：点遮罩即关，勾选与批量选择丢失 |
| 下载 | `ingest-detail-sheet-close` | domains/download/IngestDetailSheet.tsx:352 | 待验 |  |
| 下载 | `ingest-group-bytes` | domains/download/IngestGroupRow.tsx:301 | 待验 |  |
| 下载 | `ingest-group-interrupted-reason` | domains/download/IngestGroupRow.tsx:323 | 待验 |  |
| 下载 | `ingest-group-origin` | domains/download/IngestGroupRow.tsx:224 | 待验 |  |
| 下载 | `ingest-group-origin-ext` | domains/download/IngestGroupRow.tsx:236 | 待验 |  |
| 下载 | `ingest-group-prioritized` | domains/download/IngestGroupRow.tsx:256 | 待验 |  |
| 下载 | `ingest-group-progress` | domains/download/IngestGroupRow.tsx:296 | 待验 |  |
| 下载 | `ingest-group-runs` | domains/download/IngestGroupRow.tsx:265 | 待验 |  |
| 下载 | `ingest-sheet-bulk-bar` | domains/download/IngestDetailSheet.tsx:849 | 待验 |  |
| 下载 | `ingest-sheet-col-date` | domains/download/IngestDetailSheet.tsx:531 | 待验 |  |
| 下载 | `ingest-sheet-col-kind` | domains/download/IngestDetailSheet.tsx:526 | 待验 |  |
| 下载 | `ingest-sheet-col-name` | domains/download/IngestDetailSheet.tsx:527 | 待验 |  |
| 下载 | `ingest-sheet-col-progress` | domains/download/IngestDetailSheet.tsx:532 | 待验 |  |
| 下载 | `ingest-sheet-col-size` | domains/download/IngestDetailSheet.tsx:528 | 待验 |  |
| 下载 | `ingest-sheet-col-state` | domains/download/IngestDetailSheet.tsx:535 | 待验 |  |
| 下载 | `ingest-sheet-count` | domains/download/IngestDetailSheet.tsx:362 | 待验 |  |
| 下载 | `ingest-sheet-download-selected` | domains/download/IngestDetailSheet.tsx:880 | 待验 |  |
| 下载 | `ingest-sheet-entries` | domains/download/IngestDetailSheet.tsx:537 | 待验 |  |
| 下载 | `ingest-sheet-entry` | domains/download/IngestDetailSheet.tsx:699 | 待验 |  |
| 下载 | `ingest-sheet-entry-counts` | domains/download/IngestDetailSheet.tsx:443 | 待验 |  |
| 下载 | `ingest-sheet-entry-date` | domains/download/IngestDetailSheet.tsx:768 | 待验 |  |
| 下载 | `ingest-sheet-entry-header` | domains/download/IngestDetailSheet.tsx:500 | 待验 |  |
| 下载 | `ingest-sheet-entry-kind` | domains/download/IngestDetailSheet.tsx:729 | 待验 |  |
| 下载 | `ingest-sheet-entry-progress` | domains/download/IngestDetailSheet.tsx:779 | 待验 |  |
| 下载 | `ingest-sheet-entry-size` | domains/download/IngestDetailSheet.tsx:752 | 待验 |  |
| 下载 | `ingest-sheet-entry-state` | domains/download/IngestDetailSheet.tsx:796 | 待验 |  |
| 下载 | `ingest-sheet-entry-title` | domains/download/IngestDetailSheet.tsx:743 | 待验 |  |
| 下载 | `ingest-sheet-eta` | domains/download/IngestDetailSheet.tsx:399 | 待验 |  |
| 下载 | `ingest-sheet-help` | domains/download/IngestDetailSheet.tsx:473 | 待验 |  |
| 下载 | `ingest-sheet-help-panel` | domains/download/IngestDetailSheet.tsx:480 | 待验 |  |
| 下载 | `ingest-sheet-history` | domains/download/IngestDetailSheet.tsx:813 | 待验 |  |
| 下载 | `ingest-sheet-history-item` | domains/download/IngestDetailSheet.tsx:818 | 待验 |  |
| 下载 | `ingest-sheet-select-all` | domains/download/IngestDetailSheet.tsx:511 | 待验 |  |
| 下载 | `ingest-sheet-speed` | domains/download/IngestDetailSheet.tsx:382 | 待验 |  |
| 下载 | `ingest-sheet-speed-stale` | domains/download/IngestDetailSheet.tsx:385 | 待验 |  |
| 外壳 | `boot-gate` | shell/BootGate.tsx:162 | 待验 |  |
| 外壳 | `boot-gate-error` | shell/BootGate.tsx:190 | 待验 |  |
| 外壳 | `boot-gate-error-detail` | shell/BootGate.tsx:196 | 待验 |  |
| 外壳 | `boot-gate-retry` | shell/BootGate.tsx:204 | 待验 |  |
| 外壳 | `boot-gate-starting` | shell/BootGate.tsx:183 | 待验 |  |
| 外壳 | `boot-skeleton` | shell/BootGate.tsx:76 | 待验 |  |
| 外壳 | `context-active` | shell/ContextBarStatus.tsx:47 | 待验 |  |
| 外壳 | `context-bar` | shell/ContextBar.tsx:295 | 待验 |  |
| 外壳 | `context-bar-header` | shell/MainLayout.tsx:450 | 待验 |  |
| 外壳 | `context-bar-sub` | shell/ContextBar.tsx:219 | 待验 |  |
| 外壳 | `context-speed` | shell/ContextBarStatus.tsx:31 | 待验 |  |
| 外壳 | `download-chevron` | shell/Sidebar.tsx:342 | 待验 |  |
| 外壳 | `engine-status-close` | shell/EngineStatusPopover.tsx:120 | 待验 |  |
| 外壳 | `engine-status-daemon` | shell/EngineStatusPopover.tsx:136 | 待验 |  |
| 外壳 | `engine-status-error` | shell/EngineStatusPopover.tsx:128 | 待验 |  |
| 外壳 | `engine-status-overlay` | shell/EngineStatusPopover.tsx:101 | 待验 |  |
| 外壳 | `engine-status-plugin` | shell/EngineStatusPopover.tsx:168 | 待验 |  |
| 外壳 | `engine-status-popover` | shell/EngineStatusPopover.tsx:108 | 待验 |  |
| 外壳 | `files-chevron` | shell/Sidebar.tsx:261 | 待验 |  |
| 外壳 | `files-global-search` | shell/FilesGlobalSearch.tsx:46 | 待验 |  |
| 外壳 | `files-global-search-clear` | shell/FilesGlobalSearch.tsx:77 | 待验 |  |
| 外壳 | `files-status-bar` | shell/LibraryReadout.tsx:34 | 待验 |  |
| 外壳 | `global-refresh` | shell/MainLayout.tsx:475 | 待验 |  |
| 外壳 | `global-toast` | shell/MainLayout.tsx:704 | 待验 |  |
| 外壳 | `global-toast-close` | shell/MainLayout.tsx:731 | 待验 |  |
| 外壳 | `global-toast-copy` | shell/MainLayout.tsx:719 | 待验 |  |
| 外壳 | `ingest-plugin-*` | shell/IngestPopover.tsx:100 | 待验 |  |
| 外壳 | `ingest-plugin-error-*` | shell/IngestPopover.tsx:144 | 待验 |  |
| 外壳 | `ingest-plugin-list` | shell/IngestPopover.tsx:95 | 待验 |  |
| 外壳 | `ingest-popover` | shell/IngestPopover.tsx:53 | 待验 |  |
| 外壳 | `ingest-popover-close` | shell/IngestPopover.tsx:65 | 待验 |  |
| 外壳 | `ingest-popover-empty` | shell/IngestPopover.tsx:91 | 待验 |  |
| 外壳 | `ingest-popover-error` | shell/IngestPopover.tsx:75 | 待验 |  |
| 外壳 | `ingest-popover-open-download` | shell/IngestPopover.tsx:164 | 待验 |  |
| 外壳 | `ingest-popover-overlay` | shell/IngestPopover.tsx:47 | 待验 |  |
| 外壳 | `ingest-popover-unavailable` | shell/IngestPopover.tsx:82 | 待验 |  |
| 外壳 | `media-dedupe` | shell/ContextBarFilesActions.tsx:66 | 待验 |  |
| 外壳 | `media-export-preview` | shell/ContextBarFilesActions.tsx:48 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `media-new-series` | shell/ContextBarSeriesActions.tsx:29 | 待验 |  |
| 外壳 | `media-search-input` | shell/FilesGlobalSearch.tsx:69 | 待验 |  |
| 外壳 | `media-tag-manage` | shell/ContextBarFilesActions.tsx:56 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `nav-child-*` | shell/Sidebar.tsx:297 | 待验 |  |
| 外壳 | `nav-child-cat-video` | shell/Sidebar.tsx:281 | 待验 |  |
| 外壳 | `nav-child-dl-*` | shell/Sidebar.tsx:356 | 待验 |  |
| 外壳 | `nav-download` | shell/Sidebar.tsx:320 | 待验 |  |
| 外壳 | `nav-download-row` | shell/Sidebar.tsx:326 | 待验 |  |
| 外壳 | `nav-files` | shell/Sidebar.tsx:239 | 待验 |  |
| 外壳 | `nav-files-row` | shell/Sidebar.tsx:245 | 待验 |  |
| 外壳 | `nav-series` | shell/Sidebar.tsx:395 | 待验 |  |
| 外壳 | `nav-settings` | shell/Sidebar.tsx:458 | 待验 |  |
| 外壳 | `nav-share` | shell/Sidebar.tsx:442 | 待验 |  |
| 外壳 | `nav-tg` | shell/Sidebar.tsx:419 | 待验 |  |
| 外壳 | `nav-transcode` | shell/Sidebar.tsx:429 | 待验 |  |
| 外壳 | `page-primary-action` | shell/ContextBarFilesActions.tsx:40 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `page-secondary-info` | shell/LibraryReadout.tsx:37 | 待验 |  |
| 外壳 | `page-title` | shell/ContextBar.tsx:204 | 待验 |  |
| 外壳 | `series-back` | shell/ContextBar.tsx:194 | 待验 |  |
| 外壳 | `statusbar` | shell/MainLayout.tsx:578 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-conn` | shell/MainLayout.tsx:648 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-debug` | shell/StatusBarDebug.tsx:84 | 待验 |  |
| 外壳 | `statusbar-debug-close` | shell/StatusBarDebug.tsx:98 | 待验 |  |
| 外壳 | `statusbar-debug-refresh` | shell/StatusBarDebug.tsx:138 | 待验 |  |
| 外壳 | `statusbar-debug-section-*` | shell/StatusBarDebug.tsx:179 | 待验 |  |
| 外壳 | `tg-monitor-menu` | shell/ContextBar.tsx:52 | 待验 |  |
| 外壳 | `viewer-host` | shell/MainLayout.tsx:398 | 待验 |  |
| 其它 | `cache-bytes-chat-*` | components/CacheBytesPanel.tsx:433 | 待验 |  |
| 其它 | `cache-bytes-chats` | components/CacheBytesPanel.tsx:414 | 待验 |  |
| 其它 | `cache-bytes-check-*` | components/CacheBytesPanel.tsx:588 | 待验 |  |
| 其它 | `cache-bytes-clear-all` | components/CacheBytesPanel.tsx:358 | 待验 |  |
| 其它 | `cache-bytes-clear-failed` | components/CacheBytesPanel.tsx:403 | 待验 |  |
| 其它 | `cache-bytes-clear-orphan` | components/CacheBytesPanel.tsx:372 | 待验 |  |
| 其它 | `cache-bytes-clear-selected` | components/CacheBytesPanel.tsx:489 | 待验 |  |
| 其它 | `cache-bytes-clear-stale` | components/CacheBytesPanel.tsx:389 | 待验 |  |
| 其它 | `cache-bytes-confirm` | components/CacheBytesPanel.tsx:502 | 待验 |  |
| 其它 | `cache-bytes-confirm-no` | components/CacheBytesPanel.tsx:537 | 待验 |  |
| 其它 | `cache-bytes-confirm-source` | components/CacheBytesPanel.tsx:505 | 待验 |  |
| 其它 | `cache-bytes-confirm-yes` | components/CacheBytesPanel.tsx:528 | 待验 |  |
| 其它 | `cache-bytes-done` | components/CacheBytesPanel.tsx:546 | 待验 |  |
| 其它 | `cache-bytes-empty` | components/CacheBytesPanel.tsx:642 | 待验 |  |
| 其它 | `cache-bytes-external` | components/CacheBytesPanel.tsx:315 | 待验 |  |
| 其它 | `cache-bytes-failed` | components/CacheBytesPanel.tsx:338 | 待验 |  |
| 其它 | `cache-bytes-loading` | components/CacheBytesPanel.tsx:291 | 待验 |  |
| 其它 | `cache-bytes-orphan` | components/CacheBytesPanel.tsx:311 | 待验 |  |
| 其它 | `cache-bytes-preview` | components/CacheBytesPanel.tsx:305 | 待验 |  |
| 其它 | `cache-bytes-row` | components/CacheBytesPanel.tsx:579 | 待验 |  |
| 其它 | `cache-bytes-row-chat` | components/CacheBytesPanel.tsx:601 | 待验 |  |
| 其它 | `cache-bytes-row-date` | components/CacheBytesPanel.tsx:621 | 待验 |  |
| 其它 | `cache-bytes-row-kind` | components/CacheBytesPanel.tsx:614 | 待验 |  |
| 其它 | `cache-bytes-row-msg` | components/CacheBytesPanel.tsx:608 | 待验 |  |
| 其它 | `cache-bytes-select-all` | components/CacheBytesPanel.tsx:471 | 待验 |  |
| 其它 | `cache-bytes-selected-count` | components/CacheBytesPanel.tsx:480 | 待验 |  |
| 其它 | `cache-bytes-selected-preview` | components/CacheBytesPanel.tsx:322 | 待验 |  |
| 其它 | `cache-bytes-stale` | components/CacheBytesPanel.tsx:331 | 待验 |  |
| 其它 | `dir-browser` | components/DirectoryBrowserDialog.tsx:96 | NG | BUG-666 · N1 行为错：点遮罩即关，路径填一半会丢 |
| 其它 | `dir-browser-close` | components/DirectoryBrowserDialog.tsx:204 | 待验 |  |
| 其它 | `dir-browser-empty` | components/DirectoryBrowserDialog.tsx:177 | 待验 |  |
| 其它 | `dir-browser-entry-*` | components/DirectoryBrowserDialog.tsx:188 | 待验 |  |
| 其它 | `dir-browser-error` | components/DirectoryBrowserDialog.tsx:171 | 待验 |  |
| 其它 | `dir-browser-go` | components/DirectoryBrowserDialog.tsx:162 | 待验 |  |
| 其它 | `dir-browser-input` | components/DirectoryBrowserDialog.tsx:155 | 待验 |  |
| 其它 | `dir-browser-path` | components/DirectoryBrowserDialog.tsx:141 | 待验 |  |
| 其它 | `dir-browser-pick` | components/DirectoryBrowserDialog.tsx:212 | 待验 |  |
| 其它 | `dir-browser-root-*` | components/DirectoryBrowserDialog.tsx:116 | 待验 |  |
| 其它 | `dir-browser-up` | components/DirectoryBrowserDialog.tsx:134 | 待验 |  |
| 其它 | `dir-picker-browse` | components/DirectoryPicker.tsx:159 | 待验 |  |
| 其它 | `error-detail-body` | components/ui/error-detail.tsx:76 | NG | BUG-686 · N5 幽灵面：该组件零 import，错误详情在别处各写一份 |
| 其它 | `error-detail-copy` | components/ui/error-detail.tsx:95 | NG | BUG-686 · N5 幽灵面：该组件零 import，错误详情在别处各写一份 |
| 其它 | `error-detail-retry` | components/ui/error-detail.tsx:68 | NG | BUG-686 · N5 幽灵面：该组件零 import，错误详情在别处各写一份 |
| 其它 | `error-detail-toggle` | components/ui/error-detail.tsx:58 | NG | BUG-686 · N5 幽灵面：该组件零 import，错误详情在别处各写一份 |
| 其它 | `share-panel` | domains/share/SharePanel.tsx:18 | 待验 |  |
| 其它 | `tg-account-card` | components/AccountsPanel.tsx:184 | 待验 |  |
| 其它 | `tg-accounts-banner` | components/AccountsPanel.tsx:219 | 待验 |  |
| 其它 | `tg-accounts-banner-title` | components/AccountsPanel.tsx:221 | 待验 |  |
| 其它 | `tg-accounts-disabled-hint` | components/AccountsPanel.tsx:175 | 待验 |  |
| 其它 | `tg-hit-item-bytes` | components/tg/TgHitUnit.tsx:218 | 待验 |  |
| 其它 | `tg-thumb` | components/tg/TgThumb.tsx:71 | 待验 |  |
| 其它 | `transcode-advanced` | domains/plugins/TranscodePanel.tsx:448 | 待验 |  |
| 其它 | `transcode-clear-finished` | domains/plugins/TranscodePanel.tsx:380 | 待验 |  |
| 其它 | `transcode-command` | domains/plugins/TranscodePanel.tsx:579 | 待验 |  |
| 其它 | `transcode-concurrency` | domains/plugins/TranscodePanel.tsx:365 | 待验 |  |
| 其它 | `transcode-error` | domains/plugins/TranscodePanel.tsx:403 | 待验 |  |
| 其它 | `transcode-ffmpeg-path` | domains/plugins/TranscodePanel.tsx:596 | 待验 |  |
| 其它 | `transcode-ffmpeg-version` | domains/plugins/TranscodePanel.tsx:590 | 待验 |  |
| 其它 | `transcode-job-*` | domains/plugins/TranscodePanel.tsx:792 | 待验 |  |
| 其它 | `transcode-job-cancel-*` | domains/plugins/TranscodePanel.tsx:804 | 待验 |  |
| 其它 | `transcode-job-remove-*` | domains/plugins/TranscodePanel.tsx:824 | 待验 |  |
| 其它 | `transcode-job-retry-*` | domains/plugins/TranscodePanel.tsx:814 | 待验 |  |
| 其它 | `transcode-main` | domains/plugins/TranscodePanel.tsx:355 | 待验 |  |
| 其它 | `transcode-open-settings` | domains/plugins/TranscodePanel.tsx:324 | 待验 |  |
| 其它 | `transcode-panel` | domains/plugins/TranscodePanel.tsx:296 | 待验 |  |
| 其它 | `transcode-pick-source` | domains/plugins/TranscodePanel.tsx:391 | 待验 |  |
| 其它 | `transcode-preset-*` | domains/plugins/TranscodePanel.tsx:432 | 待验 |  |
| 其它 | `transcode-presets` | domains/plugins/TranscodePanel.tsx:427 | 待验 |  |
| 其它 | `transcode-queue` | domains/plugins/TranscodePanel.tsx:411 | 待验 |  |
| 其它 | `transcode-queue-empty` | domains/plugins/TranscodePanel.tsx:413 | 待验 |  |
| 其它 | `transcode-recheck` | domains/plugins/TranscodePanel.tsx:336 | 待验 |  |
| 其它 | `transcode-remediation` | domains/plugins/TranscodePanel.tsx:310 | 待验 |  |
| 其它 | `transcode-remediation-reason` | domains/plugins/TranscodePanel.tsx:347 | 待验 |  |
| 其它 | `transcode-source-confirm` | domains/plugins/TranscodePanel.tsx:750 | 待验 |  |
| 其它 | `transcode-source-dialog` | domains/plugins/TranscodePanel.tsx:615 | 待验 |  |
| 其它 | `transcode-source-item-*` | domains/plugins/TranscodePanel.tsx:695 | 待验 |  |
| 其它 | `transcode-source-search` | domains/plugins/TranscodePanel.tsx:641 | 待验 |  |
| 其它 | `transcode-source-select-all` | domains/plugins/TranscodePanel.tsx:673 | 待验 |  |
| 其它 | `transcode-subtitle` | domains/plugins/TranscodePanel.tsx:300 | 待验 |  |

## 计数

| 模块 | 入口数 | NG | OK | 待验 |
| --- | --- | --- | --- | --- |
| 媒体库 | 397 | 61 | 0 | 336 |
| 设置 | 60 | 14 | 0 | 46 |
| TG 插件 | 168 | 38 | 0 | 130 |
| 下载 | 45 | 1 | 0 | 44 |
| 外壳 | 65 | 5 | 0 | 60 |
| 其它 | 79 | 5 | 0 | 74 |
| **合计** | **814** | **124** | **0** | **690** |

## 同一文件内重复的 testid

台账按 `(文件, testid)` 去重，所以「同一个身份两个元素」在台账里看不见。
两个都渲染时，`document.querySelector` 只命中第一个 —— 第二个面永远没被验过。
裁定见 BUG-687（主/备源 7 个）、BUG-691（其余 11 处）。

| 文件 | testid | 行 |
| --- | --- | --- |
| components/CacheManagerDialog.tsx | `cache-task-reason` | 434, 446 |
| components/media/Deck.tsx | `episode-deck-open` | 228, 297 |
| components/media/EpisodePhotoGrid.tsx | `episode-photo-grid` | 29, 38 |
| components/media/SeriesDetail.tsx | `episode-source-fingerprint` | 3299, 3424 |
| components/media/SeriesDetail.tsx | `episode-source-quality` | 3308, 3432 |
| components/media/SeriesDetail.tsx | `episode-source-origin` | 3318, 3442 |
| components/media/SeriesDetail.tsx | `episode-source-path` | 3352, 3477 |
| components/media/SeriesDetail.tsx | `episode-source-origin-detail` | 3358, 3481 |
| components/media/SeriesDetail.tsx | `episode-source-jump-tg` | 3379, 3527 |
| components/media/SeriesDetail.tsx | `episode-source-view-tg` | 3391, 3539 |
| components/media/SeriesDialog.tsx | `series-merge-merge-in-list` | 462, 496 |
| components/media/SeriesHero.tsx | `series-desc-edit` | 236, 248 |
| components/media/VideoPlayer.tsx | `player-open-original` | 2630, 2653, 2681 |
| components/media/VideoPlayer.tsx | `player-decode-error` | 2643, 2665, 2696 |
| components/MediaLibraryPanel.tsx | `media-backend-retry` | 1968, 2038 |
| components/TgPanel.tsx | `bubble-open-system` | 4356, 4377 |
| components/TgPanel.tsx | `album-cover-count` | 5403, 5438 |
| domains/download/IngestDetailSheet.tsx | `ingest-sheet-entry-kind` | 729, 736 |
| domains/download/IngestGroupRow.tsx | `ingest-group-bytes` | 301, 307 |
| shell/Sidebar.tsx | `nav-files` | 239, 249 |
| shell/Sidebar.tsx | `nav-download` | 320, 330 |

| shell/PageTemplate.tsx | `page-template` / `page-title` / `page-secondary-info` / `page-filter` / `page-primary-action` / `page-template-header` / `page-empty` / `page-error` | 72-172（BUG-848 页面壳唯一真源） |
| shell/PluginPage.tsx | `plugin-page` / `plugin-page-error` / `plugin-page-loading` | 44-73（BUG-848 插件域落点） |
| shell/TemplateRenderer.tsx | `plugin-page-<layout>` / `plugin-page-title` / `plugin-table` / `plugin-row` / `plugin-cell-<key>` / `plugin-action-<id>` / `plugin-detail` / `plugin-field-<key>` / `plugin-form` / `plugin-submit` / `plugin-dashboard` / `plugin-tile-<key>` / `plugin-error` / `plugin-loading` | 146-560（BUG-848 四布局渲染） |
| shell/pluginNav.ts | （无 testid；数据源 `/api/config.plugins[]`） | — |
| shell/Sidebar.tsx | `nav-plugin-<id>` | 441-470（BUG-848 注册表驱动一级项） |

合计 **21 + 15** 处（BUG-848 新增 15 个插件页/壳 testid，均为新增，无删改既有 testid）。
