#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""git-bug ↔ docs/bugs/*.md 状态对账（BUG-840 / BUG-856 的落地工具）。

WHY
---
`docs/bugs/BUG-NNN.md` 是「已提交详细档」，git-bug 实体是「实时状态真源」。
本仓的历史做法是：修完只改 md 状态，**没有关 git-bug 实体** ⇒ webui 上
「234 open」里绝大多数其实早已修复（有验收证据），数字因此不可信 —
用户每次看面板都被这个数字误导。

WHAT
----
只读拉取 git-bug（GraphQL）→ 与 md 状态逐条对账 → 分三类：

  A. md=fixed 且档内有 `## 验收证据`  → **可安全关闭**（有据可核）
  B. md=closed                       → **不自动关**（closed 混合了「真关闭」
                                       与「统合清理合并归档」两种语义，
                                       后者往往没做完，关了会造假账）
  C. md 无档 / md=open               → 真待修，保持 open

默认 **dry-run**：只打印统计与清单，不改任何数据。
`--apply` 才真正调用 `bugStatusClose`，且只关 A 类；每条写一行审计日志。

USAGE（数据修复，`--apply` 按 2026-11-05 裁定由用户执行）
--------------------------------------------------------
    python scripts/bug_gitbug_reconcile.py                     # 只读对账
    python scripts/bug_gitbug_reconcile.py --json out.json     # 附机器可读清单
    python scripts/bug_gitbug_reconcile.py --apply --yes       # 真关 A 类（用户执行）

