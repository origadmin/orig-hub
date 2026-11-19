#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1108：媒体库统计 / 剧集墙 / 错误标题的单一真源验收。

判据：
  * `LibraryStats.series` 必须与 `GET /api/media/series` 可见集合同谓词
    —— 都排除 D18 便利序列（`source_key LIKE 'item:%'`）；
  * `LibraryStats.favorites` 必须与 `GET /api/media/series?favorite=1` 同谓词；
  * 剧集墙不再残留「标题夹带集号 / 长简介」的确定性错标题。

用法：
    python scripts/verify_bug1108_data_consistency.py --self-test
    python scripts/verify_bug1108_data_consistency.py
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import urllib.request
from pathlib import Path

BASE = os.environ.get("ORIG_DAEMON_URL", "http://127.0.0.1:19786")
ROOT = Path(__file__).resolve().parent.parent
FIX_TITLE_SCRIPT = ROOT / "scripts" / "verify_bug1111_split_series.py"


def api(path: str) -> dict:
    with urllib.request.urlopen(BASE + path, timeout=60) as r:
        return json.load(r)


def is_visible_series(row: dict) -> bool:
    key = row.get("sourceKey") or row.get("source_key") or ""
    return not key.startswith("item:")


def counts(rows: list[dict]) -> tuple[int, int]:
    visible = [r for r in rows if is_visible_series(r)]
    return len(visible), sum(1 for r in visible if r.get("favorite"))


def self_test() -> None:
    fixture = [
        {"id": 1, "sourceKey": None, "favorite": True},
        {"id": 2, "sourceKey": "tg:group:-100:1", "favorite": False},
        {"id": 3, "sourceKey": "item:9", "favorite": True},
    ]
    assert counts(fixture) == (2, 1), counts(fixture)
    # teeth：装回旧口径（把 D18 便利序列算进统计）必须变红。
    old_counts = lambda rows: (len(rows), sum(1 for r in rows if r.get("favorite")))
    assert old_counts(fixture) == (3, 2)
    print("SELFTEST OK visible-series / favorite counts + teeth")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        self_test()
        return 0

    stats = api("/api/media/stats")
    series = api("/api/media/series")["items"]
    favorites = api("/api/media/series?favorite=1")["items"]
    expected_series, expected_fav = counts(series)

    spec = importlib.util.spec_from_file_location("bug1111", FIX_TITLE_SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    bad_titles = mod.title_repair_plan(series)

    out = {
        "stats": {k: stats.get(k) for k in ("series", "favorites", "items", "videos", "photos")},
        "visibleSeries": expected_series,
        "visibleFavorites": expected_fav,
        "favoriteEndpoint": len(favorites),
        "residualObviousTitles": bad_titles,
    }
    ok = (
        stats.get("series") == expected_series
        and stats.get("favorites") == expected_fav == len(favorites)
        and not bad_titles
    )
    print(json.dumps({**out, "ok": ok}, ensure_ascii=False, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
