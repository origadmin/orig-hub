#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""历史 backlog 批量作废（2026-11-16 用户裁定 A）。

规则真源：docs/rules/bug-lifecycle.md §一「作废」行（重复/废弃/前提不成立/不修 →
理由写 `## 关联`，走既有 wontfix/closed）、bug_flow_stack.py:77（stage:作废 ∈ CLOSED_STAGES）。

判据（classify 纯函数，self-test 反向证伪）：
  - 只作废 OPEN ∧ stage ∈ {确定, 方案评审} 的历史 backlog；
  - 保留当前修复链：BUG-896（存储模型 A，正在执行）、BUG-1040（新诉求）、
    以及 stage ∈ {执行, 完成, 分析, 记录} 的在途项；
  - CLOSED / FROZEN / 已作废（幂等标记）一律不动。

作废 = stage:作废 标签 + 逐条理由评论（带真实标题）+ CLOSE，三者缺一即 FAIL。
git-bug 的 bugStatusOpen 可重开、bugChangeLabels 可恢复标签 ⇒ 全程可逆、理由永久留痕。

用法：
  python scripts/bug_obsolete_batch.py --self-test      # 反向证伪判据
  python scripts/bug_obsolete_batch.py                  # dry-run
  python scripts/bug_obsolete_batch.py --apply          # 真正写入
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")

# 物理不可写（legacy 16B nonce；bug_close_one.py 同源常量）——显式排除，不碰。
FROZEN = {"115717e", "923e9b0"}
# 当前修复链：用户这两天正在推进，作废=与自己冲突，绝不进作废集。
KEEP_NUMS = {896, 1040}
KEEP_PREFIX = {"ff739f9", "d28dac7"}
# 只有这两个阶段的历史 backlog 进作废集；其余阶段视为在途，保留。
OBSOLETE_STAGES = {"确定", "方案评审"}
VOID_MARK = "## 作废（2026-11-16 · 用户裁定）"
VOID_STAGE = "作废"

NUM_RE = re.compile(r"\bBUG[- ]?(\d{3,4})\b")

ALL_BUGS = """query($after:String){repository{allBugs(first:100,after:$after){
 pageInfo{hasNextPage endCursor}
 nodes{humanId title status labels{name} comments(last:8){nodes{message}}}}}}"""
LABELS_Q = 'query{repository{bug(prefix:"%s"){humanId status labels{name}}}}'
LAST_COMMENT_Q = ('query{repository{bug(prefix:"%s")'
                  '{comments(last:1){nodes{message}}}}}')
RM_LABEL = ('mutation{bugChangeLabels(input:{prefix:"%s",added:[],'
            'Removed:["stage:%s"]}){bug{humanId labels{name}}}}')
ADD_LABEL = ('mutation{bugChangeLabels(input:{prefix:"%s",added:["stage:%s"],'
             'Removed:[]}){bug{humanId labels{name}}}}')
ADD_COMMENT = ('mutation{bugAddComment(input:{prefix:"%s",message:%s})'
               '{bug{humanId comments(last:1){nodes{message}}}}}')
CLOSE = 'mutation{bugStatusClose(input:{prefix:"%s"}){bug{humanId status}}}'


