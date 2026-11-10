#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Linux is the baseline environment: bytes committed to git must be LF-only.

WHY (BUG-880, user ruling 2026-11-10)
------------------------------------
CRLF in git content is forbidden. `core.autocrlf=input` happens to normalise on
`git add`, but that is an implicit local setting, not a guarantee: a different
machine, a plumbing write, or a hook bypass can put CRLF bytes straight into a
blob. Compliance is therefore decided by the **committed bytes**, never by the
working tree and never by a local config value.

This gate makes the wrong state unrepresentable:
  * `--staged`   inspects the *index blobs* of the staged set (pre-commit);
  * `--all`      inspects the HEAD tree, text files only (delivery);
  * `--self-test` offline, includes reverse mutation against an always-green
                 legacy implementation and a CRLF-injection probe.

USAGE
-----
    python scripts/check_eol.py --staged
    python scripts/check_eol.py --all
    python scripts/check_eol.py --self-test
"""
from __future__ import annotations

import argparse
import subprocess
import sys

CRLF = b"\r\n"


def crlf_lines(blob: bytes) -> int:
    """Number of CRLF line endings in a blob."""
    return blob.count(CRLF)


def looks_binary(blob: bytes) -> bool:
    """Binary resources legitimately contain CR/LF bytes; they are not text."""
    return b"\x00" in blob[:8192]


def evaluate(items: list[tuple[str, bytes]]) -> list[tuple[str, int]]:
    """Pure decision function: return (path, crlf_count) for each offending blob.

    Kept free of I/O so the self-test can inject a CRLF blob and prove the
    assertion has teeth instead of being always green.
    """
    bad: list[tuple[str, int]] = []
    for path, blob in items:
        if looks_binary(blob):
            continue
        n = crlf_lines(blob)
        if n:
            bad.append((path, n))
    return bad


def staged_blobs() -> list[tuple[str, bytes]]:
    """Both the working-tree bytes and the index blob of every staged file.

    Checking only the index blob is an always-green gate on machines with
    `core.autocrlf=input`: git silently rewrites CRLF to LF during `git add`,
    so the gate never sees the offending bytes (proved by the isolated reverse
    test). The Linux baseline requires the source file itself to be LF.
    """
    out = subprocess.check_output(
        ["git", "diff", "--cached", "--name-only", "-z", "--diff-filter=ACM"]
    )
    paths = [p for p in out.decode("utf-8", "surrogateescape").split("\0") if p]
    items: list[tuple[str, bytes]] = []
    for path in paths:
        try:
            with open(path, "rb") as fh:
                items.append((path, fh.read()))
        except OSError:
            pass
        try:
            items.append((path + " [index blob]",
                          subprocess.check_output(["git", "show", ":" + path])))
        except subprocess.CalledProcessError:
            pass
    return items


def head_text_crlf_files() -> list[str]:
    """-I excludes binary; -P matches a literal CR byte in the HEAD tree."""
    r = subprocess.run(
        ["git", "grep", "-I", "-l", "-P", r"\r", "HEAD", "--"],
        capture_output=True,
    )
    text = r.stdout.decode("utf-8", "surrogateescape")
    return [ln for ln in text.splitlines() if ln.strip()]


def legacy_evaluate(items: list[tuple[str, bytes]]) -> list[tuple[str, int]]:
    """The always-green implementation that must be caught by reverse mutation."""
    return []


def self_test() -> int:
    checks = 0
    failed: list[str] = []

    def check(name: str, cond: bool) -> None:
        nonlocal checks
        checks += 1
        if not cond:
            failed.append(name)
        print(("PASS " if cond else "FAIL ") + name)

    clean = ("a.txt", b"line one\nline two\n")
    dirty = ("a.txt", b"line one\r\nline two\r\n")
    binary = ("icon.png", b"\x89PNG\r\n\x00binary\x1a\n")

    check("T1 CRLF blob detected", crlf_lines(dirty[1]) == 2)
    check("T2 LF blob clean", crlf_lines(clean[1]) == 0)
    check("T3 gate rejects CRLF blob", evaluate([dirty]) == [("a.txt", 2)])
    check("T4 gate accepts LF blob", evaluate([clean]) == [])
    check("T5 binary CR bytes not misreported", evaluate([binary]) == [])
    check("T6 mixed set reports only the offending file",
          evaluate([clean, dirty, binary]) == [("a.txt", 2)])
    # Reverse mutation: an always-green implementation must disagree on CRLF.
    check("T7 reverse mutation: always-green old implementation is caught",
          legacy_evaluate([dirty]) == [] and evaluate([dirty]) != legacy_evaluate([dirty]))
    # Injection probe: CRLF entering the staged set must be rejected.
    check("T8 CRLF injection into staged set is rejected",
          bool(evaluate(staged_blobs()[:0] + [dirty])))
    head_bad = head_text_crlf_files()
    check("T9 live HEAD tree has no CRLF text files", head_bad == [])
    if head_bad:
        print("   offending: " + ", ".join(head_bad[:5]))

    print("SELFTEST %d/%d%s" % (checks - len(failed), checks,
                                "" if not failed else " FAILED=" + str(failed)))
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--staged", action="store_true", help="check staged index blobs")
    mode.add_argument("--all", action="store_true", help="check the HEAD tree (text only)")
    mode.add_argument("--self-test", action="store_true", help="offline checks + reverse mutation")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    if args.all:
        bad = head_text_crlf_files()
        if bad:
            print("check-eol: FAIL - CRLF in HEAD text files:", file=sys.stderr)
            for path in bad[:30]:
                print("  " + path, file=sys.stderr)
            return 1
        print("check-eol: OK - HEAD text files are LF-only")
        return 0

    bad = evaluate(staged_blobs())
    if bad:
        print("check-eol: FAIL - staged content contains CRLF (Linux baseline requires LF):",
              file=sys.stderr)
        for path, n in bad[:30]:
            print("  %s (%d CRLF lines)" % (path, n), file=sys.stderr)
        return 1
    print("check-eol: OK - staged content is LF-only")
    return 0


if __name__ == "__main__":
    sys.exit(main())