端口不写死：webui 端口运行时探测（git-bug 进程的 LISTENING 端口），可用 --url 覆盖。
"""

from __future__ import annotations

import argparse
import datetime
import io
import json
import os
import re
import subprocess
import sys
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUGS_DIR = os.path.join(REPO, "docs", "bugs")


def sh(cmd: list[str]) -> str:
    # Windows 控制台是 GBK：tasklist/netstat 输出里带非 ASCII 时，默认 utf-8 解码会在
    # subprocess 的读线程里抛 UnicodeDecodeError（不是主线程，表现为静默空输出）。
    try:
        out = subprocess.run(
            cmd, capture_output=True, timeout=60,
            encoding="utf-8", errors="replace",
        )
        return (out.stdout or "") + (out.stderr or "")
    except Exception:
        return ""


def detect_webui_url(explicit: str | None) -> str:
    if explicit:
        return explicit.rstrip("/")
    # 只读探查：找到 git-bug 进程 PID → 找它 LISTENING 的环回端口
    pids = []
    for line in sh(["tasklist", "/FI", "IMAGENAME eq git-bug.exe"]).splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0].lower().startswith("git-bug"):
            pids.append(parts[1])
    if not pids:
        raise SystemExit("FATAL: 找不到 git-bug 进程。请先由用户启动 webui，或用 --url 指定。")
    net = sh(["netstat", "-ano"])
    ports = []
    for line in net.splitlines():
        if "LISTENING" not in line:
            continue
        cols = line.split()
        if not cols:
            continue
        if any(cols[-1] == p for p in pids):
            addr = cols[1]
            host, _, port = addr.rpartition(":")
            if host in ("127.0.0.1", "0.0.0.0", "[::1]"):
                ports.append(int(port))
    if not ports:
        raise SystemExit("FATAL: git-bug 进程没有监听环回端口（webui 未启动？）")
    return "http://127.0.0.1:%d" % sorted(ports)[0]


def gql(base: str, query: str) -> dict:
    req = urllib.request.Request(
        base + "/graphql",
        data=json.dumps({"query": query}).encode("utf-8"),
        headers={"content-type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    if "errors" in payload and payload["errors"]:
        raise SystemExit("FATAL: GraphQL error: %s" % json.dumps(payload["errors"])[:400])
    return payload["data"]


def load_md_states() -> dict[int, dict]:
    """md 编号 → {status, title, has_evidence}"""
    out: dict[int, dict] = {}
    for fn in os.listdir(BUGS_DIR):
        m = re.match(r"BUG-(\d+)\.md$", fn)
        if not m:
            continue
        txt = io.open(os.path.join(BUGS_DIR, fn), encoding="utf-8").read()
        st = re.search(r"^-\s*状态:\s*(\S+)", txt, re.M)
        title = ""
        for line in txt.splitlines():
            if line.startswith("# "):
                title = re.sub(r"^#\s*BUG-\d+[:：]?\s*", "", line).strip()
                break
        has_ev = bool(re.search(r"^##\s*验收证据\s*$", txt, re.M))
        blocks = re.search(r"^##\s*验收证据\s*$(.*?)(?=^##\s|\Z)", txt, re.M | re.S)
        evidence = (blocks.group(1) if blocks else "").strip()
        out[int(m.group(1))] = {
            "status": (st.group(1) if st else "?"),
            "title": title,
            "has_evidence": has_ev and len(evidence) > 0,
        }
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", help="git-bug webui base URL（默认自动探测）")
    ap.add_argument("--json", help="把清单写成 JSON 到这个路径")
    ap.add_argument("--apply", action="store_true", help="真正关闭 A 类（用户执行）")
    ap.add_argument("--yes", action="store_true", help="与 --apply 同用，确认无交互")
    args = ap.parse_args()

    base = detect_webui_url(args.url)
    data = gql(base, "{ repository { allBugs(first:1000) { totalCount nodes { humanId title status } } } }")
    nodes = data["repository"]["allBugs"]["nodes"]
    md = load_md_states()

    a, b, c = [], [], []
    for n in nodes:
        if n["status"] != "OPEN":
            continue
        m = re.match(r"BUG-(\d+)", n["title"])
        num = int(m.group(1)) if m else None
        rec = {"humanId": n["humanId"], "num": num, "title": n["title"]}
        info = md.get(num) if num is not None else None
        if info is None:
            rec["md"] = "无档"
            c.append(rec)
        elif info["status"] == "fixed" and info["has_evidence"]:
            rec["md"] = "fixed+证据"
            a.append(rec)
        elif info["status"] in ("fixed",):
            rec["md"] = "fixed(缺验收证据)"
            c.append(rec)
        elif info["status"] == "closed":
            rec["md"] = "closed"
            b.append(rec)
        else:
            rec["md"] = info["status"]
            c.append(rec)

    print("[reconcile] git-bug %s  总实体 %d / OPEN %d" % (base, len(nodes), len(a) + len(b) + len(c)))
    print("  A 可安全关闭（md=fixed 且有验收证据）      : %d" % len(a))
    print("  B 需人工判断（md=closed，混合真关闭与归档） : %d" % len(b))
    print("  C 真待修 / 无档                            : %d" % len(c))

    if b:
        print("\n  B 类（**不自动关**：closed 可能只是统合清理归档，关了就是假账）：")
        for rec in sorted(b, key=lambda r: (r["num"] or 0)):
            print("    BUG-%03d  %s" % (rec["num"] or 0, rec["title"][:88]))
    if c:
        print("\n  C 类（真待修 / 无档，保持 open）：")
        for rec in sorted(c, key=lambda r: (r["num"] or 0)):
            print("    BUG-%03d  %s" % (rec["num"] or 0, rec["title"][:88]))

    if args.json:
        io.open(args.json, "w", encoding="utf-8").write(
            json.dumps({"url": base, "total": len(nodes), "A": a, "B": b, "C": c},
                       ensure_ascii=False, indent=2)
        )
        print("\n[reconcile] 清单已写 %s" % args.json)

    if not args.apply:
        print("\n[reconcile] dry-run 结束，未改动任何数据。")
        if a:
            print("[reconcile] 关闭 A 类需要用户执行（2026-11-05 裁定：数据修复 --apply 交用户）：")
            print("  python scripts/bug_gitbug_reconcile.py --apply --yes")
        return 0

    if not args.yes:
        print("FATAL: --apply 必须同时给 --yes（防止误关）。", file=sys.stderr)
        return 2

    log_path = os.path.join(
        BUGS_DIR, "gitbug-close-%s.tsv" % datetime.date.today().isoformat()
    )
    ok = 0
    fail = []
    with io.open(log_path, "a", encoding="utf-8") as log:
        for rec in a:
            q = 'mutation { bugStatusClose(input:{prefix:"%s"}) { bug { humanId status } } }' % rec["humanId"]
            try:
                gql(base, q)
                ok += 1
                log.write("%s\t%s\t%s\tclosed\n" % (rec["humanId"], rec["num"], rec["title"]))
            except SystemExit as e:
                fail.append((rec["humanId"], str(e)[:120]))
                log.write("%s\t%s\t%s\tFAIL\n" % (rec["humanId"], rec["num"], rec["title"]))
    print("[reconcile] 已关闭 %d 条，失败 %d 条；日志 %s" % (ok, len(fail), log_path))
    for h, why in fail[:10]:
        print("  FAIL %s %s" % (h, why))
    return 0 if not fail else 1


if __name__ == "__main__":
    sys.exit(main())
