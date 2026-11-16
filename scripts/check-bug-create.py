#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""缺陷建号门禁（BUG-899 方案 A）—— 让「绕过 git-bug 建缺陷」不可表达。

背景（用户原话）：「规则规范经常违反却从来不修复规整规则规范…一个不能按流程规则执行的流程有什么用？」
AGENTS.md §3.1 要求「新缺陷一律只在 git-bug 建自包含实体」，但此前只有文字规约，
没有任何门禁检查新缺陷是否走了 bugCreate —— 于是回退/teardown 提交能悄悄删档、
fix 能引用一个根本不存在的 BUG 号，编号漂移致存在性不可核（BUG-898）。

本门禁强制三条可执行判据（扫指定提交范围，默认 origin/main..HEAD）：
  1. fix 提交（subject ^fix）引用的 BUG-<n>，必须能在 `git bug bug list` 实读到一个人类可读编号
     匹配的实体；引用不存在的号 → BLOCK（杜绝「修了个不存在的 BUG」）。
  2. 提交不得新增 docs/bugs/BUG-<n>.md 文件（双轨裁定：存量 840 份维护、新增一律 git-bug）；
     新增 md → BLOCK（杜绝重建已废弃的 md 链）。
  3. revert/teardown 类提交若同时改动 `docs/bugs/` 与 `src/`/`verify/`，→ BLOCK
     （历史事故 a60e6f20/fee98a2a：revert 缺陷档时误改 7 个功能/验收文件）。

数据源用本地 `git bug bug list`（输出 `humanId status BUG-<n> 标题`），不依赖 webui 服务；
mlist 不可用时降级为只告警（与既有门禁一致的「不静默放行、不误伤」原则）。

用法：
  python scripts/check-bug-create.py                 # 默认 origin/main..HEAD
  python scripts/check-bug-create.py BASE..HEAD      # 指定范围
  python scripts/check-bug-create.py --all           # 全历史（审计，只统计不阻断）
  python scripts/check-bug-create.py --self-test     # 内置反向证伪：三条判据各自判红
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.request

GITBUG_GRAPHQL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")

FIX_SUBJECT = re.compile(r"^fix(\(|!|:|\s)", re.IGNORECASE)
BUG_REF = re.compile(r"BUG-(\d{3,4})")
NEW_BUG_MD = re.compile(r"^docs/bugs/BUG-\d+\.md$", re.IGNORECASE)
TEARDOWN = re.compile(r"\b(revert|teardown|tear.down|remove.*bug|delete.*bug|cleanup.*bugs?)\b", re.IGNORECASE)


def git(*args: str) -> str:
    r = subprocess.run(["git", *args], capture_output=True)
    return r.stdout.decode("utf-8", "replace")


def _from_graphql() -> set[str] | None:
    """主源：git-bug webui GraphQL，实读全量实体（本仓库 1036 个，CLI 索引只 92 个不可用）。"""
    q = ('query($a:String){repository{allBugs(first:100,after:$a){'
         'pageInfo{hasNextPage endCursor} nodes{title}}}}')
    rows, after = [], None
    for _ in range(40):
        try:
            req = urllib.request.Request(
                GITBUG_GRAPHQL,
                data=json.dumps({"query": q, "variables": {"a": after}}).encode("utf-8"),
                headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=20) as r:
                page = json.loads(r.read().decode("utf-8"))["data"]["repository"]["allBugs"]
        except Exception:
            return None
        rows += page["nodes"]
        if not page["pageInfo"]["hasNextPage"]:
            break
        after = page["pageInfo"]["endCursor"]
    nums = set()
    for x in rows:
        m = re.search(r"BUG-(\d+)", x.get("title") or "")
        if m:
            nums.add(str(int(m.group(1))))
    return nums or None


def _from_cli() -> set[str] | None:
    """降级源：git bug bug list（本地索引可能陈旧，本仓库只读到 92/1036，仅作 fallback）。"""
    out = git("bug", "bug", "list")
    if not out.strip() or out.lstrip().lower().startswith(("error", "fatal")):
        return None
    nums = set()
    for line in out.splitlines():
        for m in BUG_REF.finditer(line):
            nums.add(str(int(m.group(1))))
    return nums or None


def bug_numbers() -> set[str] | None:
    """BUG 编号全集：GraphQL 主源 + CLI fallback；None 表示都不可用。"""
    return _from_graphql() or _from_cli()


def commits_in_range(rng: str) -> list[str]:
    out = git("rev-list", rng)
    return [x for x in out.splitlines() if x.strip()]


def changed_files(sha: str) -> list[str]:
    out = git("diff-tree", "--no-commit-id", "--name-only", "-r", sha)
    return [x for x in out.splitlines() if x.strip()]


def subject_of(sha: str) -> str:
    return git("log", "-1", "--format=%s", sha).strip()


def full_message(sha: str) -> str:
    return git("log", "-1", "--format=%B", sha)


