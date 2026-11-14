#!/usr/bin/env python3
"""Repair git-bug ops blobs with a string `status` field.

Symptom (2026-11-14, BUG-1006): `git bug webui` dies while building its cache with
  Error: json: cannot unmarshal string into Go struct field Operation.status of type common.Status
because two migrated CreateOp packs wrote `"status": "open"` (string) while git-bug's
common.Status is an int enum (1=open, 2=closed). The cache never finishes, so GraphQL
comments queries report "ref not found" and the single queue entry point is blocked.

Default is DRY-RUN. `--apply` rewrites ONLY the offending `ops` blob byte slice
(`"status": "open"` -> `"status": 1`), then rebuilds the tree (only the ops entry's
20-byte hash changes) and the commit (only the tree line changes). Author, committer,
timestamp, message, parents, edit-clock-* and version-4 entries stay byte-identical.
A full refs/bugs -> sha backup is written before any update-ref, and update-ref uses CAS.

Usage (from repo root):
  python scripts/fix_gitbug_status_type.py                 # dry-run
  python scripts/fix_gitbug_status_type.py --apply        # write (user-authorized)
  python scripts/fix_gitbug_status_type.py --self-test    # isolated repo, no main-repo writes
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

DEFAULT_REPO = Path(__file__).resolve().parents[1]
STATUS_INT = {"open": 1, "closed": 2}
STR_STATUS_RE = re.compile(rb'"status"\s*:\s*"(open|closed)"')


def git(repo: Path, args: list[str], data: bytes | None = None) -> bytes:
    p = subprocess.run(["git", "-C", str(repo)] + args, input=data,
                       capture_output=True)
    if p.returncode:
        raise RuntimeError(f"git {args[0]} failed: {p.stderr[:300]!r}")
    return p.stdout


def batch(repo: Path, hashes: list[str]) -> dict[str, bytes]:
    if not hashes:
        return {}
    out = git(repo, ["cat-file", "--batch"],
              ("\n".join(hashes) + "\n").encode())
    res, pos = {}, 0
    while pos < len(out):
        nl = out.find(b"\n", pos)
        if nl < 0:
            break
        hdr = out[pos:nl].decode(errors="replace").split()
        if len(hdr) < 3:
            pos = nl + 1
            continue
        sha, _typ, size = hdr[0], hdr[1], int(hdr[2])
        res[sha] = out[nl + 1: nl + 1 + size]
        pos = nl + 1 + size + 1
    return res


def ops_blob_of(tree: bytes) -> str | None:
    i = 0
    while i < len(tree):
        sp = tree.find(b" ", i)
        if sp < 0:
            break
        nul = tree.find(b"\0", sp)
        if nul < 0:
            break
        if tree[sp + 1:nul] == b"ops":
            return tree[nul + 1:nul + 21].hex()
        i = nul + 21
    return None


def bad_op_count(repo: Path) -> tuple[int, list[tuple[str, str, str]]]:
    """Return (number of string-status ops, [(ref, commit, ops_blob_sha)])."""
    rows = git(repo, ["for-each-ref", "--format=%(refname) %(objectname)",
                      "refs/bugs"]).decode().strip().splitlines()
    refs = [r.split() for r in rows if r.strip()]
    tips = [r[1] for r in refs]
    owner = {}
    for name, tip in refs:
        for c in git(repo, ["rev-list", tip]).decode().split():
            owner.setdefault(c, name)
    commits = git(repo, ["rev-list", "--stdin"],
                  ("\n".join(tips) + "\n").encode()).decode().split() if tips else []

    cbodies = batch(repo, commits)
    tree_of = {}
    for sha, body in cbodies.items():
        m = re.search(rb"tree ([0-9a-f]{40})", body)
        if m:
            tree_of[sha] = m.group(1).decode()
    tbodies = batch(repo, sorted(set(tree_of.values())))
    ops_of = {}
    for csha, tsha in tree_of.items():
        h = ops_blob_of(tbodies.get(tsha, b""))
        if h:
            ops_of[csha] = h
    blobs = batch(repo, sorted(set(ops_of.values())))

    count, targets = 0, []
    for csha, osha in ops_of.items():
        body = blobs.get(osha, b"")
        hits = STR_STATUS_RE.findall(body)
        if hits:
            count += len(hits)
            targets.append((owner.get(csha, "?"), csha, osha))
    return count, sorted(targets)


def hash_object(repo: Path, typ: str, body: bytes, write: bool) -> str:
    args = ["hash-object", "-t", typ]
    if write:
        args.append("-w")
    args.append("--stdin")
    return git(repo, args, body).decode().strip()


def plan_one(repo: Path, ref: str, commit: str, ops_sha: str):
    """Compute the replacement objects; returns a dict describing the change."""
    ops = batch(repo, [ops_sha])[ops_sha]

    def sub(m: re.Match) -> bytes:
        return b'"status": ' + str(STATUS_INT[m.group(1).decode()]).encode()

    new_ops, n = STR_STATUS_RE.subn(sub, ops)
    if n == 0:
        raise AssertionError("no string status in the reported blob")
    # json.loads must now succeed with an int status (no silent corruption)
    obj = json.loads(new_ops)
    for op in obj.get("ops", []):
        if "status" in op:
            assert isinstance(op["status"], int), "status still not int"

    commit_body = batch(repo, [commit])[commit]
    m = re.search(rb"tree ([0-9a-f]{40})", commit_body)
    tree_sha = m.group(1).decode()
    tree = batch(repo, [tree_sha])[tree_sha]
    old_entry = bytes.fromhex(ops_sha)
    assert old_entry in tree, "ops blob hash not found in tree"

    return {
        "ref": ref, "commit": commit, "old_ops": ops_sha,
        "new_ops_body": new_ops, "tree": tree, "tree_sha": tree_sha,
        "old_tree_entry": old_entry, "commit_body": commit_body,
        "substitutions": n,
    }


def apply_one(repo: Path, p: dict, write: bool) -> dict:
    new_ops_sha = hash_object(repo, "blob", p["new_ops_body"], write)
    new_tree = p["tree"].replace(p["old_tree_entry"], bytes.fromhex(new_ops_sha), 1)
    new_tree_sha = hash_object(repo, "tree", new_tree, write)
    new_commit_body = re.sub(rb"tree [0-9a-f]{40}",
                             b"tree " + new_tree_sha.encode(),
                             p["commit_body"], count=1)
    new_commit_sha = hash_object(repo, "commit", new_commit_body, write)
    if write:
        old_tip = git(repo, ["rev-parse", p["ref"]]).decode().strip()
        git(repo, ["update-ref", p["ref"], new_commit_sha, old_tip])
    return {"new_ops_sha": new_ops_sha, "new_tree_sha": new_tree_sha,
            "new_commit_sha": new_commit_sha}


def self_test() -> int:
    """Isolated temp repo: prove the detector has teeth and the repair is minimal."""
    checks, failed = 0, []

    def check(label, ok):
        nonlocal checks
        checks += 1
        print(("PASS " if ok else "FAIL ") + label)
        if not ok:
            failed.append(label)

    with tempfile.TemporaryDirectory(prefix="bugstat_") as td:
        repo = Path(td)
        git(repo, ["init", "-q"])
        ops = (b'{"author":{"id":"abc"},"ops":['
               b'{"type":6,"message":"fixture"},'
               b'{"type":1,"title":"BUG-1: fixture"},'
               b'{"type":4,"status": "open"}]}')
        ops_sha = hash_object(repo, "blob", ops, True)
        clock_sha = hash_object(repo, "blob", b"", True)
        # Build a tree with three entries, matching git-bug's commit layout.
        def entry(mode: bytes, name: bytes, sha: str) -> bytes:
            return mode + b" " + name + b"\0" + bytes.fromhex(sha)
        tree = (entry(b"100644", b"edit-clock-1", clock_sha)
                + entry(b"100644", b"ops", ops_sha)
                + entry(b"100644", b"version-4", clock_sha))
        tree_sha = hash_object(repo, "tree", tree, True)
        commit = (b"tree " + tree_sha.encode() + b"\n"
                  b"author  <> 1793978439 +0800\n"
                  b"committer  <> 1793978439 +0800\n\nBUG-1 create\n")
        commit_sha = hash_object(repo, "commit", commit, True)
        ref = "refs/bugs/" + "a" * 40
        git(repo, ["update-ref", ref, commit_sha])

        n, targets = bad_op_count(repo)
        check("检测：坏实体被抓到 1 处字符串 status", n == 1 and len(targets) == 1)
        p = plan_one(repo, targets[0][0], targets[0][1], targets[0][2])
        check("计划：恰好 1 处替换", p["substitutions"] == 1)
        check("计划：新 ops 的 status 是 int 1",
              json.loads(p["new_ops_body"])["ops"][2]["status"] == 1)

        res = apply_one(repo, p, True)
        n2, _ = bad_op_count(repo)
        check("修复：字符串 status 归零", n2 == 0)
        new_tree = batch(repo, [res["new_tree_sha"]])[res["new_tree_sha"]]
        check("最小差异：tree 只换了 ops 条目的 20 字节",
              len(new_tree) == len(p["tree"])
              and new_tree.replace(bytes.fromhex(res["new_ops_sha"]),
                                   p["old_tree_entry"], 1) == p["tree"])
        new_commit = batch(repo, [res["new_commit_sha"]])[res["new_commit_sha"]]
        check("最小差异：commit 只换了 tree 行",
              new_commit.replace(res["new_tree_sha"].encode(),
                                 p["tree_sha"].encode(), 1) == p["commit_body"])
        check("反向证伪：装回旧 ops 检测器必红",
              len(STR_STATUS_RE.findall(ops)) == 1)
        check("反向证伪：正常 int status 不被误报",
              len(STR_STATUS_RE.findall(b'{"status": 1}')) == 0)
    print(f"SELFTEST {checks - len(failed)}/{checks}")
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="write the repair (default: dry-run)")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()

    repo = DEFAULT_REPO
    n, targets = bad_op_count(repo)
    print(f"SCAN refs/bugs string_status_ops={n} offending_commits={len(targets)}")
    if not targets:
        print("NOTHING TO DO - all ops status fields are int enums")
        return 0

    plans = []
    for ref, commit, ops_sha in targets:
        p = plan_one(repo, ref, commit, ops_sha)
        r = apply_one(repo, p, False)
        plans.append((p, r))
        print(f"  {ref}")
        print(f"    commit {commit} -> {r['new_commit_sha']}")
        print(f"    ops    {ops_sha} -> {r['new_ops_sha']} "
              f"(substitutions={p['substitutions']})")
        print(f"    tree   {p['tree_sha']} -> {r['new_tree_sha']}")

    if not args.apply:
        print("DRY-RUN: no refs or objects written. Re-run with --apply to repair.")
        return 0

    backup = Path(tempfile.gettempdir()) / f"bugrefs_backup_{int(time.time())}.txt"
    snapshot = git(repo, ["for-each-ref", "--format=%(refname) %(objectname)",
                          "refs/bugs"])
    backup.write_bytes(snapshot)
    print(f"BACKUP {backup}")

    for p, r in plans:
        real = apply_one(repo, p, True)
        assert real["new_commit_sha"] == r["new_commit_sha"], "plan changed during apply"
        print(f"APPLIED {p['ref']} -> {real['new_commit_sha']}")

    n2, _ = bad_op_count(repo)
    print(f"VERIFY string_status_ops={n2}")
    if n2:
        print("FAIL: string status still present")
        return 1
    print("OK: refs/bugs now has only int status enums; restart git-bug webui to rebuild cache")
    return 0


if __name__ == "__main__":
    sys.exit(main())
