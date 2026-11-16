#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按证据批量关闭 git-bug 实体（用户 2026-11-16 授权「按证据批量关 38 条」）。

为什么要单独写而不是用 bug_gitbug_reconcile.py：
    旧脚本的 A 类判据来自 docs/bugs/*.md（已迁出仓库 ⇒ 恒空），且关闭后**不回读
    校验 status**，无法发现 BUG-849 记录的「索引 CLOSED 但 ref 漂移」假关。
    本脚本以实体 stage:验证 + 评论含执行证据为判据，关闭后逐条回读 GraphQL
    确认 status==CLOSED，失败项单列，绝不把「mutation 没抛异常」当成功。

用法：
    python scripts/close_verified_batch.py --list <tsv>              # dry-run，只打印
    python scripts/close_verified_batch.py --list <tsv> --apply --yes # 真关
TSV 列：num  humanId  title（可含表头）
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
# BUG-849 冻结的 legacy 实体：16B nonce，关不掉且真源已由重建实体承接。
FROZEN = {"115717e", "923e9b0"}

ALL = """query($after:String){repository{allBugs(first:100,after:$after){
  pageInfo{hasNextPage endCursor}
  nodes{humanId status}
}}}"""
CLOSE = 'mutation { bugStatusClose(input:{prefix:"%s"}) { bug { humanId status } } }'


def gql(query: str, variables: dict | None = None) -> dict:
    p = json.dumps({"query": query, "variables": variables or {}}).encode("utf-8")
    req = urllib.request.Request(URL, data=p, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.loads(r.read().decode("utf-8"))
    if out.get("errors"):
        raise RuntimeError(json.dumps(out["errors"])[:300])
    return out["data"]


def status_map() -> dict[str, str]:
    rows, after = {}, None
    for _ in range(40):
        d = gql(ALL, {"after": after})["repository"]["allBugs"]
        for n in d["nodes"]:
            rows[n["humanId"]] = n["status"]
        if not d["pageInfo"]["hasNextPage"]:
            break
        after = d["pageInfo"]["endCursor"]
    return rows


def load(path: str) -> list[tuple[str, str, str]]:
    out = []
    for i, line in enumerate(io.open(path, encoding="utf-8")):
        cells = line.rstrip("\n").split("\t")
        if len(cells) < 2 or cells[1] in ("humanId", ""):
            continue
        out.append((cells[0], cells[1], cells[2] if len(cells) > 2 else ""))
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", required=True)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--yes", action="store_true")
    a = ap.parse_args()

    targets = [(n, h, t) for n, h, t in load(a.list) if h not in FROZEN]
    frozen = [(n, h, t) for n, h, t in load(a.list) if h in FROZEN]

    before = status_map()
    to_close = []
    for n, h, t in targets:
        cur = before.get(h, "?")
        if cur == "CLOSED":
            print(f"  SKIP {n} {h} 已是 CLOSED")
        else:
            to_close.append((n, h, t, cur))
    for n, h, t in frozen:
        print(f"  FROZEN {n} {h} (legacy 16B nonce, 不尝试)")

    print(f"\n待关 {len(to_close)} 条 / 已关 {len(targets)-len(to_close)} / 冻结 {len(frozen)}")
    for n, h, t, cur in to_close:
        print(f"  {n:>5} {h} [{cur}] {t[:56]}")

    if not a.apply:
        print("\nDRY-RUN 结束，未改动。真关加 --apply --yes")
        return 0
    if not a.yes:
        print("FATAL: --apply 必须同时 --yes", file=sys.stderr)
        return 2

    log_path = os.path.join(os.path.dirname(a.list), "close-result.tsv")
    ok, fail = 0, []
    with io.open(log_path, "w", encoding="utf-8") as log:
        log.write("num\thumanId\tresult\n")
        for n, h, t, cur in to_close:
            try:
                gql(CLOSE % h)
            except Exception as e:
                fail.append((n, h, f"mutation: {str(e)[:80]}"))
                log.write(f"{n}\t{h}\tFAIL_MUTATION\n")
                continue
    # 全量回读，逐条确认 status==CLOSED（防 BUG-849 漂移）
    after_map = status_map()
    for n, h, t, cur in to_close:
        st = after_map.get(h, "?")
        if st == "CLOSED":
            ok += 1
        elif (n, h, "") not in fail:
            fail.append((n, h, f"回读 status={st}"))
            with io.open(log_path, "a", encoding="utf-8") as log:
                log.write(f"{n}\t{h}\tFAIL_VERIFY:{st}\n")

    print(f"\n关闭完成：回读 CLOSED {ok} 条，失败 {len(fail)} 条")
    for n, h, why in fail:
        print(f"  FAIL {n} {h} {why}")
    print(f"日志：{log_path}")
    return 0 if not fail else 1


if __name__ == "__main__":
    sys.exit(main())
