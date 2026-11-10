#!/usr/bin/env python3
"""BUG-259: one shared tag-length judgement across engine, API and UI layers.

`MAX_TAG_CHARS = 64` already existed, but only as a local const inside
`scan_tags`, so manual tag creation / rename accepted arbitrarily long names.
The fix promotes that existing value (no new product decision, no new number)
to a module-level constant and applies it in `create_tag` / `update_tag` plus
both HTTP handlers. The shell then mirrors the same value in `api/media.ts`
(Unicode code-point counting, matching Rust `chars().count()`) and disables all
three tag-name write entries with an inline reason instead of letting the user
eat a 400. This script also enforces that the two stacks never drift apart.

DB-level CHECK and a cap on the *number* of tags are NOT claimed here: those
still need a product decision.

--self-test proves that removing any layer's guard fails.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MEDIA = ROOT / "download-engine/crates/orig-media/src/media.rs"
ROUTES = ROOT / "download-engine/crates/orig-media/src/routes.rs"
API = ROOT / "tauri-shell/src/api/media.ts"
DIALOG = ROOT / "tauri-shell/src/components/media/TagManagerDialog.tsx"
LOCALES = (
    ROOT / "tauri-shell/src/i18n/locales/zh-CN.json",
    ROOT / "tauri-shell/src/i18n/locales/en-US.json",
)

CONST_LINE = "pub(crate) const MAX_TAG_CHARS: usize = 64;"
MISUSE = "libsql::Error::Misuse"
RUST_CONST_RE = re.compile(r"^pub\(crate\) const MAX_TAG_CHARS: usize = (\d+);", re.M)
TS_CONST_RE = re.compile(r"^export const MAX_TAG_CHARS = (\d+)$", re.M)

# Exact structural needles: checking only that a symbol is *mentioned* would be
# a constant-green assertion (a comment or a format string would keep it green).
DIALOG_NEEDLES = (
    ("const tooLong = tagNameTooLong(raw)", 1),
    ("if (!onCreate || raw === '' || tooLong) return", 1),
    ("disabled={busy || tooLong}", 1),
    ("if (!name || tagNameTooLong(name)) return", 2),
    ("disabled={busy || !normalizeQuery(newName) || tagNameTooLong(normalizeQuery(newName))}", 1),
    ("disabled={busy || tagNameTooLong(normalizeQuery(editName))}", 1),
    ("t('media.tag.nameTooLong'", 3),
)


def strip_comments(src: str) -> str:
    """Remove block comments and whole-line // comments before asserting needles."""
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    return re.sub(r"^\s*//.*$", "", src, flags=re.M)


def body_window(src: str, name: str, lines: int = 14) -> str:
    m = re.search(r"^\s*(?:pub\s+)?(?:async\s+)?fn\s+" + re.escape(name) + r"\s*\(", src, re.M)
    if not m:
        return ""
    start = src.count("\n", 0, m.start())
    return "\n".join(src.splitlines()[start : start + lines])


def check(
    media: str,
    routes: str,
    api: str,
    dialog: str,
    locales: tuple[dict, dict],
) -> list[str]:
    bad: list[str] = []

    # ── engine: store + handlers ──────────────────────────────────────────
    if media.count(CONST_LINE) != 1:
        bad.append(f"  module-level MAX_TAG_CHARS: expected exactly 1, found {media.count(CONST_LINE)}")
    if re.search(r"^\s+const MAX_TAG_CHARS: usize\s*=", media, re.M):
        bad.append("  MAX_TAG_CHARS is still a function-local const (not shareable)")
    scan = body_window(media, "scan_tags", 60)
    if "MAX_TAG_CHARS" not in scan:
        bad.append("  scan_tags no longer uses the shared constant")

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

    # ── shell: single mirrored value, code-point counting, API choke point ─
    a = strip_comments(api)
    rm = RUST_CONST_RE.search(media)
    tm = TS_CONST_RE.search(a)
    if not tm:
        bad.append("  api/media.ts: exported MAX_TAG_CHARS missing")
    elif not rm:
        bad.append("  media.rs: module-level MAX_TAG_CHARS missing")
    elif rm.group(1) != tm.group(1):
        bad.append(
            f"  cross-stack value drift: Rust={rm.group(1)} vs TS={tm.group(1)} "
            "(one product value, two stacks)"
        )
    if "Array.from(name.trim()).length > MAX_TAG_CHARS" not in a:
        bad.append("  api/media.ts: tagNameTooLong must count Unicode code points, not String.length")
    if "assertTagName(name)" not in a:
        bad.append("  api/media.ts: createTag lost its length guard")
    if "if (patch.name !== undefined) assertTagName(patch.name)" not in a:
        bad.append("  api/media.ts: patchTag lost its rename length guard")

    # ── shell: three write entries disabled + inline reason ───────────────
    d = strip_comments(dialog)
    for needle, expected in DIALOG_NEEDLES:
        found = d.count(needle)
        if found != expected:
            bad.append(f"  TagManagerDialog: {needle!r} expected {expected}, found {found}")
    if d.count("MAX_TAG_CHARS") < 4:
        bad.append("  TagManagerDialog: limit value not surfaced in all three hints")

    for label, loc in zip(("zh-CN", "en-US"), locales):
        v = loc.get("media.tag.nameTooLong", "")
        if not isinstance(v, str) or not v or "{max}" not in v or "{n}" not in v:
            bad.append(f"  {label}: media.tag.nameTooLong missing / lacks {{max}} or {{n}}")

    return bad


