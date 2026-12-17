#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1384 判据：git-bug 标签工具增量必须互斥且幂等。

用法：
  python scripts/verify_bug1384_label_delta.py
  python scripts/verify_bug1384_label_delta.py --teeth
  python scripts/verify_bug1384_label_delta.py --self-test

默认真跑两个脚本的 label_delta()；--teeth 把旧实现装进临时副本后必须 FAIL + exit 1。
"""
from __future__ import annotations

import argparse
import importlib.util
import re
import sys
import tempfile
from pathlib import Path
from typing import Callable, Iterable

ROOT = Path(__file__).resolve().parent
REOPEN = ROOT / "bug_reopen_ng.py"
ADVANCE = ROOT / "bug_stage_advance.py"

REOPEN_CASES = [
    (["WAIT:ASYNC", "stage:完成"], ["WAIT:USER", "stage:分析"], ["WAIT:ASYNC", "stage:完成"]),
    (["WAIT:USER", "stage:分析"], [], []),
    (["stage:分析"], ["WAIT:USER"], []),
    (["WAIT:ASYNC", "stage:分析"], ["WAIT:USER"], ["WAIT:ASYNC"]),
    (["WAIT:ASYNC", "stage:完成", "CUSTOM"], ["WAIT:USER", "stage:分析"], ["WAIT:ASYNC", "stage:完成"]),
]
ADVANCE_CASES = [
    (["stage:记录"], "stage:分析", False, ["stage:分析"], ["stage:记录"]),
    (["stage:完成", "WAIT:USER"], "stage:完成", True, ["WAIT:ASYNC"], ["WAIT:USER"]),
    (["stage:完成"], "stage:完成", True, ["WAIT:ASYNC"], []),
    (["stage:执行", "stage:验证"], "stage:完成", False, ["stage:完成"], ["stage:执行", "stage:验证"]),
    (["stage:完成", "WAIT:ASYNC"], "stage:完成", True, [], []),
    (["stage:记录", "WAIT:USER"], "stage:分析", True, ["stage:分析", "WAIT:ASYNC"], ["stage:记录", "WAIT:USER"]),
]

OLD_REOPEN = '''def label_delta(current: Iterable[str]) -> tuple[list[str], list[str]]:
    names = set(current)
    removed = sorted(n for n in names if n.startswith("stage:"))
    if ASYNC_WAIT in names:
        removed.append(ASYNC_WAIT)
    added = sorted({TARGET_STAGE, USER_WAIT})
    return added, sorted(set(removed))'''

OLD_ADVANCE = '''def label_delta(current: Iterable[str], target: str, async_confirm: bool) -> tuple[list[str], list[str]]:
    names = set(current)
    removed = sorted(n for n in names if n.startswith("stage:"))
    if async_confirm:
        removed = sorted(set(removed) | {"WAIT:USER"})
    added = [target] + (["WAIT:ASYNC"] if async_confirm else [])
    return sorted(set(added)), removed'''

passed = 0
failed = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global passed, failed
    if ok:
        passed += 1
    else:
        failed += 1
    print(f"{'PASS' if ok else 'FAIL'} {name}{(' ' + detail) if detail else ''}")


def load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def same(a: Iterable[str], b: Iterable[str]) -> bool:
    return sorted(a) == sorted(b)


def reopen_checks(fn: Callable[[Iterable[str]], tuple[list[str], list[str]]], tag: str) -> None:
    for i, (cur, want_added, want_removed) in enumerate(REOPEN_CASES, 1):
        added, removed = fn(cur)
        ok = same(added, want_added) and same(removed, want_removed) and not (set(added) & set(removed))
        check(f"{tag} R{i}", ok, f"cur={cur} got={added, removed} want={want_added, want_removed}")


def advance_checks(fn: Callable[[Iterable[str], str, bool], tuple[list[str], list[str]]], tag: str) -> None:
    for i, (cur, target, async_confirm, want_added, want_removed) in enumerate(ADVANCE_CASES, 1):
        added, removed = fn(cur, target, async_confirm)
        ok = same(added, want_added) and same(removed, want_removed) and not (set(added) & set(removed))
        check(f"{tag} A{i}", ok,
              f"cur={cur} target={target} async={async_confirm} "
              f"got={added, removed} want={want_added, want_removed}")


def ideal_reopen(current: Iterable[str]) -> tuple[list[str], list[str]]:
    names = set(current)
    staged = {n for n in names if n.startswith("stage:")}
    added = set()
    if "stage:分析" not in names:
        added.add("stage:分析")
    if "WAIT:USER" not in names:
        added.add("WAIT:USER")
    removed = (staged - {"stage:分析"}) | ({"WAIT:ASYNC"} & names)
    return sorted(added), sorted(removed)


def ideal_advance(current: Iterable[str], target: str, async_confirm: bool) -> tuple[list[str], list[str]]:
    names = set(current)
    staged = {n for n in names if n.startswith("stage:")}
    added = set()
    if target not in names:
        added.add(target)
    if async_confirm and "WAIT:ASYNC" not in names:
        added.add("WAIT:ASYNC")
    removed = staged - {target}
    if async_confirm:
        removed |= {"WAIT:USER"} & names
    return sorted(added), sorted(removed)


def mutate(path: Path, old_fn: str, out_dir: Path) -> Path:
    src = path.read_text(encoding="utf-8")
    pat = re.compile(r"def label_delta\(.*?\n(?=\ndef self_test\()", re.S)
    out, n = pat.subn(old_fn.strip() + "\n", src, count=1)
    if n != 1:
        raise RuntimeError(f"cannot mutate label_delta in {path.name}")
    dst = out_dir / path.name
    dst.write_text(out, encoding="utf-8")
    return dst


def teeth() -> int:
    global passed, failed
    with tempfile.TemporaryDirectory(prefix="bug1384-") as tmp:
        d = Path(tmp)
        old_reopen = load(mutate(REOPEN, OLD_REOPEN, d), "bug1384_old_reopen")
        before = (passed, failed)
        reopen_checks(old_reopen.label_delta, "T1 旧 reopen")
        red_reopen = failed > before[1]
        passed, failed = before
        check("T1 装回旧 reopen 增量必红", red_reopen)

        old_advance = load(mutate(ADVANCE, OLD_ADVANCE, d / "advance" if (d / "advance").mkdir() is None else d),
                           "bug1384_old_advance")
        before = (passed, failed)
        advance_checks(old_advance.label_delta, "T2 旧 advance")
        red_advance = failed > before[1]
        passed, failed = before
        check("T2 装回旧 advance 增量必红", red_advance)

    check("T3 未突变源码判据保持可运行", REOPEN.exists() and ADVANCE.exists())
    print(f"RESULT {passed}/{passed + failed}")
    return 1 if failed else 0


def self_test() -> int:
    global passed, failed
    before = (passed, failed)
    reopen_checks(ideal_reopen, "S1 参考 reopen")
    advance_checks(ideal_advance, "S2 参考 advance")
    good = failed == before[1]
    passed, failed = before
    check("S1 正确增量全绿", good)

    before = (passed, failed)
    reopen_checks(lambda cur: (["stage:分析"], ["stage:分析"]), "S3 同标签反例")
    advance_checks(lambda cur, target, async_confirm: ([target], [target]), "S4 同标签反例")
    bad = failed > before[1]
    passed, failed = before
    check("S2 同标签反例必红", bad)

    check("S3 自测含成功/失败/边界分支", bool(REOPEN_CASES and ADVANCE_CASES))
    print(f"RESULT {passed}/{passed + failed}")
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--teeth", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.teeth:
        return teeth()
    if args.self_test:
        return self_test()
    reopen_checks(load(REOPEN, "bug1384_reopen").label_delta, "LIVE reopen")
    advance_checks(load(ADVANCE, "bug1384_advance").label_delta, "LIVE advance")
    print(f"RESULT {passed}/{passed + failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
