#!/usr/bin/env python3
"""bug_async_confirm.py — WAIT:USER 的异步批量确认流程（平时不跑，按用户触发）。

子命令：
  list                 汇总 OPEN 缺陷：异步队列 / 即时待确认 / 我方 active
  session              打印异步确认会话清单（stage + 是否具备关闭资格）
  park [--apply]       把 WAIT:USER / WAIT:USER:REPLACE 一次性转入 WAIT:ASYNC（保留 OPEN）
  close --ok ID ...    仅按编号 OK 关闭；NG 走 --ng ID=原因；禁止 --all 无编号批量关
  --self-test          纯函数反向证伪：无编号 / 混合 --all / NG 格式错必须被拒

唯一事实来源：git-bug GraphQL。webui 端口运行时从 GITBUG_GRAPHQL 取，脚本不写死端口。
规则真源：docs/rules/bug-registry.md §七.6；docs/rules/continuous-flow.md §三/§六。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from collections import Counter
from typing import Iterable

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:3658/graphql")
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ASYNC = "WAIT:ASYNC"
PARK_SOURCES = {"WAIT:USER", "WAIT:USER:REPLACE"}
CLOSE_READY_STAGES = {"stage:完成", "stage:验证"}
NG_STAGE = "stage:分析"
CLOSED_STAGE = "stage:关闭"

Q_ALL_OPEN = (
    "query($q:String!,$first:Int!){repository{allBugs(query:$q,first:$first){"
    "totalCount pageInfo{hasNextPage} nodes{"
    "humanId id title status labels{name}"
    "}}}}"
)
Q_ONE = (
    "query($p:String!){repository{bug(prefix:$p){"
    "humanId id title status labels{name}"
    "}}}"
)
M_COMMENT = (
    "mutation($i:BugAddCommentInput!){bugAddComment(input:$i){"
    "bug{humanId status}}}"
)
M_LABELS = (
    "mutation($i:BugChangeLabelInput!){bugChangeLabels(input:$i){"
    "bug{humanId status labels{name}}}}"
)
M_CLOSE = (
    "mutation($i:BugStatusCloseInput!){bugStatusClose(input:$i){"
    "bug{humanId status}}}"
)
M_OPEN = (
    "mutation($i:BugStatusOpenInput!){bugStatusOpen(input:$i){"
    "bug{humanId status}}}"
)


class GqlError(RuntimeError):
    pass


def gql(query: str, variables: dict | None = None) -> dict:
    req = urllib.request.Request(
        URL,
        data=json.dumps({"query": query, "variables": variables or {}}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        body = OPENER.open(req, timeout=90).read()
    except urllib.error.HTTPError as e:
        raise GqlError(f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:500]}") from e
    r = json.loads(body)
    if "errors" in r:
        raise GqlError(r["errors"][0].get("message", str(r["errors"][0])))
    return r


def labels(bug: dict) -> set[str]:
    return {l["name"] for l in bug.get("labels") or []}


def stage(bug: dict) -> str:
    found = sorted(l for l in labels(bug) if l.startswith("stage:"))
    return found[0] if found else "-"


def all_open() -> list[dict]:
    r = gql(Q_ALL_OPEN, {"q": "status:open", "first": 1000})
    conn = r["data"]["repository"]["allBugs"]
    if conn["pageInfo"]["hasNextPage"]:
        raise GqlError(f"OPEN 超过 1000 条（total={conn['totalCount']}），需要分页后再跑")
    return conn["nodes"]


def resolve(bug_id: str, nodes: list[dict] | None = None) -> dict:
    """BUG-NNN 走标题匹配；其余按 git-bug 7 位短 id。"""
    if bug_id.startswith("BUG-"):
        pool = nodes if nodes is not None else all_open()
        hits = [b for b in pool if b["title"].startswith(bug_id + ":")]
        if len(hits) != 1:
            raise GqlError(f"{bug_id} 在 OPEN 中命中 {len(hits)} 条，拒绝猜测")
        return hits[0]
    r = gql(Q_ONE, {"p": bug_id})
    b = r["data"]["repository"]["bug"]
    if not b:
        raise GqlError(f"短 id {bug_id} 不存在")
    return b


def mutation_id(tag: str) -> str:
    return f"orighub-async-confirm-{tag}-{os.getpid()}"


def add_comment(bug_id: str, message: str) -> None:
    gql(M_COMMENT, {"i": {
        "prefix": bug_id,
        "message": message,
        "clientMutationId": mutation_id("comment"),
    }})


def change_labels(bug_id: str, added: Iterable[str], removed: Iterable[str]) -> None:
    payload = {
        "prefix": bug_id,
        "added": sorted(set(added)),
        "Removed": sorted(set(removed)),  # 本 webui 版本字段大写 R（bug-registry §四.7）
        "clientMutationId": mutation_id("labels"),
    }
    gql(M_LABELS, {"i": payload})


def cmd_list(args: argparse.Namespace) -> int:
    nodes = all_open()
    async_q = [b for b in nodes if ASYNC in labels(b)]
    immediate = [b for b in nodes if "WAIT:USER" in labels(b) and ASYNC not in labels(b)]
    active = [b for b in nodes if b not in async_q and b not in immediate]
    print(f"OPEN total={len(nodes)} WAIT:ASYNC={len(async_q)} WAIT:USER={len(immediate)} active={len(active)}")
    for name, bucket in (("WAIT:ASYNC", async_q), ("WAIT:USER", immediate), ("active", active)):
        c = Counter(stage(b) for b in bucket)
        print(f"  {name}: " + ", ".join(f"{k}={v}" for k, v in sorted(c.items())))
    if args.detail:
        for name, bucket in (("ASYNC", async_q), ("IMMEDIATE", immediate), ("ACTIVE", active)):
            print(f"\n--- {name} ---")
            for b in sorted(bucket, key=lambda x: x["humanId"]):
                print(f"{b['humanId']} [{stage(b)}] {','.join(sorted(labels(b)))} :: {b['title']}")
    return 0


def cmd_session(args: argparse.Namespace) -> int:
    nodes = [b for b in all_open() if ASYNC in labels(b)]
    ready = [b for b in nodes if stage(b) in CLOSE_READY_STAGES]
    print(f"异步确认会话：{len(nodes)} 条，其中关闭资格 {len(ready)} 条（stage:完成/验证），其余只裁定不关闭")
    print("关闭前必须逐条具备四栏（现象/对策内容/判据/判定）；缺栏不得进 OK 列表。")
    for b in sorted(nodes, key=lambda x: x["humanId"]):
        mark = "CLOSE-READY" if stage(b) in CLOSE_READY_STAGES else "DECIDE-ONLY"
        print(f"{b['humanId']} [{mark}] [{stage(b)}] {b['title']}")
    return 0


def park_target(b: dict) -> bool:
    lb = labels(b)
    if ASYNC in lb:
        return False
    if lb & PARK_SOURCES:
        return True
    # stage:完成 = 我方已宣布修好；按 §七「fixed 默认待确认」也必须进异步队列，
    # 不许因为没有 WAIT:USER 就从 OPEN 分桶里消失。
    return "stage:完成" in lb


def cmd_park(args: argparse.Namespace) -> int:
    nodes = all_open()
    targets = [b for b in nodes if park_target(b)]
    print(f"park 候选 {len(targets)} 条（WAIT:USER* / 裸 stage:完成 → WAIT:ASYNC，保持 OPEN，保留 WAIT:USER:REPLACE）")
    if not args.apply:
        for b in sorted(targets, key=lambda x: x["humanId"])[:20]:
            print(f"  DRY {b['humanId']} [{stage(b)}] {b['title']}")
        if len(targets) > 20:
            print(f"  ... 其余 {len(targets) - 20} 条略（--apply 执行）")
        return 0
    done = 0
    for b in targets:
        bid = b["humanId"]
        remove = {"WAIT:USER"} & labels(b)
        change_labels(bid, [ASYNC], remove)
        if not args.no_comment:
            origin = "WAIT:USER" if "WAIT:USER" in labels(b) else (
                "WAIT:USER:REPLACE" if "WAIT:USER:REPLACE" in labels(b) else "裸 stage:完成"
            )
            add_comment(
                bid,
                f"异步确认流程：本条从 {origin} 转入 WAIT:ASYNC，状态保持 OPEN。\n"
                "平时不处理、不自动关闭；仅在用户发起「批量确认」会话时按编号回 OK / NG：\n"
                "OK 才关闭，NG 退回 open 并追加复报。四栏（现象/对策内容/判据/判定）以本 bug 评论为准。",
            )
        done += 1
    print(f"[OK] parked {done} 条")
    return 0


def parse_ng(items: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for item in items:
        if "=" not in item:
            raise GqlError(f"NG 必须写 ID=原因，收到 {item!r}")
        bid, reason = item.split("=", 1)
        bid, reason = bid.strip(), reason.strip()
        if not bid or not reason:
            raise GqlError(f"NG 的编号或原因为空：{item!r}")
        out[bid] = reason
    return out


def guard_close_args(ok: list[str], ng: list[str], ask_all: bool) -> None:
    if ask_all:
        raise GqlError("禁止 --all 无编号批量关闭；必须逐条 --ok BUG-NNN")
    if not ok and not ng:
        raise GqlError("必须给 --ok BUG-NNN 或 --ng BUG-NNN=原因，拒绝空操作")


def cmd_close(args: argparse.Namespace) -> int:
    try:
        guard_close_args(args.ok, args.ng, args.all)
        ng_map = parse_ng(args.ng)
    except GqlError as e:
        print("[FAIL]", e)
        return 2
    nodes = all_open()
    ok_ids = [resolve(x, nodes)["humanId"] for x in args.ok]
    ng_ids = {resolve(x, nodes)["humanId"]: r for x, r in ng_map.items()}
    print(f"关闭批次：OK={','.join(ok_ids) or '-'} NG={','.join(ng_ids) or '-'}")
    if not args.apply:
        print("DRY-RUN：未写 git-bug；确认后加 --apply")
        return 0
    for bid in ok_ids:
        b = resolve(bid, nodes)
        if ASYNC not in labels(b):
            raise GqlError(f"{bid} 不在 WAIT:ASYNC 队列，拒绝绕过异步会话关闭")
        add_comment(bid, "异步批量确认会话：用户按编号 OK，确认关闭。对策内容/判据见本 bug 既有评论。")
        gql(M_CLOSE, {"i": {"prefix": bid, "clientMutationId": mutation_id("close")}})
        change_labels(
            bid,
            [CLOSED_STAGE],
            sorted({ASYNC, "WAIT:USER", "WAIT:USER:REPLACE"}
                   | {l for l in labels(b) if l.startswith("stage:") and l != CLOSED_STAGE}),
        )
        print(f"[OK] CLOSED {bid}")
    for bid, reason in ng_ids.items():
        b = resolve(bid, nodes)
        add_comment(
            bid,
            f"异步批量确认会话：用户判 NG：{reason}\n"
            "已退回 OPEN，脱离 WAIT:ASYNC，追加复报；按 NG 原因重新走分析/执行，不修改既有判据。",
        )
        gql(M_OPEN, {"i": {"prefix": bid, "clientMutationId": mutation_id("reopen")}})
        change_labels(
            bid,
            ["WAIT:USER", NG_STAGE],
            sorted({ASYNC} | {l for l in labels(b) if l.startswith("stage:")}),
        )
        print(f"[OK] NG {bid} reopened")
    return 0


def self_test() -> int:
    cases = [
        ("T1 空操作被拒", lambda: guard_close_args([], [], False), True),
        ("T2 --all 被拒", lambda: guard_close_args([], [], True), True),
        ("T3 正常 OK 通过", lambda: guard_close_args(["BUG-1230"], [], False), False),
        ("T4 NG 缺原因被拒", lambda: parse_ng(["BUG-1230"]), True),
        ("T5 NG 合法解析", lambda: parse_ng(["BUG-1230=边框仍错位"]), False),
    ]
    ok = 0
    for name, fn, expect_raise in cases:
        raised = False
        try:
            fn()
        except GqlError:
            raised = True
        good = raised == expect_raise
        ok += int(good)
        print(f"  {name}: {'PASS' if good else 'BROKEN'}")
    print(f"bug_async_confirm: --self-test {ok}/{len(cases)}")
    return 0 if ok == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd")
    p_list = sub.add_parser("list", help="汇总 OPEN 缺陷三桶")
    p_list.add_argument("--detail", action="store_true")
    p_list.set_defaults(fn=cmd_list)
    p_session = sub.add_parser("session", help="打印异步确认会话清单")
    p_session.set_defaults(fn=cmd_session)
    p_park = sub.add_parser("park", help="WAIT:USER* 转 WAIT:ASYNC")
    p_park.add_argument("--apply", action="store_true")
    p_park.add_argument("--no-comment", action="store_true")
    p_park.set_defaults(fn=cmd_park)
    p_close = sub.add_parser("close", help="按编号 OK/NG 批量确认")
    p_close.add_argument("--ok", action="append", default=[], metavar="BUG-NNN")
    p_close.add_argument("--ng", action="append", default=[], metavar="BUG-NNN=原因")
    p_close.add_argument("--all", action="store_true", help="保留参数用于反向证伪；传了必拒")
    p_close.add_argument("--apply", action="store_true")
    p_close.set_defaults(fn=cmd_close)
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not hasattr(args, "fn"):
        ap.print_help()
        return 2
    try:
        return args.fn(args)
    except GqlError as e:
        print("[FAIL]", e)
        return 1


if __name__ == "__main__":
    sys.exit(main())
