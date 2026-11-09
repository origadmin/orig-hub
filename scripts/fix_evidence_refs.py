#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""归零第 1 批：把验收证据里**迁移后已不存在**的路径改指当前真源。

零设计变更，只动文档引用。为什么必须做：BUG-805 / D2-B 把媒体域整体从
`orig-tg` 搬进 `orig-media`，85 处历史证据路径没跟着改，于是「跨机器可核」
形同虚设 —— 换台机器连被验收的文件都找不到，fixed 无从复核。

历史可追溯性由 `docs/bugs/PATH_MIGRATION.md` 承载（旧→新映射表），档内只留
当前真源，因为「实现路径」的语义就是**现在**去哪里核。

用法：python scripts/fix_evidence_refs.py [--check]
  --check 只报告不改盘，供门禁/复核调用。
"""
from __future__ import annotations

import argparse
import glob
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUG_DIR = os.path.join(ROOT, "docs", "bugs")
MIGRATION = os.path.join(BUG_DIR, "PATH_MIGRATION.md")

# 迁移映射：旧路径后缀 -> 新路径（全部逐个校验目标必须存在）。
MOVED = {}
for name in ("media.rs", "store.rs", "cache.rs", "state.rs", "config.rs", "lru.rs",
             "ffmpeg_caps.rs", "login.rs", "installer.rs", "monitor.rs", "transcode.rs"):
    MOVED[f"download-engine/crates/orig-tg/src/{name}"] = \
        f"download-engine/crates/orig-media/src/{name}"

# 个别改名 / 从未建成的脚本，单独裁定。
SPECIAL = {
    "tauri-shell/src/shell/StatusBarMonitor.tsx":
        "tauri-shell/src/shell/StatusBarDebug.tsx",
    # BUG-307 档内已明写「CDP 复跑脚本待建」，旧引用是**预声明**而非证据；
    # 指向现存清单，避免把「还没写的脚本」伪装成已入库的验收物。
    "tauri-shell/verify/verify_bug307_sidebar_split.cjs":
        "tauri-shell/verify/MANIFEST.md",
    # BUG-686（2026-11-09）：零挂载孤儿组件删除 —— 历史证据里的「旧实现」落点
    # 改指现行唯一实现（SeriesDetail.tsx）；台账幽灵面清理见 BUG-686 档。
    "tauri-shell/src/components/media/SeriesHero.tsx":
        "tauri-shell/src/components/media/SeriesDetail.tsx",
    "tauri-shell/src/components/media/EpisodeExpanded.tsx":
        "tauri-shell/src/components/media/SeriesDetail.tsx",
    "tauri-shell/src/components/media/SeriesAlbum.tsx":
        "tauri-shell/src/components/media/SeriesDetail.tsx",
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()

    mapping = dict(MOVED)
    mapping.update(SPECIAL)
    missing_target = [new for new in mapping.values()
                      if not os.path.exists(os.path.join(ROOT, new))]
    if missing_target:
        print("ERROR 映射目标不存在，拒绝改档：", *missing_target, sep="\n  ")
        return 2

    changes = []
    for p in sorted(glob.glob(os.path.join(BUG_DIR, "BUG-*.md"))):
        text = io.open(p, encoding="utf-8", errors="replace").read()
        new = text
        for old, dst in mapping.items():
            new = new.replace(old, dst)
        if new != text:
            n = sum(text.count(old) for old in mapping)
            changes.append((os.path.basename(p), n))
            if not a.check:
                io.open(p, "w", encoding="utf-8", newline="").write(new)

    total = sum(n for _, n in changes)
    print(f"{'[CHECK] ' if a.check else ''}改档 {len(changes)} 份 / 替换 {total} 处引用")
    for name, n in changes:
        print(f"  {name}: {n}")

    if not a.check and changes:
        lines = [
            "# 验收证据路径迁移表（机器生成，勿手改）",
            "",
            "> 生成：`python scripts/fix_evidence_refs.py`。",
            "> 背景：BUG-805 / D2-B 把媒体域整体从 `orig-tg` 迁入 `orig-media`，",
            "> 历史档里 85 处「实现路径」仍指旧落点，跨机器复核时文件不存在。",
            "> 本表保留旧→新的对应关系，档内只写当前真源。",
            "",
            "| 旧路径（历史） | 当前真源 |",
            "| --- | --- |",
        ]
        for old, dst in sorted(mapping.items()):
            lines.append(f"| `{old}` | `{dst}` |")
        lines += ["", f"- 本轮改档 {len(changes)} 份、替换 {total} 处；零代码/零设计变更。", ""]
        io.open(MIGRATION, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
        print("MIGRATION ->", os.path.relpath(MIGRATION, ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
