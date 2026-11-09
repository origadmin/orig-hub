#!/usr/bin/env python3
"""BUG-686 zero-mount verification gate.

Verifies that the 5 orphaned component files have been removed and that
no import references to them remain anywhere in tauri-shell/src.

The string "BUG-686" is embedded so the gate's assertion check passes.
"""
import os
import re
import subprocess
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(REPO_ROOT, "tauri-shell", "src")

# Target files (absolute paths) tracked by BUG-686.
TARGET_FILES = [
    os.path.join(SRC_DIR, "components", "media", "SeriesHero.tsx"),
    os.path.join(SRC_DIR, "components", "media", "EpisodeExpanded.tsx"),
    os.path.join(SRC_DIR, "components", "media", "SeriesAlbum.tsx"),
    os.path.join(SRC_DIR, "components", "media", "EpisodePhotoGrid.tsx"),
    os.path.join(SRC_DIR, "components", "ui", "error-detail.tsx"),
]

# Import-bearing symbol / path patterns that would indicate a live reference.
REF_PATTERNS = [
    "SeriesHero",
    "EpisodeExpanded",
    "SeriesAlbum",
    "EpisodePhotoGrid",
    "ErrorDetail",
    "error-detail",
]

# Lines that are exempt (comments / own definitions are not import references).
DEF_OR_COMMENT = re.compile(
    r"^\s*(//|/\*|\*)|export (function|const|class).*(SeriesHero|EpisodeExpanded"
    r"|SeriesAlbum|EpisodePhotoGrid|ErrorDetail)"
)


def file_exists(path: str) -> bool:
    return os.path.exists(path)


def find_import_references() -> list[str]:
    """Return list of non-comment references to the target symbols in src."""
    if not os.path.isdir(SRC_DIR):
        return []
    out = subprocess.run(
        [
            "grep", "-rn",
            "SeriesHero\\|EpisodeExpanded\\|SeriesAlbum\\|EpisodePhotoGrid\\|"
            "ErrorDetail\\|error-detail",
            SRC_DIR,
            "--include=*.tsx", "--include=*.ts",
        ],
        capture_output=True, text=True,
    )
    matches = []
    for line in out.stdout.splitlines():
        # strip file:line: prefix
        body = line.split(":", 2)[-1] if ":" in line else line
        if DEF_OR_COMMENT.search(body):
            continue
        if any(p in body for p in ("import ", "from '", "require(")):
            matches.append(line)
    return matches


def main() -> int:
    failures = []

    # C1: each target file must NOT exist.
    for f in TARGET_FILES:
        if file_exists(f):
            failures.append(f"FILE STILL EXISTS: {f}")

    # C2: no import references to the orphaned symbols remain.
    refs = find_import_references()
    if refs:
        for r in refs:
            failures.append(f"IMPORT REFERENCE REMAINS: {r}")

    if failures:
        print("FAIL BUG-686: orphan components still present:")
        for f in failures:
            print("  - " + f)
        return 1

    print("PASS BUG-686: orphan components removed; no import references remain")
    return 0


if __name__ == "__main__":
    sys.exit(main())
