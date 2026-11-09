#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-516 自动验收 + 反向证伪：计数型单测不得再偶发假失败。

默认：静态契约 + 真实 `cargo test` 结果。
--teeth：临时在 `list_tags` 函数体内注入第二次 `.prepare(`（装回旧实现语义），
         断言该测试**必红**；无论结果如何都还原源码，再复跑一次确认真绿。
"""
from __future__ import annotations

import argparse
import io
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "download-engine", "crates", "orig-media", "src", "media.rs")
ENGINE = os.path.join(ROOT, "download-engine")
NEEDLE = "        let stmt = self\n            .conn\n            .prepare("
TEETH = "        // TEETH injected: .prepare(\n" + NEEDLE
TEST_FILTER = "list_tags_statement_count_constant"

checks = []


def check(name: str, ok: bool, detail: str = "") -> None:
    checks.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" | " + detail if detail else ""))


def cargo_test() -> tuple[int, str]:
    p = subprocess.run(
        ["cargo", "test", "-p", "orig-media", "--lib", TEST_FILTER],
        cwd=ENGINE, capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    out = (p.stdout or "") + (p.stderr or "")
    return p.returncode, out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true")
    a = ap.parse_args()
    src = io.open(SRC, encoding="utf-8").read()

    check("C1 已删除 tracing 计数 Subscriber",
          "SqlCountingSubscriber" not in src and "rebuild_interest_cache()" not in src)
    check("C2 新判据为源码结构函数",
          "fn list_tags_prepare_count_from_source()" in src and ".prepare(" in src)
    check("C3 判据锚点可解析",
          src.count("pub async fn list_tags(&self) ->") == 1 and NEEDLE in src)

    rc, out = cargo_test()
    ok_line = [ln for ln in out.splitlines() if "test result:" in ln]
    check("C4 真实单测 PASS", rc == 0 and "1 passed" in out,
          (ok_line[-1].strip() if ok_line else f"rc={rc}"))

    if a.teeth:
        if NEEDLE not in src:
            check("C5 反向证伪注入锚点存在", False, "NEEDLE 缺失")
        else:
            # 注入必须落在 list_tags 函数体内：全仓第一个 NEEDLE 可能在别的函数里，
            # 那样验牙就成了「什么都没改」的恒绿（实测踩过）。
            fn_begin = src.index("pub async fn list_tags(&self) ->")
            at = src.index(NEEDLE, fn_begin)
            injected = src[:at] + "        // TEETH injected: .prepare(\n" + src[at:]
            io.open(SRC, "w", encoding="utf-8", newline="").write(injected)
            try:
                rc2, out2 = cargo_test()
                diag = " | ".join(
                    ln.strip() for ln in out2.splitlines()
                    if "panicked" in ln or "assertion" in ln or "test result:" in ln
                )[:220]
                check("C5 装回旧实现（循环里 prepare）必红",
                      rc2 != 0 and "FAILED" in out2, f"rc={rc2} {diag}")
            finally:
                io.open(SRC, "w", encoding="utf-8", newline="").write(src)
            rc3, out3 = cargo_test()
            check("C6 还原后真绿", rc3 == 0 and "1 passed" in out3,
                  f"rc={rc3}")

    failed = [n for n, ok, _ in checks if not ok]
    print(f"SUMMARY checks={len(checks)} failed={len(failed)}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
