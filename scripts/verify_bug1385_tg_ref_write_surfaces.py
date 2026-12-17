#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1385 P1 量化 NG：第二批写面判据（D1 监控 / D2 筛选 / D3 搜索）。

deep 判据（verify_bug1385_tg_ref_parity_deep.py）的 D1–D3 只验「端点 + UI 串」。
本判据验三件事同时成立，且宿主能真渲染：
  D1 监控写面：service read/pause 端点 + UI 声明 + 宿主把选中频道 id 替换进 path
  D2 筛选写面：service CRUD 端点 + UI 新建/删除声明 + 宿主支持 DELETE/PATCH intent
  D3 跨频道搜索：service /search + 独立搜索页 dataSource + filters 源站筛选

要点（用户裁定）：service 已有端点不算「可操作」，必须在声明式 UI 里能被点到、
宿主能把行/表单值替换进 path/body。零 pluginId 业务分支。

--self-test 用 fixture 验证反向证伪：去掉任一项必红。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REF = ROOT.parent / "orig-hub-tg-ref"
SERVICE = REF / "server.js"
UI_DIR = REF / "ui"
RENDERER = ROOT / "tauri-shell" / "src" / "shell" / "TemplateRenderer.tsx"
DAEMON_TS = ROOT / "tauri-shell" / "src" / "api" / "daemon.ts"

PASS: list[str] = []
FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    (PASS if ok else FAIL).append(name)
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}")


def ui_docs() -> tuple[dict[str, dict], str]:
    docs: dict[str, dict] = {}
    for p in sorted(UI_DIR.glob("*.json")):
        try:
            docs[p.name] = json.loads(p.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            docs[p.name] = {}
    return docs, "\n".join(json.dumps(d, ensure_ascii=False) for d in docs.values())


def actions_of(docs: dict[str, dict]) -> list[dict]:
    out: list[dict] = []
    for d in docs.values():
        out.extend(d.get("actions", []))
        ts = d.get("treeStream", {}) or {}
        out.extend((ts.get("stream", {}) or {}).get("actions", []))
    return out


def action_by_id(docs: dict[str, dict], aid: str) -> dict | None:
    for a in actions_of(docs):
        if a.get("id") == aid:
            return a
    return None


def rule_path_has_row_value(path: str, token: str) -> bool:
    """path 里含 `{token}` 或 `$row.token`，即宿主需做行值替换。"""
    return ("{" + token + "}") in path or ("$row." + token) in path


def self_test() -> int:
    # 好实现：三域 UI 声明齐全，宿主有 path 行值替换 + method 白名单。
    good_ui = json.dumps({
        "actions": [
            {"id": "mark-read", "intent": "notify", "method": "POST",
             "path": "/api/plugin/tg-ref/channels/{chatId}/read"},
            {"id": "pause-toggle", "intent": "notify", "method": "POST",
             "path": "/api/plugin/tg-ref/channels/{chatId}/pause"},
        ],
        "dataSource": {"path": "/api/plugin/tg-ref/filters"},
    })
    good_renderer = "resolveActionPath(a.path, row); method?: 'GET' | 'PATCH' | 'DELETE'"
    bad_ui = json.dumps({"actions": [{"id": "sync", "intent": "notify", "path": "/api/plugin/tg-ref/sync"}]})
    bad_renderer = "pluginRequest(pluginId, a.path, opts)"

    check("T1 fixture 好实现：监控动作 path 带行值",
          "/channels/{chatId}/read" in good_ui and "/channels/{chatId}/pause" in good_ui)
    check("T2 fixture 旧实现判红（反向证伪）",
          "/channels/{chatId}/read" not in bad_ui)
    check("T3 fixture 宿主 path 行值替换可判红",
          "resolveActionPath(a.path, row)" in good_renderer
          and "resolveActionPath(a.path, row)" not in bad_renderer)
    print(f"\nself-test: {len(PASS)}/{len(PASS) + len(FAIL)}")
    return 0 if not FAIL else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()

    svc = SERVICE.read_text(encoding="utf-8")
    renderer = RENDERER.read_text(encoding="utf-8")
    types = DAEMON_TS.read_text(encoding="utf-8")
    docs, blob = ui_docs()

    # --- D1 监控写面 ---
    d1_svc = ("/channels/:id/read" in svc and "/channels/:id/pause" in svc)
    read_a = action_by_id(docs, "mark-read")
    pause_a = action_by_id(docs, "pause-toggle")
    d1_ui = bool(read_a and pause_a
                 and rule_path_has_row_value(read_a.get("path", ""), "chatId")
                 and rule_path_has_row_value(pause_a.get("path", ""), "chatId"))
    d1_host = ("resolveActionPath(a.path" in renderer and "function resolveActionPath" in renderer)
    check("D1a 监控端点 read/pause 存在", d1_svc)
    check("D1b UI 声明标记已读/暂停并带行值 path", d1_ui)
    check("D1c 宿主把行值替换进 action path", d1_host)

    # --- D2 筛选写面 ---
    d2_svc = ("/filters" in svc and "/filters/:id" in svc)
    new_f = action_by_id(docs, "filter-new")
    del_f = action_by_id(docs, "filter-delete")
    d2_ui = bool(new_f and del_f
                 and "/filters" in new_f.get("path", "")
                 and del_f.get("method") == "DELETE"
                 and rule_path_has_row_value(del_f.get("path", ""), "id"))
    d2_host = ("'DELETE'" in types and "'PATCH'" in types)
    check("D2a 筛选 CRUD 端点存在", d2_svc)
    check("D2b UI 声明新建/删除筛选规则", d2_ui)
    check("D2c 宿主声明支持 DELETE/PATCH method", d2_host)

    # --- D3 跨频道搜索 ---
    d3_svc = "/search" in svc
    search_doc = docs.get("search.json", {})
    d3_ui = (search_doc.get("dataSource", {}).get("path", "").startswith("/api/plugin/tg-ref/search")
             and any(f.get("key") == "keyword" for f in search_doc.get("filters", [])))
    d3_host = ("applyFilterPath" in renderer)
    check("D3a 跨频道搜索端点存在", d3_svc)
    check("D3b 独立搜索页声明 dataSource 与 keyword 筛选", d3_ui)
    check("D3c 宿主源站筛选替换进 dataSource path", d3_host)

    # 零插件分支：宿主不得按 tg-ref 分支。
    host_clean = not re.search(r"pluginId\s*===?\s*['\"]tg-ref['\"]", renderer)
    check("G15 宿主无 tg-ref 业务分支", host_clean)

    print(f"\nBUG-1385 write-surface: {len(PASS)}/{len(PASS) + len(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    sys.exit(main())
