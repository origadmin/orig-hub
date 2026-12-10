#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""git-bug 登记册：域归属 / 自包含正文 / 唯一流程入口的机器判据。

为什么存在（2026-11-06 用户报障）：
  1. BUG-824 标题写「媒体库 统合清理 · 媒体库域唯一入口」，清单却按 G1–G7
     装进播放 / 剧集 / UI / 性能等全部域，还把自身与其它统合档列进清单 ——
     建档时用「关键词命中」冒充「域归属」，名与实互斥；
  2. 13 个域统合档的首条评论是指针骨架（「当前唯一清单见本 issue 下方的
     评论」），用户裁定 `docs/rules/bug-registry.md §四.7` 正文必须自包含，
     指针 FORBIDDEN。这些档已被反复处理甚至关闭，却始终没回填 —— 即
     「涉及到了却没填充」；
  3. QUEUE.md 212 条 READY 全部是同一句模板，没有队首字段 ⇒ 用户无法确认
     「从哪开始 / 怎么开始 / 哪个 BUG」。

本脚本让错误状态不可表达：
  --audit      检出指针 opener / 空壳 epic / 编号重复 / 无编号 / 域冲突 /
               「已涉及却未填充」的 md 档；证据落 verify_shots/
  --next       唯一队首（编号 · 实体 · 真实标题 · 阶段 · 下一步 · 验收命令）
  --backfill   把指针骨架回填成自包含正文（幂等，逐条回读）
  --self-test  反向变异：每个判据装回旧实现必须被抓住

