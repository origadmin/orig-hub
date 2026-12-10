#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""bug_checklist_audit.py — 检查清单「全绿异常」守卫（BUG-1339）。

为什么存在（2026-12-10 用户裁定）：
    「若 1000 多条 BUG 的检查项全部为 PASS 而无任何 NG，应视为异常并提示复核。」

一个只产出 PASS 的清单不是验收工具，是签字仪式：判据没有牙，或者勾选被当成走过场。
本脚本把这件事变成可判定的机器结论：

  · 判定行 >= THRESHOLD 且 NG == 0  ⇒ **异常**，退出码 1，要求逐条复核；
  · 判定行 >= THRESHOLD 且有 NG    ⇒ 正常，打印 OK/NG 比例；
  · 全部未判定                      ⇒ WARN（清单存在但没人勾，同样不是验收证据）；
  · 一行都没有                      ⇒ WARN（覆盖率缺口，打印扫描实体数）。

数据源：
  --confirm <path>  仓内人读清单（默认 docs/bugs/CONFIRM.md），可进 CI；
  --gitbug <url>    git-bug webui GraphQL，扫全量实体评论里的 `## 检查清单` 表。

用法：
  python scripts/bug_checklist_audit.py
  python scripts/bug_checklist_audit.py --gitbug http://127.0.0.1:3658/graphql
  python scripts/bug_checklist_audit.py --self-test
退出码：0 正常 / 1 全绿异常。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CONFIRM = os.path.join(REPO, "docs", "bugs", "CONFIRM.md")
BOX_RE = re.compile(r"([☐☑])\s*(OK|NG)", re.I)
JUDGE_HEADS = ("检查结果", "结果", "判定", "确认后", "确认前")
# BUG-1346：v3 的「确认前/确认后」只是 ☐/☑ 复选框，不是判定；
# 唯一判定列是「结果」，取值 OK / NG / 未判（也兼容旧 ☑OK / ☑NG 写法）。
RESULT_OK = {"OK", "☑OK", "✓OK"}
RESULT_NG = {"NG", "☑NG", "✗NG"}
THRESHOLD = 100

ALL_BUGS = """query($after:String){repository{allBugs(first:100,after:$after){
 pageInfo{hasNextPage endCursor}
 nodes{humanId title status comments(first:40){nodes{message}}}
}}}"""


def parse_boxes(cell: str) -> str | None:
    """'' = 未判定 / 'OK' / 'NG'；无勾选框返回 None。"""
    toks = BOX_RE.findall(cell or "")
    if not toks:
        return None
    checked = [v.upper() for b, v in toks if b == "☑"]
    if len(checked) > 1:
        return None
    return checked[0] if checked else ""


def parse_result(cell: str) -> str | None:
    """唯一判定值：OK / NG / ''（未判）；兼容旧 `☐OK ☐NG` 与裸 PASS 不算判定。"""
    s = (cell or "").strip()
    if s in RESULT_OK:
        return "OK"
    if s in RESULT_NG:
        return "NG"
    if s == "未判":
        return ""
    if re.fullmatch(r"(?:☐OK\s*☐NG|☐\s*OK\s*☐\s*NG)", s):
        return ""
    return parse_boxes(s)


def scan_text(text: str) -> dict:
    """扫一段 markdown：只统计「有判定列」的表，返回计数。

    `legacy` 单独记：有 `分支` + `通过判据` 但无判定列（BUG-1339 之前的旧口径），
    这些行**不可判定**，必须计入覆盖率缺口而不是当作通过。
    """
    out = {"rows": 0, "ok": 0, "ng": 0, "unchecked": 0, "tables": 0, "legacy": 0}
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        if not lines[i].strip().startswith("|"):
            i += 1
            continue
        block = []
        while i < len(lines) and lines[i].strip().startswith("|"):
            block.append(lines[i].strip())
            i += 1
        if len(block) < 2:
            continue
        head = [c.strip() for c in block[0].strip("|").split("|")]
        # 按判据优先级选列：v3 里「结果」是唯一判定列，
        # 「确认前/确认后」只是 ☐/☑ 复选框，不能被误当判定。
        col = None
        for key in JUDGE_HEADS:
            col = next((j for j, h in enumerate(head) if key in h), None)
            if col is not None:
                break
        if col is None:
            if any("分支" in h for h in head) and any("通过判据" in h for h in head):
                out["legacy"] += sum(
                    1 for row in block[1:]
                    if re.match(r"^\|\s*C\d+\s*\|", row))
            continue
        out["tables"] += 1
        for row in block[1:]:
            cells = [c.strip() for c in row.strip("|").split("|")]
            if all((not c) or set(c) <= set("-: ") for c in cells):
                continue
            if col >= len(cells):
                continue
            state = parse_result(cells[col])
            if state is None:
                continue
            out["rows"] += 1
            if state == "OK":
                out["ok"] += 1
            elif state == "NG":
                out["ng"] += 1
            else:
                out["unchecked"] += 1
    return out


