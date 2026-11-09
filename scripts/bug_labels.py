#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""给每个 git-bug 实体打「处置状态」标签 —— 不允许存在没被处置过的实体。

WHY
---
用户 2026-11-10 定则：**所有 BUG 都应该处置过；有疑问的打 label；处置过的也打
label；不允许存在任何「没动过」的实体。**

在此之前 871 个实体里 866 个没有任何标签：webui 上只能看到 OPEN/CLOSED 两种
状态，「这条我们核过、确认没修」与「这条从来没人看过」在界面上长得一模一样，
于是「200 多条没关」这件事根本无法从面板区分成因。

标签词表（沿用仓内既有的 `stage:*` 命名，不另造一套）
----------------------------------------------------
    stage:关闭    已收口：修复完成并验证，或按归档（承接 PLAN / 同题合并）收口
    stage:完成    修复已落地、待用户按编号确认（fixed + 用户确认 pending）
    stage:分析    已定位根因/有明确结论，但代码未实施（待排期做）
    stage:存疑    核不上：证据不足以判定修没修，等人判

不变量：**每个实体恰好一个 `stage:*` 标签**。检查见 `--check`。

USAGE
-----
    python scripts/bug_labels.py              # 只报告应有 vs 现有
    python scripts/bug_labels.py --apply      # 写入（--apply 属数据修复，按裁定由用户执行）
    python scripts/bug_labels.py --check      # 有任何实体缺 stage 标签即 exit 1

端口不写死：与 bug_gitbug_reconcile.py 共用同一套运行时探测逻辑。
"""

from __future__ import annotations

import argparse
import datetime
import io
import json
import os
import re
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bug_gitbug_reconcile import detect_webui_url, gql  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUGS_DIR = os.path.join(REPO, "docs", "bugs")

# 核不上的两条（2026-11-10 代码审计 UNCLEAR）：证据不足，不冒充已修也不冒充待修。
UNSURE = {339, 583}

# BUG-849 方案 A 冻结的 legacy 实体：nonce 16 字节，任何写操作必报
# `nonce is too small`，打标签同样写不进去，只能如实列为 SKIP。
FROZEN = {"115717e", "923e9b0"}


def all_bugs(base: str) -> list[dict]:
    """一次拉全：humanId / title / status / labels。

    注意 `labels` 是 `[Label!]!`，必须带子字段（`{ name }`）；写成裸 `labels`
    会被 GraphQL 校验拒成 422，极易误判成「服务端不支持标签」。
    """
    data = gql(base, "{ repository { allBugs(first:1000) { nodes { humanId title status labels { name } } } } }")
    out = []
    for n in data["repository"]["allBugs"]["nodes"]:
        out.append({
            "humanId": n["humanId"],
            "title": n["title"],
            "status": n["status"],
            "labels": [l["name"] for l in (n.get("labels") or [])],
        })
    return out


def label_of(title: str) -> tuple[int | None, str]:
    m = re.match(r"BUG-(\d+)", title)
    if not m:
        return None, title
    return int(m.group(1)), title


def wants(status: str, num: int | None) -> str:
    if status != "OPEN":
        return "stage:关闭"
    if num in UNSURE:
        return "stage:存疑"
    return "stage:分析"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", help="git-bug webui base URL（默认自动探测）")
    ap.add_argument("--apply", action="store_true", help="真正写入标签")
    ap.add_argument("--check", action="store_true", help="只校验不变量：缺 stage 标签即 exit 1")
    args = ap.parse_args()

    base = detect_webui_url(args.url)
    nodes = all_bugs(base)

    plan: list[tuple[str, str, str, list[str]]] = []   # humanId, status, want, 该撤掉的旧标签
    for n in nodes:
        num, _ = label_of(n["title"])
        cur = n["labels"]
        want = wants(n["status"], num)
        stages = [l for l in cur if l.startswith("stage:")]
        if stages == [want]:
            continue
        # 撤掉除目标外的所有标签：同一实体只允许一个 stage:*，且不留 `x` 这类测试残留
        plan.append((n["humanId"], n["status"], want, [l for l in cur if l != want]))

    missing = [p for p in plan if not [l for l in dict((n["humanId"], n["labels"]) for n in nodes)[p[0]] if l.startswith("stage:")]]
    print("[labels] 实体 %d / 需要动作 %d（其中完全无 stage 标签 %d）"
          % (len(nodes), len(plan), len(missing)))

    if args.check:
        # FROZEN 是结构性例外（nonce 16 字节写不进去，真源已由重建实体承接且带标签），
        # 从失败集里剔除但必须显式打印 —— 静默豁免等于把例外藏起来。
        hard = [p for p in missing if p[0] not in FROZEN]
        for h, st, want, _ in hard[:20]:
            print("  缺标签 %s (%s) 应为 %s" % (h, st, want))
        frozen = [p for p in missing if p[0] in FROZEN]
        for h, _, want, _ in frozen:
            print("  冻结例外 %s 应 %s：nonce 16 字节不可写，真源为重建实体" % (h, want))
        print("[labels] check %s（无标签 %d 条，其中冻结例外 %d 条）"
              % ("PASS" if not hard else "FAIL - %d 个实体没有处置标签" % len(hard), len(missing), len(frozen)))
        return 0 if not hard else 1

    if not args.apply:
        for h, st, want, cur in plan[:10]:
            print("  %s %s -> %s（现有 %s）" % (h, st, want, cur or "无"))
        print("[labels] dry-run，未写入。")
        return 0

    log_path = os.path.join(BUGS_DIR, "labels-%s.tsv" % datetime.date.today().isoformat())
    ok = skip = fail = 0
    with io.open(log_path, "a", encoding="utf-8", newline="\n") as log:
        for h, st, want, drop in plan:
            if h in FROZEN:
                skip += 1
                log.write("%s\t%s\tSKIP-FROZEN\t\n" % (h, want))
                continue
            added = json.dumps([want], ensure_ascii=False)
            removed = json.dumps(drop, ensure_ascii=False) if drop else None
            q = ('mutation { bugChangeLabels(input:{prefix:"%s", added:%s%s}) { bug { humanId } } }'
                 % (h, added, (", Removed:" + removed) if removed else ""))
            try:
                gql(base, q)
                ok += 1
                log.write("%s\t%s\t%s\t%s\n" % (h, want, "removed:" + ",".join(drop) if drop else "", st))
            except SystemExit as e:
                fail += 1
                log.write("%s\t%s\tFAIL\t%s\n" % (h, want, str(e)[:80]))
    print("[labels] 写入 %d 条，跳过 %d 条（legacy nonce），失败 %d 条；日志 %s"
          % (ok, skip, fail, log_path))
    return 0 if not fail else 1


if __name__ == "__main__":
    sys.exit(main())
