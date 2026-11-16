#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""批量把「分析复核结论」写入 git-bug 并迁移 stage 标签（幂等 + 回读校验）。

背景（2026-11-16）：用户要求「分析这块先都处理完」。60 条 stage:分析 长期停滞
不是缺分析，而是缺分流决策。本脚本按三分法（docs/rules/bug-lifecycle.md §一·补）
为每条写一条复核结论评论，并把标签迁到分流停点：
  A 需拍板 → stage:方案评审（挂 BLOCKED:CONFIRM 语义在评论里）
  B 有提交待验 → stage:执行
  D 分析到位 → stage:执行（AI 直接出方案执行）

数据源 .workbuddy-ai/bug-triage/analysis_conclusions_final.json（按真实正文生成，已抽查）。
幂等：评论正文含唯一标记，重复运行不重复写；标签已是目标则跳过。
用法: python scripts/bug_analysis_push.py [--dry]
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")
SRC = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   ".workbuddy-ai/bug-triage/analysis_conclusions_final.json")
MARK = "## 分析复核结论（2026-11-16 AI 全量复核）"
FROZEN = {"115717e", "923e9b0"}

# 防认知倒退 guard（bug-lifecycle.md §一·补.1 第 3 条）：
# 迁移前读全量评论，出现这些信号之一，禁止把阶段向后迁到 分析/方案评审。
RE_PROGRESS = {
    "用户拍板": r"用户.{0,4}(?:\d{1,2}:?\d{0,2})?.{0,3}拍板|用户原话|拍板[:：]|##\s*方案确认|批准来源|根据[A-Da-d一二三四]方案执行|按.{0,8}方案执行|用户.{0,4}(?:回复|答复|裁定|确定)",
    "已执行": r"##\s*执行完成|执行完毕|已重建|\.pending|ENGINE_PENDING|修复已提交|已编入新二进制",
    "有验收": r"##\s*验收证据|\d+/\d+\s*PASS|\d+\s*passed|反向.{0,10}判红",
}


def progress_signals(messages: list[str]) -> list[str]:
    import re
    text = "\n".join(messages)
    return [k for k, pat in RE_PROGRESS.items() if re.search(pat, text)]

Q_STATE = 'query{repository{bug(prefix:"%s"){humanId status labels{name} comments(last:50){nodes{message}}}}}'
ADD_COMMENT = ('mutation{bugAddComment(input:{prefix:"%s",message:%s})'
               '{bug{humanId comments(first:1){nodes{message}}}}}')
ADD_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:["stage:%s"],Removed:[]}){bug{humanId labels{name}}}}'
RM_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:[],Removed:["stage:%s"]}){bug{humanId labels{name}}}}'


def gql(q: str, tries: int = 5) -> dict:
    for i in range(tries):
        try:
            req = urllib.request.Request(
                URL, data=json.dumps({"query": q}).encode("utf-8"),
                headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                out = json.loads(r.read().decode("utf-8"))
            if out.get("errors"):
                raise RuntimeError(json.dumps(out["errors"], ensure_ascii=False)[:300])
            return out["data"]
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2)


def main() -> int:
    dry = "--dry" in sys.argv
    rows = json.load(open(SRC, encoding="utf-8"))
    ok = skip = fail = 0
    failures = []
    for x in rows:
        hid, stage, body = x["h"], x["stage"], x["body"]
        n = x["n"]
        if hid in FROZEN:
            print(f"BUG-{n} FROZEN skip"); skip += 1; continue
        try:
            d = gql(Q_STATE % hid)["repository"]["bug"]
        except Exception as e:
            print(f"BUG-{n} {hid} 读失败 {e}"); fail += 1; failures.append(n); continue
        if not d or d["status"] != "OPEN":
            print(f"BUG-{n} 非 OPEN({d['status'] if d else 'NONE'}) skip"); skip += 1; continue
        stages = [l["name"] for l in d["labels"] if l["name"].startswith("stage:")]
        cur = stages[0][6:] if stages else None
        has_comment = any(MARK in m["message"] for m in d["comments"]["nodes"])

        # guard：目标停点是「分析/方案评审」时，若历史已有拍板/执行/验收信号，禁止倒退迁移。
        sig = progress_signals([m["message"] for m in d["comments"]["nodes"]])
        if stage in ("分析", "方案评审") and sig and cur not in (None, "分析", "方案评审"):
            print(f"BUG-{n} GUARD_BLOCK 历史已有 {sig}，禁止倒退 {cur}→{stage} skip")
            skip += 1
            continue

        if dry:
            act = []
            if not has_comment: act.append("写评论")
            if cur != stage: act.append(f"stage:{cur}→{stage}")
            sig_s = ("信号=" + ",".join(sig)) if sig else "无进展信号"
            print(f"BUG-{n} {hid} {x['cls']}: {sig_s} | {' + '.join(act) if act else '无动作'}")
            continue
        # 写评论（幂等）
        if not has_comment:
            gql(ADD_COMMENT % (hid, json.dumps(body, ensure_ascii=False)))
            back = gql('query{repository{bug(prefix:"%s"){comments(last:1){nodes{message}}}}}' % hid)
            top = back["repository"]["bug"]["comments"]["nodes"][-1]["message"]
            if MARK not in top:
                print(f"BUG-{n} 评论回读失败"); fail += 1; failures.append(n); continue
        # 迁移标签（幂等）
        if cur != stage:
            if cur:
                gql(RM_LABEL % (hid, cur))
            gql(ADD_LABEL % (hid, stage))
            back = gql(Q_STATE % hid)["repository"]["bug"]
            got = [l["name"] for l in back["labels"] if l["name"].startswith("stage:")]
            if got != [f"stage:{stage}"]:
                print(f"BUG-{n} 标签回读失败 期望 stage:{stage} 实得 {got}")
                fail += 1; failures.append(n); continue
        print(f"BUG-{n} {hid} {x['cls']} OK → stage:{stage}")
        ok += 1
    print(f"\nSUMMARY ok={ok} skip={skip} fail={fail}")
    if failures:
        print("FAILURES", failures)
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