def gql(query: str, variables: dict | None = None) -> dict:
    p = json.dumps({"query": query, "variables": variables or {}}).encode("utf-8")
    req = urllib.request.Request(URL, data=p, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.loads(r.read().decode("utf-8"))
    if out.get("errors"):
        raise RuntimeError(json.dumps(out["errors"], ensure_ascii=False)[:400])
    return out["data"]


def fetch_all() -> list[dict]:
    rows, after = [], None
    for _ in range(30):
        d = gql(ALL_BUGS, {"after": after})["repository"]["allBugs"]
        rows += d["nodes"]
        if not d["pageInfo"]["hasNextPage"]:
            break
        after = d["pageInfo"]["endCursor"]
    return rows


def number_of(title: str | None) -> int | None:
    m = NUM_RE.search(title or "")
    return int(m.group(1)) if m else None


def stage_of(b: dict) -> str | None:
    for l in b.get("labels") or []:
        if l["name"].startswith("stage:"):
            return l["name"][6:]
    return None


def messages(b: dict) -> list[str]:
    return [n["message"] for n in (b.get("comments") or {}).get("nodes", [])]


def classify(b: dict) -> str:
    """纯函数：返回处置分类。self-test 直接验证，不依赖网络。"""
    hid = (b.get("humanId") or "")[:7]
    if b.get("status") != "OPEN":
        return "skip_closed"
    if hid in FROZEN:
        return "skip_frozen"
    if any(VOID_MARK in m for m in messages(b)):
        return "skip_voided"          # 幂等：已作废过
    n = number_of(b.get("title"))
    if (n in KEEP_NUMS) or (hid in KEEP_PREFIX):
        return "keep_current"
    if stage_of(b) in OBSOLETE_STAGES:
        return "obsolete"
    return "keep_stage"               # 执行/完成/分析/记录/无标签 → 在途，保留


def reason(b: dict) -> str:
    """逐条依据：真实标题 + 原阶段 + 裁定原话 + 当前修复锚点 + 可逆方法。"""
    n = number_of(b.get("title"))
    tag = f"BUG-{n:04d}" if n and n >= 1000 else (f"BUG-{n:03d}" if n else "本条")
    return "\n".join([
        VOID_MARK,
        "",
        "**裁定原话**：「这些早就过期了，都和当前修复冲突了」（2026-11-16）+ 处置选 A"
        "（批量作废、清出活跃队列）。",
        "",
        f"**本条**：{tag} — {b.get('title') or '（无标题）'}",
        "",
        f"**作废依据**：本条属历史 backlog（作废前 stage:{stage_of(b)}），其描述的"
        "问题域已被当前修复线取代或重构；继续按旧契约推进会与现行代码冲突，"
        "也不再产生可验收的真实改动。",
        "",
        "**当前修复线（保留，不在作废集）**：BUG-896 存储模型 A 方案（移动 / 同盘异盘 / "
        "重叠）、BUG-1040 WEB 流畅度链路对比、以及 stage 为执行 / 完成 / 分析 / 记录"
        "的在途项。",
        "",
        "**可逆性**：本条仅 CLOSE + 打 `stage:作废` 标签，全文与评论历史完整保留；"
        "`bugStatusOpen` 可重开、标签可恢复。若判定误废，按编号指出即恢复。",
    ])


def state(hid: str) -> dict:
    d = gql(LABELS_Q % hid)["repository"]["bug"]
    if not d:
        raise RuntimeError(f"实体不存在: {hid}")
    return d


def void_one(hid: str, b: dict) -> dict:
    """三件套 + 逐项回读；返回审计记录。"""
    rec = {"id": hid, "num": number_of(b.get("title")), "stage": stage_of(b), "ok": False}
    cur = state(hid)
    old_stage = stage_of(cur)

    if old_stage and old_stage != VOID_STAGE:
        gql(RM_LABEL % (hid, old_stage))
    gql(ADD_LABEL % (hid, VOID_STAGE))
    got = state(hid)
    if VOID_STAGE not in [l["name"][6:] for l in got["labels"]
                          if l["name"].startswith("stage:")]:
        rec["err"] = "stage:作废 回读失败"
        return rec
    rec["label_ok"] = True

    txt = reason(b)
    gql(ADD_COMMENT % (hid, json.dumps(txt, ensure_ascii=False)))
    last = gql(LAST_COMMENT_Q % hid)["repository"]["bug"]["comments"]["nodes"][-1]["message"]
    if VOID_MARK not in last or (b.get("title") or "") not in last:
        rec["err"] = "理由评论回读失败"
        return rec
    rec["comment_ok"] = True

    if state(hid)["status"] != "CLOSED":
        gql(CLOSE % hid)
    if state(hid)["status"] != "CLOSED":
        rec["err"] = "CLOSE 回读失败"
        return rec
    rec["close_ok"] = True
    rec["ok"] = True
    return rec


def self_test() -> int:
    checks: list[tuple[str, bool]] = []

    def ck(name: str, cond: bool) -> None:
        checks.append((name, bool(cond)))

    def bug(hid: str, title: str, status: str, stage: str | None,
            msgs: list[str] | None = None) -> dict:
        labels = [{"name": "stage:" + stage}] if stage else []
        return {"humanId": hid, "title": title, "status": status, "labels": labels,
                "comments": {"nodes": [{"message": m} for m in (msgs or [])]}}

    ck("T1 已 CLOSED 永不进作废集",
       classify(bug("a1", "BUG-123: x", "CLOSED", "确定")) == "skip_closed")
    ck("T2 FROZEN 永不进作废集",
       classify(bug("923e9b0", "BUG-124: x", "OPEN", "确定")) == "skip_frozen")
    ck("T3 stage:确定 → obsolete",
       classify(bug("b3", "BUG-125: x", "OPEN", "确定")) == "obsolete")
    ck("T4 stage:方案评审 → obsolete",
       classify(bug("b4", "BUG-259: x", "OPEN", "方案评审")) == "obsolete")
    ck("T5 BUG-896 保留（当前修复）",
       classify(bug("ff739f9", "BUG-896: x", "OPEN", "确定")) == "keep_current")
    ck("T6 BUG-1040 保留（新诉求）",
       classify(bug("d28dac7", "BUG-1040: x", "OPEN", "分析")) == "keep_current")
    ck("T7 stage:执行 保留（在途）",
       classify(bug("b7", "BUG-997: x", "OPEN", "执行")) == "keep_stage")
    ck("T8 stage:完成 保留（待 UAT）",
       classify(bug("b8", "BUG-908: x", "OPEN", "完成")) == "keep_stage")
    ck("T9 stage:分析 保留",
       classify(bug("b9", "BUG-873: x", "OPEN", "分析")) == "keep_stage")
    ck("T10 stage:记录 保留",
       classify(bug("c1", "BUG-960: x", "OPEN", "记录")) == "keep_stage")
    ck("T11 已作废幂等跳过",
       classify(bug("c2", "BUG-126: x", "OPEN", "确定", [VOID_MARK + "\n旧"])) == "skip_voided")
    ck("T12 无编号 OPEN 确定 → obsolete（按 stage 不按标题）",
       classify(bug("c3", "无编号 backlog", "OPEN", "确定")) == "obsolete")
    ck("T13 四位编号解析正确（1040 不被截成 104）",
       number_of("BUG-1040: WEB 流畅度") == 1040)
    ck("T14 理由含真实标题（非空话）",
       "BUG-125: x" in reason(bug("b3", "BUG-125: x", "OPEN", "确定")))

    for name, ok in checks:
        print(("PASS " if ok else "FAIL ") + name)
    failed = [n for n, ok in checks if not ok]
    print(f"self-test {len(checks) - len(failed)}/{len(checks)}")
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        return self_test()

    rows = fetch_all()
    buckets: dict[str, list[dict]] = {}
    for b in rows:
        buckets.setdefault(classify(b), []).append(b)

    targets = sorted(buckets.get("obsolete", []),
                     key=lambda x: number_of(x["title"]) or 0)
    print("=== 分类汇总（全量 %d）===" % len(rows))
    for k in ("obsolete", "keep_current", "keep_stage",
              "skip_closed", "skip_voided", "skip_frozen"):
        print(f"  {k:14s} {len(buckets.get(k, []))}")
    print("\n=== 作废清单（%d 条）===" % len(targets))
    for b in targets:
        n = number_of(b["title"])
        tag = f"BUG-{n:04d}" if n and n >= 1000 else (f"BUG-{n:03d}" if n else "无编号")
        print(f"  {b['humanId'][:7]} {tag:9s} {stage_of(b):5s} {(b['title'] or '')[:56]}")

    if not a.apply:
        print("\nDRY-RUN：未写入。加 --apply 执行；全程可逆（bugStatusOpen）。")
        return 0

    print("\n=== 执行作废 ===")
    recs = []
    for b in targets:
        hid = b["humanId"][:7]
        try:
            rec = void_one(hid, b)
        except Exception as e:  # 单条失败不中断其余
            rec = {"id": hid, "num": number_of(b.get("title")),
                   "ok": False, "err": repr(e)[:200]}
        recs.append(rec)
        print(("  OK   " if rec["ok"] else "  FAIL ") + f"{hid} "
              f"{rec.get('num')} {rec.get('err', '')}")

    ok = sum(1 for r in recs if r["ok"])
    bad = [r for r in recs if not r["ok"]]
    print(f"\n作废完成 {ok}/{len(recs)}；失败 {len(bad)}")
    if bad:
        print("失败明细：" + json.dumps(bad, ensure_ascii=False)[:1500])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
