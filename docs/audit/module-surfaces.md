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
| 媒体库 | `confirm-grouped-warn` | components/MediaLibraryPanel.tsx:2751 | 待验 |  |
| 媒体库 | `dir-manage-add` | components/media/ManagedRootsDialog.tsx:189 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-done` | components/media/ManagedRootsDialog.tsx:206 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-new-picker` | components/media/ManagedRootsDialog.tsx:170 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-open-import` | components/media/ManagedRootsDialog.tsx:216 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-remove` | components/media/ManagedRootsDialog.tsx:160 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-root-row` | components/media/ManagedRootsDialog.tsx:121 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-set-primary` | components/media/ManagedRootsDialog.tsx:148 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `episode-action-secondary` | components/media/SeriesDetail.tsx:2798 | 待验 |  |
| 媒体库 | `episode-attach-images` | components/media/EpisodeExpanded.tsx:255 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-deck-count` | components/media/Deck.tsx:285 | 待验 |  |
| 媒体库 | `episode-deck-flat-tile` | components/media/Deck.tsx:182 | 待验 |  |
| 媒体库 | `episode-deck-open` | components/media/Deck.tsx:228 | 待验 |  |
| 媒体库 | `episode-desc-input` | components/media/EpisodeEditPanel.tsx:411 | 待验 |  |
| 媒体库 | `episode-desc-toggle` | components/media/SeriesDetail.tsx:2965 | 待验 |  |
| 媒体库 | `episode-desc-zone` | components/media/SeriesDetail.tsx:2944 | 待验 |  |
| 媒体库 | `episode-edit` | components/media/EpisodeExpanded.tsx:245 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-edit` | components/media/SeriesDetail.tsx:2599 | 待验 |  |
| 媒体库 | `episode-edit-images` | components/media/EpisodeEditPanel.tsx:352 | 待验 |  |
| 媒体库 | `episode-edit-images-empty` | components/media/EpisodeEditPanel.tsx:346 | 待验 |  |
| 媒体库 | `episode-edit-panel` | components/media/EpisodeEditPanel.tsx:216 | 待验 |  |
| 媒体库 | `episode-end-input` | components/media/EpisodeEditPanel.tsx:271 | 待验 |  |
| 媒体库 | `episode-expanded` | components/media/EpisodeExpanded.tsx:100 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-focus-desc` | components/media/SeriesDetail.tsx:2986 | 待验 |  |
| 媒体库 | `episode-focus-desc-label` | components/media/SeriesDetail.tsx:2949 | 待验 |  |
| 媒体库 | `episode-focus-source` | components/media/SeriesDetail.tsx:2582 | 待验 |  |
| 媒体库 | `episode-focus-title` | components/media/SeriesDetail.tsx:2553 | 待验 |  |
| 媒体库 | `episode-focus-top` | components/media/SeriesDetail.tsx:2674 | 待验 |  |
| 媒体库 | `episode-goto-item` | components/media/EpisodeExpanded.tsx:313 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-goto-item` | components/media/SeriesDetail.tsx:2832 | 待验 |  |
| 媒体库 | `episode-image-detach` | components/media/EpisodeEditPanel.tsx:378 | 待验 |  |
| 媒体库 | `episode-image-open` | components/media/EpisodeExpanded.tsx:390 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-image-option` | components/media/EpisodeImagePickerDialog.tsx:100 | 待验 |  |
| 媒体库 | `episode-image-picker` | components/media/EpisodeImagePickerDialog.tsx:69 | NG | BUG-666 · N1 行为错：点遮罩即关，选图进度丢失 |
| 媒体库 | `episode-image-picker-confirm` | components/media/EpisodeImagePickerDialog.tsx:135 | 待验 |  |
| 媒体库 | `episode-image-remove` | components/media/EpisodeExpanded.tsx:399 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-images` | components/media/EpisodeExpanded.tsx:160 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-images-manage` | components/media/EpisodeEditPanel.tsx:393 | 待验 |  |
| 媒体库 | `episode-images-toggle` | components/media/EpisodeExpanded.tsx:181 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-list-header` | components/media/EpisodeList.tsx:152 | 待验 |  |
| 媒体库 | `episode-list-item-*` | components/media/EpisodeList.tsx:206 | 待验 |  |
| 媒体库 | `episode-list-play-state-*` | components/media/episodePlayState.tsx:111 | 待验 |  |
| 媒体库 | `episode-move-down` | components/media/EpisodeExpanded.tsx:281 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-move-down` | components/media/SeriesDetail.tsx:2884 | 待验 |  |
| 媒体库 | `episode-move-up` | components/media/EpisodeExpanded.tsx:271 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-move-up` | components/media/SeriesDetail.tsx:2858 | 待验 |  |
| 媒体库 | `episode-no-input` | components/media/EpisodeEditPanel.tsx:260 | 待验 |  |
| 媒体库 | `episode-nobytes` | components/media/SeriesDetail.tsx:2408 | 待验 |  |
| 媒体库 | `episode-nobytes-cache` | components/media/SeriesDetail.tsx:2446 | 待验 |  |
| 媒体库 | `episode-photo-grid` | components/media/EpisodePhotoGrid.tsx:29 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `episode-photo-remove-*` | components/media/EpisodePhotoGrid.tsx:72 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `episode-photo-tile-*` | components/media/EpisodePhotoGrid.tsx:46 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `episode-pick` | components/media/SeriesDetail.tsx:2193 | 待验 |  |
| 媒体库 | `episode-picker` | components/media/SeriesDetail.tsx:2151 | 待验 |  |
| 媒体库 | `episode-play` | components/media/EpisodeExpanded.tsx:303 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-play-state` | components/media/episodePlayState.tsx:110 | 待验 |  |
| 媒体库 | `episode-poster-pick` | components/media/SeriesDetail.tsx:2748 | 待验 |  |
| 媒体库 | `episode-prefer-download` | components/media/SeriesDetail.tsx:2455 | 待验 |  |
| 媒体库 | `episode-preview-frame` | components/media/SeriesDetail.tsx:2703 | 待验 |  |
| 媒体库 | `episode-preview-poster` | components/media/SeriesDetail.tsx:2713 | 待验 |  |
| 媒体库 | `episode-preview-probe` | components/media/SeriesDetail.tsx:2721 | 待验 |  |
| 媒体库 | `episode-primary-zone` | components/media/SeriesDetail.tsx:2770 | 待验 |  |
| 媒体库 | `episode-recache` | components/media/EpisodeExpanded.tsx:326 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-recache` | components/media/SeriesDetail.tsx:2908 | 待验 |  |
| 媒体库 | `episode-remove` | components/media/EpisodeExpanded.tsx:291 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-remove` | components/media/SeriesDetail.tsx:2926 | 待验 |  |
| 媒体库 | `episode-row-duration` | components/media/SeriesDetail.tsx:2487 | 待验 |  |
| 媒体库 | `episode-row-play` | components/media/SeriesDetail.tsx:2328 | 待验 |  |
| 媒体库 | `episode-save` | components/media/EpisodeEditPanel.tsx:505 | 待验 |  |
| 媒体库 | `episode-season-input` | components/media/EpisodeEditPanel.tsx:250 | 待验 |  |
| 媒体库 | `episode-secondary-zone` | components/media/SeriesDetail.tsx:3020 | 待验 |  |
| 媒体库 | `episode-select-check` | components/media/SeriesDetail.tsx:2251 | 待验 |  |
| 媒体库 | `episode-skip-add` | components/media/EpisodeEditPanel.tsx:492 | 待验 |  |
| 媒体库 | `episode-skip-end-*` | components/media/EpisodeEditPanel.tsx:466 | 待验 |  |
| 媒体库 | `episode-skip-remove-*` | components/media/EpisodeEditPanel.tsx:478 | 待验 |  |
| 媒体库 | `episode-skip-start-*` | components/media/EpisodeEditPanel.tsx:447 | 待验 |  |
| 媒体库 | `episode-slot-chip-*` | components/media/EpisodeEditPanel.tsx:316 | 待验 |  |
| 媒体库 | `episode-slot-conflict` | components/media/EpisodeEditPanel.tsx:282 | 待验 |  |
| 媒体库 | `episode-slot-duplicated` | components/media/EpisodeEditPanel.tsx:286 | 待验 |  |
| 媒体库 | `episode-slots` | components/media/EpisodeEditPanel.tsx:304 | 待验 |  |
| 媒体库 | `episode-slots-toggle` | components/media/EpisodeEditPanel.tsx:299 | 待验 |  |
| 媒体库 | `episode-source-alt-actions` | components/media/SeriesDetail.tsx:3302 | 待验 |  |
| 媒体库 | `episode-source-alt-toggle` | components/media/SeriesDetail.tsx:3271 | 待验 |  |
| 媒体库 | `episode-source-attach` | components/media/SeriesDetail.tsx:3072 | 待验 |  |
| 媒体库 | `episode-source-attach-empty` | components/media/SeriesDetail.tsx:3362 | 待验 |  |
| 媒体库 | `episode-source-attach-list` | components/media/SeriesDetail.tsx:3356 | 待验 |  |
| 媒体库 | `episode-source-attach-pick` | components/media/SeriesDetail.tsx:3377 | 待验 |  |
| 媒体库 | `episode-source-detach` | components/media/EpisodeExpanded.tsx:228 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-source-detach` | components/media/SeriesDetail.tsx:3316 | 待验 |  |
| 媒体库 | `episode-source-fingerprint` | components/media/SeriesDetail.tsx:3106 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-info` | components/media/SeriesDetail.tsx:3061 | 待验 |  |
| 媒体库 | `episode-source-jump-tg` | components/media/SeriesDetail.tsx:3186 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-option` | components/media/SeriesDetail.tsx:3642 | 待验 |  |
| 媒体库 | `episode-source-origin` | components/media/SeriesDetail.tsx:3125 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-origin-detail` | components/media/SeriesDetail.tsx:3165 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-path` | components/media/SeriesDetail.tsx:3159 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-picker` | components/media/SeriesDetail.tsx:3619 | 待验 |  |
| 媒体库 | `episode-source-picker-subject` | components/media/SeriesDetail.tsx:3631 | 待验 |  |
| 媒体库 | `episode-source-preview` | components/media/SeriesDetail.tsx:3136 | 待验 |  |
| 媒体库 | `episode-source-preview-alt` | components/media/SeriesDetail.tsx:3259 | 待验 |  |
| 媒体库 | `episode-source-primary` | components/media/EpisodeExpanded.tsx:204 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-source-primary-actions` | components/media/SeriesDetail.tsx:3178 | 待验 |  |
| 媒体库 | `episode-source-primary-info` | components/media/SeriesDetail.tsx:3097 | 待验 |  |
| 媒体库 | `episode-source-primary-row` | components/media/SeriesDetail.tsx:3090 | 待验 |  |
| 媒体库 | `episode-source-quality` | components/media/SeriesDetail.tsx:3115 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-source-relation` | components/media/SeriesDetail.tsx:3207 | 待验 |  |
| 媒体库 | `episode-source-switch` | components/media/EpisodeExpanded.tsx:220 | NG | BUG-686 · N5 幽灵面：该文件零 import，动作实际在 SeriesDetail 内联实现 |
| 媒体库 | `episode-source-switch` | components/media/SeriesDetail.tsx:3308 | 待验 |  |
| 媒体库 | `episode-source-toggle` | components/media/SeriesDetail.tsx:3146 | 待验 |  |
| 媒体库 | `episode-source-view-tg` | components/media/SeriesDetail.tsx:3198 | NG | BUG-687 · N1 行为错：主/备源共用同一 testid，展开备用源后各 2 个元素，querySelector 只能命中主源 |
| 媒体库 | `episode-title-input` | components/media/EpisodeEditPanel.tsx:234 | 待验 |  |
| 媒体库 | `episode-transcode-attempts` | components/media/SeriesDetail.tsx:2624 | 待验 |  |
| 媒体库 | `episode-transcode-banner` | components/media/SeriesDetail.tsx:2614 | 待验 |  |
| 媒体库 | `episode-transcode-exhausted` | components/media/SeriesDetail.tsx:2646 | 待验 |  |
| 媒体库 | `episode-transcode-failed` | components/media/SeriesDetail.tsx:2617 | 待验 |  |
| 媒体库 | `episode-transcode-reason` | components/media/SeriesDetail.tsx:2637 | 待验 |  |
| 媒体库 | `episode-transcode-reset` | components/media/SeriesDetail.tsx:2667 | 待验 |  |
| 媒体库 | `episode-transcode-retry-at` | components/media/SeriesDetail.tsx:2650 | 待验 |  |
| 媒体库 | `episode-view-image` | components/media/SeriesDetail.tsx:2815 | 待验 |  |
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
| 媒体库 | `file-list-empty` | components/MediaLibraryPanel.tsx:2221 | 待验 |  |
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
| 媒体库 | `item-delete` | components/media/MediaCard.tsx:609 | 待验 |  |
| 媒体库 | `item-detail-close` | components/media/ItemDetailDialog.tsx:122 | 待验 |  |
| 媒体库 | `item-detail-delete` | components/media/ItemDetailDialog.tsx:219 | 待验 |  |
| 媒体库 | `item-detail-dialog` | components/media/ItemDetailDialog.tsx:110 | NG | BUG-666 · N1 行为错：点遮罩即关 |
| 媒体库 | `item-detail-edit` | components/media/ItemDetailDialog.tsx:210 | 待验 |  |
| 媒体库 | `item-detail-name` | components/media/ItemDetailDialog.tsx:115 | 待验 |  |
| 媒体库 | `item-detail-open` | components/media/ItemDetailDialog.tsx:182 | 待验 |  |
| 媒体库 | `item-detail-reveal` | components/media/ItemDetailDialog.tsx:191 | 待验 |  |
| 媒体库 | `item-detail-view-tg` | components/media/ItemDetailDialog.tsx:200 | 待验 |  |
| 媒体库 | `item-edit` | components/media/MediaCard.tsx:622 | 待验 |  |
| 媒体库 | `item-edit-desc` | components/media/ItemEditDialog.tsx:251 | 待验 |  |
| 媒体库 | `item-edit-dialog` | components/media/ItemEditDialog.tsx:129 | NG | BUG-666 · N1 行为错：点遮罩即关，编辑中的标题/描述丢失 |
| 媒体库 | `item-edit-save` | components/media/ItemEditDialog.tsx:321 | 待验 |  |
| 媒体库 | `item-edit-source` | components/media/ItemEditDialog.tsx:172 | 待验 |  |
| 媒体库 | `item-edit-source-title` | components/media/ItemEditDialog.tsx:187 | 待验 |  |
| 媒体库 | `item-edit-title` | components/media/ItemEditDialog.tsx:213 | 待验 |  |
| 媒体库 | `item-kind` | components/media/MediaCard.tsx:501 | 待验 |  |
| 媒体库 | `item-nobytes` | components/media/MediaCard.tsx:454 | 待验 |  |
| 媒体库 | `item-recache` | components/media/MediaCard.tsx:477 | 待验 |  |
| 媒体库 | `item-source` | components/media/MediaCard.tsx:557 | 待验 |  |
| 媒体库 | `item-tags` | components/media/MediaCard.tsx:565 | 待验 |  |
| 媒体库 | `item-title-clean` | components/media/ItemEditDialog.tsx:227 | 待验 |  |
| 媒体库 | `item-title-clean-empty` | components/media/ItemEditDialog.tsx:232 | 待验 |  |
| 媒体库 | `item-view-tg` | components/media/MediaCard.tsx:596 | 待验 |  |
| 媒体库 | `items-add-to-series` | components/MediaLibraryPanel.tsx:2410 | 待验 |  |
| 媒体库 | `items-bulk-remove` | components/MediaLibraryPanel.tsx:2440 | 待验 |  |
| 媒体库 | `items-bulk-tag` | components/MediaLibraryPanel.tsx:2421 | 待验 |  |
| 媒体库 | `items-selection-clear` | components/MediaLibraryPanel.tsx:2450 | 待验 |  |
| 媒体库 | `lightbox` | components/media/Lightbox.tsx:61 | 待验 |  |
| 媒体库 | `lightbox-close` | components/media/Lightbox.tsx:71 | 待验 |  |
| 媒体库 | `lightbox-detach` | components/media/Lightbox.tsx:114 | 待验 |  |
| 媒体库 | `lightbox-next` | components/media/Lightbox.tsx:98 | 待验 |  |
| 媒体库 | `lightbox-position` | components/media/Lightbox.tsx:129 | 待验 |  |
| 媒体库 | `lightbox-prev` | components/media/Lightbox.tsx:86 | 待验 |  |
| 媒体库 | `managed-roots-dialog` | components/media/ManagedRootsDialog.tsx:107 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `media-backend-down-banner` | components/MediaLibraryPanel.tsx:1946 | 待验 |  |
| 媒体库 | `media-backend-retry` | components/MediaLibraryPanel.tsx:1958 | 待验 |  |
| 媒体库 | `media-card` | components/media/MediaCard.tsx:377 | 待验 |  |
| 媒体库 | `media-card-cover` | components/media/MediaCard.tsx:407 | 待验 |  |
| 媒体库 | `media-card-select` | components/media/MediaCard.tsx:514 | 待验 |  |
| 媒体库 | `media-card-title` | components/media/MediaCard.tsx:538 | 待验 |  |
| 媒体库 | `media-confirm-no` | components/MediaLibraryPanel.tsx:2762 | 待验 |  |
| 媒体库 | `media-confirm-yes` | components/MediaLibraryPanel.tsx:2778 | 待验 |  |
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
| 媒体库 | `media-empty-dir-manage` | components/MediaLibraryPanel.tsx:1725 | 待验 |  |
| 媒体库 | `media-files-down-banner` | components/MediaLibraryPanel.tsx:1972 | 待验 |  |
| 媒体库 | `media-grid` | components/MediaLibraryPanel.tsx:2251 | 待验 |  |
| 媒体库 | `media-loading` | components/MediaLibraryPanel.tsx:2206 | 待验 |  |
| 媒体库 | `media-organize` | components/MediaLibraryPanel.tsx:2431 | 待验 |  |
| 媒体库 | `media-service-down` | components/MediaLibraryPanel.tsx:2014 | 待验 |  |
| 媒体库 | `media-source-offline-banner` | components/MediaLibraryPanel.tsx:1989 | 待验 |  |
| 媒体库 | `media-tag-chip-*` | components/MediaLibraryPanel.tsx:1885 | 待验 |  |
| 媒体库 | `media-tag-filter` | components/MediaLibraryPanel.tsx:1812 | 待验 |  |
| 媒体库 | `media-tag-filter-wrap` | components/MediaLibraryPanel.tsx:1808 | 待验 |  |
| 媒体库 | `media-tag-list` | components/MediaLibraryPanel.tsx:1830 | 待验 |  |
| 媒体库 | `media-tag-toggle` | components/MediaLibraryPanel.tsx:1920 | 待验 |  |
| 媒体库 | `media-viewer` | components/MediaViewer.tsx:469 | 待验 |  |
| 媒体库 | `next-episode-preload` | components/MediaViewer.tsx:562 | 待验 |  |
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
| 媒体库 | `photo-strip-item` | components/MediaViewer.tsx:844 | 待验 |  |
| 媒体库 | `player-buffering` | components/media/VideoPlayer.tsx:2374 | 待验 |  |
| 媒体库 | `player-buffering-hint` | components/media/VideoPlayer.tsx:2379 | 待验 |  |
| 媒体库 | `player-debug-overlay` | components/media/VideoPlayer.tsx:1089 | 待验 |  |
| 媒体库 | `player-decode-error` | components/media/VideoPlayer.tsx:2457 | 待验 |  |
| 媒体库 | `player-frame-preview` | components/media/VideoPlayer.tsx:842 | 待验 |  |
| 媒体库 | `player-next` | components/media/VideoPlayer.tsx:2620 | 待验 |  |
| 媒体库 | `player-nobytes` | components/media/VideoPlayer.tsx:2435 | 待验 |  |
| 媒体库 | `player-prev` | components/media/VideoPlayer.tsx:2587 | 待验 |  |
| 媒体库 | `player-raw-fallback` | components/media/VideoPlayer.tsx:2393 | 待验 |  |
| 媒体库 | `player-recache` | components/media/VideoPlayer.tsx:2445 | 待验 |  |
| 媒体库 | `player-skip-band` | components/media/VideoPlayer.tsx:898 | 待验 |  |
| 媒体库 | `player-time-text` | components/media/VideoPlayer.tsx:405 | 待验 |  |
| 媒体库 | `player-timeline-hover` | components/media/VideoPlayer.tsx:820 | 待验 |  |
| 媒体库 | `player-timeline-mark` | components/media/VideoPlayer.tsx:920 | 待验 |  |
| 媒体库 | `series-actions` | components/media/SeriesDetail.tsx:1750 | 待验 |  |
| 媒体库 | `series-actions-row` | components/media/SeriesDetail.tsx:1747 | 待验 |  |
| 媒体库 | `series-album` | components/media/SeriesAlbum.tsx:39 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group` | components/media/SeriesAlbum.tsx:48 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group-count` | components/media/SeriesAlbum.tsx:59 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group-head` | components/media/SeriesAlbum.tsx:56 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-group-row` | components/media/SeriesAlbum.tsx:63 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-album-item` | components/media/SeriesAlbum.tsx:70 | NG | BUG-686 · N5 幽灵面：该文件零 import |
| 媒体库 | `series-back` | components/media/SeriesHero.tsx:77 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-bulk-export` | components/MediaLibraryPanel.tsx:2335 | 待验 |  |
| 媒体库 | `series-bulk-remove` | components/MediaLibraryPanel.tsx:2348 | 待验 |  |
| 媒体库 | `series-bulk-tag` | components/MediaLibraryPanel.tsx:2326 | 待验 |  |
| 媒体库 | `series-card` | components/media/SeriesCard.tsx:176 | 待验 |  |
| 媒体库 | `series-card-delete` | components/media/SeriesCard.tsx:259 | 待验 |  |
| 媒体库 | `series-card-root` | components/media/SeriesCard.tsx:127 | 待验 |  |
| 媒体库 | `series-card-select` | components/media/SeriesCard.tsx:146 | 待验 |  |
| 媒体库 | `series-confirm-delete-item` | components/MediaLibraryPanel.tsx:2729 | 待验 |  |
| 媒体库 | `series-confirm-delete-list` | components/MediaLibraryPanel.tsx:2723 | 待验 |  |
| 媒体库 | `series-confirm-keep-items` | components/MediaLibraryPanel.tsx:2740 | 待验 |  |
| 媒体库 | `series-content-kinds` | components/media/SeriesCard.tsx:240 | 待验 |  |
| 媒体库 | `series-cover` | components/media/SeriesDetail.tsx:1623 | 待验 |  |
| 媒体库 | `series-cover` | components/media/SeriesHero.tsx:155 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-cover-empty` | components/media/SeriesDetail.tsx:3585 | 待验 |  |
| 媒体库 | `series-cover-episode` | components/media/SeriesDetail.tsx:3549 | 待验 |  |
| 媒体库 | `series-cover-episodes` | components/media/SeriesDetail.tsx:3539 | 待验 |  |
| 媒体库 | `series-cover-layer-*` | components/media/SeriesDetail.tsx:3521 | 待验 |  |
| 媒体库 | `series-cover-layers` | components/media/SeriesDetail.tsx:3510 | 待验 |  |
| 媒体库 | `series-cover-loading` | components/media/SeriesDetail.tsx:3581 | 待验 |  |
| 媒体库 | `series-cover-option` | components/media/SeriesDetail.tsx:1264 | 待验 |  |
| 媒体库 | `series-cover-option-pending` | components/media/SeriesDetail.tsx:1282 | 待验 |  |
| 媒体库 | `series-cover-options` | components/media/SeriesDetail.tsx:1246 | 待验 |  |
| 媒体库 | `series-cover-pick` | components/media/SeriesDetail.tsx:1666 | 待验 |  |
| 媒体库 | `series-cover-picker` | components/media/SeriesDetail.tsx:3461 | 待验 |  |
| 媒体库 | `series-cover-reset` | components/media/SeriesDetail.tsx:3599 | 待验 |  |
| 媒体库 | `series-cover-target` | components/media/SeriesDetail.tsx:3473 | 待验 |  |
| 媒体库 | `series-cover-target-auto` | components/media/SeriesDetail.tsx:3502 | 待验 |  |
| 媒体库 | `series-cover-target-cover` | components/media/SeriesDetail.tsx:3477 | 待验 |  |
| 媒体库 | `series-cover-target-episode` | components/media/SeriesDetail.tsx:3490 | 待验 |  |
| 媒体库 | `series-create-dialog` | components/media/SeriesDialog.tsx:59 | NG | BUG-666 · N1 行为错：点遮罩即关，多步合并向导直接退出 |
| 媒体库 | `series-delete` | components/media/SeriesDetail.tsx:1810 | 待验 |  |
| 媒体库 | `series-delete` | components/media/SeriesHero.tsx:136 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-desc-edit` | components/media/SeriesDetail.tsx:1973 | 待验 |  |
| 媒体库 | `series-desc-edit` | components/media/SeriesHero.tsx:236 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-desc-input` | components/media/SeriesEditPanel.tsx:166 | 待验 |  |
| 媒体库 | `series-desc-label` | components/media/SeriesDetail.tsx:1930 | 待验 |  |
| 媒体库 | `series-desc-toggle` | components/media/SeriesDetail.tsx:1947 | 待验 |  |
| 媒体库 | `series-desc-toggle` | components/media/SeriesHero.tsx:225 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-description` | components/media/SeriesDetail.tsx:1960 | 待验 |  |
| 媒体库 | `series-description` | components/media/SeriesHero.tsx:215 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-edit` | components/media/SeriesDetail.tsx:1798 | 待验 |  |
| 媒体库 | `series-edit` | components/media/SeriesHero.tsx:88 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-edit-panel` | components/media/SeriesEditPanel.tsx:118 | 待验 |  |
| 媒体库 | `series-gap-bar` | components/media/SeriesDetail.tsx:2053 | 待验 |  |
| 媒体库 | `series-hero` | components/media/SeriesHero.tsx:69 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-hero-export` | components/media/SeriesHero.tsx:125 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-hero-tags` | components/media/SeriesDetail.tsx:1726 | 待验 |  |
| 媒体库 | `series-hero-tags` | components/media/SeriesHero.tsx:198 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-merge` | components/media/SeriesDetail.tsx:1772 | 待验 |  |
| 媒体库 | `series-merge` | components/media/SeriesHero.tsx:111 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-merge-confirm-warn` | components/media/SeriesDialog.tsx:471 | 待验 |  |
| 媒体库 | `series-merge-delete-list` | components/media/SeriesDialog.tsx:480 | 待验 |  |
| 媒体库 | `series-merge-keep-option` | components/media/SeriesDialog.tsx:417 | 待验 |  |
| 媒体库 | `series-merge-multi-back` | components/media/SeriesDialog.tsx:509 | 待验 |  |
| 媒体库 | `series-merge-multi-cancel` | components/media/SeriesDialog.tsx:497 | 待验 |  |
| 媒体库 | `series-merge-multi-confirm` | components/media/SeriesDialog.tsx:518 | 待验 |  |
| 媒体库 | `series-merge-multi-dialog` | components/media/SeriesDialog.tsx:390 | NG | BUG-666 · N1 行为错：点遮罩即关，多步合并向导直接退出 |
| 媒体库 | `series-merge-multi-next` | components/media/SeriesDialog.tsx:529 | 待验 |  |
| 媒体库 | `series-merge-target-badge` | components/media/SeriesDialog.tsx:439 | 待验 |  |
| 媒体库 | `series-merge-wall` | components/MediaLibraryPanel.tsx:2315 | 待验 |  |
| 媒体库 | `series-meta` | components/media/SeriesDetail.tsx:1686 | 待验 |  |
| 媒体库 | `series-meta` | components/media/SeriesHero.tsx:190 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-multi-exit` | components/media/SeriesDetail.tsx:1880 | 待验 |  |
| 媒体库 | `series-multi-play` | components/media/SeriesDetail.tsx:1894 | 待验 |  |
| 媒体库 | `series-normalize` | components/media/SeriesDetail.tsx:1761 | 待验 |  |
| 媒体库 | `series-normalize-apply` | components/media/SeriesDetail.tsx:3794 | 待验 |  |
| 媒体库 | `series-normalize-close` | components/media/SeriesDetail.tsx:3781 | 待验 |  |
| 媒体库 | `series-normalize-dialog` | components/media/SeriesDetail.tsx:3670 | 待验 |  |
| 媒体库 | `series-normalize-empty` | components/media/SeriesDetail.tsx:3694 | 待验 |  |
| 媒体库 | `series-normalize-error` | components/media/SeriesDetail.tsx:3687 | 待验 |  |
| 媒体库 | `series-normalize-loading` | components/media/SeriesDetail.tsx:3683 | 待验 |  |
| 媒体库 | `series-normalize-merged` | components/media/SeriesDetail.tsx:3701 | 待验 |  |
| 媒体库 | `series-normalize-merged-row` | components/media/SeriesDetail.tsx:3711 | 待验 |  |
| 媒体库 | `series-normalize-path-row` | components/media/SeriesDetail.tsx:3761 | 待验 |  |
| 媒体库 | `series-normalize-paths` | components/media/SeriesDetail.tsx:3751 | 待验 |  |
| 媒体库 | `series-normalize-plan` | components/media/SeriesDetail.tsx:3698 | 待验 |  |
| 媒体库 | `series-normalize-title-row` | components/media/SeriesDetail.tsx:3733 | 待验 |  |
| 媒体库 | `series-normalize-titles` | components/media/SeriesDetail.tsx:3723 | 待验 |  |
| 媒体库 | `series-overview` | components/media/SeriesDetail.tsx:1600 | 待验 |  |
| 媒体库 | `series-play-selected` | components/media/SeriesDetail.tsx:2143 | 待验 |  |
| 媒体库 | `series-recache-gap` | components/media/SeriesDetail.tsx:2088 | 待验 |  |
| 媒体库 | `series-recache-missing` | components/media/SeriesDetail.tsx:2075 | 待验 |  |
| 媒体库 | `series-save` | components/media/SeriesEditPanel.tsx:214 | 待验 |  |
| 媒体库 | `series-select-all` | components/media/SeriesDetail.tsx:2131 | 待验 |  |
| 媒体库 | `series-select-bar` | components/media/SeriesDetail.tsx:2117 | 待验 |  |
| 媒体库 | `series-select-count` | components/media/SeriesDetail.tsx:2121 | 待验 |  |
| 媒体库 | `series-selection-clear` | components/MediaLibraryPanel.tsx:2361 | 待验 |  |
| 媒体库 | `series-split` | components/media/SeriesDetail.tsx:1787 | 待验 |  |
| 媒体库 | `series-split-confirm` | components/media/SeriesDetail.tsx:3927 | 待验 |  |
| 媒体库 | `series-split-dialog` | components/media/SeriesDetail.tsx:3809 | 待验 |  |
| 媒体库 | `series-split-option` | components/media/SeriesDetail.tsx:3828 | 待验 |  |
| 媒体库 | `series-split-source` | components/media/SeriesDetail.tsx:3863 | 待验 |  |
| 媒体库 | `series-split-source-preview` | components/media/SeriesDetail.tsx:3886 | 待验 |  |
| 媒体库 | `series-split-title` | components/media/SeriesDetail.tsx:3906 | 待验 |  |
| 媒体库 | `series-tab-episodes` | components/media/SeriesDetail.tsx:1832 | 待验 |  |
| 媒体库 | `series-tab-intro` | components/media/SeriesDetail.tsx:1846 | 待验 |  |
| 媒体库 | `series-tag-edit` | components/media/SeriesHero.tsx:99 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-title` | components/media/SeriesDetail.tsx:1579 | 待验 |  |
| 媒体库 | `series-title` | components/media/SeriesHero.tsx:184 | NG | BUG-686 · N5 幽灵面：该文件零 import（grep 无引用），台账里的面永不渲染 |
| 媒体库 | `series-title-clean` | components/media/SeriesEditPanel.tsx:147 | 待验 |  |
| 媒体库 | `series-title-clean-empty` | components/media/SeriesEditPanel.tsx:152 | 待验 |  |
| 媒体库 | `series-title-input` | components/media/SeriesEditPanel.tsx:131 | 待验 |  |
| 媒体库 | `series-title-row` | components/media/SeriesDetail.tsx:1575 | 待验 |  |
| 媒体库 | `series-video-count` | components/media/SeriesCard.tsx:214 | 待验 |  |
| 媒体库 | `series-view-tabs` | components/media/SeriesDetail.tsx:1824 | 待验 |  |
| 媒体库 | `series-wall-scroll` | components/MediaLibraryPanel.tsx:2107 | 待验 |  |
| 媒体库 | `series-year-input` | components/media/SeriesEditPanel.tsx:190 | 待验 |  |
| 媒体库 | `tag-manager-search` | components/media/TagManagerDialog.tsx:336 | 待验 |  |
| 媒体库 | `tag-new-input` | components/media/TagManagerDialog.tsx:313 | 待验 |  |
| 媒体库 | `tag-new-submit` | components/media/TagManagerDialog.tsx:321 | 待验 |  |
| 媒体库 | `tag-option-*` | components/media/TagManagerDialog.tsx:117 | 待验 |  |
| 媒体库 | `tag-picked` | components/media/TagManagerDialog.tsx:71 | 待验 |  |
| 媒体库 | `tag-picked-*` | components/media/TagManagerDialog.tsx:78 | 待验 |  |
| 媒体库 | `tag-picker-create` | components/media/TagManagerDialog.tsx:135 | 待验 |  |
| 媒体库 | `tag-picker-input` | components/media/TagManagerDialog.tsx:99 | 待验 |  |
| 媒体库 | `tag-row-*` | components/media/TagManagerDialog.tsx:348 | 待验 |  |
| 媒体库 | `viewer-info` | components/MediaViewer.tsx:760 | 待验 |  |
| 媒体库 | `viewer-next` | components/MediaViewer.tsx:673 | 待验 |  |
| 媒体库 | `viewer-position` | components/MediaViewer.tsx:498 | 待验 |  |
| 媒体库 | `viewer-prev` | components/MediaViewer.tsx:581 | 待验 |  |
| 媒体库 | `viewer-side` | components/MediaViewer.tsx:695 | 待验 |  |
| 媒体库 | `viewer-side-tabs` | components/MediaViewer.tsx:700 | 待验 |  |
| 媒体库 | `viewer-side-toggle` | components/MediaViewer.tsx:518 | 待验 |  |
| 媒体库 | `viewer-tab-info` | components/MediaViewer.tsx:714 | 待验 |  |
| 媒体库 | `viewer-tab-list` | components/MediaViewer.tsx:729 | 待验 |  |
| 媒体库 | `viewer-text` | components/MediaViewer.tsx:812 | 待验 |  |
| 媒体库 | `viewer-title` | components/MediaViewer.tsx:491 | 待验 |  |
| 设置 | `${testPrefix}-*` | components/SettingsPanel.tsx:161 | 待验 |  |
| 设置 | `about-engine` | components/SettingsPanel.tsx:2308 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-build` | components/SettingsPanel.tsx:2333 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-build-mismatch` | components/SettingsPanel.tsx:2368 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-restart` | components/SettingsPanel.tsx:2348 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-restart-error` | components/SettingsPanel.tsx:2379 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-stale` | components/SettingsPanel.tsx:2360 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-engine-started` | components/SettingsPanel.tsx:2339 | NG | BUG-688 · N2 层级错：引擎是 service 型插件，状态与重启动作应在插件管理（BUG-578），且 nav 注释写「关于只留版本与日志」 |
| 设置 | `about-logs` | components/SettingsPanel.tsx:2398 | 待验 |  |
| 设置 | `about-logs-dir` | components/SettingsPanel.tsx:2415 | 待验 |  |
| 设置 | `about-logs-hint` | components/SettingsPanel.tsx:2422 | 待验 |  |
| 设置 | `about-logs-open` | components/SettingsPanel.tsx:2408 | 待验 |  |
| 设置 | `clear-cache-files` | components/SettingsPanel.tsx:1677 | 待验 |  |
| 设置 | `clear-cache-orphan-hint` | components/SettingsPanel.tsx:1661 | 待验 |  |
| 设置 | `clear-cache-usage` | components/SettingsPanel.tsx:1651 | 待验 |  |
| 设置 | `download-dir-apply` | components/SettingsPanel.tsx:1192 | 待验 |  |
| 设置 | `download-dir-apply-scope` | components/SettingsPanel.tsx:1199 | 待验 |  |
| 设置 | `download-dir-effective` | components/SettingsPanel.tsx:1205 | 待验 |  |
| 设置 | `download-dir-picker` | components/SettingsPanel.tsx:1168 | 待验 |  |
| 设置 | `ffmpeg-effective` | components/SettingsPanel.tsx:1856 | 待验 |  |
| 设置 | `ffmpeg-enabled` | components/SettingsPanel.tsx:1737 | 待验 |  |
| 设置 | `ffmpeg-hwaccel-device` | components/SettingsPanel.tsx:1775 | 待验 |  |
| 设置 | `ffmpeg-hwencode` | components/SettingsPanel.tsx:1792 | 待验 |  |
| 设置 | `ffmpeg-manual-fallback` | components/SettingsPanel.tsx:1819 | 待验 |  |
| 设置 | `ffmpeg-missing` | components/SettingsPanel.tsx:1830 | 待验 |  |
| 设置 | `ffmpeg-path` | components/SettingsPanel.tsx:1810 | 待验 |  |
| 设置 | `ffmpeg-proxy-max` | components/SettingsPanel.tsx:1852 | 待验 |  |
| 设置 | `ffmpeg-resolved` | components/SettingsPanel.tsx:1824 | 待验 |  |
| 设置 | `ffmpeg-settings` | components/SettingsPanel.tsx:1721 | 待验 |  |
| 设置 | `ffmpeg-settings-unavailable` | components/SettingsPanel.tsx:1861 | 待验 |  |
| 设置 | `lib-root-readonly` | components/SettingsPanel.tsx:1228 | 待验 |  |
| 设置 | `managed-root-add` | components/SettingsPanel.tsx:1357 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-new-picker` | components/SettingsPanel.tsx:1338 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-remove` | components/SettingsPanel.tsx:1328 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-row` | components/SettingsPanel.tsx:1285 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-set-primary` | components/SettingsPanel.tsx:1314 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots` | components/SettingsPanel.tsx:1262 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots-error` | components/SettingsPanel.tsx:1275 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `network-apply` | components/SettingsPanel.tsx:2000 | 待验 |  |
| 设置 | `plugins-binary-unavailable` | components/SettingsPanel.tsx:1707 | 待验 |  |
| 设置 | `settings-conn-error` | components/SettingsPanel.tsx:1381 | 待验 |  |
| 设置 | `settings-lib-hint` | components/SettingsPanel.tsx:1247 | 待验 |  |
| 设置 | `settings-lib-open` | components/SettingsPanel.tsx:1239 | 待验 |  |
| 设置 | `settings-reset-downloads` | components/SettingsPanel.tsx:1529 | 待验 |  |
| 设置 | `settings-reset-network` | components/SettingsPanel.tsx:2017 | 待验 |  |
| 设置 | `settings-tab-*` | components/SettingsPanel.tsx:1125 | 待验 |  |
| 设置 | `tg-link-state` | components/SettingsPanel.tsx:1619 | 待验 |  |
| 设置 | `tg-restarts` | components/SettingsPanel.tsx:1634 | 待验 |  |
| 设置 | `tg-toggle-error` | components/SettingsPanel.tsx:1610 | 待验 |  |
| 设置 | `tg-toggle-status` | components/SettingsPanel.tsx:1580 | 待验 |  |
| 设置 | `ytdlp-boundary` | components/SettingsPanel.tsx:1907 | 待验 |  |
| 设置 | `ytdlp-enabled` | components/SettingsPanel.tsx:1885 | 待验 |  |
| 设置 | `ytdlp-path` | components/SettingsPanel.tsx:1902 | 待验 |  |
| 设置 | `ytdlp-settings` | components/SettingsPanel.tsx:1872 | 待验 |  |
| 设置 | `ytdlp-settings-unavailable` | components/SettingsPanel.tsx:1913 | 待验 |  |
| TG 插件 | `album-cache-ingest` | components/TgPanel.tsx:5128 | 待验 |  |
| TG 插件 | `album-collapse` | components/TgPanel.tsx:4889 | 待验 |  |
| TG 插件 | `album-cover` | components/TgPanel.tsx:4930 | 待验 |  |
| TG 插件 | `album-cover-count` | components/TgPanel.tsx:4952 | 待验 |  |
| TG 插件 | `album-cover-single` | components/TgPanel.tsx:4968 | 待验 |  |
| TG 插件 | `album-done` | components/TgPanel.tsx:5150 | 待验 |  |
| TG 插件 | `album-grid` | components/TgPanel.tsx:5021 | 待验 |  |
| TG 插件 | `album-open` | components/TgPanel.tsx:5158 | 待验 |  |
| TG 插件 | `album-progress` | components/TgPanel.tsx:5094 | 待验 |  |
| TG 插件 | `album-queued` | components/TgPanel.tsx:5090 | 待验 |  |
| TG 插件 | `bubble-cache-ingest` | components/TgPanel.tsx:4244 | 待验 |  |
| TG 插件 | `bubble-item-bytes` | components/TgPanel.tsx:4161 | 待验 |  |
| TG 插件 | `bubble-open` | components/TgPanel.tsx:4203 | 待验 |  |
| TG 插件 | `bubble-open-system` | components/TgPanel.tsx:4192 | 待验 |  |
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
| TG 插件 | `channel-collapse-toggle` | components/TgPanel.tsx:3316 | 待验 |  |
| TG 插件 | `filter-collapse-toggle` | components/TgPanel.tsx:2882 | 待验 |  |
| TG 插件 | `ingest-summary-active` | components/CacheManagerDialog.tsx:998 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-done` | components/CacheManagerDialog.tsx:994 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-failed` | components/CacheManagerDialog.tsx:1002 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `monitor-collapse-toggle` | components/TgPanel.tsx:2380 | 待验 |  |
| TG 插件 | `tg-album-tile-*` | components/TgPanel.tsx:5038 | 待验 |  |
| TG 插件 | `tg-avatar` | components/TgAvatar.tsx:50 | 待验 |  |
| TG 插件 | `tg-cache-manager-entry` | components/TgCacheEntry.tsx:47 | 待验 |  |
| TG 插件 | `tg-channel-header` | components/TgPanel.tsx:3656 | 待验 |  |
| TG 插件 | `tg-channel-monitor-switch-slot` | components/TgPanel.tsx:3636 | 待验 |  |
| TG 插件 | `tg-filter-add` | components/TgPanel.tsx:3064 | 待验 |  |
| TG 插件 | `tg-filter-back` | components/TgFilterPanel.tsx:449 | 待验 |  |
| TG 插件 | `tg-filter-cache-cancel` | components/TgPanel.tsx:4741 | 待验 |  |
| TG 插件 | `tg-filter-cache-dialog` | components/TgPanel.tsx:4531 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup` | components/TgPanel.tsx:4676 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-new` | components/TgPanel.tsx:4700 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-use` | components/TgPanel.tsx:4691 | 待验 |  |
| TG 插件 | `tg-filter-cache-empty` | components/TgPanel.tsx:4587 | 待验 |  |
| TG 插件 | `tg-filter-cache-error` | components/TgPanel.tsx:4709 | 待验 |  |
| TG 插件 | `tg-filter-cache-memory` | components/TgPanel.tsx:4555 | 待验 |  |
| TG 插件 | `tg-filter-cache-meta` | components/TgPanel.tsx:4540 | 待验 |  |
| TG 插件 | `tg-filter-cache-name` | components/TgPanel.tsx:4575 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename` | components/TgPanel.tsx:4660 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-input` | components/TgPanel.tsx:4638 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-save` | components/TgPanel.tsx:4646 | 待验 |  |
| TG 插件 | `tg-filter-cache-series` | components/TgPanel.tsx:4609 | 待验 |  |
| TG 插件 | `tg-filter-cache-submit` | components/TgPanel.tsx:4750 | 待验 |  |
| TG 插件 | `tg-filter-cache-target` | components/TgPanel.tsx:4723 | 待验 |  |
| TG 插件 | `tg-filter-chip` | components/TgPanel.tsx:3157 | 待验 |  |
| TG 插件 | `tg-filter-dialog` | components/TgPanel.tsx:3018 | 待验 |  |
| TG 插件 | `tg-filter-done` | components/TgPanel.tsx:3255 | 待验 |  |
| TG 插件 | `tg-filter-done-badge` | components/TgPanel.tsx:3196 | 待验 |  |
| TG 插件 | `tg-filter-edit` | components/TgPanel.tsx:3240 | 待验 |  |
| TG 插件 | `tg-filter-edit-dialog` | components/TgPanel.tsx:2952 | 待验 |  |
| TG 插件 | `tg-filter-edit-hint` | components/TgPanel.tsx:2988 | 待验 |  |
| TG 插件 | `tg-filter-edit-keyword` | components/TgPanel.tsx:2984 | 待验 |  |
| TG 插件 | `tg-filter-edit-label` | components/TgPanel.tsx:2970 | 待验 |  |
| TG 插件 | `tg-filter-edit-save` | components/TgPanel.tsx:3007 | 待验 |  |
| TG 插件 | `tg-filter-fold-toggle` | components/TgPanel.tsx:3291 | 待验 |  |
| TG 插件 | `tg-filter-hit-detail` | components/TgFilterPanel.tsx:673 | 待验 |  |
| TG 插件 | `tg-filter-hits` | components/TgFilterPanel.tsx:469 | 待验 |  |
| TG 插件 | `tg-filter-hits-count` | components/TgPanel.tsx:3184 | 待验 |  |
| TG 插件 | `tg-filter-ingest` | components/TgFilterPanel.tsx:760 | 待验 |  |
| TG 插件 | `tg-filter-input` | components/TgPanel.tsx:3034 | 待验 |  |
| TG 插件 | `tg-filter-label-input` | components/TgPanel.tsx:3046 | 待验 |  |
| TG 插件 | `tg-filter-list` | components/TgPanel.tsx:3104 | 待验 |  |
| TG 插件 | `tg-filter-load-more` | components/TgFilterPanel.tsx:728 | 待验 |  |
| TG 插件 | `tg-filter-member` | components/TgFilterPanel.tsx:624 | 待验 |  |
| TG 插件 | `tg-filter-member-link` | components/TgFilterPanel.tsx:657 | 待验 |  |
| TG 插件 | `tg-filter-members` | components/TgFilterPanel.tsx:606 | 待验 |  |
| TG 插件 | `tg-filter-new` | components/TgPanel.tsx:2929 | 待验 |  |
| TG 插件 | `tg-filter-new-badge` | components/TgPanel.tsx:3171 | 待验 |  |
| TG 插件 | `tg-filter-notice` | components/TgFilterPanel.tsx:768 | 待验 |  |
| TG 插件 | `tg-filter-origin-link` | components/TgFilterPanel.tsx:592 | 待验 |  |
| TG 插件 | `tg-filter-panel` | components/TgFilterPanel.tsx:442 | 待验 |  |
| TG 插件 | `tg-filter-remove` | components/TgPanel.tsx:3273 | 待验 |  |
| TG 插件 | `tg-filter-row` | components/TgPanel.tsx:3124 | 待验 |  |
| TG 插件 | `tg-filter-row-actions` | components/TgPanel.tsx:3218 | 待验 |  |
| TG 插件 | `tg-filter-scope-hint` | components/TgPanel.tsx:3096 | 待验 |  |
| TG 插件 | `tg-filter-search` | components/TgPanel.tsx:3085 | 待验 |  |
| TG 插件 | `tg-filter-search-toggle` | components/TgPanel.tsx:2906 | 待验 |  |
| TG 插件 | `tg-filter-select-all` | components/TgFilterPanel.tsx:742 | 待验 |  |
| TG 插件 | `tg-filter-selected-count` | components/TgFilterPanel.tsx:751 | 待验 |  |
| TG 插件 | `tg-filter-submitted` | components/TgFilterPanel.tsx:571 | 待验 |  |
| TG 插件 | `tg-global-search` | components/TgGlobalSearch.tsx:52 | 待验 |  |
| TG 插件 | `tg-global-search-clear` | components/TgGlobalSearch.tsx:104 | 待验 |  |
| TG 插件 | `tg-global-search-input` | components/TgGlobalSearch.tsx:82 | 待验 |  |
| TG 插件 | `tg-global-search-searching` | components/TgGlobalSearch.tsx:88 | 待验 |  |
| TG 插件 | `tg-group-channel-open` | components/TgPanel.tsx:3613 | 待验 |  |
| TG 插件 | `tg-group-row` | components/TgPanel.tsx:3361 | 待验 |  |
| TG 插件 | `tg-group-search-clear` | components/TgPanel.tsx:3582 | 待验 |  |
| TG 插件 | `tg-group-search-scope` | components/TgPanel.tsx:3566 | 待验 |  |
| TG 插件 | `tg-hit-detail` | components/TgPanel.tsx:3520 | 待验 |  |
| TG 插件 | `tg-hit-row` | components/TgPanel.tsx:3485 | 待验 |  |
| TG 插件 | `tg-hit-unit-type` | components/TgPanel.tsx:3498 | 待验 |  |
| TG 插件 | `tg-link-embed` | components/TgPanel.tsx:4045 | 待验 |  |
| TG 插件 | `tg-link-open-app` | components/TgPanel.tsx:4072 | 待验 |  |
| TG 插件 | `tg-located-pin` | components/TgPanel.tsx:3793 | 待验 |  |
| TG 插件 | `tg-locating` | components/TgPanel.tsx:3770 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bar` | components/TgPanel.tsx:2638 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bounds` | components/TgPanel.tsx:2585 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-cancel` | components/TgPanel.tsx:2572 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-close` | components/TgPanel.tsx:2704 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-date` | components/TgPanel.tsx:2691 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-days` | components/TgPanel.tsx:2606 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-done` | components/TgPanel.tsx:2622 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-form` | components/TgPanel.tsx:2675 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-last` | components/TgPanel.tsx:2662 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-latest` | components/TgPanel.tsx:2630 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-open` | components/TgPanel.tsx:2464 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-progress` | components/TgPanel.tsx:2556 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reached` | components/TgPanel.tsx:2592 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reading` | components/TgPanel.tsx:2615 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-remaining` | components/TgPanel.tsx:2598 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-start` | components/TgPanel.tsx:2717 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-target` | components/TgPanel.tsx:2589 | 待验 |  |
| TG 插件 | `tg-monitor-list` | components/TgPanel.tsx:2415 | 待验 |  |
| TG 插件 | `tg-monitor-new-badge` | components/TgPanel.tsx:2450 | 待验 |  |
| TG 插件 | `tg-monitor-overlay` | components/TgPanel.tsx:3402 | 待验 |  |
| TG 插件 | `tg-monitor-row` | components/TgPanel.tsx:2435 | 待验 |  |
| TG 插件 | `tg-monitor-row-switch-slot` | components/TgPanel.tsx:2495 | 待验 |  |
| TG 插件 | `tg-onboard-bind` | domains/tg/TgOnboarding.tsx:183 | 待验 |  |
| TG 插件 | `tg-onboard-diag` | domains/tg/TgOnboarding.tsx:137 | 待验 |  |
| TG 插件 | `tg-onboard-diag-copy` | domains/tg/TgOnboarding.tsx:142 | 待验 |  |
| TG 插件 | `tg-onboard-enable` | domains/tg/TgOnboarding.tsx:167 | 待验 |  |
| TG 插件 | `tg-onboard-last-error` | domains/tg/TgOnboarding.tsx:154 | 待验 |  |
| TG 插件 | `tg-panel-broken` | components/TgPanel.tsx:2771 | 待验 |  |
| TG 插件 | `tg-panel-broken-title` | components/TgPanel.tsx:2773 | 待验 |  |
| TG 插件 | `tg-panel-root` | components/TgPanel.tsx:2739 | 待验 |  |
| TG 插件 | `tg-photo-preview` | components/TgPanel.tsx:5240 | 待验 |  |
| TG 插件 | `tg-retry` | components/TgPanel.tsx:2792 | 待验 |  |
| TG 插件 | `tg-retry-hint` | components/TgPanel.tsx:2798 | 待验 |  |
| TG 插件 | `tg-search-result-keyword` | components/TgPanel.tsx:3450 | 待验 |  |
| TG 插件 | `tg-search-result-title` | components/TgPanel.tsx:3443 | 待验 |  |
| TG 插件 | `tg-video-block` | components/TgPanel.tsx:5310 | 待验 |  |
| 下载 | `dl-batch-cancel` | domains/download/DownloadPanel.tsx:486 | 待验 |  |
| 下载 | `dl-batch-clear` | domains/download/DownloadPanel.tsx:452 | 待验 |  |
| 下载 | `dl-batch-retry` | domains/download/DownloadPanel.tsx:467 | 待验 |  |
| 下载 | `dl-batch-retryable` | domains/download/DownloadPanel.tsx:476 | 待验 |  |
| 下载 | `dl-empty` | domains/download/DownloadPanel.tsx:508 | 待验 |  |
| 下载 | `dl-error` | domains/download/DownloadPanel.tsx:406 | 待验 |  |
| 下载 | `dl-tg-unavailable` | domains/download/DownloadPanel.tsx:496 | 待验 |  |
| 下载 | `download-integrity` | domains/download/DownloadDetailSheet.tsx:135 | 待验 |  |
| 下载 | `download-item-stamp` | domains/download/DownloadItem.tsx:193 | 待验 |  |
| 下载 | `ingest-detail-sheet` | domains/download/IngestDetailSheet.tsx:322 | NG | BUG-666 · N1 行为错：点遮罩即关，勾选与批量选择丢失 |
| 下载 | `ingest-detail-sheet-close` | domains/download/IngestDetailSheet.tsx:347 | 待验 |  |
| 下载 | `ingest-group-bytes` | domains/download/IngestGroupRow.tsx:289 | 待验 |  |
| 下载 | `ingest-group-interrupted-reason` | domains/download/IngestGroupRow.tsx:311 | 待验 |  |
| 下载 | `ingest-group-origin` | domains/download/IngestGroupRow.tsx:212 | 待验 |  |
| 下载 | `ingest-group-origin-ext` | domains/download/IngestGroupRow.tsx:224 | 待验 |  |
| 下载 | `ingest-group-prioritized` | domains/download/IngestGroupRow.tsx:244 | 待验 |  |
| 下载 | `ingest-group-progress` | domains/download/IngestGroupRow.tsx:284 | 待验 |  |
| 下载 | `ingest-group-runs` | domains/download/IngestGroupRow.tsx:253 | 待验 |  |
| 下载 | `ingest-sheet-bulk-bar` | domains/download/IngestDetailSheet.tsx:830 | 待验 |  |
| 下载 | `ingest-sheet-col-date` | domains/download/IngestDetailSheet.tsx:512 | 待验 |  |
| 下载 | `ingest-sheet-col-kind` | domains/download/IngestDetailSheet.tsx:507 | 待验 |  |
| 下载 | `ingest-sheet-col-name` | domains/download/IngestDetailSheet.tsx:508 | 待验 |  |
| 下载 | `ingest-sheet-col-progress` | domains/download/IngestDetailSheet.tsx:513 | 待验 |  |
| 下载 | `ingest-sheet-col-size` | domains/download/IngestDetailSheet.tsx:509 | 待验 |  |
| 下载 | `ingest-sheet-col-state` | domains/download/IngestDetailSheet.tsx:516 | 待验 |  |
| 下载 | `ingest-sheet-count` | domains/download/IngestDetailSheet.tsx:357 | 待验 |  |
| 下载 | `ingest-sheet-download-selected` | domains/download/IngestDetailSheet.tsx:861 | 待验 |  |
| 下载 | `ingest-sheet-entries` | domains/download/IngestDetailSheet.tsx:518 | 待验 |  |
| 下载 | `ingest-sheet-entry` | domains/download/IngestDetailSheet.tsx:680 | 待验 |  |
| 下载 | `ingest-sheet-entry-counts` | domains/download/IngestDetailSheet.tsx:424 | 待验 |  |
| 下载 | `ingest-sheet-entry-date` | domains/download/IngestDetailSheet.tsx:749 | 待验 |  |
| 下载 | `ingest-sheet-entry-header` | domains/download/IngestDetailSheet.tsx:481 | 待验 |  |
| 下载 | `ingest-sheet-entry-kind` | domains/download/IngestDetailSheet.tsx:710 | 待验 |  |
| 下载 | `ingest-sheet-entry-progress` | domains/download/IngestDetailSheet.tsx:760 | 待验 |  |
| 下载 | `ingest-sheet-entry-size` | domains/download/IngestDetailSheet.tsx:733 | 待验 |  |
| 下载 | `ingest-sheet-entry-state` | domains/download/IngestDetailSheet.tsx:777 | 待验 |  |
| 下载 | `ingest-sheet-entry-title` | domains/download/IngestDetailSheet.tsx:724 | 待验 |  |
| 下载 | `ingest-sheet-eta` | domains/download/IngestDetailSheet.tsx:380 | 待验 |  |
| 下载 | `ingest-sheet-help` | domains/download/IngestDetailSheet.tsx:454 | 待验 |  |
| 下载 | `ingest-sheet-help-panel` | domains/download/IngestDetailSheet.tsx:461 | 待验 |  |
| 下载 | `ingest-sheet-history` | domains/download/IngestDetailSheet.tsx:794 | 待验 |  |
| 下载 | `ingest-sheet-history-item` | domains/download/IngestDetailSheet.tsx:799 | 待验 |  |
| 下载 | `ingest-sheet-select-all` | domains/download/IngestDetailSheet.tsx:492 | 待验 |  |
| 下载 | `ingest-sheet-speed` | domains/download/IngestDetailSheet.tsx:375 | 待验 |  |
| 外壳 | `boot-gate` | shell/BootGate.tsx:119 | 待验 |  |
| 外壳 | `boot-gate-error` | shell/BootGate.tsx:131 | 待验 |  |
| 外壳 | `boot-gate-error-detail` | shell/BootGate.tsx:137 | 待验 |  |
| 外壳 | `boot-gate-retry` | shell/BootGate.tsx:145 | 待验 |  |
| 外壳 | `boot-gate-starting` | shell/BootGate.tsx:124 | 待验 |  |
| 外壳 | `context-active` | shell/ContextBarStatus.tsx:47 | 待验 |  |
| 外壳 | `context-bar` | shell/ContextBar.tsx:289 | 待验 |  |
| 外壳 | `context-bar-header` | shell/MainLayout.tsx:397 | 待验 |  |
| 外壳 | `context-bar-sub` | shell/ContextBar.tsx:218 | 待验 |  |
| 外壳 | `context-speed` | shell/ContextBarStatus.tsx:31 | 待验 |  |
| 外壳 | `download-chevron` | shell/Sidebar.tsx:336 | 待验 |  |
| 外壳 | `engine-status-close` | shell/EngineStatusPopover.tsx:120 | 待验 |  |
| 外壳 | `engine-status-daemon` | shell/EngineStatusPopover.tsx:136 | 待验 |  |
| 外壳 | `engine-status-error` | shell/EngineStatusPopover.tsx:128 | 待验 |  |
| 外壳 | `engine-status-overlay` | shell/EngineStatusPopover.tsx:101 | 待验 |  |
| 外壳 | `engine-status-plugin` | shell/EngineStatusPopover.tsx:168 | 待验 |  |
| 外壳 | `engine-status-popover` | shell/EngineStatusPopover.tsx:108 | 待验 |  |
| 外壳 | `files-chevron` | shell/Sidebar.tsx:255 | 待验 |  |
| 外壳 | `files-global-search` | shell/FilesGlobalSearch.tsx:46 | 待验 |  |
| 外壳 | `files-global-search-clear` | shell/FilesGlobalSearch.tsx:77 | 待验 |  |
| 外壳 | `files-status-bar` | shell/LibraryReadout.tsx:34 | 待验 |  |
| 外壳 | `global-refresh` | shell/MainLayout.tsx:422 | 待验 |  |
| 外壳 | `global-toast` | shell/MainLayout.tsx:643 | 待验 |  |
| 外壳 | `global-toast-close` | shell/MainLayout.tsx:670 | 待验 |  |
| 外壳 | `global-toast-copy` | shell/MainLayout.tsx:658 | 待验 |  |
| 外壳 | `ingest-bucket-*` | shell/IngestPopover.tsx:170 | 待验 |  |
| 外壳 | `ingest-cancelled-note` | shell/IngestPopover.tsx:233 | 待验 |  |
| 外壳 | `ingest-popover` | shell/IngestPopover.tsx:123 | 待验 |  |
| 外壳 | `ingest-popover-close` | shell/IngestPopover.tsx:135 | 待验 |  |
| 外壳 | `ingest-popover-error` | shell/IngestPopover.tsx:145 | 待验 |  |
| 外壳 | `ingest-popover-open-download` | shell/IngestPopover.tsx:248 | 待验 |  |
| 外壳 | `ingest-popover-overlay` | shell/IngestPopover.tsx:117 | 待验 |  |
| 外壳 | `ingest-popover-row` | shell/IngestPopover.tsx:190 | 待验 |  |
| 外壳 | `ingest-popover-unavailable` | shell/IngestPopover.tsx:152 | 待验 |  |
| 外壳 | `media-dedupe` | shell/ContextBarFilesActions.tsx:66 | 待验 |  |
| 外壳 | `media-export-preview` | shell/ContextBarFilesActions.tsx:48 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `media-new-series` | shell/ContextBarSeriesActions.tsx:29 | 待验 |  |
| 外壳 | `media-search-input` | shell/FilesGlobalSearch.tsx:69 | 待验 |  |
| 外壳 | `media-tag-manage` | shell/ContextBarFilesActions.tsx:56 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `nav-child-*` | shell/Sidebar.tsx:291 | 待验 |  |
| 外壳 | `nav-child-cat-video` | shell/Sidebar.tsx:275 | 待验 |  |
| 外壳 | `nav-child-dl-*` | shell/Sidebar.tsx:350 | 待验 |  |
| 外壳 | `nav-download` | shell/Sidebar.tsx:314 | 待验 |  |
| 外壳 | `nav-download-row` | shell/Sidebar.tsx:320 | 待验 |  |
| 外壳 | `nav-files` | shell/Sidebar.tsx:233 | 待验 |  |
| 外壳 | `nav-files-row` | shell/Sidebar.tsx:239 | 待验 |  |
| 外壳 | `nav-series` | shell/Sidebar.tsx:389 | 待验 |  |
| 外壳 | `nav-settings` | shell/Sidebar.tsx:434 | 待验 |  |
| 外壳 | `nav-share` | shell/Sidebar.tsx:418 | 待验 |  |
| 外壳 | `nav-tg` | shell/Sidebar.tsx:405 | 待验 |  |
| 外壳 | `page-primary-action` | shell/ContextBarFilesActions.tsx:40 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `page-secondary-info` | shell/LibraryReadout.tsx:37 | 待验 |  |
| 外壳 | `page-title` | shell/ContextBar.tsx:203 | 待验 |  |
| 外壳 | `series-back` | shell/ContextBar.tsx:193 | 待验 |  |
| 外壳 | `statusbar` | shell/MainLayout.tsx:516 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-conn` | shell/MainLayout.tsx:586 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-debug` | shell/StatusBarDebug.tsx:80 | 待验 |  |
| 外壳 | `statusbar-debug-close` | shell/StatusBarDebug.tsx:94 | 待验 |  |
| 外壳 | `statusbar-debug-refresh` | shell/StatusBarDebug.tsx:134 | 待验 |  |
| 外壳 | `tg-monitor-menu` | shell/ContextBar.tsx:52 | 待验 |  |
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