def merge(a: dict, b: dict) -> dict:
    return {k: a.get(k, 0) + b.get(k, 0) for k in
            ("rows", "ok", "ng", "unchecked", "tables", "legacy")}


def gql(url: str, query: str, variables: dict) -> dict:
    body = json.dumps({"query": query, "variables": variables}).encode()
    req = urllib.request.Request(url, data=body,
                                 headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=60).read().decode())


def scan_gitbug(url: str) -> tuple[dict, int]:
    rows, after, entities = [], None, 0
    for _ in range(30):
        d = gql(url, ALL_BUGS, {"after": after})["data"]["repository"]["allBugs"]
        rows += d["nodes"]
        if not d["pageInfo"]["hasNextPage"]:
            break
        after = d["pageInfo"]["endCursor"]
    total = {"rows": 0, "ok": 0, "ng": 0, "unchecked": 0, "tables": 0}
    for b in rows:
        entities += 1
        text = "\n".join(c["message"] for c in
                         (b.get("comments") or {}).get("nodes", []))
        total = merge(total, scan_text(text))
    return total, entities


def verdict(counts: dict, entities: int = 0) -> tuple[bool, str]:
    """返回 (is_anomaly, 结论行)。"""
    judged = counts["ok"] + counts["ng"]
    legacy = counts.get("legacy", 0)
    tail = (f"；另有 {legacy} 行旧口径清单无判定列（须按 BUG-1339 升级）"
            if legacy else "")
    if judged >= THRESHOLD and counts["ng"] == 0:
        return True, (f"ANOMALY 全绿异常：判定 {judged} 行、NG 0 行"
                      f"（阈值 {THRESHOLD}）⇒ 判据可能没牙或勾选走过场，必须逐条复核{tail}")
    if judged >= THRESHOLD:
        return False, (f"OK 判定 {judged} 行：OK {counts['ok']} / NG {counts['ng']}"
                       f"（NG 占比 {counts['ng'] * 100 // judged}%）{tail}")
    if counts["rows"] == 0:
        extra = f"；扫描实体 {entities} 条" if entities else ""
        return False, f"WARN 无任何可判定清单行（覆盖率缺口）{extra}{tail}"
    return False, (f"WARN 判定 {judged} 行未达阈值 {THRESHOLD}"
                   f"（未判定 {counts['unchecked']} 行）—— 不足以判全绿/全红{tail}")


