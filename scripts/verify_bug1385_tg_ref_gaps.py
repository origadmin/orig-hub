#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1385 续（用户复验 NG：功能相似度约 1/3）：补齐内置 TG 高频缺口。

差距事实（2026-12-18 从真源提取）：
  内置 TgPanel.tsx 约 180 个 testid / 40 个 /api/tg/* 端点；
  tg-ref 当前约 12 个端点。用户反复报过的缺口集中在：
    GAP1 水印探测入口与三态结果（TgWatermarkProbe / monitor/probe）
    GAP2 收藏快捷入口（tg-saved-shortcut / Saved Messages）
    GAP3 入库高级字段手动纠正（seriesHint / episodeOverrides / watermarkVerdict）
  这三项先冻结判据；批量排序、backfill、历史 relisten 为下一批。

判据（静态，不依赖栈）：
  G11a tg-ref 提供 /watermark/probe 并转发宿主 /api/tg/monitor/probe
  G11b 宿主 TemplateRenderer 有通用 intent='probe' 分支与结果展示
  G11c messages / message 模板声明 probe 动作
  G12a treeStream 声明 shortcuts，宿主从 tree 节点通用渲染（零 pluginId 分支）
  G12b tg-ref tree 节点带 saved 标志，shortcut 指向 Saved Messages
  G14a 入库 flow 暴露 seriesHint / episodeOverrides / watermarkVerdict
  G14b tg-ref ingest 把上述字段透传到 /api/tg/cache/tasks
  G15 宿主零 tg-ref 业务分支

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
LIST_UI = REF / "ui" / "list.json"
MESSAGES_UI = REF / "ui" / "messages.json"
MESSAGE_UI = REF / "ui" / "message.json"
RENDERER = ROOT / "tauri-shell" / "src" / "shell" / "TemplateRenderer.tsx"

PASS: list[str] = []
FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    (PASS if ok else FAIL).append(name)
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}")


def service_src() -> str:
    return SERVICE.read_text(encoding="utf-8")


def ui(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def flow_fields(doc: dict) -> list[dict]:
    out: list[dict] = []
    for a in doc.get("actions", []):
        if a.get("intent") == "ingest":
            out.extend(a.get("flow", {}).get("fields", []))
    return out


def rule_g11a(src: str) -> bool:
    return ("/watermark/probe" in src
            and "/api/tg/monitor/probe" in src
            and "watermarkVerdict" in src)


def rule_g11b(src: str) -> bool:
    return ("intent === 'probe'" in src or "case 'probe'" in src) and "probe-result" in src


def rule_g11c(docs: list[dict]) -> bool:
    return any(a.get("intent") == "probe" for doc in docs for a in doc.get("actions", []))


def rule_g12a(src: str, doc: dict) -> bool:
    shortcuts = (doc.get("treeStream") or {}).get("shortcuts") or doc.get("shortcuts") or []
    return bool(shortcuts) and "shortcuts" in src and "matchKey" in src


def rule_g12b(src: str) -> bool:
    return "saved" in src and "Saved Messages" in src and "shortcut" in src.lower()


def rule_g14a(fields: list[dict]) -> bool:
    keys = {f.get("key") for f in fields}
    return {"seriesHint", "episodeOverrides", "watermarkVerdict"}.issubset(keys)


def rule_g14b(src: str) -> bool:
    return ("body.seriesHint" in src
            and "body.episodeOverrides" in src
            and "body.watermarkVerdict" in src
            and "watermarkVerdicts" in src)


def rule_g15(src: str) -> bool:
    return not re.search(r"pluginId\s*===?\s*['\"]tg-ref['\"]", src)


def self_test() -> int:
    good = "intent === 'probe' && data-testid='probe-result'; plugin shortcuts matchKey"
    bad = "intent === 'preview'; absent"
    check("T1 fixture 新判据可判绿", rule_g11b(good) and "shortcuts" in good and "matchKey" in good)
    check("T2 fixture 旧实现判红（反向证伪）", not rule_g11b(bad) and "shortcuts" not in bad)
    check("T3 fixture 字段集合判据可判红", not rule_g14a([{"key": "titleHint"}]))
    print(f"\nself-test: {len(PASS)}/{len(PASS) + len(FAIL)}")
    return 0 if not FAIL else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()

    svc = service_src()
    renderer = RENDERER.read_text(encoding="utf-8")
    docs = [ui(LIST_UI), ui(MESSAGES_UI), ui(MESSAGE_UI)]
    fields = [f for d in docs for f in flow_fields(d)]

    check("G11a 水印探测端点转发宿主 monitor/probe", rule_g11a(svc))
    check("G11b 宿主通用 intent=probe 与结果展示", rule_g11b(renderer))
    check("G11c 内容流/详情声明 probe 动作", rule_g11c(docs))
    check("G12a 宿主通用 shortcuts 渲染且零插件分支", rule_g12a(renderer, docs[0]) and rule_g15(renderer))
    check("G12b tree 提供 saved 收藏快捷节点", rule_g12b(svc))
    check("G14a 入库弹窗暴露标题/EP/水印纠正字段", rule_g14a(fields))
    check("G14b ingest 透传纠正字段到缓存任务", rule_g14b(svc))
    check("G15 宿主无 tg-ref 业务分支", rule_g15(renderer))

    print(f"\nBUG-1385 gap-close: {len(PASS)}/{len(PASS) + len(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    sys.exit(main())