## 计数

| 模块 | 入口数 | NG | OK | 待验 |
| --- | --- | --- | --- | --- |
| 媒体库 | 373 | 61 | 0 | 312 |
| 设置 | 55 | 14 | 0 | 41 |
| TG 插件 | 165 | 38 | 0 | 127 |
| 下载 | 44 | 1 | 0 | 43 |
| 外壳 | 60 | 5 | 0 | 55 |
| 其它 | 49 | 5 | 0 | 44 |
| **合计** | **746** | **124** | **0** | **622** |

## 同一文件内重复的 testid

台账按 `(文件, testid)` 去重，所以「同一个身份两个元素」在台账里看不见。
两个都渲染时，`document.querySelector` 只命中第一个 —— 第二个面永远没被验过。
裁定见 BUG-687（主/备源 7 个）、BUG-691（其余 11 处）。

| 文件 | testid | 行 |
| --- | --- | --- |
| components/CacheManagerDialog.tsx | `cache-task-reason` | 434, 446 |
| components/media/Deck.tsx | `episode-deck-open` | 228, 297 |
| components/media/EpisodePhotoGrid.tsx | `episode-photo-grid` | 29, 38 |
| components/media/SeriesDetail.tsx | `episode-source-fingerprint` | 3106, 3231 |
| components/media/SeriesDetail.tsx | `episode-source-quality` | 3115, 3239 |
| components/media/SeriesDetail.tsx | `episode-source-origin` | 3125, 3249 |
| components/media/SeriesDetail.tsx | `episode-source-path` | 3159, 3284 |
| components/media/SeriesDetail.tsx | `episode-source-origin-detail` | 3165, 3288 |
| components/media/SeriesDetail.tsx | `episode-source-jump-tg` | 3186, 3326 |
| components/media/SeriesDetail.tsx | `episode-source-view-tg` | 3198, 3338 |
| components/media/SeriesHero.tsx | `series-desc-edit` | 236, 248 |
| components/media/VideoPlayer.tsx | `player-decode-error` | 2457, 2469, 2490 |
| components/MediaLibraryPanel.tsx | `media-backend-retry` | 1958, 2028 |
| components/TgPanel.tsx | `bubble-open-system` | 4192, 4213 |
| components/TgPanel.tsx | `album-cover-count` | 4952, 4987 |
| domains/download/IngestDetailSheet.tsx | `ingest-sheet-entry-kind` | 710, 717 |
| domains/download/IngestGroupRow.tsx | `ingest-group-bytes` | 289, 295 |
| shell/Sidebar.tsx | `nav-files` | 233, 243 |
| shell/Sidebar.tsx | `nav-download` | 314, 324 |

合计 **19** 处。
