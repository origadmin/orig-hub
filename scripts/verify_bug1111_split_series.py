#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1111：同频道裂剧对账/修复。

不变量：
  * 只合并**同一 TG 频道**（filingKey 的 chat_id 相同）的规范化同名剧集；
    跨频道同名仍按既有 BUG-037/D22-A⑥ 规则各自成剧，本脚本绝不越权合并。
  * 规范化只吃确定性信号：集号 token、频道推广词、装饰符、行首标签；
    `1990-2020` / `50元买断人妻` / `11月5日(8)` 不得被误剥。
  * 合并走引擎既有 `POST /api/media/series/:id/merge` 单事务；随后 PATCH 标题为
    规范化剧名，消除 `有五个姐姐的我4` 这类错误标题。

用法：
    python scripts/verify_bug1111_split_series.py --self-test
    python scripts/verify_bug1111_split_series.py            # 裂剧 dry-run
    python scripts/verify_bug1111_split_series.py --apply    # 裂剧真栈修复
    python scripts/verify_bug1111_split_series.py --fix-titles            # 错标题 dry-run
    python scripts/verify_bug1111_split_series.py --fix-titles --apply    # 错标题真栈修复
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
from collections import defaultdict
from pathlib import Path

BASE = os.environ.get("ORIG_DAEMON_URL", "http://127.0.0.1:19786")
EVIDENCE_DIR = Path("verify_shots/bug1111")

PROMOS = [
    "最新剧集", "完整剧集连载中", "全系列完整版", "在线观看", "每日大赛",
    "同步连载中", "连载中", "抢先更新", "新剧首更", "无二次水印", "无水原档",
    "内群已更", "内群", "原档", "完整版", "幕后花絮", "原创剧",
]
TAGS = ["ai短剧", "ai成人短剧", "成人短剧", "黄果短剧", "野果短剧", "网红短剧", "ai成人"]
KEEP_CHARS = "-.,!?'\"&+() ，。！？、；：·"
CHAT_RE = re.compile(r"^tg:(?:named|group|msgs):(-?\d+):")
SEASON_RE = re.compile(r"第二季|第\s*2\s*季|season\s*2", re.I)
RESIDUE_RE = re.compile(
    r"^(?:jile(?:\s+ai)?|proc(?:\s+\d+)?|probe|diag|zz-|未命名视频|"
    r"pa\d*(?:-backup)?|pc\d*(?:-\d+)?)", re.I)
EP_TOKEN = re.compile(
    r"^(?:EP\d|\d+[-~～—]\d+集|第\d|第[一二三四五六七八九十百零〇两]+\s*集|"
    r"\d+\s*集|集\b|\d+$)", re.I)
# BUG-1108/1111 复报：剧集墙里的「错误标题视频」= 标题夹带集号/连载文案/长简介。
# 只修这类**确定性噪声**；`姐姐1` 这类可能是真名的标题绝不臆改。
OBVIOUS_EP_RE = re.compile(
    r"(?:EP\s*\d+|\d+\s*[-~～—]\s*\d*\s*集|第\s*\d+\s*集|"
    r"第[一二三四五六七八九十百零〇两]+\s*集|\d+\s*集\b|全集)", re.I)


def api(path: str, method: str = "GET", body: dict | None = None) -> dict:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        BASE + path, data=data, method=method,
        headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read().decode("utf-8")
    return json.loads(raw) if raw else {}


def chat_of(filing_key: str | None) -> str | None:
    m = CHAT_RE.match(filing_key or "")
    return m.group(1) if m else None


def canonical_title(title: str) -> str | None:
    """把一条剧集标题压成同频道归属键；保守到宁可漏合并，也不误并。"""
    t = (title or "").split("\n", 1)[0]
    t = re.sub(r"https?://\S+", "", t)
    if SEASON_RE.search(t):
        return None
    t = "".join(ch if ch.isalnum() or ch in KEEP_CHARS else " " for ch in t)
    t = t.replace("#", " ")
    t = re.sub(r"(?<=[\u4e00-\u9fff])-(?=[\u4e00-\u9fff])", " ", t)
    for word in PROMOS + TAGS:
        t = re.sub(re.escape(word), " ", t, flags=re.I)
    # 只在「中文剧名紧跟集号」处断开，年份区间 / 纯数字标题不受影响。
    t = re.sub(
        r"(?<=[\u4e00-\u9fff])(EP\d+(?:\s*[-~～—]\s*\d+)?|"
        r"第\d+(?:\s*[-~～—]\s*\d+)?\s*集|"
        r"第[一二三四五六七八九十百零〇两]+\s*集)(?=\s|$)",
        r" \1", t, flags=re.I)
    t = re.sub(r"(?<=[\u4e00-\u9fff])(\d+)(?=\s|$)", r" \1", t)
    out: list[str] = []
    for token in (x for x in t.split() if x):
        low = token.lower()
        if token.isdigit() and not out:  # 行首消息号串（9151 9082 …）不是剧名
            continue
        if (token.isdigit() or EP_TOKEN.match(token) or "集" in token
                or any(w in low for w in PROMOS + TAGS)):
            break
        out.append(token)
    name = " ".join(out).strip(" -.,，。·")
    if not name or RESIDUE_RE.search(name):
        return None
    return name


