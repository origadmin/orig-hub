#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""bug_comment.py — 向 git-bug 实体追加一条评论，不改任何标签/状态。

用途：补证据、澄清 NG 请求、落裁定，而不触碰 stage / WAIT 标签。
与 bug_stage_advance.py（推进阶段）、bug_reopen_ng.py（NG 退回）正交。

用法：
  python scripts/bug_comment.py --prefix <7位id> --comment-file xxx.md [--apply]
  python scripts/bug_comment.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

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


def self_test() -> int:
    cases = [
        ("空评论拒", "", False),
        ("空白评论拒", "   \n  ", False),
        ("正常评论过", "## 澄清\n内容", True),
    ]
    passed = 0
    for name, msg, want in cases:
        got = bool(msg.strip())
        good = got == want
        passed += int(good)
        print(f"  {name}: {'PASS' if good else 'BROKEN'} got={got}")
    print(f"bug_comment: --self-test {passed}/{len(cases)}")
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
    print(f"追加评论 {bug['humanId']} ({len(message)} chars)")
    if not args.apply:
        print("DRY-RUN：未写 git-bug；确认后加 --apply")
        return 0

    r2 = gql(M_COMMENT, {"i": {
        "prefix": args.prefix,
        "message": message,
        "clientMutationId": f"orighub-comment-{args.prefix}",
    }})
    b2 = r2["data"]["bugAddComment"]["bug"]
    print(f"[OK] {b2['humanId']} status={b2['status']} 评论已追加（标签/状态未动）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
