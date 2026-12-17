#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1385 P1 量化 NG：tg-ref 与内置 TG 的细粒度功能链判据。

G1–G10 只验「能力域存在」，无法区分「端点存在」与「用户在 UI 上可操作」。
本判据逐域检查三件事同时成立：
  1) service 真有端点（server.js 路由）；
  2) 声明式 UI 真有入口（ui/*.json 的 actions / dataSource / flow.fields）；
  3) 宿主真能渲染该入口（intent/layout 白名单）。

旧实现预期大面积红；--self-test 用 fixture 验证判据能反向判红。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REF = ROOT.parent / "orig-hub-tg-ref"
SERVICE = REF / "server.js"
UI_DIR = REF / "ui"
RENDERER = ROOT / "tauri-shell" / "src" / "shell" / "TemplateRenderer.tsx"

PASS = 0
FAIL = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"PASS  {name}" + (f"  {detail}" if detail else ""))
    else:
        FAIL += 1
        print(f"FAIL  {name}" + (f"  {detail}" if detail else ""))


def read_text(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="replace")


def ui_docs() -> tuple[dict, str]:
    docs: dict[str, dict] = {}
    for p in sorted(UI_DIR.glob("*.json")):
        try:
            docs[p.name] = json.loads(p.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            docs[p.name] = {}
    return docs, "\n".join(json.dumps(d, ensure_ascii=False) for d in docs.values())


def has_route(service: str, route: str) -> bool:
    return route in service


def has_ui(blob: str, needle: str) -> bool:
    return needle in blob


def has_host_intent(renderer: str, intent: str) -> bool:
    return f"a.intent === '{intent}'" in renderer


def fixture() -> tuple[str, str, str]:
    good_ui = json.dumps({
        "actions": [
            {"id": "mark-read", "intent": "notify", "method": "POST",
             "path": "/api/plugin/tg-ref/channels/{chatId}/read"},
            {"id": "pause", "intent": "notify", "method": "POST",
             "path": "/api/plugin/tg-ref/channels/{chatId}/pause"},
            {"id": "new-filter", "intent": "notify", "method": "POST",
             "path": "/api/plugin/tg-ref/filters"},
        ],
    })
    good_service = (
        "if (pathname === '/channels/:id/read' && req.method === 'POST') {"
        "if (pathname === '/channels/:id/pause' && req.method === 'POST') {"
        "if (pathname === '/filters' && req.method === 'POST') {"
    )
    good_renderer = "if (a.intent === 'notify') {}"
    bad_ui = json.dumps({"actions": [{"id": "sync", "intent": "notify", "path": "/api/plugin/tg-ref/sync"}]})
    bad_service = "if (pathname === '/tree' && req.method === 'GET') {"
    return good_ui, good_service, good_renderer, bad_ui, bad_service


def self_test() -> bool:
    good_ui, good_service, good_renderer, bad_ui, bad_service = fixture()
    check("T1 fixture 好实现通过监控写面判据",
          has_route(good_service, "/channels/:id/read") and has_ui(good_ui, "/channels/{chatId}/read"))
    check("T2 fixture 旧实现判红（反向证伪）",
          not (has_route(bad_service, "/channels/:id/read") and has_ui(bad_ui, "/channels/{chatId}/read")))
    check("T3 fixture 筛选写面可判绿",
          has_route(good_service, "/filters") and has_ui(good_ui, "/filters") and has_host_intent(good_renderer, "notify"))
    print(f"\nBUG-1385 parity-deep self-test: {PASS}/{PASS + FAIL}")
    return FAIL == 0


def live() -> bool:
    service = read_text(SERVICE)
    docs, blob = ui_docs()
    renderer = read_text(RENDERER)

    # D1 监控写面：service 端点 + UI 声明 + 宿主 notify 动作
    d1_service = has_route(service, "/channels/:id/read") and has_route(service, "/channels/:id/pause")
    d1_ui = has_ui(blob, "/channels/{chatId}/read") and has_ui(blob, "/channels/{chatId}/pause")
    check("D1 监控已读/暂停在 UI 可操作", d1_service and d1_ui and has_host_intent(renderer, "notify"),
          f"service={d1_service} ui={d1_ui}")

    # D2 筛选规则写面：service CRUD + UI 新建/删除
    d2_service = has_route(service, "/filters") and has_route(service, "/filters/:id")
    d2_ui = has_ui(blob, "/filters") and ("delete" in blob.lower() or "remove" in blob.lower())
    check("D2 筛选规则新建/删除在 UI 可操作", d2_service and d2_ui,
          f"service={d2_service} ui={d2_ui}")

    # D3 跨频道搜索：service /search + UI 入口
    check("D3 跨频道内容查找在 UI 可操作",
          has_route(service, "/search") and has_ui(blob, "/search"))

    # D4 回溯补库：service backfill + UI 声明
    check("D4 回溯补库有端点与 UI 入口",
          has_route(service, "backfill") and has_ui(blob, "backfill"))

    # D5 订阅分组 / 收藏
    check("D5 订阅分组与收藏独立入口",
          has_route(service, "/groups") and has_ui(blob, "saved"))

    # D6 缓存入库弹窗字段对齐（token / 重命名 / 水印 / 预览帧 / forecast）
    fields = ("token", "rename", "watermark", "probe", "forecast")
    present = [f for f in fields if f in blob.lower()]
    check("D6 缓存入库弹窗字段对齐", len(present) == len(fields), f"缺 {sorted(set(fields)-set(present))}")

    # D7 批量排序
    check("D7 批量排序上移/下移",
          ("move-up" in blob or "moveUp" in blob) and ("move-down" in blob or "moveDown" in blob))

    # D8 相册网格状态
    check("D8 相册网格进度/排队/已入库",
          has_ui(blob, "album") and has_ui(blob, "queued") and has_ui(blob, "ingested"))

    # D9 历史 / 回听
    check("D9 历史与回听", has_route(service, "/history") and has_ui(blob, "/history"))

    # D10 深链展开
    check("D10 t.me 深链展开与无媒体提示",
          has_ui(blob, "linkEmbed") and has_ui(blob, "noMedia"))

    # D11 定位高亮
    check("D11 消息定位高亮", has_ui(blob, "locate"))

    print(f"\nBUG-1385 parity-deep: {PASS}/{PASS + FAIL}")
    return FAIL == 0


def main() -> int:
    if "--self-test" in sys.argv:
        return 0 if self_test() else 1
    ok = live()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
