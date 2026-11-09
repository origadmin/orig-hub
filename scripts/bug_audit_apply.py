#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按代码审计结论回写 `docs/bugs/BUG-NNN.md` 的状态（只改状态，不改结论）。

WHY
---
`bug_gitbug_reconcile.py` 只能判断「档里有没有验收章节」，判断不了「档里声称的
修复在代码里是否成立」。2026-11-10 的 C 类 74 条里，出现过一批 `- 状态: fixed`
而档内同页写着「修复方向（未实施）」的档 —— 门禁只查章节存在性，这层自相矛盾
它看不见。

WHAT
----
读审计结论 TSV（`BUG-<NNN>\t<DONE|NOT-DONE|UNCLEAR>\t<证据或原因>`）：

  · DONE      → 不动（档里已有门禁认可的验收章节，且代码已核实）
  · NOT-DONE  → `- 状态: open`，并把审计判定写进档内（不留「已修」假账）
  · UNCLEAR   → 同 NOT-DONE（核不上就不算修完，宁可退回）

非终态必须有 `- 排期: YYYY-MM-DD` 或未过期 `- 延期至:`：排期缺失或已过期时
补 `- 延期至: <REVIEW_DATE>（本轮代码审计确认「已修复」不成立，退回 open 待重排）`。
日期是**复核日**，不是承诺完成日 —— 写死一个承诺日期才是造假。

USAGE
-----
    python scripts/bug_audit_apply.py verdicts.tsv            # 只打印将要做的改动
    python scripts/bug_audit_apply.py verdicts.tsv --apply    # 写盘
"""

from __future__ import annotations

import argparse
import datetime
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUGS_DIR = os.path.join(ROOT, "docs", "bugs")
REVIEW_DATE = datetime.date(2026, 12, 10)
TODAY = datetime.date.today()

STATUS_RE = re.compile(r"(?m)^-\s*状态:\s*(.+?)\s*$")
SCHED_RE = re.compile(r"(?m)^-\s*排期:\s*(\d{4}-\d{2}-\d{2})")
DEFER_RE = re.compile(r"(?m)^-\s*延期至:\s*(\d{4}-\d{2}-\d{2})")


def need_defer(text: str) -> bool:
    """非终态是否需要补 `- 延期至:`：排期缺失/已过，且没有未过期延期。"""
    m = DEFER_RE.search(text)
    if m and datetime.date.fromisoformat(m.group(1)) >= TODAY:
        return False
    s = SCHED_RE.search(text)
    if not s:
        return True
    return datetime.date.fromisoformat(s.group(1)) < TODAY


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("verdicts")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    rows = []
    for line in io.open(args.verdicts, encoding="utf-8"):
        parts = line.rstrip("\n").split("\t")
        if len(parts) < 2 or not parts[0].startswith("BUG-"):
            continue
        rows.append((parts[0], parts[1].strip(), parts[2] if len(parts) > 2 else ""))

    flip, skip, err, done_fix = [], [], [], []
    for name, verdict, note in rows:
        path = os.path.join(BUGS_DIR, name + ".md")
        if not os.path.exists(path):
            err.append("%s 无档" % name)
            continue
        text = io.open(path, encoding="utf-8").read()
        if verdict == "DONE":
            # 审计确认已修：状态必须是 fixed；并撤掉本工具此前插入的「退回 open」延期行
            # （否则同一份档会同时挂着「已修 + 待重排」两种互相矛盾的说法）。
            new = text
            if STATUS_RE.search(new) and STATUS_RE.search(new).group(1).strip() != "fixed":
                new = STATUS_RE.sub("- 状态: fixed", new, count=1)
            new = re.sub(r"(?m)^- 延期至: [^\n]*本轮代码审计[^\n]*\n", "", new)
            if new != text:
                done_fix.append(name)
                if args.apply:
                    io.open(path, "w", encoding="utf-8", newline="\n").write(new)
            else:
                skip.append(name)
            continue
        if verdict not in ("NOT-DONE", "UNCLEAR"):
            err.append("%s 未知判定 %r" % (name, verdict))
            continue
        m = STATUS_RE.search(text)
        if not m:
            err.append("%s 无 `- 状态:` 行" % name)
            continue
        new = text
        if m.group(1).strip() != "open":
            new = STATUS_RE.sub("- 状态: open", new, count=1)
        if need_defer(new):
            line = "- 延期至: %s（本轮代码审计（%s）确认「已修复」不成立：%s；退回 open 待重排）" % (
                REVIEW_DATE.isoformat(), TODAY.isoformat(), note or verdict,
            )
            # 插在**最后一条** `- 延期至:` 之后（没有则插在 `- 状态:` 之后）。
            # WHY 不能插在状态行后面：档头常有多条历史延期，门禁按最后一次取值，
            # 插在前面会被后面的过期延期覆盖 ⇒ 门禁报「延期已过期」（BUG-560 实测）。
            defs = list(DEFER_RE.finditer(new))
            anchor = defs[-1].end() if defs else STATUS_RE.search(new).end()
            new = new[:anchor] + "\n" + line + new[anchor:]
        if new != text:
            flip.append((name, verdict))
            if args.apply:
                io.open(path, "w", encoding="utf-8", newline="\n").write(new)

    print("[audit-apply] DONE 恢复 fixed %d 条、不动 %d 条；退回 open %d 条；报错 %d 条"
          % (len(done_fix), len(skip), len(flip), len(err)))
    for name in done_fix:
        print("  fixed %-8s DONE(撤销此前的退回)" % name)
    for name, verdict in flip:
        print("  open  %-8s %s" % (name, verdict))
    for e in err:
        print("  ERR   %s" % e, file=sys.stderr)
    if not args.apply:
        print("\n[audit-apply] dry-run，未写盘。加 --apply 落盘。")
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