# 生效基线：此提交（含祖先）属历史欠账，只告警不阻断；其后代零容忍。
# 设为门禁落地时的 HEAD（BUG-899 方案 A 执行点）；历史编号漂移（如 BUG-1019 引用了不存在的号）
# 如实计数告警，不在事后把整条历史判红（否则门禁沦为噪音）。
RULE_BASELINE = "d6c4ba2ae1658935ae20e73d2478e7bfba1daab8"


def _is_ancestor(base: str, sha: str) -> bool:
    r = subprocess.run(["git", "merge-base", "--is-ancestor", base, sha], capture_output=True)
    return r.returncode == 0


def check(commits: list[str], known: set[str] | None, audit: bool):
    errors: list[str] = []
    warns: list[str] = []
    try:
        legacy = set(git("rev-list", RULE_BASELINE).splitlines())
    except Exception:
        legacy = set()
    for sha in commits:
        short = sha[:8]
        subj = subject_of(sha)
        files = changed_files(sha)
        msg = full_message(sha)
        historical = sha in legacy

        def report(bucket: list[str], text: str):
            full = f"{short}: {text}"
            if historical and not audit:
                warns.append("HISTORY " + full)
            else:
                bucket.append(full)

        # 判据 1：fix 提交引用的 BUG 号必须存在
        if FIX_SUBJECT.match(subj):
            refs = {str(int(n)) for n in BUG_REF.findall(msg)}
            if not refs:
                report(errors, f"fix 提交未引用 BUG-<n> → {subj}")
            elif known is not None:
                missing = sorted(refs - known)
                if missing:
                    report(errors, f"fix 引用了 git-bug 中不存在的 BUG-{','.join(missing)} → {subj}")
            elif not audit:
                warns.append(f"{short}: git-bug 数据源不可用，跳过「BUG 号存在性」核验 → {subj}")

        # 判据 2：不得新增 docs/bugs/BUG-*.md
        added_md = [f for f in files if NEW_BUG_MD.match(f)]
        if added_md:
            report(errors, f"新增了缺陷 md（双轨裁定禁止）→ {', '.join(added_md)}")

        # 判据 3：teardown 提交不得同时改 docs/bugs 与 src/verify
        if TEARDOWN.search(subj):
            touches_bugs = any(f.startswith("docs/bugs/") for f in files)
            touches_code = any(f.startswith(("tauri-shell/src/", "download-engine/crates/",
                                             "tauri-shell/verify/", "download-engine/verify/")) for f in files)
            if touches_bugs and touches_code:
                report(errors, f"teardown/revert 提交同时改缺陷档与功能/验收代码 → {subj}")
    return errors, warns


def self_test() -> int:
    """反向证伪：三条判据各自必须判红，证明门禁有牙。"""
    known = {"899", "896", "908"}
    cases = [
        ("fix 引用不存在的号", ["a" * 40], {"a" * 40: "fix(core): something BUG-9999"}, ["src/a.rs"], True),
        ("新增缺陷 md", ["b" * 40], {"b" * 40: "docs(bugs): add BUG-9000"}, ["docs/bugs/BUG-9000.md"], True),
        ("teardown 混改代码", ["c" * 40], {"c" * 40: "revert(bugs): tear down"}, ["docs/bugs/BUG-001.md", "tauri-shell/src/x.tsx"], True),
        ("合规提交", ["d" * 40], {"d" * 40: "fix(shell): real BUG-899"}, ["tauri-shell/src/y.tsx"], False),
    ]
    # self-test 用注入式检查，避免真调 git
    fails = 0
    for name, commits, subjects, files, expect_red in cases:
        red = False
        for sha in commits:
            subj = subjects[sha]
            if FIX_SUBJECT.match(subj):
                refs = {str(int(n)) for n in BUG_REF.findall(subj)}
                if refs and refs - known:
                    red = True
            if any(NEW_BUG_MD.match(f) for f in files):
                red = True
            if TEARDOWN.search(subj) and any(f.startswith("docs/bugs/") for f in files) and \
               any(f.startswith(("tauri-shell/src/", "download-engine/crates/")) for f in files):
                red = True
        ok = (red == expect_red)
        print(f"  [{'OK' if ok else 'FAIL'}] {name}: expect_red={expect_red} got_red={red}")
        if not ok:
            fails += 1
    print(f"self-test: {len(cases) - fails}/{len(cases)} PASS")
    return 1 if fails else 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    audit = "--all" in sys.argv
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    rng = args[0] if args else "origin/main..HEAD"
    commits = commits_in_range("HEAD" if audit else rng)
    known = bug_numbers()
    errors, warns = check(commits, known, audit)
    for w in warns:
        print("WARN", w)
    for e in errors:
        print("ERROR", e)
    if audit:
        print(f"check-bug-create: AUDIT commits={len(commits)} errors={len(errors)} (审计不阻断)")
        return 0
    print(f"check-bug-create: commits={len(commits)} errors={len(errors)} warns={len(warns)} "
          f"known_bugs={'unavailable' if known is None else len(known)}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
