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
| 媒体库 | `collection-pack-cancel` | components/media/CollectionPackDialog.tsx:167 | 待验 |  |
| 媒体库 | `collection-pack-compress` | components/media/CollectionPackDialog.tsx:149 | 待验 |  |
| 媒体库 | `collection-pack-confirm` | components/media/CollectionPackDialog.tsx:177 | 待验 |  |
| 媒体库 | `collection-pack-dialog` | components/media/CollectionPackDialog.tsx:93 | 待验 |  |
| 媒体库 | `collection-pack-segment-time` | components/media/CollectionPackDialog.tsx:139 | 待验 |  |
| 媒体库 | `collection-pack-title` | components/media/CollectionPackDialog.tsx:110 | 待验 |  |
| 媒体库 | `collection-player` | components/media/CollectionPlayer.tsx:48 | 待验 |  |
| 媒体库 | `collection-player-close` | components/media/CollectionPlayer.tsx:62 | 待验 |  |
| 媒体库 | `collection-player-empty` | components/media/CollectionPlayer.tsx:76 | 待验 |  |
| 媒体库 | `collection-player-error` | components/media/CollectionPlayer.tsx:68 | 待验 |  |
| 媒体库 | `collection-player-loading` | components/media/CollectionPlayer.tsx:72 | 待验 |  |
| 媒体库 | `collection-player-seg-*` | components/media/CollectionPlayer.tsx:111 | 待验 |  |
| 媒体库 | `collection-player-segments` | components/media/CollectionPlayer.tsx:99 | 待验 |  |
| 媒体库 | `collection-player-video` | components/media/CollectionPlayer.tsx:88 | 待验 |  |
| 媒体库 | `confirm-grouped-warn` | components/MediaLibraryPanel.tsx:2698 | 待验 |  |
| 媒体库 | `debug-active-job-*` | components/media/VideoPlayer.tsx:1388 | 待验 |  |
| 媒体库 | `debug-active-jobs` | components/media/VideoPlayer.tsx:1379 | 待验 |  |
| 媒体库 | `dir-manage-add` | components/media/ManagedRootsDialog.tsx:191 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-done` | components/media/ManagedRootsDialog.tsx:208 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-new-picker` | components/media/ManagedRootsDialog.tsx:172 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-open-import` | components/media/ManagedRootsDialog.tsx:218 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-remove` | components/media/ManagedRootsDialog.tsx:162 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-root-row` | components/media/ManagedRootsDialog.tsx:123 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-set-primary` | components/media/ManagedRootsDialog.tsx:150 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `episode-action-secondary` | components/media/SeriesDetail.tsx:3542 | 待验 |  |
| 媒体库 | `episode-deck-count` | components/media/Deck.tsx:288 | 待验 |  |
| 媒体库 | `episode-deck-flat-tile` | components/media/Deck.tsx:185 | 待验 |  |
| 媒体库 | `episode-deck-open` | components/media/Deck.tsx:231 | 待验 |  |
| 媒体库 | `episode-desc-input` | components/media/EpisodeEditPanel.tsx:545 | 待验 |  |
| 媒体库 | `episode-desc-toggle` | components/media/SeriesDetail.tsx:3709 | 待验 |  |
| 媒体库 | `episode-desc-zone` | components/media/SeriesDetail.tsx:3688 | 待验 |  |
| 媒体库 | `episode-edit` | components/media/SeriesDetail.tsx:3308 | 待验 |  |
| 媒体库 | `episode-edit-images` | components/media/EpisodeEditPanel.tsx:486 | 待验 |  |
| 媒体库 | `episode-edit-images-empty` | components/media/EpisodeEditPanel.tsx:480 | 待验 |  |
| 媒体库 | `episode-edit-panel` | components/media/EpisodeEditPanel.tsx:347 | 待验 |  |
| 媒体库 | `episode-end-input` | components/media/EpisodeEditPanel.tsx:402 | 待验 |  |
| 媒体库 | `episode-extra-bucket` | components/media/SeriesDetail.tsx:3176 | 待验 |  |
| 媒体库 | `episode-extra-row` | components/media/SeriesDetail.tsx:3186 | 待验 |  |
| 媒体库 | `episode-focus-desc` | components/media/SeriesDetail.tsx:3730 | 待验 |  |
| 媒体库 | `episode-focus-desc-label` | components/media/SeriesDetail.tsx:3693 | 待验 |  |
| 媒体库 | `episode-focus-source` | components/media/SeriesDetail.tsx:3291 | 待验 |  |
| 媒体库 | `episode-focus-title` | components/media/SeriesDetail.tsx:3262 | 待验 |  |
| 媒体库 | `episode-focus-top` | components/media/SeriesDetail.tsx:3383 | 待验 |  |
| 媒体库 | `episode-goto-item` | components/media/SeriesDetail.tsx:3576 | 待验 |  |
| 媒体库 | `episode-image-detach` | components/media/EpisodeEditPanel.tsx:512 | 待验 |  |
| 媒体库 | `episode-image-option` | components/media/EpisodeImagePickerDialog.tsx:105 | 待验 |  |
| 媒体库 | `episode-image-picker-confirm` | components/media/EpisodeImagePickerDialog.tsx:82 | 待验 |  |
| 媒体库 | `episode-image-series-filter` | components/media/SeriesDetail.tsx:4362 | 待验 |  |
| 媒体库 | `episode-images-manage` | components/media/EpisodeEditPanel.tsx:527 | 待验 |  |
| 媒体库 | `episode-list-fix-*` | components/media/EpisodeList.tsx:315 | 待验 |  |
| 媒体库 | `episode-list-header` | components/media/EpisodeList.tsx:164 | 待验 |  |
| 媒体库 | `episode-list-item-*` | components/media/EpisodeList.tsx:226 | 待验 |  |
| 媒体库 | `episode-list-play-state-*` | components/media/episodePlayState.tsx:293 | 待验 |  |
| 媒体库 | `episode-move-down` | components/media/SeriesDetail.tsx:3628 | 待验 |  |
| 媒体库 | `episode-move-up` | components/media/SeriesDetail.tsx:3602 | 待验 |  |
| 媒体库 | `episode-no-input` | components/media/EpisodeEditPanel.tsx:391 | 待验 |  |
| 媒体库 | `episode-nobytes` | components/media/SeriesDetail.tsx:3082 | 待验 |  |
| 媒体库 | `episode-nobytes-cache` | components/media/SeriesDetail.tsx:3120 | 待验 |  |
| 媒体库 | `episode-pick` | components/media/SeriesDetail.tsx:2833 | 待验 |  |
| 媒体库 | `episode-picker` | components/media/SeriesDetail.tsx:2791 | 待验 |  |
| 媒体库 | `episode-play-band-*` | components/media/SkipSegmentEditor.tsx:252 | 待验 |  |
| 媒体库 | `episode-play-empty-warning` | components/media/SkipSegmentEditor.tsx:317 | 待验 |  |
| 媒体库 | `episode-play-state` | components/media/episodePlayState.tsx:285 | 待验 |  |
| 媒体库 | `episode-poster-clear` | components/media/SeriesDetail.tsx:3491 | 待验 |  |
| 媒体库 | `episode-poster-pick` | components/media/SeriesDetail.tsx:3469 | 待验 |  |
| 媒体库 | `episode-prefer-download` | components/media/SeriesDetail.tsx:3129 | 待验 |  |
| 媒体库 | `episode-preview-frame` | components/media/SeriesDetail.tsx:3419 | 待验 |  |
| 媒体库 | `episode-preview-poster` | components/media/SeriesDetail.tsx:3429 | 待验 |  |
| 媒体库 | `episode-preview-probe` | components/media/SeriesDetail.tsx:3437 | 待验 |  |
| 媒体库 | `episode-primary-zone` | components/media/SeriesDetail.tsx:3514 | 待验 |  |
| 媒体库 | `episode-recache` | components/media/SeriesDetail.tsx:3652 | 待验 |  |
| 媒体库 | `episode-remove` | components/media/SeriesDetail.tsx:3670 | 待验 |  |
| 媒体库 | `episode-row-duration` | components/media/SeriesDetail.tsx:3161 | 待验 |  |
| 媒体库 | `episode-row-play` | components/media/SeriesDetail.tsx:2968 | 待验 |  |
| 媒体库 | `episode-row-transcode` | components/media/SeriesDetail.tsx:3008 | 待验 |  |
| 媒体库 | `episode-save` | components/media/EpisodeEditPanel.tsx:626 | 待验 |  |
| 媒体库 | `episode-season-input` | components/media/EpisodeEditPanel.tsx:381 | 待验 |  |
| 媒体库 | `episode-secondary-zone` | components/media/SeriesDetail.tsx:3764 | 待验 |  |
| 媒体库 | `episode-select-check` | components/media/SeriesDetail.tsx:2891 | 待验 |  |
| 媒体库 | `episode-skip-add` | components/media/SkipSegmentEditor.tsx:331 | 待验 |  |
| 媒体库 | `episode-skip-end-*` | components/media/SkipSegmentEditor.tsx:179 | 待验 |  |
| 媒体库 | `episode-skip-end-clock-*` | components/media/SkipSegmentEditor.tsx:183 | 待验 |  |
| 媒体库 | `episode-skip-handle-${edge}-*` | components/media/SkipSegmentEditor.tsx:278 | 待验 |  |
| 媒体库 | `episode-skip-no-duration` | components/media/SkipSegmentEditor.tsx:310 | 待验 |  |
| 媒体库 | `episode-skip-preview` | components/media/EpisodeEditPanel.tsx:595 | 待验 |  |
| 媒体库 | `episode-skip-remove-*` | components/media/SkipSegmentEditor.tsx:198 | 待验 |  |
| 媒体库 | `episode-skip-source-*` | components/media/EpisodeEditPanel.tsx:567 | 待验 |  |
| 媒体库 | `episode-skip-sources` | components/media/EpisodeEditPanel.tsx:560 | 待验 |  |
| 媒体库 | `episode-skip-start-*` | components/media/SkipSegmentEditor.tsx:158 | 待验 |  |
| 媒体库 | `episode-skip-start-clock-*` | components/media/SkipSegmentEditor.tsx:162 | 待验 |  |
| 媒体库 | `episode-skip-track` | components/media/SkipSegmentEditor.tsx:212 | 待验 |  |
| 媒体库 | `episode-skip-track-duration` | components/media/SkipSegmentEditor.tsx:306 | 待验 |  |
| 媒体库 | `episode-slot-chip-*` | components/media/EpisodeEditPanel.tsx:450 | 待验 |  |
| 媒体库 | `episode-slot-merge-hint` | components/media/EpisodeEditPanel.tsx:415 | 待验 |  |
| 媒体库 | `episode-slots` | components/media/EpisodeEditPanel.tsx:437 | 待验 |  |
| 媒体库 | `episode-slots-toggle` | components/media/EpisodeEditPanel.tsx:432 | 待验 |  |
| 媒体库 | `episode-source-alt-actions` | components/media/SeriesDetail.tsx:4059 | 待验 |  |
| 媒体库 | `episode-source-alt-toggle` | components/media/SeriesDetail.tsx:4028 | 待验 |  |
| 媒体库 | `episode-source-attach` | components/media/SeriesDetail.tsx:3816 | 待验 |  |
| 媒体库 | `episode-source-attach-empty` | components/media/SeriesDetail.tsx:4130 | 待验 |  |
| 媒体库 | `episode-source-attach-list` | components/media/SeriesDetail.tsx:4124 | 待验 |  |
| 媒体库 | `episode-source-attach-pick` | components/media/SeriesDetail.tsx:4145 | 待验 |  |
| 媒体库 | `episode-source-browse` | components/media/SeriesDetail.tsx:3894 | 待验 |  |
| 媒体库 | `episode-source-browse-option` | components/media/SeriesDetail.tsx:4499 | 待验 |  |
| 媒体库 | `episode-source-browse-picker` | components/media/SeriesDetail.tsx:4478 | 待验 |  |
| 媒体库 | `episode-source-detach` | components/media/SeriesDetail.tsx:4084 | 待验 |  |
| 媒体库 | `episode-source-info` | components/media/SeriesDetail.tsx:3805 | 待验 |  |
| 媒体库 | `episode-source-move` | components/media/SeriesDetail.tsx:4076 | 待验 |  |
| 媒体库 | `episode-source-option` | components/media/SeriesDetail.tsx:4451 | 待验 |  |
| 媒体库 | `episode-source-picker` | components/media/SeriesDetail.tsx:4429 | 待验 |  |
| 媒体库 | `episode-source-picker-subject` | components/media/SeriesDetail.tsx:4440 | 待验 |  |
| 媒体库 | `episode-source-preview` | components/media/SeriesDetail.tsx:3880 | 待验 |  |
| 媒体库 | `episode-source-preview-alt` | components/media/SeriesDetail.tsx:4016 | 待验 |  |
| 媒体库 | `episode-source-primary-actions` | components/media/SeriesDetail.tsx:3935 | 待验 |  |
| 媒体库 | `episode-source-primary-info` | components/media/SeriesDetail.tsx:3841 | 待验 |  |
| 媒体库 | `episode-source-primary-row` | components/media/SeriesDetail.tsx:3834 | 待验 |  |
| 媒体库 | `episode-source-relation` | components/media/SeriesDetail.tsx:3964 | 待验 |  |
| 媒体库 | `episode-source-switch` | components/media/SeriesDetail.tsx:4065 | 待验 |  |
| 媒体库 | `episode-source-toggle` | components/media/SeriesDetail.tsx:3903 | 待验 |  |
| 媒体库 | `episode-title-input` | components/media/EpisodeEditPanel.tsx:365 | 待验 |  |
| 媒体库 | `episode-transcode-attempts` | components/media/SeriesDetail.tsx:3333 | 待验 |  |
| 媒体库 | `episode-transcode-banner` | components/media/SeriesDetail.tsx:3323 | 待验 |  |
| 媒体库 | `episode-transcode-dialog` | components/media/SeriesDetail.tsx:4947 | 待验 |  |
| 媒体库 | `episode-transcode-exhausted` | components/media/SeriesDetail.tsx:3355 | 待验 |  |
| 媒体库 | `episode-transcode-failed` | components/media/SeriesDetail.tsx:3326 | 待验 |  |
| 媒体库 | `episode-transcode-reason` | components/media/SeriesDetail.tsx:3346 | 待验 |  |
| 媒体库 | `episode-transcode-rebuild` | components/media/SeriesDetail.tsx:5033 | 待验 |  |
| 媒体库 | `episode-transcode-reset` | components/media/SeriesDetail.tsx:3376 | 待验 |  |
| 媒体库 | `episode-transcode-retry-at` | components/media/SeriesDetail.tsx:3359 | 待验 |  |
| 媒体库 | `episode-transcode-run` | components/media/SeriesDetail.tsx:5008 | 待验 |  |
| 媒体库 | `episode-view-image` | components/media/SeriesDetail.tsx:3559 | 待验 |  |
| 媒体库 | `export-action` | components/media/ExportPreviewDialog.tsx:290 | 待验 |  |
| 媒体库 | `export-preview-dialog` | components/media/ExportPreviewDialog.tsx:153 | NG | BUG-666 · N1 行为错：点遮罩即关，导出参数丢失 |
| 媒体库 | `export-preview-result` | components/media/ExportPreviewDialog.tsx:225 | 待验 |  |
| 媒体库 | `export-preview-run` | components/media/ExportPreviewDialog.tsx:173 | 待验 |  |
| 媒体库 | `export-ready-*` | components/media/ExportPreviewDialog.tsx:247 | 待验 |  |
| 媒体库 | `export-result-success` | components/media/ExportPreviewDialog.tsx:201 | 待验 |  |
| 媒体库 | `export-run` | components/media/ExportPreviewDialog.tsx:306 | 待验 |  |
| 媒体库 | `file-list` | components/media/FileListView.tsx:333 | 待验 |  |
| 媒体库 | `file-list-check-*` | components/media/FileListView.tsx:182 | 待验 |  |
| 媒体库 | `file-list-delete-*` | components/media/FileListView.tsx:248 | 待验 |  |
| 媒体库 | `file-list-empty` | components/MediaLibraryPanel.tsx:2169 | 待验 |  |
| 媒体库 | `file-list-header` | components/media/FileListView.tsx:345 | 待验 |  |
| 媒体库 | `file-list-open-*` | components/media/FileListView.tsx:210 | 待验 |  |
| 媒体库 | `file-list-reveal-*` | components/media/FileListView.tsx:220 | 待验 |  |
| 媒体库 | `file-list-row` | components/media/FileListView.tsx:158 | 待验 |  |
| 媒体库 | `file-list-view-tg-*` | components/media/FileListView.tsx:238 | 待验 |  |
| 媒体库 | `hint-bubble-text` | components/media/HintBubble.tsx:60 | 待验 |  |
| 媒体库 | `hint-bubble-toggle` | components/media/HintBubble.tsx:46 | 待验 |  |
| 媒体库 | `import-confirm` | components/media/ImportDialog.tsx:213 | 待验 |  |
| 媒体库 | `import-dialog` | components/media/ImportDialog.tsx:107 | 待验 |  |
| 媒体库 | `import-dir` | components/media/ImportDialog.tsx:125 | 待验 |  |
| 媒体库 | `import-scan` | components/media/ImportDialog.tsx:133 | 待验 |  |
| 媒体库 | `item-cache-zone` | components/media/ItemEditDialog.tsx:322 | 待验 |  |
| 媒体库 | `item-clear-cache` | components/media/ItemEditDialog.tsx:361 | 待验 |  |
| 媒体库 | `item-clear-cache-confirm` | components/media/ItemEditDialog.tsx:331 | 待验 |  |
| 媒体库 | `item-clear-cache-na` | components/media/ItemEditDialog.tsx:324 | 待验 |  |
| 媒体库 | `item-clear-cache-no` | components/media/ItemEditDialog.tsx:350 | 待验 |  |
| 媒体库 | `item-clear-cache-yes` | components/media/ItemEditDialog.tsx:341 | 待验 |  |
| 媒体库 | `item-delete` | components/media/MediaCard.tsx:610 | 待验 |  |
| 媒体库 | `item-detail-close` | components/media/ItemDetailDialog.tsx:108 | 待验 |  |
| 媒体库 | `item-detail-delete` | components/media/ItemDetailDialog.tsx:205 | 待验 |  |
| 媒体库 | `item-detail-dialog` | components/media/ItemDetailDialog.tsx:96 | NG | BUG-666 · N1 行为错：点遮罩即关 |
| 媒体库 | `item-detail-edit` | components/media/ItemDetailDialog.tsx:196 | 待验 |  |
| 媒体库 | `item-detail-name` | components/media/ItemDetailDialog.tsx:101 | 待验 |  |
| 媒体库 | `item-detail-open` | components/media/ItemDetailDialog.tsx:168 | 待验 |  |
| 媒体库 | `item-detail-reveal` | components/media/ItemDetailDialog.tsx:177 | 待验 |  |
| 媒体库 | `item-detail-view-tg` | components/media/ItemDetailDialog.tsx:186 | 待验 |  |
| 媒体库 | `item-edit` | components/media/MediaCard.tsx:623 | 待验 |  |
| 媒体库 | `item-edit-desc` | components/media/ItemEditDialog.tsx:306 | 待验 |  |
| 媒体库 | `item-edit-dialog` | components/media/ItemEditDialog.tsx:154 | NG | BUG-666 · N1 行为错：点遮罩即关，编辑中的标题/描述丢失 |
| 媒体库 | `item-edit-save` | components/media/ItemEditDialog.tsx:376 | 待验 |  |
| 媒体库 | `item-edit-source` | components/media/ItemEditDialog.tsx:197 | 待验 |  |
| 媒体库 | `item-edit-source-title` | components/media/ItemEditDialog.tsx:212 | 待验 |  |
| 媒体库 | `item-edit-title` | components/media/ItemEditDialog.tsx:238 | 待验 |  |
| 媒体库 | `item-edit-watermark` | components/media/ItemEditDialog.tsx:288 | 待验 |  |
| 媒体库 | `item-kind` | components/media/MediaCard.tsx:502 | 待验 |  |
| 媒体库 | `item-nobytes` | components/media/MediaCard.tsx:455 | 待验 |  |
| 媒体库 | `item-recache` | components/media/MediaCard.tsx:478 | 待验 |  |
| 媒体库 | `item-source` | components/media/MediaCard.tsx:558 | 待验 |  |
| 媒体库 | `item-tags` | components/media/MediaCard.tsx:566 | 待验 |  |
| 媒体库 | `item-title-clean` | components/media/ItemEditDialog.tsx:252 | 待验 |  |
| 媒体库 | `item-title-clean-empty` | components/media/ItemEditDialog.tsx:257 | 待验 |  |
| 媒体库 | `item-view-tg` | components/media/MediaCard.tsx:597 | 待验 |  |
| 媒体库 | `items-add-to-series` | components/MediaLibraryPanel.tsx:2358 | 待验 |  |
| 媒体库 | `items-bulk-remove` | components/MediaLibraryPanel.tsx:2388 | 待验 |  |
| 媒体库 | `items-bulk-tag` | components/MediaLibraryPanel.tsx:2369 | 待验 |  |
| 媒体库 | `items-selection-clear` | components/MediaLibraryPanel.tsx:2398 | 待验 |  |
| 媒体库 | `lightbox` | components/media/Lightbox.tsx:61 | 待验 |  |
| 媒体库 | `lightbox-close` | components/media/Lightbox.tsx:71 | 待验 |  |
| 媒体库 | `lightbox-detach` | components/media/Lightbox.tsx:114 | 待验 |  |
| 媒体库 | `lightbox-next` | components/media/Lightbox.tsx:98 | 待验 |  |
| 媒体库 | `lightbox-position` | components/media/Lightbox.tsx:129 | 待验 |  |
| 媒体库 | `lightbox-prev` | components/media/Lightbox.tsx:86 | 待验 |  |
| 媒体库 | `managed-roots-dialog` | components/media/ManagedRootsDialog.tsx:109 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `media-backend-down-banner` | components/MediaLibraryPanel.tsx:1886 | 待验 |  |
| 媒体库 | `media-backend-retry-banner` | components/MediaLibraryPanel.tsx:1899 | 待验 |  |
| 媒体库 | `media-backend-retry-placeholder` | components/MediaLibraryPanel.tsx:1970 | 待验 |  |
| 媒体库 | `media-card` | components/media/MediaCard.tsx:378 | 待验 |  |
| 媒体库 | `media-card-cover` | components/media/MediaCard.tsx:408 | 待验 |  |
| 媒体库 | `media-card-select` | components/media/MediaCard.tsx:515 | 待验 |  |
| 媒体库 | `media-card-title` | components/media/MediaCard.tsx:539 | 待验 |  |
| 媒体库 | `media-confirm-no` | components/MediaLibraryPanel.tsx:2709 | 待验 |  |
| 媒体库 | `media-confirm-yes` | components/MediaLibraryPanel.tsx:2725 | 待验 |  |
| 媒体库 | `media-dedupe-action-row` | components/media/DedupeDialog.tsx:126 | 待验 |  |
| 媒体库 | `media-dedupe-actions` | components/media/DedupeDialog.tsx:108 | 待验 |  |
| 媒体库 | `media-dedupe-applied` | components/media/DedupeDialog.tsx:167 | 待验 |  |
| 媒体库 | `media-dedupe-apply` | components/media/DedupeDialog.tsx:190 | 待验 |  |
| 媒体库 | `media-dedupe-close` | components/media/DedupeDialog.tsx:181 | 待验 |  |
| 媒体库 | `media-dedupe-cross` | components/media/DedupeDialog.tsx:136 | 待验 |  |
| 媒体库 | `media-dedupe-cross-row` | components/media/DedupeDialog.tsx:145 | 待验 |  |
| 媒体库 | `media-dedupe-dialog` | components/media/DedupeDialog.tsx:83 | 待验 |  |
| 媒体库 | `media-dedupe-empty` | components/media/DedupeDialog.tsx:102 | 待验 |  |
| 媒体库 | `media-dedupe-error` | components/media/DedupeDialog.tsx:98 | 待验 |  |
| 媒体库 | `media-dedupe-loading` | components/media/DedupeDialog.tsx:94 | 待验 |  |
| 媒体库 | `media-empty-dir-manage` | components/MediaLibraryPanel.tsx:1797 | 待验 |  |
| 媒体库 | `media-files-down-banner` | components/MediaLibraryPanel.tsx:1913 | 待验 |  |
| 媒体库 | `media-grid` | components/MediaLibraryPanel.tsx:2199 | 待验 |  |
| 媒体库 | `media-loading` | components/MediaLibraryPanel.tsx:2154 | 待验 |  |
| 媒体库 | `media-organize` | components/MediaLibraryPanel.tsx:2379 | 待验 |  |
| 媒体库 | `media-service-down` | components/MediaLibraryPanel.tsx:1955 | 待验 |  |
| 媒体库 | `media-source-offline-banner` | components/media/SeriesDetail.tsx:2109 | 待验 |  |
| 媒体库 | `media-source-offline-banner` | components/MediaLibraryPanel.tsx:1930 | 待验 |  |
| 媒体库 | `media-viewer` | components/MediaViewer.tsx:682 | 待验 |  |
| 媒体库 | `next-episode-preload` | components/MediaViewer.tsx:834 | 待验 |  |
| 媒体库 | `organize-apply` | components/media/OrganizeWizard.tsx:272 | 待验 |  |
| 媒体库 | `organize-conflict-*` | components/media/OrganizeWizard.tsx:232 | 待验 |  |
| 媒体库 | `organize-preset-*` | components/media/OrganizeWizard.tsx:147 | 待验 |  |
| 媒体库 | `organize-preview` | components/media/OrganizeWizard.tsx:263 | 待验 |  |
| 媒体库 | `organize-row-action-*` | components/media/OrganizeWizard.tsx:216 | 待验 |  |
| 媒体库 | `organize-sum-*` | components/media/OrganizeWizard.tsx:196 | 待验 |  |
| 媒体库 | `organize-summary` | components/media/OrganizeWizard.tsx:186 | 待验 |  |
| 媒体库 | `organize-target` | components/media/OrganizeWizard.tsx:173 | 待验 |  |
| 媒体库 | `organize-template` | components/media/OrganizeWizard.tsx:131 | 待验 |  |
| 媒体库 | `organize-wizard` | components/media/OrganizeWizard.tsx:114 | NG | BUG-666 · N1 行为错：点遮罩即关，多步向导直接退出 |
| 媒体库 | `organize-written` | components/media/OrganizeWizard.tsx:202 | 待验 |  |
| 媒体库 | `photo-strip-item` | components/MediaViewer.tsx:1169 | 待验 |  |
| 媒体库 | `player-btn-stats` | components/media/VideoPlayer.tsx:3440 | 待验 |  |
| 媒体库 | `player-buffering` | components/media/VideoPlayer.tsx:2946 | 待验 |  |
| 媒体库 | `player-buffering-hint` | components/media/VideoPlayer.tsx:2951 | 待验 |  |
| 媒体库 | `player-debug-overlay` | components/media/VideoPlayer.tsx:1361 | 待验 |  |
| 媒体库 | `player-decode-error` | components/media/VideoPlayer.tsx:3042 | 待验 |  |
| 媒体库 | `player-decode-error-halted` | components/media/VideoPlayer.tsx:3065 | 待验 |  |
| 媒体库 | `player-decode-error-hint` | components/media/VideoPlayer.tsx:3097 | 待验 |  |
| 媒体库 | `player-frame-preview` | components/media/VideoPlayer.tsx:1021 | 待验 |  |
| 媒体库 | `player-next` | components/media/VideoPlayer.tsx:3239 | 待验 |  |
| 媒体库 | `player-nobytes` | components/media/VideoPlayer.tsx:3007 | 待验 |  |
| 媒体库 | `player-open-original` | components/media/VideoPlayer.tsx:3028 | 待验 |  |
| 媒体库 | `player-open-original-fatal` | components/media/VideoPlayer.tsx:3052 | 待验 |  |
| 媒体库 | `player-open-original-halted` | components/media/VideoPlayer.tsx:3081 | 待验 |  |
| 媒体库 | `player-pip` | components/media/VideoPlayer.tsx:3430 | 待验 |  |
| 媒体库 | `player-prev` | components/media/VideoPlayer.tsx:3206 | 待验 |  |
| 媒体库 | `player-raw-fallback` | components/media/VideoPlayer.tsx:2965 | 待验 |  |
| 媒体库 | `player-recache` | components/media/VideoPlayer.tsx:3018 | 待验 |  |
| 媒体库 | `player-skip-band` | components/media/VideoPlayer.tsx:1077 | 待验 |  |
| 媒体库 | `player-time-text` | components/media/VideoPlayer.tsx:552 | 待验 |  |
| 媒体库 | `player-time-text-secondary` | components/media/VideoPlayer.tsx:558 | 待验 |  |
| 媒体库 | `player-timeline-hover` | components/media/VideoPlayer.tsx:999 | 待验 |  |
| 媒体库 | `player-timeline-mark` | components/media/VideoPlayer.tsx:1099 | 待验 |  |
| 媒体库 | `series-actions` | components/media/SeriesDetail.tsx:1976 | 待验 |  |
| 媒体库 | `series-actions-row` | components/media/SeriesDetail.tsx:1971 | 待验 |  |
| 媒体库 | `series-bulk-export` | components/MediaLibraryPanel.tsx:2283 | 待验 |  |
| 媒体库 | `series-bulk-remove` | components/MediaLibraryPanel.tsx:2296 | 待验 |  |
| 媒体库 | `series-bulk-tag` | components/MediaLibraryPanel.tsx:2274 | 待验 |  |
| 媒体库 | `series-card` | components/media/SeriesCard.tsx:193 | 待验 |  |
| 媒体库 | `series-card-delete` | components/media/SeriesCard.tsx:278 | 待验 |  |
| 媒体库 | `series-card-root` | components/media/SeriesCard.tsx:144 | 待验 |  |
| 媒体库 | `series-card-select` | components/media/SeriesCard.tsx:163 | 待验 |  |
| 媒体库 | `series-confirm-delete-item` | components/MediaLibraryPanel.tsx:2676 | 待验 |  |
| 媒体库 | `series-confirm-delete-list` | components/MediaLibraryPanel.tsx:2670 | 待验 |  |
| 媒体库 | `series-confirm-keep-items` | components/MediaLibraryPanel.tsx:2687 | 待验 |  |
| 媒体库 | `series-content-kinds` | components/media/SeriesCard.tsx:259 | 待验 |  |
| 媒体库 | `series-cover` | components/media/SeriesDetail.tsx:2291 | 待验 |  |
| 媒体库 | `series-cover-empty` | components/media/SeriesDetail.tsx:4416 | 待验 |  |
| 媒体库 | `series-cover-episode` | components/media/SeriesDetail.tsx:4380 | 待验 |  |
| 媒体库 | `series-cover-episodes` | components/media/SeriesDetail.tsx:4370 | 待验 |  |
| 媒体库 | `series-cover-fallback` | components/media/SeriesDetail.tsx:2317 | 待验 |  |
| 媒体库 | `series-cover-frame` | components/media/SeriesDetail.tsx:2313 | 待验 |  |
| 媒体库 | `series-cover-layer-*` | components/media/SeriesDetail.tsx:4342 | 待验 |  |
| 媒体库 | `series-cover-layers` | components/media/SeriesDetail.tsx:4331 | 待验 |  |
| 媒体库 | `series-cover-loading` | components/media/SeriesDetail.tsx:4412 | 待验 |  |
| 媒体库 | `series-cover-option` | components/media/SeriesDetail.tsx:1594 | 待验 |  |
| 媒体库 | `series-cover-option-pending` | components/media/SeriesDetail.tsx:1620 | 待验 |  |
| 媒体库 | `series-cover-options` | components/media/SeriesDetail.tsx:1575 | 待验 |  |
| 媒体库 | `series-cover-pick` | components/media/SeriesDetail.tsx:2354 | 待验 |  |
| 媒体库 | `series-cover-reset` | components/media/SeriesDetail.tsx:4277 | 待验 |  |
| 媒体库 | `series-cover-target` | components/media/SeriesDetail.tsx:4294 | 待验 |  |
| 媒体库 | `series-cover-target-auto` | components/media/SeriesDetail.tsx:4323 | 待验 |  |
| 媒体库 | `series-cover-target-cover` | components/media/SeriesDetail.tsx:4298 | 待验 |  |
| 媒体库 | `series-cover-target-episode` | components/media/SeriesDetail.tsx:4311 | 待验 |  |
| 媒体库 | `series-create-dialog` | components/media/SeriesDialog.tsx:63 | NG | BUG-666 · N1 行为错：点遮罩即关，多步合并向导直接退出 |
| 媒体库 | `series-delete` | components/media/SeriesDetail.tsx:2098 | 待验 |  |
| 媒体库 | `series-desc-edit` | components/media/SeriesDetail.tsx:2597 | 待验 |  |
| 媒体库 | `series-desc-input` | components/media/SeriesEditPanel.tsx:166 | 待验 |  |
| 媒体库 | `series-desc-label` | components/media/SeriesDetail.tsx:2554 | 待验 |  |
| 媒体库 | `series-desc-toggle` | components/media/SeriesDetail.tsx:2571 | 待验 |  |
| 媒体库 | `series-description` | components/media/SeriesDetail.tsx:2584 | 待验 |  |
| 媒体库 | `series-detail-layout` | components/media/SeriesDetail.tsx:1951 | 待验 |  |
| 媒体库 | `series-edit` | components/media/SeriesDetail.tsx:2028 | 待验 |  |
| 媒体库 | `series-edit-panel` | components/media/SeriesEditPanel.tsx:118 | 待验 |  |
| 媒体库 | `series-fav-toggle` | components/media/SeriesDetail.tsx:2240 | 待验 |  |
| 媒体库 | `series-gap-bar` | components/media/SeriesDetail.tsx:2677 | 待验 |  |
| 媒体库 | `series-gap-status` | components/media/SeriesDetail.tsx:2127 | 待验 |  |
| 媒体库 | `series-hero-tags` | components/media/SeriesDetail.tsx:2416 | 待验 |  |
| 媒体库 | `series-info-region` | components/media/SeriesDetail.tsx:2224 | 待验 |  |
| 媒体库 | `series-merge` | components/media/SeriesDetail.tsx:1999 | 待验 |  |
| 媒体库 | `series-merge-confirm-warn` | components/media/SeriesDialog.tsx:485 | 待验 |  |
| 媒体库 | `series-merge-keep-option` | components/media/SeriesDialog.tsx:419 | 待验 |  |
| 媒体库 | `series-merge-merge-in-list` | components/media/SeriesDialog.tsx:464 | 待验 |  |
| 媒体库 | `series-merge-multi-back` | components/media/SeriesDialog.tsx:538 | 待验 |  |
| 媒体库 | `series-merge-multi-cancel` | components/media/SeriesDialog.tsx:526 | 待验 |  |
| 媒体库 | `series-merge-multi-confirm` | components/media/SeriesDialog.tsx:547 | 待验 |  |
| 媒体库 | `series-merge-multi-next` | components/media/SeriesDialog.tsx:563 | 待验 |  |
| 媒体库 | `series-merge-result` | components/media/SeriesDialog.tsx:509 | 待验 |  |
| 媒体库 | `series-merge-target-badge` | components/media/SeriesDialog.tsx:441 | 待验 |  |
| 媒体库 | `series-merge-wall` | components/MediaLibraryPanel.tsx:2263 | 待验 |  |
| 媒体库 | `series-meta` | components/media/SeriesDetail.tsx:2374 | 待验 |  |
| 媒体库 | `series-move-confirm` | components/media/SeriesDetail.tsx:4927 | 待验 |  |
| 媒体库 | `series-move-count` | components/media/SeriesDetail.tsx:4910 | 待验 |  |
| 媒体库 | `series-move-dialog` | components/media/SeriesDetail.tsx:4808 | 待验 |  |
| 媒体库 | `series-move-hint` | components/media/SeriesDetail.tsx:4817 | 待验 |  |
| 媒体库 | `series-move-preview` | components/media/SeriesDetail.tsx:4866 | 待验 |  |
| 媒体库 | `series-move-preview-landing` | components/media/SeriesDetail.tsx:4893 | 待验 |  |
| 媒体库 | `series-move-preview-rule` | components/media/SeriesDetail.tsx:4905 | 待验 |  |
| 媒体库 | `series-move-preview-slot` | components/media/SeriesDetail.tsx:4874 | 待验 |  |
| 媒体库 | `series-move-preview-title` | components/media/SeriesDetail.tsx:4870 | 待验 |  |
| 媒体库 | `series-move-preview-unknown` | components/media/SeriesDetail.tsx:4884 | 待验 |  |
| 媒体库 | `series-move-selected` | components/media/SeriesDetail.tsx:2069 | 待验 |  |
| 媒体库 | `series-move-target-episode` | components/media/SeriesDetail.tsx:4858 | 待验 |  |
| 媒体库 | `series-move-target-season` | components/media/SeriesDetail.tsx:4846 | 待验 |  |
| 媒体库 | `series-multi-exit` | components/media/SeriesDetail.tsx:2492 | 待验 |  |
| 媒体库 | `series-multi-play` | components/media/SeriesDetail.tsx:2517 | 待验 |  |
| 媒体库 | `series-normalize` | components/media/SeriesDetail.tsx:1987 | 待验 |  |
| 媒体库 | `series-normalize-apply` | components/media/SeriesDetail.tsx:4655 | 待验 |  |
| 媒体库 | `series-normalize-close` | components/media/SeriesDetail.tsx:4642 | 待验 |  |
| 媒体库 | `series-normalize-dialog` | components/media/SeriesDetail.tsx:4528 | 待验 |  |
| 媒体库 | `series-normalize-empty` | components/media/SeriesDetail.tsx:4551 | 待验 |  |
| 媒体库 | `series-normalize-error` | components/media/SeriesDetail.tsx:4544 | 待验 |  |
| 媒体库 | `series-normalize-loading` | components/media/SeriesDetail.tsx:4540 | 待验 |  |
| 媒体库 | `series-normalize-path-row` | components/media/SeriesDetail.tsx:4622 | 待验 |  |
| 媒体库 | `series-normalize-paths` | components/media/SeriesDetail.tsx:4612 | 待验 |  |
| 媒体库 | `series-normalize-plan` | components/media/SeriesDetail.tsx:4555 | 待验 |  |
| 媒体库 | `series-normalize-renumber` | components/media/SeriesDetail.tsx:4562 | 待验 |  |
| 媒体库 | `series-normalize-renumber-row` | components/media/SeriesDetail.tsx:4572 | 待验 |  |
| 媒体库 | `series-normalize-title-row` | components/media/SeriesDetail.tsx:4594 | 待验 |  |
| 媒体库 | `series-normalize-titles` | components/media/SeriesDetail.tsx:4584 | 待验 |  |
| 媒体库 | `series-organize-apply` | components/media/SeriesOrganizeWizard.tsx:327 | 待验 |  |
| 媒体库 | `series-organize-image-template` | components/media/SeriesOrganizeWizard.tsx:186 | 待验 |  |
| 媒体库 | `series-organize-metafile` | components/media/SeriesOrganizeWizard.tsx:200 | 待验 |  |
| 媒体库 | `series-organize-open` | components/media/SeriesDetail.tsx:2054 | 待验 |  |
| 媒体库 | `series-organize-preview` | components/media/SeriesOrganizeWizard.tsx:318 | 待验 |  |
| 媒体库 | `series-organize-row-action-*` | components/media/SeriesOrganizeWizard.tsx:272 | 待验 |  |
| 媒体库 | `series-organize-sum-*` | components/media/SeriesOrganizeWizard.tsx:244 | 待验 |  |
| 媒体库 | `series-organize-summary` | components/media/SeriesOrganizeWizard.tsx:234 | 待验 |  |
| 媒体库 | `series-organize-target` | components/media/SeriesOrganizeWizard.tsx:221 | 待验 |  |
| 媒体库 | `series-organize-video-template` | components/media/SeriesOrganizeWizard.tsx:172 | 待验 |  |
| 媒体库 | `series-organize-wizard` | components/media/SeriesOrganizeWizard.tsx:147 | 待验 |  |
| 媒体库 | `series-organize-written` | components/media/SeriesOrganizeWizard.tsx:250 | 待验 |  |
| 媒体库 | `series-overview` | components/media/SeriesDetail.tsx:2268 | 待验 |  |
| 媒体库 | `series-pack-collection` | components/media/SeriesDetail.tsx:2041 | 待验 |  |
| 媒体库 | `series-pack-selected` | components/media/SeriesDetail.tsx:2084 | 待验 |  |
| 媒体库 | `series-play-selected` | components/media/SeriesDetail.tsx:2763 | 待验 |  |
| 媒体库 | `series-recache-gap` | components/media/SeriesDetail.tsx:2702 | 待验 |  |
| 媒体库 | `series-recache-missing` | components/media/SeriesDetail.tsx:2689 | 待验 |  |
| 媒体库 | `series-save` | components/media/SeriesEditPanel.tsx:214 | 待验 |  |
| 媒体库 | `series-select-all` | components/media/SeriesDetail.tsx:2751 | 待验 |  |
| 媒体库 | `series-select-bar` | components/media/SeriesDetail.tsx:2737 | 待验 |  |
| 媒体库 | `series-select-count` | components/media/SeriesDetail.tsx:2741 | 待验 |  |
| 媒体库 | `series-selection-clear` | components/MediaLibraryPanel.tsx:2309 | 待验 |  |
| 媒体库 | `series-split` | components/media/SeriesDetail.tsx:2015 | 待验 |  |
| 媒体库 | `series-split-confirm` | components/media/SeriesDetail.tsx:4791 | 待验 |  |
| 媒体库 | `series-split-dialog` | components/media/SeriesDetail.tsx:4670 | 待验 |  |
| 媒体库 | `series-split-option` | components/media/SeriesDetail.tsx:4688 | 待验 |  |
| 媒体库 | `series-split-source` | components/media/SeriesDetail.tsx:4723 | 待验 |  |
| 媒体库 | `series-split-source-preview` | components/media/SeriesDetail.tsx:4746 | 待验 |  |
| 媒体库 | `series-split-title` | components/media/SeriesDetail.tsx:4769 | 待验 |  |
| 媒体库 | `series-tab-episodes` | components/media/SeriesDetail.tsx:2444 | 待验 |  |
| 媒体库 | `series-tab-intro` | components/media/SeriesDetail.tsx:2458 | 待验 |  |
| 媒体库 | `series-title` | components/media/SeriesDetail.tsx:2231 | 待验 |  |
| 媒体库 | `series-title-clean` | components/media/SeriesEditPanel.tsx:147 | 待验 |  |
| 媒体库 | `series-title-clean-empty` | components/media/SeriesEditPanel.tsx:152 | 待验 |  |
| 媒体库 | `series-title-input` | components/media/SeriesEditPanel.tsx:131 | 待验 |  |
| 媒体库 | `series-title-row` | components/media/SeriesDetail.tsx:2227 | 待验 |  |
| 媒体库 | `series-transcode-notice` | components/media/SeriesDetail.tsx:2773 | 待验 |  |
| 媒体库 | `series-video-count` | components/media/SeriesCard.tsx:233 | 待验 |  |
| 媒体库 | `series-view-tabs` | components/media/SeriesDetail.tsx:2436 | 待验 |  |
| 媒体库 | `series-wall-scroll` | components/MediaLibraryPanel.tsx:2051 | 待验 |  |
| 媒体库 | `series-year-input` | components/media/SeriesEditPanel.tsx:190 | 待验 |  |
| 媒体库 | `skip-segment-editor` | components/media/SkipSegmentEditor.tsx:140 | 待验 |  |
| 媒体库 | `source-compare-dialog` | components/media/SourceCompareDialog.tsx:95 | 待验 |  |
| 媒体库 | `source-compare-keep-both` | components/media/SourceCompareDialog.tsx:148 | 待验 |  |
| 媒体库 | `source-compare-use-main` | components/media/SourceCompareDialog.tsx:152 | 待验 |  |
| 媒体库 | `tag-manager-search` | components/media/TagManagerDialog.tsx:349 | 待验 |  |
| 媒体库 | `tag-new-input` | components/media/TagManagerDialog.tsx:318 | 待验 |  |
| 媒体库 | `tag-new-submit` | components/media/TagManagerDialog.tsx:326 | 待验 |  |
| 媒体库 | `tag-option-*` | components/media/TagManagerDialog.tsx:124 | 待验 |  |
| 媒体库 | `tag-picked` | components/media/TagManagerDialog.tsx:73 | 待验 |  |
| 媒体库 | `tag-picked-*` | components/media/TagManagerDialog.tsx:80 | 待验 |  |
| 媒体库 | `tag-picker-create` | components/media/TagManagerDialog.tsx:142 | 待验 |  |
| 媒体库 | `tag-picker-input` | components/media/TagManagerDialog.tsx:101 | 待验 |  |
| 媒体库 | `tag-row-*` | components/media/TagManagerDialog.tsx:361 | 待验 |  |
| 媒体库 | `viewer-info` | components/MediaViewer.tsx:1097 | 待验 |  |
| 媒体库 | `viewer-next` | components/MediaViewer.tsx:977 | 待验 |  |
| 媒体库 | `viewer-play-alert` | components/MediaViewer.tsx:766 | 待验 |  |
| 媒体库 | `viewer-play-alert-detail` | components/MediaViewer.tsx:773 | 待验 |  |
| 媒体库 | `viewer-play-alert-fix` | components/MediaViewer.tsx:790 | 待验 |  |
| 媒体库 | `viewer-play-alert-reason` | components/MediaViewer.tsx:781 | 待验 |  |
| 媒体库 | `viewer-play-alert-word` | components/MediaViewer.tsx:769 | 待验 |  |
| 媒体库 | `viewer-play-fix-msg` | components/MediaViewer.tsx:801 | 待验 |  |
| 媒体库 | `viewer-play-state` | components/media/episodePlayState.tsx:334 | 待验 |  |
| 媒体库 | `viewer-position` | components/MediaViewer.tsx:720 | 待验 |  |
| 媒体库 | `viewer-prev` | components/MediaViewer.tsx:853 | 待验 |  |
| 媒体库 | `viewer-sequence` | components/MediaViewer.tsx:1067 | 待验 |  |
| 媒体库 | `viewer-sequence-item` | components/MediaViewer.tsx:1078 | 待验 |  |
| 媒体库 | `viewer-side` | components/MediaViewer.tsx:999 | 待验 |  |
| 媒体库 | `viewer-side-tabs` | components/MediaViewer.tsx:1004 | 待验 |  |
| 媒体库 | `viewer-side-toggle` | components/MediaViewer.tsx:744 | 待验 |  |
| 媒体库 | `viewer-status-bar` | components/media/PlaybackStatusBar.tsx:75 | 待验 |  |
| 媒体库 | `viewer-status-cache` | components/media/PlaybackStatusBar.tsx:91 | 待验 |  |
| 媒体库 | `viewer-status-file` | components/media/PlaybackStatusBar.tsx:80 | 待验 |  |
| 媒体库 | `viewer-status-progress` | components/media/PlaybackStatusBar.tsx:87 | 待验 |  |
| 媒体库 | `viewer-stream-preparing` | components/MediaViewer.tsx:889 | 待验 |  |
| 媒体库 | `viewer-tab-info` | components/MediaViewer.tsx:1030 | 待验 |  |
| 媒体库 | `viewer-tab-list` | components/MediaViewer.tsx:1016 | 待验 |  |
| 媒体库 | `viewer-title` | components/MediaViewer.tsx:703 | 待验 |  |
| 媒体库 | `virtual-ohc-player` | components/media/VirtualOhcPlayer.tsx:52 | 待验 |  |
| 媒体库 | `virtual-ohc-player-close` | components/media/VirtualOhcPlayer.tsx:66 | 待验 |  |
| 媒体库 | `virtual-ohc-player-empty` | components/media/VirtualOhcPlayer.tsx:80 | 待验 |  |
| 媒体库 | `virtual-ohc-player-error` | components/media/VirtualOhcPlayer.tsx:72 | 待验 |  |
| 媒体库 | `virtual-ohc-player-failed-note` | components/media/VirtualOhcPlayer.tsx:130 | 待验 |  |
| 媒体库 | `virtual-ohc-player-loading` | components/media/VirtualOhcPlayer.tsx:76 | 待验 |  |
| 媒体库 | `virtual-ohc-player-seg-*` | components/media/VirtualOhcPlayer.tsx:120 | 待验 |  |
| 媒体库 | `virtual-ohc-player-segments` | components/media/VirtualOhcPlayer.tsx:106 | 待验 |  |
| 媒体库 | `virtual-ohc-player-video` | components/media/VirtualOhcPlayer.tsx:91 | 待验 |  |
| 设置 | `${testPrefix}-*` | components/SettingsPanel.tsx:207 | 待验 |  |
| 设置 | `${testid}-*` | components/SettingsPanel.tsx:444 | 待验 |  |
| 设置 | `-*` | components/SettingsPanel.tsx:436 | 待验 |  |
| 设置 | `about-logs` | components/SettingsPanel.tsx:2863 | 待验 |  |
| 设置 | `about-logs-dir` | components/SettingsPanel.tsx:2880 | 待验 |  |
| 设置 | `about-logs-hint` | components/SettingsPanel.tsx:2887 | 待验 |  |
| 设置 | `about-logs-open` | components/SettingsPanel.tsx:2873 | 待验 |  |
| 设置 | `clear-cache-files` | components/SettingsPanel.tsx:1891 | 待验 |  |
| 设置 | `clear-cache-orphan-hint` | components/SettingsPanel.tsx:1875 | 待验 |  |
| 设置 | `clear-cache-usage` | components/SettingsPanel.tsx:1865 | 待验 |  |
| 设置 | `download-dir-apply` | components/SettingsPanel.tsx:1463 | 待验 |  |
| 设置 | `download-dir-apply-scope` | components/SettingsPanel.tsx:1470 | 待验 |  |
| 设置 | `download-dir-effective` | components/SettingsPanel.tsx:1476 | 待验 |  |
| 设置 | `download-dir-picker` | components/SettingsPanel.tsx:1439 | 待验 |  |
| 设置 | `download-proxy-effective-value` | components/SettingsPanel.tsx:2582 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `ffmpeg-effective` | components/SettingsPanel.tsx:2195 | 待验 |  |
| 设置 | `ffmpeg-enabled` | components/SettingsPanel.tsx:2067 | 待验 |  |
| 设置 | `ffmpeg-hwaccel-device` | components/SettingsPanel.tsx:2108 | 待验 |  |
| 设置 | `ffmpeg-hwaccel-hint` | components/SettingsPanel.tsx:2075 | 待验 |  |
| 设置 | `ffmpeg-hwencode` | components/SettingsPanel.tsx:2131 | 待验 |  |
| 设置 | `ffmpeg-manual-fallback` | components/SettingsPanel.tsx:2158 | 待验 |  |
| 设置 | `ffmpeg-missing` | components/SettingsPanel.tsx:2169 | 待验 |  |
| 设置 | `ffmpeg-path` | components/SettingsPanel.tsx:2149 | 待验 |  |
| 设置 | `ffmpeg-proxy-max` | components/SettingsPanel.tsx:2191 | 待验 |  |
| 设置 | `ffmpeg-resolved` | components/SettingsPanel.tsx:2163 | 待验 |  |
| 设置 | `ffmpeg-settings` | components/SettingsPanel.tsx:2051 | 待验 |  |
| 设置 | `ffmpeg-settings-unavailable` | components/SettingsPanel.tsx:2200 | 待验 |  |
| 设置 | `global-proxy-section` | components/SettingsPanel.tsx:2475 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `global-proxy-toggle` | components/SettingsPanel.tsx:2489 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `import-local-plugin` | components/SettingsPanel.tsx:1981 | 待验 |  |
| 设置 | `lib-root-readonly` | components/SettingsPanel.tsx:1499 | 待验 |  |
| 设置 | `local-plugin-*` | components/SettingsPanel.tsx:2020 | 待验 |  |
| 设置 | `local-plugin-import` | components/SettingsPanel.tsx:1969 | 待验 |  |
| 设置 | `managed-root-add` | components/SettingsPanel.tsx:1628 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-new-picker` | components/SettingsPanel.tsx:1609 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-remove` | components/SettingsPanel.tsx:1599 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-row` | components/SettingsPanel.tsx:1556 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-set-primary` | components/SettingsPanel.tsx:1585 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots` | components/SettingsPanel.tsx:1533 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots-error` | components/SettingsPanel.tsx:1546 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `network-apply` | components/SettingsPanel.tsx:2358 | 待验 |  |
| 设置 | `plugins-binary-unavailable` | components/SettingsPanel.tsx:1960 | 待验 |  |
| 设置 | `plugins-engine` | components/SettingsPanel.tsx:1907 | 待验 |  |
| 设置 | `plugins-engine-note` | components/SettingsPanel.tsx:1913 | 待验 |  |
| 设置 | `plugins-engine-restart` | components/SettingsPanel.tsx:1923 | 待验 |  |
| 设置 | `plugins-engine-restart-error` | components/SettingsPanel.tsx:1932 | 待验 |  |
| 设置 | `plugins-registry-error` | components/SettingsPanel.tsx:1999 | 待验 |  |
| 设置 | `proxy-address-section` | components/SettingsPanel.tsx:2460 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-address-url` | components/SettingsPanel.tsx:2469 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-channels-locked` | components/SettingsPanel.tsx:2559 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `proxy-effective-section` | components/SettingsPanel.tsx:2572 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-inherit-no-address` | components/SettingsPanel.tsx:2506 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-save-apply` | components/SettingsPanel.tsx:2642 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-strategy-global` | components/SettingsPanel.tsx:2418 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `proxy-strategy-independent` | components/SettingsPanel.tsx:2437 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `proxy-strategy-section` | components/SettingsPanel.tsx:2410 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `settings-conn-error` | components/SettingsPanel.tsx:1652 | 待验 |  |
| 设置 | `settings-lib-hint` | components/SettingsPanel.tsx:1518 | 待验 |  |
| 设置 | `settings-lib-open` | components/SettingsPanel.tsx:1510 | 待验 |  |
| 设置 | `settings-reset-downloads` | components/SettingsPanel.tsx:1800 | 待验 |  |
| 设置 | `settings-reset-network` | components/SettingsPanel.tsx:2375 | 待验 |  |
| 设置 | `settings-tab-*` | components/SettingsPanel.tsx:1396 | 待验 |  |
| 设置 | `tg-proxy-apply-result` | components/SettingsPanel.tsx:2608 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `tg-proxy-effective` | components/SettingsPanel.tsx:2576 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `tg-proxy-effective-value` | components/SettingsPanel.tsx:2591 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `tg-proxy-source-value` | components/SettingsPanel.tsx:2600 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `uninstall-local-plugin-*` | components/SettingsPanel.tsx:2032 | 待验 |  |
| 设置 | `ytdlp-boundary` | components/SettingsPanel.tsx:2265 | 待验 |  |
| 设置 | `ytdlp-enabled` | components/SettingsPanel.tsx:2243 | 待验 |  |
| 设置 | `ytdlp-path` | components/SettingsPanel.tsx:2260 | 待验 |  |
| 设置 | `ytdlp-probe-status` | components/SettingsPanel.tsx:2226 | 待验 |  |
| 设置 | `ytdlp-settings` | components/SettingsPanel.tsx:2212 | 待验 |  |
| 设置 | `ytdlp-settings-unavailable` | components/SettingsPanel.tsx:2271 | 待验 |  |
| TG 插件 | `album-cache-ingest` | components/TgPanel.tsx:6609 | 待验 |  |
| TG 插件 | `album-collapse` | components/TgPanel.tsx:6370 | 待验 |  |
| TG 插件 | `album-cover` | components/TgPanel.tsx:6411 | 待验 |  |
| TG 插件 | `album-cover-count` | components/TgPanel.tsx:6433 | 待验 |  |
| TG 插件 | `album-cover-single` | components/TgPanel.tsx:6449 | 待验 |  |
| TG 插件 | `album-done` | components/TgPanel.tsx:6633 | 待验 |  |
| TG 插件 | `album-grid` | components/TgPanel.tsx:6502 | 待验 |  |
| TG 插件 | `album-open` | components/TgPanel.tsx:6641 | 待验 |  |
| TG 插件 | `album-progress` | components/TgPanel.tsx:6575 | 待验 |  |
| TG 插件 | `album-queued` | components/TgPanel.tsx:6571 | 待验 |  |
| TG 插件 | `bubble-cache-ingest` | components/TgPanel.tsx:4677 | 待验 |  |
| TG 插件 | `bubble-item-bytes` | components/TgPanel.tsx:4574 | 待验 |  |
| TG 插件 | `bubble-open` | components/TgPanel.tsx:4636 | 待验 |  |
| TG 插件 | `bubble-open-system` | components/TgPanel.tsx:4625 | 待验 |  |
| TG 插件 | `cache-batch-bar` | components/CacheManagerDialog.tsx:1060 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-cancel` | components/CacheManagerDialog.tsx:1134 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-counts` | components/CacheManagerDialog.tsx:1064 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-delete` | components/CacheManagerDialog.tsx:1144 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-prefer-download` | components/CacheManagerDialog.tsx:1088 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-retry` | components/CacheManagerDialog.tsx:1116 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-unpin` | components/CacheManagerDialog.tsx:1098 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-close` | components/CacheManagerDialog.tsx:934 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch` | components/CacheManagerDialog.tsx:1156 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch-no` | components/CacheManagerDialog.tsx:1178 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch-yes` | components/CacheManagerDialog.tsx:1169 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline` | components/CacheManagerDialog.tsx:466 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline-no` | components/CacheManagerDialog.tsx:486 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline-yes` | components/CacheManagerDialog.tsx:477 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-ingest-summary` | components/CacheManagerDialog.tsx:982 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-manager` | components/CacheManagerDialog.tsx:920 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-more-toggle` | components/CacheManagerDialog.tsx:1230 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-scope-*` | components/CacheManagerDialog.tsx:1016 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-all` | components/CacheManagerDialog.tsx:1039 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-bar` | components/CacheManagerDialog.tsx:1028 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-row` | components/CacheManagerDialog.tsx:304 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-selected-count` | components/CacheManagerDialog.tsx:1043 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-tab-*` | components/CacheManagerDialog.tsx:961 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-tabs` | components/CacheManagerDialog.tsx:944 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-cancel` | components/CacheManagerDialog.tsx:400 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-cancel-prefer` | components/CacheManagerDialog.tsx:367 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-delete` | components/CacheManagerDialog.tsx:412 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-golibrary` | components/CacheManagerDialog.tsx:378 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-notinlib` | components/CacheManagerDialog.tsx:458 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-prefer-download` | components/CacheManagerDialog.tsx:354 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-prioritized` | components/CacheManagerDialog.tsx:321 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-reason` | components/CacheManagerDialog.tsx:438 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-retry` | components/CacheManagerDialog.tsx:389 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-row` | components/CacheManagerDialog.tsx:287 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `caption-tag` | components/TgPanel.tsx:4471 | 待验 |  |
| TG 插件 | `channel-collapse-toggle` | components/TgPanel.tsx:3520 | 待验 |  |
| TG 插件 | `filter-collapse-toggle` | components/TgPanel.tsx:3090 | 待验 |  |
| TG 插件 | `ingest-summary-active` | components/CacheManagerDialog.tsx:988 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-done` | components/CacheManagerDialog.tsx:984 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-failed` | components/CacheManagerDialog.tsx:992 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `monitor-collapse-toggle` | components/TgPanel.tsx:2585 | 待验 |  |
| TG 插件 | `tg-album-tile-*` | components/TgPanel.tsx:6519 | 待验 |  |
| TG 插件 | `tg-avatar` | components/TgAvatar.tsx:50 | 待验 |  |
| TG 插件 | `tg-cache-manager-entry` | components/TgCacheEntry.tsx:47 | 待验 |  |
| TG 插件 | `tg-channel-header` | components/TgPanel.tsx:3932 | 待验 |  |
| TG 插件 | `tg-channel-monitor-switch-slot` | components/TgPanel.tsx:3912 | 待验 |  |
| TG 插件 | `tg-channel-pinned-badge` | components/TgPanel.tsx:3892 | 待验 |  |
| TG 插件 | `tg-filter-add` | components/TgPanel.tsx:3272 | 待验 |  |
| TG 插件 | `tg-filter-back` | components/TgFilterPanel.tsx:472 | 待验 |  |
| TG 插件 | `tg-filter-cache-add-rule` | components/TgPanel.tsx:6110 | 待验 |  |
| TG 插件 | `tg-filter-cache-add-rule-row` | components/TgPanel.tsx:6104 | 待验 |  |
| TG 插件 | `tg-filter-cache-body` | components/TgPanel.tsx:5446 | 待验 |  |
| TG 插件 | `tg-filter-cache-cancel` | components/TgPanel.tsx:6209 | 待验 |  |
| TG 插件 | `tg-filter-cache-content-type` | components/TgPanel.tsx:5623 | 待验 |  |
| TG 插件 | `tg-filter-cache-dialog` | components/TgPanel.tsx:5388 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup` | components/TgPanel.tsx:6043 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-new` | components/TgPanel.tsx:6067 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-use` | components/TgPanel.tsx:6058 | 待验 |  |
| TG 插件 | `tg-filter-cache-empty` | components/TgPanel.tsx:5529 | 待验 |  |
| TG 插件 | `tg-filter-cache-episode-mode` | components/TgPanel.tsx:5945 | 待验 |  |
| TG 插件 | `tg-filter-cache-episode-row` | components/TgPanel.tsx:5908 | 待验 |  |
| TG 插件 | `tg-filter-cache-episode-target` | components/TgPanel.tsx:5919 | 待验 |  |
| TG 插件 | `tg-filter-cache-error` | components/TgPanel.tsx:6076 | 待验 |  |
| TG 插件 | `tg-filter-cache-footer` | components/TgPanel.tsx:6202 | 待验 |  |
| TG 插件 | `tg-filter-cache-forecast` | components/TgPanel.tsx:5678 | 待验 | 已并入顺序区（BUG-900 去重），原编号区段落移除 |
| TG 插件 | `tg-filter-cache-header` | components/TgPanel.tsx:5392 | 待验 |  |
| TG 插件 | `tg-filter-cache-memory` | components/TgPanel.tsx:5415 | 待验 |  |
| TG 插件 | `tg-filter-cache-meta` | components/TgPanel.tsx:5400 | 待验 |  |
| TG 插件 | `tg-filter-cache-name` | components/TgPanel.tsx:5439 | 待验 |  |
| TG 插件 | `tg-filter-cache-num-*` | components/TgPanel.tsx:6007 | 待验 | 集编号方式三选（展开态）；BUG-900 起默认自动推断并折叠，仅歧义或用户点「自定义 ▾」才展开 |
| TG 插件 | `tg-filter-cache-num-advanced` | components/TgPanel.tsx:5982 | 待验 | 编号方式「自定义 ▾」展开按钮（折叠态）；点击填入推断模式并展开 |
| TG 插件 | `tg-filter-cache-num-advanced-block` | components/TgPanel.tsx:5991 | 待验 |  |
| TG 插件 | `tg-filter-cache-num-collapse` | components/TgPanel.tsx:5965 | 待验 | 编号方式「收起 ▴」按钮（展开且非歧义时）；点击恢复自动推断 |
| TG 插件 | `tg-filter-cache-num-start` | components/TgPanel.tsx:6023 | 待验 | 自定义起始集号输入（展开且选 custom 时出现） |
| TG 插件 | `tg-filter-cache-numbering` | components/TgPanel.tsx:5817 | 待验 | 已并入「入库编排」块（`tg-filter-cache-order`）内，为无边框子区；常驻不随视频有无消失（BUG-900 合并顺序区与编号区） |
| TG 插件 | `tg-filter-cache-order` | components/TgPanel.tsx:5648 | 待验 | BUG-900 起为「入库编排」合并块容器（含顺序列表 + 落位预测 + `tg-filter-cache-numbering` 子区）；无边框内部子区均归入此块 |
| TG 插件 | `tg-filter-cache-order-ep-*` | components/TgPanel.tsx:5775 | 待验 |  |
| TG 插件 | `tg-filter-cache-order-ep-input-*` | components/TgPanel.tsx:5759 | 待验 |  |
| TG 插件 | `tg-filter-cache-order-row` | components/TgPanel.tsx:5723 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename` | components/TgPanel.tsx:5608 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-input` | components/TgPanel.tsx:5586 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-save` | components/TgPanel.tsx:5594 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-clear` | components/TgPanel.tsx:6188 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-done` | components/TgPanel.tsx:6177 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-edit` | components/TgPanel.tsx:6141 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keyword` | components/TgPanel.tsx:6165 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keyword-display` | components/TgPanel.tsx:6124 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keyword-input` | components/TgPanel.tsx:6155 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keywords` | components/TgPanel.tsx:6119 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-custom` | components/TgPanel.tsx:5871 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-mode-*` | components/TgPanel.tsx:5853 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-row` | components/TgPanel.tsx:5829 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-target` | components/TgPanel.tsx:5876 | 待验 |  |
| TG 插件 | `tg-filter-cache-series` | components/TgPanel.tsx:5557 | 待验 |  |
| TG 插件 | `tg-filter-cache-submit` | components/TgPanel.tsx:6218 | 待验 |  |
| TG 插件 | `tg-filter-cache-target` | components/TgPanel.tsx:6091 | 待验 |  |
| TG 插件 | `tg-filter-cache-token` | components/TgPanel.tsx:5490 | 待验 |  |
| TG 插件 | `tg-filter-cache-token-clear` | components/TgPanel.tsx:5511 | 待验 |  |
| TG 插件 | `tg-filter-cache-tokens` | components/TgPanel.tsx:5454 | 待验 |  |
| TG 插件 | `tg-filter-chip` | components/TgPanel.tsx:3365 | 待验 |  |
| TG 插件 | `tg-filter-dialog` | components/TgPanel.tsx:3226 | 待验 |  |
| TG 插件 | `tg-filter-done` | components/TgPanel.tsx:3478 | 待验 |  |
| TG 插件 | `tg-filter-done-badge` | components/TgPanel.tsx:3415 | 待验 |  |
| TG 插件 | `tg-filter-edit` | components/TgPanel.tsx:3463 | 待验 |  |
| TG 插件 | `tg-filter-edit-dialog` | components/TgPanel.tsx:3160 | 待验 |  |
| TG 插件 | `tg-filter-edit-hint` | components/TgPanel.tsx:3196 | 待验 |  |
| TG 插件 | `tg-filter-edit-keyword` | components/TgPanel.tsx:3192 | 待验 |  |
| TG 插件 | `tg-filter-edit-label` | components/TgPanel.tsx:3178 | 待验 |  |
| TG 插件 | `tg-filter-edit-save` | components/TgPanel.tsx:3215 | 待验 |  |
| TG 插件 | `tg-filter-hits` | components/TgFilterPanel.tsx:492 | 待验 |  |
| TG 插件 | `tg-filter-hits-count` | components/TgPanel.tsx:3399 | 待验 |  |
| TG 插件 | `tg-filter-ingest` | components/TgFilterPanel.tsx:752 | 待验 |  |
| TG 插件 | `tg-filter-input` | components/TgPanel.tsx:3242 | 待验 |  |
| TG 插件 | `tg-filter-label-input` | components/TgPanel.tsx:3254 | 待验 |  |
| TG 插件 | `tg-filter-list` | components/TgPanel.tsx:3312 | 待验 |  |
| TG 插件 | `tg-filter-load-more` | components/TgFilterPanel.tsx:720 | 待验 |  |
| TG 插件 | `tg-filter-member` | components/TgFilterPanel.tsx:628 | 待验 |  |
| TG 插件 | `tg-filter-member-link` | components/TgFilterPanel.tsx:665 | 待验 |  |
| TG 插件 | `tg-filter-members` | components/TgFilterPanel.tsx:610 | 待验 |  |
| TG 插件 | `tg-filter-new` | components/TgPanel.tsx:3137 | 待验 |  |
| TG 插件 | `tg-filter-new-badge` | components/TgPanel.tsx:3382 | 待验 |  |
| TG 插件 | `tg-filter-notice` | components/TgFilterPanel.tsx:760 | 待验 |  |
| TG 插件 | `tg-filter-origin-link` | components/TgFilterPanel.tsx:595 | 待验 |  |
| TG 插件 | `tg-filter-panel` | components/TgFilterPanel.tsx:465 | 待验 |  |
| TG 插件 | `tg-filter-remove` | components/TgPanel.tsx:3496 | 待验 |  |
| TG 插件 | `tg-filter-row` | components/TgPanel.tsx:3332 | 待验 |  |
| TG 插件 | `tg-filter-row-actions` | components/TgPanel.tsx:3441 | 待验 |  |
| TG 插件 | `tg-filter-scope-hint` | components/TgPanel.tsx:3304 | 待验 |  |
| TG 插件 | `tg-filter-search` | components/TgPanel.tsx:3293 | 待验 |  |
| TG 插件 | `tg-filter-search-toggle` | components/TgPanel.tsx:3114 | 待验 |  |
| TG 插件 | `tg-filter-select-all` | components/TgFilterPanel.tsx:734 | 待验 |  |
| TG 插件 | `tg-filter-selected-count` | components/TgFilterPanel.tsx:743 | 待验 |  |
| TG 插件 | `tg-filter-submitted` | components/TgFilterPanel.tsx:558 | 待验 |  |
| TG 插件 | `tg-global-search-searching` | components/TgGlobalSearch.tsx:89 | 待验 |  |
| TG 插件 | `tg-group-channel-open` | components/TgPanel.tsx:3881 | 待验 |  |
| TG 插件 | `tg-group-row` | components/TgPanel.tsx:3565 | 待验 |  |
| TG 插件 | `tg-group-search-scope` | components/TgPanel.tsx:3843 | 待验 |  |
| TG 插件 | `tg-history-close` | components/TgPanel.tsx:3638 | 待验 |  |
| TG 插件 | `tg-history-empty` | components/TgPanel.tsx:3647 | 待验 |  |
| TG 插件 | `tg-history-overlay` | components/TgPanel.tsx:3622 | 待验 |  |
| TG 插件 | `tg-history-relisten` | components/TgPanel.tsx:3672 | 待验 |  |
| TG 插件 | `tg-history-row` | components/TgPanel.tsx:3656 | 待验 |  |
| TG 插件 | `tg-hit-cache-ingest` | components/TgPanel.tsx:3814 | 待验 |  |
| TG 插件 | `tg-link-embed` | components/TgPanel.tsx:4370 | 待验 |  |
| TG 插件 | `tg-link-ingest` | components/TgPanel.tsx:4413 | 待验 |  |
| TG 插件 | `tg-link-open-app` | components/TgPanel.tsx:4400 | 待验 |  |
| TG 插件 | `tg-located-pin` | components/TgPanel.tsx:4097 | 待验 |  |
| TG 插件 | `tg-locating` | components/TgPanel.tsx:4074 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bar` | components/TgPanel.tsx:2843 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bounds` | components/TgPanel.tsx:2790 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-cancel` | components/TgPanel.tsx:2777 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-close` | components/TgPanel.tsx:2912 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-date` | components/TgPanel.tsx:2898 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-days` | components/TgPanel.tsx:2811 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-done` | components/TgPanel.tsx:2827 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-form` | components/TgPanel.tsx:2880 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-last` | components/TgPanel.tsx:2867 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-latest` | components/TgPanel.tsx:2835 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-open` | components/TgPanel.tsx:2669 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-progress` | components/TgPanel.tsx:2761 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reached` | components/TgPanel.tsx:2797 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reading` | components/TgPanel.tsx:2820 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-remaining` | components/TgPanel.tsx:2803 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-start` | components/TgPanel.tsx:2925 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-target` | components/TgPanel.tsx:2794 | 待验 |  |
| TG 插件 | `tg-monitor-list` | components/TgPanel.tsx:2620 | 待验 |  |
| TG 插件 | `tg-monitor-new-badge` | components/TgPanel.tsx:2655 | 待验 |  |
| TG 插件 | `tg-monitor-overlay` | components/TgPanel.tsx:3605 | 待验 |  |
| TG 插件 | `tg-monitor-row` | components/TgPanel.tsx:2640 | 待验 |  |
| TG 插件 | `tg-monitor-row-switch-slot` | components/TgPanel.tsx:2700 | 待验 |  |
| TG 插件 | `tg-onboard-bind` | domains/tg/TgOnboarding.tsx:183 | 待验 |  |
| TG 插件 | `tg-onboard-diag` | domains/tg/TgOnboarding.tsx:137 | 待验 |  |
| TG 插件 | `tg-onboard-diag-copy` | domains/tg/TgOnboarding.tsx:142 | 待验 |  |
| TG 插件 | `tg-onboard-enable` | domains/tg/TgOnboarding.tsx:167 | 待验 |  |
| TG 插件 | `tg-onboard-last-error` | domains/tg/TgOnboarding.tsx:154 | 待验 |  |
| TG 插件 | `tg-panel-broken` | components/TgPanel.tsx:2979 | 待验 |  |
| TG 插件 | `tg-panel-broken-title` | components/TgPanel.tsx:2981 | 待验 |  |
| TG 插件 | `tg-panel-root` | components/TgPanel.tsx:2947 | 待验 |  |
| TG 插件 | `tg-retry` | components/TgPanel.tsx:3000 | 待验 |  |
| TG 插件 | `tg-retry-hint` | components/TgPanel.tsx:3006 | 待验 |  |
| TG 插件 | `tg-search-result-keyword` | components/TgPanel.tsx:3720 | 待验 |  |
| TG 插件 | `tg-search-result-title` | components/TgPanel.tsx:3713 | 待验 |  |
| TG 插件 | `tg-tag-filter-bar` | components/TgPanel.tsx:4043 | 待验 |  |
| TG 插件 | `tg-tag-filter-clear` | components/TgPanel.tsx:4053 | 待验 |  |
| 下载 | `add-dialog-proxy-badge` | domains/download/AddDownloadDialog.tsx:265 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py B11; engine downloadMode derived（总开关关 ⇒ 直连，不谎报全局）; 06-add-dialog-badge.png CDP shot |
| 下载 | `add-dialog-proxy-source` | domains/download/AddDownloadDialog.tsx:255 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py B11; engine downloadMode derived（总开关关 ⇒ 直连，不谎报全局）; 06-add-dialog-badge.png CDP shot |
| 下载 | `dl-batch-cancel` | domains/download/DownloadPanel.tsx:490 | 待验 |  |
| 下载 | `dl-batch-clear` | domains/download/DownloadPanel.tsx:456 | 待验 |  |
| 下载 | `dl-batch-retry` | domains/download/DownloadPanel.tsx:471 | 待验 |  |
| 下载 | `dl-batch-retryable` | domains/download/DownloadPanel.tsx:480 | 待验 |  |
| 下载 | `dl-tg-unavailable` | domains/download/DownloadPanel.tsx:503 | 待验 |  |
| 下载 | `download-integrity` | domains/download/DownloadDetailSheet.tsx:195 | 待验 |  |
| 下载 | `download-item-stamp` | domains/download/DownloadItem.tsx:197 | 待验 |  |
| 下载 | `ingest-detail-sheet` | domains/download/IngestDetailSheet.tsx:371 | NG | BUG-666 · N1 行为错：点遮罩即关，勾选与批量选择丢失 |
| 下载 | `ingest-detail-sheet-close` | domains/download/IngestDetailSheet.tsx:396 | 待验 |  |
| 下载 | `ingest-group-bytes` | domains/download/IngestGroupRow.tsx:342 | 待验 |  |
| 下载 | `ingest-group-interrupted-reason` | domains/download/IngestGroupRow.tsx:366 | 待验 |  |
| 下载 | `ingest-group-origin` | domains/download/IngestGroupRow.tsx:261 | 待验 |  |
| 下载 | `ingest-group-origin-ext` | domains/download/IngestGroupRow.tsx:273 | 待验 |  |
| 下载 | `ingest-group-prioritized` | domains/download/IngestGroupRow.tsx:293 | 待验 |  |
| 下载 | `ingest-group-progress` | domains/download/IngestGroupRow.tsx:338 | 待验 |  |
| 下载 | `ingest-group-runs` | domains/download/IngestGroupRow.tsx:302 | 待验 |  |
| 下载 | `ingest-sheet-bulk-bar` | domains/download/IngestDetailSheet.tsx:917 | 待验 |  |
| 下载 | `ingest-sheet-col-date` | domains/download/IngestDetailSheet.tsx:584 | 待验 |  |
| 下载 | `ingest-sheet-col-kind` | domains/download/IngestDetailSheet.tsx:579 | 待验 |  |
| 下载 | `ingest-sheet-col-name` | domains/download/IngestDetailSheet.tsx:580 | 待验 |  |
| 下载 | `ingest-sheet-col-progress` | domains/download/IngestDetailSheet.tsx:585 | 待验 |  |
| 下载 | `ingest-sheet-col-size` | domains/download/IngestDetailSheet.tsx:581 | 待验 |  |
| 下载 | `ingest-sheet-col-state` | domains/download/IngestDetailSheet.tsx:588 | 待验 |  |
| 下载 | `ingest-sheet-count` | domains/download/IngestDetailSheet.tsx:406 | 待验 |  |
| 下载 | `ingest-sheet-download-selected` | domains/download/IngestDetailSheet.tsx:948 | 待验 |  |
| 下载 | `ingest-sheet-entries` | domains/download/IngestDetailSheet.tsx:590 | 待验 |  |
| 下载 | `ingest-sheet-entry` | domains/download/IngestDetailSheet.tsx:767 | 待验 |  |
| 下载 | `ingest-sheet-entry-counts` | domains/download/IngestDetailSheet.tsx:496 | 待验 |  |
| 下载 | `ingest-sheet-entry-date` | domains/download/IngestDetailSheet.tsx:836 | 待验 |  |
| 下载 | `ingest-sheet-entry-header` | domains/download/IngestDetailSheet.tsx:553 | 待验 |  |
| 下载 | `ingest-sheet-entry-kind` | domains/download/IngestDetailSheet.tsx:797 | 待验 |  |
| 下载 | `ingest-sheet-entry-progress` | domains/download/IngestDetailSheet.tsx:847 | 待验 |  |
| 下载 | `ingest-sheet-entry-size` | domains/download/IngestDetailSheet.tsx:820 | 待验 |  |
| 下载 | `ingest-sheet-entry-state` | domains/download/IngestDetailSheet.tsx:864 | 待验 |  |
| 下载 | `ingest-sheet-entry-title` | domains/download/IngestDetailSheet.tsx:811 | 待验 |  |
| 下载 | `ingest-sheet-help` | domains/download/IngestDetailSheet.tsx:526 | 待验 |  |
| 下载 | `ingest-sheet-help-panel` | domains/download/IngestDetailSheet.tsx:533 | 待验 |  |
| 下载 | `ingest-sheet-history` | domains/download/IngestDetailSheet.tsx:881 | 待验 |  |
| 下载 | `ingest-sheet-history-item` | domains/download/IngestDetailSheet.tsx:886 | 待验 |  |
| 下载 | `ingest-sheet-select-all` | domains/download/IngestDetailSheet.tsx:564 | 待验 |  |
| 外壳 | `boot-gate` | shell/BootGate.tsx:162 | 待验 |  |
| 外壳 | `boot-gate-error` | shell/BootGate.tsx:190 | 待验 |  |
| 外壳 | `boot-gate-error-detail` | shell/BootGate.tsx:196 | 待验 |  |
| 外壳 | `boot-gate-retry` | shell/BootGate.tsx:204 | 待验 |  |
| 外壳 | `boot-gate-starting` | shell/BootGate.tsx:183 | 待验 |  |
| 外壳 | `boot-skeleton` | shell/BootGate.tsx:76 | 待验 |  |
| 外壳 | `context-bar` | shell/ContextBar.tsx:345 | 待验 |  |
| 外壳 | `context-bar-header` | shell/MainLayout.tsx:461 | 待验 |  |
| 外壳 | `context-bar-sub` | shell/ContextBar.tsx:273 | 待验 |  |
| 外壳 | `context-new-download` | shell/ContextBarActions.tsx:49 | OK | BUG-935 · shot_bug935_proxy.cjs 06 shot（对话框徽标）; nav by testid |
| 外壳 | `download-chevron` | shell/Sidebar.tsx:356 | 待验 |  |
| 外壳 | `engine-status-close` | shell/EngineStatusPopover.tsx:138 | 待验 |  |
| 外壳 | `engine-status-contract` | shell/EngineStatusPopover.tsx:177 | 待验 |  |
| 外壳 | `engine-status-contract-missing` | shell/EngineStatusPopover.tsx:194 | 待验 |  |
| 外壳 | `engine-status-daemon` | shell/EngineStatusPopover.tsx:154 | 待验 |  |
| 外壳 | `engine-status-error` | shell/EngineStatusPopover.tsx:146 | 待验 |  |
| 外壳 | `engine-status-identity` | shell/EngineStatusPopover.tsx:205 | 待验 |  |
| 外壳 | `engine-status-overlay` | shell/EngineStatusPopover.tsx:119 | 待验 |  |
| 外壳 | `engine-status-plugin` | shell/EngineStatusPopover.tsx:227 | 待验 |  |
| 外壳 | `engine-status-popover` | shell/EngineStatusPopover.tsx:126 | 待验 |  |
| 外壳 | `files-chevron` | shell/Sidebar.tsx:273 | 待验 |  |
| 外壳 | `files-status-bar` | shell/LibraryReadout.tsx:34 | 待验 |  |
| 外壳 | `global-refresh` | shell/MainLayout.tsx:486 | 待验 |  |
| 外壳 | `global-toast` | shell/MainLayout.tsx:728 | 待验 |  |
| 外壳 | `global-toast-close` | shell/MainLayout.tsx:755 | 待验 |  |
| 外壳 | `global-toast-copy` | shell/MainLayout.tsx:743 | 待验 |  |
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
| 外壳 | `nav-child-*` | shell/Sidebar.tsx:309 | 待验 |  |
| 外壳 | `nav-child-cat-video` | shell/Sidebar.tsx:293 | 待验 |  |
| 外壳 | `nav-child-dl-*` | shell/Sidebar.tsx:370 | 待验 |  |
| 外壳 | `nav-child-lib-favorites` | shell/Sidebar.tsx:433 | OK | 真栈 CDP：accept_p0_queue_fav_word.cjs C1b/C2 PASS（data-active 翻转、墙 97→2 张收藏卡）；BUG-905 |
| 外壳 | `nav-download` | shell/Sidebar.tsx:332 | 待验 |  |
| 外壳 | `nav-download-row` | shell/Sidebar.tsx:339 | 待验 |  |
| 外壳 | `nav-files` | shell/Sidebar.tsx:249 | 待验 |  |
| 外壳 | `nav-files-row` | shell/Sidebar.tsx:256 | 待验 |  |
| 外壳 | `nav-plugin-*` | shell/Sidebar.tsx:501 | 待验 |  |
| 外壳 | `nav-series` | shell/Sidebar.tsx:417 | 待验 |  |
| 外壳 | `nav-settings` | shell/Sidebar.tsx:530 | 待验 |  |
| 外壳 | `nav-share` | shell/Sidebar.tsx:514 | 待验 |  |
| 外壳 | `nav-tg` | shell/Sidebar.tsx:467 | 待验 |  |
| 外壳 | `nav-transcode` | shell/Sidebar.tsx:477 | 待验 |  |
| 外壳 | `notification-badge` | shell/NotificationCenter.tsx:44 | 待验 |  |
| 外壳 | `notification-bell` | shell/NotificationCenter.tsx:38 | 待验 |  |
| 外壳 | `notification-clear` | shell/NotificationCenter.tsx:63 | 待验 |  |
| 外壳 | `notification-empty` | shell/NotificationCenter.tsx:70 | 待验 |  |
| 外壳 | `notification-list` | shell/NotificationCenter.tsx:55 | 待验 |  |
| 外壳 | `notification-row` | shell/NotificationCenter.tsx:142 | 待验 |  |
| 外壳 | `notification-row-dismiss` | shell/NotificationCenter.tsx:169 | 待验 |  |
| 外壳 | `notification-toast` | shell/NotificationCenter.tsx:101 | 待验 |  |
| 外壳 | `notification-toast-close` | shell/NotificationCenter.tsx:121 | 待验 |  |
| 外壳 | `page-filter` | shell/PageTemplate.tsx:89 | 待验 |  |
| 外壳 | `page-primary-action` | shell/ContextBarSeriesActions.tsx:67 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `page-primary-action` | shell/PageTemplate.tsx:94 | 待验 |  |
| 外壳 | `page-secondary-info` | shell/LibraryReadout.tsx:37 | 待验 |  |
| 外壳 | `page-secondary-info` | shell/PageTemplate.tsx:84 | 待验 |  |
| 外壳 | `page-template-header` | shell/PageTemplate.tsx:79 | 待验 |  |
| 外壳 | `page-title` | shell/ContextBar.tsx:257 | 待验 |  |
| 外壳 | `page-title` | shell/PageTemplate.tsx:80 | 待验 |  |
| 外壳 | `plugin-action-*` | shell/TemplateRenderer.tsx:319 | 待验 |  |
| 外壳 | `plugin-cell-*` | shell/TemplateRenderer.tsx:308 | 待验 |  |
| 外壳 | `plugin-dashboard` | shell/TemplateRenderer.tsx:533 | 待验 |  |
| 外壳 | `plugin-detail` | shell/TemplateRenderer.tsx:373 | 待验 |  |
| 外壳 | `plugin-field-*` | shell/TemplateRenderer.tsx:378 | 待验 |  |
| 外壳 | `plugin-form` | shell/TemplateRenderer.tsx:442 | 待验 |  |
| 外壳 | `plugin-loading` | shell/TemplateRenderer.tsx:222 | 待验 |  |
| 外壳 | `plugin-page-*` | shell/TemplateRenderer.tsx:212 | 待验 |  |
| 外壳 | `plugin-page-loading` | shell/PluginPage.tsx:52 | 待验 |  |
| 外壳 | `plugin-page-title` | shell/TemplateRenderer.tsx:214 | 待验 |  |
| 外壳 | `plugin-row` | shell/TemplateRenderer.tsx:298 | 待验 |  |
| 外壳 | `plugin-status-pill` | shell/PluginStatusPill.tsx:73 | 待验 |  |
| 外壳 | `plugin-submit` | shell/TemplateRenderer.tsx:507 | 待验 |  |
| 外壳 | `plugin-table` | shell/TemplateRenderer.tsx:277 | 待验 |  |
| 外壳 | `plugin-tile-*` | shell/TemplateRenderer.tsx:539 | 待验 |  |
| 外壳 | `restart-plugin-action` | shell/PluginStatusPill.tsx:98 | 待验 |  |
| 外壳 | `series-back` | shell/ContextBar.tsx:241 | 待验 |  |
| 外壳 | `statusbar` | shell/ContextBar.tsx:31 | 待验 |  |
| 外壳 | `statusbar` | shell/ContextBarStatus.tsx:5 | 待验 |  |
| 外壳 | `statusbar` | shell/MainLayout.tsx:600 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-conn` | shell/MainLayout.tsx:672 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-debug` | shell/StatusBarDebug.tsx:84 | 待验 |  |
| 外壳 | `statusbar-debug-close` | shell/StatusBarDebug.tsx:98 | 待验 |  |
| 外壳 | `statusbar-debug-refresh` | shell/StatusBarDebug.tsx:138 | 待验 |  |
| 外壳 | `statusbar-debug-section-*` | shell/StatusBarDebug.tsx:179 | 待验 |  |
| 外壳 | `tg-history-count` | shell/ContextBar.tsx:105 | 待验 |  |
| 外壳 | `tg-history-menu` | shell/ContextBar.tsx:88 | 待验 |  |
| 外壳 | `tg-monitor-menu` | shell/ContextBar.tsx:52 | 待验 |  |
| 外壳 | `viewer-host` | shell/MainLayout.tsx:408 | 待验 |  |
| 其它 | `${testId}-tip` | components/ui/help-dot.tsx:68 | 待验 |  |
| 其它 | `-*` | components/ui/help-dot.tsx:129 | 待验 |  |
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
| 其它 | `dialog-close` | components/ui/dialog.tsx:45 | 待验 |  |
| 其它 | `dir-browser-close` | components/DirectoryBrowserDialog.tsx:197 | 待验 |  |
| 其它 | `dir-browser-empty` | components/DirectoryBrowserDialog.tsx:170 | 待验 |  |
| 其它 | `dir-browser-entry-*` | components/DirectoryBrowserDialog.tsx:181 | 待验 |  |
| 其它 | `dir-browser-error` | components/DirectoryBrowserDialog.tsx:164 | 待验 |  |
| 其它 | `dir-browser-go` | components/DirectoryBrowserDialog.tsx:155 | 待验 |  |
| 其它 | `dir-browser-input` | components/DirectoryBrowserDialog.tsx:148 | 待验 |  |
| 其它 | `dir-browser-path` | components/DirectoryBrowserDialog.tsx:134 | 待验 |  |
| 其它 | `dir-browser-pick` | components/DirectoryBrowserDialog.tsx:205 | 待验 |  |
| 其它 | `dir-browser-root-*` | components/DirectoryBrowserDialog.tsx:109 | 待验 |  |
| 其它 | `dir-browser-up` | components/DirectoryBrowserDialog.tsx:127 | 待验 |  |
| 其它 | `dir-picker-browse` | components/DirectoryPicker.tsx:159 | 待验 |  |
| 其它 | `share-panel` | domains/share/SharePanel.tsx:18 | 待验 |  |
| 其它 | `tg-account-card` | components/AccountsPanel.tsx:184 | 待验 |  |
| 其它 | `tg-accounts-banner` | components/AccountsPanel.tsx:219 | 待验 |  |
| 其它 | `tg-accounts-banner-title` | components/AccountsPanel.tsx:221 | 待验 |  |
| 其它 | `tg-accounts-disabled-hint` | components/AccountsPanel.tsx:175 | 待验 |  |
| 其它 | `tg-hit-item-bytes` | components/tg/TgHitUnit.tsx:218 | 待验 |  |
| 其它 | `tg-thumb` | components/tg/TgThumb.tsx:71 | 待验 |  |
| 其它 | `transcode-advanced` | domains/plugins/TranscodePanel.tsx:469 | 待验 |  |
| 其它 | `transcode-clear-finished` | domains/plugins/TranscodePanel.tsx:398 | 待验 |  |
| 其它 | `transcode-command` | domains/plugins/TranscodePanel.tsx:602 | 待验 |  |
| 其它 | `transcode-concurrency` | domains/plugins/TranscodePanel.tsx:383 | 待验 |  |
| 其它 | `transcode-error` | domains/plugins/TranscodePanel.tsx:421 | 待验 |  |
| 其它 | `transcode-ffmpeg-path` | domains/plugins/TranscodePanel.tsx:619 | 待验 |  |
| 其它 | `transcode-ffmpeg-version` | domains/plugins/TranscodePanel.tsx:613 | 待验 |  |
| 其它 | `transcode-job-*` | domains/plugins/TranscodePanel.tsx:855 | 待验 |  |
| 其它 | `transcode-job-cancel-*` | domains/plugins/TranscodePanel.tsx:884 | 待验 |  |
| 其它 | `transcode-job-play-collection-*` | domains/plugins/TranscodePanel.tsx:917 | 待验 |  |
| 其它 | `transcode-job-remove-*` | domains/plugins/TranscodePanel.tsx:906 | 待验 |  |
| 其它 | `transcode-job-retry-*` | domains/plugins/TranscodePanel.tsx:895 | 待验 |  |
| 其它 | `transcode-job-status-*` | domains/plugins/TranscodePanel.tsx:868 | 待验 |  |
| 其它 | `transcode-main` | domains/plugins/TranscodePanel.tsx:373 | 待验 |  |
| 其它 | `transcode-open-settings` | domains/plugins/TranscodePanel.tsx:342 | 待验 |  |
| 其它 | `transcode-pick-source` | domains/plugins/TranscodePanel.tsx:409 | 待验 |  |
| 其它 | `transcode-preset-*` | domains/plugins/TranscodePanel.tsx:457 | 待验 |  |
| 其它 | `transcode-presets` | domains/plugins/TranscodePanel.tsx:452 | 待验 |  |
| 其它 | `transcode-queue` | domains/plugins/TranscodePanel.tsx:429 | 待验 |  |
| 其它 | `transcode-queue-empty` | domains/plugins/TranscodePanel.tsx:431 | 待验 |  |
| 其它 | `transcode-recheck` | domains/plugins/TranscodePanel.tsx:354 | 待验 |  |
| 其它 | `transcode-remediation` | domains/plugins/TranscodePanel.tsx:328 | 待验 |  |
| 其它 | `transcode-remediation-reason` | domains/plugins/TranscodePanel.tsx:365 | 待验 |  |
| 其它 | `transcode-source-confirm` | domains/plugins/TranscodePanel.tsx:781 | 待验 |  |
| 其它 | `transcode-source-item-*` | domains/plugins/TranscodePanel.tsx:726 | 待验 |  |
| 其它 | `transcode-source-search` | domains/plugins/TranscodePanel.tsx:666 | 待验 |  |
| 其它 | `transcode-source-select-all` | domains/plugins/TranscodePanel.tsx:698 | 待验 |  |
| 其它 | `transcode-source-virtual-play` | domains/plugins/TranscodePanel.tsx:794 | 待验 |  |
| 其它 | `transcode-subtitle` | domains/plugins/TranscodePanel.tsx:318 | 待验 |  |

