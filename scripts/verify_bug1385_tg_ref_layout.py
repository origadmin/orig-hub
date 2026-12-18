#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1385 P1 续报（2026-12-18「布局和显示 + 功能仍有问题」）：布局骨架与功能缺口。

用户真栈对照（AI 2026-12-18 CDP 取证）：
  内置 TG 顶栏有全局搜索 + 监控/历史入口；左栏有「订阅分组」轨
  （收藏/全部订阅/自定义分组）+ 频道监控开关。
  tg-ref 当前三栏只有频道树/消息流/详情，缺下面四域。

判据三要素（service 端点 + 声明式 UI 入口 + 宿主可渲染）同时成立：
  L1 订阅分组轨：service `/folders` 转发宿主 `/api/tg/folders`；
     treeStream 声明 groups（path/itemsKey/idKey/labelKey/channelIdsKey）；
     宿主 TreeStream 通用渲染分组轨（零 pluginId 分支）。
  L2 频道监控开关：tree 节点带 paused 标志；treeStream 声明 switch（动作 intent=notify，path 带 {chatId}）；
     宿主 tree 节点按声明通用渲染开关。
  L3 顶栏全局搜索：treeStream 声明 topSearch（path 到源站 /search，keyword 参数）；
     宿主顶栏通用渲染搜索框并回填源站筛选。
  L4 回溯补库：service `/backfill` 转发宿主 `/api/tg/monitor/backfill`；
     UI 声明 backfill 动作（目标日期/天数 + 进度 + 取消）；
     宿主通用渲染 intent=backfill 流程容器。
  G15 宿主零 tg-ref 业务分支。

--self-test 用 fixture 验证反向证伪：去掉任一项必红。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REF = ROOT.parent / "orig-hub-tg-ref"
SERVICE = REF / "server.js"
UI_DIR = REF / "ui"
RENDERER = ROOT / "tauri-shell" / "src" / "shell" / "TemplateRenderer.tsx"
DTYPES = ROOT / "tauri-shell" / "src" / "api" / "daemon.ts"

PASS: list[str] = []
FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    (PASS if ok else FAIL).append(name)
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}")


def ui_blob() -> str:
    parts = []
    for p in sorted(UI_DIR.glob("*.json")):
        parts.append(p.read_text(encoding="utf-8", errors="replace"))
    return "\n".join(parts)


def list_doc() -> dict:
    return json.loads((UI_DIR / "list.json").read_text(encoding="utf-8"))


def live() -> None:
    service = SERVICE.read_text(encoding="utf-8", errors="replace")
    renderer = RENDERER.read_text(encoding="utf-8", errors="replace")
    dtypes = DTYPES.read_text(encoding="utf-8", errors="replace")
    blob = ui_blob()
    doc = list_doc()
    ts = doc.get("treeStream") or {}
    tree = ts.get("tree") or {}
    groups = ts.get("groups") or {}
    switch = tree.get("switch") or {}
    top_search = ts.get("topSearch") or {}

    # L1 订阅分组轨
    # 判据锚定「会被摘除变异破坏的精确守卫串」，不用散落在注释/类型里的宽泛子串，
    # 否则摘掉真实渲染守卫 service 端点后仍绿（假绿，违反 verifier-first）。
    l1_service = "pathname === '/folders' && req.method === 'GET'" in service and "/api/tg/folders" in service
    l1_ui = bool(groups) and all(k in groups for k in ("path", "idKey", "labelKey", "channelIdsKey"))
    l1_host = ("plugin-group-rail" in renderer and "config.groups ? (" in renderer
               and "groups?:" in dtypes)
    check("L1 订阅分组轨（service/groups/宿主渲染三要素）", l1_service and l1_ui and l1_host,
          f"service={l1_service} ui={l1_ui} host={l1_host}")

    # L2 频道监控开关
    l2_ui = bool(switch) and "path" in switch and "{chatId}" in str(switch.get("path", "")) and "paused" in blob
    l2_host = ("plugin-tree-switch" in renderer and "config.tree.switch ? (" in renderer)
    check("L2 频道监控开关（tree.switch 声明 + 宿主渲染）", l2_ui and l2_host,
          f"ui={l2_ui} host={l2_host}")

    # L3 顶栏全局搜索
    l3_ui = bool(top_search) and "path" in top_search and "keyword" in str(top_search.get("path", ""))
    l3_service = "pathname === '/search' && req.method === 'GET'" in service
    l3_host = ("plugin-top-search" in renderer and "config.topSearch ? (" in renderer)
    check("L3 顶栏全局搜索（topSearch 声明 + service + 宿主渲染）", l3_ui and l3_service and l3_host,
          f"ui={l3_ui} service={l3_service} host={l3_host}")

    # L4 回溯补库
    l4_service = "pathname === '/backfill'" in service and "/api/tg/monitor/backfill" in service
    l4_ui = ("backfill" in blob.lower() and "days" in blob.lower()
             and ("cancel" in blob.lower() or "progress" in blob.lower()))
    l4_host = ("a.intent === 'backfill'" in renderer)
    check("L4 回溯补库（service/UI/宿主 backfill 流程三要素）", l4_service and l4_ui and l4_host,
          f"service={l4_service} ui={l4_ui} host={l4_host}")

    # G15 零插件业务分支
    g15 = "tg-ref" not in renderer and "tg_ref" not in renderer
    check("G15 宿主零 tg-ref 业务分支", g15)


