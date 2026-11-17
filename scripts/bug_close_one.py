#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单条缺陷收口：推进 stage 标签 + 写验收证据评论 + 关闭，逐项回读校验。

为什么要有这个脚本（2026-11-16）：
    89 条 OPEN 要按 D→B→C 批量收口，每条都手搓 GraphQL 不可持续，且 BUG-849
    实证「mutation 没抛异常」≠「真的关掉」（ref 漂移会回弹）。本脚本把三件事
    （阶段标签 / 证据评论 / 关闭）做成幂等原子步骤，每步后回读确认，失败即列。

用法：
    python scripts/bug_close_one.py <prefix> --stage 验证 --evidence-file <md> [--close]
    python scripts/bug_close_one.py <prefix> --stage 完成 --message "..." [--close]   # 干跑加 --dry
    prefix 为 humanId（如 bf25579）或 BUG 编号（如 1018，脚本自动查 humanId）。

约束：
    --close 前必须同时给 --stage 和证据（--evidence-file 或 --message），
    防止「没有任何证据就关闭」的假账。冻结实体（FROZEN）直接拒。
"""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import urllib.request

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")
# 2026-11-17：115717e / 923e9b0 的坏 nonce 已在底层 refs 修复，两条实体已
# 改为带 BUG 号的作废标题并 CLOSED + stage:作废，不再是冻结实体。保留空集合
# 以便 CLI 行为兼容（普通 7 位 humanId 仍走 numbered_prefix 的十六进制分支）。
FROZEN: set[str] = set()
# 作废 = bug-lifecycle.md §一 明定的关闭态旁路（重复/废弃/前提不成立）。
# 批量作废脚本 bug_obsolete_batch.py 早已写入 stage:作废，但本工具白名单
# 漏掉它 ⇒ 单条作废无法写标签（BUG-873 2026-11-16 实证）。补上。
VALID_STAGE = {"分析", "记录", "讨论", "方案评审", "确定", "执行", "完成",
               "验证", "关闭", "作废"}

STAGES_Q = """query($after:String){repository{allBugs(first:100,after:$after){
  pageInfo{hasNextPage endCursor} nodes{humanId title status labels{name}}}}}"""
LABELS_Q = 'query{repository{bug(prefix:"%s"){humanId status labels{name}}}}'
ADD_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:["stage:%s"],Removed:[]}){bug{humanId labels{name}}}}'
RM_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:[],Removed:["stage:%s"]}){bug{humanId labels{name}}}}'
ADD_COMMENT = ('mutation{bugAddComment(input:{prefix:"%s",message:%s})'
               '{bug{humanId comments(first:1){nodes{message}}}}}')
# mutation 的根是字段名本身（bugStatusClose），不是 repository —— 别照查询的写法取。
CLOSE = 'mutation{bugStatusClose(input:{prefix:"%s"}){bug{humanId status}}}'
OPEN = 'mutation{bugStatusOpen(input:{prefix:"%s"}){bug{humanId status}}}'


def gql(query: str, variables: dict | None = None) -> dict:
    p = json.dumps({"query": query, "variables": variables or {}}).encode("utf-8")
    req = urllib.request.Request(URL, data=p, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.loads(r.read().decode("utf-8"))
    if out.get("errors"):
        raise RuntimeError(json.dumps(out["errors"], ensure_ascii=False)[:400])
    return out["data"]


def numbered_prefix(token: str) -> str:
    """把 BUG-1018 / 1018 解析成 humanId；humanId 原样返回。"""
    if token in FROZEN or re.fullmatch(r"[0-9a-f]{7,40}", token):
        return token
    m = re.search(r"(\d+)", token)
    if not m:
        raise ValueError(f"无法解析 prefix: {token}")
    num = int(m.group(1))
    rows, after = [], None
    for _ in range(30):
        d = gql(STAGES_Q, {"after": after})["repository"]["allBugs"]
        rows += d["nodes"]
        if not d["pageInfo"]["hasNextPage"]:
            break
        after = d["pageInfo"]["endCursor"]
    hits = [n for n in rows if re.match(rf"BUG-0*{num}\b", n["title"] or "")]
    if len(hits) != 1:
        raise ValueError(f"BUG-{num} 命中 {len(hits)} 条实体，拒绝猜测: {[h['humanId'] for h in hits]}")
    return hits[0]["humanId"]


def state(hid: str) -> dict:
    d = gql(LABELS_Q % hid)["repository"]["bug"]
    if not d:
        raise RuntimeError(f"实体不存在: {hid}")
    return {"status": d["status"],
            "stages": [l["name"] for l in d["labels"] if l["name"].startswith("stage:")]}


def stage_of(stages: list[str]) -> str | None:
    if not stages:
        return None
    return stages[0][6:]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("prefix")
    ap.add_argument("--stage", choices=sorted(VALID_STAGE))
    ap.add_argument("--message")
    ap.add_argument("--evidence-file")
    ap.add_argument("--close", action="store_true")
    ap.add_argument("--dry", action="store_true")
    a = ap.parse_args()

    evidence = ""
    if a.evidence_file:
        evidence = io.open(a.evidence_file, encoding="utf-8").read().strip()
    elif a.message:
        evidence = a.message.strip()

    if a.close and (not a.stage or not evidence):
        print("FATAL: --close 必须同时给 --stage 和非空证据", file=sys.stderr)
        return 2
    if a.stage and not evidence:
        print("FATAL: 推进阶段必须有证据（--message / --evidence-file）", file=sys.stderr)
        return 2

    hid = numbered_prefix(a.prefix)
    if hid in FROZEN:
        print(f"FROZEN {hid}: legacy 16B nonce，任何写操作失败，拒绝")
        return 3
    before = state(hid)
    print(f"{hid} BEFORE status={before['status']} stage={stage_of(before['stages'])}")

    if a.dry:
        print("DRY-RUN，未改动")
        return 0

    if a.stage:
        cur = stage_of(before["stages"])
        if cur and cur != a.stage:
            gql(RM_LABEL % (hid, cur))
            after_rm = state(hid)
            print(f"  撤旧阶段 stage:{cur} → 现 {stage_of(after_rm['stages'])}")
        if cur != a.stage:
            gql(ADD_LABEL % (hid, a.stage))
        got = state(hid)
        if stage_of(got["stages"]) != a.stage:
            print(f"FAIL 阶段回读不符: 期望 stage:{a.stage} 实得 {got['stages']}")
            return 1
        print(f"  阶段回读 OK: stage:{a.stage}")

    if evidence:
        gql(ADD_COMMENT % (hid, json.dumps(evidence, ensure_ascii=False)))
        # 回读最新一条，确认写入
        # 评论按创建正序排列，新写的证据在末尾 ⇒ 必须 last:1（first:1 只会读到 opener）。
        d = gql('query{repository{bug(prefix:"%s"){comments(last:1){nodes{message}}}}}' % hid)
        top = d["repository"]["bug"]["comments"]["nodes"][-1]["message"]
        if evidence[:40] not in top:
            print("FAIL 证据评论回读不符")
            return 1
        print("  证据评论回读 OK")

    if a.close:
        if state(hid)["status"] == "CLOSED":
            print("  已 CLOSED，跳过")
        else:
            gql(CLOSE % hid)
        after = state(hid)
        if after["status"] != "CLOSED":
            print(f"FAIL 关闭回读不符: status={after['status']}")
            return 1
        print(f"  关闭回读 OK: {hid} CLOSED")

    print(f"{hid} AFTER status={state(hid)['status']} stage={stage_of(state(hid)['stages'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
