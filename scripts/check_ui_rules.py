#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""文件域 UI 规则门禁（BUG-1389 / buttons.md §3/§4 / page-structure §4 / style.md §3）。

为什么需要它
------------
BUG-1389 二次 NG 的实测事实：文件管理列表每行 3 颗原生 `<button>`（11px、21px 高、
无边框）、行图标用 emoji（📄/🎬）、行选择框是裸 `<input type=checkbox>`、详情弹窗
重复挂 4 颗手写按钮。这些全部违反 `buttons.md` / `page-structure-standard.md` /
`style.md`，但既有门禁（`verify_jsx_text` / `check_ui_entries` / `audit_surfaces`）
只查 testid 与注释，一条都发现不了。

本门禁把「文件域组件必须遵守的形态规则」变成机器判据：
  U1 禁 emoji 冒充图标（U+1F300 及以上码点）——page-structure §4 / P9
  U2 禁原生 `<button>`——buttons.md §0.2 唯一实现 `ui/button.tsx::Button`
  U3 禁原生 `<input type=checkbox>`——style.md §1 唯一实现 `RowCheckbox`
  U4 禁 10px/11px 交互文本——buttons.md §4 / style.md §3 字号唯一档位表

`--self-test`：四类反例各自必须 FAIL、合规样本必须 0 违反（反向证伪）。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MEDIA = ROOT / "tauri-shell" / "src" / "components" / "media"
PANEL = ROOT / "tauri-shell" / "src" / "components" / "MediaLibraryPanel.tsx"
SOURCES = ROOT / "tauri-shell" / "src" / "lib" / "mediaSources.ts"

# (文件, 规则集合)。MediaLibraryPanel 只查 emoji（它仍含其它域的合法写法）。
TARGETS = [
    (MEDIA / "FileListView.tsx", {"U1", "U2", "U3", "U4"}),
    (MEDIA / "ItemDetailDialog.tsx", {"U1", "U2", "U3", "U4"}),
    (SOURCES, {"U1"}),
    (PANEL, {"U1"}),
]

EMOJI_RE = re.compile("[\U0001F300-\U0001FAFF]")
RAW_BUTTON_RE = re.compile(r"<button\b")
RAW_CHECKBOX_RE = re.compile(r"type=[\"']checkbox[\"']")
TINY_TEXT_RE = re.compile(r"text-\[(?:10|11)px\]")


def check_text(name: str, text: str, rules: set[str]) -> list[str]:
    out: list[str] = []
    lines = text.split("\n")
    for i, line in enumerate(lines, 1):
        if "U1" in rules and EMOJI_RE.search(line):
            out.append(f"U1 {name}:{i} emoji 冒充图标：{line.strip()[:80]}")
        if "U2" in rules and RAW_BUTTON_RE.search(line):
            out.append(f"U2 {name}:{i} 原生 <button>（须共享 Button）：{line.strip()[:80]}")
        if "U3" in rules and RAW_CHECKBOX_RE.search(line):
            out.append(f"U3 {name}:{i} 原生 checkbox（须 RowCheckbox）：{line.strip()[:80]}")
        if "U4" in rules and TINY_TEXT_RE.search(line):
            out.append(f"U4 {name}:{i} 10/11px 文本（须 ≥12px 或共享徽标基类）：{line.strip()[:80]}")
    return out


def self_test() -> int:
    ok = True
    cases = [
        ("U1", "const icon = '📄'", {"U1"}),
        ("U2", '<button className="x">打开</button>', {"U2"}),
        ("U3", '<input type="checkbox" className="h-4 w-4" />', {"U3"}),
        ("U4", '<Button size="sm" className="h-7 text-[11px]">删除</Button>', {"U4"}),
    ]
    for tag, sample, rules in cases:
        hits = check_text("probe.tsx", sample, rules)
        if not any(h.startswith(tag) for h in hits):
            print(f"self-test FAIL: {tag} 反例未命中")
            ok = False
    clean = (
        "import { Button } from '../ui/button'\n"
        "const x = <Button size=\"sm\">删除</Button>\n"
        "const y = <RowCheckbox checked onChange={() => {}} />\n"
        "const z = <FileIcon className=\"h-4 w-4\" />\n"
    )
    if check_text("probe.tsx", clean, {"U1", "U2", "U3", "U4"}):
        print("self-test FAIL: 合规样本被误判", check_text("probe.tsx", clean, {"U1", "U2", "U3", "U4"}))
        ok = False
    print("check_ui_rules self-test", "OK" if ok else "FAIL")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()

    violations: list[str] = []
    for path, rules in TARGETS:
        if not path.is_file():
            violations.append(f"U0 目标文件不存在：{path.relative_to(ROOT).as_posix()}")
            continue
        rel = path.relative_to(ROOT).as_posix()
        violations.extend(check_text(rel, path.read_text(encoding="utf-8"), rules))

    if violations:
        for v in violations:
            print("FAIL", v)
        print(f"check_ui_rules: FAIL - {len(violations)} 项违反")
        return 1
    print(f"check_ui_rules: PASS - {len(TARGETS)} 个文件 0 违反")
    return 0


if __name__ == "__main__":
    sys.exit(main())
