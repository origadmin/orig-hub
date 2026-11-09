#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 wave-1 的 9 个已实修 BUG 走 implement_cmd（串行，避免 ZERO_VERDICTS.md 并发写竞争）。"""
import io
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# (bug, landing, symbol, verify_rel, note)
ROWS = [
    ("BUG-686", "scripts/verify_zero_686.py:1", "BUG-686", "scripts/verify_zero_686.py",
     "删除 5 个零挂载孤儿组件（SeriesHero/EpisodeExpanded/SeriesAlbum/EpisodePhotoGrid/error-detail），清理台账幽灵面"),
    ("BUG-688", "tauri-shell/src/components/SettingsPanel.tsx:1714", "engineCardInPlugins", "scripts/verify_zero_688.py",
     "引擎卡（service 插件）从「关于」迁至「插件管理」，重启入口唯一保留"),
    ("BUG-679", "tauri-shell/src/shell/PluginStatusPill.tsx:43", "pluginStatusPill", "scripts/verify_zero_679.py",
     "底栏常驻 TG 插件状态指示 + 一键重启（复用 restartTg），任务库仍走 %LocalAppData%\\OrigHub\\tg\\store.db"),
    ("BUG-559", "tauri-shell/verify/_probe_bug353_download_selection.cjs:66",
     'button[data-testid="download-item-select"]', "scripts/verify_zero_559.py",
     "4 个漂移动 S2 探针对齐现行裁定 UI 契约（选择选择器改 button、推翻的播放断言改 epPlay=0、样本改多来源集可证伪）"),
    ("BUG-842", "tauri-shell/verify/verify_series_detail_rows.cjs:11", "episode-pick", "scripts/verify_zero_842.py",
     "4 个不可用系列域 S2 脚本修复/守卫（episode-slot→episode-pick、series-tag-edit→episode-pick、缺失夹具走 WATCH、隔离栈缺失走 WATCH）"),
    ("BUG-554", "download-engine/crates/orig-media/src/routes.rs:3627", "preserve_group_order", "scripts/verify_zero_554.py",
     "批量/相册组组内相对顺序按来源消息序正序消费，不再翻转（不动绝对集号解析）"),
    ("BUG-706", "download-engine/crates/orig-media/src/routes.rs:3668", "find_item_by_file_uid_with_bytes", "scripts/verify_zero_706.py",
     "media_item 新增 file_uid 列 + 索引；classify_media 捕获 TG 文件 id；worker 拉字节前按 file_uid 判重，命中复用既有 blob 跳过网络拉取"),
]


def main():
    fails = []
    for bug, landing, symbol, verify, note in ROWS:
        vp = os.path.join(ROOT, verify)
        r = subprocess.run([sys.executable, vp], capture_output=True, text=True)
        out = (r.stdout or "").strip() or (r.stderr or "").strip()
        if r.returncode != 0 or "PASS" not in out:
            fails.append((bug, "verify 未通过", out))
            print(f"SKIP {bug}: {out}")
            continue
        cmd = [sys.executable, os.path.join(ROOT, "scripts", "bug_zero.py"), "implement",
               "--id", bug, "--landing", landing, "--symbol", symbol,
               "--verify", verify, "--cmd", f"python {verify}",
               "--result", out, "--note", note]
        ir = subprocess.run(cmd, capture_output=True, text=True)
        if ir.returncode != 0:
            fails.append((bug, "implement 失败", ir.stderr.strip() or ir.stdout.strip()))
            print(f"FAIL {bug}: {ir.stderr.strip() or ir.stdout.strip()}")
        else:
            print(f"OK   {bug}")
    print(f"\n== 完成 {len(ROWS)-len(fails)}/{len(ROWS)}，失败 {len(fails)} ==")
    for b, why, d in fails:
        print(f"  - {b} {why}: {d}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
