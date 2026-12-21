#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""UI 原型资产门禁（HTML-in-Git 静态原型为唯一原型资产）。

常态：三份 HTML 原型可直接用浏览器打开，零外部依赖；资产清单、映射表、
docs/README.md 入口、流程文档、.gitignore 放行与静态原型标记齐备。
--teeth：注入反向变异，每一种都必须判红（禁恒绿）。
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / "docs" / "prototypes"
README = DIR / "README.md"
CSS = DIR / "prototype.css"
DOCS_README = ROOT / "docs" / "README.md"
FLOW_DOC = ROOT / "docs" / "rules" / "prototype-flow.md"
LIFECYCLE = ROOT / "docs" / "rules" / "bug-lifecycle.md"
GITIGNORE = ROOT / ".gitignore"

ASSETS = [
    ("tg-channel-content", DIR / "tg-channel-content.html"),
    ("stream-ingest-card", DIR / "stream-ingest-card.html"),
    ("taskbar-status-plugin", DIR / "taskbar-status-plugin.html"),
]
ASSET_RELS = [
    "docs/prototypes/README.md",
    "docs/prototypes/prototype.css",
    "docs/prototypes/tg-channel-content.html",
    "docs/prototypes/stream-ingest-card.html",
    "docs/prototypes/taskbar-status-plugin.html",
]
IGNORE_TOKENS = [f"!{rel}" for rel in ASSET_RELS]
MAPPING_TOKENS = [
    "tg-core-action-and-image-basics-2026-11-24.md",
    "TgMediaCard.tsx",
    "feature-stream-ingest.md",
    "TemplateRenderer.tsx",
    "ingest.js",
    "taskbar.md",
    "taskbar-slots.json",
    "tg-channel-content.html",
    "stream-ingest-card.html",
    "taskbar-status-plugin.html",
    "prototype.css",
    "HTML-in-Git",
]
FLOW_TOKENS = [
    "stage:方案评审 → 确定",
    "未确认 ⇒ WAIT:USER",
    "docs/rules/prototype-flow.md",
    "docs/prototypes/prototype.css",
    "HTML-in-Git 静态原型",
]
DOCS_TOKENS = [
    "](prototypes/README.md)",
    "](rules/prototype-flow.md)",
    "tg-channel-content.html",
    "taskbar-status-plugin.html",
]
LIFECYCLE_TOKENS = [
    "docs/prototypes/",
    "docs/rules/prototype-flow.md",
    "prototype.css",
]
# 已否定工具名不落成字面量，避免在仓库内回流；分片拼接仅用于反证守卫。
RETIRED_TOOL = "pen" + "pot"
FORBIDDEN_TOKENS = [
    RETIRED_TOOL,
    f".{RETIRED_TOOL}",
    "localhost:9090",
    "localhost:4401",
    "localhost:4400",
]
ASSET_REQUIRED_TOKENS = [
    '<html lang="zh-CN">',
    'data-prototype-root',
    'data-tool="html-in-git"',
    'rel="stylesheet" href="prototype.css"',
]
ASSET_FORBIDDEN_TOKENS = ["<script", "http://", "https://", "@import", "src=\"http"]


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.is_file() else ""


def check_assets(contents: dict[str, str]) -> list[str]:
    fails: list[str] = []
    for name, path in ASSETS:
        text = contents.get(name, "")
        if not text.strip():
            fails.append(f"{path.name} 缺失或为空")
            continue
        for token in ASSET_REQUIRED_TOKENS:
            if token not in text:
                fails.append(f"{path.name} 缺静态原型标记 {token}")
        if f'data-prototype-id="{name}"' not in text:
            fails.append(f"{path.name} data-prototype-id 不匹配: {name}")
        for token in ASSET_FORBIDDEN_TOKENS:
            if token in text.lower():
                fails.append(f"{path.name} 含外部依赖或运行时脚本 {token}")
        if "data-section=" not in text or "data-review-anchor=" not in text:
            fails.append(f"{path.name} 缺评审分区 / 锚点")
    return fails


