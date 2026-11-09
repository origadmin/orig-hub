#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 docs/bugs/README.md 索引行的状态列同步为档头 `- 状态:`（唯一真源）。

归零流程把 203 份档从非终态翻到终态后，索引行若还留着 open 就是「唯一状态点」
被破坏：check-bugs.py 会报 203 项「状态与索引不一致」。本脚本只改状态列，
摘要/模块一字不动，且保留标题里转义的 `\\|`（按原 split/join 还原）。

用法：python scripts/sync_bug_index.py [--check]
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
INDEX = os.path.join(BUG_DIR, "README.md")
STATUS_RE = re.compile(
    r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*\*{0,2}\s*(\S+)"
)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()

    states = {}
    for p in glob.glob(os.path.join(BUG_DIR, "BUG-*.md")):
        n = int(re.search(r"BUG-(\d+)", os.path.basename(p)).group(1))
        t = io.open(p, encoding="utf-8", errors="replace").read()
        m = STATUS_RE.search(t)
        raw = m.group(1).strip("*") if m else ""
        states[n] = re.split(r"[（(]", raw, 1)[0].strip().lower() or "UNMANAGED"

    lines = io.open(INDEX, encoding="utf-8").read().splitlines()
    changed, out = 0, []
    for line in lines:
        m = re.match(r"^\| BUG-(\d+)\b", line)
        if not m:
            out.append(line)
            continue
        n = int(m.group(1))
        st = states.get(n)
        cells = line.split("|")
        # `| A | B | open | engine |` -> ['', ' A ', ' B ', ' open ', ' engine ', '']
        if st and len(cells) >= 5 and cells[-3].strip() != st:
            cells[-3] = f" {st} "
            changed += 1
            out.append("|".join(cells))
        else:
            out.append(line)
    print(f"{'[CHECK] ' if a.check else ''}索引行需同步 {changed} 行 / 共 {len(states)} 档")
    if changed and not a.check:
        io.open(INDEX, "w", encoding="utf-8", newline="").write("\n".join(out) + "\n")
        print("INDEX ->", os.path.relpath(INDEX, ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
