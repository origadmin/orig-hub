#!/usr/bin/env python3
"""Fetch and verify the PP-OCRv5 (PaddleOCR) model bundle used by orig-watermark-detect.

BL8: the three files stay in the repository so a released plugin never downloads
anything at runtime. huggingface.co is unreachable from the dev machine; use the
ModelScope RapidAI/RapidOCR mirror. Re-running with files already present only
verifies SHA-256 and is safe offline.

Usage:
    python scripts/fetch-ppocr-models.py [--force] [--out DIR]

Exit 0 = all three files present with the pinned hash; non-zero otherwise.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import urllib.request
from pathlib import Path

BASE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5"
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "download-engine" / "models" / "ppocr"

# Pinned from the bundle already shipped in this repository (2026-12-11).
FILES = {
    "ch_PP-OCRv5_det_mobile.onnx": (
        "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae",
        4_819_576,
    ),
    "ch_PP-OCRv5_rec_mobile.onnx": (
        "5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5",
        16_631_306,
    ),
    "ppocrv5_dict.txt": (
        "d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b",
        74_012,
    ),
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verified(path: Path, expected: tuple[str, int]) -> bool:
    return path.is_file() and path.stat().st_size == expected[1] and sha256(path) == expected[0]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--force", action="store_true", help="re-download even if hash matches")
    args = ap.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    failed = False
    for name, expected in FILES.items():
        target = args.out / name
        if not args.force and verified(target, expected):
            print(f"OK      {name} ({target.stat().st_size} bytes)")
            continue
        tmp = target.with_name(name + ".part")
        print(f"FETCH   {name} <- {BASE}/{name}", flush=True)
        try:
            req = urllib.request.Request(f"{BASE}/{name}", headers={"User-Agent": "orig-hub/1.0"})
            with urllib.request.urlopen(req, timeout=120) as resp, tmp.open("wb") as out:
                while True:
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
            if not verified(tmp, expected):
                raise ValueError("size or SHA-256 mismatch")
            os.replace(tmp, target)
            print(f"OK      {name} ({target.stat().st_size} bytes)")
        except Exception as exc:  # network / mirror / hash all land here with a concrete reason
            failed = True
            print(f"FAIL    {name}: {exc}", file=sys.stderr)
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
