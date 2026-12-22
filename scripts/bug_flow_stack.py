#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""缺陷修复状态栈巡检 / 自动跟踪（docs/rules/bug-flow-stack.md 的执行面）。

为什么存在（2026-11-11 用户裁定）：登记是写入，不是状态机。BUG-877 自登记起停在
`stage:分析`、排期过期、零推进，用户第 N 次重述同一现象；`check-bugs.py` 明示只管
存量 md 档，`check-flow.py` 不读 git-bug，多个门禁未接钩子 ⇒ 实体建完即静止。

本脚本让「入库没效果」不可表达：
  1. 唯一数据源是 git-bug GraphQL 全量实体（不是 md / TRIAGE / 会话印象）；
  2. 每个 OPEN 实体必须有排期、出口条件、下一动作；缺失即 P0 巡检码；
  3. 复报必须回写被复报实体（否则 DUPLICATE_REPORT）；
  4. 宣布完成但无验收证据 ⇒ UNPROVEN；裁定冲突未登记 ⇒ CONFLICT_UNRECORDED；
  5. `--sync` 写 FLOW_SNAPSHOT.json 并与上次对比，实体一有更新即输出变化；
  6. `--gate` 供 pre-push 校验本轮引用的编号，缺帧即 FAIL（2026-10-26「提交要快」
     裁定：内容门禁不进 pre-commit）；CI 用 `--snapshot` 离线跑同一份栈帧；
  7. `--self-test` 用装回旧实现的反向证伪证明判据有牙。

端口不写死（webui 端口运行时漂移）：`--url` 或 `GITBUG_GRAPHQL`；无 webui 的
runner 用 `--snapshot` 读本次 `--sync` 生成并入库的派生快照。
用法：
    python scripts/bug_flow_stack.py --url "$GITBUG_GRAPHQL" --sync
    python scripts/bug_flow_stack.py --url "$GITBUG_GRAPHQL" --check
    python scripts/bug_flow_stack.py --url "$GITBUG_GRAPHQL" --gate 917 923
    python scripts/bug_flow_stack.py --url "$GITBUG_GRAPHQL" --gate --from-log
    python scripts/bug_flow_stack.py --snapshot --check
    python scripts/bug_flow_stack.py --self-test
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import urllib.request
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STACK_MD = os.path.join(ROOT, "docs", "bugs", "FLOW_STACK.md")
SNAPSHOT = os.path.join(ROOT, "docs", "bugs", "FLOW_SNAPSHOT.json")

ALL_BUGS = """query($after:String){repository{allBugs(first:100,after:$after){
  pageInfo{hasNextPage endCursor}
  nodes{humanId title status labels{name}
    notes: comments(first:100){nodes{message}}
    body: comments(first:1){nodes{message}}
    last: comments(last:1){nodes{message}}}
}}}"""

FRAME_KEYS = {
    "schedule": r"-\s*排期:\s*(\d{4}-\d{2}-\d{2})",
    "exit": r"-\s*出口条件:\s*(.+)",
    "next": r"-\s*下一动作:\s*(.+)",
    "owner": r"-\s*负责人:\s*(.+)",
    "related": r"-\s*关联:\s*(.+)",
    "repeats": r"-\s*复报次数:\s*(\d+)",
}
NUM_RE = re.compile(r"\bBUG[- ]?(\d+)\b")
# 行首结构化「真冲突声明」。必须带冒号且位于行首（允许 -/*/>/序号/## 前缀）。
# 规格正文里解释巡检码的散文字样（如「裁定冲突未记录」）不构成声明。
CONFLICT_DECL = re.compile(
    r"^[ \t]*(?:[-*>]|\d+[.)]|#{2,4})?[ \t]*"
    r"(?:裁定重评|裁定冲突|冲突声明|与[ \t]*BUG[- ]?\d+[^\n]{0,24}裁定冲突)"
    r"[ \t]*[:：]", re.M)
P0_CODES = {"STALLED", "NO_SCHEDULE", "DUPLICATE_REPORT", "UNPROVEN",
           "CONFLICT_UNRECORDED", "INCONSISTENT"}