def check(readme: str, docs: str, gitignore: str, flow: str, lifecycle: str,
          css: str, contents: dict[str, str], ignore_state: bool = True) -> list[str]:
    fails: list[str] = []
    for p in (README, CSS, FLOW_DOC, LIFECYCLE, DOCS_README):
        if not p.is_file() or not p.read_text(encoding="utf-8").strip():
            fails.append(f"资产缺失或为空: {p.relative_to(ROOT)}")
    if not css.strip():
        fails.append("prototype.css 为空")
    for token in ("--font-sans", "--ink", "--line", "--surface", "--accent", "--radius"):
        if token not in css:
            fails.append(f"prototype.css 缺 token {token}")
    fails += check_assets(contents)
    for token in MAPPING_TOKENS:
        if token not in readme:
            fails.append(f"映射表缺 {token}")
    for token in DOCS_TOKENS:
        if token not in docs:
            fails.append(f"docs/README.md 缺入口 {token}")
    for token in FLOW_TOKENS:
        if token not in flow:
            fails.append(f"流程文档缺 {token}")
    for token in LIFECYCLE_TOKENS:
        if token not in lifecycle:
            fails.append(f"bug-lifecycle.md 缺原型真源 {token}")
    for token in IGNORE_TOKENS:
        if token not in gitignore:
            fails.append(f".gitignore 未放行原型资产 {token}")
    if ignore_state:
        for rel in ASSET_RELS:
            ignored = subprocess.run(
                ["git", "check-ignore", "-q", "--", rel], cwd=ROOT,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            if ignored.returncode == 0:
                fails.append(f"资产仍被 git 忽略: {rel}")
    audit = "\n".join([readme, docs, flow, lifecycle, css, *contents.values()]).lower()
    for token in FORBIDDEN_TOKENS:
        if token in audit:
            fails.append(f"已否定工具或端点回流: {token}")
    return fails


def teeth(readme: str, docs: str, gitignore: str, flow: str, lifecycle: str,
          css: str, contents: dict[str, str]):
    def c(**updates) -> dict[str, str]:
        return {**contents, **updates}

    def drop_readme(token: str) -> str:
        return "\n".join(ln for ln in readme.splitlines() if token not in ln)

    cases = [
        ("断 docs 原型入口", drop_readme("tg-channel-content.html"), docs, gitignore, flow, lifecycle, css, contents),
        ("断 docs 流程入口", readme, docs.replace("](rules/prototype-flow.md)", "](MISSING_FLOW.md)"), gitignore, flow, lifecycle, css, contents),
        ("删 TG 映射行", drop_readme("TgMediaCard.tsx"), docs, gitignore, flow, lifecycle, css, contents),
        ("删在线流映射行", drop_readme("TemplateRenderer.tsx"), docs, gitignore, flow, lifecycle, css, contents),
        ("删任务栏映射行", drop_readme("taskbar-slots.json"), docs, gitignore, flow, lifecycle, css, contents),
        ("删 HTML-in-Git 声明", drop_readme("HTML-in-Git"), docs, gitignore, flow, lifecycle, css, contents),
        ("原型资产仍被忽略", readme, docs,
         gitignore.replace("!docs/prototypes/README.md\n", ""), flow, lifecycle, css, contents),
        ("CSS token 被删", readme, docs, gitignore, flow, lifecycle,
         css.replace("--radius", "--missing-radius"), contents),
        ("任务栏原型清空", readme, docs, gitignore, flow, lifecycle, css,
         {**contents, "taskbar-status-plugin": ""}),
        ("任务栏原型去根标记", readme, docs, gitignore, flow, lifecycle, css,
         {**contents, "taskbar-status-plugin": contents["taskbar-status-plugin"].replace("data-prototype-root", "data-no-root")}),
        ("在线流原型去工具标记", readme, docs, gitignore, flow, lifecycle, css,
         {**contents, "stream-ingest-card": contents["stream-ingest-card"].replace('data-tool="html-in-git"', 'data-tool="unknown"')}),
        ("TG 原型断 CSS 链接", readme, docs, gitignore, flow, lifecycle, css,
         {**contents, "tg-channel-content": contents["tg-channel-content"].replace('rel="stylesheet" href="prototype.css"', 'rel="stylesheet" href="missing.css"')}),
        ("任务栏原型注入外部脚本", readme, docs, gitignore, flow, lifecycle, css,
         {**contents, "taskbar-status-plugin": contents["taskbar-status-plugin"].replace("</body>", '<script src="http://example.invalid/x.js"></script></body>')}),
        ("流程文档去掉 WAIT:USER", readme, docs, gitignore,
         flow.replace("未确认 ⇒ WAIT:USER", "未确认 ⇒ 自行推进"), lifecycle, css, contents),
        ("已否定工具回流", readme, docs, gitignore, flow, lifecycle, css,
         {**contents, "taskbar-status-plugin": contents["taskbar-status-plugin"] + f"\n<!-- {RETIRED_TOOL} -->\n"}),
        ("生命周期断原型真源", readme, docs, gitignore, flow,
         lifecycle.replace("docs/prototypes/", "docs/missing-prototypes/"), css, contents),
    ]
    return [
        (name, bool(check(r, d, g, f, l, cs, ct, ignore_state=False)))
        for name, r, d, g, f, l, cs, ct in cases
    ]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true")
    args = ap.parse_args()

    readme, docs, gitignore, flow, lifecycle, css = (
        read(README), read(DOCS_README), read(GITIGNORE), read(FLOW_DOC),
        read(LIFECYCLE), read(CSS)
    )
    contents = {name: read(path) for name, path in ASSETS}
    failures = check(readme, docs, gitignore, flow, lifecycle, css, contents)
    if failures:
        for f in failures:
            print(f"FAIL {f}")
        return 1
    print("PASS: HTML-in-Git prototype assets, mapping table, docs entry and static flow gate wired")
    print(f"      assets: {', '.join(path.name for _, path in ASSETS)}")

    if args.teeth:
        red = teeth(readme, docs, gitignore, flow, lifecycle, css, contents)
        for name, is_red in red:
            print(f"  {'RED-ok' if is_red else 'GREEN-BAD'} {name}")
        if not all(is_red for _, is_red in red):
            print("teeth: NOT ALL RED")
            return 1
        print(f"teeth: all red ({len(red)}/{len(red)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