def collect_plan(rows: list[dict]) -> list[dict]:
    groups: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for row in rows:
        chat = chat_of(row.get("filingKey"))
        name = canonical_title(row.get("title") or "")
        if chat and name:
            groups[(chat, name)].append(row)
    plan = []
    for (chat, name), members in sorted(groups.items()):
        if len(members) < 2:
            continue
        members.sort(key=lambda s: s["id"])
        target = max(members, key=lambda s: (bool(s.get("hasBytes")), s.get("episodeCount") or 0, -s["id"]))
        sources = [s["id"] for s in members if s["id"] != target["id"]]
        plan.append({
            "chat": chat, "title": name, "target": target["id"],
            "targetTitle": target.get("title"), "sources": sources,
            "sourceTitles": [s.get("title") for s in members if s["id"] != target["id"]],
        })
    return plan


def title_repair_plan(rows: list[dict]) -> list[dict]:
    """只修「标题里夹带集号/连载文案/长简介」的错误剧名，不做跨剧归并。

    永不改第二季（canonical_title 返回 None），也永不把纯数字尾缀当集号删。
    """
    plan: list[dict] = []
    for row in rows:
        raw = row.get("title") or ""
        if "\n" not in raw and not OBVIOUS_EP_RE.search(raw):
            continue
        name = canonical_title(raw)
        if not name or name == raw or len(name) < 2 or name.endswith(("更", "已更", "连载")):
            continue
        plan.append({"id": row["id"], "from": raw, "to": name,
                     "filingKey": row.get("filingKey")})
    return plan


def self_test() -> None:
    cases = {
        "ai短剧 Ai成人短剧 有五个姐姐的我 EP7": "有五个姐姐的我",
        "有五个姐姐的我8": "有五个姐姐的我",
        "有五个姐姐的我-第三集": "有五个姐姐的我",
        "9151 9082 8373 7185 788 6258 AI成人短剧 有五个姐姐的我 第8集 五个姐姐与弟弟之间的禁忌关系进一步升级": "有五个姐姐的我",
        "有五个姐姐的我 第10集在线观看 - 野果短剧": "有五个姐姐的我",
        "1990-2020 经典回顾": "1990-2020 经典回顾",
        "50元买断人妻": "50元买断人妻",
        "11月5日(8)": "11月5日(8)",
        "有五个姐姐的我2 第二季 第2集": None,
        "遥控器：操控全城女神 第1-9集": "遥控器：操控全城女神",
        "jile ai 12": None,
    }
    for raw, expected in cases.items():
        got = canonical_title(raw)
        assert got == expected, f"canonical({raw!r}) = {got!r}, expected {expected!r}"
    fixture = [
        {"id": 1, "filingKey": "tg:named:-100:有五个姐姐的我 EP7", "title": "有五个姐姐的我 EP7", "hasBytes": True, "episodeCount": 9},
        {"id": 2, "filingKey": "tg:named:-100:有五个姐姐的我8", "title": "有五个姐姐的我8", "hasBytes": False, "episodeCount": 1},
        {"id": 3, "filingKey": "tg:named:-200:有五个姐姐的我7", "title": "有五个姐姐的我7", "hasBytes": False, "episodeCount": 1},
    ]
    plan = collect_plan(fixture)
    assert len(plan) == 1 and plan[0]["sources"] == [2], plan
    # 反向证伪：取消规范化后不得再识别裂剧（证明判据不是恒绿）。
    original = globals()["canonical_title"]
    globals()["canonical_title"] = lambda t: t
    try:
        assert collect_plan(fixture) == [], "teeth: raw title must not group"
    finally:
        globals()["canonical_title"] = original

    title_rows = [
        {"id": 1, "title": "ai短剧 Ai成人短剧 有五个姐姐的我 EP7"},
        {"id": 2, "title": "📱《女友帮我操闺蜜》第5集"},
        {"id": 3, "title": "姐姐1"},
        {"id": 4, "title": "有五个姐姐的我 第二季 第2集"},
        {"id": 5, "title": "《釜山裸行》第1-9 全集\n剧情简介：略"},
    ]
    tp = title_repair_plan(title_rows)
    assert {x["id"]: x["to"] for x in tp} == {
        1: "有五个姐姐的我", 2: "女友帮我操闺蜜", 5: "釜山裸行",
    }, tp
    assert 3 not in {x["id"] for x in tp} and 4 not in {x["id"] for x in tp}
    print("SELFTEST OK 11 canonical cases + cross-channel boundary + title repair teeth")