def self_test() -> int:
    checks = []

    def row(state: str) -> str:
        return f"| BUG-{state} | 现象 | 处置 | {state} | ☐ OK ☐ NG |"

    def table(n_ok: int, n_ng: int) -> str:
        lines = ["| BUG | 现象 | 处置 | 判定 | 确认后 |", "|---|---|---|---|---|"]
        lines += [f"| BUG-{i} | p | a | ☑OK | ☐ OK ☐ NG |" for i in range(n_ok)]
        lines += [f"| BUG-{i} | p | a | ☑NG | ☐ OK ☐ NG |" for i in range(n_ng)]
        return "\n".join(lines)

    c = scan_text(table(120, 0))
    checks.append(("T1 120 行全 OK 判异常", verdict(c)[0] is True))
    c = scan_text(table(119, 1))
    checks.append(("T2 119 OK + 1 NG 不判异常", verdict(c)[0] is False))
    checks.append(("T3 NG 占比可打印", "NG 1" in verdict(c)[1]))
    c = scan_text(table(5, 0))
    checks.append(("T4 5 行全 OK 未达阈值不判异常", verdict(c)[0] is False))
    c = scan_text("| BUG | 现象 |\n|---|---|\n| BUG-1 | x |\n")
    checks.append(("T5 无判定列的表不计入", c["rows"] == 0))
    c = scan_text("| BUG | 判定 |\n|---|---|\n| BUG-1 | ☐ OK ☐ NG |\n")
    checks.append(("T6 全未判定计 unchecked", c["unchecked"] == 1 and c["rows"] == 1))
    checks.append(("T7 全未判定不判异常", verdict(c)[0] is False))
    c = scan_text("| BUG | 判定 |\n|---|---|\n| BUG-1 | PASS |\n")
    checks.append(("T8 裸 PASS 不算判定", c["rows"] == 0))
    checks.append(("T9 无行时给覆盖率 WARN", "覆盖率" in verdict(scan_text(""), 1339)[1]))
    v3 = ("| # | 分支 | 确认前 | 确认后 | 结果 | 证据 |\n"
          "|---|---|---|---|---|---|\n"
          "| C1 | 成功 | ☑ | ☐ | OK | t1 |\n"
          "| C2 | 失败 | ☑ | ☐ | NG | t2 |\n"
          "| C3 | 边界 | ☐ | ☐ | 未判 | — |\n")
    c = scan_text(v3)
    checks.append(("T10 v3 只认结果列，复选框不重复计数",
                   c["rows"] == 3 and c["ok"] == 1 and c["ng"] == 1 and c["unchecked"] == 1))
    v4 = ("| # | 分支 | 做什么 | 怎么检查 | 确认前 | 确认后 | 证据 |\n"
          "|---|---|---|---|---|---|---|\n"
          "| C1 | 成功 | 做 | 查 | NG | OK | t1 |\n"
          "| C2 | 失败 | 做 | 查 | NG | NG | t2 |\n"
          "| C3 | 边界 | 做 | 查 | OK | OK | t3 |\n")
    c = scan_text(v4)
    checks.append(("T11 v4 以确认后为最终结果列，确认前不重复计数",
                   c["rows"] == 3 and c["ok"] == 2 and c["ng"] == 1))
    v5 = ("| # | 分支 | 做什么 | 怎么检查 | 检查结果 | 证据 |\n"
          "|---|---|---|---|---|---|\n"
          "| C1 | 成功 | 做 | 查 | NG | t1 |\n"
          "| C2 | 失败 | 做 | 查 | OK | t2 |\n"
          "| C3 | 边界 | 做 | 查 | NG | t3 |\n")
    c = scan_text(v5)
    checks.append(("T12 v5 单一检查结果列计数",
                   c["rows"] == 3 and c["ok"] == 1 and c["ng"] == 2))
    for name, ok in checks:
        print(("PASS " if ok else "FAIL ") + name)
    bad = [n for n, ok in checks if not ok]
    print(f"self-test {len(checks) - len(bad)}/{len(checks)}")
    return 1 if bad else 0


def main() -> int:
    global THRESHOLD
    ap = argparse.ArgumentParser()
    ap.add_argument("--confirm", default=DEFAULT_CONFIRM)
    ap.add_argument("--gitbug", default=os.environ.get("GITBUG_GRAPHQL", ""))
    ap.add_argument("--threshold", type=int, default=THRESHOLD)
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        return self_test()
    THRESHOLD = a.threshold

    counts = {"rows": 0, "ok": 0, "ng": 0, "unchecked": 0, "tables": 0}
    entities = 0
    if a.confirm and os.path.isfile(a.confirm):
        with open(a.confirm, encoding="utf-8") as f:
            counts = merge(counts, scan_text(f.read()))
        print(f"  source confirm: {os.path.relpath(a.confirm, REPO)} "
              f"(tables={counts['tables']} rows={counts['rows']})")
    else:
        print(f"  WARN confirm 文件不存在: {a.confirm}")
    if a.gitbug:
        try:
            gb, entities = scan_gitbug(a.gitbug)
            counts = merge(counts, gb)
            print(f"  source git-bug: {a.gitbug} (entities={entities})")
        except Exception as e:  # noqa: BLE001 - 网络/端口漂移都只降级不阻断
            print(f"  SKIP git-bug 不可达: {e}")

    anomaly, line = verdict(counts, entities)
    print("bug_checklist_audit: " + ("ANOMALY" if anomaly else "OK") + " - " + line)
    return 1 if anomaly else 0


if __name__ == "__main__":
    sys.exit(main())
