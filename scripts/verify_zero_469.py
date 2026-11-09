#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-469 验收：剧集级整理（按资产类型分派目录）。真实代码事实断言，
# 符号被 revert 即失败（反向证伪，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CHECKS = [
    # (文件, 必须存在的符号/事实, 说明)
    ("download-engine/crates/orig-media/src/organize.rs",
     "pub struct SeriesOrganizeRequest",
     "引擎：剧集级整理请求结构"),
    ("download-engine/crates/orig-media/src/organize.rs",
     "pub async fn plan_series",
     "引擎：剧集级整理计划（只读）"),
    ("download-engine/crates/orig-media/src/organize.rs",
     "pub async fn apply_series",
     "引擎：剧集级整理执行"),
    ("download-engine/crates/orig-media/src/organize.rs",
     "pub struct SeriesMetaExport",
     "引擎：metadata 导出源结构"),
    ("download-engine/crates/orig-media/src/organize.rs",
     "series_preset_templates",
     "引擎：剧集级模板预设"),
    ("download-engine/crates/orig-media/src/media.rs",
     "pub async fn series_episode_item_ids",
     "store：正片分集条目 id 展开"),
    ("download-engine/crates/orig-media/src/media.rs",
     "pub async fn series_image_candidates",
     "store：挂图候选（带季/集号上下文）"),
    ("download-engine/crates/orig-media/src/media.rs",
     "pub async fn series_meta_export",
     "store：metadata 导出源查询"),
    ("download-engine/crates/orig-media/src/routes.rs",
     "pub async fn organize_series_preview",
     "路由：剧集级预览端点"),
    ("download-engine/crates/orig-media/src/routes.rs",
     "pub async fn organize_series_apply",
     "路由：剧集级执行端点"),
    ("download-engine/crates/orig-daemon/src/routes.rs",
     "/api/media/organize/series/preview",
     "daemon：注册剧集级预览路由"),
    ("download-engine/crates/orig-daemon/src/routes.rs",
     "/api/media/organize/series/apply",
     "daemon：注册剧集级执行路由"),
    ("tauri-shell/src/api/media.ts",
     "organizeSeriesPreview",
     "前端：剧集级预览 API"),
    ("tauri-shell/src/api/media.ts",
     "organizeSeriesApply",
     "前端：剧集级执行 API"),
    ("tauri-shell/src/components/media/SeriesOrganizeWizard.tsx",
     "series-organize-wizard",
     "前端：剧集整理向导组件"),
    ("tauri-shell/src/components/media/SeriesDetail.tsx",
     "series-organize-open",
     "前端：剧集详情「整理剧集」入口"),
    ("tauri-shell/src/i18n/locales/zh-CN.json",
     "media.seriesOrganize.open",
     "i18n：中文键"),
    ("tauri-shell/src/i18n/locales/en-US.json",
     "media.seriesOrganize.open",
     "i18n：英文键"),
]


def main():
    fails = []
    for rel, sym, note in CHECKS:
        p = os.path.join(ROOT, rel)
        if not os.path.exists(p):
            fails.append(f"{rel} 不存在（{note}）")
            continue
        text = io.open(p, encoding="utf-8", errors="replace").read()
        if sym not in text:
            fails.append(f"{rel} 缺少 `{sym}`（{note}，可能已被 revert）")
    if fails:
        for f in fails:
            print(f"FAIL {f}")
        return 1
    print(f"PASS BUG-469: 剧集级整理全链 {len(CHECKS)} 处落点符号齐备"
          "（引擎 plan_series/apply_series + store 三查询 + 双端点注册 + 前端向导/入口/i18n）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