def self_test() -> None:
    good_service = ("pathname === '/folders' && req.method === 'GET' /api/tg/folders "
                    "pathname === '/search' && req.method === 'GET' "
                    "pathname === '/backfill' /api/tg/monitor/backfill")
    bad_service = "pathname === '/tree' && req.method === 'GET' /messages"
    good_renderer = ("plugin-group-rail config.groups ? ( groups?: plugin-tree-switch "
                     "config.tree.switch ? ( plugin-top-search config.topSearch ? ( "
                     "a.intent === 'backfill'")
    bad_renderer = "plugin-tree-stream"
    good_ui = json.dumps({
        "treeStream": {
            "groups": {"path": "/folders", "idKey": "id", "labelKey": "title", "channelIdsKey": "channelIds"},
            "tree": {"switch": {"path": "/channels/{chatId}/pause"}},
            "topSearch": {"path": "/search?q={keyword}"},
        },
        "actions": [{"id": "backfill", "path": "/backfill", "days": 7, "cancel": "/backfill/:id", "progress": "/tasks"}],
        "paused": True,
    })
    bad_ui = json.dumps({"treeStream": {"tree": {}}})

    def groups_ok(ui: str, svc: str, rnd: str, dt: str) -> bool:
        return ("plugin-group-rail" in rnd and "config.groups ? (" in rnd and "groups?:" in dt
                and "pathname === '/folders' && req.method === 'GET'" in svc and "/folders" in ui)
    def switch_ok(ui: str, rnd: str) -> bool:
        return "plugin-tree-switch" in rnd and "config.tree.switch ? (" in rnd and "{chatId}" in ui and "paused" in ui
    def search_ok(ui: str, svc: str, rnd: str) -> bool:
        return ("plugin-top-search" in rnd and "config.topSearch ? (" in rnd
                and "pathname === '/search' && req.method === 'GET'" in svc and "keyword" in ui)
    def backfill_ok(ui: str, svc: str, rnd: str) -> bool:
        return ("a.intent === 'backfill'" in rnd and "pathname === '/backfill'" in svc
                and "/api/tg/monitor/backfill" in svc and "backfill" in ui and "days" in ui)

    check("T1 fixture 好实现四域全通过",
          groups_ok(good_ui, good_service, good_renderer, "groups?: x")
          and switch_ok(good_ui, good_renderer)
          and search_ok(good_ui, good_service, good_renderer)
          and backfill_ok(good_ui, good_service, good_renderer))
    check("T2 fixture 旧实现四域全红",
          not groups_ok(bad_ui, bad_service, bad_renderer, "")
          and not switch_ok(bad_ui, bad_renderer)
          and not search_ok(bad_ui, bad_service, bad_renderer)
          and not backfill_ok(bad_ui, bad_service, bad_renderer))
    check("T3 fixture 任一域缺失即判红",
          not groups_ok(good_ui, bad_service, good_renderer, "groups?: x")
          and not backfill_ok(good_ui, bad_service, good_renderer)
          and not switch_ok(bad_ui, good_renderer))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = args = ap.parse_args()
    if args.self_test:
        self_test()
    else:
        live()
    print(f"\nBUG-1385 layout+func: {len(PASS)}/{len(PASS) + len(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    sys.exit(main())
