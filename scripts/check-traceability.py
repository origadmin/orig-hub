#!/usr/bin/env python3
"""check-traceability.py — RTM 六跳可达判据（docs/standards/traceability.md）。

用法：
  python scripts/check-traceability.py                 # 常态：校验样例台账 + 本轮证据台账
  python scripts/check-traceability.py --self-test     # 四组反向证伪 + 正例必须零报错
  python scripts/check-traceability.py --ledger <md>    # 追加校验指定证据档里的追踪表

不依赖外部端口/网络（符合 verification-preconditions.md）。
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_LEDGER = os.path.join(ROOT, "docs", "standards", "traceability.md")

HEADERS = ["原话", "AC", "规格", "BUG", "判据", "签收"]
BUG_RE = re.compile(r"^BUG-\d{3,4}\([0-9a-f]{7}\)$")
SIGNOFF = {"OK", "WAIT:USER", "WAIT:ASYNC", "NG"}
QUOTE_RE = re.compile(r"(用户\s*\d{4}-\d{2}-\d{2}「|git-bug 评论\s*#?\d+)")
AC_RE = re.compile(r"(§\s*\d|AC-\d|D\d+\.|:\d+)")
PATH_RE = re.compile(r"(docs/[\w./-]+\.md|verify_[\w./-]+\.(?:cjs|py)|check-[\w./-]+\.py)")


def parse_rows(text: str) -> list[dict[str, str]]:
    """只解析 RTM:BEGIN/END 标记块内的六列表格；块外的格式示例不参与。"""
    rows: list[dict[str, str]] = []
    m = re.search(r"^\s*<!--\s*RTM:BEGIN\s*-->\s*$([\s\S]*?)^\s*<!--\s*RTM:END\s*-->\s*$", text, re.M)
    if m:
        text = m.group(1)
    else:
        return rows
    lines = text.splitlines()
    header_idx = None
    cols: list[str] = []
    for i, line in enumerate(lines):
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if all(h in cells for h in HEADERS):
            header_idx = i
            cols = cells
            break
    if header_idx is None:
        return rows
    for line in lines[header_idx + 2:]:
        if not line.strip().startswith("|"):
            break
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) != len(cols):
            continue
        if all(set(c) <= set("-: ") for c in cells):
            continue
        rows.append(dict(zip(cols, cells)))
    return rows


def validate(row: dict[str, str], root: str = ROOT) -> list[str]:
    errs: list[str] = []
    req = row.get("需求", "<未命名>")
    for h in HEADERS:
        v = row.get(h, "")
        if not v or v.startswith("❌ 待补"):
            errs.append(f"{req}: {h} 缺锚点")
    if not QUOTE_RE.search(row.get("原话", "")):
        errs.append(f"{req}: 原话无出处")
    if not AC_RE.search(row.get("AC", "")):
        errs.append(f"{req}: AC 无锚点")
    spec = row.get("规格", "")
    if not PATH_RE.search(spec):
        errs.append(f"{req}: 规格无路径")
    else:
        m = PATH_RE.search(spec)
        if m and not os.path.exists(os.path.join(root, m.group(1))):
            errs.append(f"{req}: 规格路径不存在 {m.group(1)}")
    bug = row.get("BUG", "")
    if not BUG_RE.match(bug):
        errs.append(f"{req}: BUG 号格式错 {bug}")
    if not PATH_RE.search(row.get("判据", "")):
        errs.append(f"{req}: 判据无 verify 路径")
    signoff = row.get("签收", "")
    ok_signoff = signoff in SIGNOFF or bool(re.match(r"^(OK|NG)\(BUG-\d{3,4}\)$", signoff))
    if not ok_signoff:
        errs.append(f"{req}: 签收态非法 {signoff}")
    return errs


def run(ledgers: list[str]) -> int:
    total = 0
    bad = 0
    for path in ledgers:
        if not os.path.exists(path):
            print(f"SKIP {path}: 台账文件不存在")
            continue
        with open(path, encoding="utf-8") as f:
            rows = parse_rows(f.read())
        if not rows:
            print(f"SKIP {path}: 未找到六列表")
            continue
        for row in rows:
            total += 1
            errs = validate(row)
            if errs:
                bad += 1
                for e in errs:
                    print(f"FAIL {e}")
            else:
                print(f"PASS {row.get('需求', '?')} 六跳可达")
    print(f"\nRTM rows={total} bad={bad}")
    return 1 if bad else 0


def self_test() -> int:
    valid = "<!-- RTM:BEGIN -->\n| 需求 | 原话 | AC | 规格 | BUG | 判据 | 签收 |\n|---|---|---|---|---|---|---|\n" \
        "| REQ-001 | 用户 2026-12-07「x」 | f.md §2 | docs/standards/traceability.md §4 | BUG-1288(13ab9ca) | verify_x.cjs T1 | WAIT:USER |\n" \
        "<!-- RTM:END -->\n"
    cases: list[tuple[str, str, bool]] = [
        ("正例必须零报错", valid, False),
        ("T1 删签收跳必红", valid.replace("| WAIT:USER |", "| |"), True),
        ("T2 规格路径不存在必红", valid.replace("docs/standards/traceability.md", "docs/standards/ghost.md"), True),
        ("T3 BUG 号格式错必红", valid.replace("BUG-1288(13ab9ca)", "BUG-1288"), True),
        ("T4 签收态非法必红", valid.replace("WAIT:USER", "DONE"), True),
    ]
    passed = 0
    with tempfile.TemporaryDirectory() as d:
        for name, content, expect_fail in cases:
            p = os.path.join(d, "ledger.md")
            with open(p, "w", encoding="utf-8") as f:
                f.write(content)
            rc = run([p])
            ok = (rc == 1) if expect_fail else (rc == 0)
            print(f"{'PASS' if ok else 'FAIL'} self-test {name}")
            passed += int(ok)
    print(f"self-test {passed}/{len(cases)}")
    return 0 if passed == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--ledger", action="append", default=[])
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    ledgers = args.ledger or [DEFAULT_LEDGER]
    return run(ledgers)


if __name__ == "__main__":
    sys.exit(main())
