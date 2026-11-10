#!/usr/bin/env python3
"""BUG-771 slice D: machine-checked landing preview in the move-to-slot dialog.

The point of slice D is that the confirm state shows *what will actually happen*,
computed from the target series' real episode table. A static restatement of the
hint, a `+1` landing, or an "empty" verdict drawn while data is unread are all
regressions. This script asserts the new shape and proves via --self-test that
reverting to any of those old shapes fails.

No file is modified: self-test mutates in-memory strings only.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHELL = ROOT / "tauri-shell/src/components/media/SeriesDetail.tsx"
ZH = ROOT / "tauri-shell/src/i18n/locales/zh-CN.json"
EN = ROOT / "tauri-shell/src/i18n/locales/en-US.json"

TESTIDS = (
    "series-move-preview",
    "series-move-preview-title",
    "series-move-preview-slot",
    "series-move-preview-unknown",
    "series-move-preview-landing",
    "series-move-preview-rule",
)

KEYS = (
    "media.series.moveSlotPreviewTitle",
    "media.series.moveSlotPreviewSlot",
    "media.series.moveSlotPreviewFreeOne",
    "media.series.moveSlotPreviewFree",
    "media.series.moveSlotPreviewTaken",
    "media.series.moveSlotPreviewNoShift",
    "media.series.moveSlotPreviewLoading",
    "media.series.moveSlotPreviewUnknown",
)

REQUIRED = (
    "getSeries(moveTargetSeriesId)",
    "setMoveTargetEpisodes(detail.episodes)",
    "setMoveTargetEpisodes(null)",
    "moveTargetEpisodes === null",
    "const moveOccupant: MediaEpisode | null =",
    "ep.season === moveTargetSeason",
    "ep.episodeNo <= moveTargetEpisodeNo",
    "(ep.episodeNoEnd ?? ep.episodeNo) >= moveTargetEpisodeNo",
    "episode: moveTargetEpisodeNo",
    "moveItemIds.length > 1",
    "n: moveItemIds.length - 1",
    "t('media.series.moveSlotPreviewTaken'",
    "t('media.series.moveSlotPreviewUnknown'",
)


def code_only(src: str) -> str:
    """Strip // and /* */ comments so a comment cannot make an assertion green."""
    out: list[str] = []
    in_block = False
    for line in src.splitlines():
        buf: list[str] = []
        i = 0
        while i < len(line):
            if in_block:
                j = line.find("*/", i)
                if j < 0:
                    break
                i = j + 2
                in_block = False
                continue
            if line.startswith("/*", i):
                in_block = True
                i += 2
                continue
            # `//` in a URL (preceded by ':') is not a comment.
            if line.startswith("//", i) and (i == 0 or line[i - 1] != ":"):
                break
            buf.append(line[i])
            i += 1
        out.append("".join(buf))
    return "\n".join(out)


def check(shell_text: str, zh_text: str, en_text: str) -> list[str]:
    bad: list[str] = []
    code = code_only(shell_text)

    for tid in TESTIDS:
        n = code.count(f'data-testid="{tid}"')
        if n != 1:
            bad.append(f"  testid {tid}: expected exactly 1, found {n} (BUG-691 uniqueness)")

    for sym in REQUIRED:
        if sym not in code:
            bad.append(f"  missing required code symbol: {sym}")

    # Exact-slot ruling: no +1 / +i accumulation of the user's episode number.
    if re.search(r"moveTargetEpisodeNo\s*\+\s*\w", code):
        bad.append("  landing number is accumulated (+1/+i); exact slot ruling violated")
    # A collection occupies episodeNo..episodeNoEnd; equality-only would misreport it as free.
    if "ep.episodeNo === moveTargetEpisodeNo" in code:
        bad.append("  occupation check compares equality only; collection span (BUG-039) missed")

    for label, text in (("zh-CN", zh_text), ("en-US", en_text)):
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            bad.append(f"  {label}: invalid JSON: {exc}")
            continue
        for k in KEYS:
            v = data.get(k)
            if not isinstance(v, str) or not v.strip():
                bad.append(f"  {label}: missing/empty i18n key {k}")

    return bad


def self_test(shell_text: str, zh_text: str, en_text: str) -> list[str]:
    """Every mutation must FAIL. A green result here would mean a toothless check."""
    bad: list[str] = []

    def expect_fail(name: str, s: str, z: str, e: str) -> None:
        if s == shell_text and z == zh_text and e == en_text:
            bad.append(f"  {name}: mutation did not change the input")
        elif not check(s, z, e):
            bad.append(f"  {name}: regression was NOT detected (check stayed green)")

    expect_fail(
        "delete the preview container testid",
        shell_text.replace('data-testid="series-move-preview"', 'data-testid="gone"', 1),
        zh_text,
        en_text,
    )
    expect_fail(
        "restore equality-only occupation check",
        shell_text.replace(
            "ep.episodeNo <= moveTargetEpisodeNo", "ep.episodeNo === moveTargetEpisodeNo", 1
        ),
        zh_text,
        en_text,
    )
    expect_fail(
        "stop reading the target series (use this series instead)",
        shell_text.replace("getSeries(moveTargetSeriesId)", "Promise.resolve(detail)", 1),
        zh_text,
        en_text,
    )
    expect_fail(
        "collapse the unknown state into a free verdict",
        shell_text.replace("moveTargetEpisodes === null", "false", 1),
        zh_text,
        en_text,
    )
    expect_fail(
        "restore +1 accumulation of the landing slot",
        shell_text.replace("episode: moveTargetEpisodeNo", "episode: moveTargetEpisodeNo + 1", 1),
        zh_text,
        en_text,
    )
    d = json.loads(zh_text)
    d.pop("media.series.moveSlotPreviewFreeOne", None)
    expect_fail(
        "drop a bilingual preview string",
        shell_text,
        json.dumps(d, ensure_ascii=False, indent=2) + "\n",
        en_text,
    )
    return bad


def main() -> int:
    shell_text = SHELL.read_text(encoding="utf-8")
    zh_text = ZH.read_text(encoding="utf-8")
    en_text = EN.read_text(encoding="utf-8")

    if "--self-test" in sys.argv:
        bad = self_test(shell_text, zh_text, en_text)
        if bad:
            print("FAIL self-test: reverse falsification is toothless")
            for b in bad:
                print(b)
            return 1
        print(
            "PASS self-test: 删 testid / 只比等号漏合集 / 不读目标剧 / 未知态塌成空槽 / "
            "+1 累加 / 缺文案 六种回退均 FAIL（反向证伪有效）"
        )
        return 0

    bad = check(shell_text, zh_text, en_text)
    if bad:
        print("FAIL BUG-771 slice D: landing preview is incomplete")
        for b in bad:
            print(b)
        return 1
    print(
        "PASS BUG-771 slice D: 确认态落位预览读目标剧真实分集表（含合集占宽），"
        "集号精确不累加，未读到有独立未知态，双语文案齐备"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
