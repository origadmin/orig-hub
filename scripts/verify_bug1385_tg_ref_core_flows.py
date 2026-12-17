#!/usr/bin/env python3
"""BUG-1385 verifier: tg-ref must own monitor, list, and ingest core flows.

判据先于实现：本脚本只检查声明式契约与上游真源，不因为当前插件
「只读代理」的定位而放宽。当前实现预期为红；修复后才允许转绿。

用法：
  python scripts/verify_bug1385_tg_ref_core_flows.py
  python scripts/verify_bug1385_tg_ref_core_flows.py --self-test
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REF = (ROOT / ".." / "orig-hub-tg-ref").resolve()


def read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def live() -> dict[str, str]:
    return {
        "toml": read(REF / "plugin.toml"),
        "server": read(REF / "server.js"),
        "messages_ui": read(REF / "ui" / "messages.json"),
        "builtin_routes": read(ROOT / "download-engine/crates/orig-tg/src/routes.rs"),
        "ingest_req": read(ROOT / "download-engine/crates/orig-media/src/routes.rs"),
    }


def m1(s: dict[str, str]) -> bool:
    m = re.search(r"provides\s*=\s*\[([^\]]*)\]", s["toml"])
    if not m:
        return False
    values = {x.strip().strip('"\'') for x in m.group(1).split(",")}
    return {"monitor", "ingest"}.issubset(values)


def m2(s: dict[str, str]) -> bool:
    paths = (
        "/channels", "/channels/:id", "/channels/:id/read", "/channels/:id/pause",
        "/sync", "/filters", "/filters/:id", "/search",
    )
    return all(f"pathname === '{p}'" in s["server"] for p in paths)


def m3(s: dict[str, str]) -> bool:
    return "url.searchParams.get('beforeId')" in s["server"] and "cursors.set(" not in s["server"]


def m4(s: dict[str, str]) -> bool:
    start = s["server"].find("function messageView")
    if start < 0:
        return False
    block = s["server"][start:start + 900]
    return all(t in block for t in ("messageId:", "caption:", "fileName:", "hasMedia:", "date:", "groupId:"))


def m5(s: dict[str, str]) -> bool:
    try:
        doc = json.loads(s["messages_ui"])
    except json.JSONDecodeError:
        return False
    action = next((a for a in doc.get("actions", []) if a.get("id") == "ingest"), None)
    if not action or action.get("intent") != "ingest":
        return False
    flow = action.get("flow") or {}
    fields = {f.get("key") for f in flow.get("fields", []) if isinstance(f, dict)}
    return {"seriesId", "numberingMode", "seasonNo"}.issubset(fields) and "landingRows" in (flow.get("submitBody") or {})


def m6(s: dict[str, str]) -> bool:
    return all(t in s["server"] for t in ("body.seriesId", "body.numberingMode", "body.seasonNo", "body.landingRows"))


def m7(s: dict[str, str]) -> bool:
    start = s["server"].find("pathname === '/tasks'")
    if start < 0:
        return False
    end = s["server"].find("return send(res, 200, { rows })", start)
    block = s["server"][start:end if end > 0 else start + 1200]
    return "status:" in block and "progress:" in block and ("error:" in block or "lastError:" in block)


def m8(s: dict[str, str]) -> bool:
    routes = (
        "/api/tg/monitor/channels", "/api/tg/monitor/filters",
        "/api/tg/monitor/search", "/api/tg/monitor/sync",
    )
    req = ("seriesId", "numberingMode", "seasonNo", "landingRows")
    return all(p in s["builtin_routes"] for p in routes) and all(f'"{f}"' in s["ingest_req"] or f"rename = \"{f}\"" in s["ingest_req"] for f in req)


RULES = [
    ("M1 manifest 声明 monitor+ingest 能力", m1),
    ("M2 插件提供监听/筛选/同步端点", m2),
    ("M3 消息列表游标由调用方传入且不依赖进程内存", m3),
    ("M4 消息行保留原始标题字段与媒体事实", m4),
    ("M5 入库流程收集剧集/季/编号/落位字段", m5),
    ("M6 入库 POST 转发完整落位契约", m6),
    ("M7 任务表给出失败原因而不只给进度", m7),
    ("M8 上游真源仍提供被对照的端点与字段", m8),
]


def fixture() -> dict[str, str]:
    return {
        "toml": 'provides = ["health", "monitor", "ingest"]',
        "server": "\n".join((
            "if (pathname === '/channels') {}",
            "if (pathname === '/channels/:id') {}",
            "if (pathname === '/channels/:id/read') {}",
            "if (pathname === '/channels/:id/pause') {}",
            "if (pathname === '/sync') {}",
            "if (pathname === '/filters') {}",
            "if (pathname === '/filters/:id') {}",
            "if (pathname === '/search') {}",
            "const beforeId = url.searchParams.get('beforeId')",
            "function messageView(item) {",
            "  return { messageId: id, caption: item.caption, fileName: item.fileName,",
            "    hasMedia: item.hasMedia, date: item.date, groupId: item.groupId }",
            "}",
            "if (pathname === '/tasks') { rows.map(t => ({ id, status: t.status, progress: t.progress, error: t.error })) }",
            "const payload = { chatId, messageIds, seriesId: body.seriesId,",
            "  numberingMode: body.numberingMode, seasonNo: body.seasonNo, landingRows: body.landingRows }",
        )),
        "messages_ui": json.dumps({"actions": [{
            "id": "ingest", "intent": "ingest",
            "flow": {
                "fields": [{"key": "seriesId"}, {"key": "numberingMode"}, {"key": "seasonNo"}],
                "submitBody": {"landingRows": "$form.landingRows"},
            },
        }]}, ensure_ascii=False),
        "builtin_routes": "\n".join((
            '"/api/tg/monitor/channels"', '"/api/tg/monitor/filters"',
            '"/api/tg/monitor/search"', '"/api/tg/monitor/sync"',
        )),
        "ingest_req": "\n".join((
            '#[serde(rename = "seriesId", default)]',
            '#[serde(rename = "numberingMode", default)]',
            '#[serde(rename = "seasonNo", default)]',
            '#[serde(rename = "landingRows", default)]',
        )),
    }


def mutations() -> dict[str, tuple[str, object]]:
    return {
        RULES[0][0]: ("toml", lambda x: x.replace('"monitor"', '"noop"')),
        RULES[1][0]: ("server", lambda x: x.replace("pathname === '/sync'", "pathname === '/nope'")),
        RULES[2][0]: ("server", lambda x: x + "\ncursors.set(k, v)"),
        RULES[3][0]: ("server", lambda x: x.replace("fileName: item.fileName,", "")),
        RULES[4][0]: ("messages_ui", lambda x: x.replace('"key": "seriesId"', '"key": "titleOnly"')),
        RULES[5][0]: ("server", lambda x: x.replace("landingRows: body.landingRows", "")),
        RULES[6][0]: ("server", lambda x: x.replace("error: t.error", "note: t.note")),
        RULES[7][0]: ("ingest_req", lambda x: x.replace('rename = "landingRows"', 'rename = "rows"')),
    }


def self_test() -> int:
    base = fixture()
    ok = 0
    muts = mutations()
    for name, fn in RULES:
        field, mutate = muts[name]
        before = fn(base)
        after = fn({**base, field: mutate(base[field])})
        good = before and not after
        ok += int(good)
        print(f"{'PASS' if good else 'FAIL'}  self-test {name} 判红")
    print(f"self-test: {ok}/{len(RULES)}")
    return 0 if ok == len(RULES) else 1


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    s = live()
    failed = []
    for name, fn in RULES:
        good = fn(s)
        print(f"{'PASS' if good else 'FAIL'}  {name}")
        if not good:
            failed.append(name)
    print(f"verify_bug1385_tg_ref_core_flows: {'OK' if not failed else 'FAIL'} ({len(RULES) - len(failed)}/{len(RULES)})")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
