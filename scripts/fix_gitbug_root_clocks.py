#!/usr/bin/env python3
"""Repair git-bug root operationPacks that lack a creation lamport clock.

Symptom (2026-11-14, BUG-1006), second layer after fix_gitbug_status_type.py:
  PS> git bug webui
  Building cache...
  Error: creation lamport time not set

git-bug entity/dag/entity.go::readSince() rejects a root whose operationPack has
CreateTime <= 0; operation_pack.go::readOperationPackClock() derives that value
exclusively from a `create-clock-N` entry in the root git tree. Two migrated
entities (BUG-857 / BUG-858) were fabricated without that entry, so the cache
aborts before any op is decoded. One of them additionally has an empty
`author.id`, which unmarshallPack() rejects with "missing author".

Default is DRY-RUN. `--apply`:
  * adds ONE `create-clock-N` tree entry (empty blob, N taken from the root's
    own `edit-clock-N`, matching git-bug's Write() layout);
  * replaces a single empty `"author": {"id": ""}` with the repo's only
    identity id, byte-locally (no JSON re-serialization);
  * rebuilds the tree and commit, changing nothing else: author, committer,
    timestamp, message, parents, ops bytes (except the id), edit-clock-* and
    version-4 stay intact.
A refs/bugs -> sha backup is written first and update-ref uses CAS.

Usage (from repo root):
  python scripts/fix_gitbug_root_clocks.py                 # dry-run
  python scripts/fix_gitbug_root_clocks.py --apply        # write
  python scripts/fix_gitbug_root_clocks.py --self-test    # isolated temp repo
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
EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
AUTHOR_EMPTY_RE = re.compile(rb'("author"\s*:\s*\{\s*"id"\s*:\s*)""')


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


def parse_tree(body: bytes) -> list[tuple[bytes, bytes, bytes]]:
    out, i = [], 0
    while i < len(body):
        sp = body.find(b" ", i)
        if sp < 0:
            break
        nul = body.find(b"\0", sp)
        if nul < 0:
            break
        out.append((body[i:sp], body[sp + 1:nul], body[nul + 1:nul + 21]))
        i = nul + 21
    return out


def build_tree(entries: list[tuple[bytes, bytes, bytes]]) -> bytes:
    # git trees are name-sorted; all entries here are blobs.
    return b"".join(m + b" " + n + b"\0" + h
                    for m, n, h in sorted(entries, key=lambda e: e[1]))


def hash_object(repo: Path, typ: str, body: bytes, write: bool) -> str:
    args = ["hash-object", "-t", typ]
    if write:
        args.append("-w")
    args.append("--stdin")
    return git(repo, args, body).decode().strip()


def identity_id(repo: Path) -> str:
    rows = git(repo, ["for-each-ref", "--format=%(refname)",
                      "refs/identities"]).decode().strip().splitlines()
    ids = [r.rsplit("/", 1)[-1] for r in rows if r.strip()]
    if len(ids) != 1:
        raise RuntimeError(f"expected exactly one identity ref, got {ids!r}")
    return ids[0]


def root_of(repo: Path, tip: str, parents: dict[str, list[str]]) -> str:
    cur = tip
    while parents.get(cur):
        cur = parents[cur][0]
    return cur


def scan(repo: Path) -> tuple[list[dict], int]:
    """Find root commits with no create-clock-* entry; return (targets, ref_count)."""
    rows = git(repo, ["for-each-ref", "--format=%(refname) %(objectname)",
                      "refs/bugs"]).decode().strip().splitlines()
    refs = [r.split() for r in rows if r.strip()]
    tips = [r[1] for r in refs]
    commits = git(repo, ["rev-list", "--stdin"],
                  ("\n".join(tips) + "\n").encode()).decode().split() if tips else []
    cbodies = batch(repo, commits)
    parents = {s: [x.decode() for x in re.findall(rb"parent ([0-9a-f]{40})", b)]
               for s, b in cbodies.items()}
    tree_of = {}
    for s, b in cbodies.items():
        m = re.search(rb"tree ([0-9a-f]{40})", b)
        if m:
            tree_of[s] = m.group(1).decode()
    tbodies = batch(repo, sorted(set(tree_of.values())))

    targets = []
    for ref, tip in refs:
        root = root_of(repo, tip, parents)
        tree = tbodies.get(tree_of.get(root, ""), b"")
        entries = parse_tree(tree)
        names = [n for _m, n, _h in entries]
        if any(n.startswith(b"create-clock-") for n in names):
            continue
        edit = [n for n in names if n.startswith(b"edit-clock-")]
        if len(edit) != 1:
            raise RuntimeError(f"{ref}: expected one edit-clock entry, got {edit!r}")
        n = int(edit[0].rsplit(b"-", 1)[1].decode())
        if n <= 0:
            raise RuntimeError(f"{ref}: edit-clock value must be > 0, got {n}")
        ops_entry = [h for _m, nm, h in entries if nm == b"ops"]
        if len(ops_entry) != 1:
            raise RuntimeError(f"{ref}: expected one ops entry")
        targets.append({
            "ref": ref, "tip": tip, "root": root,
            "root_is_tip": root == tip,
            "clock_n": n,
            "tree_sha": tree_of[root], "tree": tree,
            "entries": entries,
            "ops_sha": ops_entry[0].hex(),
            "commit_body": cbodies[root],
        })
    return targets, len(refs)


def plan(repo: Path, t: dict, ident: str) -> dict:
    if not t["root_is_tip"]:
        raise RuntimeError(f"{t['ref']}: root has descendants; chain rewrite not supported")
    ops = batch(repo, [t["ops_sha"]])[t["ops_sha"]]
    new_ops, n_author = AUTHOR_EMPTY_RE.subn(
        lambda m: m.group(1) + b'"' + ident.encode() + b'"', ops, count=1)
    obj = json.loads(new_ops)
    assert obj["author"]["id"] == ident, "author id still empty"
    assert isinstance(obj["ops"], list) and obj["ops"], "ops lost"

    new_ops_sha = hash_object(repo, "blob", new_ops, False)
    new_entries = [(m, n, bytes.fromhex(new_ops_sha) if n == b"ops" else h)
                   for m, n, h in t["entries"]]
    new_entries.append((b"100644", f"create-clock-{t['clock_n']}".encode(),
                        bytes.fromhex(EMPTY_BLOB)))
    new_tree = build_tree(new_entries)
    return {
        **t,
        "ops": ops, "new_ops_body": new_ops, "n_author": n_author,
        "new_ops_sha": new_ops_sha, "new_tree": new_tree,
    }


def apply_one(repo: Path, p: dict, write: bool) -> dict:
    new_ops_sha = hash_object(repo, "blob", p["new_ops_body"], write)
    assert new_ops_sha == p["new_ops_sha"], "ops plan mismatch"
    new_tree = p["new_tree"]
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
    checks, failed = 0, []

    def check(label, ok):
        nonlocal checks
        checks += 1
        print(("PASS " if ok else "FAIL ") + label)
        if not ok:
            failed.append(label)

    with tempfile.TemporaryDirectory(prefix="bugclock_") as td:
        repo = Path(td)
        git(repo, ["init", "-q"])
        empty_for_id = hash_object(repo, "blob", b"identity-fixture", True)
        git(repo, ["update-ref", "refs/identities/" + "b" * 64, empty_for_id])
        empty = hash_object(repo, "blob", b"", True)
        assert empty == EMPTY_BLOB

        def entry(name: bytes, sha: str) -> tuple:
            return (b"100644", name, bytes.fromhex(sha))

        def make_ref(hexname: str, ops: bytes, with_clock: bool, author: str):
            ops_sha = hash_object(repo, "blob", ops, True)
            es = ([entry(b"create-clock-5", empty)] if with_clock else []) + [
                entry(b"edit-clock-9" if with_clock else b"edit-clock-1", empty),
                entry(b"ops", ops_sha), entry(b"version-4", empty)]
            tree = build_tree(es)
            tree_sha = hash_object(repo, "tree", tree, True)
            commit = (b"tree " + tree_sha.encode() + b"\n"
                      b"author  <> 1793978439 +0800\n"
                      b"committer  <> 1793978439 +0800\n\nfixture\n")
            commit_sha = hash_object(repo, "commit", commit, True)
            git(repo, ["update-ref", "refs/bugs/" + hexname, commit_sha])
            return ops_sha, tree, commit_sha

        bad_ops = (b'{"author":{"id":""},"ops":['
                   b'{"type":6,"message":"fixture","target":"deadbeef"},'
                   b'{"type":1,"title":"BUG-1: fixture"},'
                   b'{"type":4,"status":1}]}')
        good_ops = (b'{"author":{"id":"' + b"b" * 64 + b'"},"ops":['
                    b'{"type":1,"title":"BUG-2: ok","files":null}]}')
        bad_ref = "a" * 64
        good_ref = "c" * 64
        make_ref(bad_ref, bad_ops, False, "")
        make_ref(good_ref, good_ops, True, "b" * 64)

        targets, nrefs = scan(repo)
        check("检测：只抓到缺 create-clock 的 1 个根，正常实体不误报",
              len(targets) == 1 and nrefs == 2 and targets[0]["ref"].endswith(bad_ref))
        check("检测：clock 值取根自身的 edit-clock（这里是 1）",
              targets[0]["clock_n"] == 1)
        p = plan(repo, targets[0], "b" * 64)
        check("计划：空 author 恰好替换 1 处", p["n_author"] == 1)
        check("计划：author id 填成仓库唯一 identity",
              json.loads(p["new_ops_body"])["author"]["id"] == "b" * 64)
        new_names = [n for _m, n, _h in parse_tree(p["new_tree"])]
        check("计划：新增 create-clock-1 且条目按名排序",
              b"create-clock-1" in new_names
              and new_names == sorted(new_names)
              and len(new_names) == len(targets[0]["entries"]) + 1)
        res = apply_one(repo, p, True)
        targets2, nrefs2 = scan(repo)
        check("修复：缺 create-clock 的根归零", len(targets2) == 0 and nrefs2 == 2)
        new_tree = batch(repo, [res["new_tree_sha"]])[res["new_tree_sha"]]
        old_names = [n for _m, n, _h in parse_tree(targets[0]["tree"])]
        check("最小差异：新树只多 create-clock-1 一个条目",
              len(parse_tree(new_tree)) == len(old_names) + 1
              and all(n in [x for _m, x, _h in parse_tree(new_tree)] for n in old_names))
        new_commit = batch(repo, [res["new_commit_sha"]])[res["new_commit_sha"]]
        check("最小差异：commit 只换 tree 行",
              new_commit.replace(res["new_tree_sha"].encode(),
                                 targets[0]["tree_sha"].encode(), 1)
              == targets[0]["commit_body"])
        # 反向变异：再挂一个缺 create-clock 的 ref，检测器必须抓到它
        rev_ops = (b'{"author":{"id":"' + b"b" * 64 + b'"},"ops":['
                   b'{"type":1,"title":"BUG-3: reverse"}]}')
        make_ref("d" * 64, rev_ops, False, "b" * 64)
        rev_targets, _ = scan(repo)
        check("反向证伪：装回缺 create-clock 的树，检测器必红",
              len(rev_targets) == 1 and rev_targets[0]["ref"].endswith("d" * 64))
        check("反向证伪：装回空 author，检测器必红",
              len(AUTHOR_EMPTY_RE.findall(bad_ops)) == 1
              and len(AUTHOR_EMPTY_RE.findall(p["new_ops_body"])) == 0)
        check("反向证伪：已有 create-clock 的正常根不会被判为异常",
              all(not t["ref"].endswith(good_ref) for t in scan(repo)[0]))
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
    ident = identity_id(repo)
    targets, nrefs = scan(repo)
    n_empty = sum(1 for t in targets
                  if AUTHOR_EMPTY_RE.search(batch(repo, [t["ops_sha"]])[t["ops_sha"]]))
    print(f"SCAN refs={nrefs} roots_without_create_clock={len(targets)} "
          f"empty_author={n_empty} identity={ident[:12]}...")
    if not targets:
        print("NOTHING TO DO - every root has a create-clock entry")
        return 0

    plans = []
    for t in targets:
        p = plan(repo, t, ident)
        r = apply_one(repo, p, False)
        plans.append((p, r))
        print(f"  {p['ref']}")
        print(f"    root {p['root']} -> {r['new_commit_sha']}")
        print(f"    add  create-clock-{p['clock_n']} "
              f"(edit-clock-{p['clock_n']}), empty_blob={EMPTY_BLOB[:12]}...")
        print(f"    ops  {p['ops_sha']} -> {r['new_ops_sha']} "
              f"(author_id_fixes={p['n_author']})")
        print(f"    tree {p['tree_sha']} -> {r['new_tree_sha']}")

    if not args.apply:
        print("DRY-RUN: no refs or objects written. Re-run with --apply to repair.")
        return 0

    backup = Path(tempfile.gettempdir()) / f"bugrefs_backup_{int(time.time())}.txt"
    backup.write_bytes(git(repo, ["for-each-ref",
                                  "--format=%(refname) %(objectname)", "refs/bugs"]))
    print(f"BACKUP {backup}")

    for p, r in plans:
        real = apply_one(repo, p, True)
        assert real["new_commit_sha"] == r["new_commit_sha"], "plan changed during apply"
        print(f"APPLIED {p['ref']} -> {real['new_commit_sha']}")

    targets2, nrefs2 = scan(repo)
    print(f"VERIFY refs={nrefs2} roots_without_create_clock={len(targets2)}")
    if targets2 or nrefs2 != nrefs:
        print("FAIL: root clocks not repaired or ref count changed")
        return 1
    print("OK: every root now carries a create-clock entry; "
          "restart git-bug webui to rebuild the cache")
    return 0


if __name__ == "__main__":
    sys.exit(main())