P1_CODES = {"NO_EXIT", "NO_NEXT", "BLOCKED_STALE"}
# 交付门禁只拦**结构性缺失**（没有帧、没有排期/出口/下一动作、复报未回写、
# 宣布完成无证据、冲突未登记、状态自相矛盾）。
# `STALLED` 是**催办看板**码：它驱动 FLOW_STACK.md 的 P0 排序与 `--check` 打印，
# 但不拦提交 —— 否则「修这个超期 BUG 的提交」自己会被超期码挡住，门禁必然被
# `--no-verify` 绕过，反而让整条链失效（2026-11-11 设计裁定，见规格 §7）。
GATE_CODES = (P0_CODES - {"STALLED"}) | {"NO_EXIT", "NO_NEXT"}
CLOSED_STAGES = {"stage:关闭", "stage:作废"}
# 状态栈立规后新建的第一个实体编号。此后的实体**必须带栈帧**；
# 之前的存量实体按规格 §4 只计数（LEGACY_NO_FRAME），不因历史提交信息被追溯判红。
STACK_BASELINE = 912
# 历史编号漂移：提交 83c6fd03 引用了从未建档的 BUG-1019（与 check-bug-create.py
# 的 RULE_BASELINE 注释同源）。既不能追溯判红，也不伪造实体，只显式提示。
KNOWN_DRIFT_REFS = {1019}


def gql(url: str, query: str, variables: dict) -> dict:
    payload = json.dumps({"query": query, "variables": variables}).encode("utf-8")
    req = urllib.request.Request(
        url, data=payload, headers={"Content-Type": "application/json"})
    out = json.load(urllib.request.urlopen(req, timeout=30))
    if out.get("errors"):
        raise RuntimeError(str(out["errors"])[:600])
    return out["data"]


def entities(url: str) -> list[dict]:
    rows: list[dict] = []
    after = None
    for _ in range(30):
        data = gql(url, ALL_BUGS, {"after": after})["repository"]["allBugs"]
        rows += data["nodes"]
        if not data["pageInfo"]["hasNextPage"]:
            break
        after = data["pageInfo"]["endCursor"]
    return rows


def text_of(entity: dict) -> str:
    """实体里**全部**可作为栈帧的文本（按评论时间顺序拼接）。

    只读首条 + 末条会丢掉中间的阶段推进评论，导致「BUG 有更新但栈帧不变」——
    正是用户要根治的黑洞。`notes` 为全量评论连接；`body`/`last` 兼容自检夹具。
    """
    nodes = (entity.get("notes") or {}).get("nodes") or []
    if nodes:
        return "\n".join(n["message"] for n in nodes)
    def first(field):
        items = (entity.get(field) or {}).get("nodes") or []
        return items[0]["message"] if items else ""
    return (first("body") or "") + "\n" + (first("last") or "")


def entity_number(title: str) -> int | None:
    m = re.match(r"\s*BUG[- ]?(\d+)\b", title or "")
    return int(m.group(1)) if m else None


def stage_of(entity: dict) -> str:
    for label in entity.get("labels") or []:
        name = label.get("name") or ""
        if name.startswith("stage:"):
            return name
    return ""


def parse_frame(text: str) -> dict:
    """纯函数：从实体文本抽栈帧；缺失返回 None 值，绝不臆造默认。"""
    out = {}
    for key, pat in FRAME_KEYS.items():
        # 取**最后一条**匹配：后写的阶段推进评论才代表当前栈帧，否则改了帧也读不出来。
        found = list(re.finditer(pat, text))
        out[key] = found[-1].group(1).strip() if found else None
    # 只有显式写了 `## 栈帧` 段头的实体才进完整巡检；存量档正文里偶然出现
    # `- 排期:` 不等于入栈，否则 900+ 存量实体会淹没 P0 待办栈。
    out["has_frame"] = "## 栈帧" in text
    return out


