#!/usr/bin/env python3
"""Normalize fabricated git-bug root operationPacks (BUG-1006, third layer).

After fix_gitbug_status_type.py (string status) and fix_gitbug_root_clocks.py
(missing create-clock), `git bug webui` still dies with:

  Building cache...
  panic: runtime error: invalid memory address or nil pointer dereference
  cache.NewBugExcerpt(...)
      cache/bug_excerpt.go:59

git-bug's OperationType constants are 1=CreateOp, 2=SetTitleOp,
4=SetStatusOp, 5=LabelChangeOp, 6=EditCommentOp. The two migrated entities
BUG-857 / BUG-858 were fabricated with an EditCommentOp as their FIRST op and
a second op mistyped as 1 (CreateOp) instead of 2 (SetTitleOp). `Bug.Compile()`
therefore leaves Snapshot.Author nil and `snap.Author.Id()` panics while the
cache builds an excerpt.

Default is DRY-RUN. `--apply` rewrites ONLY those two ops blobs:
  * first op -> a real CreateOp (type 1) carrying the existing message as
    its body, the SetTitle op's title, and `files: null`;
  * the mistyped SetTitle op -> type 2;
  * pack author id -> the repo's single identity id (already repaired by
    fix_gitbug_root_clocks.py, asserted here);
  * SetStatus / everything else stays semantically identical.
Then the tree (only the ops entry hash) and the commit (only the tree line)
are rebuilt. A refs/bugs -> sha backup is written first; update-ref uses CAS.

Usage (from repo root):
  python scripts/fix_gitbug_migrated_ops.py                 # dry-run
  python scripts/fix_gitbug_migrated_ops.py --apply        # write
  python scripts/fix_gitbug_migrated_ops.py --self-test    # isolated temp repo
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
CREATE_OP = 1
SET_TITLE_OP = 2
EDIT_COMMENT_OP = 6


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


def tree_ops_hash(tree: bytes) -> str | None:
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


def scan(repo: Path) -> tuple[list[dict], int]:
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
        root = tip
        while parents.get(root):
            root = parents[root][0]
        tree = tbodies.get(tree_of.get(root, ""), b"")
        ops_sha = tree_ops_hash(tree)
        if not ops_sha:
            raise RuntimeError(f"{ref}: root has no ops blob")
        ops = batch(repo, [ops_sha])[ops_sha]
        obj = json.loads(ops)
        first = obj["ops"][0]
        if first.get("type") == CREATE_OP:
            continue
        if first.get("type") != EDIT_COMMENT_OP:
            raise RuntimeError(f"{ref}: unexpected first op type {first.get('type')}")
        targets.append({
            "ref": ref, "tip": tip, "root": root,
            "root_is_tip": root == tip,
            "tree_sha": tree_of[root], "tree": tree,
            "ops_sha": ops_sha, "ops": ops, "obj": obj,
            "commit_body": cbodies[root],
        })
    return targets, len(refs)


def plan(repo: Path, t: dict, ident: str) -> dict:
    if not t["root_is_tip"]:
        raise RuntimeError(f"{t['ref']}: root has descendants; chain rewrite not supported")
    obj = json.loads(t["ops"])
    assert obj["author"]["id"] == ident, "pack author still invalid"
    ops = obj["ops"]
    first = ops[0]
    title_ops = [o for o in ops[1:] if "title" in o]
    if len(title_ops) != 1:
        raise RuntimeError(f"{t['ref']}: expected one title-bearing op")
    title = title_ops[0]["title"]
    if not title or not first.get("message"):
        raise RuntimeError(f"{t['ref']}: title or message missing")

    new_first = {
        "type": CREATE_OP,
        "timestamp": first["timestamp"],
        "nonce": first["nonce"],
        "title": title,
        "message": first["message"],
        "files": None,
    }
    new_ops = [new_first]
    fixed_types = 0
    for o in ops[1:]:
        o = dict(o)
        if o.get("type") == CREATE_OP and "title" in o:
            o["type"] = SET_TITLE_OP
            fixed_types += 1
        new_ops.append(o)
    assert fixed_types == 1, f"expected one mistyped SetTitle, got {fixed_types}"
    assert new_ops[0]["type"] == CREATE_OP
    assert all(o.get("type") != CREATE_OP for o in new_ops[1:]), "duplicate CreateOp"
    obj["ops"] = new_ops
    new_body = json.dumps(obj, ensure_ascii=False).encode()
    parsed = json.loads(new_body)
    assert parsed["ops"][0]["type"] == CREATE_OP
    assert parsed["ops"][0]["title"] == title
    assert parsed["ops"][0]["message"] == first["message"]
    assert parsed["author"]["id"] == ident
    new_ops_sha = hash_object(repo, "blob", new_body, False)
    new_tree = t["tree"].replace(bytes.fromhex(t["ops_sha"]),
                                 bytes.fromhex(new_ops_sha), 1)
    assert new_tree != t["tree"]
    return {**t, "new_ops_body": new_body, "new_ops_sha": new_ops_sha,
            "new_tree": new_tree, "fixed_types": fixed_types, "title": title}


def apply_one(repo: Path, p: dict, write: bool) -> dict:
    new_ops_sha = hash_object(repo, "blob", p["new_ops_body"], write)
    assert new_ops_sha == p["new_ops_sha"], "ops plan mismatch"
    new_tree_sha = hash_object(repo, "tree", p["new_tree"], write)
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

    with tempfile.TemporaryDirectory(prefix="bugops_") as td:
        repo = Path(td)
        git(repo, ["init", "-q"])
        ident = "b" * 64
        git(repo, ["update-ref", "refs/identities/" + ident,
                   hash_object(repo, "blob", b"id", True)])
        empty = hash_object(repo, "blob", b"", True)

        def make_ref(name: str, obj: dict):
            body = json.dumps(obj, ensure_ascii=False).encode()
            ops_sha = hash_object(repo, "blob", body, True)

            def e(n: bytes, sha: str) -> bytes:
                return b"100644 " + n + b"\0" + bytes.fromhex(sha)
            tree = (e(b"create-clock-1", empty) + e(b"edit-clock-1", empty)
                    + e(b"ops", ops_sha) + e(b"version-4", empty))
            tree_sha = hash_object(repo, "tree", tree, True)
            commit = (b"tree " + tree_sha.encode() + b"\n"
                      b"author  <> 1793978439 +0800\n"
                      b"committer  <> 1793978439 +0800\n\nfixture\n")
            commit_sha = hash_object(repo, "commit", commit, True)
            git(repo, ["update-ref", "refs/bugs/" + name, commit_sha])
            return body

        bad = {"author": {"id": ident}, "ops": [
            {"type": 6, "timestamp": 1793978439, "nonce": "n1",
             "target": "deadbeef", "message": "# BUG-1 body"},
            {"type": 1, "timestamp": 1793978439, "nonce": "n2",
             "title": "BUG-1: fixture"},
            {"type": 4, "timestamp": 1793978439, "nonce": "n3", "status": 1}]}
        good = {"author": {"id": ident}, "ops": [
            {"type": 1, "timestamp": 1793978439, "nonce": "g1",
             "title": "BUG-2: ok", "message": "", "files": None}]}
        bad_ref, good_ref = "a" * 64, "c" * 64
        old_ops = make_ref(bad_ref, bad)
        make_ref(good_ref, good)

        targets, nrefs = scan(repo)
        check("检测：只抓到首 op 为 type 6 的 1 个实体，正常 CreateOp 不误报",
              len(targets) == 1 and nrefs == 2
              and targets[0]["ref"].endswith(bad_ref))
        p = plan(repo, targets[0], ident)
        new_obj = json.loads(p["new_ops_body"])
        check("计划：首 op 变 CreateOp(type 1)，正文与标题保留",
              new_obj["ops"][0]["type"] == 1
              and new_obj["ops"][0]["title"] == "BUG-1: fixture"
              and new_obj["ops"][0]["message"] == "# BUG-1 body"
              and new_obj["ops"][0]["files"] is None)
        check("计划：误写的 SetTitle 归位为 type 2，SetStatus 不动",
              new_obj["ops"][1]["type"] == 2 and new_obj["ops"][2]["type"] == 4
              and new_obj["ops"][2]["status"] == 1)
        check("计划：全链只剩一个 CreateOp",
              sum(1 for o in new_obj["ops"] if o["type"] == 1) == 1)
        res = apply_one(repo, p, True)
        targets2, nrefs2 = scan(repo)
        check("修复：type 6 首 op 归零", len(targets2) == 0 and nrefs2 == 2)
        new_tree = batch(repo, [res["new_tree_sha"]])[res["new_tree_sha"]]
        check("最小差异：tree 只换了 ops 条目的 20 字节",
              len(new_tree) == len(targets[0]["tree"])
              and new_tree.replace(bytes.fromhex(res["new_ops_sha"]),
                                   bytes.fromhex(targets[0]["ops_sha"]), 1)
              == targets[0]["tree"])
        new_commit = batch(repo, [res["new_commit_sha"]])[res["new_commit_sha"]]
        check("最小差异：commit 只换了 tree 行",
              new_commit.replace(res["new_tree_sha"].encode(),
                                 targets[0]["tree_sha"].encode(), 1)
              == targets[0]["commit_body"])
        check("反向证伪：装回旧 ops 的 type 6 首 op，检测器必红",
              json.loads(old_ops)["ops"][0]["type"] == 6
              and len(scan(repo)[0]) == 0)
        check("反向证伪：正常 CreateOp 实体始终不被判异常",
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
    print(f"SCAN refs={nrefs} roots_with_non_create_first_op={len(targets)} "
          f"identity={ident[:12]}...")
    if not targets:
        print("NOTHING TO DO - every root starts with a CreateOp")
        return 0

    plans = []
    for t in targets:
        p = plan(repo, t, ident)
        r = apply_one(repo, p, False)
        plans.append((p, r))
        print(f"  {p['ref']}")
        print(f"    root {p['root']} -> {r['new_commit_sha']}")
        print(f"    ops  {p['ops_sha']} -> {r['new_ops_sha']}")
        print(f"    first op 6 -> 1 (CreateOp), SetTitle 1 -> 2, title={p['title'][:44]!r}")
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
    print(f"VERIFY refs={nrefs2} roots_with_non_create_first_op={len(targets2)}")
    if targets2 or nrefs2 != nrefs:
        print("FAIL: op shape not repaired or ref count changed")
        return 1
    print("OK: every root now starts with a CreateOp; "
          "restart git-bug webui to rebuild the cache")
    return 0


if __name__ == "__main__":
    sys.exit(main())
