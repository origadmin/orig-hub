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
| 媒体库 | `collection-player` | components/media/CollectionPlayer.tsx:60 | 待验 |  |
| 媒体库 | `collection-player-close` | components/media/CollectionPlayer.tsx:89 | 待验 |  |
| 媒体库 | `collection-player-empty` | components/media/CollectionPlayer.tsx:103 | 待验 |  |
| 媒体库 | `collection-player-error` | components/media/CollectionPlayer.tsx:95 | 待验 |  |
| 媒体库 | `collection-player-loading` | components/media/CollectionPlayer.tsx:99 | 待验 |  |
| 媒体库 | `collection-player-loop` | components/media/CollectionPlayer.tsx:84 | 待验 |  |
| 媒体库 | `collection-player-seg-*` | components/media/CollectionPlayer.tsx:151 | 待验 |  |
| 媒体库 | `collection-player-segments` | components/media/CollectionPlayer.tsx:139 | 待验 |  |
| 媒体库 | `collection-player-video` | components/media/CollectionPlayer.tsx:117 | 待验 |  |
| 媒体库 | `confirm-grouped-warn` | components/MediaLibraryPanel.tsx:2911 | 待验 |  |
| 媒体库 | `debug-active-job-*` | components/media/VideoPlayer.tsx:1475 | 待验 |  |
| 媒体库 | `debug-active-jobs` | components/media/VideoPlayer.tsx:1466 | 待验 |  |
| 媒体库 | `dir-manage-add` | components/media/ManagedRootsDialog.tsx:191 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-done` | components/media/ManagedRootsDialog.tsx:208 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-new-picker` | components/media/ManagedRootsDialog.tsx:172 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-open-import` | components/media/ManagedRootsDialog.tsx:218 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-remove` | components/media/ManagedRootsDialog.tsx:162 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-root-row` | components/media/ManagedRootsDialog.tsx:123 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `dir-manage-set-primary` | components/media/ManagedRootsDialog.tsx:150 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `episode-action-secondary` | components/media/SeriesDetail.tsx:4013 | 待验 |  |
| 媒体库 | `episode-deck-count` | components/media/Deck.tsx:288 | 待验 |  |
| 媒体库 | `episode-deck-flat-tile` | components/media/Deck.tsx:185 | 待验 |  |
| 媒体库 | `episode-deck-open` | components/media/Deck.tsx:231 | 待验 |  |
| 媒体库 | `episode-desc-input` | components/media/EpisodeEditPanel.tsx:583 | 待验 |  |
| 媒体库 | `episode-desc-toggle` | components/media/SeriesDetail.tsx:4180 | 待验 |  |
| 媒体库 | `episode-desc-zone` | components/media/SeriesDetail.tsx:4159 | 待验 |  |
| 媒体库 | `episode-detach-cancel` | components/media/SeriesDetail.tsx:5585 | 待验 |  |
| 媒体库 | `episode-detach-confirm` | components/media/SeriesDetail.tsx:5594 | 待验 |  |
| 媒体库 | `episode-detach-delete-local` | components/media/SeriesDetail.tsx:5569 | 待验 |  |
| 媒体库 | `episode-detach-dialog` | components/media/SeriesDetail.tsx:5555 | 待验 |  |
| 媒体库 | `episode-detach-hint` | components/media/SeriesDetail.tsx:5557 | 待验 |  |
| 媒体库 | `episode-detach-local-row` | components/media/SeriesDetail.tsx:5562 | 待验 |  |
| 媒体库 | `episode-detach-local-warning` | components/media/SeriesDetail.tsx:5575 | 待验 |  |
| 媒体库 | `episode-edit` | components/media/SeriesDetail.tsx:3769 | 待验 |  |
| 媒体库 | `episode-edit-images` | components/media/EpisodeEditPanel.tsx:524 | 待验 |  |
| 媒体库 | `episode-edit-images-empty` | components/media/EpisodeEditPanel.tsx:518 | 待验 |  |
| 媒体库 | `episode-edit-panel` | components/media/EpisodeEditPanel.tsx:363 | 待验 |  |
| 媒体库 | `episode-end-input` | components/media/EpisodeEditPanel.tsx:440 | 待验 |  |
| 媒体库 | `episode-extra-bucket` | components/media/SeriesDetail.tsx:3637 | 待验 |  |
| 媒体库 | `episode-extra-row` | components/media/SeriesDetail.tsx:3647 | 待验 |  |
| 媒体库 | `episode-focus-desc` | components/media/SeriesDetail.tsx:4201 | 待验 |  |
| 媒体库 | `episode-focus-desc-label` | components/media/SeriesDetail.tsx:4164 | 待验 |  |
| 媒体库 | `episode-focus-source` | components/media/SeriesDetail.tsx:3752 | 待验 |  |
| 媒体库 | `episode-focus-title` | components/media/SeriesDetail.tsx:3723 | 待验 |  |
| 媒体库 | `episode-focus-top` | components/media/SeriesDetail.tsx:3844 | 待验 |  |
| 媒体库 | `episode-goto-item` | components/media/SeriesDetail.tsx:4047 | 待验 |  |
| 媒体库 | `episode-image-detach` | components/media/EpisodeEditPanel.tsx:550 | 待验 |  |
| 媒体库 | `episode-image-option` | components/media/EpisodeImagePickerDialog.tsx:123 | 待验 |  |
| 媒体库 | `episode-image-picker-confirm` | components/media/EpisodeImagePickerDialog.tsx:88 | 待验 |  |
| 媒体库 | `episode-image-picker-grid` | components/media/EpisodeImagePickerDialog.tsx:103 | 待验 |  |
| 媒体库 | `episode-image-picker-more` | components/media/EpisodeImagePickerDialog.tsx:146 | 待验 |  |
| 媒体库 | `episode-images-manage` | components/media/EpisodeEditPanel.tsx:565 | 待验 |  |
| 媒体库 | `episode-list-fix-*` | components/media/EpisodeList.tsx:315 | 待验 |  |
| 媒体库 | `episode-list-header` | components/media/EpisodeList.tsx:164 | 待验 |  |
| 媒体库 | `episode-list-item-*` | components/media/EpisodeList.tsx:226 | 待验 |  |
| 媒体库 | `episode-list-play-state-*` | components/media/episodePlayState.tsx:390 | 待验 |  |
| 媒体库 | `episode-move-down` | components/media/SeriesDetail.tsx:4099 | 待验 |  |
| 媒体库 | `episode-move-up` | components/media/SeriesDetail.tsx:4073 | 待验 |  |
| 媒体库 | `episode-no-input` | components/media/EpisodeEditPanel.tsx:429 | 待验 |  |
| 媒体库 | `episode-nobytes` | components/media/SeriesDetail.tsx:3543 | 待验 |  |
| 媒体库 | `episode-nobytes-cache` | components/media/SeriesDetail.tsx:3581 | 待验 |  |
| 媒体库 | `episode-pick` | components/media/SeriesDetail.tsx:3296 | 待验 |  |
| 媒体库 | `episode-picker` | components/media/SeriesDetail.tsx:3254 | 待验 |  |
| 媒体库 | `episode-play-band-*` | components/media/SkipSegmentEditor.tsx:252 | 待验 |  |
| 媒体库 | `episode-play-empty-warning` | components/media/SkipSegmentEditor.tsx:317 | 待验 |  |
| 媒体库 | `episode-play-state` | components/media/episodePlayState.tsx:382 | 待验 |  |
| 媒体库 | `episode-poster-clear` | components/media/SeriesDetail.tsx:3962 | 待验 |  |
| 媒体库 | `episode-poster-pick` | components/media/SeriesDetail.tsx:3940 | 待验 |  |
| 媒体库 | `episode-prefer-download` | components/media/SeriesDetail.tsx:3590 | 待验 |  |
| 媒体库 | `episode-preview-frame` | components/media/SeriesDetail.tsx:3880 | 待验 |  |
| 媒体库 | `episode-preview-poster` | components/media/SeriesDetail.tsx:3890 | 待验 |  |
| 媒体库 | `episode-preview-probe` | components/media/SeriesDetail.tsx:3908 | 待验 |  |
| 媒体库 | `episode-primary-zone` | components/media/SeriesDetail.tsx:3985 | 待验 |  |
| 媒体库 | `episode-recache` | components/media/SeriesDetail.tsx:4123 | 待验 |  |
| 媒体库 | `episode-remove` | components/media/SeriesDetail.tsx:4141 | 待验 |  |
| 媒体库 | `episode-row-duration` | components/media/SeriesDetail.tsx:3622 | 待验 |  |
| 媒体库 | `episode-row-play` | components/media/SeriesDetail.tsx:3431 | 待验 |  |
| 媒体库 | `episode-row-transcode` | components/media/SeriesDetail.tsx:3471 | 待验 |  |
| 媒体库 | `episode-save` | components/media/EpisodeEditPanel.tsx:664 | 待验 |  |
| 媒体库 | `episode-season-input` | components/media/EpisodeEditPanel.tsx:419 | 待验 |  |
| 媒体库 | `episode-secondary-zone` | components/media/SeriesDetail.tsx:4235 | 待验 |  |
| 媒体库 | `episode-select-check` | components/media/SeriesDetail.tsx:3354 | 待验 |  |
| 媒体库 | `episode-skip-add` | components/media/SkipSegmentEditor.tsx:331 | 待验 |  |
| 媒体库 | `episode-skip-end-*` | components/media/SkipSegmentEditor.tsx:179 | 待验 |  |
| 媒体库 | `episode-skip-end-clock-*` | components/media/SkipSegmentEditor.tsx:183 | 待验 |  |
| 媒体库 | `episode-skip-handle-${edge}-*` | components/media/SkipSegmentEditor.tsx:278 | 待验 |  |
| 媒体库 | `episode-skip-no-duration` | components/media/SkipSegmentEditor.tsx:310 | 待验 |  |
| 媒体库 | `episode-skip-preview` | components/media/EpisodeEditPanel.tsx:633 | 待验 |  |
| 媒体库 | `episode-skip-remove-*` | components/media/SkipSegmentEditor.tsx:198 | 待验 |  |
| 媒体库 | `episode-skip-source-*` | components/media/EpisodeEditPanel.tsx:605 | 待验 |  |
| 媒体库 | `episode-skip-sources` | components/media/EpisodeEditPanel.tsx:598 | 待验 |  |
| 媒体库 | `episode-skip-start-*` | components/media/SkipSegmentEditor.tsx:158 | 待验 |  |
| 媒体库 | `episode-skip-start-clock-*` | components/media/SkipSegmentEditor.tsx:162 | 待验 |  |
| 媒体库 | `episode-skip-track` | components/media/SkipSegmentEditor.tsx:212 | 待验 |  |
| 媒体库 | `episode-skip-track-duration` | components/media/SkipSegmentEditor.tsx:306 | 待验 |  |
| 媒体库 | `episode-slot-chip-*` | components/media/EpisodeEditPanel.tsx:488 | 待验 |  |
| 媒体库 | `episode-slot-merge-hint` | components/media/EpisodeEditPanel.tsx:453 | 待验 |  |
| 媒体库 | `episode-slots` | components/media/EpisodeEditPanel.tsx:475 | 待验 |  |
| 媒体库 | `episode-slots-toggle` | components/media/EpisodeEditPanel.tsx:470 | 待验 |  |
| 媒体库 | `episode-source-alt-actions` | components/media/SeriesDetail.tsx:4650 | 待验 |  |
| 媒体库 | `episode-source-attach` | components/media/SeriesDetail.tsx:4295 | 待验 |  |
| 媒体库 | `episode-source-attach-empty` | components/media/SeriesDetail.tsx:4725 | 待验 |  |
| 媒体库 | `episode-source-attach-list` | components/media/SeriesDetail.tsx:4719 | 待验 |  |
| 媒体库 | `episode-source-attach-pick` | components/media/SeriesDetail.tsx:4740 | 待验 |  |
| 媒体库 | `episode-source-browse-option` | components/media/SeriesDetail.tsx:5102 | 待验 |  |
| 媒体库 | `episode-source-browse-picker` | components/media/SeriesDetail.tsx:5081 | 待验 |  |
| 媒体库 | `episode-source-count` | components/media/SeriesDetail.tsx:4284 | 待验 |  |
| 媒体库 | `episode-source-detach` | components/media/SeriesDetail.tsx:4675 | 待验 |  |
| 媒体库 | `episode-source-group` | components/media/SeriesDetail.tsx:4494 | 待验 |  |
| 媒体库 | `episode-source-group-head` | components/media/SeriesDetail.tsx:4616 | OK | BUG-1183/R5′ · `verify_bug1183_card_body_toggle.cjs --teeth` 29/29：按 `hash:<contentHash>` 分组、逐组独立开合，拨动一组不改另一组 |
| 媒体库 | `episode-source-mark-dirty` | — | 退役 | BUG-1254/WM4：写死标脏按钮由功能标记入口替代 |
| 媒体库 | `episode-source-mark-dirty-alt` | — | 退役 | 同上 |
| 媒体库 | `episode-source-function-marks` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1254/WM4；BUG-1272/WM9 与标签隔离；BUG-1274/WM10 恢复自定义标记（独立 `media_mark`）；`verify_bug1274_marks_custom.cjs` |
| 媒体库 | `episode-source-alt-function-marks` | components/media/SourceFunctionMarks.tsx | 待验 | 同上，主备同口径 |
| 媒体库 | `episode-source-verdict-original` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1254：标原厂(1) |
| 媒体库 | `episode-source-verdict-dirty` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1254：标第三方脏(2) |
| 媒体库 | `episode-source-verdict-clear` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1254：清除(0) |
| 媒体库 | `episode-source-mark-float` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1254；BUG-1272/WM9 非模态就地浮层；BUG-1274/WM10 三段（判定/输入/列表） |
| 媒体库 | `episode-source-mark-input` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM10：输入即建，`verify_bug1274_marks_custom.cjs` |
| 媒体库 | `episode-source-mark-submit` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM10：与回车同语义 |
| 媒体库 | `episode-source-mark-list` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM10：标记项全集，多选 |
| 媒体库 | `episode-source-mark-picked-count` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM11：只报数量 |
| 媒体库 | `episode-source-mark-item-<id>` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM10：`aria-pressed` 表达已挂 |
| 媒体库 | `episode-source-mark-row-<id>` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM11：勾选 + 删除同行 |
| 媒体库 | `episode-source-mark-del-<id>` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM11：删除标记项 |
| 媒体库 | `episode-source-mark-del-confirm-<id>` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM11：二次确认 |
| 媒体库 | `episode-source-mark-input-error` | components/media/SourceFunctionMarks.tsx | 待验 | BUG-1274/WM11：误输入内联提示 |
| 媒体库 | `episode-source-mark-picked-inline` | — | 退役 | BUG-1279/WM14：用户裁定 1:1 替换，旁路摘要撤销 |
| 媒体库 | `episode-source-alt-mark-picked-inline` | — | 退役 | BUG-1279/WM14：主备同口径退役 |
| 媒体库 | `episode-source-verdict` | components/media/FunctionMarkBadge.tsx | 待验 | BUG-1085 徽标位；BUG-1279/WM14 有自定义标记时原位 1:1 显示标记名，无标记回落 verdict |
| 媒体库 | `episode-source-verdict-alt` | components/media/FunctionMarkBadge.tsx | 待验 | BUG-1279/WM14：备用源同一徽标位 1:1 替换 |
| 媒体库 | `episode-source-tags-apply` | — | 退役 | BUG-1272/WM9；BUG-1274/WM10 改用独立 `media_mark`；标签编辑归 `ItemEditDialog` / `SeriesEditPanel` |
| 媒体库 | `episode-source-group-items` | components/media/SeriesDetail.tsx:4566 | 待验 |  |
| 媒体库 | `episode-source-group-quick` | components/media/SeriesDetail.tsx:4518 | 待验 |  |
| 媒体库 | `episode-source-group-quick-jump-tg` | components/media/SeriesDetail.tsx:4543 | 待验 |  |
| 媒体库 | `episode-source-group-quick-source` | components/media/SeriesDetail.tsx:4528 | 待验 |  |
| 媒体库 | `episode-source-group-quick-view` | components/media/SeriesDetail.tsx:4555 | 待验 |  |
| 媒体库 | `episode-source-group-toggle` | components/media/SeriesDetail.tsx:4505 | OK | BUG-1110 · BUG-1110 复报：来源组必须有自己的组级开关；组开则组内全部来源一次展开，组内无二次展开。 |
| 媒体库 | `episode-source-info` | components/media/SeriesDetail.tsx:4276 | 待验 |  |
| 媒体库 | `episode-source-move` | components/media/SeriesDetail.tsx:4667 | 待验 |  |
| 媒体库 | `episode-source-option` | components/media/SeriesDetail.tsx:5054 | 待验 |  |
| 媒体库 | `episode-source-picker` | components/media/SeriesDetail.tsx:5032 | 待验 |  |
| 媒体库 | `episode-source-picker-subject` | components/media/SeriesDetail.tsx:5043 | 待验 |  |
| 媒体库 | `episode-source-preview` | components/media/SeriesDetail.tsx:4380 | 待验 |  |
| 媒体库 | `episode-source-preview-alt` | components/media/SeriesDetail.tsx:4620 | 待验 |  |
| 媒体库 | `episode-source-primary-actions` | components/media/SeriesDetail.tsx:4427 | 待验 |  |
| 媒体库 | `episode-source-primary-info` | components/media/SeriesDetail.tsx:4321 | 待验 |  |
| 媒体库 | `episode-source-primary-row` | components/media/SeriesDetail.tsx:4314 | 待验 |  |
| 媒体库 | `episode-source-recommend` | components/media/SeriesDetail.tsx:4351 | 待验 | 2026-11-25 D1=C 已删除，保留分母仅为历史追溯 |
| 媒体库 | `episode-source-recommend-flag` | components/media/SeriesDetail.tsx:4600 | 待验 | 2026-11-25 D1=C 已删除，保留分母仅为历史追溯 |
| 媒体库 | `episode-source-relation` | components/media/SeriesDetail.tsx（已移除） | OK | 2026-11-26 BUG-1187/R8 删除关系标题，卡片间零插入；verify_bug1187 反向证伪判红；保留分母仅为历史追溯 |
| 媒体库 | `episode-source-switch` | components/media/SeriesDetail.tsx:4656 | 待验 |  |
| 媒体库 | `episode-source-toggle` | components/media/SeriesDetail.tsx:4395 | 待验 |  |
| 媒体库 | `episode-sources-expand-all` | components/media/SeriesDetail.tsx 区块标题行 | OK | BUG-1110 单一开关全开全关；BUG-1187 上移至标题行（与来源数/挂载并列），不再插在卡片之间，verify_bug1187 R4/R6 |
| 媒体库 | `episode-title-input` | components/media/EpisodeEditPanel.tsx:381 | 待验 |  |
| 媒体库 | `episode-transcode-attempts` | components/media/SeriesDetail.tsx:3794 | 待验 |  |
| 媒体库 | `episode-transcode-banner` | components/media/SeriesDetail.tsx:3784 | 待验 |  |
| 媒体库 | `episode-transcode-dialog` | components/media/SeriesDetail.tsx:5613 | 待验 |  |
| 媒体库 | `episode-transcode-exhausted` | components/media/SeriesDetail.tsx:3816 | 待验 |  |
| 媒体库 | `episode-transcode-failed` | components/media/SeriesDetail.tsx:3787 | 待验 |  |
| 媒体库 | `episode-transcode-reason` | components/media/SeriesDetail.tsx:3807 | 待验 |  |
| 媒体库 | `episode-transcode-rebuild` | components/media/SeriesDetail.tsx:5686 | 待验 |  |
| 媒体库 | `episode-transcode-reset` | components/media/SeriesDetail.tsx:3837 | 待验 |  |
| 媒体库 | `episode-transcode-retry-at` | components/media/SeriesDetail.tsx:3820 | 待验 |  |
| 媒体库 | `episode-transcode-run` | components/media/SeriesDetail.tsx:5661 | 待验 |  |
| 媒体库 | `episode-video-info` | components/media/SeriesDetail.tsx:5620 | 待验 |  |
| 媒体库 | `episode-video-info-*` | components/media/SeriesDetail.tsx:5630 | 待验 |  |
| 媒体库 | `episode-video-info-handling` | components/media/SeriesDetail.tsx:5648 | 待验 |  |
| 媒体库 | `episode-view-image` | components/media/SeriesDetail.tsx:4030 | 待验 |  |
| 媒体库 | `export-action` | components/media/ExportPreviewDialog.tsx:290 | 待验 |  |
| 媒体库 | `export-preview-dialog` | components/media/ExportPreviewDialog.tsx:153 | NG | BUG-666 · N1 行为错：点遮罩即关，导出参数丢失 |
| 媒体库 | `export-preview-result` | components/media/ExportPreviewDialog.tsx:225 | 待验 |  |
| 媒体库 | `export-preview-run` | components/media/ExportPreviewDialog.tsx:173 | 待验 |  |
| 媒体库 | `export-ready-*` | components/media/ExportPreviewDialog.tsx:247 | 待验 |  |
| 媒体库 | `export-result-success` | components/media/ExportPreviewDialog.tsx:201 | 待验 |  |
| 媒体库 | `export-run` | components/media/ExportPreviewDialog.tsx:306 | 待验 |  |
| 媒体库 | `file-list` | components/media/FileListView.tsx:193 | 待验 |  |
| 媒体库 | `file-list-check-*` | components/media/FileListView.tsx:128 | OK | verify_bug1389_files_managed_content.cjs L2e（RowCheckbox 共享实现） |
| 媒体库 | `file-list-empty` | components/MediaLibraryPanel.tsx:2615 | 待验 |  |
| 媒体库 | `file-list-header` | components/media/FileListView.tsx:201 | OK | verify_bug1389_files_managed_content.cjs L2g（列头与行对齐 ≤1px） |
| 媒体库 | `file-list-row` | components/media/FileListView.tsx:102 | OK | verify_bug1389_files_managed_content.cjs L2e/L2f（零行内按钮/36px 行高） |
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
| 媒体库 | `item-delete` | components/media/MediaCard.tsx:617 | 待验 |  |
| 媒体库 | `item-detail-delete` | components/media/ItemDetailDialog.tsx:212 | OK | verify_bug1389_files_managed_content.cjs L2q（共享 Button danger） |
| 媒体库 | `item-detail-dialog` | components/media/ItemDetailDialog.tsx:102 | OK | verify_bug1389_files_managed_content.cjs L2p/L2s（DialogShell 禁点外关闭 + Esc） |
| 媒体库 | `item-detail-fact-icon` | components/media/ItemDetailDialog.tsx:120 | OK | verify_bug1389_files_managed_content.cjs L2o（lucide 图标） |
| 媒体库 | `item-detail-open-reason` | components/media/ItemDetailDialog.tsx:185 | OK | verify_bug1389_files_managed_content.cjs L2u（0 字节直出原因） |
| 媒体库 | `item-detail-overlay` | components/media/ItemDetailDialog.tsx:98 | OK | verify_bug1389_files_managed_content.cjs L2o（DialogShell 壳） |
| 媒体库 | `items-files-delete` | components/MediaLibraryPanel.tsx:2813 | OK | verify_bug1389_files_managed_content.cjs L2k/L2m（danger 变体，计数=将删集） |
| 媒体库 | `media-confirm-overlay` | components/MediaLibraryPanel.tsx:3192 | OK | verify_bug1389_files_managed_content.cjs L2r（DialogShell 遮罩） |
| 媒体库 | `media-confirm-dialog` | components/MediaLibraryPanel.tsx:3198 | OK | verify_bug1389_files_managed_content.cjs L2r（role=dialog + D7） |
| 媒体库 | `confirm-delete-file-list` | components/MediaLibraryPanel.tsx:3233 | OK | verify_bug1389_files_managed_content.cjs S2n（批量删文件列清单） |
| 媒体库 | `confirm-delete-file-item` | components/MediaLibraryPanel.tsx:3241 | OK | verify_bug1389_files_managed_content.cjs S2n（清单行只读） |
| 媒体库 | `item-detail-name` | components/media/ItemDetailDialog.tsx:108 | 待验 |  |
| 媒体库 | `item-detail-open` | components/media/ItemDetailDialog.tsx:195 | OK | verify_bug1389_files_managed_content.cjs L2p/L2u（D7 主按钮恒在视口 + 0 字节禁用） |
| 媒体库 | `item-detail-reveal` | components/media/ItemDetailDialog.tsx:204 | 待验 |  |
| 媒体库 | `item-edit` | components/media/MediaCard.tsx:630 | 待验 |  |
| 媒体库 | `item-edit-desc` | components/media/ItemEditDialog.tsx:306 | 待验 |  |
| 媒体库 | `item-edit-dialog` | components/media/ItemEditDialog.tsx:154 | NG | BUG-666 · N1 行为错：点遮罩即关，编辑中的标题/描述丢失 |
| 媒体库 | `item-edit-save` | components/media/ItemEditDialog.tsx:376 | 待验 |  |
| 媒体库 | `item-edit-source` | components/media/ItemEditDialog.tsx:197 | 待验 |  |
| 媒体库 | `item-edit-source-title` | components/media/ItemEditDialog.tsx:212 | 待验 |  |
| 媒体库 | `item-edit-title` | components/media/ItemEditDialog.tsx:238 | 待验 |  |
| 媒体库 | `item-edit-watermark` | components/media/ItemEditDialog.tsx:288 | 待验 |  |
| 媒体库 | `item-kind` | components/media/MediaCard.tsx:505 | 待验 |  |
| 媒体库 | `item-nobytes` | components/media/MediaCard.tsx:458 | 待验 |  |
| 媒体库 | `item-recache` | components/media/MediaCard.tsx:481 | 待验 |  |
| 媒体库 | `item-source` | components/media/MediaCard.tsx:561 | 待验 |  |
| 媒体库 | `item-tags` | components/media/MediaCard.tsx:569 | 待验 |  |
| 媒体库 | `item-title-clean` | components/media/ItemEditDialog.tsx:252 | 待验 |  |
| 媒体库 | `item-title-clean-empty` | components/media/ItemEditDialog.tsx:257 | 待验 |  |
| 媒体库 | `item-view-tg` | components/media/MediaCard.tsx:604 | 待验 |  |
| 媒体库 | `items-add-to-series` | components/MediaLibraryPanel.tsx:2571 | 待验 |  |
| 媒体库 | `items-bulk-remove` | components/MediaLibraryPanel.tsx:2601 | 待验 |  |
| 媒体库 | `items-bulk-tag` | components/MediaLibraryPanel.tsx:2582 | 待验 |  |
| 媒体库 | `items-selection-clear` | components/MediaLibraryPanel.tsx:2611 | 待验 |  |
| 媒体库 | `lightbox` | components/media/Lightbox.tsx:74 | 待验 |  |
| 媒体库 | `lightbox-close` | components/media/Lightbox.tsx:84 | 待验 |  |
| 媒体库 | `lightbox-detach` | components/media/Lightbox.tsx:127 | 待验 |  |
| 媒体库 | `lightbox-next` | components/media/Lightbox.tsx:111 | 待验 |  |
| 媒体库 | `lightbox-nobytes` | components/media/Lightbox.tsx:138 | 待验 |  |
| 媒体库 | `lightbox-position` | components/media/Lightbox.tsx:155 | 待验 |  |
| 媒体库 | `lightbox-prev` | components/media/Lightbox.tsx:99 | 待验 |  |
| 媒体库 | `managed-roots-dialog` | components/media/ManagedRootsDialog.tsx:109 | NG | BUG-690 · N2 同一功能两处：受管目录在设置页另有一套内联实现（managed-root-*） |
| 媒体库 | `media-backend-down-banner` | components/MediaLibraryPanel.tsx:2105 | 待验 |  |
| 媒体库 | `media-backend-retry-banner` | components/MediaLibraryPanel.tsx:2118 | 待验 |  |
| 媒体库 | `media-backend-retry-placeholder` | components/MediaLibraryPanel.tsx:2168 | 待验 |  |
| 媒体库 | `media-card` | components/media/MediaCard.tsx:381 | 待验 |  |
| 媒体库 | `media-card-cover` | components/media/MediaCard.tsx:411 | 待验 |  |
| 媒体库 | `media-card-select` | components/media/MediaCard.tsx:518 | 待验 |  |
| 媒体库 | `media-card-title` | components/media/MediaCard.tsx:542 | 待验 |  |
| 媒体库 | `media-confirm-no` | components/MediaLibraryPanel.tsx:3318 | OK | verify_bug1389_files_managed_content.cjs L2r（DialogShell 取消） |
| 媒体库 | `media-confirm-yes` | components/MediaLibraryPanel.tsx:3338 | OK | verify_bug1389_files_managed_content.cjs L2r（destructive 主按钮） |
| 媒体库 | `media-dedupe-action-row` | components/media/DedupeDialog.tsx:127 | 待验 |  |
| 媒体库 | `media-dedupe-actions` | components/media/DedupeDialog.tsx:109 | 待验 |  |
| 媒体库 | `media-dedupe-applied` | components/media/DedupeDialog.tsx:168 | 待验 |  |
| 媒体库 | `media-dedupe-apply` | components/media/DedupeDialog.tsx:191 | 待验 |  |
| 媒体库 | `media-dedupe-close` | components/media/DedupeDialog.tsx:182 | 待验 |  |
| 媒体库 | `media-dedupe-cross` | components/media/DedupeDialog.tsx:137 | 待验 |  |
| 媒体库 | `media-dedupe-cross-row` | components/media/DedupeDialog.tsx:146 | 待验 |  |
| 媒体库 | `media-dedupe-dialog` | components/media/DedupeDialog.tsx:84 | 待验 |  |
| 媒体库 | `media-dedupe-empty` | components/media/DedupeDialog.tsx:103 | 待验 |  |
| 媒体库 | `media-dedupe-error` | components/media/DedupeDialog.tsx:99 | 待验 |  |
| 媒体库 | `media-dedupe-loading` | components/media/DedupeDialog.tsx:95 | 待验 |  |
| 媒体库 | `media-empty-clear-filter` | components/MediaLibraryPanel.tsx:2269 | 待验 |  |
| 媒体库 | `media-empty-dir-manage` | components/MediaLibraryPanel.tsx:2006 | 待验 |  |
| 媒体库 | `media-files-down-banner` | components/MediaLibraryPanel.tsx:2132 | 待验 |  |
| 媒体库 | `media-grid` | components/MediaLibraryPanel.tsx:2411 | 待验 |  |
| 媒体库 | `media-loading` | components/MediaLibraryPanel.tsx:2366 | 待验 |  |
| 媒体库 | `media-no-match-clear-filter` | components/MediaLibraryPanel.tsx:2025 | 待验 |  |
| 媒体库 | `media-organize` | components/MediaLibraryPanel.tsx:2592 | 待验 |  |
| 媒体库 | `media-service-down` | components/MediaLibraryPanel.tsx:2153 | 待验 |  |
| 媒体库 | `media-viewer` | components/MediaViewer.tsx:827 | 待验 |  |
| 媒体库 | `next-episode-preload` | components/media/VideoPlayer.tsx:3297 | 待验 |  |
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
| 媒体库 | `photo-strip-item` | components/MediaViewer.tsx:1321 | 待验 |  |
| 媒体库 | `player-btn-stats` | components/media/VideoPlayer.tsx:4010 | 待验 |  |
| 媒体库 | `player-buffering` | components/media/VideoPlayer.tsx:3423 | 待验 |  |
| 媒体库 | `player-buffering-hint` | components/media/VideoPlayer.tsx:3428 | 待验 |  |
| 媒体库 | `player-debug-overlay` | components/media/VideoPlayer.tsx:1448 | 待验 |  |
| 媒体库 | `player-decode-error` | components/media/VideoPlayer.tsx:3519 | 待验 |  |
| 媒体库 | `player-decode-error-halted` | components/media/VideoPlayer.tsx:3542 | 待验 |  |
| 媒体库 | `player-decode-error-hint` | components/media/VideoPlayer.tsx:3594 | 待验 |  |
| 媒体库 | `player-frame-preview` | components/media/VideoPlayer.tsx:1108 | 待验 |  |
| 媒体库 | `player-generate-playable-copy` | components/media/VideoPlayer.tsx:3565 | 待验 |  |
| 媒体库 | `player-loop` | components/media/VideoPlayer.tsx:3931 | 待验 |  |
| 媒体库 | `player-next` | components/media/VideoPlayer.tsx:3737 | 待验 |  |
| 媒体库 | `player-nobytes` | components/media/VideoPlayer.tsx:3484 | 待验 |  |
| 媒体库 | `player-open-original` | components/media/VideoPlayer.tsx:3505 | 待验 |  |
| 媒体库 | `player-open-original-fatal` | components/media/VideoPlayer.tsx:3529 | 待验 |  |
| 媒体库 | `player-open-original-halted` | components/media/VideoPlayer.tsx:3575 | 待验 |  |
| 媒体库 | `player-pin` | components/media/VideoPlayer.tsx:4000 | OK | BUG-1113 · N1: verify_bug1113_window_pin.cjs 真栈 CDP 验证双态可切且播放不中断 |
| 媒体库 | `player-pip` | components/media/VideoPlayer.tsx:3979 | 待验 |  |
| 媒体库 | `player-play-interval` | components/media/VideoPlayer.tsx:3957 | 待验 |  |
| 媒体库 | `player-prev` | components/media/VideoPlayer.tsx:3704 | 待验 |  |
| 媒体库 | `player-raw-fallback` | components/media/VideoPlayer.tsx:3442 | 待验 |  |
| 媒体库 | `player-recache` | components/media/VideoPlayer.tsx:3495 | 待验 |  |
| 媒体库 | `player-skip-band` | components/media/VideoPlayer.tsx:1164 | 待验 |  |
| 媒体库 | `player-time-text` | components/media/VideoPlayer.tsx:636 | 待验 |  |
| 媒体库 | `player-time-text-secondary` | components/media/VideoPlayer.tsx:642 | 待验 |  |
| 媒体库 | `player-timeline-hover` | components/media/VideoPlayer.tsx:1086 | 待验 |  |
| 媒体库 | `player-timeline-mark` | components/media/VideoPlayer.tsx:1186 | 待验 |  |
| 媒体库 | `series-actions` | components/media/SeriesDetail.tsx:2507 | 待验 |  |
| 媒体库 | `series-actions-row` | components/media/SeriesDetail.tsx:2502 | 待验 |  |
| 媒体库 | `series-preview-frames` | components/media/SeriesDetail.tsx:2743 | 待验 | BUG-1201 详情级生成浏览图入口 |
| 媒体库 | `series-cover-generate` | components/media/SeriesDetail.tsx:5284 | 待验 | BUG-1201 换图器内单集生成入口 |
| 媒体库 | `preview-frames-dialog` | components/media/SeriesDetail.tsx:5384 | 待验 | BUG-1201 生成 / 浏览面板 |
| 媒体库 | `preview-frames-hint` | components/media/SeriesDetail.tsx:5386 | 待验 | BUG-1201 生成规则说明 |
| 媒体库 | `preview-frames-generate` | components/media/SeriesDetail.tsx:5395 | 待验 | BUG-1201 生成全部 |
| 媒体库 | `preview-frames-retry` | components/media/SeriesDetail.tsx:5407 | 待验 | BUG-1201 重试失败项 |
| 媒体库 | `preview-frames-progress` | components/media/SeriesDetail.tsx:5414 | 待验 | BUG-1201 进度读数 |
| 媒体库 | `preview-frames-open-picker` | components/media/SeriesDetail.tsx:5431 | 待验 | BUG-1201 去换图 |
| 媒体库 | `preview-frames-close` | components/media/SeriesDetail.tsx:5440 | 待验 | BUG-1201 关闭面板 |
| 媒体库 | `preview-frames-empty` | components/media/SeriesDetail.tsx:5446 | 待验 | BUG-1201 无可生成视频空态 |
| 媒体库 | `preview-frames-row` | components/media/SeriesDetail.tsx:5459 | 待验 | BUG-1201 单集结果行 |
| 媒体库 | `preview-frames-jpg` | components/media/SeriesDetail.tsx:5471 | 待验 | BUG-1201 帧格放大入口 |
| 媒体库 | `preview-frames-poster` | components/media/SeriesDetail.tsx:5592 | 待验 | BUG-1201 M5 已落库浏览图 |
| 媒体库 | `preview-frames-no-image` | components/media/SeriesDetail.tsx:5493 | 待验 | BUG-1201 图未落盘提示 |
| 媒体库 | `preview-frames-status` | components/media/SeriesDetail.tsx:5497 | 待验 | BUG-1201 状态文案 |
| 媒体库 | `preview-frames-reason` | components/media/SeriesDetail.tsx:5504 | 待验 | BUG-1201 原因原文 |
| 媒体库 | `series-bulk-export` | components/MediaLibraryPanel.tsx:2496 | 待验 |  |
| 媒体库 | `series-bulk-remove` | components/MediaLibraryPanel.tsx:2509 | 待验 |  |
| 媒体库 | `series-bulk-tag` | components/MediaLibraryPanel.tsx:2487 | 待验 |  |
| 媒体库 | `series-card` | components/media/SeriesCard.tsx:226 | 待验 |  |
| 媒体库 | `series-card-delete` | components/media/SeriesCard.tsx:333 | 待验 |  |
| 媒体库 | `series-card-favorite` | components/media/SeriesCard.tsx:318 | 待验 |  |
| 媒体库 | `series-card-root` | components/media/SeriesCard.tsx:177 | 待验 |  |
| 媒体库 | `series-card-select` | components/media/SeriesCard.tsx:196 | 待验 |  |
| 媒体库 | `series-confirm-delete-item` | components/MediaLibraryPanel.tsx:2889 | 待验 |  |
| 媒体库 | `series-confirm-delete-list` | components/MediaLibraryPanel.tsx:2883 | 待验 |  |
| 媒体库 | `series-confirm-keep-items` | components/MediaLibraryPanel.tsx:2900 | 待验 |  |
| 媒体库 | `series-content-kinds` | components/media/SeriesCard.tsx:292 | 待验 |  |
| 媒体库 | `series-cover` | components/media/SeriesDetail.tsx:2787 | 待验 |  |
| 媒体库 | `series-cover-empty` | components/media/SeriesDetail.tsx:5015 | 待验 |  |
| 媒体库 | `series-cover-episode` | components/media/SeriesDetail.tsx:4979 | 待验 |  |
| 媒体库 | `series-cover-episodes` | components/media/SeriesDetail.tsx:4969 | 待验 |  |
| 媒体库 | `series-cover-fallback` | components/media/SeriesDetail.tsx:2813 | 待验 |  |
| 媒体库 | `series-cover-frame` | components/media/SeriesDetail.tsx:2809 | 待验 |  |
| 媒体库 | `series-cover-layer-*` | components/media/SeriesDetail.tsx:4937 | 待验 |  |
| 媒体库 | `series-cover-layers` | components/media/SeriesDetail.tsx:4926 | 待验 |  |
| 媒体库 | `series-cover-loading` | components/media/SeriesDetail.tsx:5011 | 待验 |  |
| 媒体库 | `series-cover-option` | components/media/SeriesDetail.tsx:2051 | 待验 |  |
| 媒体库 | `series-cover-option-pending` | components/media/SeriesDetail.tsx:2083 | 待验 |  |
| 媒体库 | `series-cover-option-sprite` | components/media/SeriesDetail.tsx:262 | 待验 |  |
| 媒体库 | `series-cover-options` | components/media/SeriesDetail.tsx:2017 | 待验 |  |
| 媒体库 | `series-cover-pick` | components/media/SeriesDetail.tsx:2850 | 待验 |  |
| 媒体库 | `series-cover-pick-more` | components/media/SeriesDetail.tsx:2097 | 待验 |  |
| 媒体库 | `series-cover-reset` | components/media/SeriesDetail.tsx:4872 | 待验 |  |
| 媒体库 | `series-cover-target` | components/media/SeriesDetail.tsx:4889 | 待验 |  |
| 媒体库 | `series-cover-target-auto` | components/media/SeriesDetail.tsx:4918 | 待验 |  |
| 媒体库 | `series-cover-target-cover` | components/media/SeriesDetail.tsx:4893 | 待验 |  |
| 媒体库 | `series-cover-target-episode` | components/media/SeriesDetail.tsx:4906 | 待验 |  |
| 媒体库 | `series-create-dialog` | components/media/SeriesDialog.tsx:63 | NG | BUG-666 · N1 行为错：点遮罩即关，多步合并向导直接退出 |
| 媒体库 | `series-delete` | components/media/SeriesDetail.tsx:2629 | 待验 |  |
| 媒体库 | `series-desc-edit` | components/media/SeriesDetail.tsx:3067 | 待验 |  |
| 媒体库 | `series-desc-input` | components/media/SeriesEditPanel.tsx:166 | 待验 |  |
| 媒体库 | `series-desc-label` | components/media/SeriesDetail.tsx:3024 | 待验 |  |
| 媒体库 | `series-desc-toggle` | components/media/SeriesDetail.tsx:3041 | 待验 |  |
| 媒体库 | `series-description` | components/media/SeriesDetail.tsx:3054 | 待验 |  |
| 媒体库 | `series-detail-layout` | components/media/SeriesDetail.tsx:2482 | 待验 |  |
| 媒体库 | `series-edit` | components/media/SeriesDetail.tsx:2559 | 待验 |  |
| 媒体库 | `series-edit-panel` | components/media/SeriesEditPanel.tsx:118 | 待验 |  |
| 媒体库 | `series-fav-toggle` | components/media/SeriesDetail.tsx:2736 | 待验 |  |
| 媒体库 | `series-hero-tags` | components/media/SeriesDetail.tsx:2912 | 待验 |  |
| 媒体库 | `series-info-region` | components/media/SeriesDetail.tsx:2720 | 待验 |  |
| 媒体库 | `series-merge` | components/media/SeriesDetail.tsx:2530 | 待验 |  |
| 媒体库 | `series-merge-confirm-warn` | components/media/SeriesDialog.tsx:485 | 待验 |  |
| 媒体库 | `series-merge-keep-option` | components/media/SeriesDialog.tsx:419 | 待验 |  |
| 媒体库 | `series-merge-merge-in-list` | components/media/SeriesDialog.tsx:464 | 待验 |  |
| 媒体库 | `series-merge-multi-back` | components/media/SeriesDialog.tsx:538 | 待验 |  |
| 媒体库 | `series-merge-multi-cancel` | components/media/SeriesDialog.tsx:526 | 待验 |  |
| 媒体库 | `series-merge-multi-confirm` | components/media/SeriesDialog.tsx:547 | 待验 |  |
| 媒体库 | `series-merge-multi-next` | components/media/SeriesDialog.tsx:563 | 待验 |  |
| 媒体库 | `series-merge-result` | components/media/SeriesDialog.tsx:509 | 待验 |  |
| 媒体库 | `series-merge-target-badge` | components/media/SeriesDialog.tsx:441 | 待验 |  |
| 媒体库 | `series-merge-wall` | components/MediaLibraryPanel.tsx:2476 | 待验 |  |
| 媒体库 | `series-meta` | components/media/SeriesDetail.tsx:2870 | 待验 |  |
| 媒体库 | `series-move-confirm` | components/media/SeriesDetail.tsx:5533 | 待验 |  |
| 媒体库 | `series-move-count` | components/media/SeriesDetail.tsx:5516 | 待验 |  |
| 媒体库 | `series-move-dialog` | components/media/SeriesDetail.tsx:5411 | 待验 |  |
| 媒体库 | `series-move-hint` | components/media/SeriesDetail.tsx:5420 | 待验 |  |
| 媒体库 | `series-move-preview` | components/media/SeriesDetail.tsx:5472 | 待验 |  |
| 媒体库 | `series-move-preview-landing` | components/media/SeriesDetail.tsx:5499 | 待验 |  |
| 媒体库 | `series-move-preview-rule` | components/media/SeriesDetail.tsx:5511 | 待验 |  |
| 媒体库 | `series-move-preview-slot` | components/media/SeriesDetail.tsx:5480 | 待验 |  |
| 媒体库 | `series-move-preview-title` | components/media/SeriesDetail.tsx:5476 | 待验 |  |
| 媒体库 | `series-move-preview-unknown` | components/media/SeriesDetail.tsx:5490 | 待验 |  |
| 媒体库 | `series-move-selected` | components/media/SeriesDetail.tsx:2600 | 待验 |  |
| 媒体库 | `series-move-target-episode` | components/media/SeriesDetail.tsx:5464 | 待验 |  |
| 媒体库 | `series-move-target-season` | components/media/SeriesDetail.tsx:5452 | 待验 |  |
| 媒体库 | `series-multi-exit` | components/media/SeriesDetail.tsx:2962 | 待验 |  |
| 媒体库 | `series-multi-play` | components/media/SeriesDetail.tsx:2987 | 待验 |  |
| 媒体库 | `series-normalize` | components/media/SeriesDetail.tsx:2518 | 待验 |  |
| 媒体库 | `series-normalize-apply` | components/media/SeriesDetail.tsx:5258 | 待验 |  |
| 媒体库 | `series-normalize-close` | components/media/SeriesDetail.tsx:5245 | 待验 |  |
| 媒体库 | `series-normalize-dialog` | components/media/SeriesDetail.tsx:5131 | 待验 |  |
| 媒体库 | `series-normalize-empty` | components/media/SeriesDetail.tsx:5154 | 待验 |  |
| 媒体库 | `series-normalize-error` | components/media/SeriesDetail.tsx:5147 | 待验 |  |
| 媒体库 | `series-normalize-loading` | components/media/SeriesDetail.tsx:5143 | 待验 |  |
| 媒体库 | `series-normalize-path-row` | components/media/SeriesDetail.tsx:5225 | 待验 |  |
| 媒体库 | `series-normalize-paths` | components/media/SeriesDetail.tsx:5215 | 待验 |  |
| 媒体库 | `series-normalize-plan` | components/media/SeriesDetail.tsx:5158 | 待验 |  |
| 媒体库 | `series-normalize-renumber` | components/media/SeriesDetail.tsx:5165 | 待验 |  |
| 媒体库 | `series-normalize-renumber-row` | components/media/SeriesDetail.tsx:5175 | 待验 |  |
| 媒体库 | `series-normalize-title-row` | components/media/SeriesDetail.tsx:5197 | 待验 |  |
| 媒体库 | `series-normalize-titles` | components/media/SeriesDetail.tsx:5187 | 待验 |  |
| 媒体库 | `series-organize-apply` | components/media/SeriesOrganizeWizard.tsx:327 | 待验 |  |
| 媒体库 | `series-organize-image-template` | components/media/SeriesOrganizeWizard.tsx:186 | 待验 |  |
| 媒体库 | `series-organize-metafile` | components/media/SeriesOrganizeWizard.tsx:200 | 待验 |  |
| 媒体库 | `series-organize-open` | components/media/SeriesDetail.tsx:2585 | 待验 |  |
| 媒体库 | `series-organize-preview` | components/media/SeriesOrganizeWizard.tsx:318 | 待验 |  |
| 媒体库 | `series-organize-row-action-*` | components/media/SeriesOrganizeWizard.tsx:272 | 待验 |  |
| 媒体库 | `series-organize-sum-*` | components/media/SeriesOrganizeWizard.tsx:244 | 待验 |  |
| 媒体库 | `series-organize-summary` | components/media/SeriesOrganizeWizard.tsx:234 | 待验 |  |
| 媒体库 | `series-organize-target` | components/media/SeriesOrganizeWizard.tsx:221 | 待验 |  |
| 媒体库 | `series-organize-video-template` | components/media/SeriesOrganizeWizard.tsx:172 | 待验 |  |
| 媒体库 | `series-organize-wizard` | components/media/SeriesOrganizeWizard.tsx:147 | 待验 |  |
| 媒体库 | `series-organize-written` | components/media/SeriesOrganizeWizard.tsx:250 | 待验 |  |
| 媒体库 | `series-overview` | components/media/SeriesDetail.tsx:2764 | 待验 |  |
| 媒体库 | `series-pack-collection` | components/media/SeriesDetail.tsx:2572 | 待验 |  |
| 媒体库 | `series-pack-selected` | components/media/SeriesDetail.tsx:2615 | 待验 |  |
| 媒体库 | `series-play-selected` | components/media/SeriesDetail.tsx:3229 | 待验 |  |
| 媒体库 | `series-save` | components/media/SeriesEditPanel.tsx:214 | 待验 |  |
| 媒体库 | `series-select-all` | components/media/SeriesDetail.tsx:3217 | 待验 |  |
| 媒体库 | `series-select-bar` | components/media/SeriesDetail.tsx:3203 | 待验 |  |
| 媒体库 | `series-select-count` | components/media/SeriesDetail.tsx:3207 | 待验 |  |
| 媒体库 | `series-selection-clear` | components/MediaLibraryPanel.tsx:2522 | 待验 |  |
| 媒体库 | `series-split` | components/media/SeriesDetail.tsx:2546 | 待验 |  |
| 媒体库 | `series-split-confirm` | components/media/SeriesDetail.tsx:5394 | 待验 |  |
| 媒体库 | `series-split-dialog` | components/media/SeriesDetail.tsx:5273 | 待验 |  |
| 媒体库 | `series-split-option` | components/media/SeriesDetail.tsx:5291 | 待验 |  |
| 媒体库 | `series-split-source` | components/media/SeriesDetail.tsx:5326 | 待验 |  |
| 媒体库 | `series-split-source-preview` | components/media/SeriesDetail.tsx:5349 | 待验 |  |
| 媒体库 | `series-split-title` | components/media/SeriesDetail.tsx:5372 | 待验 |  |
| 媒体库 | `series-title` | components/media/SeriesDetail.tsx:2727 | 待验 |  |
| 媒体库 | `series-title-clean` | components/media/SeriesEditPanel.tsx:147 | 待验 |  |
| 媒体库 | `series-title-clean-empty` | components/media/SeriesEditPanel.tsx:152 | 待验 |  |
| 媒体库 | `series-title-input` | components/media/SeriesEditPanel.tsx:131 | 待验 |  |
| 媒体库 | `series-title-row` | components/media/SeriesDetail.tsx:2723 | 待验 |  |
| 媒体库 | `series-unassigned-hint` | components/media/SeriesDetail.tsx:3094 | 待验 |  |
| 媒体库 | `series-unassigned-image` | components/media/SeriesDetail.tsx:3107 | 待验 |  |
| 媒体库 | `series-unassigned-images` | components/media/SeriesDetail.tsx:3087 | 待验 |  |
| 媒体库 | `series-video-count` | components/media/SeriesCard.tsx:266 | 待验 |  |
| 媒体库 | `series-wall-scroll` | components/MediaLibraryPanel.tsx:2247 | 待验 |  |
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
| 媒体库 | `tag-token` | components/media/TagToken.tsx:47 | 待验 |  |
| 媒体库 | `viewer-info` | components/MediaViewer.tsx:1249 | 待验 |  |
| 媒体库 | `viewer-next` | components/MediaViewer.tsx:1129 | 待验 |  |
| 媒体库 | `viewer-play-alert` | components/MediaViewer.tsx:911 | 待验 |  |
| 媒体库 | `viewer-play-alert-detail` | components/MediaViewer.tsx:918 | 待验 |  |
| 媒体库 | `viewer-play-alert-fix` | components/MediaViewer.tsx:935 | 待验 |  |
| 媒体库 | `viewer-play-alert-reason` | components/MediaViewer.tsx:926 | 待验 |  |
| 媒体库 | `viewer-play-alert-word` | components/MediaViewer.tsx:914 | 待验 |  |
| 媒体库 | `viewer-play-fix-msg` | components/MediaViewer.tsx:946 | 待验 |  |
| 媒体库 | `viewer-play-state` | components/media/episodePlayState.tsx:433 | 待验 |  |
| 媒体库 | `viewer-position` | components/MediaViewer.tsx:865 | 待验 |  |
| 媒体库 | `viewer-prev` | components/MediaViewer.tsx:978 | 待验 |  |
| 媒体库 | `viewer-sequence` | components/MediaViewer.tsx:1219 | 待验 |  |
| 媒体库 | `viewer-sequence-item` | components/MediaViewer.tsx:1230 | 待验 |  |
| 媒体库 | `viewer-side` | components/MediaViewer.tsx:1151 | 待验 |  |
| 媒体库 | `viewer-side-tabs` | components/MediaViewer.tsx:1156 | 待验 |  |
| 媒体库 | `viewer-side-toggle` | components/MediaViewer.tsx:889 | 待验 |  |
| 媒体库 | `viewer-status-bar` | components/media/PlaybackStatusBar.tsx:80 | 待验 |  |
| 媒体库 | `viewer-status-cache` | components/media/PlaybackStatusBar.tsx:106 | 待验 |  |
| 媒体库 | `viewer-status-file` | components/media/PlaybackStatusBar.tsx:85 | 待验 |  |
| 媒体库 | `viewer-status-progress` | components/media/PlaybackStatusBar.tsx:102 | 待验 |  |
| 媒体库 | `viewer-tab-info` | components/MediaViewer.tsx:1182 | 待验 |  |
| 媒体库 | `viewer-tab-list` | components/MediaViewer.tsx:1168 | 待验 |  |
| 媒体库 | `viewer-title` | components/MediaViewer.tsx:848 | 待验 |  |
| 媒体库 | `virtual-ohc-player` | components/media/VirtualOhcPlayer.tsx:63 | 待验 |  |
| 媒体库 | `virtual-ohc-player-close` | components/media/VirtualOhcPlayer.tsx:92 | 待验 |  |
| 媒体库 | `virtual-ohc-player-empty` | components/media/VirtualOhcPlayer.tsx:106 | 待验 |  |
| 媒体库 | `virtual-ohc-player-error` | components/media/VirtualOhcPlayer.tsx:98 | 待验 |  |
| 媒体库 | `virtual-ohc-player-failed-note` | components/media/VirtualOhcPlayer.tsx:169 | 待验 |  |
| 媒体库 | `virtual-ohc-player-loading` | components/media/VirtualOhcPlayer.tsx:102 | 待验 |  |
| 媒体库 | `virtual-ohc-player-loop` | components/media/VirtualOhcPlayer.tsx:87 | 待验 |  |
| 媒体库 | `virtual-ohc-player-seg-*` | components/media/VirtualOhcPlayer.tsx:159 | 待验 |  |
| 媒体库 | `virtual-ohc-player-segments` | components/media/VirtualOhcPlayer.tsx:145 | 待验 |  |
| 媒体库 | `virtual-ohc-player-video` | components/media/VirtualOhcPlayer.tsx:119 | 待验 |  |
| 设置 | `${testPrefix}-*` | components/SettingsPanel.tsx:218 | 待验 |  |
| 设置 | `${testid}-*` | components/SettingsPanel.tsx:465 | 待验 |  |
| 设置 | `-*` | components/SettingsPanel.tsx:457 | 待验 |  |
| 设置 | `about-logs` | components/SettingsPanel.tsx:3335 | 待验 |  |
| 设置 | `about-logs-dir` | components/SettingsPanel.tsx:3352 | 待验 |  |
| 设置 | `about-logs-hint` | components/SettingsPanel.tsx:3359 | 待验 |  |
| 设置 | `about-logs-open` | components/SettingsPanel.tsx:3345 | 待验 |  |
| 设置 | `catalog-install-*` | components/SettingsPanel.tsx:2297 | 待验 |  |
| 设置 | `clear-cache-files` | components/SettingsPanel.tsx:2080 | 待验 |  |
| 设置 | `clear-cache-orphan-hint` | components/SettingsPanel.tsx:2064 | 待验 |  |
| 设置 | `clear-cache-usage` | components/SettingsPanel.tsx:2054 | 待验 |  |
| 设置 | `download-dir-apply` | components/SettingsPanel.tsx:1645 | 待验 |  |
| 设置 | `download-dir-apply-scope` | components/SettingsPanel.tsx:1652 | 待验 |  |
| 设置 | `download-dir-effective` | components/SettingsPanel.tsx:1658 | 待验 |  |
| 设置 | `download-dir-picker` | components/SettingsPanel.tsx:1621 | 待验 |  |
| 设置 | `download-proxy-effective-value` | components/SettingsPanel.tsx:3014 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `ffmpeg-effective` | components/SettingsPanel.tsx:2467 | 待验 |  |
| 设置 | `ffmpeg-enabled` | components/SettingsPanel.tsx:2339 | 待验 |  |
| 设置 | `ffmpeg-hwaccel-device` | components/SettingsPanel.tsx:2380 | 待验 |  |
| 设置 | `ffmpeg-hwaccel-hint` | components/SettingsPanel.tsx:2347 | 待验 |  |
| 设置 | `ffmpeg-hwencode` | components/SettingsPanel.tsx:2403 | 待验 |  |
| 设置 | `ffmpeg-manual-fallback` | components/SettingsPanel.tsx:2430 | 待验 |  |
| 设置 | `ffmpeg-missing` | components/SettingsPanel.tsx:2441 | 待验 |  |
| 设置 | `ffmpeg-path` | components/SettingsPanel.tsx:2421 | 待验 |  |
| 设置 | `ffmpeg-proxy-max` | components/SettingsPanel.tsx:2463 | 待验 |  |
| 设置 | `ffmpeg-resolved` | components/SettingsPanel.tsx:2435 | 待验 |  |
| 设置 | `ffmpeg-settings` | components/SettingsPanel.tsx:2323 | 待验 |  |
| 设置 | `ffmpeg-settings-unavailable` | components/SettingsPanel.tsx:2472 | 待验 |  |
| 设置 | `global-proxy-section` | components/SettingsPanel.tsx:2812 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `global-proxy-toggle` | components/SettingsPanel.tsx:2826 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `http-proxy-effective-value` | components/SettingsPanel.tsx:3032 | OK | BUG-948 · proxy channel card effective value row · BUG-948 提交 c3499bf4 引入，补登台账 |
| 设置 | `import-local-plugin` | components/SettingsPanel.tsx:2170 | 待验 |  |
| 设置 | `lib-root-readonly` | components/SettingsPanel.tsx:1681 | 待验 |  |
| 设置 | `local-plugin-*` | components/SettingsPanel.tsx:2209 | 待验 |  |
| 设置 | `local-plugin-import` | components/SettingsPanel.tsx:2158 | 待验 |  |
| 设置 | `managed-root-add` | components/SettingsPanel.tsx:1810 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-new-picker` | components/SettingsPanel.tsx:1791 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-remove` | components/SettingsPanel.tsx:1781 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-row` | components/SettingsPanel.tsx:1738 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-root-set-primary` | components/SettingsPanel.tsx:1767 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots` | components/SettingsPanel.tsx:1715 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `managed-roots-error` | components/SettingsPanel.tsx:1728 | NG | BUG-690 · N2 同一功能两处：与媒体库 ManagedRootsDialog 重复，真源同为 /api/fs/roots |
| 设置 | `network-apply` | components/SettingsPanel.tsx:2695 | 待验 |  |
| 设置 | `open-local-plugin-*` | components/SettingsPanel.tsx:2240 | 待验 |  |
| 设置 | `plugin-capability-badge-*` | components/SettingsPanel.tsx:2230 | 待验 |  |
| 设置 | `plugin-catalog` | components/SettingsPanel.tsx:2276 | 待验 |  |
| 设置 | `plugin-catalog-empty` | components/SettingsPanel.tsx:2309 | 待验 |  |
| 设置 | `plugin-catalog-error` | components/SettingsPanel.tsx:2279 | 待验 |  |
| 设置 | `plugins-binary-unavailable` | components/SettingsPanel.tsx:2149 | 待验 |  |
| 设置 | `plugins-builtin-no-uninstall` | components/SettingsPanel.tsx:2268 | 待验 |  |
| 设置 | `plugins-engine` | components/SettingsPanel.tsx:2096 | 待验 |  |
| 设置 | `plugins-engine-note` | components/SettingsPanel.tsx:2102 | 待验 |  |
| 设置 | `plugins-engine-restart` | components/SettingsPanel.tsx:2112 | 待验 |  |
| 设置 | `plugins-engine-restart-error` | components/SettingsPanel.tsx:2121 | 待验 |  |
| 设置 | `plugins-no-uninstallable-hint` | components/SettingsPanel.tsx:2265 | 待验 |  |
| 设置 | `plugins-registry-error` | components/SettingsPanel.tsx:2188 | 待验 |  |
| 设置 | `proxy-address-section` | components/SettingsPanel.tsx:2797 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-address-url` | components/SettingsPanel.tsx:2806 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-channels-locked` | components/SettingsPanel.tsx:2916 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `proxy-effective-section` | components/SettingsPanel.tsx:3004 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-inherit-no-address` | components/SettingsPanel.tsx:2843 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-plugin-*` | components/SettingsPanel.tsx:2979 | 待验 |  |
| 设置 | `proxy-plugin-apply-result` | components/SettingsPanel.tsx:3076 | 待验 |  |
| 设置 | `proxy-plugin-channels` | components/SettingsPanel.tsx:2931 | 待验 |  |
| 设置 | `proxy-save-apply` | components/SettingsPanel.tsx:3106 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `proxy-save-result` | components/SettingsPanel.tsx:3157 | 待验 |  |
| 设置 | `proxy-strategy-global` | components/SettingsPanel.tsx:2755 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `proxy-strategy-independent` | components/SettingsPanel.tsx:2774 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `proxy-strategy-section` | components/SettingsPanel.tsx:2747 | OK | BUG-935 · scripts/verify_bug935_proxy_split.py A/B 组 + shot_bug935_proxy.cjs 01..06 CDP 结构断言 · 顶层全局/独立互斥排他；全局模式通道区结构性锁定、禁止各插件单独配置 |
| 设置 | `settings-conn-error` | components/SettingsPanel.tsx:1834 | 待验 |  |
| 设置 | `settings-cors-card` | components/SettingsPanel.tsx:2559 | 待验 |  |
| 设置 | `settings-cors-origin-add` | components/SettingsPanel.tsx:2579 | 待验 |  |
| 设置 | `settings-cors-origin-input` | components/SettingsPanel.tsx:2566 | 待验 |  |
| 设置 | `settings-cors-origin-list` | components/SettingsPanel.tsx:2591 | 待验 |  |
| 设置 | `settings-cors-origin-remove` | components/SettingsPanel.tsx:2601 | 待验 |  |
| 设置 | `settings-episode-patterns` | components/SettingsPanel.tsx:2124 | 待验 |  |
| 设置 | `settings-episode-patterns-apply` | components/SettingsPanel.tsx:2191 | 待验 |  |
| 设置 | `settings-episode-patterns-builtin` | components/SettingsPanel.tsx:2153 | 待验 |  |
| 设置 | `settings-episode-patterns-builtin-toggle` | components/SettingsPanel.tsx:2149 | 待验 |  |
| 设置 | `settings-episode-patterns-custom` | components/SettingsPanel.tsx:2172 | 待验 |  |
| 设置 | `settings-episode-patterns-error` | components/SettingsPanel.tsx:2177 | 待验 |  |
| 设置 | `settings-episode-patterns-saved` | components/SettingsPanel.tsx:2182 | 待验 |  |
| 设置 | `settings-lib-hint` | components/SettingsPanel.tsx:1700 | 待验 |  |
| 设置 | `settings-lib-open` | components/SettingsPanel.tsx:1692 | 待验 |  |
| 设置 | `settings-reset-downloads` | components/SettingsPanel.tsx:1982 | 待验 |  |
| 设置 | `settings-reset-network` | components/SettingsPanel.tsx:2712 | 待验 |  |
| 设置 | `settings-tab-*` | components/SettingsPanel.tsx:1578 | 待验 |  |
| 设置 | `tg-plugin-no-uninstall` | components/SettingsPanel.tsx:2025 | 待验 |  |
| 设置 | `tg-proxy-apply-result` | components/SettingsPanel.tsx:3049 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `tg-proxy-effective` | components/SettingsPanel.tsx:3008 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `tg-proxy-effective-value` | components/SettingsPanel.tsx:3023 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `tg-proxy-source-value` | components/SettingsPanel.tsx:3041 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py A0-A14 live + B1-B14; --self-test C1-C14; verify_shots/bug935/01-global-default..06-add-dialog-badge.png (CDP struct assertions) |
| 设置 | `toggle-local-plugin-*` | components/SettingsPanel.tsx:2225 | 待验 |  |
| 设置 | `uninstall-local-plugin-*` | components/SettingsPanel.tsx:2250 | 待验 |  |
| 设置 | `ytdlp-boundary` | components/SettingsPanel.tsx:2537 | 待验 |  |
| 设置 | `ytdlp-enabled` | components/SettingsPanel.tsx:2515 | 待验 |  |
| 设置 | `ytdlp-path` | components/SettingsPanel.tsx:2532 | 待验 |  |
| 设置 | `ytdlp-probe-status` | components/SettingsPanel.tsx:2498 | 待验 |  |
| 设置 | `ytdlp-settings` | components/SettingsPanel.tsx:2484 | 待验 |  |
| 设置 | `ytdlp-settings-unavailable` | components/SettingsPanel.tsx:2543 | 待验 |  |
| TG 插件 | `album-done` | components/TgPanel.tsx:6488 | 待验 |  |
| TG 插件 | `album-grid` | components/TgPanel.tsx:6551 | 待验 |  |
| TG 插件 | `album-progress` | components/TgPanel.tsx:6493 | 待验 |  |
| TG 插件 | `album-queued` | components/TgPanel.tsx:6491 | 待验 |  |
| TG 插件 | `bubble-item-bytes` | components/TgPanel.tsx:4636 | 待验 |  |
| TG 插件 | `cache-batch-bar` | components/CacheManagerDialog.tsx:1055 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-cancel` | components/CacheManagerDialog.tsx:1129 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-counts` | components/CacheManagerDialog.tsx:1059 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-delete` | components/CacheManagerDialog.tsx:1139 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-prefer-download` | components/CacheManagerDialog.tsx:1083 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-retry` | components/CacheManagerDialog.tsx:1111 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-batch-unpin` | components/CacheManagerDialog.tsx:1093 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch` | components/CacheManagerDialog.tsx:1151 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch-no` | components/CacheManagerDialog.tsx:1175 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-batch-yes` | components/CacheManagerDialog.tsx:1166 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline` | components/CacheManagerDialog.tsx:448 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline-no` | components/CacheManagerDialog.tsx:468 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-confirm-inline-yes` | components/CacheManagerDialog.tsx:459 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-ingest-summary` | components/CacheManagerDialog.tsx:974 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-manager` | components/CacheManagerDialog.tsx:915 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-refresh` | components/CacheManagerDialog.tsx:926 | 待验 |  |
| TG 插件 | `cache-scope-*` | components/CacheManagerDialog.tsx:1008 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-all` | components/CacheManagerDialog.tsx:1031 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-bar` | components/CacheManagerDialog.tsx:1020 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-select-row` | components/CacheManagerDialog.tsx:313 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-selected-count` | components/CacheManagerDialog.tsx:1035 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-tab-*` | components/CacheManagerDialog.tsx:953 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-tabs` | components/CacheManagerDialog.tsx:936 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-cancel` | components/CacheManagerDialog.tsx:409 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-cancel-prefer` | components/CacheManagerDialog.tsx:376 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-delete` | components/CacheManagerDialog.tsx:421 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-golibrary` | components/CacheManagerDialog.tsx:387 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-notinlib` | components/CacheManagerDialog.tsx:440 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-prefer-download` | components/CacheManagerDialog.tsx:363 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-prioritized` | components/CacheManagerDialog.tsx:330 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-retry` | components/CacheManagerDialog.tsx:398 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `cache-task-row` | components/CacheManagerDialog.tsx:296 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `channel-collapse-toggle` | components/TgPanel.tsx:3565 | 待验 |  |
| TG 插件 | `filter-collapse-toggle` | components/TgPanel.tsx:3122 | 待验 |  |
| TG 插件 | `ingest-summary-active` | components/CacheManagerDialog.tsx:980 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-done` | components/CacheManagerDialog.tsx:976 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `ingest-summary-failed` | components/CacheManagerDialog.tsx:984 | NG | BUG-682 · N2 跨模块弹窗：宿主在 MainLayout 根部，被设置页 / TG 面板 / 底栏三处跨域打开（用户判该设计完全错误） |
| TG 插件 | `monitor-collapse-toggle` | components/TgPanel.tsx:2617 | 待验 |  |
| TG 插件 | `tg-album-tile-*` | components/TgPanel.tsx:6558 | 待验 |  |
| TG 插件 | `tg-avatar` | components/TgAvatar.tsx:50 | 待验 |  |
| TG 插件 | `tg-batch-group-move-down-*` | components/TgPanel.tsx:5786 | 待验 |  |
| TG 插件 | `tg-batch-group-move-up-*` | components/TgPanel.tsx:5776 | 待验 |  |
| TG 插件 | `tg-batch-group-preview` | components/TgPanel.tsx:5764 | 待验 |  |
| TG 插件 | `tg-batch-group-row` | components/TgPanel.tsx:5756 | 待验 |  |
| TG 插件 | `tg-batch-order` | components/TgPanel.tsx:5711 | 待验 |  |
| TG 插件 | `tg-batch-sort-scope-group` | components/TgPanel.tsx:5722 | 待验 |  |
| TG 插件 | `tg-batch-sort-scope-video` | components/TgPanel.tsx:5733 | 待验 |  |
| TG 插件 | `tg-batch-video-group-select` | components/TgPanel.tsx:5804 | 待验 |  |
| TG 插件 | `tg-batch-video-move-down` | components/TgPanel.tsx:5843 | 待验 |  |
| TG 插件 | `tg-batch-video-move-up` | components/TgPanel.tsx:5832 | 待验 |  |
| TG 插件 | `tg-batch-video-row` | components/TgPanel.tsx:5818 | 待验 |  |
| TG 插件 | `tg-cache-manager-entry` | components/TgCacheEntry.tsx:47 | 待验 |  |
| TG 插件 | `tg-channel-header` | components/TgPanel.tsx:3998 | 待验 |  |
| TG 插件 | `tg-channel-monitor-switch-slot` | components/TgPanel.tsx:3978 | 待验 |  |
| TG 插件 | `tg-channel-pinned-badge` | components/TgPanel.tsx:3958 | 待验 |  |
| TG 插件 | `tg-filter-add` | components/TgPanel.tsx:3304 | 待验 |  |
| TG 插件 | `tg-filter-all-done` | components/TgPanel.tsx:3361 | 待验 |  |
| TG 插件 | `tg-filter-back` | components/TgFilterPanel.tsx:703 | 待验 |  |
| TG 插件 | `tg-filter-only-registered` | components/TgFilterPanel.tsx:1163 | 待验 | BUG-1280「只看已入库」标题栏开关，登记态过滤；M17 与「只看缺失」互斥排他 |
| TG 插件 | `tg-filter-registered-unsupported` | components/TgFilterPanel.tsx:1231 | 待验 | BUG-1280 M17 旧后端缺 registered 字段的版本错配告警，禁静默筛空 |
| TG 插件 | `tg-filter-cache-add-rule` | components/TgPanel.tsx:6313 | 待验 |  |
| TG 插件 | `tg-filter-cache-add-rule-row` | components/TgPanel.tsx:6307 | 待验 |  |
| TG 插件 | `tg-filter-cache-body` | components/TgPanel.tsx:5511 | 待验 |  |
| TG 插件 | `tg-filter-cache-cancel` | components/TgPanel.tsx:6412 | 待验 |  |
| TG 插件 | `tg-filter-cache-content-type` | components/TgPanel.tsx:5688 | 待验 |  |
| TG 插件 | `tg-filter-cache-dialog` | components/TgPanel.tsx:5453 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup` | components/TgPanel.tsx:6246 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-hint` | components/TgPanel.tsx:6526 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-new` | components/TgPanel.tsx:6270 | 待验 |  |
| TG 插件 | `tg-filter-cache-dup-use` | components/TgPanel.tsx:6261 | 待验 |  |
| TG 插件 | `tg-filter-cache-empty` | components/TgPanel.tsx:5594 | 待验 |  |
| TG 插件 | `tg-filter-cache-episode-mode` | components/TgPanel.tsx:6134 | 待验 |  |
| TG 插件 | `tg-filter-cache-episode-row` | components/TgPanel.tsx:6109 | 待验 |  |
| TG 插件 | `tg-filter-cache-episode-target` | components/TgPanel.tsx:6120 | 待验 |  |
| TG 插件 | `tg-filter-cache-error` | components/TgPanel.tsx:6279 | 待验 |  |
| TG 插件 | `tg-filter-cache-footer` | components/TgPanel.tsx:6405 | 待验 |  |
| TG 插件 | `tg-filter-cache-forecast` | components/TgPanel.tsx:5896 | 待验 | 已并入顺序区（BUG-900 去重），原编号区段落移除 |
| TG 插件 | `tg-filter-cache-header` | components/TgPanel.tsx:5457 | 待验 |  |
| TG 插件 | `tg-filter-cache-memory` | components/TgPanel.tsx:5480 | 待验 |  |
| TG 插件 | `tg-filter-cache-meta` | components/TgPanel.tsx:5465 | 待验 |  |
| TG 插件 | `tg-filter-cache-name` | components/TgPanel.tsx:5504 | 待验 |  |
| TG 插件 | `tg-filter-cache-num-*` | components/TgPanel.tsx:6202 | 待验 | 集编号方式三选（展开态）；BUG-900 起默认自动推断并折叠，仅歧义或用户点「自定义 ▾」才展开 |
| TG 插件 | `tg-filter-cache-num-advanced` | components/TgPanel.tsx:6176 | 待验 | 编号方式「自定义 ▾」展开按钮（折叠态）；点击填入推断模式并展开 |
| TG 插件 | `tg-filter-cache-num-advanced-block` | components/TgPanel.tsx:6185 | 待验 |  |
| TG 插件 | `tg-filter-cache-num-collapse` | components/TgPanel.tsx:6159 | 待验 | 编号方式「收起 ▴」按钮（展开且非歧义时）；点击恢复自动推断 |
| TG 插件 | `tg-filter-cache-num-start` | components/TgPanel.tsx:6222 | 待验 | 自定义起始集号输入（展开且选 custom 时出现） |
| TG 插件 | `tg-filter-cache-numbering` | components/TgPanel.tsx:6018 | 待验 | 已并入「入库编排」块（`tg-filter-cache-order`）内，为无边框子区；常驻不随视频有无消失（BUG-900 合并顺序区与编号区） |
| TG 插件 | `tg-filter-cache-order` | components/TgPanel.tsx:5866 | 待验 | BUG-900 起为「入库编排」合并块容器（含顺序列表 + 落位预测 + `tg-filter-cache-numbering` 子区）；无边框内部子区均归入此块 |
| TG 插件 | `tg-filter-cache-order-anomaly-*` | components/TgPanel.tsx:5944 | 待验 |  |
| TG 插件 | `tg-filter-cache-order-ep-*` | components/TgPanel.tsx:5980 | 待验 |  |
| TG 插件 | `tg-filter-cache-order-ep-input-*` | components/TgPanel.tsx:5966 | 待验 |  |
| TG 插件 | `tg-filter-cache-order-row` | components/TgPanel.tsx:5922 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename` | components/TgPanel.tsx:5673 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-input` | components/TgPanel.tsx:5651 | 待验 |  |
| TG 插件 | `tg-filter-cache-rename-save` | components/TgPanel.tsx:5659 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-clear` | components/TgPanel.tsx:6391 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-done` | components/TgPanel.tsx:6380 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-edit` | components/TgPanel.tsx:6344 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keyword` | components/TgPanel.tsx:6368 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keyword-display` | components/TgPanel.tsx:6327 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keyword-input` | components/TgPanel.tsx:6358 | 待验 |  |
| TG 插件 | `tg-filter-cache-rule-keywords` | components/TgPanel.tsx:6322 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-custom` | components/TgPanel.tsx:6072 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-mode-*` | components/TgPanel.tsx:6054 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-row` | components/TgPanel.tsx:6030 | 待验 |  |
| TG 插件 | `tg-filter-cache-season-target` | components/TgPanel.tsx:6077 | 待验 |  |
| TG 插件 | `tg-filter-cache-series` | components/TgPanel.tsx:5622 | 待验 |  |
| TG 插件 | `tg-filter-cache-submit` | components/TgPanel.tsx:6421 | 待验 |  |
| TG 插件 | `tg-filter-cache-target` | components/TgPanel.tsx:6294 | 待验 |  |
| TG 插件 | `tg-filter-cache-token` | components/TgPanel.tsx:5555 | 待验 |  |
| TG 插件 | `tg-filter-cache-token-clear` | components/TgPanel.tsx:5576 | 待验 |  |
| TG 插件 | `tg-filter-cache-tokens` | components/TgPanel.tsx:5519 | 待验 |  |
| TG 插件 | `tg-filter-chip` | components/TgPanel.tsx:3410 | 待验 |  |
| TG 插件 | `tg-filter-dialog` | components/TgPanel.tsx:3258 | 待验 |  |
| TG 插件 | `tg-filter-done` | components/TgPanel.tsx:3523 | 待验 |  |
| TG 插件 | `tg-filter-done-badge` | components/TgPanel.tsx:3460 | 待验 |  |
| TG 插件 | `tg-filter-listening-badge` | components/TgPanel.tsx:3776 | 待验 |  |
| TG 插件 | `tg-filter-edit` | components/TgPanel.tsx:3508 | 待验 |  |
| TG 插件 | `tg-filter-edit-dialog` | components/TgPanel.tsx:3192 | 待验 |  |
| TG 插件 | `tg-filter-edit-hint` | components/TgPanel.tsx:3228 | 待验 |  |
| TG 插件 | `tg-filter-edit-keyword` | components/TgPanel.tsx:3224 | 待验 |  |
| TG 插件 | `tg-filter-edit-label` | components/TgPanel.tsx:3210 | 待验 |  |
| TG 插件 | `tg-filter-edit-save` | components/TgPanel.tsx:3247 | 待验 |  |
| TG 插件 | `tg-filter-error` | components/TgFilterPanel.tsx:731 | 待验 |  |
| TG 插件 | `tg-filter-hits` | components/TgFilterPanel.tsx:723 | 待验 |  |
| TG 插件 | `tg-filter-hits-count` | components/TgPanel.tsx:3444 | 待验 |  |
| TG 插件 | `tg-filter-ingest` | components/TgFilterPanel.tsx:1023 | 待验 |  |
| TG 插件 | `tg-filter-input` | components/TgPanel.tsx:3274 | 待验 |  |
| TG 插件 | `tg-filter-label-input` | components/TgPanel.tsx:3286 | 待验 |  |
| TG 插件 | `tg-filter-list` | components/TgPanel.tsx:3344 | 待验 |  |
| TG 插件 | `tg-filter-load-more` | components/TgFilterPanel.tsx:991 | 待验 |  |
| TG 插件 | `tg-filter-member` | components/TgFilterPanel.tsx:904 | 待验 |  |
| TG 插件 | `tg-filter-members` | components/TgFilterPanel.tsx:871 | 待验 |  |
| TG 插件 | `tg-filter-new` | components/TgPanel.tsx:3169 | 待验 |  |
| TG 插件 | `tg-filter-new-badge` | components/TgPanel.tsx:3427 | 待验 |  |
| TG 插件 | `tg-filter-read-badge` | components/TgPanel.tsx:3728 | 待验 |  |
| TG 插件 | `tg-filter-notice` | components/TgFilterPanel.tsx:1031 | 待验 |  |
| TG 插件 | `tg-filter-panel` | components/TgFilterPanel.tsx:696 | 待验 |  |
| TG 插件 | `tg-filter-reingest` | components/TgFilterPanel.tsx:1309 | 待验 | BUG-1109 复报：部分登记也显示，只重归已登记成员 |  |
| TG 插件 | `tg-filter-repair-ingest` | components/TgFilterPanel.tsx:1319 | 待验 | BUG-1109 复报：零登记但有缓存字节时的纠错出口 |  |
| TG 插件 | `tg-filter-reingest-confirm` | components/TgFilterPanel.tsx:1067 | 待验 |  |
| TG 插件 | `tg-filter-reingest-target` | components/TgFilterPanel.tsx:1053 | OK | BUG-1109 · N1: 修正归属弹窗的目标剧集展示，CDP 断言真实可见文本 |
| TG 插件 | `tg-filter-remove` | components/TgPanel.tsx:3541 | 待验 |  |
| TG 插件 | `tg-filter-row` | components/TgPanel.tsx:3377 | 待验 |  |
| TG 插件 | `tg-filter-row-actions` | components/TgPanel.tsx:3486 | 待验 |  |
| TG 插件 | `tg-filter-scope-hint` | components/TgPanel.tsx:3336 | 待验 |  |
| TG 插件 | `tg-filter-search` | components/TgPanel.tsx:3325 | 待验 |  |
| TG 插件 | `tg-filter-search-toggle` | components/TgPanel.tsx:3146 | 待验 |  |
| TG 插件 | `tg-filter-select-all` | components/TgFilterPanel.tsx:1005 | 待验 |  |
| TG 插件 | `tg-filter-selected-count` | components/TgFilterPanel.tsx:1014 | 待验 |  |
| TG 插件 | `tg-filter-submitted` | components/TgFilterPanel.tsx:803 | 待验 |  |
| TG 插件 | `tg-global-search-searching` | components/TgGlobalSearch.tsx:89 | 待验 |  |
| TG 插件 | `tg-group-channel-open` | components/TgPanel.tsx:3947 | 待验 |  |
| TG 插件 | `tg-group-row` | components/TgPanel.tsx:3610 | 待验 |  |
| TG 插件 | `tg-group-search-scope` | components/TgPanel.tsx:3909 | 待验 |  |
| TG 插件 | `tg-history-close` | components/TgPanel.tsx:3683 | 待验 |  |
| TG 插件 | `tg-history-done-badge` | components/TgPanel.tsx:3711 | 待验 |  |
| TG 插件 | `tg-history-empty` | components/TgPanel.tsx:3692 | 待验 |  |
| TG 插件 | `tg-history-overlay` | components/TgPanel.tsx:3667 | 待验 |  |
| TG 插件 | `tg-history-relisten` | components/TgPanel.tsx:3725 | 待验 |  |
| TG 插件 | `tg-history-row` | components/TgPanel.tsx:3701 | 待验 |  |
| TG 插件 | `tg-link-embed` | components/TgPanel.tsx:4499 | 待验 |  |
| TG 插件 | `tg-located-pin` | components/TgPanel.tsx:4164 | 待验 |  |
| TG 插件 | `tg-locating` | components/TgPanel.tsx:4140 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bar` | components/TgPanel.tsx:2875 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-bounds` | components/TgPanel.tsx:2822 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-cancel` | components/TgPanel.tsx:2809 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-close` | components/TgPanel.tsx:2944 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-date` | components/TgPanel.tsx:2930 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-days` | components/TgPanel.tsx:2843 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-done` | components/TgPanel.tsx:2859 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-form` | components/TgPanel.tsx:2912 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-last` | components/TgPanel.tsx:2899 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-latest` | components/TgPanel.tsx:2867 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-open` | components/TgPanel.tsx:2701 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-progress` | components/TgPanel.tsx:2793 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reached` | components/TgPanel.tsx:2829 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-reading` | components/TgPanel.tsx:2852 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-remaining` | components/TgPanel.tsx:2835 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-start` | components/TgPanel.tsx:2957 | 待验 |  |
| TG 插件 | `tg-monitor-backfill-target` | components/TgPanel.tsx:2826 | 待验 |  |
| TG 插件 | `tg-monitor-list` | components/TgPanel.tsx:2652 | 待验 |  |
| TG 插件 | `tg-monitor-new-badge` | components/TgPanel.tsx:2687 | 待验 |  |
| TG 插件 | `tg-monitor-overlay` | components/TgPanel.tsx:3650 | 待验 |  |
| TG 插件 | `tg-monitor-pause` | components/TgPanel.tsx:2897 | 待验 |  |
| TG 插件 | `tg-monitor-paused-badge` | components/TgPanel.tsx:2865 | 待验 |  |
| TG 插件 | `tg-monitor-row` | components/TgPanel.tsx:2672 | 待验 |  |
| TG 插件 | `tg-monitor-row-switch-slot` | components/TgPanel.tsx:2732 | 待验 |  |
| TG 插件 | `tg-onboard-bind` | domains/tg/TgOnboarding.tsx:183 | 待验 |  |
| TG 插件 | `tg-onboard-diag` | domains/tg/TgOnboarding.tsx:137 | 待验 |  |
| TG 插件 | `tg-onboard-diag-copy` | domains/tg/TgOnboarding.tsx:142 | 待验 |  |
| TG 插件 | `tg-onboard-enable` | domains/tg/TgOnboarding.tsx:167 | 待验 |  |
| TG 插件 | `tg-onboard-last-error` | domains/tg/TgOnboarding.tsx:154 | 待验 |  |
| TG 插件 | `tg-panel-broken` | components/TgPanel.tsx:3011 | 待验 |  |
| TG 插件 | `tg-panel-broken-title` | components/TgPanel.tsx:3013 | 待验 |  |
| TG 插件 | `tg-panel-root` | components/TgPanel.tsx:2979 | 待验 |  |
| TG 插件 | `tg-retry` | components/TgPanel.tsx:3032 | 待验 |  |
| TG 插件 | `tg-retry-hint` | components/TgPanel.tsx:3038 | 待验 |  |
| TG 插件 | `tg-search-result-keyword` | components/TgPanel.tsx:3778 | 待验 |  |
| TG 插件 | `tg-search-result-title` | components/TgPanel.tsx:3771 | 待验 |  |
| TG 插件 | `tg-tag-filter-bar` | components/TgPanel.tsx:4109 | 待验 |  |
| TG 插件 | `tg-tag-filter-clear` | components/TgPanel.tsx:4119 | 待验 |  |
| 下载 | `add-dialog-cdn-accel` | domains/download/AddDownloadDialog.tsx:313 | 待验 |  |
| 下载 | `add-dialog-cdn-builtin-source` | domains/download/AddDownloadDialog.tsx:364 | 待验 |  |
| 下载 | `add-dialog-cdn-empty` | domains/download/AddDownloadDialog.tsx:409 | 待验 |  |
| 下载 | `add-dialog-cdn-mode-*` | domains/download/AddDownloadDialog.tsx:346 | 待验 |  |
| 下载 | `add-dialog-cdn-source` | domains/download/AddDownloadDialog.tsx:380 | 待验 |  |
| 下载 | `add-dialog-proxy-badge` | domains/download/AddDownloadDialog.tsx:286 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py B11; engine downloadMode derived（总开关关 ⇒ 直连，不谎报全局）; 06-add-dialog-badge.png CDP shot |
| 下载 | `add-dialog-proxy-source` | domains/download/AddDownloadDialog.tsx:276 | OK | BUG-935 v5 · scripts/verify_bug935_proxy_split.py B11; engine downloadMode derived（总开关关 ⇒ 直连，不谎报全局）; 06-add-dialog-badge.png CDP shot |
| 下载 | `add-dialog-start` | domains/download/AddDownloadDialog.tsx:424 | 待验 |  |
| 下载 | `dl-batch-cancel` | domains/download/DownloadPanel.tsx:507 | 待验 |  |
| 下载 | `dl-batch-cancelable` | domains/download/DownloadPanel.tsx:516 | 待验 |  |
| 下载 | `dl-batch-clear` | domains/download/DownloadPanel.tsx:467 | 待验 |  |
| 下载 | `dl-batch-retry` | domains/download/DownloadPanel.tsx:482 | 待验 |  |
| 下载 | `dl-batch-retryable` | domains/download/DownloadPanel.tsx:491 | 待验 |  |
| 下载 | `dl-tg-unavailable` | domains/download/DownloadPanel.tsx:529 | 待验 |  |
| 下载 | `download-integrity` | domains/download/DownloadDetailSheet.tsx:197 | 待验 |  |
| 下载 | `download-item-stamp` | domains/download/DownloadItem.tsx:210 | 待验 |  |
| 下载 | `ingest-detail-sheet` | domains/download/IngestDetailSheet.tsx:392 | NG | BUG-666 · N1 行为错：点遮罩即关，勾选与批量选择丢失 |
| 下载 | `ingest-detail-sheet-close` | domains/download/IngestDetailSheet.tsx:417 | 待验 |  |
| 下载 | `ingest-group-bytes` | domains/download/IngestGroupRow.tsx:349 | 待验 |  |
| 下载 | `ingest-group-interrupted-reason` | domains/download/IngestGroupRow.tsx:374 | 待验 |  |
| 下载 | `ingest-group-origin` | domains/download/IngestGroupRow.tsx:268 | 待验 |  |
| 下载 | `ingest-group-origin-ext` | domains/download/IngestGroupRow.tsx:280 | 待验 |  |
| 下载 | `ingest-group-prioritized` | domains/download/IngestGroupRow.tsx:300 | 待验 |  |
| 下载 | `ingest-group-progress` | domains/download/IngestGroupRow.tsx:345 | 待验 |  |
| 下载 | `ingest-group-runs` | domains/download/IngestGroupRow.tsx:309 | 待验 |  |
| 下载 | `ingest-sheet-bulk-bar` | domains/download/IngestDetailSheet.tsx:939 | 待验 |  |
| 下载 | `ingest-sheet-col-date` | domains/download/IngestDetailSheet.tsx:607 | 待验 |  |
| 下载 | `ingest-sheet-col-kind` | domains/download/IngestDetailSheet.tsx:602 | 待验 |  |
| 下载 | `ingest-sheet-col-name` | domains/download/IngestDetailSheet.tsx:603 | 待验 |  |
| 下载 | `ingest-sheet-col-progress` | domains/download/IngestDetailSheet.tsx:608 | 待验 |  |
| 下载 | `ingest-sheet-col-size` | domains/download/IngestDetailSheet.tsx:604 | 待验 |  |
| 下载 | `ingest-sheet-col-state` | domains/download/IngestDetailSheet.tsx:611 | 待验 |  |
| 下载 | `ingest-sheet-count` | domains/download/IngestDetailSheet.tsx:427 | 待验 |  |
| 下载 | `ingest-sheet-download-selected` | domains/download/IngestDetailSheet.tsx:970 | 待验 |  |
| 下载 | `ingest-sheet-entries` | domains/download/IngestDetailSheet.tsx:613 | 待验 |  |
| 下载 | `ingest-sheet-entry` | domains/download/IngestDetailSheet.tsx:793 | 待验 |  |
| 下载 | `ingest-sheet-entry-counts` | domains/download/IngestDetailSheet.tsx:519 | 待验 |  |
| 下载 | `ingest-sheet-entry-date` | domains/download/IngestDetailSheet.tsx:862 | 待验 |  |
| 下载 | `ingest-sheet-entry-header` | domains/download/IngestDetailSheet.tsx:576 | 待验 |  |
| 下载 | `ingest-sheet-entry-kind` | domains/download/IngestDetailSheet.tsx:823 | 待验 |  |
| 下载 | `ingest-sheet-entry-progress` | domains/download/IngestDetailSheet.tsx:873 | 待验 |  |
| 下载 | `ingest-sheet-entry-size` | domains/download/IngestDetailSheet.tsx:846 | 待验 |  |
| 下载 | `ingest-sheet-entry-state` | domains/download/IngestDetailSheet.tsx:890 | 待验 |  |
| 下载 | `ingest-sheet-entry-title` | domains/download/IngestDetailSheet.tsx:837 | 待验 |  |
| 下载 | `ingest-sheet-help` | domains/download/IngestDetailSheet.tsx:549 | 待验 |  |
| 下载 | `ingest-sheet-help-panel` | domains/download/IngestDetailSheet.tsx:556 | 待验 |  |
| 下载 | `ingest-sheet-history` | domains/download/IngestDetailSheet.tsx:907 | 待验 |  |
| 下载 | `ingest-sheet-history-item` | domains/download/IngestDetailSheet.tsx:912 | 待验 |  |
| 下载 | `ingest-sheet-select-all` | domains/download/IngestDetailSheet.tsx:587 | 待验 |  |
| 外壳 | `boot-gate` | shell/BootGate.tsx:162 | 待验 |  |
| 外壳 | `boot-gate-error` | shell/BootGate.tsx:190 | 待验 |  |
| 外壳 | `boot-gate-error-detail` | shell/BootGate.tsx:196 | 待验 |  |
| 外壳 | `boot-gate-retry` | shell/BootGate.tsx:204 | 待验 |  |
| 外壳 | `boot-gate-starting` | shell/BootGate.tsx:183 | 待验 |  |
| 外壳 | `boot-skeleton` | shell/BootGate.tsx:76 | 待验 |  |
| 外壳 | `context-bar` | shell/ContextBar.tsx:345 | 待验 |  |
| 外壳 | `context-bar-header` | shell/MainLayout.tsx:493 | 待验 |  |
| 外壳 | `context-bar-sub` | shell/ContextBar.tsx:273 | 待验 |  |
| 外壳 | `context-new-download` | shell/ContextBarActions.tsx:49 | OK | BUG-935 · shot_bug935_proxy.cjs 06 shot（对话框徽标）; nav by testid |
| 外壳 | `download-chevron` | shell/Sidebar.tsx:408 | 待验 |  |
| 外壳 | `engine-status-close` | shell/EngineStatusPopover.tsx:139 | 待验 |  |
| 外壳 | `engine-status-contract` | shell/EngineStatusPopover.tsx:178 | 待验 |  |
| 外壳 | `engine-status-contract-missing` | shell/EngineStatusPopover.tsx:195 | 待验 |  |
| 外壳 | `engine-status-daemon` | shell/EngineStatusPopover.tsx:155 | 待验 |  |
| 外壳 | `engine-status-error` | shell/EngineStatusPopover.tsx:147 | 待验 |  |
| 外壳 | `engine-status-identity` | shell/EngineStatusPopover.tsx:206 | 待验 |  |
| 外壳 | `engine-status-overlay` | shell/EngineStatusPopover.tsx:120 | 待验 |  |
| 外壳 | `engine-status-plugin` | shell/EngineStatusPopover.tsx:228 | 待验 |  |
| 外壳 | `engine-status-popover` | shell/EngineStatusPopover.tsx:127 | 待验 |  |
| 外壳 | `files-chevron` | shell/Sidebar.tsx:324 | 待验 |  |
| 外壳 | `files-filter-chip-remove-*` | shell/FilesGlobalSearch.tsx:147 | 待验 |  |
| 外壳 | `files-search-chips` | shell/FilesGlobalSearch.tsx:132 | 待验 |  |
| 外壳 | `files-status-bar` | shell/LibraryReadout.tsx:34 | 待验 |  |
| 外壳 | `global-refresh` | shell/MainLayout.tsx:518 | 待验 |  |
| 外壳 | `ingest-plugin-*` | shell/IngestPopover.tsx:101 | 待验 |  |
| 外壳 | `ingest-plugin-list` | shell/IngestPopover.tsx:96 | 待验 |  |
| 外壳 | `ingest-popover` | shell/IngestPopover.tsx:54 | 待验 |  |
| 外壳 | `ingest-popover-close` | shell/IngestPopover.tsx:66 | 待验 |  |
| 外壳 | `ingest-popover-empty` | shell/IngestPopover.tsx:92 | 待验 |  |
| 外壳 | `ingest-popover-open-download` | shell/IngestPopover.tsx:165 | 待验 |  |
| 外壳 | `ingest-popover-overlay` | shell/IngestPopover.tsx:48 | 待验 |  |
| 外壳 | `ingest-popover-unavailable` | shell/IngestPopover.tsx:83 | 待验 |  |
| 外壳 | `nav-child-*` | shell/Sidebar.tsx:361 | 待验 |  |
| 外壳 | `nav-child-cat-video` | shell/Sidebar.tsx:344 | 待验 |  |
| 外壳 | `nav-child-dl-*` | shell/Sidebar.tsx:422 | 待验 |  |
| 外壳 | `nav-child-lib-favorites` | shell/Sidebar.tsx:517 | OK | 真栈 CDP：accept_p0_queue_fav_word.cjs C1b/C2 PASS（data-active 翻转、墙 97→2 张收藏卡）；BUG-905 |
| 外壳 | `nav-download` | shell/Sidebar.tsx:384 | 待验 |  |
| 外壳 | `nav-download-row` | shell/Sidebar.tsx:391 | 待验 |  |
| 外壳 | `nav-files` | shell/Sidebar.tsx:300 | 待验 |  |
| 外壳 | `nav-files-row` | shell/Sidebar.tsx:307 | 待验 |  |
| 外壳 | `nav-plugins-row` | shell/Sidebar.tsx:544 | OK | 真栈 CDP：verify_bug1185_sidebar_row_uniformity.cjs 32/32，反向变异 R2/R6 判红；BUG-1185 |
| 外壳 | `nav-plugin-*` | shell/Sidebar.tsx:590 | 待验 |  |
| 外壳 | `nav-series` | shell/Sidebar.tsx:474 | 待验 |  |
| 外壳 | `nav-series-row` | shell/Sidebar.tsx:484 | 待验 |  |
| 外壳 | `nav-settings` | shell/Sidebar.tsx:619 | 待验 |  |
| 外壳 | `nav-share` | shell/Sidebar.tsx:603 | 待验 |  |
| 外壳 | `nav-tg` | shell/Sidebar.tsx:556 | 待验 |  |
| 外壳 | `nav-transcode` | shell/Sidebar.tsx:566 | 待验 |  |
| 外壳 | `notification-badge` | shell/NotificationCenter.tsx:78 | 待验 |  |
| 外壳 | `notification-bell` | shell/NotificationCenter.tsx:72 | 待验 |  |
| 外壳 | `notification-clear` | shell/NotificationCenter.tsx:102 | 待验 |  |
| 外壳 | `notification-empty` | shell/NotificationCenter.tsx:127 | 待验 |  |
| 外壳 | `notification-list` | shell/NotificationCenter.tsx:89 | 待验 |  |
| 外壳 | `notification-panel-close` | shell/NotificationCenter.tsx:117 | 待验 |  |
| 外壳 | `notification-row` | shell/NotificationCenter.tsx:236 | 待验 |  |
| 外壳 | `notification-row-dismiss` | shell/NotificationCenter.tsx:263 | 待验 |  |
| 外壳 | `notification-toast` | shell/NotificationCenter.tsx:175 | 待验 |  |
| 外壳 | `notification-toast-close` | shell/NotificationCenter.tsx:190 | 待验 |  |
| 外壳 | `notification-toast-copy` | shell/NotificationCenter.tsx:222 | 待验 |  |
| 外壳 | `notification-toast-time` | shell/NotificationCenter.tsx:196 | 待验 |  |
| 外壳 | `page-filter` | shell/PageTemplate.tsx:91 | 待验 |  |
| 外壳 | `page-primary-action` | shell/ContextBarSeriesActions.tsx:67 | NG | BUG-681 · N2 层级错：媒体库私有动作挂在全局顶栏，归属规则没有落点（series 域继承而来） |
| 外壳 | `page-primary-action` | shell/PageTemplate.tsx:96 | 待验 |  |
| 外壳 | `page-secondary-info` | shell/LibraryReadout.tsx:37 | 待验 |  |
| 外壳 | `page-secondary-info` | shell/PageTemplate.tsx:86 | 待验 |  |
| 外壳 | `page-template-header` | shell/PageTemplate.tsx:81 | 待验 |  |
| 外壳 | `page-title` | shell/ContextBar.tsx:257 | 待验 |  |
| 外壳 | `page-title` | shell/PageTemplate.tsx:82 | 待验 |  |
| 外壳 | `plugin-action-*` | shell/TemplateRenderer.tsx:380 | 待验 |  |
| 外壳 | `plugin-action-result` | shell/TemplateRenderer.tsx:273 | OK | BUG-1107 · N1: 插件动作完成后的可见状态出口，CDP 断言真实可见文本 |
| 外壳 | `plugin-cell-*` | shell/TemplateRenderer.tsx:369 | 待验 |  |
| 外壳 | `plugin-dashboard` | shell/TemplateRenderer.tsx:598 | 待验 |  |
| 外壳 | `plugin-detail` | shell/TemplateRenderer.tsx:436 | 待验 |  |
| 外壳 | `plugin-field-*` | shell/TemplateRenderer.tsx:441 | 待验 |  |
| 外壳 | `plugin-form` | shell/TemplateRenderer.tsx:505 | 待验 |  |
| 外壳 | `plugin-loading` | shell/TemplateRenderer.tsx:280 | 待验 |  |
| 外壳 | `plugin-page-*` | shell/TemplateRenderer.tsx:253 | 待验 |  |
| 外壳 | `plugin-page-loading` | shell/PluginPage.tsx:97 | 待验 |  |
| 外壳 | `plugin-page-tab-*` | shell/PluginPage.tsx:80 | 待验 |  |
| 外壳 | `plugin-page-tabs` | shell/PluginPage.tsx:75 | 待验 |  |
| 外壳 | `plugin-page-title` | shell/TemplateRenderer.tsx:255 | 待验 |  |
| 外壳 | `plugin-row` | shell/TemplateRenderer.tsx:359 | 待验 |  |
| 外壳 | `plugin-status-pill` | shell/PluginStatusPill.tsx:73 | 待验 |  |
| 外壳 | `plugin-submit` | shell/TemplateRenderer.tsx:572 | 待验 |  |
| 外壳 | `plugin-table` | shell/TemplateRenderer.tsx:338 | 待验 |  |
| 外壳 | `plugin-tile-*` | shell/TemplateRenderer.tsx:604 | 待验 |  |
| 外壳 | `restart-plugin-action` | shell/PluginStatusPill.tsx:98 | 待验 |  |
| 外壳 | `series-back` | shell/ContextBar.tsx:241 | 待验 |  |
| 外壳 | `series-chevron` | shell/Sidebar.tsx:503 | 待验 |  |
| 外壳 | `sidebar-nav` | shell/Sidebar.tsx:290 | 待验 |  |
| 外壳 | `statusbar` | shell/ContextBar.tsx:31 | 待验 |  |
| 外壳 | `statusbar` | shell/ContextBarStatus.tsx:5 | 待验 |  |
| 外壳 | `statusbar` | shell/MainLayout.tsx:635 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-conn` | shell/MainLayout.tsx:707 | NG | BUG-682 · N2 层级错：底栏跨模块显示 TG 入库状态；连接状态不可点，看不到插件与 daemon 三级 |
| 外壳 | `statusbar-debug` | shell/StatusBarDebug.tsx:106 | 待验 |  |
| 外壳 | `statusbar-debug-close` | shell/StatusBarDebug.tsx:120 | 待验 |  |
| 外壳 | `statusbar-debug-refresh` | shell/StatusBarDebug.tsx:160 | 待验 |  |
| 外壳 | `statusbar-debug-section-*` | shell/StatusBarDebug.tsx:206 | 待验 |  |
| 外壳 | `tg-history-count` | shell/ContextBar.tsx:105 | 待验 |  |
| 外壳 | `tg-history-menu` | shell/ContextBar.tsx:88 | 待验 |  |
| 外壳 | `tg-monitor-menu` | shell/ContextBar.tsx:52 | 待验 |  |
| 外壳 | `viewer-host` | shell/MainLayout.tsx:435 | 待验 |  |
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
| 其它 | `dialog-close` | components/ui/dialog.tsx:41 | 待验 |  |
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
| 其它 | `guest-cat-*` | guest.tsx:277 | 待验 |  |
| 其它 | `guest-error` | guest.tsx:378 | 待验 |  |
| 其它 | `guest-grid` | guest.tsx:330 | 待验 |  |
| 其它 | `guest-item` | guest.tsx:364 | 待验 |  |
| 其它 | `guest-load-state` | guest.tsx:324 | 待验 |  |
| 其它 | `guest-loading` | guest.tsx:377 | 待验 |  |
| 其它 | `guest-search` | guest.tsx:302 | 待验 |  |
| 其它 | `guest-search-submit` | guest.tsx:309 | 待验 |  |
| 其它 | `guest-sentinel` | guest.tsx:376 | 待验 |  |
| 其它 | `guest-series-card` | guest.tsx:335 | 待验 |  |
| 其它 | `guest-series-open` | guest.tsx:349 | 待验 |  |
| 其它 | `guest-series-play` | guest.tsx:338 | 待验 |  |
| 其它 | `guest-sort` | guest.tsx:313 | 待验 |  |
| 其它 | `guest-token-clear` | guest.tsx:289 | 待验 |  |
| 其它 | `guest-token-error` | guest.tsx:221 | 待验 |  |
| 其它 | `guest-token-input` | guest.tsx:197 | 待验 |  |
| 其它 | `guest-token-submit` | guest.tsx:213 | 待验 |  |
| 其它 | `guest-viewer` | guest.tsx:382 | 待验 |  |
| 其它 | `guest-viewer-close` | guest.tsx:391 | 待验 |  |
| 其它 | `guest-viewer-media` | guest.tsx:395 | 待验 |  |
| 其它 | `guest-viewer-next` | guest.tsx:410 | 待验 |  |
| 其它 | `guest-viewer-prev` | guest.tsx:409 | 待验 |  |
| 其它 | `guest-viewer-stage` | guest.tsx:388 | 待验 |  |
| 其它 | `settings-playback-compat-card` | components/PlaybackCompatStatus.tsx:67 | 待验 |  |
| 其它 | `settings-playback-compat-probe` | components/PlaybackCompatStatus.tsx:87 | 待验 |  |
| 其它 | `settings-playback-compat-result` | components/PlaybackCompatStatus.tsx:95 | 待验 |  |
| 其它 | `share-action-error` | domains/share/SharePanel.tsx:89 | 待验 |  |
| 其它 | `share-confirm-accept` | domains/share/ShareConfirmDialog.tsx:55 | 待验 |  |
| 其它 | `share-confirm-cancel` | domains/share/ShareConfirmDialog.tsx:46 | 待验 |  |
| 其它 | `share-confirm-panel` | domains/share/ShareConfirmDialog.tsx:32 | 待验 |  |
| 其它 | `share-copy-invite` | domains/share/SharePanel.tsx:159 | 待验 |  |
| 其它 | `share-copy-token` | domains/share/SharePanel.tsx:233 | 待验 |  |
| 其它 | `share-copy-url` | domains/share/SharePanel.tsx:144 | 待验 |  |
| 其它 | `share-empty-events` | domains/share/SharePanel.tsx:271 | 待验 |  |
| 其它 | `share-error` | domains/share/SharePanel.tsx:70 | 待验 |  |
| 其它 | `share-firewall` | domains/share/SharePanel.tsx:482 | 待验 |  |
| 其它 | `share-firewall-allow` | domains/share/SharePanel.tsx:498 | 待验 |  |
| 其它 | `share-go-settings` | domains/share/SharePanel.tsx:118 | 待验 |  |
| 其它 | `share-iface-retry` | domains/share/SharePanel.tsx:426 | 待验 |  |
| 其它 | `share-port` | domains/share/SharePanel.tsx:444 | 待验 |  |
| 其它 | `share-refresh-events` | domains/share/SharePanel.tsx:264 | 待验 |  |
| 其它 | `share-retry` | domains/share/SharePanel.tsx:79 | 待验 |  |
| 其它 | `share-reveal-token` | domains/share/SharePanel.tsx:206 | 待验 |  |
| 其它 | `share-rotate-token` | domains/share/SharePanel.tsx:215 | 待验 |  |
| 其它 | `share-save` | domains/share/SharePanel.tsx:452 | 待验 |  |
| 其它 | `share-settings-action-error` | components/ShareSettings.tsx:74 | 待验 |  |
| 其它 | `share-settings-error` | components/ShareSettings.tsx:58 | 待验 |  |
| 其它 | `share-settings-go-share` | components/ShareSettings.tsx:99 | 待验 |  |
| 其它 | `share-settings-retry` | components/ShareSettings.tsx:66 | 待验 |  |
| 其它 | `share-settings-row` | components/ShareSettings.tsx:81 | 待验 |  |
| 其它 | `share-settings-switch` | components/ShareSettings.tsx:90 | 待验 |  |
| 其它 | `share-status-badge` | domains/share/SharePanel.tsx:61 | 待验 |  |
| 其它 | `share-token-note` | domains/share/SharePanel.tsx:247 | 待验 |  |
| 其它 | `share-token-value` | domains/share/SharePanel.tsx:224 | 待验 |  |
| 其它 | `share-url` | domains/share/SharePanel.tsx:136 | 待验 |  |
| 其它 | `tg-account-card` | components/AccountsPanel.tsx:184 | 待验 |  |
| 其它 | `tg-accounts-banner` | components/AccountsPanel.tsx:219 | 待验 |  |
| 其它 | `tg-accounts-banner-title` | components/AccountsPanel.tsx:221 | 待验 |  |
| 其它 | `tg-accounts-disabled-hint` | components/AccountsPanel.tsx:175 | 待验 |  |
| 其它 | `tg-bubble-shell` | components/tg/TgMediaCard.tsx:104 | 待验 |  |
| 其它 | `tg-hit-item-bytes` | components/tg/TgHitUnit.tsx:118 | 待验 |  |
| 其它 | `tg-link-group-tag` | components/tg/TgMediaCard.tsx:291 | 待验 |  |
| 其它 | `tg-thumb` | components/tg/TgThumb.tsx:72 | 待验 |  |
| 其它 | `transcode-actions-row` | domains/plugins/TranscodePanel.tsx:435 | 待验 |  |
| 其它 | `transcode-clear-finished` | domains/plugins/TranscodePanel.tsx:455 | 待验 |  |
| 其它 | `transcode-command` | domains/plugins/TranscodePanel.tsx:787 | 待验 |  |
| 其它 | `transcode-concurrency` | domains/plugins/TranscodePanel.tsx:469 | 待验 |  |
| 其它 | `transcode-error` | domains/plugins/TranscodePanel.tsx:591 | 待验 |  |
| 其它 | `transcode-ffmpeg-path` | domains/plugins/TranscodePanel.tsx:802 | 待验 |  |
| 其它 | `transcode-ffmpeg-version` | domains/plugins/TranscodePanel.tsx:796 | 待验 |  |
| 其它 | `transcode-job-*` | domains/plugins/TranscodePanel.tsx:1048 | 待验 |  |
| 其它 | `transcode-job-cancel-*` | domains/plugins/TranscodePanel.tsx:1077 | 待验 |  |
| 其它 | `transcode-job-error-report-*` | domains/plugins/TranscodePanel.tsx:1165 | 待验 |  |
| 其它 | `transcode-job-play-collection-*` | domains/plugins/TranscodePanel.tsx:1110 | 待验 |  |
| 其它 | `transcode-job-remove-*` | domains/plugins/TranscodePanel.tsx:1099 | 待验 |  |
| 其它 | `transcode-job-retry-*` | domains/plugins/TranscodePanel.tsx:1088 | 待验 |  |
| 其它 | `transcode-job-status-*` | domains/plugins/TranscodePanel.tsx:1061 | 待验 |  |
| 其它 | `transcode-open-settings` | domains/plugins/TranscodePanel.tsx:523 | 待验 |  |
| 其它 | `transcode-pick-source` | domains/plugins/TranscodePanel.tsx:442 | 待验 |  |
| 其它 | `transcode-preset-*` | domains/plugins/TranscodePanel.tsx:657 | 待验 |  |
| 其它 | `transcode-presets` | domains/plugins/TranscodePanel.tsx:652 | 待验 |  |
| 其它 | `transcode-queue` | domains/plugins/TranscodePanel.tsx:607 | 待验 |  |
| 其它 | `transcode-recheck` | domains/plugins/TranscodePanel.tsx:535 | 待验 |  |
| 其它 | `transcode-refresh` | domains/plugins/TranscodePanel.tsx:578 | 待验 |  |
| 其它 | `transcode-remediation` | domains/plugins/TranscodePanel.tsx:509 | 待验 |  |
| 其它 | `transcode-remediation-reason` | domains/plugins/TranscodePanel.tsx:546 | 待验 |  |
| 其它 | `transcode-settings-close` | domains/plugins/TranscodePanel.tsx:817 | 待验 |  |
| 其它 | `transcode-settings-open` | domains/plugins/TranscodePanel.tsx:488 | 待验 |  |
| 其它 | `transcode-source-confirm` | domains/plugins/TranscodePanel.tsx:972 | 待验 |  |
| 其它 | `transcode-source-item-*` | domains/plugins/TranscodePanel.tsx:917 | 待验 |  |
| 其它 | `transcode-source-search` | domains/plugins/TranscodePanel.tsx:857 | 待验 |  |
| 其它 | `transcode-source-select-all` | domains/plugins/TranscodePanel.tsx:889 | 待验 |  |
| 其它 | `transcode-source-virtual-play` | domains/plugins/TranscodePanel.tsx:985 | 待验 |  |

## 计数

| 模块 | 入口数 | NG | OK | 待验 |
| --- | --- | --- | --- | --- |
| 媒体库 | 459 | 13 | 3 | 443 |
| 设置 | 93 | 7 | 17 | 69 |
| TG 插件 | 199 | 34 | 1 | 164 |
| 下载 | 49 | 1 | 2 | 46 |
| 外壳 | 102 | 3 | 3 | 96 |
| 其它 | 135 | 0 | 0 | 135 |
| **合计** | **1037** | **58** | **26** | **953** |

## 同一文件内重复的 testid

台账按 `(文件, testid)` 去重，所以「同一个身份两个元素」在台账里看不见。
两个都渲染时，`document.querySelector` 只命中第一个 —— 第二个面永远没被验过。
裁定见 BUG-687（主/备源 7 个）、BUG-691（其余 11 处）。

| 文件 | testid | 行 |
| --- | --- | --- |
| components/media/Deck.tsx | `episode-deck-open` | 231, 300 |
| components/media/EpisodeEditPanel.tsx | `episode-skip-preview` | 633, 641 |
| components/media/SeriesDetail.tsx | `episode-preview-poster` | 3890, 3899 |
| components/media/SeriesDialog.tsx | `series-merge-merge-in-list` | 464, 498 |
| components/TgPanel.tsx | `tg-filter-cache-rule-keyword-display` | 6327, 6331 |
| domains/download/IngestDetailSheet.tsx | `ingest-sheet-entry-kind` | 823, 830 |
| domains/download/IngestGroupRow.tsx | `ingest-group-bytes` | 349, 356 |
| guest.tsx | `guest-viewer-media` | 395, 403, 406 |
| shell/Sidebar.tsx | `nav-files` | 300, 311 |
| shell/Sidebar.tsx | `nav-download` | 384, 395 |
| shell/Sidebar.tsx | `nav-series` | 474, 490 |

合计 **11** 处。