def self_test(
    media: str,
    routes: str,
    api: str,
    dialog: str,
    locales: tuple[dict, dict],
) -> list[str]:
    bad: list[str] = []

    def expect_fail(name: str, m: str, r: str, a: str, d: str, loc: tuple[dict, dict]) -> None:
        if (m, r, a, d, loc) == (media, routes, api, dialog, locales):
            bad.append(f"  {name}: mutation did not change the input")
        elif not check(m, r, a, d, loc):
            bad.append(f"  {name}: regression was NOT detected (check stayed green)")

    expect_fail("drop the shared constant", media.replace(CONST_LINE, "", 1), routes, api, dialog, locales)
    expect_fail(
        "remove create_tag guard",
        media.replace("if name.chars().count() > MAX_TAG_CHARS {", "if false {", 1),
        routes, api, dialog, locales,
    )
    expect_fail(
        "remove update_tag guard",
        media.replace("if n.chars().count() > MAX_TAG_CHARS {", "if false {", 1),
        routes, api, dialog, locales,
    )
    expect_fail(
        "make one handler check toothless",
        media, routes.replace("crate::media::MAX_TAG_CHARS", "usize::MAX", 1), api, dialog, locales,
    )
    expect_fail(
        "let the two stacks drift apart",
        media, routes, api.replace("export const MAX_TAG_CHARS = 64", "export const MAX_TAG_CHARS = 65", 1),
        dialog, locales,
    )
    expect_fail(
        "drop the createTag choke point",
        media, routes, api.replace("  assertTagName(name)\n", "", 1), dialog, locales,
    )
    expect_fail(
        "drop the patchTag rename guard",
        media, routes,
        api.replace("if (patch.name !== undefined) assertTagName(patch.name)", "if (false) { }", 1),
        dialog, locales,
    )
    expect_fail(
        "allow overlong TagPicker create",
        media, routes, api, dialog.replace("if (!onCreate || raw === '' || tooLong) return", "if (!onCreate || raw === '') return", 1), locales,
    )
    expect_fail(
        "re-enable the picker create button",
        media, routes, api, dialog.replace("disabled={busy || tooLong}", "disabled={busy}", 1), locales,
    )
    expect_fail(
        "remove one dialog submit guard",
        media, routes, api, dialog.replace("if (!name || tagNameTooLong(name)) return", "if (!name) return", 1), locales,
    )
    expect_fail(
        "re-enable the rename save button",
        media, routes, api,
        dialog.replace("disabled={busy || tagNameTooLong(normalizeQuery(editName))}", "disabled={busy}", 1),
        locales,
    )
    no_en = (locales[0], {k: v for k, v in locales[1].items() if k != "media.tag.nameTooLong"})
    expect_fail("drop the en-US inline reason", media, routes, api, dialog, no_en)
    return bad


def main() -> int:
    media = MEDIA.read_text(encoding="utf-8")
    routes = ROUTES.read_text(encoding="utf-8")
    api = API.read_text(encoding="utf-8")
    dialog = DIALOG.read_text(encoding="utf-8")
    locales = tuple(json.loads(p.read_text(encoding="utf-8")) for p in LOCALES)
    if "--self-test" in sys.argv:
        bad = self_test(media, routes, api, dialog, locales)
        if bad:
            print("FAIL self-test: reverse falsification is toothless")
            for b in bad:
                print(b)
            return 1
        print(
            "PASS self-test: 12 种回退（含引擎 4 处 / 跨栈取值漂移 / API 兜底 / "
            "3 个 UI 入口 / 双语文案）均 FAIL（反向证伪有效）"
        )
        return 0
    bad = check(media, routes, api, dialog, locales)
    if bad:
        print("FAIL BUG-259: shared tag-length judgement is incomplete")
        for b in bad:
            print(b)
        return 1
    print(
        "PASS BUG-259: 既有 MAX_TAG_CHARS=64 在 Rust/TS 两侧同值，"
        "store + 两个 handler + API 兜底 + 3 个前端入口全部接入（Unicode 码点口径）；"
        "DB CHECK 与数量上限不在本范围"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
