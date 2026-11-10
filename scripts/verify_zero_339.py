#!/usr/bin/env python3
"""BUG-339: machine-checked serialization of wall-clock timing tests.

The defect is a *false red* in `wall_clock_accumulates_across_restarts...` when the
whole suite runs in parallel: real sleeps get stretched by CPU/IO contention and
the 2s accumulated wall-clock budget burns out before the three restarts finish.
The fix is one shared test-only lock covering every case whose assertion depends
on real elapsed time, not a weakened assertion and not a product-code change.

This script asserts the lock exists, is defined before its users, covers the six
identified cases, and that the old env-only lock name is gone. --self-test proves
that reverting any piece fails.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROUTES = ROOT / "download-engine/crates/orig-media/src/routes.rs"

LOCK_DEF = "static TIMING_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());"
LOCK_USE = "let _guard = TIMING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());"

# Cases whose assertions use real sleep / Instant with second-scale thresholds.
COVERED = (
    "serve_local_file_first_byte_is_immediate",
    "serve_local_file_still_throttles",
    "serve_local_file_unthrottled_by_default",
    "bug851_wait_returns_part_within_budget_instead_of_waiting_for_bake",
    "trickle_stream_hits_the_wall_clock_without_abandoning_the_rest",
    "wall_clock_accumulates_across_restarts_instead_of_resetting",
)


def body_window(src: str, name: str, lines: int = 8) -> str:
    m = re.search(r"^\s*(?:async\s+)?fn\s+" + re.escape(name) + r"\s*\([^)]*\)", src, re.M)
    if not m:
        return ""
    start = src.count("\n", 0, m.start())
    return "\n".join(src.splitlines()[start : start + lines])


def check(src: str) -> list[str]:
    bad: list[str] = []
    if src.count(LOCK_DEF) != 1:
        bad.append(f"  TIMING_TEST_LOCK definition: expected exactly 1, found {src.count(LOCK_DEF)}")
    if "DELIVERY_ENV_LOCK" in src:
        bad.append("  old env-only lock name DELIVERY_ENV_LOCK still present")
    if "BUG-339" not in src:
        bad.append("  lock comment does not cite BUG-339 / its judgement")

    # Definition must sit inside `mod tests` and before every covered case.
    mod = src.find("mod tests {")
    dfn = src.find(LOCK_DEF)
    if mod < 0 or dfn < 0 or dfn < mod:
        bad.append("  lock is not defined inside `mod tests`")
    else:
        for name in COVERED:
            m = re.search(r"^\s*(?:async\s+)?fn\s+" + re.escape(name) + r"\s*\(", src, re.M)
            if m and m.start() < dfn:
                bad.append(f"  {name}: appears before the lock definition")

    for name in COVERED:
        w = body_window(src, name)
        if not w:
            bad.append(f"  {name}: case not found")
        elif LOCK_USE not in w:
            bad.append(f"  {name}: does not take TIMING_TEST_LOCK at the start of its body")

    n = src.count(LOCK_USE)
    if n < len(COVERED):
        bad.append(f"  only {n} guard(s) for {len(COVERED)} covered cases")
    return bad


def self_test(src: str) -> list[str]:
    bad: list[str] = []

    def expect_fail(name: str, mutated: str) -> None:
        if mutated == src:
            bad.append(f"  {name}: mutation did not change the input")
        elif not check(mutated):
            bad.append(f"  {name}: regression was NOT detected (check stayed green)")

    # 1: drop the guard from the originally flaky case.
    w = body_window(src, "wall_clock_accumulates_across_restarts_instead_of_resetting")
    expect_fail("remove guard from the flaky case", src.replace(w, w.replace(LOCK_USE, ""), 1))
    # 2: revert to the env-only lock name (i.e. never widen the scope).
    expect_fail(
        "revert to env-only lock name",
        src.replace("TIMING_TEST_LOCK", "DELIVERY_ENV_LOCK"),
    )
    # 3: remove the lock definition.
    expect_fail("delete the lock definition", src.replace(LOCK_DEF, "", 1))
    # 4: leave one wall-clock case uncovered.
    w2 = body_window(src, "trickle_stream_hits_the_wall_clock_without_abandoning_the_rest")
    expect_fail("leave a wall-clock case uncovered", src.replace(w2, w2.replace(LOCK_USE, ""), 1))
    return bad


def main() -> int:
    src = ROUTES.read_text(encoding="utf-8")
    if "--self-test" in sys.argv:
        bad = self_test(src)
        if bad:
            print("FAIL self-test: reverse falsification is toothless")
            for b in bad:
                print(b)
            return 1
        print(
            "PASS self-test: 撤假红用例锁 / 退回 env-only 旧锁 / 删锁定义 / 漏覆盖墙钟用例 "
            "四种回退均 FAIL（反向证伪有效）"
        )
        return 0
    bad = check(src)
    if bad:
        print("FAIL BUG-339: timing test serialization is incomplete")
        for b in bad:
            print(b)
        return 1
    print(
        "PASS BUG-339: 6 个真实墙钟/env 计时用例共用 TIMING_TEST_LOCK，"
        "锁定义在 mod tests 顶部且早于全部用例，旧 env-only 锁名已消失（纯测试改动）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
