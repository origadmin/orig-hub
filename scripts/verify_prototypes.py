#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1154：UI 原型资产门禁（含 Penpot 原型流程闸门）。

常态：检查可点击 HTML、两张可导入 Penpot 的 SVG、反推映射表、docs 入口、
Penpot 流程文档及其生效配置路径，以及四个交付资产未被 .gitignore 忽略。
--teeth：注入七种旧实现（断入口 / 删映射行 / 删搜索控件 / 删 SVG 关键标签 /
资产仍被忽略 / 断流程文档入口 / MCP 配置写回不生效路径），每一种都必须判红。
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / "docs" / "prototypes"
HTML = DIR / "index.html"
README = DIR / "README.md"
TG_SVG = DIR / "tg-channel-content.svg"
STREAM_SVG = DIR / "stream-ingest-card.svg"
DOCS_README = ROOT / "docs" / "README.md"
FLOW_DOC = ROOT / "docs" / "rules" / "prototype-flow.md"
LIFECYCLE = ROOT / "docs" / "rules" / "bug-lifecycle.md"
GITIGNORE = ROOT / ".gitignore"
MCP_CONFIG = Path.home() / ".workbuddy" / "mcp.json"

ASSET_RELS = [
    "docs/prototypes/index.html",
    "docs/prototypes/README.md",
    "docs/prototypes/tg-channel-content.svg",
    "docs/prototypes/stream-ingest-card.svg",
]
IGNORE_TOKENS = [f"!{rel}" for rel in ASSET_RELS]

HTML_TOKENS = [
    "data-screen=\"tg\"", "data-screen=\"stream\"", "id=\"streamSearch\"",
    "data-lightbox", "data-ingest", "id=\"toggleAlbum\"", "id=\"taskLine\"",
    "服务消息（弱化不隐藏）", "按 taskId 精确轮询",
]
TG_TOKENS = ["三大模块：筛选 / 收集 / 频道内容", "点缩略图 = 看图，不跳转", "相册 · 10 图单层网格", "服务消息（弱化不隐藏）"]
STREAM_TOKENS = ["在线流入库 · 浏览", "搜索标题 / 标签 / 简介", "入库到媒体库", "按 taskId 精确轮询"]
MAPPING_TOKENS = [
    "tg-core-action-and-image-basics-2026-11-24.md",
    "feature-stream-ingest.md",
    "TemplateRenderer.tsx",
    "pluginNav.ts",
    "Penpot",
    "MPL 2.0",
    "http://localhost:4401/mcp",
    "http://localhost:4400/manifest.json",
    "mcp.json",
]
FLOW_TOKENS = [
    "stage:方案评审 → 确定",
    "docs/prototypes/index.html",
    "~/.workbuddy/mcp.json",
    "唯一生效路径",
    "docs/rules/prototype-flow.md",
]


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.is_file() else ""


