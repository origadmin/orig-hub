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


def check_ext_separator():
    """BUG-854：剧集整理模板里 `{ext}` 必须紧邻一个 `.`。

    `{ext}` 的语义是**不带点**的扩展名片段（`organize::ext_for_kind` 返回 mp4/jpg），
    模板写成 `...{ext}` 会落成 `S01E01mp4`（Windows 视为无扩展名）。
    这里同时扫引擎预设与前端向导预填值 —— 两处都曾写成 `{ext}`。
    """
    fails = []
    # 只审「模板字面量」行：引擎预设 `"template": "..."`，前端向导预填 `*TemplateDefault`。
    # 其它含 `{ext}` 的行是说明文案（varsHint），不参与点号判定。
    targets = [
        ("download-engine/crates/orig-media/src/organize.rs", ('"template":',)),
        ("tauri-shell/src/i18n/locales/zh-CN.json", ("TemplateDefault",)),
        ("tauri-shell/src/i18n/locales/en-US.json", ("TemplateDefault",)),
    ]
    for rel, markers in targets:
        p = os.path.join(ROOT, rel)
        if not os.path.exists(p):
            fails.append(f"{rel} 不存在（BUG-854 扩痕扫描）")
            continue
        hits = 0
        for line in io.open(p, encoding="utf-8", errors="replace").read().splitlines():
            if "{ext}" not in line:
                continue
            if not any(m in line for m in markers):
                continue
            hits += 1
            idx = line.find("{ext}")
            if line[:idx].rstrip().endswith("."):
                continue
            fails.append(f"{rel} 的模板行缺少扩展名分隔点：{line.strip()}")
        if hits == 0:
            fails.append(f"{rel} 未扫到任何模板行（BUG-854 检测器空转 = 假阴性）")
    return fails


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
    fails.extend(check_ext_separator())
    if fails:
        for f in fails:
            print(f"FAIL {f}")
        return 1
    print(f"PASS BUG-469: 剧集级整理全链 {len(CHECKS)} 处落点符号齐备"
          "（引擎 plan_series/apply_series + store 三查询 + 双端点注册 + 前端向导/入口/i18n）"
          " + BUG-854：引擎预设与向导预填值的 `{ext}` 均带前导点")
    return 0


if __name__ == "__main__":
    sys.exit(main())
