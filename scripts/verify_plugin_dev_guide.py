#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1153：第三方插件开发文档统一入口门禁。

常态：检查 docs/PLUGIN_DEV_GUIDE.md 存在、双索引一跳可达、状态矩阵覆盖七份
上游文档、how 链路与当前缺口齐备。--teeth：注入四种旧实现（删章节 / 删矩阵行 /
断 README 链接 / 抹掉 source.search 缺口），每一种都必须判红。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GUIDE = ROOT / "docs" / "PLUGIN_DEV_GUIDE.md"
README = ROOT / "docs" / "README.md"
INDEX = ROOT / "docs" / "design" / "INDEX.md"

HEADINGS = [
    "## 0. 一屏结论",
    "## 1. 上游文档状态矩阵",
    "## 2. 最小可安装目录",
    "## 3. `plugin.toml`：身份与能力",
    "## 4. 能力声明：真实可用的部分",
    "## 5. `ui/*.json`：声明式页面",
    "## 6. 运行、代理与配置",
    "## 7. 打包与安装",
    "## 8. 自检清单",
    "## 9. 当前明确缺口（不要假装已实现）",
    "## 10. 关联缺陷",
]

MATRIX_DOCS = [
    "design/decisions/module-restructure-2026-10-13/08-plugin-architecture.md",
    "design/architecture/plugin-standalone-and-db-separation-2026-10-30.md",
    "standards/interfaces.md",
    "design/specs/plugin-packaging.md",
    "design/specs/feature-plugins.md",
    "design/decisions/cdn-accel-plugin-2026-11-14.md",
    "design/decisions/plugin-lifecycle-full-assessment-2026-11-23.md",
]

TOKENS = [
    "plugin.toml",
    "proxy_support",
    "ORIG_PLUGIN_PROXY",
    "/api/plugin/<id>/",
    "pack_plugin.py",
    "intent=ingest",
    "data/",
    "BUG-1151",
    "BUG-1152",
    "BUG-1153",
]

SECTION9 = re.compile(r"^##\s*9\..*?$(.*?)(?=^##\s|\Z)", re.M | re.S)


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.is_file() else ""


def check(guide: str, readme: str, index: str) -> list[str]:
    fails: list[str] = []
    if not guide.strip():
        return ["docs/PLUGIN_DEV_GUIDE.md 缺失或为空"]

    for h in HEADINGS:
        if h not in guide:
            fails.append(f"缺章节 {h}")

    for d in MATRIX_DOCS:
        if d not in guide:
            fails.append(f"状态矩阵缺上游文档 {d}")
        if not (ROOT / "docs" / d).is_file():
            fails.append(f"状态矩阵引用不存在的文档 {d}")

    for token in TOKENS:
        if token not in guide:
            fails.append(f"how 链路缺关键约定 {token}")

    s9 = SECTION9.search(guide)
    if not s9:
        fails.append("缺 §9 当前明确缺口")
    else:
        for token in ("source.search", "纸面契约", "BUG-1152"):
            if token not in s9.group(1):
                fails.append(f"§9 缺 {token}")

    if "](PLUGIN_DEV_GUIDE.md)" not in readme:
        fails.append("docs/README.md 无一跳入口")
    if "](../PLUGIN_DEV_GUIDE.md)" not in index:
        fails.append("docs/design/INDEX.md 无入口")
    return fails


def teeth(guide: str, readme: str, index: str) -> list[tuple[str, bool]]:
    cases: list[tuple[str, str, str, str]] = []

    cases.append((
        "删状态矩阵章节",
        guide.replace("## 1. 上游文档状态矩阵", "## 1. 删掉的矩阵"),
        readme, index,
    ))
    cases.append((
        "删一条上游文档矩阵行",
        "\n".join(ln for ln in guide.splitlines()
                  if "design/specs/plugin-packaging.md" not in ln),
        readme, index,
    ))
    cases.append((
        "断 README 一跳链接",
        guide,
        readme.replace("](PLUGIN_DEV_GUIDE.md)", "](MISSING_DEV_GUIDE.md)"),
        index,
    ))
    cases.append((
        "抹掉 source.search 缺口",
        guide.replace("`source.search` /", "`searchCapability` /"),
        readme, index,
    ))

    out: list[tuple[str, bool]] = []
    for name, g, r, i in cases:
        failures = check(g, r, i)
        out.append((name, bool(failures)))
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true", help="跑反向证伪")
    args = ap.parse_args()

    guide, readme, index = read(GUIDE), read(README), read(INDEX)
    failures = check(guide, readme, index)
    if failures:
        for f in failures:
            print(f"FAIL {f}")
        return 1
    print("PASS: plugin DEV_GUIDE entry, matrix, how-chain and indexes wired")

    if args.teeth:
        red = teeth(guide, readme, index)
        for name, is_red in red:
            print(f"  {'RED-ok' if is_red else 'GREEN-BAD'} {name}")
        if not all(is_red for _, is_red in red):
            print("teeth: NOT ALL RED")
            return 1
        print(f"teeth: all red ({len(red)}/{len(red)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
