#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""bug_reopen_ng.py — 用户对已完成/已挂异步的条目报 NG 时，单条退回 OPEN + stage:分析。

与 `bug_async_confirm.py close --ng` 的区别：
- 后者只在「批量确认会话」里按编号 NG 时跑，评论是通用模板；
- 本脚本用于用户**直接**对某条已 stage:完成 / WAIT:ASYNC 的条目复报 NG，
  评论文件可由首报对齐（现象/漏项/请求三段），不预设模板。

硬约束：
- 只动 OPEN 且当前带 WAIT:ASYNC 或 stage:完成 的条目；不碰已 CLOSED。
- 去 WAIT:ASYNC / 所有 stage:*，加 WAIT:USER + stage:分析（NG 要用户重新卷入）。
- 先写评论再改标签；标签校验通过才算成功。
- 不改 status（仍 OPEN），不替用户签收。

用法：
  python scripts/bug_reopen_ng.py --prefix <7位id> --comment-file xxx.md [--apply]
  python scripts/bug_reopen_ng.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Iterable

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:3658/graphql")
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
Q_ONE = (
    "query($p:String!){repository{bug(prefix:$p){"
    "humanId title status labels{name}}}}"
)
M_COMMENT = (
    "mutation($i:BugAddCommentInput!){bugAddComment(input:$i){"
    "bug{humanId status}}}"
)
M_LABELS = (
    "mutation($i:BugChangeLabelInput!){bugChangeLabels(input:$i){"
    "bug{humanId status labels{name}}}}"
)
TARGET_STAGE = "stage:分析"
USER_WAIT = "WAIT:USER"
ASYNC_WAIT = "WAIT:ASYNC"


def gql(query: str, variables: dict | None = None) -> dict:
    req = urllib.request.Request(
        URL,
        data=json.dumps({"query": query, "variables": variables or {}}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        body = OPENER.open(req, timeout=90).read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:400]}") from e
    r = json.loads(body)
    if "errors" in r:
        raise RuntimeError(r["errors"][0].get("message", str(r["errors"][0])))
    return r


def label_delta(current: Iterable[str]) -> tuple[list[str], list[str]]:
    """NG 退回：旧 stage 与 WAIT:ASYNC 出集，目标 stage 与 WAIT:USER 入集。

    入口与出口必须互斥（BUG-1384）：目标已存在就不再 added，也不进 removed，
    否则 webui 的同名 add/remove 会把 stage:* 直接删掉。
    """
    names = set(current)
    staged = {n for n in names if n.startswith("stage:")}
    added = set()
    if TARGET_STAGE not in names:
        added.add(TARGET_STAGE)
    if USER_WAIT not in names:
        added.add(USER_WAIT)
    removed = (staged - {TARGET_STAGE}) | ({ASYNC_WAIT} & names)
    return sorted(added), sorted(removed)


def self_test() -> int:
    cases = [
        ("完成+异步退回", ["WAIT:ASYNC", "stage:完成"],
         (["WAIT:USER", "stage:分析"], ["WAIT:ASYNC", "stage:完成"])),
        ("裸完成退回", ["stage:完成"],
         (["WAIT:USER", "stage:分析"], ["stage:完成"])),
        ("已在分析幂等", ["WAIT:USER", "stage:分析"], ([], [])),
        ("分析但异步", ["WAIT:ASYNC", "stage:分析"],
         (["WAIT:USER"], ["WAIT:ASYNC"])),
        ("目标阶段已在但无用户等待", ["stage:分析"],
         (["WAIT:USER"], [])),
        ("保留其它标签", ["WAIT:ASYNC", "stage:完成", "CUSTOM"],
         (["WAIT:USER", "stage:分析"], ["WAIT:ASYNC", "stage:完成"])),
    ]
    passed = 0
    for name, cur, want in cases:
        added, removed = label_delta(cur)
        good = (added, removed) == want and not (set(added) & set(removed))
        passed += int(good)
        print(f"  {name}: {'PASS' if good else 'BROKEN'} got=({added}, {removed})")
    print(f"bug_reopen_ng: --self-test {passed}/{len(cases)}")
    return 0 if passed == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prefix")
    ap.add_argument("--comment-file")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not args.prefix or not args.comment_file:
        print("[FAIL] 必须给 --prefix / --comment-file")
        return 2

    with open(args.comment_file, "r", encoding="utf-8") as f:
        message = f.read().strip()
    if not message:
        print("[FAIL] 评论文件为空")
        return 2

    r = gql(Q_ONE, {"p": args.prefix})
    bug = (r.get("data") or {}).get("repository", {}).get("bug")
    if not bug:
        print(f"[FAIL] 短 id {args.prefix} 不存在")
        return 1
    if bug["status"] != "OPEN":
        print(f"[FAIL] {bug['humanId']} status={bug['status']}，NG 复报只处理 OPEN 条目")
        return 1
    names = [l["name"] for l in bug["labels"]]
    if ASYNC_WAIT not in names and TARGET_STAGE not in names and "stage:完成" not in names:
        print(f"[FAIL] {bug['humanId']} 不在完成/异步态（labels={names}），拒绝退回")
        return 1
    added, removed = label_delta(names)
    print(f"NG 退回 {bug['humanId']}: +{added} -{removed}")
    if not args.apply:
        print("DRY-RUN：未写 git-bug；确认后加 --apply")
        return 0

    gql(M_COMMENT, {"i": {
        "prefix": args.prefix,
        "message": message,
        "clientMutationId": f"orighub-ng-reopen-{args.prefix}",
    }})
    r2 = gql(M_LABELS, {"i": {
        "prefix": args.prefix,
        "added": added,
        "Removed": removed,  # 本 webui 版本字段大写 R
        "clientMutationId": f"orighub-ng-labels-{args.prefix}",
    }})
    b2 = r2["data"]["bugChangeLabels"]["bug"]
    final = sorted(l["name"] for l in b2["labels"])
    stages = [n for n in final if n.startswith("stage:")]
    if b2["status"] != "OPEN" or stages != [TARGET_STAGE] or USER_WAIT not in final:
        print(f"[FAIL] NG 退回标签校验失败：status={b2['status']} labels={final}")
        return 1
    print(f"[OK] {b2['humanId']} status={b2['status']} labels={','.join(final)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