def check(html: str, readme: str, tg: str, stream: str, docs: str, gitignore: str,
          flow: str = "", lifecycle: str = "", mcp: str = "") -> list[str]:
    fails: list[str] = []
    for p in (HTML, README, TG_SVG, STREAM_SVG, FLOW_DOC):
        if not p.is_file() or not p.read_text(encoding="utf-8").strip():
            fails.append(f"资产缺失或为空: {p.relative_to(ROOT)}")
    for token in HTML_TOKENS:
        if token not in html:
            fails.append(f"HTML 原型缺 {token}")
    for name, text, tokens in (("TG SVG", tg, TG_TOKENS), ("在线流 SVG", stream, STREAM_TOKENS)):
        try:
            ET.fromstring(text)
        except ET.ParseError as e:
            fails.append(f"{name} XML 非法: {e}")
        for token in tokens:
            if token not in text:
                fails.append(f"{name} 缺 {token}")
    for token in MAPPING_TOKENS:
        if token not in readme:
            fails.append(f"映射表缺 {token}")
    if "](prototypes/README.md)" not in docs:
        fails.append("docs/README.md 无原型入口")
    for token in FLOW_TOKENS:
        if token not in flow:
            fails.append(f"Penpot 流程文档缺 {token}")
    if "](rules/prototype-flow.md)" not in docs:
        fails.append("docs/README.md 无 Penpot 流程入口")
    if "docs/rules/prototype-flow.md" not in lifecycle or "docs/prototypes/" not in lifecycle:
        fails.append("bug-lifecycle.md 原型真源未指向现行资产与流程")
    if '"penpot"' not in mcp or '"http://localhost:4401/mcp"' not in mcp:
        fails.append("~/.workbuddy/mcp.json 未配置生效的 Penpot MCP 端点")
    for token in IGNORE_TOKENS:
        if token not in gitignore:
            fails.append(f".gitignore 未放行原型资产 {token}")
    for rel in ASSET_RELS:
        ignored = subprocess.run(
            ["git", "check-ignore", "-q", "--", rel], cwd=ROOT,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        if ignored.returncode == 0:
            fails.append(f"资产仍被 git 忽略: {rel}")
    return fails


def teeth(html: str, readme: str, tg: str, stream: str, docs: str, gitignore: str,
          flow: str, lifecycle: str, mcp: str):
    cases = [
        ("断 docs 原型入口", html, readme, tg, stream,
         docs.replace("](prototypes/README.md)", "](MISSING_PROTOTYPES.md)"), gitignore,
         flow, lifecycle, mcp),
        ("删映射表中的在线流来源", html,
         "\n".join(ln for ln in readme.splitlines() if "feature-stream-ingest.md" not in ln),
         tg, stream, docs, gitignore, flow, lifecycle, mcp),
        ("删 HTML 搜索控件", html.replace("id=\"streamSearch\"", "id=\"goneSearch\""),
         readme, tg, stream, docs, gitignore, flow, lifecycle, mcp),
        ("删 TG SVG 看图判据", html, readme,
         tg.replace("点缩略图 = 看图，不跳转", "点缩略图 = 跳转"), stream, docs, gitignore,
         flow, lifecycle, mcp),
        ("原型资产仍被忽略", html, readme, tg, stream, docs,
         gitignore.replace("!docs/prototypes/README.md\n", ""), flow, lifecycle, mcp),
        ("断 docs 流程文档入口", html, readme, tg, stream,
         docs.replace("](rules/prototype-flow.md)", "](MISSING_FLOW.md)"), gitignore,
         flow, lifecycle, mcp),
        ("MCP 配置写回不生效路径", html, readme, tg, stream, docs, gitignore,
         flow.replace("~/.workbuddy/mcp.json", "~/.workbuddy-ai/mcp.json"), lifecycle,
         '{"mcpServers": {}}'),
    ]
    return [
        (name, bool(check(h, r, t, s, d, g, f, l, m)))
        for name, h, r, t, s, d, g, f, l, m in cases
    ]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true")
    args = ap.parse_args()

    html, readme, tg, stream, docs, gitignore, flow, lifecycle, mcp = (
        read(HTML), read(README), read(TG_SVG), read(STREAM_SVG), read(DOCS_README),
        read(GITIGNORE), read(FLOW_DOC), read(LIFECYCLE), read(MCP_CONFIG)
    )
    failures = check(html, readme, tg, stream, docs, gitignore, flow, lifecycle, mcp)
    if failures:
        for f in failures:
            print(f"FAIL {f}")
        return 1
    print("PASS: clickable prototype, importable SVGs, mapping table, docs entry and Penpot flow gate wired")

    if args.teeth:
        red = teeth(html, readme, tg, stream, docs, gitignore, flow, lifecycle, mcp)
        for name, is_red in red:
            print(f"  {'RED-ok' if is_red else 'GREEN-BAD'} {name}")
        if not all(is_red for _, is_red in red):
            print("teeth: NOT ALL RED")
            return 1
        print(f"teeth: all red ({len(red)}/{len(red)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
