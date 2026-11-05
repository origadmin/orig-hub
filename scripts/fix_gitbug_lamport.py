#!/usr/bin/env python3
"""Repair git-bug lamport clock ordering violations in refs/bugs.

git-bug entity/dag/entity.go readSince() requires, for every parent->child
edge, parent.EditTime < child.EditTime. Two migrated entities were appended
with a repeated edit-clock value, so timeline/comments queries fail with
"lamport clock ordering doesn't match the DAG". The webui issue list asks
comments(first:1) for every row, so one bad entity breaks the whole list.

Default is audit-only. --apply rewrites ONLY the offending commit's tree entry
edit-clock-<N> -> edit-clock-<fresh>, keeping every other tree entry, the ops
blob, author, committer, message and parents byte-identical. A refs->sha
backup is written before any update-ref, and update-ref uses CAS.

Usage (run from the repo root):
  python scripts/fix_gitbug_lamport.py --audit
  python scripts/fix_gitbug_lamport.py --apply
"""
from __future__ import annotations

import argparse
import datetime
import re
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
BACKUP_DIR = Path(tempfile.gettempdir())


def git(args: list[str], data: bytes | None = None) -> bytes:
    p = subprocess.run(["git", "-C", str(REPO)] + args, input=data,
                       capture_output=True)
    if p.returncode:
        raise RuntimeError(f"git {args[0]} failed: {p.stderr[:300]!r}")
    return p.stdout


def batch_raw(hashes: list[str], want_type: str) -> dict[str, bytes]:
    """Read raw object bodies. bytes mode only (skill §4: never text=True)."""
    if not hashes:
        return {}
    out = git(["cat-file", "--batch"], ("\n".join(hashes) + "\n").encode())
    res: dict[str, bytes] = {}
    pos = 0
    while pos < len(out):
        nl = out.find(b"\n", pos)
        if nl < 0:
            break
        hdr = out[pos:nl].decode(errors="replace").split()
        if len(hdr) < 3:
            pos = nl + 1
            continue
        sha, typ, size = hdr[0], hdr[1], int(hdr[2])
        body = out[nl + 1: nl + 1 + size]
        pos = nl + 1 + size + 1
        if typ == want_type:
            res[sha] = body
    return res


def tree_entries(raw: bytes) -> tuple[int | None, str | None, list[str]]:
    names: list[str] = []
    i = 0
    while i < len(raw):
        sp = raw.find(b" ", i)
        z = raw.find(b"\0", sp)
        if sp < 0 or z < 0:
            break
        names.append(raw[sp + 1:z].decode(errors="replace"))
        i = z + 21
    edits = [int(n.split("-")[2]) for n in names if n.startswith("edit-clock-")]
    edit_name = next((n for n in names if n.startswith("edit-clock-")), None)
    return (max(edits) if edits else None), edit_name, names


def scan() -> dict:
    refs = git(["for-each-ref", "--format=%(refname) %(objectname)",
                "refs/bugs"]).decode().splitlines()
    ref_tips = {line.split()[0]: line.split()[1] for line in refs}
    tips = list(ref_tips.values())
    graph_lines = git(["rev-list", "--parents", "--stdin"],
                      ("\n".join(tips) + "\n").encode()).decode().splitlines()
    parents = {}
    for line in graph_lines:
        p = line.split()
        parents[p[0]] = p[1:]

    commits = batch_raw(list(parents), "commit")
    tree_of = {}
    for sha, body in commits.items():
        m = re.search(rb"^tree ([0-9a-f]{40})", body, re.M)
        if m:
            tree_of[sha] = m.group(1).decode()
    trees = batch_raw(sorted(set(tree_of.values())), "tree")
    clocks = {sha: tree_entries(body)[0] for sha, body in trees.items()}

    chains: dict[str, list[str]] = {}
    for ref, tip in ref_tips.items():
        chain: list[str] = []
        c = tip
        while c in parents and c:
            chain.append(c)
            ps = parents[c]
            c = ps[0] if ps else None
        chains[ref] = list(reversed(chain))

    global_max = max([v for v in clocks.values() if v is not None] or [0])
    violations = []
    for ref, chain in chains.items():
        seq = [clocks.get(tree_of.get(c)) for c in chain]
        if any(v is None for v in seq):
            violations.append({"ref": ref, "chain": chain, "seq": seq,
                               "index": None, "reason": "missing-clock"})
            continue
        idx = next((i for i in range(1, len(seq)) if seq[i] <= seq[i - 1]), None)
        if idx is not None:
            violations.append({"ref": ref, "chain": chain, "seq": seq,
                               "index": idx, "reason": "non-increasing"})
    return {"ref_tips": ref_tips, "parents": parents, "tree_of": tree_of,
            "trees": trees, "clocks": clocks, "chains": chains,
            "commits": commits, "global_max": global_max,
            "violations": violations}


