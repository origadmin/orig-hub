#!/usr/bin/env python3
"""bug_stage_advance.py — 把 OPEN 缺陷从 stage:记录 推进到下一阶段并留痕。

用法：
  python scripts/bug_stage_advance.py --prefix <7位id> --to stage:完成 \
      --comment-file .workbuddy-ai/xxx.md [--async]

规则：git-bug 是唯一事实来源；每个实体恰好一个 stage:*（bug-registry §八）。
OK/NG 的签收权仍归用户，本脚本只推进我方阶段，不改 status。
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


def gql(query: str, variables: dict | None = None) -> dict:
    req = urllib.request.Request(
        URL,
        data=json.dumps({"query": query, "variables": variables or {}}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        body = OPENER.open(req, timeout=90).read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code}: {e.read().decode('utf-8','replace')[:400]}") from e
    r = json.loads(body)
    if "errors" in r:
        raise RuntimeError(r["errors"][0].get("message", str(r["errors"][0])))
    return r


def label_delta(current: Iterable[str], target: str, async_confirm: bool) -> tuple[list[str], list[str]]:
    """计算阶段标签增量；入口与出口必须互斥（BUG-1384）。

    目标 stage 已在 current 时不重复 added/removed：webui 同名 add/remove 会删掉 stage。
    """
    names = set(current)
    staged = {n for n in names if n.startswith("stage:")}
    added = set()
    if target not in names:
        added.add(target)
    if async_confirm and "WAIT:ASYNC" not in names:
        added.add("WAIT:ASYNC")
    removed = staged - {target}
    if async_confirm:
        removed |= {"WAIT:USER"} & names
    return sorted(added), sorted(removed)


def self_test() -> int:
    cases = [
        ("只换 stage", ["stage:记录"], "stage:分析", False,
         (["stage:分析"], ["stage:记录"])),
        ("转异步", ["stage:记录", "WAIT:USER"], "stage:完成", True,
         (["WAIT:ASYNC", "stage:完成"], ["WAIT:USER", "stage:记录"])),
        ("目标 stage 已在且转异步", ["stage:完成"], "stage:完成", True,
         (["WAIT:ASYNC"], [])),
        ("已多 stage 全清", ["stage:执行", "stage:验证"], "stage:完成", False,
         (["stage:完成"], ["stage:执行", "stage:验证"])),
        ("目标 stage 与异步等待均已在", ["stage:完成", "WAIT:ASYNC"], "stage:完成", True,
         ([], [])),
        ("保留其它标签", ["stage:记录", "CUSTOM"], "stage:分析", False,
         (["stage:分析"], ["stage:记录"])),
    ]
    passed = 0
    for name, current, target, async_confirm, want in cases:
        added, removed = label_delta(current, target, async_confirm)
        good = (added, removed) == want and not (set(added) & set(removed))
        passed += int(good)
        print(f"  {name}: {'PASS' if good else 'BROKEN'} got=({added}, {removed})")
    print(f"bug_stage_advance: --self-test {passed}/{len(cases)}")
    return 0 if passed == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prefix")
    ap.add_argument("--to", choices=[
        "stage:记录", "stage:分析", "stage:方案评审", "stage:确定",
        "stage:执行", "stage:验证", "stage:完成",
    ])
    ap.add_argument("--comment-file")
    ap.add_argument("--async", action="store_true", dest="async_confirm")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not args.prefix or not args.to or not args.comment_file:
        print("[FAIL] 必须给 --prefix / --to / --comment-file")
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
        print(f"[FAIL] {bug['humanId']} status={bug['status']}，本脚本只推进 OPEN")
        return 1
    names = [l["name"] for l in bug["labels"]]
    added, removed = label_delta(names, args.to, args.async_confirm)

    gql(M_COMMENT, {"i": {
        "prefix": args.prefix,
        "message": message,
        "clientMutationId": f"orighub-stage-advance-{args.prefix}",
    }})
    r2 = gql(M_LABELS, {"i": {
        "prefix": args.prefix,
        "added": added,
        "Removed": removed,  # 本 webui 版本字段大写 R
        "clientMutationId": f"orighub-stage-labels-{args.prefix}",
    }})
    b2 = r2["data"]["bugChangeLabels"]["bug"]
    final = sorted(l["name"] for l in b2["labels"])
    if args.to not in final or len([n for n in final if n.startswith("stage:")]) != 1:
        print(f"[FAIL] 阶段标签校验失败：{final}")
        return 1
    print(f"[OK] {b2['humanId']} status={b2['status']} labels={','.join(final)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
