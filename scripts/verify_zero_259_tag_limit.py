#!/usr/bin/env python3
"""BUG-259: one shared tag-length judgement across store and API layers.

`MAX_TAG_CHARS = 64` already existed, but only as a local const inside
`scan_tags`, so manual tag creation / rename accepted arbitrarily long names.
The fix promotes that existing value (no new product decision, no new number)
to a module-level constant and applies it in `create_tag` / `update_tag` plus
both HTTP handlers. DB-level CHECK and a cap on the *number* of tags are NOT
claimed here: those still need a product decision.

--self-test proves that removing any layer's guard fails.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MEDIA = ROOT / "download-engine/crates/orig-media/src/media.rs"
ROUTES = ROOT / "download-engine/crates/orig-media/src/routes.rs"

CONST_LINE = "pub(crate) const MAX_TAG_CHARS: usize = 64;"
MISUSE = "libsql::Error::Misuse"


def body_window(src: str, name: str, lines: int = 14) -> str:
    m = re.search(r"^\s*(?:pub\s+)?(?:async\s+)?fn\s+" + re.escape(name) + r"\s*\(", src, re.M)
    if not m:
        return ""
    start = src.count("\n", 0, m.start())
    return "\n".join(src.splitlines()[start : start + lines])


def check(media: str, routes: str) -> list[str]:
    bad: list[str] = []

    if media.count(CONST_LINE) != 1:
        bad.append(f"  module-level MAX_TAG_CHARS: expected exactly 1, found {media.count(CONST_LINE)}")
    if re.search(r"^\s+const MAX_TAG_CHARS: usize\s*=", media, re.M):
        bad.append("  MAX_TAG_CHARS is still a function-local const (not shareable)")
    # scan_tags must still use the same constant, not a duplicated literal.
    scan = body_window(media, "scan_tags", 60)
    if "MAX_TAG_CHARS" not in scan:
        bad.append("  scan_tags no longer uses the shared constant")

    # Assert the *condition* itself, not merely that the constant is mentioned
    # somewhere in the body (a `format!` string would otherwise keep it green).
    for fn, cond in (
        ("create_tag", "if name.chars().count() > MAX_TAG_CHARS {"),
        ("update_tag", "if n.chars().count() > MAX_TAG_CHARS {"),
    ):
        w = body_window(media, fn, 14)
        if not w:
            bad.append(f"  {fn}: not found")
        elif cond not in w or MISUSE not in w:
            bad.append(f"  {fn}: missing store-level length guard / Misuse error")

    for fn, needle in (
        ("create_media_tag", "body.name.trim().chars().count() > crate::media::MAX_TAG_CHARS"),
        ("patch_media_tag", "n.trim().chars().count() > crate::media::MAX_TAG_CHARS"),
    ):
        w = body_window(routes, fn, 16)
        if not w:
            bad.append(f"  {fn}: not found")
        elif needle not in w or "BAD_REQUEST" not in w:
            bad.append(f"  {fn}: missing handler-level length guard / 400 response")

    return bad


def self_test(media: str, routes: str) -> list[str]:
    bad: list[str] = []

    def expect_fail(name: str, m: str, r: str) -> None:
        if m == media and r == routes:
            bad.append(f"  {name}: mutation did not change the input")
        elif not check(m, r):
            bad.append(f"  {name}: regression was NOT detected (check stayed green)")

    expect_fail("drop the shared constant", media.replace(CONST_LINE, "", 1), routes)
    expect_fail(
        "remove create_tag guard",
        media.replace("if name.chars().count() > MAX_TAG_CHARS {", "if false {", 1),
        routes,
    )
    expect_fail(
        "remove update_tag guard",
        media.replace("if n.chars().count() > MAX_TAG_CHARS {", "if false {", 1),
        routes,
    )
    r2 = routes.replace("crate::media::MAX_TAG_CHARS", "usize::MAX", 1)
    expect_fail("make one handler check toothless", media, r2)
    return bad


def main() -> int:
    media = MEDIA.read_text(encoding="utf-8")
    routes = ROUTES.read_text(encoding="utf-8")
    if "--self-test" in sys.argv:
        bad = self_test(media, routes)
        if bad:
            print("FAIL self-test: reverse falsification is toothless")
            for b in bad:
                print(b)
            return 1
        print(
            "PASS self-test: 删共享常量 / 撤 create_tag 校验 / 撤 update_tag 校验 / "
            "handler 判据失效 四种回退均 FAIL（反向证伪有效）"
        )
        return 0
    bad = check(media, routes)
    if bad:
        print("FAIL BUG-259: shared tag-length judgement is incomplete")
        for b in bad:
            print(b)
        return 1
    print(
        "PASS BUG-259: 既有 MAX_TAG_CHARS=64 提升为模块级共用判据，"
        "create_tag/update_tag 与两个 HTTP handler 均接入（未新定取值；DB CHECK 与数量上限不在本范围）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