端口不写死：--url 或 GITBUG_GRAPHQL_URL；--self-test 完全离线。
"""
from __future__ import annotations

import argparse
import json
import os
import re
from datetime import datetime
import subprocess
import sys
import urllib.request
from collections import defaultdict
from pathlib import Path

# BUG-1337（2026-12-10）：CheckList 判据单一真源在 bug_create.py，审计复用不重写。
from bug_create import validate_checklist

CHECKLIST_EFFECTIVE_FROM = 1337

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "verify_shots" / "bug_content_audit.json"
QUEUE = ROOT / "docs" / "bugs" / "QUEUE.md"
TRIAGE = ROOT / "docs" / "bugs" / "TRIAGE.md"
BUGS_DIR = ROOT / "docs" / "bugs"

NUMBER_RE = re.compile(r"\bBUG[- ]?(\d{3,})\b")
EPIC_RE = re.compile(r"统合清理|统合台账|总索引")

# 存量编号债务已由 BUG-856 / da4e5b7 逐条登记并排期（改标题会打断 13 个
# 统合档的站内跳转，不能就地抹平）。判据对**新增**违规立即 FAIL，对已登记
# 存量只列出不阻断 —— 既不假绿，也不把历史事实藏起来。
KNOWN_DEBT = {
    "dup_numbers": {811, 841, 842, 843},
    # 115717e / 923e9b0 曾因首 op 之后的 16B nonce 编辑而冻结；2026-11-17
    # 按用户要求重写 refs（坏 op 换成合法 SetTitle，标题带 BUG 号，追加
    # stage:作废 + CLOSED）。ID 保留在此仅为历史债务追溯与 T22 测试夹具，
    # 不再表示实体当前不可写。
    "unnumbered_ids": {"ea4e153", "8e48182", "b4530e2", "745f5a8",
                       "115717e", "923e9b0"},
    # BUG-873 是图片→文字规则缺失（2026-11-16 裁定）前建的死BUG样本，
    # 已回填可恢复信息并标注永久丢失项 ⇒ 登记豁免，不再重复报红。
    "dead_phenomenon_ids": {"da8a6f9"},
    "ticket": "BUG-856",
    "entity": "da4e5b7",
}

# BUG-873 根因（2026-11-16）：图片占位 + 自认关键信息未转述 = 死BUG。
# OPEN 条目首评现象命中即违规（存量债务豁免）；判据与 bug_create.py 同源。
PHEN_RE = re.compile(r"^##\s*现象\s*\n(.*?)(?=^## |\Z)", re.M | re.S)
DEAD_PHEN_RE = re.compile(
    r"\[image\d+\]|截图裁剪未暴露|具体控件(?:未知|未暴露|待定位|不清楚)"
    r"|无法(?:看到|确定|定位|从档内)", re.I)

# BUG-964 根因（2026-11-16 用户裁定）：现象只有范围词（加强/优化/改进/完善/
# 处理一下/看看），既无具体控件状态，也无 `## 待补资料清单` 安排补充 ⇒ 死BUG。
# 与 V7 互补：V7 抓图片占位/自认未转述，V8 抓范围词空壳。
SCOPE_WORD_RE = re.compile(
    r"(?:规则)?加强|(?:规则)?优化|改进|完善|增强|梳理"
    r"|处理一下|看看|研究一下|待定|再说", re.I)
CONCRETE_PHEN_RE = re.compile(
    r"搜索框|按钮|下拉|输入|控件|菜单|标签|弹窗|列表|卡片|图标|侧栏|面板|窗口"
    r"|无反应|报错|错位|缺失|不显示|消失|重叠|截断|失败|异常|卡死"
    r"|BUG-\d+|历史编号|placeholder|[:：]\s*\S|\d+\s*(?:秒|ms|条|个|次)", re.I)
PENDING_LIST_RE = re.compile(r"^##\s*待补资料清单", re.M)
# 只抓「把正文整体指向别处」的指针句。章节内的 `详见 docs/design/...` 是
# 前期文档依存（规范要求，不能禁），`见下方「修复」` 是同一篇正文内的交叉引用，
# 二者都不是「正文不自包含」。2026-11-06 实读 24 个命中后按此收敛。
POINTER_RE = re.compile(
    r"(当前唯一清单见|见本 issue 下方|完整内容见|详情见档|正文见另一)",
    re.I,
)
TABLE_ROW_RE = re.compile(r"^\|\s*\[BUG[- ]?\d{3}\]", re.M)
TABLE_NUM_RE = re.compile(r"^\|\s*\[BUG[- ]?(\d{3})\]", re.M)
SECTION_RE = re.compile(
    r"^##\s*(?:\d+[.、]?\s*)?(现象|根因|复现|修复|关联|验收证据|验收)", re.M
)
INVOLVED = {"fixed", "closed", "partial", "in_progress", "pending", "confirmed"}

ALL_BUGS = """query($after:String){repository{allBugs(first:100,after:$after){
 pageInfo{hasNextPage endCursor}
 nodes{humanId title status labels{name}
   comments(first:40){nodes{id message}}
 }}}}"""

EDIT_COMMENT = """mutation($target:String!,$message:String!){
  bugEditComment(input:{targetPrefix:$target,message:$message}){
    bug{humanId comments(first:1){nodes{message}}}
  }
}"""

SET_TITLE = """mutation($prefix:String!,$title:String!){
  bugSetTitle(input:{prefix:$prefix,title:$title}){bug{humanId title}}
}"""

ADD_COMMENT = """mutation($prefix:String!,$message:String!){
  bugAddComment(input:{prefix:$prefix,message:$message}){
    bug{humanId comments(last:1){nodes{message}}}
  }
}"""

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


# ---------------------------------------------------------------- GraphQL ---
def gql(url: str, query: str, variables: dict) -> dict:
    payload = json.dumps({"query": query, "variables": variables}).encode("utf-8")
    req = urllib.request.Request(
        url, data=payload, headers={"Content-Type": "application/json"}
    )
    out = json.load(OPENER.open(req, timeout=60))
    if out.get("errors"):
        raise RuntimeError(str(out["errors"])[:800])
    return out["data"]


def resolve_url(explicit: str | None) -> str:
    if explicit:
        return explicit
    env = os.environ.get("GITBUG_GRAPHQL_URL")
    if env:
        return env
    ports: set[int] = set()
    try:
        out = subprocess.run(["netstat", "-ano", "-p", "TCP"],
                             capture_output=True, timeout=20).stdout.decode(
                                 "utf-8", errors="replace")
        for ln in out.splitlines():
            p = ln.split()
            if len(p) >= 3 and "LISTENING" in p and ":" in p[1]:
                port = p[1].rsplit(":", 1)[-1]
                if port.isdigit():
                    ports.add(int(port))
    except (OSError, subprocess.SubprocessError):
        pass
    probe = b'{"query":"{__type(name:\\"Query\\"){fields{name}}}"}'
    for port in sorted(ports):
        url = f"http://127.0.0.1:{port}/graphql"
        try:
            req = urllib.request.Request(
                url, data=probe, headers={"Content-Type": "application/json"})
            if b'"repository"' in OPENER.open(req, timeout=0.8).read():
                return url
        except Exception:
            continue
    raise RuntimeError("git-bug GraphQL endpoint not found; pass --url")


def fetch_all(url: str) -> list[dict]:
    rows, after = [], None
    for _ in range(30):
        d = gql(url, ALL_BUGS, {"after": after})["repository"]["allBugs"]
        rows += d["nodes"]
        if not d["pageInfo"]["hasNextPage"]:
            break
        after = d["pageInfo"]["endCursor"]
    return rows


# ------------------------------------------------------------------ audit ---
def number_of(title: str) -> int | None:
    m = NUMBER_RE.search(title)
    return int(m.group(1)) if m else None


def comments_of(bug: dict) -> list[dict]:
    return (bug.get("comments") or {}).get("nodes", [])


def opener_of(bug: dict) -> str:
    cs = comments_of(bug)
    return cs[0]["message"] if cs else ""


def all_text(bug: dict) -> str:
    return "\n".join(c["message"] for c in comments_of(bug))


def list_comment(bug: dict) -> dict | None:
    """清单来源：优先历史「合并清单已重整」评论；首评已回填时退回首评。"""
    cs = comments_of(bug)
    for c in cs[1:]:
        if TABLE_ROW_RE.search(c["message"]):
            return c
    if cs and TABLE_ROW_RE.search(cs[0]["message"]):
        return cs[0]
    return None


def audit(rows: list[dict], root: Path = ROOT) -> dict:
    epics = [b for b in rows if EPIC_RE.search(b["title"])]
    epic_nums = {number_of(b["title"]) for b in epics} - {None}

    by_num: dict[int, list[str]] = defaultdict(list)
    for b in rows:
        n = number_of(b["title"])
        if n is not None:
            by_num[n].append(b["humanId"])

    v: dict[str, list[dict]] = defaultdict(list)

    def add(code: str, bug: dict, detail: str) -> None:
        v[code].append({"id": bug["humanId"], "num": number_of(bug["title"]),
                        "title": bug["title"], "detail": detail})

    for b in rows:
        op = opener_of(b)
        if POINTER_RE.search(op):
            add("V1_POINTER_OPENER", b, "首条评论指向别处，正文不自包含")

    # BUG-873（2026-11-16）：OPEN 条目现象只有图片占位/自认未转述 = 死BUG，
    # 无法追溯、无法解析、无前因无后续。存量债务（已回填+标注）豁免。
    for b in rows:
        if b["status"] != "OPEN" or b["humanId"] in KNOWN_DEBT["dead_phenomenon_ids"]:
            continue
        m = PHEN_RE.search(opener_of(b))
        if m and DEAD_PHEN_RE.search(m.group(1)):
            add("V7_DEAD_PHENOMENON", b,
                "OPEN 现象含图片占位/自认未转述（死BUG）；须回填控件名+状态+编号")

    # BUG-964（2026-11-16）：范围词空壳且无 `## 待补资料清单` = 两个断点同时成立
    # （没记具体信息 + 没安排补充）⇒ 死BUG。写了待补清单的放行，走正常索取流程。
    for b in rows:
        if b["status"] != "OPEN" or b["humanId"] in KNOWN_DEBT["dead_phenomenon_ids"]:
            continue
        op = opener_of(b)
        m = PHEN_RE.search(op)
        if not m or not SCOPE_WORD_RE.search(m.group(1)):
            continue
        if CONCRETE_PHEN_RE.search(m.group(1)) or PENDING_LIST_RE.search(op):
            continue
        add("V8_SCOPE_SHELL", b,
            "OPEN 现象仅范围词、无具体控件状态且无待补资料清单（死BUG）；"
            "须回填现象或写待补清单+可执行索取句")

    # BUG-1337：规则生效编号之后的 OPEN 条目必须有逐分支检查清单。
    # 正文或任一评论含 `## 检查清单` 且列/分支齐全即通过（清单可后补，故读全文）。
    for b in rows:
        n = number_of(b["title"])
        if b["status"] != "OPEN" or n is None or n < CHECKLIST_EFFECTIVE_FROM:
            continue
        ok_cl, why_cl = validate_checklist(all_text(b), n)
        if not ok_cl:
            add("V9_CHECKLIST_MISSING", b, why_cl)

    for b in epics:
        # 清单可能在首评（已回填）或历史评论，判据看整个 issue，不绑死某一层。
        if not TABLE_ROW_RE.search(all_text(b)):
            add("V2_EPIC_NO_LIST", b, "统合档没有任何可点编号清单行")

    for n, ids in sorted(by_num.items()):
        if len(ids) > 1:
            v["V3_DUP_NUMBER"].append({
                "num": n, "ids": ids,
                "deferred": n in KNOWN_DEBT["dup_numbers"],
                "ticket": KNOWN_DEBT["ticket"],
                "detail": "同一编号对应多个实体"})

    for b in rows:
        if b["status"] == "OPEN" and number_of(b["title"]) is None:
            add("V4_UNNUMBERED_OPEN", b, "OPEN 实体标题没有 BUG-NNN 编号")
            v["V4_UNNUMBERED_OPEN"][-1]["deferred"] = (
                b["humanId"] in KNOWN_DEBT["unnumbered_ids"])
            v["V4_UNNUMBERED_OPEN"][-1]["ticket"] = KNOWN_DEBT["ticket"]

    for b in epics:
        n = number_of(b["title"])
        title = b["title"]
        if re.search(r"全量|总索引|全域|全部缺陷", title):
            continue
        # 只统计表格首列的编号；正文里 `docs/bugs/BUG-830.md` 这类档案路径
        # 不算「清单纳入了另一个统合档」，否则 13 个档全部假阳性。
        nums = {int(x) for x in TABLE_NUM_RE.findall(all_text(b))}
        cross = sorted(nums & epic_nums)
        if cross:
            add("V5_SCOPE_CONFLICT", b,
                "清单含其它统合档/自身编号 " + ",".join(str(x) for x in cross))

    # 「涉及到了却没填充」：状态非 open 的 md 档缺标准章节或前期文档依存。
    involved_missing = []
    for p in sorted((root / "docs" / "bugs").glob("BUG-*.md")):
        text = p.read_text(encoding="utf-8", errors="replace")
        m = re.search(r"^- 状态:\s*(\S+)", text, re.M)
        if not m:
            continue
        status = m.group(1).strip().lower()
        if status not in INVOLVED:
            continue
        secs = set(SECTION_RE.findall(text))
        miss = [s for s in ("现象", "根因", "关联", "验收证据")
                if s not in secs]
        dep = bool(re.search(r"docs/(design|rules|architecture|spec|prototype|flow)/", text))
        if miss or not dep:
            involved_missing.append({"num": int(p.stem.split("-")[1]),
                                     "status": status,
                                     "missing": miss, "dep": dep})
    v["V6_INVOLVED_UNFILLED"] = involved_missing

    unregistered = {
        "dup": sum(1 for x in v.get("V3_DUP_NUMBER", []) if not x.get("deferred")),
        "unnumbered": sum(1 for x in v.get("V4_UNNUMBERED_OPEN", [])
                          if not x.get("deferred")),
    }
    return {
        "total_entities": len(rows),
        "epics": len(epics),
        "violations": dict(v),
        "counts": {k: len(x) for k, x in v.items()},
        "unregistered": unregistered,
        "deferred_ticket": f"{KNOWN_DEBT['ticket']} /{KNOWN_DEBT['entity']}",
        "involved_unfilled_tracked_by": "docs/bugs/TRIAGE.md 存量补写工单",
        "by_number": {str(k): ids for k, ids in sorted(by_num.items()) if len(ids) > 1},
        "epic_rows": [{"id": b["humanId"], "num": number_of(b["title"]),
                       "title": b["title"], "status": b["status"],
                       "opener_len": len(opener_of(b)),
                       "pointer": bool(POINTER_RE.search(opener_of(b))),
                       "has_list": bool(list_comment(b))}
                      for b in sorted(epics, key=lambda x: number_of(x["title"]) or 0)],
    }


# ------------------------------------------------------------- backfill ---
def self_contained_body(bug: dict, override_scope: str | None = None) -> str:
    op = opener_of(bug)
    lc = list_comment(bug)
    if lc is None:
        raise RuntimeError(f"{bug['humanId']}: no list comment")
    n = number_of(bug["title"])
    m = re.search(r"合并\s*(\d+)\s*[个项]", bug["title"])
    declared = int(m.group(1)) if m else len(TABLE_ROW_RE.findall(lc["message"]))
    dm = re.search(r"BUG-\d{3}:\s*(.+?)\s*统合清理", bug["title"])
    domain = dm.group(1).strip() if dm else "本域"
    common = re.search(r"## 共性问题\s*\n(.+?)(?=\n## |\Z)", op, re.S)
    phenomenon = common.group(1).strip() if common else op.split("\n")[0].strip()

    body = lc["message"]
    body = re.sub(r"^原清单只有裸编号.*$", "", body, flags=re.M)
    # 清单评论自带的标题降级，避免与外层「## 合并清单」同级重复。
    body = re.sub(r"^(#{2,4})\s", lambda x: "#" * (len(x.group(1)) + 1) + " ",
                  body, flags=re.M)
    body = body.strip()

    scope = override_scope or (
        "本档是所属域的**索引入口**；跨域条目只做交叉引用，落地按各域统合档，"
        "不在本档重复定义判据。"
    )
    return "\n".join([
        f"统一归并 {domain} 域 open 缺陷，避免重复修复与越权改动（共 {declared} 项）。",
        "",
        "## 现象",
        phenomenon,
        "",
        "## 根因",
        "建档时的初版清单只有裸编号 / 空值（无状态、无跳转、无问题内容），已废弃；"
        "首条评论一度用跨评论指针代替正文（指向同一 issue 的后续评论），违反 "
        "`docs/rules/bug-registry.md §四.7`「正文必须自包含、指针 FORBIDDEN」。"
        "本轮按 git-bug GraphQL 实读的 OPEN 集合把清单回填进首条评论。",
        "",
        f"## 合并清单（自包含 · 共 {declared} 项）",
        body,
        "",
        "## 关联（前期文档依存）",
        f"- `docs/bugs/BUG-{n:03d}.md`（仓内工程档案）",
        "- `docs/rules/bug-registry.md` §四.7（自包含正文）",
        "- `docs/rules/continuous-flow.md`（唯一流程入口）",
        "",
        "## 状态口径",
        "实时状态以 git-bug 为准；下方 2026-11-05 的历史清单评论为留痕，"
        "与本节内容一致，差异以本节为准。" + scope,
    ])


def backfill(url: str, rows: list[dict], only: set[int] | None, apply: bool,
             title_override: dict[int, str] | None = None) -> dict:
    targets = [b for b in rows
               if EPIC_RE.search(b["title"])
               and POINTER_RE.search(opener_of(b))
               and (only is None or number_of(b["title"]) in only)]
    report = []
    for b in sorted(targets, key=lambda x: number_of(x["title"]) or 0):
        n = number_of(b["title"])
        cs = comments_of(b)
        body = self_contained_body(
            b, override_scope=(
                "本档为**全量 open 缺陷索引入口**（按域分组），不是「媒体库域」单域清单；"
                "媒体库 / 剧集 / 播放等各组的落地判据分别归各域统合档。"
                if n == 824 else None))
        item = {"id": b["humanId"], "num": n, "opener_before": len(cs[0]["message"]),
                "opener_after": len(body), "apply": apply}
        if apply:
            gql(url, EDIT_COMMENT, {"target": cs[0]["id"], "message": body})
            # 回读：必须真的自包含，且指针句消失
            got = gql(url, "query($id:String!){repository{bug(prefix:$id)"
                          "{comments(first:1){nodes{message}}}}}",
                      {"id": b["humanId"]})["repository"]["bug"]
            first = got["comments"]["nodes"][0]["message"]
            item["readback_ok"] = (first == body and not POINTER_RE.search(first)
                                   and TABLE_ROW_RE.search(first) is not None)
            if not item["readback_ok"]:
                raise RuntimeError(f"readback failed for {b['humanId']}")
            if title_override and n in title_override:
                gql(url, SET_TITLE, {"prefix": b["humanId"],
                                     "title": title_override[n]})
                t = gql(url, "query($id:String!){repository{bug(prefix:$id){title}}}",
                        {"id": b["humanId"]})["repository"]["bug"]["title"]
                item["title"] = t
        report.append(item)
    return {"count": len(report), "items": report}


ARCHIVE_NOTE = """## 2026-11-05 初版清单（历史归档）

