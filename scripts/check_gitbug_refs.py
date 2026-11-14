#!/usr/bin/env python3
"""检查 git-bug 的 refs/bugs 存储是否完整（BUG-1008）。

## 为什么需要这个脚本

git-bug 把每个缺陷存成一条 `refs/bugs/<64 位 sha256>`：
ref 名 = `sha256(首个 op 的 JSON 原文)`，ref 值 = 该实体链的 tip commit。

2026-11-14 事故：两次并发 mutation 各写一次 ref，Windows 上最终留下
**0 字节的 loose ref 文件**。`git for-each-ref` 只是打一行
`warning: ignoring broken ref ...` 就跳过（计数少 2 也照样退出 0），
但 go-git 读 ref 目录时直接 `ref file is empty`，整个 git-bug
（webui / CLI / GraphQL）一起不可用 —— 所有缺陷流程入口全断。

所以判据必须比 `git for-each-ref` 更严：**逐文件看字节**。

## 判据（任一命中即红）

L1 `ref file is empty`      —— loose ref 文件 0 字节
L2 `invalid sha in ref`     —— 内容不是 40/64 位 hex
L3 `ref name is not sha256` —— loose ref 名不是 64 位 hex（git-bug 规则）
L4 `missing object`         —— ref 指向的对象不在对象库

> L5「loose 与 packed 同 ref 不同值」**不算失败**：这是 git 的正常语义
> （packed-refs 保留旧值，loose 覆盖新值），只在输出里记一笔 `shadowed`。

## 用法

    python scripts/check_gitbug_refs.py            # 人读输出，异常退出 1
    python scripts/check_gitbug_refs.py --json     # 机器读
    python scripts/check_gitbug_refs.py --self-test # 自检（隔离临时仓库，不碰本仓）
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HEX40 = re.compile(r"^[0-9a-f]{40}$")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
SEVERITY = {
    "empty_ref": "L1 ref file is empty",
    "invalid_sha": "L2 invalid sha in ref",
    "bad_ref_name": "L3 ref name is not sha256",
    "missing_object": "L4 missing object",
}


def git(repo: Path, args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(repo)] + args,
                          capture_output=True, text=True)


def git_common_dir(repo: Path) -> Path:
    out = git(repo, ["rev-parse", "--git-common-dir"]).stdout.strip()
    if not out:
        raise SystemExit("not a git repository: %s" % repo)
    p = Path(out)
    return p if p.is_absolute() else (repo / p).resolve()


def objects_exist(repo: Path, shas: list[str]) -> dict[str, bool]:
    """批量判定对象是否存在（一次 cat-file --batch-check，1000+ ref 也秒级）。"""
    uniq = sorted(set(shas))
    if not uniq:
        return {}
    out = subprocess.run(
        ["git", "-C", str(repo), "cat-file", "--batch-check=%(objectname) %(objecttype)"],
        input="\n".join(uniq) + "\n", capture_output=True, text=True).stdout
    alive: set[str] = set()
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1] == "commit":
            alive.add(parts[0])
    return {s: (s in alive) for s in uniq}


def object_exists(repo: Path, sha: str) -> bool:
    return objects_exist(repo, [sha]).get(sha, False)


def read_packed(gitdir: Path) -> dict[str, str]:
    """packed-refs -> {refname: sha}（只取 refs/bugs）。"""
    f = gitdir / "packed-refs"
    if not f.is_file():
        return {}
    out: dict[str, str] = {}
    for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
        if not line or line.startswith("#") or line.startswith("^"):
            continue
        parts = line.split()
        if len(parts) != 2:
            continue
        sha, ref = parts
        if ref.startswith("refs/bugs/"):
            out[ref] = sha
    return out


def scan(repo: Path, check_objects: bool = True) -> dict:
    """全量扫描 refs/bugs，返回 {problems, stats}。"""
    return scan_gitdir(repo, git_common_dir(repo), check_objects=check_objects)


def selftest() -> int:
    """隔离临时仓库自检：每个判据都要有「必中」样本 + 一个「健康不误报」样本。"""
    ok = True
    tmp = Path(tempfile.mkdtemp(prefix="refcheck_"))
    try:
        repo = tmp / "repo"
        repo.mkdir()
        git(repo, ["init", "-q", "-b", "main"])
        git(repo, ["config", "user.email", "t@example.com"])
        git(repo, ["config", "user.name", "t"])
        (repo / "a.txt").write_text("x", encoding="utf-8")
        git(repo, ["add", "a.txt"])
        git(repo, ["commit", "-q", "-m", "init"])
        head = git(repo, ["rev-parse", "HEAD"]).stdout.strip()
        good_name = "a" * 64
        bad_name = "b" * 40

        def fresh() -> Path:
            gd = tmp / ("gd_" + str(len(list(tmp.iterdir()))))
            (gd / "refs" / "bugs").mkdir(parents=True)
            return gd

        def check(label: str, got: bool, want: bool) -> None:
            nonlocal ok
            if got != want:
                ok = False
                print("  FAIL %s (got=%s want=%s)" % (label, got, want))
            else:
                print("  ok   %s -> %s" % (label, got))

        # 1 健康样本不误报
        gd = fresh()
        (gd / "refs" / "bugs" / good_name).write_text(head + "\n", encoding="utf-8")
        res = scan_gitdir(repo, gd)
        check("T01 健康 ref 不误报", res["stats"]["problems"] == 0, True)

        # 2 空 ref
        gd = fresh()
        (gd / "refs" / "bugs" / good_name).write_text("", encoding="utf-8")
        res = scan_gitdir(repo, gd)
        check("T02 0 字节 ref 被 L1 抓住",
              any(p["kind"] == "empty_ref" for p in res["problems"]), True)

        # 3 非法内容
        gd = fresh()
        (gd / "refs" / "bugs" / good_name).write_text("HEAD\n", encoding="utf-8")
        res = scan_gitdir(repo, gd)
        check("T03 非 hex 内容被 L2 抓住",
              any(p["kind"] == "invalid_sha" for p in res["problems"]), True)

        # 4 ref 名不是 sha256（40 位伪 id）
        gd = fresh()
        (gd / "refs" / "bugs" / bad_name).write_text(head + "\n", encoding="utf-8")
        res = scan_gitdir(repo, gd)
        check("T04 40 位 ref 名被 L3 抓住",
              any(p["kind"] == "bad_ref_name" for p in res["problems"]), True)

        # 5 指向不存在的对象
        gd = fresh()
        ghost = "0" * 40
        (gd / "refs" / "bugs" / good_name).write_text(ghost + "\n", encoding="utf-8")
        res = scan_gitdir(repo, gd)
        check("T05 悬空 sha 被 L4 抓住",
              any(p["kind"] == "missing_object" for p in res["problems"]), True)

        # 6 loose 与 packed 值不同：这是正常语义，必须记 note 但**不判红**
        gd = fresh()
        (gd / "refs" / "bugs" / good_name).write_text(head + "\n", encoding="utf-8")
        (gd / "packed-refs").write_text(
            "# pack-refs with: peeled fully-peeled sorted\n%s refs/bugs/%s\n"
            % (head, good_name), encoding="utf-8")
        # 值相同：无 note
        res = scan_gitdir(repo, gd)
        check("T06 loose==packed 不产生 note", res["stats"]["shadowed"] == 0, True)
        (gd / "refs" / "bugs" / good_name).write_text("0" * 40 + "\n", encoding="utf-8")
        res = scan_gitdir(repo, gd, check_objects=False)
        check("T06b loose/packed 不同值记为 shadowed 而非失败",
              res["stats"]["shadowed"] == 1 and res["stats"]["problems"] == 0, True)

        # 7 packed 里的空/坏 sha
        gd = fresh()
        (gd / "packed-refs").write_text(
            "%s refs/bugs/%s\n" % (head, good_name), encoding="utf-8")
        res = scan_gitdir(repo, gd)
        check("T07 健康 packed 不误报", res["stats"]["problems"] == 0, True)

        # 8 反向证伪：旧判据（git for-each-ref 退出码）会放过空 ref
        real_gitdir = git_common_dir(repo)
        empty_ref = real_gitdir / "refs" / "bugs" / good_name
        empty_ref.parent.mkdir(parents=True, exist_ok=True)
        empty_ref.write_text("", encoding="utf-8")
        legacy = subprocess.run(["git", "-C", str(repo), "for-each-ref", "refs/bugs"],
                                capture_output=True)
        check("T08 反向证伪：for-each-ref 对空 ref 仍退出 0（故旧门禁不可能发现）",
              legacy.returncode == 0, True)
        res = scan_gitdir(repo, real_gitdir)
        check("T09 同一用例本脚本必红（empty_ref）",
              any(p["kind"] == "empty_ref" for p in res["problems"]), True)
        empty_ref.unlink()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("SELFTEST %s" % ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


def scan_gitdir(repo: Path, gitdir: Path, check_objects: bool = True) -> dict:
    """同 scan()，但显式指定 gitdir（自检用）。"""
    problems: list[dict] = []
    loose: dict[str, str] = {}
    pending: list[tuple[str, str]] = []
    bugs_dir = gitdir / "refs" / "bugs"
    if bugs_dir.is_dir():
        for f in sorted(bugs_dir.iterdir()):
            if not f.is_file():
                continue
            name = f.name
            raw = f.read_bytes()
            text = raw.decode("utf-8", errors="replace").strip()
            ref = "refs/bugs/" + name
            if not text:
                problems.append({"kind": "empty_ref", "ref": ref,
                                 "detail": "size=%d" % len(raw)})
                continue
            if not (HEX40.match(text) or HEX64.match(text)):
                problems.append({"kind": "invalid_sha", "ref": ref,
                                 "detail": text[:80]})
                continue
            if not HEX64.match(name):
                problems.append({"kind": "bad_ref_name", "ref": ref,
                                 "detail": "name_len=%d" % len(name)})
            loose[ref] = text
            pending.append((ref, text))
    packed = read_packed(gitdir)
    shadowed: list[dict] = []
    for ref, sha in packed.items():
        if not (HEX40.match(sha) or HEX64.match(sha)):
            problems.append({"kind": "invalid_sha", "ref": ref, "detail": sha[:80]})
            continue
        if ref in loose and loose[ref] != sha:
            shadowed.append({"ref": ref,
                             "detail": "loose=%s packed=%s" % (loose[ref][:12], sha[:12])})
        pending.append((ref, sha))
    if check_objects and pending:
        alive = objects_exist(repo, [sha for _ref, sha in pending])
        for ref, sha in pending:
            if not alive.get(sha, False):
                problems.append({"kind": "missing_object", "ref": ref, "detail": sha})
    return {"gitdir": str(gitdir),
            "stats": {"loose": len(loose), "packed": len(packed),
                      "total": len(set(loose) | set(packed)),
                      "shadowed": len(shadowed),
                      "problems": len(problems)},
            "shadowed": shadowed,
            "problems": problems}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=".")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--no-objects", action="store_true",
                    help="跳过对象存在性校验（大仓可加速）")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return selftest()

    res = scan(Path(args.repo).resolve(), check_objects=not args.no_objects)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print("GITDIR %s" % res["gitdir"])
        print("REFS loose=%d packed=%d total=%d shadowed=%d"
              % (res["stats"]["loose"], res["stats"]["packed"],
                 res["stats"]["total"], res["stats"].get("shadowed", 0)))
        for s in res.get("shadowed", []):
            print("NOTE loose overrides packed | %s | %s" % (s["ref"], s["detail"]))
        if not res["problems"]:
            print("PROBLEMS 0")
        for p in res["problems"]:
            print("PROBLEM %s | %s | %s" % (SEVERITY[p["kind"]], p["ref"], p["detail"]))
        print("SUMMARY %s" % ("PASS" if not res["problems"] else "FAIL"))
    return 0 if not res["problems"] else 1


if __name__ == "__main__":
    sys.exit(main())