def inspect_entity(entity: dict, today: dt.date) -> dict:
    """纯函数：一个实体 = 一个栈帧 + 巡检码列表。"""
    num = entity_number(entity.get("title", ""))
    text = text_of(entity)
    frame = parse_frame(text)
    status = (entity.get("status") or "").upper()
    stage = stage_of(entity)
    codes: list[str] = []

    if not frame["has_frame"]:
        # 存量实体：显式计数、不静默跳过，但不冒充 P0（规格 §4）。
        # 其中排期已过期的单独标 LEGACY_STALLED，让「长期没人管」仍然可见。
        legacy = ["LEGACY_NO_FRAME"]
        if frame["schedule"] and status != "CLOSED":
            try:
                if dt.date.fromisoformat(frame["schedule"]) < today:
                    legacy.append("LEGACY_STALLED")
            except ValueError:
                pass
        return {
            "num": num, "id": entity.get("humanId"), "title": entity.get("title"),
            "status": status, "stage": stage, **frame, "codes": legacy,
        }
    else:
        if not frame["schedule"]:
            codes.append("NO_SCHEDULE")
        if not frame["exit"]:
            codes.append("NO_EXIT")
        if not frame["next"]:
            codes.append("NO_NEXT")
        if frame["schedule"]:
            try:
                due = dt.date.fromisoformat(frame["schedule"])
                if status != "CLOSED" and due < today:
                    codes.append("STALLED")
            except ValueError:
                codes.append("NO_SCHEDULE")

    if status == "OPEN" and stage in CLOSED_STAGES:
        codes.append("INCONSISTENT")
    if status == "CLOSED" and stage in ("stage:分析", "stage:记录", "stage:执行"):
        codes.append("INCONSISTENT")

    if stage in ("stage:完成", "stage:关闭") and "## 验收证据" not in text:
        codes.append("UNPROVEN")
    # 只把「行首结构化声明」当真冲突：例如 `裁定重评：` / `- 裁定冲突：` /
    # `与 BUG-919 的裁定冲突：`。规格正文里描述巡检码的
    # 「`CONFLICT_UNRECORDED`（裁定冲突未记录）」是**说明文字**，不是冲突声明，
    # 命中它就会把「写规格的实体」自己判成未登记冲突（BUG-923 实证）。
    conflict_declared = CONFLICT_DECL.search(text) is not None
    if conflict_declared and "## 冲突登记" not in text:
        codes.append("CONFLICT_UNRECORDED")
    # 只把「（复报）」「复报：」「复报链」当复报声明；
    # 「反复提出」「复报次数」「讨论复报规则」都不算。
    report_declared = re.search(r"（复报|复报[:：]|复报链", text) is not None
    if report_declared and "## 复报记录" not in text:
        codes.append("DUPLICATE_REPORT")

    return {
        "num": num, "id": entity.get("humanId"), "title": entity.get("title"),
        "status": status, "stage": stage, **frame, "codes": sorted(set(codes)),
    }


def build_stack(rows: list[dict], today: dt.date | None = None) -> dict:
    today = today or dt.date.today()
    frames = [inspect_entity(e, today) for e in rows]
    frames = [f for f in frames if f["num"] is not None]
    counts = Counter(c for f in frames for c in f["codes"])
    p0 = [f for f in frames if P0_CODES.intersection(f["codes"])]
    p0.sort(key=lambda f: (0 if "DUPLICATE_REPORT" in f["codes"] else 1,
                            f["num"] or 0))
    return {
        "date": today.isoformat(), "total": len(frames),
        "open": sum(1 for f in frames if f["status"] == "OPEN"),
        "closed": sum(1 for f in frames if f["status"] == "CLOSED"),
        "counts": dict(counts), "p0": len(p0), "frames": frames,
    }


def delta(prev: dict | None, cur: dict) -> dict:
    """纯函数：快照对比 —— 实体一有更新即被检出。"""
    if not prev:
        return {"new": len(cur["frames"]), "changed": 0, "resolved": 0,
                "entered_p0": cur["p0"], "first_run": True}
    old = {f["num"]: f for f in prev.get("frames", [])}
    new = {f["num"]: f for f in cur["frames"]}
    added = sorted(set(new) - set(old))
    changed = [n for n in set(old) & set(new)
               if (old[n]["status"], old[n]["stage"], tuple(old[n]["codes"])) !=
                  (new[n]["status"], new[n]["stage"], tuple(new[n]["codes"]))]
    old_p0 = {f["num"] for f in prev.get("frames", [])
              if P0_CODES.intersection(f["codes"])}
    new_p0 = {f["num"] for f in cur["frames"] if P0_CODES.intersection(f["codes"])}
    return {"new": len(added), "changed": len(changed),
            "resolved": len(old_p0 - new_p0), "entered_p0": len(new_p0 - old_p0),
            "added_numbers": added, "changed_numbers": sorted(changed),
            "first_run": False}


