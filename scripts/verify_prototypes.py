#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1154：UI 原型资产门禁（Penpot 原生文件为唯一原型资产）。

常态：三张 .penpot 原生文件必须是合法 zip（manifest + file + page + shape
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
TASKBAR_PENPOT = DIR / "taskbar-status-plugin.penpot"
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
    "docs/prototypes/taskbar-status-plugin.penpot",
]
IGNORE_TOKENS = [f"!{rel}" for rel in ASSET_RELS]

# (path, minimum shape fragments) — matches the generator's SVG conversion.
NATIVE_ASSETS = [(TG_PENPOT, 50), (STREAM_PENPOT, 60), (TASKBAR_PENPOT, 60)]

MAPPING_TOKENS = [
    "tg-core-action-and-image-basics-2026-11-24.md",
    "feature-stream-ingest.md",
    "TemplateRenderer.tsx",
    "pluginNav.ts",
    "taskbar.md",
    "taskbar-slots.json",
    "taskbar-status-plugin.penpot",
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


def penpot_text_font_ok(p: Path) -> tuple[int, int]:
    """Return (text count, texts renderable on canvas).

    BUG-1154 三轮截图实证的根因（用户连续反馈「全空白」，2026-11-24）：
      1. 内容写在 `text` 字段，但 Penpot 2.x 只读顶层 `content`（root→pset→para→run）；
      2. typography 用 kebab-case 且缺 fontId/fontVariantId；
      3. **决定性**：缺 `positionData`（逐行定位 + fill 颜色），canvas 靠它
         实际绘制文字——只补 content+fontId 时画布仍空白，补上 positionData
         后 CDP 截图立刻显示 OrigHub/主导航/下载 等全部文字。
    判据必须同时锁住 content 树 + fontId + positionData + growType，缺一即红。
    """
    total = 0
    renderable = 0
    if not p.is_file():
        return 0, 0
    try:
        with zipfile.ZipFile(p) as z:
            for n in z.namelist():
                if "/pages/" not in n or n.count("/") != 4 or not n.endswith(".json"):
                    continue
                shape = json.loads(z.read(n))
                if shape.get("type") != "text":
                    continue
                total += 1
                try:
                    content = shape["content"]
                    assert content.get("type") == "root"
                    para = content["children"][0]["children"][0]
                    run = para["children"][0]
                    font_keys = ("fontId", "fontVariantId", "fontFamily",
                                 "fontSize", "fontWeight")
                    pos = shape.get("positionData")
                    pos_ok = (isinstance(pos, list) and len(pos) > 0
                              and all(isinstance(line, dict)
                                      and isinstance(line.get("text"), str)
                                      and line["text"].strip()
                                      and isinstance(line.get("fills"), list)
                                      and line["fills"]
                                      for line in pos))
                    if (isinstance(run.get("text"), str) and run["text"].strip()
                            and all(k in run for k in font_keys)
                            and run.get("fontId") == "sourcesanspro"
                            and pos_ok
                            and shape.get("growType") == "auto-height"
                            and "text" not in shape):
                        renderable += 1
                except (KeyError, IndexError, TypeError, AssertionError):
                    pass
    except (zipfile.BadZipFile, ValueError):
        pass
    return total, renderable


def check(readme: str, docs: str, gitignore: str, flow: str, lifecycle: str,
          mcp: str, counts: dict[Path, int],
          fonts: dict[Path, tuple[int, int]]) -> list[str]:
    fails: list[str] = []
    for p in (README, COMPOSE, FLOW_DOC):
        if not p.is_file() or not p.read_text(encoding="utf-8").strip():
            fails.append(f"资产缺失或为空: {p.relative_to(ROOT)}")
    for p, minimum in NATIVE_ASSETS:
        n = counts.get(p, -1)
        if n < minimum:
            fails.append(f"{p.name} 不是合法 Penpot 原生文件或 shape 不足: {n} < {minimum}")
        total_text, with_font = fonts.get(p, (0, 0))
        if total_text == 0:
            fails.append(f"{p.name} 无任何 text shape（画布将只有占位块，无文字）")
        elif with_font != total_text:
            fails.append(
                f"{p.name} 有 {total_text - with_font}/{total_text} 个 text 缺 content 树/"
                f"fontId/positionData/growType（Penpot 画布渲染为空白占位块，BUG-1154）"
            )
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
          mcp: str, counts: dict[Path, int], fonts: dict[Path, tuple[int, int]]):
    cases = [
        ("断 docs 原型入口", readme,
         docs.replace("](prototypes/README.md)", "](MISSING_PROTOTYPES.md)"),
         gitignore, flow, lifecycle, mcp, counts, fonts),
        ("删映射表中的在线流来源",
         "\n".join(ln for ln in readme.splitlines() if "feature-stream-ingest.md" not in ln),
         docs, gitignore, flow, lifecycle, mcp, counts, fonts),
        ("删映射表中的任务栏来源",
         "\n".join(ln for ln in readme.splitlines() if "taskbar-slots.json" not in ln),
         docs, gitignore, flow, lifecycle, mcp, counts, fonts),
        ("删映射表中的 Penpot 原生格式声明",
         "\n".join(ln for ln in readme.splitlines() if ".penpot" not in ln),
         docs, gitignore, flow, lifecycle, mcp, counts, fonts),
        ("原型资产仍被忽略", readme, docs,
         gitignore.replace("!docs/prototypes/README.md\n", ""), flow, lifecycle, mcp, counts, fonts),
        ("断 docs 流程文档入口", readme,
         docs.replace("](rules/prototype-flow.md)", "](MISSING_FLOW.md)"),
         gitignore, flow, lifecycle, mcp, counts, fonts),
        ("MCP 配置写回不生效路径", readme, docs, gitignore,
         flow.replace("~/.workbuddy/mcp.json", "~/.workbuddy-ai/mcp.json"), lifecycle,
         '{"mcpServers": {}}', counts, fonts),
        ("Penpot 文件 shape 被清空", readme, docs, gitignore, flow, lifecycle, mcp,
         {**counts, TG_PENPOT: 0}, fonts),
        ("任务栏原型 shape 被清空", readme, docs, gitignore, flow, lifecycle, mcp,
         {**counts, TASKBAR_PENPOT: 0}, fonts),
        ("Penpot 文件损坏（非 zip）", readme, docs, gitignore, flow, lifecycle, mcp,
         {**counts, STREAM_PENPOT: -1}, fonts),
        ("text 全缺 fontId（用户截图事故：文字渲染为空白）", readme, docs, gitignore,
         flow, lifecycle, mcp, counts,
         {**fonts, TG_PENPOT: (fonts[TG_PENPOT][0], 0)}),
        ("text 部分缺 fontVariantId", readme, docs, gitignore, flow, lifecycle, mcp,
         counts, {**fonts, STREAM_PENPOT: (fonts[STREAM_PENPOT][0],
                                          max(0, fonts[STREAM_PENPOT][1] - 1))}),
        ("text 缺 positionData（决定性根因：canvas 不绘制文字）", readme, docs,
         gitignore, flow, lifecycle, mcp, counts,
         {**fonts, TG_PENPOT: (fonts[TG_PENPOT][0], 0)}),
        ("text 内容退回 text 字段（Penpot 2.x 只读 content）", readme, docs,
         gitignore, flow, lifecycle, mcp, counts,
         {**fonts, STREAM_PENPOT: (fonts[STREAM_PENPOT][0], 0)}),
        ("任务栏原型 text 缺 fontId", readme, docs, gitignore, flow, lifecycle, mcp,
         counts, {**fonts, TASKBAR_PENPOT: (fonts[TASKBAR_PENPOT][0], 0)}),
        ("任务栏原型 text 缺 positionData", readme, docs, gitignore, flow, lifecycle, mcp,
         counts, {**fonts, TASKBAR_PENPOT: (fonts[TASKBAR_PENPOT][0], 0)}),
    ]
    return [
        (name, bool(check(r, d, g, f, l, m, c, ft)))
        for name, r, d, g, f, l, m, c, ft in cases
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
    fonts = {p: penpot_text_font_ok(p) for p, _ in NATIVE_ASSETS}
    failures = check(readme, docs, gitignore, flow, lifecycle, mcp, counts, fonts)
    if failures:
        for f in failures:
            print(f"FAIL {f}")
        return 1
    font_summary = ", ".join(
        f"{p.name}: {fonts[p][1]}/{fonts[p][0]}" for p, _ in NATIVE_ASSETS
    )
    print("PASS: native .penpot assets, mapping table, docs entry and Penpot flow gate wired")
    print(f"      text font fields: {font_summary}")

    if args.teeth:
        red = teeth(readme, docs, gitignore, flow, lifecycle, mcp, counts, fonts)
        for name, is_red in red:
            print(f"  {'RED-ok' if is_red else 'GREEN-BAD'} {name}")
        if not all(is_red for _, is_red in red):
            print("teeth: NOT ALL RED")
            return 1
        print(f"teeth: all red ({len(red)}/{len(red)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