def write_evidence(name: str, payload: dict) -> None:
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    path = EVIDENCE_DIR / name
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"evidence -> {path}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--apply", action="store_true", help="真栈执行合并；缺省只 dry-run")
    ap.add_argument("--fix-titles", action="store_true", help="只修确定性错误标题，不并剧")
    args = ap.parse_args()
    if args.self_test:
        self_test()
        return 0

    if args.fix_titles:
        rows = api("/api/media/series")["items"]
        plan = title_repair_plan(rows)
        print(f"series={len(rows)} title_repairs={len(plan)}")
        for p in plan:
            print(f"  #{p['id']} {p['from']!r} => {p['to']!r}")
        write_evidence("title-repair-plan.json", {"plan": plan})
        if not args.apply:
            print("DRY-RUN only; no title PATCH executed")
            return 0
        results = []
        for p in plan:
            results.append({"id": p["id"],
                            "patch": api(f"/api/media/series/{p['id']}", "PATCH",
                                         {"title": p["to"]})})
        after = {s["id"]: s for s in api("/api/media/series")["items"]}
        bad = [{"id": p["id"], "from": p["from"], "to": p["to"],
                "actual": after.get(p["id"], {}).get("title")}
               for p in plan if after.get(p["id"], {}).get("title") != p["to"]]
        ok = not bad
        write_evidence("title-repair-result.json",
                       {"plan": plan, "results": results, "badTitles": bad, "ok": ok})
        print(f"badTitles={bad}")
        return 0 if ok else 1

    before_stats = api("/api/media/stats")
    rows = api("/api/media/series?page=1&page_size=1000")["items"]
    plan = collect_plan(rows)
    print(f"series_before={len(rows)} merge_groups={len(plan)} "
          f"sources={sum(len(p['sources']) for p in plan)}")
    for p in plan:
        print(f"  target={p['target']} ({p['targetTitle']!r}) <= {p['sources']} "
              f"title={p['title']!r} chat={p['chat']}")
    write_evidence("repair-plan.json", {"beforeStats": before_stats, "plan": plan})
    if not args.apply:
        print("DRY-RUN only; no write executed")
        return 0

    results = []
    for p in plan:
        merge = api(f"/api/media/series/{p['target']}/merge", "POST",
                    {"sourceIds": p["sources"]})
        patched = api(f"/api/media/series/{p['target']}", "PATCH", {"title": p["title"]})
        results.append({**p, "merge": merge, "patch": patched})

    after_rows = api("/api/media/series?page=1&page_size=1000")["items"]
    after_stats = api("/api/media/stats")
    ids = {s["id"] for s in after_rows}
    moved_sources = [sid for p in plan for sid in p["sources"]]
    residual = [sid for sid in moved_sources if sid in ids]
    bad_titles = []
    for p in plan:
        target = next((s for s in after_rows if s["id"] == p["target"]), None)
        if not target or target.get("title") != p["title"]:
            bad_titles.append({"id": p["target"], "title": target and target.get("title")})
    ok = (not residual and not bad_titles
          and len(after_rows) == len(rows) - len(moved_sources))
    payload = {"beforeStats": before_stats, "afterStats": after_stats,
               "plan": plan, "results": results,
               "residualSources": residual, "badTitles": bad_titles,
               "seriesBefore": len(rows), "seriesAfter": len(after_rows), "ok": ok}
    write_evidence("repair-result.json", payload)
    print(f"series_after={len(after_rows)} residual={residual} badTitles={bad_titles}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
