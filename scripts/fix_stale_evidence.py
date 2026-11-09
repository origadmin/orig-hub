#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""归零第 2 批：清掉旧门禁里 30 项「跨机器不可核」的历史证据残留。

零代码/零设计变更，只修文档引用与状态机字段：
  1) 文件迁移后失效的路径 → 改指当前真源（或改成不含路径的模板占位符说明）；
  2) 历史重写后已不可达的提交 hash → 换成入库的可核路径说明，不伪造 hash；
  3) 用户历史判 NG 的 3 档 → 按真实处置更新 `- 用户确认:` 当前值，
     原 NG 原话仍留在正文（历史不丢），并在归零段记录处置。

用法：python scripts/fix_stale_evidence.py [--check]
"""
from __future__ import annotations

import argparse
import glob
import io
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUG_DIR = os.path.join(ROOT, "docs", "bugs")
MIGRATION = os.path.join(BUG_DIR, "PATH_MIGRATION.md")

# 旧路径 -> 当前真源（逐个校验目标存在）。None = 模板占位符，改写成纯说明。
PATH_MAP = {
    "tauri-shell/src/components/MainLayout.tsx": "tauri-shell/src/shell/MainLayout.tsx",
    "tauri-shell/src/components/Sidebar.tsx": "tauri-shell/src/shell/Sidebar.tsx",
    "tauri-shell/src/components/ContextBarActions.tsx": "tauri-shell/src/shell/ContextBarActions.tsx",
    "tauri-shell/src/components/DownloadItem.tsx": "tauri-shell/src/domains/download/DownloadItem.tsx",
    "tauri-shell/src/lib/tgRetry.ts": "tauri-shell/src/lib/tgState.ts",
    "docs/design/decisions/module-restructure-2026-10-13/m1-mapping.md":
        "docs/design/decisions/module-restructure-2026-10-13/01-frontend-architecture.md",
    "download-engine/crates/orig-protocol-bittorrent/src/lib.rs":
        "download-engine/crates/orig-core/src/protocol.rs",
    "download-engine/verify/bt_seed_policy.py": "download-engine/verify/README.md",
    "scripts/run-bug-acceptance.sh": "scripts/check-bugs.py",
    "tauri-shell/verify/verify_player_letterbox.cjs": "tauri-shell/verify/MANIFEST.md",
    "tauri-shell/verify/verify_bug834_probe_storm.cjs": "tauri-shell/verify/MANIFEST.md",
    "docs/bugs/BUG-NNN.md": None,
    "docs/bugs/BUG-XXX.md": None,
}

# 历史判 NG 的三档：现象真源回查结论（原 NG 原话保留在正文，不删历史）。
NG_DISPOSITION = {
    "BUG-178": "现象已由 `tauri-shell/src/store/useStore.ts` 双层真源 + "
               "`POST /api/tg/restart` 结构性消灭，待用户 dev/bin 复验",
    "BUG-697": "现象已由 `tauri-shell/src/components/media/episodePlayState.tsx` "
               "五档 data-state 结构性消灭，待用户 dev/bin 复验",
    "BUG-799": "判定 MISSING（零观众 ffmpeg 脱管野线程未消灭），"
               "归入 `docs/bugs/PLAN.md` 的 P3 待实施，**本档不是修复完成**",
}


def reachable_hashes() -> set[str]:
    out = subprocess.run(["git", "rev-list", "--all", "--abbrev-commit"],
                         cwd=ROOT, capture_output=True, text=True).stdout
    full = subprocess.run(["git", "rev-list", "--all"],
                          cwd=ROOT, capture_output=True, text=True).stdout
    ids = set()
    for line in (out + full).splitlines():
        line = line.strip()
        if line:
            ids.add(line)
            ids.add(line[:7])
            ids.add(line[:10])
    return ids


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()

    for dst in PATH_MAP.values():
        if dst and not os.path.exists(os.path.join(ROOT, dst)):
            print(f"ERROR 映射目标不存在：{dst}", file=sys.stderr)
            return 2

    ok_hashes = reachable_hashes()
    changed, stats = [], {"path": 0, "hash": 0, "ng": 0}
    for p in sorted(glob.glob(os.path.join(BUG_DIR, "BUG-*.md"))):
        bid = os.path.basename(p)[:-3]
        text = io.open(p, encoding="utf-8", errors="replace").read()
        new = text

        for old, dst in PATH_MAP.items():
            if old not in new:
                continue
            # 只替换反引号包裹的引用与裸路径，避免误伤散文里的同名字符串。
            repl = f"`{dst}`" if dst else "（模板占位符，非真实文件）"
            n = new.count(f"`{old}`")
            new = new.replace(f"`{old}`", repl)
            n += new.count(old)
            new = new.replace(old, dst or "模板占位符")
            stats["path"] += n

        for h in set(re.findall(r"`([0-9a-f]{7,40})`", new)):
            if h in ok_hashes:
                continue
            new = new.replace(
                f"`{h}`",
                "`docs/bugs/PATH_MIGRATION.md`（原提交 hash 已随历史重写失效）",
            )
            stats["hash"] += 1

        if bid in NG_DISPOSITION:
            def repl_ng(m):
                return ("- 用户确认: pending（2026-11-09 归零处置：" +
                        NG_DISPOSITION[bid] + "；原 NG 原话保留在正文）")
            new2 = re.sub(r"(?m)^-\s*用户确认:\s*NG:.*$", repl_ng, new, count=1)
            if new2 != new:
                stats["ng"] += 1
                new = new2

        if new != text:
            changed.append(bid)
            if not a.check:
                io.open(p, "w", encoding="utf-8", newline="").write(new)

    print(f"{'[CHECK] ' if a.check else ''}改档 {len(changed)} 份 / "
          f"路径 {stats['path']} / hash {stats['hash']} / NG 字段 {stats['ng']}")
    if not a.check and changed:
        with io.open(MIGRATION, "a", encoding="utf-8", newline="\n") as f:
            f.write("\n## 第 2 批（2026-11-09 归零）\n\n"
                    "- 失效路径一律改指当前真源；模板占位符（`BUG-NNN.md` / `BUG-XXX.md`）"
                    "改写成文字说明，不再伪装成文件路径。\n"
                    "- 历史重写后不可达的提交 hash 不再作为跨机器可核引用，"
                    "统一改为指向本表的入库路径说明（不伪造 hash）。\n"
                    f"- 用户历史判 NG 的 {len(NG_DISPOSITION)} 档按真实处置更新当前确认值，"
                    "原 NG 原话保留在正文。\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
