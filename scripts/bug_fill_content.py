#!/usr/bin/env python3
"""BUG-811 remediation tool: git-bug issues must be self-contained.

Fills every git-bug issue's opening comment with the FULL content of its
docs/bugs/BUG-NNN.md archive (not a pointer). The 2026-11-04 batch migration
wrote only 3 lines ("status / see docs/... / migrated"), which made every
issue contentless on the web. User ruling 2026-11-05: pointers are FORBIDDEN.

STILL IN USE (user ruling 2026-11-05): existing markdown archives keep being
maintained precisely because many git-bug entities are still empty / poorly
managed. Keep backfilling those empty bodies from the maintained archives.
Only NEW defects skip markdown entirely and are created self-contained in git-bug.

Usage:
  python scripts/bug_fill_content.py --dry-run            # preview mapping
  python scripts/bug_fill_content.py --only 716,810       # pilot on a few
  python scripts/bug_fill_content.py --all                # fill everything
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
BUGS_DIR = REPO / "docs" / "bugs"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

# The webui port is a runtime parameter (observed 5730 -> 8642 -> 12049).
# Never bake a port into a stored URL: resolve the live endpoint at call time.
GRAPHQL_URL = ""


def probe(url: str) -> bool:
    """Only a git-bug GraphQL schema exposes a `repository` root field."""
    req = urllib.request.Request(
        url,
        data=b'{"query":"{__type(name:\\"Query\\"){fields{name}}}"}',
        headers={"Content-Type": "application/json"},
    )
    try:
        with OPENER.open(req, timeout=0.6) as r:
            return b'"repository"' in r.read()
    except Exception:
        return False


def resolve_graphql_url(explicit: str | None = None) -> str:
    if explicit:
        return explicit
    env = os.environ.get("GITBUG_GRAPHQL_URL")
    if env:
        return env
    ports: set[int] = set()
    if os.name == "nt":
        try:
            # netstat headers are localized (GBK on zh-CN Windows); decode with
            # replacement so the ASCII LISTENING rows still parse everywhere.
            out = subprocess.run(
                ["netstat", "-ano", "-p", "TCP"],
                capture_output=True, timeout=20,
            ).stdout.decode("utf-8", errors="replace")
            for ln in out.splitlines():
                parts = ln.split()
                if len(parts) >= 3 and "LISTENING" in parts and ":" in parts[1]:
                    p = parts[1].rsplit(":", 1)[-1]
                    if p.isdigit():
                        ports.add(int(p))
        except Exception:
            pass
    if not ports:
        ports = {int(os.environ.get("GITBUG_WEBUI_PORT", "3660"))}
    for p in sorted(ports):
        u = f"http://127.0.0.1:{p}/graphql"
        if probe(u):
            return u
    raise RuntimeError(
        "git-bug webui not found: start it, then set GITBUG_GRAPHQL_URL or pass --url"
    )

TRACK_RE = re.compile(r"^> git-bug 追踪:\s*([0-9a-f]{7})", re.M)
NUM_RE = re.compile(r"BUG-(\d+)\.md$")


def gql(query: str, variables: dict | None = None) -> dict:
    payload: dict = {"query": query}
    if variables is not None:
        payload["variables"] = variables
    req = urllib.request.Request(
        GRAPHQL_URL,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    for attempt in range(3):
        try:
            with OPENER.open(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception:
            if attempt == 2:
                raise
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError("unreachable")


def all_bugs() -> list[dict]:
    """Page through every bug with its opening (migration) comment."""
    out: list[dict] = []
    after: str | None = None
    while True:
        q = """
        query($after: String) {
          repository {
            allBugs(first: 100, after: $after) {
              totalCount
              pageInfo { hasNextPage endCursor }
              nodes {
                id humanId title status
                comments(first: 1) { nodes { id message } }
              }
            }
          }
        }"""
        d = gql(q, {"after": after})
        conn = (((d.get("data") or {}).get("repository") or {}).get("allBugs") or {})
        nodes = conn.get("nodes") or []
        out.extend(nodes)
        page = conn.get("pageInfo") or {}
        if not page.get("hasNextPage"):
            break
        after = page.get("endCursor")
    return out


def build_message(md_path: Path, bug_title: str) -> str | None:
    """Full archive body, minus the tracking line (which lives in git-bug already)."""
    text = md_path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    body_lines: list[str] = []
    for ln in lines:
        if ln.startswith("> git-bug 追踪:"):
            continue
        body_lines.append(ln)
    body = "\n".join(body_lines).strip()
    if not body:
        return None
    header = (
        "（本条为 git-bug 自包含档案：正文即 docs/bugs 完整工程档内容，"
        "文档路径仅作仓内参考，不作为阅读前提。）\n\n"
    )
    return header + body


def main() -> int:
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--only", help="comma-separated BUG numbers, e.g. 716,810")
    g.add_argument("--all", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--url", help="git-bug GraphQL endpoint; overrides auto-discovery")
    args = ap.parse_args()

    global GRAPHQL_URL
    GRAPHQL_URL = resolve_graphql_url(args.url)
    print(f"git-bug GraphQL: {GRAPHQL_URL}")

    # 1. md -> short tracking id
    md_map: dict[str, Path] = {}
    for f in sorted(BUGS_DIR.glob("BUG-*.md")):
        m = TRACK_RE.search(f.read_text(encoding="utf-8", errors="replace")[:600])
        if m:
            md_map[m.group(1)] = f
    print(f"markdown archives with tracking id: {len(md_map)}")

    # 2. git-bug issues -> opening comment id
    bugs = all_bugs()
    print(f"git-bug issues: {len(bugs)}")
    by_short = {b["humanId"]: b for b in bugs}

    targets: list[tuple[str, Path, dict]] = []
    if args.only:
        nums = [n.strip() for n in args.only.split(",") if n.strip()]
        for n in nums:
            f = BUGS_DIR / f"BUG-{n}.md"
            if f not in [Path("x")]:  # placeholder; resolve via map below
                pass
            found = None
            for short, path in md_map.items():
                if path.name == f.name:
                    found = (short, path)
                    break
            if not found:
                print(f"SKIP BUG-{n}: no tracking id in md")
                continue
            short, path = found
            bug = by_short.get(short)
            if not bug:
                print(f"SKIP BUG-{n}: git-bug issue {short} not found")
                continue
            targets.append((short, path, bug))
    else:
        for short, path in md_map.items():
            bug = by_short.get(short)
            if bug:
                targets.append((short, path, bug))
    print(f"targets: {len(targets)}")

    ok = fail = skipped = 0
    for i, (short, path, bug) in enumerate(targets, 1):
        comments = ((bug.get("comments") or {}).get("nodes")) or []
        if not comments:
            skipped += 1
            print(f"[{i}/{len(targets)}] {path.name}: no opening comment, SKIP")
            continue
        msg = build_message(path, bug.get("title") or "")
        if not msg:
            skipped += 1
            print(f"[{i}/{len(targets)}] {path.name}: empty body, SKIP")
            continue
        if args.dry_run:
            print(f"[{i}/{len(targets)}] {path.name} -> comment {comments[0]['id'][:8]} "
                  f"({len(msg)} chars)")
            continue
        d = gql(
            "mutation($i: BugEditCommentInput!){ bugEditComment(input:$i){ clientMutationId "
            "bug{ id status } operation { id date target } } }",
            {"i": {"targetPrefix": comments[0]["id"], "message": msg,
                   "clientMutationId": f"orighub-fill-{short}"}},
        )
        if "errors" in d:
            fail += 1
            print(f"[{i}/{len(targets)}] {path.name}: ERROR {d['errors']}")
        else:
            ok += 1
            if ok % 25 == 0 or i == len(targets):
                print(f"[{i}/{len(targets)}] filled ok={ok} fail={fail} skip={skipped}")
    print(f"DONE ok={ok} fail={fail} skipped={skipped}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