def audit(state: dict) -> int:
    print(f"refs/bugs entities : {len(state['ref_tips'])}")
    print(f"max edit-clock     : {state['global_max']}")
    print(f"violations         : {len(state['violations'])}")
    for v in state["violations"]:
        print(f"  {v['ref'].split('/')[-1][:7]}  {v['reason']}  "
              f"seq={v['seq']}  bad_index={v['index']}")
    return len(state["violations"])


def apply(state: dict) -> int:
    vios = [v for v in state["violations"] if v["index"] is not None]
    if not vios:
        print("nothing to fix")
        return 0

    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    backup = BACKUP_DIR / f"bugrefs_backup_{ts}.txt"
    backup.write_text(git(["for-each-ref", "--format=%(refname) %(objectname)",
                           "refs/bugs"]).decode(), encoding="utf-8")
    print(f"backup refs->sha   : {backup}")

    fresh = state["global_max"]
    fixed = 0
    for v in vios:
        ref, chain, idx = v["ref"], v["chain"], v["index"]
        old_tip = state["ref_tips"][ref]
        new_parent = None
        # Rewrite the offending commit and every descendant (usually just the tip).
        for pos in range(idx, len(chain)):
            old_commit = chain[pos]
            tree_sha = state["tree_of"][old_commit]
            tree_raw = state["trees"][tree_sha]
            _, old_name, _ = tree_entries(tree_raw)
            if old_name is None:
                raise RuntimeError(f"no edit-clock entry in {tree_sha}")
            fresh += 1
            new_name = f"edit-clock-{fresh}"
            needle = (old_name + "\0").encode()
            if tree_raw.count(needle) != 1:
                raise RuntimeError(f"ambiguous edit-clock entry in {tree_sha}")
            new_tree_raw = tree_raw.replace(needle, (new_name + "\0").encode(), 1)
            new_tree = git(["hash-object", "-t", "tree", "-w", "--stdin"],
                           new_tree_raw).decode().strip()

            commit_raw = state["commits"][old_commit]
            old_tree_line = ("tree " + tree_sha).encode()
            if old_tree_line not in commit_raw:
                raise RuntimeError(f"tree line missing in {old_commit}")
            new_commit_raw = commit_raw.replace(
                old_tree_line, ("tree " + new_tree).encode(), 1)
            if new_parent is not None:
                old_parent = state["parents"][old_commit][0]
                new_commit_raw = new_commit_raw.replace(
                    ("parent " + old_parent).encode(),
                    ("parent " + new_parent).encode(), 1)
            new_commit = git(["hash-object", "-t", "commit", "-w", "--stdin"],
                             new_commit_raw).decode().strip()
            new_parent = new_commit
        if new_parent is None:
            continue
        git(["update-ref", ref, new_parent, old_tip])
        fixed += 1
        print(f"  FIXED {ref.split('/')[-1][:7]}  {v['seq']} -> "
              f"tip={new_parent[:8]}  (old tip {old_tip[:8]})")
    print(f"fixed entities     : {fixed}")
    return fixed


def main() -> int:
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--audit", action="store_true", help="read-only scan")
    g.add_argument("--apply", action="store_true", help="rewrite offending commits")
    args = ap.parse_args()

    state = scan()
    if args.audit:
        return 0 if audit(state) == 0 else 1
    audit(state)
    fixed = apply(state)
    if fixed == 0:
        return 0
    after = scan()
    print("--- post-fix audit ---")
    remaining = audit(after)
    if remaining:
        print("ERROR: violations remain; restore with the backup file")
        return 1
    print("OK: all refs/bugs chains are strictly increasing")
    return 0


if __name__ == "__main__":
    sys.exit(main())