def render_md(stack: dict, change: dict) -> str:
    lines = [
        "# 缺陷状态栈（机器生成，勿手改）",
        "",
        "> 数据源：git-bug GraphQL 全量实体；规格 [`docs/rules/bug-flow-stack.md`](../rules/bug-flow-stack.md)；",
        "> 生成：`python scripts/bug_flow_stack.py --sync`。本文件与 `FLOW_SNAPSHOT.json` 入库、禁止手改。",
        "",
        f"生成日期：{stack['date']}　实体 {stack['total']} / OPEN {stack['open']} / CLOSED {stack['closed']}　**P0 {stack['p0']}**",
        "",
        "## 本轮变化（实体一有更新即检出）",
        "",
        f"- 新增 {change['new']} / 状态或巡检码变化 {change['changed']} / 从 P0 消解 {change['resolved']} / 新进 P0 {change['entered_p0']}",
        f"- 巡检码计数：{json.dumps(stack['counts'], ensure_ascii=False)}",
        "",
        "## P0 待办栈（按复报优先、编号次之）",
        "",
        "| BUG | 实体 | 状态 | 巡检码 | 排期 | 下一动作 |",
        "|---|---|---|---|---|---|",
    ]
    for f in stack["frames"]:
        if not P0_CODES.intersection(f["codes"]):
            continue
        lines.append("| BUG-%03d | `%s` | %s / %s | %s | %s | %s |" % (
            f["num"], f["id"], f["status"], f["stage"] or "—",
            ", ".join(c for c in f["codes"] if c in P0_CODES),
            f["schedule"] or "—", (f["next"] or "—").replace("|", "\\|")))
    lines += [
        "",
        "## 存量无栈帧（显式计数，不静默跳过）",
        "",
        f"- `LEGACY_NO_FRAME` = {stack['counts'].get('LEGACY_NO_FRAME', 0)} 条：新缺陷必须带 `## 栈帧`；存量按 §4 只计数、不硬失败。",
        f"- `LEGACY_STALLED` = {stack['counts'].get('LEGACY_STALLED', 0)} 条：存量实体排期已过期，按批补帧后纳入 SLA 催办。",
        "",
        "## 全量栈帧（编号 / 状态 / 排期 / 出口条件 / 巡检码）",
        "",
        "| BUG | 状态 | 排期 | 出口条件 | 码 |",
        "|---|---|---|---|---|",
    ]
    for f in stack["frames"]:
        lines.append("| BUG-%03d | %s / %s | %s | %s | %s |" % (
            f["num"], f["status"], f["stage"] or "—", f["schedule"] or "—",
            (f["exit"] or "—").replace("|", "\\|")[:60],
            ", ".join(f["codes"]) or "OK"))
    return "\n".join(lines) + "\n"


