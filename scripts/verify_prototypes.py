#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1154：UI 原型资产门禁（Penpot 原生文件为唯一原型资产）。

常态：两张 .penpot 原生文件必须是合法 zip（manifest + file + page + shape
片段齐全且 shape 数达标），反推映射表、docs 入口、Penpot 流程文档与生效
MCP 配置路径齐备，四项资产未被 .gitignore 忽略。
--teeth：注入反向变异，每一种都必须判红（禁恒绿）。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / "docs" / "prototypes"
README = DIR / "README.md"
TG_PENPOT = DIR / "tg-channel-content.penpot"
STREAM_PENPOT = DIR / "stream-ingest-card.penpot"
COMPOSE = ROOT / "scripts" / "penpot" / "docker-compose.yml"
DOCS_README = ROOT / "docs" / "README.md"
FLOW_DOC = ROOT / "docs" / "rules" / "prototype-flow.md"
LIFECYCLE = ROOT / "docs" / "rules" / "bug-lifecycle.md"
GITIGNORE = ROOT / ".gitignore"
MCP_CONFIG = Path.home() / ".workbuddy" / "mcp.json"

ASSET_RELS = [
    "docs/prototypes/README.md",
    "docs/prototypes/tg-channel-content.penpot",
    "docs/prototypes/stream-ingest-card.penpot",
]
IGNORE_TOKENS = [f"!{rel}" for rel in ASSET_RELS]

# (path, minimum shape fragments) — matches the generator's SVG conversion.
NATIVE_ASSETS = [(TG_PENPOT, 50), (STREAM_PENPOT, 60)]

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
    ".penpot",
]
FLOW_TOKENS = [
    "stage:方案评审 → 确定",
    "~/.workbuddy/mcp.json",
    "唯一生效路径",
    "docs/rules/prototype-flow.md",
]


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.is_file() else ""


def penpot_shape_count(p: Path) -> int:
    """Return shape fragment count, or -1 if the .penpot file is malformed."""
    if not p.is_file() or p.stat().st_size == 0:
        return -1
    try:
        with zipfile.ZipFile(p) as z:
            names = z.namelist()
            if "manifest.json" not in names:
                return -1
            manifest = json.loads(z.read("manifest.json"))
            if manifest.get("type") != "penpot/export-files" or not manifest.get("files"):
                return -1
            file_entry = manifest["files"][0]
            fid = file_entry["id"]
            if f"files/{fid}.json" not in names:
                return -1
            pages = [n for n in names if n.startswith(f"files/{fid}/pages/") and n.endswith(".json")]
            page_jsons = [n for n in pages if n.count("/") == 3]
            shapes = [n for n in pages if n.count("/") == 4]
            if not page_jsons or not shapes:
                return -1
            # Every shape fragment must be valid JSON with a type and id.
            for n in shapes:
                obj = json.loads(z.read(n))
                if "id" not in obj or "type" not in obj:
                    return -1
            return len(shapes)
    except (zipfile.BadZipFile, ValueError, KeyError, IndexError):
        return -1


def check(readme: str, docs: str, gitignore: str, flow: str, lifecycle: str,
          mcp: str, counts: dict[Path, int]) -> list[str]:
    fails: list[str] = []
    for p in (README, COMPOSE, FLOW_DOC):
        if not p.is_file() or not p.read_text(encoding="utf-8").strip():
            fails.append(f"资产缺失或为空: {p.relative_to(ROOT)}")
    for p, minimum in NATIVE_ASSETS:
        n = counts.get(p, -1)
        if n < minimum:
            fails.append(f"{p.name} 不是合法 Penpot 原生文件或 shape 不足: {n} < {minimum}")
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


def teeth(readme: str, docs: str, gitignore: str, flow: str, lifecycle: str,
          mcp: str, counts: dict[Path, int]):
    cases = [
        ("断 docs 原型入口", readme,
         docs.replace("](prototypes/README.md)", "](MISSING_PROTOTYPES.md)"),
         gitignore, flow, lifecycle, mcp, counts),
        ("删映射表中的在线流来源",
         "\n".join(ln for ln in readme.splitlines() if "feature-stream-ingest.md" not in ln),
         docs, gitignore, flow, lifecycle, mcp, counts),
        ("删映射表中的 Penpot 原生格式声明",
         "\n".join(ln for ln in readme.splitlines() if ".penpot" not in ln),
         docs, gitignore, flow, lifecycle, mcp, counts),
        ("原型资产仍被忽略", readme, docs,
         gitignore.replace("!docs/prototypes/README.md\n", ""), flow, lifecycle, mcp, counts),
        ("断 docs 流程文档入口", readme,
         docs.replace("](rules/prototype-flow.md)", "](MISSING_FLOW.md)"),
         gitignore, flow, lifecycle, mcp, counts),
        ("MCP 配置写回不生效路径", readme, docs, gitignore,
         flow.replace("~/.workbuddy/mcp.json", "~/.workbuddy-ai/mcp.json"), lifecycle,
         '{"mcpServers": {}}', counts),
        ("Penpot 文件 shape 被清空", readme, docs, gitignore, flow, lifecycle, mcp,
         {**counts, TG_PENPOT: 0}),
        ("Penpot 文件损坏（非 zip）", readme, docs, gitignore, flow, lifecycle, mcp,
         {**counts, STREAM_PENPOT: -1}),
    ]
    return [
        (name, bool(check(r, d, g, f, l, m, c)))
        for name, r, d, g, f, l, m, c in cases
    ]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true")
    args = ap.parse_args()

    readme, docs, gitignore, flow, lifecycle, mcp = (
        read(README), read(DOCS_README), read(GITIGNORE), read(FLOW_DOC),
        read(LIFECYCLE), read(MCP_CONFIG)
    )
    counts = {p: penpot_shape_count(p) for p, _ in NATIVE_ASSETS}
    failures = check(readme, docs, gitignore, flow, lifecycle, mcp, counts)
    if failures:
        for f in failures:
            print(f"FAIL {f}")
        return 1
    print("PASS: native .penpot assets, mapping table, docs entry and Penpot flow gate wired")

    if args.teeth:
        red = teeth(readme, docs, gitignore, flow, lifecycle, mcp, counts)
        for name, is_red in red:
            print(f"  {'RED-ok' if is_red else 'GREEN-BAD'} {name}")
        if not all(is_red for _, is_red in red):
            print("teeth: NOT ALL RED")
            return 1
        print(f"teeth: all red ({len(red)}/{len(red)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