## 计数

| 模块 | 入口数 | NG | OK | 待验 |
| --- | --- | --- | --- | --- |
| 媒体库 | 434 | 13 | 0 | 421 |
| 设置 | 73 | 7 | 16 | 50 |
| TG 插件 | 198 | 37 | 0 | 161 |
| 下载 | 42 | 1 | 2 | 39 |
| 外壳 | 96 | 3 | 2 | 91 |
| 其它 | 78 | 0 | 0 | 78 |
| **合计** | **921** | **61** | **20** | **840** |

## 同一文件内重复的 testid

台账按 `(文件, testid)` 去重，所以「同一个身份两个元素」在台账里看不见。
两个都渲染时，`document.querySelector` 只命中第一个 —— 第二个面永远没被验过。
裁定见 BUG-687（主/备源 7 个）、BUG-691（其余 11 处）。

| 文件 | testid | 行 |
| --- | --- | --- |
| components/CacheManagerDialog.tsx | `cache-task-reason` | 438, 450 |
| components/media/Deck.tsx | `episode-deck-open` | 231, 300 |
| components/media/EpisodeEditPanel.tsx | `episode-skip-preview` | 595, 603 |
| components/media/SeriesDialog.tsx | `series-merge-merge-in-list` | 464, 498 |
| components/TgPanel.tsx | `bubble-open-system` | 4625, 4646 |
| components/TgPanel.tsx | `tg-filter-cache-rule-keyword-display` | 6124, 6128 |
| components/TgPanel.tsx | `album-cover-count` | 6433, 6468 |
| domains/download/IngestDetailSheet.tsx | `ingest-sheet-entry-kind` | 797, 804 |
| domains/download/IngestGroupRow.tsx | `ingest-group-bytes` | 342, 349 |
| shell/Sidebar.tsx | `nav-files` | 249, 260 |
| shell/Sidebar.tsx | `nav-download` | 332, 343 |

合计 **11** 处。