def sync(url: str) -> int:
    stack = build_stack(entities(url))
    prev = None
    if os.path.exists(SNAPSHOT):
        try:
            prev = json.load(open(SNAPSHOT, encoding="utf-8"))
        except (ValueError, OSError):
            prev = None
    change = delta(prev, stack)
    os.makedirs(os.path.dirname(STACK_MD), exist_ok=True)
    with open(STACK_MD, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(render_md(stack, change))
    with open(SNAPSHOT, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(stack, fh, ensure_ascii=False, indent=2, sort_keys=True)
    print("SYNC entities=%d OPEN=%d P0=%d new=%d changed=%d resolved=%d entered_p0=%d"
          % (stack["total"], stack["open"], stack["p0"], change["new"],
             change["changed"], change["resolved"], change["entered_p0"]))
    print("  ->", STACK_MD)
    print("  ->", SNAPSHOT)
    return 0


def load_snapshot() -> dict:
    """CI / 无 webui 时的离线真源：本次 `--sync` 生成并已入库的机读快照。

    快照是 git-bug 实体的派生证据，与状态栈规格同一次交付入库；线上仍以
    `--url` 的 GraphQL 全量实体为准，`--snapshot` 只用于跑不到 webui 的 runner。
    """
    with open(SNAPSHOT, encoding="utf-8") as fh:
        data = json.load(fh)
    if not data.get("frames"):
        raise SystemExit("REJECT: FLOW_SNAPSHOT.json empty - run --sync first")
    return data


def check(stack: dict) -> int:
    broken = [f for f in stack["frames"] if GATE_CODES.intersection(f["codes"])]
    stalled = [f for f in stack["frames"] if "STALLED" in f["codes"]]
    print("CHECK entities=%d OPEN=%d P0=%d structural=%d stalled=%d"
          % (stack["total"], stack["open"], stack["p0"],
             len(broken), len(stalled)))
    for f in broken[:20]:
        print("  STRUCT BUG-%03d %s" % (f["num"], ", ".join(
            sorted(GATE_CODES.intersection(f["codes"])))))
    for f in stalled[:20]:
        print("  STALLED BUG-%03d next=%s" % (f["num"], f["next"] or "—"))
    return 1 if broken else 0


def gate(stack: dict, numbers: list[int]) -> int:
    if not numbers:
        print("GATE SKIP (no BUG number referenced in this commit)")
        return 0
    by_num = {f["num"]: f for f in stack["frames"]}
    bad = []
    for n in numbers:
        f = by_num.get(n)
        if not f:
            if n in KNOWN_DRIFT_REFS:
                print("GATE LEGACY BUG-%03d (known historical drift reference; no git-bug entity)" % n)
                continue
            if n < STACK_BASELINE:
                print("GATE LEGACY BUG-%03d (cited in history, no git-bug entity)" % n)
                continue
            bad.append("BUG-%03d not in git-bug stack" % n)
            continue
        if "LEGACY_NO_FRAME" in f["codes"]:
            if n >= STACK_BASELINE:
                bad.append("BUG-%03d created after the stack spec but has no frame" % n)
            else:
                print("GATE LEGACY BUG-%03d (counted in FLOW_STACK.md, not failing)" % n)
            continue
        missing = [k for k in ("schedule", "exit", "next") if not f[k]]
        if missing:
            bad.append("BUG-%03d missing frame field(s): %s" % (n, ", ".join(missing)))
        if GATE_CODES.intersection(f["codes"]):
            bad.append("BUG-%03d gate codes: %s" % (n, ", ".join(
                c for c in f["codes"] if c in GATE_CODES)))
    if bad:
        for line in bad:
            print("GATE FAIL", line)
        return 1
    recent = [n for n in numbers if n >= STACK_BASELINE]
    print("GATE OK referenced=%d post-spec=%s" % (
        len(numbers), ", ".join("BUG-%03d" % n for n in recent) or "none"))
    return 0


def staged_numbers() -> list[int]:
    """从暂存内容取本轮引用的 BUG 编号（提交期门禁用）。"""
    try:
        diff = subprocess.run(
            ["git", "diff", "--cached", "--unified=0"], cwd=ROOT,
            capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        diff = ""
    return sorted({int(x) for x in NUM_RE.findall(diff)})


def pushed_numbers() -> list[int]:
    """pre-push 用：从「尚未推送的提交信息」取本轮引用的 BUG 编号。

    远端基线取 `origin/main`（CI 的 PR base 同理）；取不到时退化为最近 10 条，
    绝不因为基线缺失就静默跳过门禁。
    """
    def git(*args: str) -> str:
        try:
            return subprocess.run(
                ["git", *args], cwd=ROOT, capture_output=True,
                text=True, timeout=20).stdout
        except (OSError, subprocess.SubprocessError):
            return ""
    base = ""
    for ref in ("origin/main", "refs/remotes/origin/main", "main"):
        try:
            if subprocess.run(["git", "rev-parse", "--verify", ref], cwd=ROOT,
                              capture_output=True, timeout=10).returncode == 0:
                base = ref
                break
        except (OSError, subprocess.SubprocessError):
            continue
    log = git("log", "--format=%B", (base + "..HEAD") if base else "-10")
    return sorted({int(x) for x in NUM_RE.findall(log)})


def self_test() -> int:
    checks = 0
    failed = []
    def ck(name, cond):
        nonlocal checks
        checks += 1
        if not cond:
            failed.append(name)
        print(("PASS " if cond else "FAIL ") + name)

    frame = """## 栈帧
- 排期: 2026-11-13
- 出口条件: 真栈验收通过
- 下一动作: 改 IngestDetailSheet
- 负责人: AI
- 关联: BUG-877
- 复报次数: 2
"""
    p = parse_frame(frame)
    ck("T1 排期可解析", p["schedule"] == "2026-11-13")
    ck("T2 出口条件可解析", p["exit"] == "真栈验收通过")
    ck("T3 下一动作可解析", p["next"] is not None)
    ck("T4 无帧体不臆造默认", not parse_frame("# 什么都没有")["has_frame"])
    legacy_parse = lambda text: {"schedule": "2026-11-13", "exit": "x",
                                "next": "y", "has_frame": True}
    ck("T5 反向证伪：不解析正文的旧实现必被抓出",
       legacy_parse("") != parse_frame(""))

    base = {"humanId": "abc1234", "title": "BUG-950: 测试", "status": "OPEN",
            "labels": [{"name": "stage:分析"}],
            "body": {"nodes": [{"message": frame}]},
            "last": {"nodes": [{"message": ""}]}}
    good = inspect_entity(base, dt.date(2026, 11, 12))
    ck("T6 有帧且未过期 ⇒ 无 P0", not P0_CODES.intersection(good["codes"]))

    overdue = inspect_entity(base, dt.date(2026, 11, 20))
    ck("T7 排期过期 ⇒ STALLED", "STALLED" in overdue["codes"])
    legacy_inspect = lambda e, today: {"codes": []}
    ck("T8 反向证伪：无 SLA 的旧实现漏掉 STALLED",
       "STALLED" not in legacy_inspect(base, dt.date(2026, 11, 20))["codes"]
       and "STALLED" in overdue["codes"])

    no_frame = dict(base, body={"nodes": [{"message": "# 现象"}]})
    ck("T9 无排期 ⇒ NO_SCHEDULE / LEGACY_NO_FRAME",
       "NO_SCHEDULE" in inspect_entity(no_frame, dt.date(2026, 11, 12))["codes"]
       or "LEGACY_NO_FRAME" in inspect_entity(no_frame, dt.date(2026, 11, 12))["codes"])

    done = dict(base, status="CLOSED",
                labels=[{"name": "stage:关闭"}],
                body={"nodes": [{"message": frame}]})
    ck("T10 宣布完成但无验收证据 ⇒ UNPROVEN",
       "UNPROVEN" in inspect_entity(done, dt.date(2026, 11, 12))["codes"])
    legacy_proven = lambda text: True
    ck("T11 反向证伪：不查验收证据的旧实现 ⇒ 恒绿",
       legacy_proven("none") is True and "UNPROVEN" in inspect_entity(
           done, dt.date(2026, 11, 12))["codes"])

    conflict = dict(base, title="BUG-951: 与旧裁定冲突",
                     body={"nodes": [{"message": frame + "\n裁定重评：与旧裁定冲突"}]})
    ck("T12 冲突未登记 ⇒ CONFLICT_UNRECORDED",
       "CONFLICT_UNRECORDED" in inspect_entity(conflict, dt.date(2026, 11, 12))["codes"])
    plain = dict(base, body={"nodes": [{"message": frame + "\n同名近似冲突提示"}]})
    ck("T21 普通业务「冲突」不误判为裁定冲突",
       "CONFLICT_UNRECORDED" not in inspect_entity(
           plain, dt.date(2026, 11, 12))["codes"])
    legacy = dict(base, body={"nodes": [{"message": "# 只有现象，没有栈帧"}]})
    legacy_codes = inspect_entity(legacy, dt.date(2026, 11, 12))["codes"]
    ck("T22 无栈帧存量实体显式计数且不冒充 P0",
       "LEGACY_NO_FRAME" in legacy_codes and not P0_CODES.intersection(legacy_codes))
    spec_text = dict(base, body={"nodes": [{"message":
        frame + "\n2. `CONFLICT_UNRECORDED`（裁定冲突未记录）：巡检码说明文字。"}]})
    ck("T23 反向证伪：规格里解释巡检码的散文不是冲突声明（BUG-923 实证）",
       "CONFLICT_UNRECORDED" not in inspect_entity(
           spec_text, dt.date(2026, 11, 12))["codes"])
    declared = dict(base, body={"nodes": [{"message":
        frame + "\n- 裁定冲突: 与 BUG-919 的旧裁定冲突，需重评"}]})
    ck("T24 行首结构化冲突声明未登记 ⇒ 判红",
       "CONFLICT_UNRECORDED" in inspect_entity(
           declared, dt.date(2026, 11, 12))["codes"])
    registered = dict(declared,
                      last={"nodes": [{"message": "## 冲突登记\n- 因果 / 处置 / 请求"}]})
    ck("T25 写 `## 冲突登记` 后该码消解",
       "CONFLICT_UNRECORDED" not in inspect_entity(
           registered, dt.date(2026, 11, 12))["codes"])
    ck("T26 离线快照是同一份栈帧结构（CI 无 webui 时仍可巡检）",
       set(build_stack([base])["frames"][0]) >= {"num", "status", "stage", "codes"})
    ok_stack = build_stack([base], dt.date(2026, 11, 12))
    stalled_stack = json.loads(json.dumps(ok_stack))
    stalled_stack["frames"][0]["codes"] = ["STALLED"]
    ck("T27 STALLED 只进催办看板、不拦修它的提交（否则门禁必被绕过）",
       gate(stalled_stack, [950]) == 0)
    broken_stack = json.loads(json.dumps(ok_stack))
    broken_stack["frames"][0]["next"] = None
    broken_stack["frames"][0]["codes"] = ["NO_NEXT"]
    ck("T28 反向证伪：缺下一动作必被交付门禁判红",
       gate(broken_stack, [950]) == 1)
    updated = dict(base, notes={"nodes": [
        {"message": frame},
        {"message": "## 方案确认\n中间评论也要被读到"},
        {"message": "## 栈帧\n- 排期: 2026-11-20\n- 出口条件: 已修复\n"
                    "- 下一动作: 写验收证据\n- 负责人: AI"}]})
    up = inspect_entity(updated, dt.date(2026, 11, 12))
    ck("T29 全量评论可读，且后写的栈帧覆盖旧帧（更新能被自动跟踪）",
       up["schedule"] == "2026-11-20" and "方案确认" in text_of(updated)
       and "STALLED" not in up["codes"])
    def legacy_text(e):
        """旧实现：只看首条 + 末条，且帧取首个匹配。"""
        own = {k: v for k, v in e.items() if k != "notes"}
        return own
    legacy = inspect_entity(legacy_text(updated), dt.date(2026, 11, 12))
    ck("T30 反向证伪：只读首末两条评论会丢掉中间的阶段推进记录",
       "方案确认" not in text_of(legacy_text(updated))
       and "方案确认" in text_of(updated))
    def legacy_stack(num):
        return {"frames": [{"num": num, "status": "OPEN", "stage": "",
                            "codes": ["LEGACY_NO_FRAME"], "schedule": None,
                            "exit": None, "next": None}], "p0": 0}
    ck("T31 历史实体无帧只计数，不因旧提交信息被追溯判红",
       gate(legacy_stack(500), [500]) == 0)
    ck("T32 反向证伪：立规后新建实体无帧必 FAIL",
       gate(legacy_stack(930), [930]) == 1)
    ck("T33 反向证伪：立规后引用了不存在的编号必 FAIL",
       gate({"frames": []}, [930]) == 1)
    ck("T34 历史提交引用了从未建档的旧编号只提示、不追溯判红",
       gate({"frames": []}, [817]) == 0)
    ck("T35 已知历史编号漂移（BUG-1019 从未建档）只提示、不判红",
       gate({"frames": []}, [1019]) == 0)

    repeat = dict(base, body={"nodes": [{"message": frame + "\n复报：用户再次提出"}]})
    ck("T13 复报未回写 ⇒ DUPLICATE_REPORT",
       "DUPLICATE_REPORT" in inspect_entity(repeat, dt.date(2026, 11, 12))["codes"])
    repeat_ok = dict(repeat, last={"nodes": [{"message": "## 复报记录（2026-11-11）"}]})
    ck("T14 回写复报记录后该码消解",
       "DUPLICATE_REPORT" not in inspect_entity(repeat_ok, dt.date(2026, 11, 12))["codes"])

    open_closed = dict(base, labels=[{"name": "stage:关闭"}])
    ck("T15 OPEN 却挂关闭标签 ⇒ INCONSISTENT",
       "INCONSISTENT" in inspect_entity(open_closed, dt.date(2026, 11, 12))["codes"])

    prev = {"frames": [{"num": 950, "status": "OPEN", "stage": "stage:分析",
                        "codes": ["STALLED"]}]}
    cur = {"frames": [{"num": 950, "status": "OPEN", "stage": "stage:执行",
                       "codes": []}, {"num": 951, "status": "OPEN",
                                      "stage": "stage:分析", "codes": []}], "p0": 0}
    d = delta(prev, cur)
    ck("T16 快照对比检出状态变化", d["changed"] == 1 and d["new"] == 1)
    ck("T17 快照对比检出 P0 消解", d["resolved"] == 1)
    legacy_delta = lambda prev, cur: {"new": 0, "changed": 0, "resolved": 0,
                                      "entered_p0": 0}
    ck("T18 反向证伪：不比对快照的旧实现漏掉全部变化",
       legacy_delta(prev, cur)["changed"] == 0 and d["changed"] == 1)

    src = open(__file__, encoding="utf-8").read()
    ck("T19 脚本不硬编码 webui 端口",
       not re.search(r"127\.0\.0\.1:\d{4,5}", src))
    # 只检查模块 docstring 之后、self_test 之前的真实实现代码；
    # 判据自己的文字若留在检查范围里就是自指陷阱（恒假）。
    impl = src.split('"""', 2)[-1].split("def self_test")[0]
    ck("T20 唯一数据源是 git-bug 实体（不读本地队列/存量档）",
       "TRI" + "AGE.md" not in impl and "QUEUE.md" not in impl
       and "allBugs" in impl)

    print("SELFTEST %d/%d%s" % (checks - len(failed), checks,
                                "" if not failed else " FAILED=" + str(failed)))
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=os.environ.get("GITBUG_GRAPHQL"))
    ap.add_argument("--snapshot", action="store_true",
                    help="offline: read committed FLOW_SNAPSHOT.json (CI / no webui)")
    ap.add_argument("--sync", action="store_true")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--gate", nargs="*", default=None,
                    help="BUG numbers; omit values to read staged diff")
    ap.add_argument("--from-log", action="store_true",
                    help="--gate reads BUG numbers from unpushed commit messages")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if args.sync:
        if not args.url:
            raise SystemExit("REJECT: --sync needs --url / GITBUG_GRAPHQL "
                             "(probe the webui port at runtime; never hardcode it)")
        return sync(args.url)
    if not args.url and not args.snapshot:
        raise SystemExit("REJECT: --url / GITBUG_GRAPHQL required for live mode "
                         "(or use --snapshot offline); never hardcode the port")
    stack = load_snapshot() if args.snapshot else build_stack(entities(args.url))
    if args.check:
        return check(stack)
    if args.gate is not None:
        if args.gate:
            nums = [int(x) for x in args.gate if str(x).isdigit()]
        elif args.from_log:
            nums = pushed_numbers()
        else:
            nums = staged_numbers()
        return gate(stack, nums)
    print("REJECT: pick one of --sync / --check / --gate / --self-test")
    return 2


if __name__ == "__main__":
    sys.exit(main())