本条原为「合并清单已重整」表格，2026-11-06 按 `docs/rules/bug-registry.md §四.8`
（正文必须自包含、指针 FORBIDDEN）已完整并入本 issue 的首条评论。
为避免同一页面重复渲染两份相同的编号清单，此处只保留归档说明，不再放表格。

原始表格仍完整保存在 git-bug 的 commit 历史中（`git bug bug show <id>` 可查），
未删除任何编号 / 状态 / 站内跳转；当前清单以首条评论的自包含正文为准。"""


def collapse_history(url: str, rows: list[dict], only: set[int] | None,
                     apply: bool) -> dict:
    """首评回填后，把历史清单评论折叠成归档说明，消除同页重复表格。"""
    rep = []
    for b in rows:
        n = number_of(b["title"])
        if not EPIC_RE.search(b["title"]) or (only is not None and n not in only):
            continue
        cs = comments_of(b)
        if not cs or not TABLE_ROW_RE.search(cs[0]["message"]):
            continue  # 首评还没自包含，不允许先折叠历史
        target = next((c for c in cs[1:] if TABLE_ROW_RE.search(c["message"])), None)
        if not target:
            continue
        item = {"id": b["humanId"], "num": n, "target_before": len(target["message"]),
                "apply": apply}
        if apply:
            gql(url, EDIT_COMMENT, {"target": target["id"],
                                    "message": ARCHIVE_NOTE})
            got = gql(url, "query($id:String!){repository{bug(prefix:$id)"
                          "{comments(first:20){nodes{message}}}}}",
                      {"id": b["humanId"]})["repository"]["bug"]
            msgs = [x["message"] for x in got["comments"]["nodes"]]
            pos = next((i for i, x in enumerate(msgs) if x == ARCHIVE_NOTE), None)
            item["readback_ok"] = (
                pos is not None and pos > 0
                and TABLE_ROW_RE.search(msgs[0]) is not None
                and not TABLE_ROW_RE.search(msgs[pos]))
            if not item["readback_ok"]:
                raise RuntimeError(f"collapse readback failed for {b['humanId']}")
        rep.append(item)
    return {"count": len(rep), "items": rep}


# ------------------------------------------------------------------ next ---
def gate_failures(rep: dict) -> list[str]:
    """只让「未登记的新增违规」和自包含/域冲突判据阻断交付。"""
    bad = [c for c in ("V1_POINTER_OPENER", "V2_EPIC_NO_LIST",
                       "V5_SCOPE_CONFLICT", "V7_DEAD_PHENOMENON", "V8_SCOPE_SHELL",
                       "V9_CHECKLIST_MISSING")
           if rep["counts"].get(c, 0)]
    u = rep.get("unregistered", {})
    if u.get("dup"):
        bad.append("NEW_DUP_NUMBER")
    if u.get("unnumbered"):
        bad.append("NEW_UNNUMBERED_OPEN")
    return bad


def wip(root: Path = ROOT) -> list[str]:
    try:
        p = subprocess.run(["git", "status", "--short"], cwd=str(root),
                           capture_output=True, text=True, timeout=60)
        return [l[3:].strip() for l in p.stdout.splitlines() if len(l) > 3]
    except (OSError, subprocess.SubprocessError):
        return []


def deferred_until(root: Path, n: int) -> str | None:
    """读 md 的「延期至: YYYY-MM-DD」；未来日期视为挂起（不阻塞后续项）。"""
    p = root / "docs" / "bugs" / f"BUG-{n:03d}.md"
    if not p.exists():
        return None
    m = re.search(r"延期至:\s*(\d{4}-\d{2}-\d{2})", p.read_text(encoding="utf-8", errors="replace"))
    if not m:
        return None
    try:
        due = datetime.strptime(m.group(1), "%Y-%m-%d").date()
    except ValueError:
        return None
    return m.group(1) if due > datetime.now().date() else None


def first_bug(rows: list[dict], root: Path = ROOT) -> dict:
    """A 类按编号升序的队首，真实标题 / 实体 id 一律从 git-bug 实读。
    只取 git-bug 仍为 OPEN 的编号（QUEUE 可能陈旧列出已关闭项）；
    跳过未来延期（挂起）的 BUG，使它们不成为可行动队首（continuous-flow.md §一）。"""
    open_nums = {number_of(b["title"]) for b in rows if b["status"] == "OPEN"}
    nums: list[int] = []
    q = (root / "docs" / "bugs" / "QUEUE.md")
    if q.exists():
        for line in q.read_text(encoding="utf-8", errors="replace").splitlines():
            m = re.match(r"^- (BUG-(\d{3})) \| 状态:READY", line)
            if m and int(m.group(2)) in open_nums:
                nums.append(int(m.group(2)))
    skipped_deferred: list[str] = []
    chosen: int | None = None
    while nums:
        cand = min(nums)
        due = deferred_until(root, cand)
        if due:
            skipped_deferred.append(f"BUG-{cand:03d}(延期至{due})")
            nums.remove(cand)
            continue
        chosen = cand
        break
    if chosen is None:
        return {"item": "NONE", "phase": "完成",
                "why": "队列无 READY 项（或均已挂起）",
                "skipped_deferred": skipped_deferred}
    n = chosen
    if not nums and TRIAGE.exists():
        t = TRIAGE.read_text(encoding="utf-8", errors="replace")
        sec = re.search(r"^## A\..*?$(.*?)(?=^## |\Z)", t, re.M | re.S)
        if sec:
            nums = [int(x) for x in re.findall(r"BUG-(\d{3})", sec.group(1))]
    if not nums:
        return {"item": "NONE", "phase": "完成", "why": "队列无 READY 项"}
    n = min(nums)
    matches = [b for b in rows if number_of(b["title"]) == n]
    matches.sort(key=lambda b: b["humanId"])
    b = matches[0] if matches else None
    # 真实缺项从 TRIAGE.md「待补明细」读，不用 QUEUE 的统一模板句。
    # 队首档若已补完依存/根因，入口必须直说「按设计定稿执行代码」，
    # 否则用户照入口点进去会发现「要补的东西早就在档里」。
    reasons: dict[str, list[str]] = {}
    if (root / "docs" / "bugs" / "TRIAGE.md").exists():
        t = (root / "docs" / "bugs" / "TRIAGE.md").read_text(
            encoding="utf-8", errors="replace")
        for m in re.finditer(r"^- (BUG-\d{3}):\s*(.+)$", t, re.M):
            reasons.setdefault(m.group(1), []).append(m.group(2).strip())
    missing = reasons.get(f"BUG-{n:03d}", [])
    if missing:
        action = ("补 " + "、".join(missing) + " → 根因（可证伪假设）→ ≥2 方案 "
                  "→ 执行 → ## 验收证据")
    else:
        action = ("档内前期文档依存 / 根因 / 方案齐备 → 按设计定稿执行代码 "
                  "→ 自动化验收 → ## 验收证据 → 用户按编号确认")
    return {
        "missing": missing or "（无缺项，按既定方案执行）",
        "item": f"BUG-{n:03d}",
        "entity": b["humanId"] if b else None,
        "link": f"/_/issues/{b['humanId']}" if b else None,
        "real_title": b["title"] if b else None,
        "gitbug_status": b["status"] if b else None,
        "duplicate_entities": [x["humanId"] for x in matches] if len(matches) > 1 else [],
        "phase": "分析",
        "priority": "P3",
        "why": "QUEUE.md 中 A 类按编号升序的队首（跳过未来延期·continuous-flow.md §二）",
        "action": action,
        "verify": "python scripts/check_bug_content.py --audit && python scripts/check-flow.py --check",
        "start": "触发词「开始 / 继续 / 全做 / 开工 / 按队列跑」即自动推进，无需再确认",
        "skipped_deferred": skipped_deferred,
    }


def next_item(rows: list[dict], root: Path = ROOT) -> dict:
    """唯一入口。若工作树脏，先收尾，但同屏给出收尾后的具体 BUG 队首。"""
    pending_wip = wip(root)
    if pending_wip:
        return {
            "item": "TASK-WIP-001", "phase": "执行", "priority": "P1",
            "why": "工作树有未提交半成品，先让工作树干净（continuous-flow.md §二）",
            "files": pending_wip,
            "action": "按 bug-lifecycle.md §一 收尾并英文 commit；不得跨会话堆积",
            "verify": "git status --short",
            "next_after_wip": first_bug(rows, root),
        }
    return first_bug(rows, root)


# ------------------------------------------------------------- self-test ---
def self_test() -> int:
    checks = []

    def ck(name: str, cond: bool) -> None:
        checks.append((name, bool(cond)))

    def bug(hid: str, title: str, status: str, msgs: list[str]) -> dict:
        return {"humanId": hid, "title": title, "status": status, "labels": [],
                "comments": {"nodes": [{"id": f"c{i}", "message": m}
                                       for i, m in enumerate(msgs)]}}

    good_epic = bug("aaa", "BUG-830: 数据 统合清理（合并 1 个重叠 open 缺陷）", "OPEN", [
        "## 现象\n数据迁移缺陷。\n## 根因\n字段无来源。\n## 合并清单\n"
        "| BUG‑NNN | 状态 |\n|---|---|\n"
        "| [BUG-471](/_/issues/db6b91d) | `OPEN` |\n## 关联\n- docs/rules/bug-registry.md",
        "## 合并清单已重整\n| [BUG-471](/_/issues/db6b91d) | `OPEN` |",
    ])
    pointer_epic = bug("bbb", "BUG-831: i18n 统合清理（合并 2 个重叠 open 缺陷）", "OPEN", [
        "## 合并清单（已重整）\n**当前唯一清单见本 issue 下方的「合并清单已重整」评论**。",
        "## 合并清单已重整\n| [BUG-471](/_/issues/db6b91d) | `OPEN` |",
    ])
    empty_epic = bug("ccc", "BUG-832: 搜索 统合清理（合并 3 个重叠 open 缺陷）", "OPEN",
                     ["## 共性问题\n搜索缺陷集中。"])
    dup1 = bug("d1", "BUG-841: 破图", "OPEN", ["## 现象\n破图"])
    dup2 = bug("d2", "BUG-841: 表格折行", "OPEN", ["## 现象\n折行"])
    unnamed = bug("e1", "shell-client.log 递归转义", "OPEN", ["## 现象\n崩了"])
    self_ref = bug("f1", "BUG-824: 媒体库 统合清理（合并 76 项）", "OPEN", [
        "## 现象\n媒体库缺陷",
        "## 合并清单\n| [BUG-824](/_/issues/ff5976e) | `OPEN` |\n"
        "| [BUG-827](/_/issues/6036c35) | `OPEN` |",
    ])
    all_bug = bug("f2", "BUG-824: 全量 open 缺陷统合台账（76 项）", "OPEN", [
        "## 现象\n全量",
        "## 合并清单\n| [BUG-827](/_/issues/6036c35) | `OPEN` |",
    ])

    base = audit([good_epic], Path("/nonexistent"))
    ck("T1 正例零 V1", base["counts"].get("V1_POINTER_OPENER", 0) == 0)
    ck("T2 正例零 V2", base["counts"].get("V2_EPIC_NO_LIST", 0) == 0)
    ck("T3 正例零 V5", base["counts"].get("V5_SCOPE_CONFLICT", 0) == 0)

    bad = audit([pointer_epic], Path("/nonexistent"))
    ck("T4 指针 opener 必被抓", bad["counts"].get("V1_POINTER_OPENER", 0) == 1)
    bad2 = audit([empty_epic], Path("/nonexistent"))
    ck("T5 空壳 epic 必被抓", bad2["counts"].get("V2_EPIC_NO_LIST", 0) == 1)
    bad3 = audit([dup1, dup2], Path("/nonexistent"))
    ck("T6 重复编号必被抓", bad3["counts"].get("V3_DUP_NUMBER", 0) == 1)
    bad4 = audit([unnamed], Path("/nonexistent"))
    ck("T7 无编号 OPEN 必被抓", bad4["counts"].get("V4_UNNUMBERED_OPEN", 0) == 1)
    bad5 = audit([self_ref], Path("/nonexistent"))
    ck("T8 域冲突/自引用必被抓", bad5["counts"].get("V5_SCOPE_CONFLICT", 0) == 1)
    ok5 = audit([all_bug], Path("/nonexistent"))
    ck("T9 正名全量后不再冲突", ok5["counts"].get("V5_SCOPE_CONFLICT", 0) == 0)

    body = self_contained_body(pointer_epic)
    ck("T10 回填正文无指针", not POINTER_RE.search(body))
    ck("T11 回填正文含清单行", TABLE_ROW_RE.search(body) is not None)
    ck("T12 回填正文含标准章节",
       all(s in body for s in ("## 现象", "## 根因", "## 关联")))

    # --next 必须取最小编号，且给真实标题不是模板句
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        fake = Path(td)
        (fake / "docs" / "bugs").mkdir(parents=True)
        (fake / "docs" / "bugs" / "QUEUE.md").write_text(
            "# queue\n- BUG-841 | 状态:READY | 阶段:分析\n"
            "- BUG-830 | 状态:READY | 阶段:分析\n", encoding="utf-8")
        nx = next_item([good_epic, dup1, dup2], fake)
        ck("T13 队首取最小编号", nx["item"] == "BUG-830")
        ck("T14 队首给真实标题", nx["real_title"] == good_epic["title"])
        ck("T15 队首给实体链接", nx["link"] == "/_/issues/aaa")
        (fake / "docs" / "bugs" / "QUEUE.md").write_text(
            "# queue\n- BUG-841 | 状态:READY | 阶段:分析\n", encoding="utf-8")
        nx2 = next_item([good_epic, dup1, dup2], fake)
        ck("T16 队首随队列变化", nx2["item"] == "BUG-841")
        ck("T17 重复编号显式列出", len(nx2["duplicate_entities"]) == 2)

    known = audit([dup1, dup2], Path("/nonexistent"))
    ck("T18 已登记重复编号不阻断但仍在清单",
       known["counts"].get("V3_DUP_NUMBER", 0) == 1
       and "NEW_DUP_NUMBER" not in gate_failures(known))
    new_dup = audit([bug("x1", "BUG-899: a", "OPEN", ["## 现象\na"]),
                     bug("x2", "BUG-899: b", "OPEN", ["## 现象\nb"])],
                    Path("/nonexistent"))
    ck("T19 未登记重复编号必阻断",
       "NEW_DUP_NUMBER" in gate_failures(new_dup))

    # 四位编号（BUG-1000+）：旧 \d{3} 正则会把 1040 误判成无编号 OPEN，
    # 导致 audit 恒红。必须识别四位，且不得因此误报 V4。
    ck("T20 四位编号被正确识别", number_of("BUG-1040: WEB 流畅度") == 1040)
    four_digit = audit([bug("g1", "BUG-1040: 新诉求", "OPEN", ["## 现象\nx"])],
                       Path("/nonexistent"))
    ck("T21 四位编号不误报无编号 OPEN",
       four_digit["counts"].get("V4_UNNUMBERED_OPEN", 0) == 0)
    frozen = audit([bug("115717e", "无编号 legacy 正文", "OPEN", ["## 现象\nx"])],
                   Path("/nonexistent"))
    ck("T22 FROZEN 无编号被登记为存量债务",
       frozen["counts"].get("V4_UNNUMBERED_OPEN", 0) == 1
       and frozen["unregistered"]["unnumbered"] == 0)
    # BUG-873: 死BUG现象必须被审计抓出且阻断；873 自身登记豁免不误报。
    dead = audit([bug("z1", "BUG-1041: 工具条问题", "OPEN",
                      ["## 现象\n用户原话：[image2] 严重提过BUG未修复，"
                       "截图裁剪未暴露具体控件，无法从档内定位。\n## 根因\n待定。"])],
                 Path("/nonexistent"))
    ck("T23 OPEN 空壳现象被 V7 抓出",
       dead["counts"].get("V7_DEAD_PHENOMENON", 0) == 1)
    ck("T24 V7 阻断交付门禁",
       "V7_DEAD_PHENOMENON" in gate_failures(dead))
    good = audit([bug("z2", "BUG-1042: 搜索无反应", "OPEN",
                      ["## 现象\n搜索框「搜索标题...」输入后无反应，"
                       "排序按钮点击不生效；用户称提过严重BUG（编号未提供）。"
                       "\n## 根因\n待查。"])], Path("/nonexistent"))
    ck("T25 完整现象不误报 V7", good["counts"].get("V7_DEAD_PHENOMENON", 0) == 0)
    debt873 = audit([bug("da8a6f9", "BUG-873: 工具条缺陷", "OPEN",
                         ["## 现象\n[image2] 截图裁剪未暴露具体控件。"])],
                    Path("/nonexistent"))
    ck("T26 873 存量债务豁免 V7",
       debt873["counts"].get("V7_DEAD_PHENOMENON", 0) == 0)
    closed_dead = audit([bug("z3", "BUG-1043: 已关", "CLOSED",
                             ["## 现象\n[image2] 截图裁剪未暴露具体控件。"])],
                        Path("/nonexistent"))
    ck("T27 已关闭条目不报 V7",
       closed_dead["counts"].get("V7_DEAD_PHENOMENON", 0) == 0)

    # BUG-964（2026-11-16）：范围词空壳 + 无待补清单 = 死BUG，V8 必抓且阻断。
    scope_shell = audit([bug("w1", "BUG-1044: 缓存入库规则加强", "OPEN",
                             ["## 现象\n用户要求「缓存入库 规则加强」。\n## 诊断\n需用户拍板加强项。"])],
                        Path("/nonexistent"))
    ck("T28 OPEN 范围词空壳被 V8 抓出",
       scope_shell["counts"].get("V8_SCOPE_SHELL", 0) == 1)
    ck("T29 V8 阻断交付门禁",
       "V8_SCOPE_SHELL" in gate_failures(scope_shell))
    with_list = audit([bug("w2", "BUG-1045: 规则加强", "OPEN",
                           ["## 现象\n用户要求「规则加强」。\n## 待补资料清单\n"
                            "1. 具体到哪个控件；2. 异常态；3. 历史编号。"])],
                      Path("/nonexistent"))
    ck("T30 写了待补清单不误报 V8",
       with_list["counts"].get("V8_SCOPE_SHELL", 0) == 0)
    concrete_scope = audit([bug("w3", "BUG-1046: 规则加强", "OPEN",
                                ["## 现象\n缓存入库勾选后搜索框无反应，"
                                 "按钮点击报错 500（BUG-958）。"])],
                           Path("/nonexistent"))
    ck("T31 含具体控件状态的范围词不误报 V8",
       concrete_scope["counts"].get("V8_SCOPE_SHELL", 0) == 0)

    # BUG-1337：逐分支检查清单审计 + 反向证伪。
    cl_body = ("## 现象\n批量入库组下移后集号未重排。\n"
               "## 检查清单\n"
               "| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 证据 |\n"
               "|---|---|---|---|---|---|\n"
               "| C1 | 成功：组下移 | 点箭头 | 真栈读 EP | 集号重排 | t1 |\n"
               "| C2 | 失败：歧义标题 | 构造无标题 | 真栈提交 | 阻断三选 | t2 |\n"
               "| C3 | 边界：跨组区间 | 区间叠加 | 纯函数 | 无撞号 | t3 |\n")
    new_no_cl = bug("n3", "BUG-1338: 新建无清单", "OPEN", ["## 现象\n搜索框无反应。"])
    new_has_cl = bug("n1", "BUG-1337: 排序缺清单", "OPEN", [cl_body])
    legacy_no_cl = bug("n2", "BUG-1336: 存量排序", "OPEN", ["## 现象\n排序不对。"])
    nx = audit([new_no_cl], Path("/nonexistent"))
    ck("T32 新编号 OPEN 无清单被 V9 抓",
       nx["counts"].get("V9_CHECKLIST_MISSING", 0) == 1)
    ck("T33 V9 阻断交付门禁", "V9_CHECKLIST_MISSING" in gate_failures(nx))
    ck("T34 生效编号以下存量不报 V9",
       audit([legacy_no_cl], Path("/nonexistent"))["counts"].get(
           "V9_CHECKLIST_MISSING", 0) == 0)
    ck("T35 含逐分支清单的新 BUG 不误报 V9",
       audit([new_has_cl], Path("/nonexistent"))["counts"].get(
           "V9_CHECKLIST_MISSING", 0) == 0)
    legacy_counts = {k: v for k, v in nx["counts"].items()
                     if k != "V9_CHECKLIST_MISSING"}
    ck("T36 反向证伪：旧门筛选会放过无清单 BUG",
       gate_failures({**nx, "counts": legacy_counts}) == [])

    # BUG-1339：清单可勾选（确认前/确认后双状态位 + OK/NG + NG 出口）。
    cl_v2 = ("## 现象\n搜索框无反应。\n"
             "## 检查清单\n"
             "| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 确认前 | 确认后 | 证据 |\n"
             "|---|---|---|---|---|---|---|---|\n"
             "| C1 | 成功：正常路径 | 点搜索 | 真栈 | 出结果 | ☑OK | ☐OK ☐NG | t1 |\n"
             "| C2 | 失败：空查询 | 清空后点 | 真栈 | 提示必填 | ☐OK ☐NG | ☐OK ☐NG | — |\n"
             "| C3 | 边界：超长词 | 粘贴 5k 字 | 真栈 | 截断不崩 | ☐OK ☐NG | ☐OK ☐NG | — |\n")
    v2_ok = bug("n4", "BUG-1340: 新口径清单", "OPEN", [cl_v2])
    v2_selfsign = bug("n5", "BUG-1341: 自签清单", "OPEN", [
        cl_v2.replace("| C1 | 成功：正常路径 | 点搜索 | 真栈 | 出结果 | ☑OK | ☐OK ☐NG |",
                      "| C1 | 成功：正常路径 | 点搜索 | 真栈 | 出结果 | ☑OK | ☑OK |")])
    v2_ng_noexit = bug("n6", "BUG-1342: NG 无出口", "OPEN", [
        cl_v2.replace("| C2 | 失败：空查询 | 清空后点 | 真栈 | 提示必填 | ☐OK ☐NG |",
                      "| C2 | 失败：空查询 | 清空后点 | 真栈 | 提示必填 | ☑NG |")])
    ck("T37 双勾选清单通过 V9",
       audit([v2_ok], Path("/nonexistent"))["counts"].get(
           "V9_CHECKLIST_MISSING", 0) == 0)
    ck("T38 确认后自签被 V9 抓",
       audit([v2_selfsign], Path("/nonexistent"))["counts"].get(
           "V9_CHECKLIST_MISSING", 0) == 1)
    ck("T39 NG 无出口被 V9 抓",
       audit([v2_ng_noexit], Path("/nonexistent"))["counts"].get(
           "V9_CHECKLIST_MISSING", 0) == 1)
    ck("T32 反向证伪：旧门只查 V7 会放过 964 范围词空壳",
       "V8_SCOPE_SHELL" not in
       ("V1_POINTER_OPENER", "V2_EPIC_NO_LIST", "V5_SCOPE_CONFLICT", "V7_DEAD_PHENOMENON")
       and scope_shell["counts"].get("V8_SCOPE_SHELL", 0) == 1)

    for name, ok in checks:
        print(("PASS " if ok else "FAIL ") + name)
    failed = [n for n, ok in checks if not ok]
    print(f"self-test {len(checks) - len(failed)}/{len(checks)}")
    return 1 if failed else 0


# ------------------------------------------------------------------- main ---
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url")
    ap.add_argument("--audit", action="store_true")
    ap.add_argument("--next", action="store_true")
    ap.add_argument("--backfill", action="store_true")
    ap.add_argument("--collapse-history", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--retitle-824", action="store_true")
    a = ap.parse_args()

    if a.self_test:
        return self_test()

    url = resolve_url(a.url)
    rows = fetch_all(url)
    rc = 0

    if a.audit or not (a.next or a.backfill or a.collapse_history):
        rep = audit(rows)
        EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
        EVIDENCE.write_text(json.dumps(rep, ensure_ascii=False, indent=1),
                            encoding="utf-8")
        print(f"entities={rep['total_entities']} epics={rep['epics']}")
        for k, n in sorted(rep["counts"].items()):
            print(f"  {k:24s} {n}")
        print("epics:")
        for e in rep["epic_rows"]:
            print(f"  BUG-{e['num']:03d} {e['id']} {e['status']:6s} "
                  f"opener={e['opener_len']:5d} pointer={int(e['pointer'])} "
                  f"list={int(e['has_list'])}")
        print(f"evidence: {EVIDENCE.relative_to(ROOT)}")
        print(f"unregistered(new violations)={rep['unregistered']} "
              f"deferred_ticket={rep['deferred_ticket']}")
        bad = gate_failures(rep)
        rc = 1 if bad else 0
        print("AUDIT " + ("FAIL " + ",".join(bad) if bad else "OK"))

    if a.next:
        nx = next_item(rows)
        print("=== 本轮唯一入口 ===")
        for k, v in nx.items():
            if isinstance(v, dict):
                v = json.dumps(v, ensure_ascii=False)
            elif isinstance(v, list):
                v = ", ".join(str(x) for x in v)
            print(f"{k}: {v}")
        print("=== /本轮唯一入口 ===")

    if a.backfill:
        only = {int(x) for x in a.only.split(",") if x.strip()} or None
        titles = ({824: "BUG-824: 全量 open 缺陷统合台账（76 项 · 按域分组 · 唯一索引入口）"}
                  if a.retitle_824 else None)
        rep = backfill(url, rows, only, a.apply, titles)
        print(json.dumps(rep, ensure_ascii=False, indent=1)[:4000])
        if not a.apply:
            print("DRY-RUN: pass --apply to write")

    if a.collapse_history:
        only = {int(x) for x in a.only.split(",") if x.strip()} or None
        rep = collapse_history(url, rows, only, a.apply)
        print(json.dumps(rep, ensure_ascii=False, indent=1)[:4000])
        if not a.apply:
            print("DRY-RUN: pass --apply to write")

    return rc


if __name__ == "__main__":
    sys.exit(main())
