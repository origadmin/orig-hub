#!/usr/bin/env python3
"""BUG-1402 选择条多行 wrap 圆角变形门禁（verifier-first）。

判据真源 = 真浏览器两行几何（380×82px，rounded-full 被钳到约 41px 椭圆端帽）。
旧实现（selection-bar.tsx 与 docs/standards/style.md §2/§3 写死 rounded-full）
必红；修复为有界圆角 rounded-3xl（24px）后全绿。`--self-test` 注入旧实现与
单点改坏必判红（验牙），并与 `tauri-shell/verify/verify_selectionbar_no_wrap_deform.cjs`
的真浏览器几何判据同源。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SB_REL = "tauri-shell/src/components/ui/selection-bar.tsx"
STYLE_REL = "docs/standards/style.md"
V1367_REL = "tauri-shell/verify/verify_bug1367_batch_action_bar.cjs"
V393_REL = "tauri-shell/verify/verify_bug393_selection_standard.cjs"


def read(rel: str) -> str:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def bar_class(src: str) -> str:
    m = re.search(r'className="([^"]*bottom-4[^"]*)"', src)
    return m.group(1) if m else ""


def radius_px(cls: str) -> float:
    if re.search(r"\brounded-full\b", cls):
        return float("inf")
    m = re.search(r"\brounded-\[(\d+(?:\.\d+)?)px\]", cls)
    if m:
        return float(m.group(1))
    m = re.search(r"\brounded-(2xl|3xl)\b", cls)
    if m:
        return 24.0 if m.group(1) == "3xl" else 16.0
    return 0.0


def evaluate(src: str, style: str) -> tuple[bool, bool, bool, bool]:
    cls = bar_class(src)
    r = radius_px(cls)
    sec2 = style.split("## 2. ", 1)[1].split("## 3. ", 1)[0] if "## 2. " in style else ""
    radius_row = next((ln for ln in style.splitlines() if re.match(r"^\|\s*圆角\s*\|", ln)), "")
    v1367 = read(V1367_REL)
    v393 = read(V393_REL)
    c1 = 20 <= r <= 24
    c2 = all([
        "absolute" in cls, "fixed" not in cls.split(),
        "bottom-4" in cls, "left-1/2" in cls, "-translate-x-1/2" in cls,
        "flex-wrap" in cls, "items-center" in cls, "countLabel" in src,
    ])
    c3 = ("rounded-3xl" in sec2 and "rounded-full" not in sec2
          and "rounded-3xl" in radius_row and "rounded-full" not in radius_row)
    c4 = ("bottom-4" in v1367 and "-translate-x-1/2" in v1367
          and "seriesWall.radius === dl.radius" in v393)
    return c1, c2, c3, c4


def main() -> int:
    src, style = read(SB_REL), read(STYLE_REL)
    cls = bar_class(src)
    r = radius_px(cls)
    c1, c2, c3, c4 = evaluate(src, style)
    ok = True
    ok &= check("C1 容器圆角有界且近胶囊（20–24px，禁无界圆角）", c1, f"radius={r}px class={cls}")
    ok &= check("C2 定位/计数/换行基线保留（BUG-1367 / BUG-406 兼容）", c2, f"class={cls}")
    ok &= check("C3 标准 §2 容器规则与 §3 圆角表同步有界圆角", c3)
    ok &= check("C4 兼容既有判据（1367 定位 / 393 跨条半径一致性）", c4)
    print(f"\nBUG-1402: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def self_test() -> int:
    src, style = read(SB_REL), read(STYLE_REL)
    ok = True
    # 旧实现全貌（rounded-full 容器 + 标准写死 rounded-full）必红
    old_src = src.replace("gap-2 rounded-3xl border border-accent/40",
                          "gap-2 rounded-full border border-accent/40")
    old_style = style.replace("rounded-3xl border border-accent/40",
                              "rounded-full border border-accent/40").replace(
                                  "浮层/胶囊 `rounded-3xl`", "浮层/胶囊 `rounded-full`")
    o1, o2, o3, _ = evaluate(old_src, old_style)
    ok &= check("T1 旧实现（rounded-full 容器 + 标准）必红", not o1 and not o3)
    n1, n2, n3, n4 = evaluate(src, style)
    ok &= check("T2 新实现（有界 24px 圆角）全绿", n1 and n2 and n3 and n4)
    # 单点改坏验牙
    m1, _, _, _ = evaluate(src.replace("gap-2 rounded-3xl border border-accent/40",
                                       "gap-2 rounded-full border border-accent/40"), style)
    ok &= check("T3 容器改回 rounded-full 必红", not m1)
    m2, _, _, _ = evaluate(src.replace("gap-2 rounded-3xl border border-accent/40",
                                       "gap-2 rounded-[9999px] border border-accent/40"), style)
    ok &= check("T4 容器改无界 rounded-[9999px] 必红", not m2)
    _, _, m3, _ = evaluate(src, style.replace("rounded-3xl border border-accent/40",
                                              "rounded-full border border-accent/40"))
    ok &= check("T5 标准 §2 回退 rounded-full 必红", not m3)
    _, _, m4, _ = evaluate(src, style.replace("浮层/胶囊 `rounded-3xl`",
                                              "浮层/胶囊 `rounded-full`"))
    ok &= check("T6 标准 §3 圆角表回退 rounded-full 必红", not m4)
    _, m5, _, _ = evaluate(src.replace("className=\"absolute bottom-4 left-1/2",
                                       "className=\"fixed bottom-4 left-1/2"), style)
    ok &= check("T7 改回 fixed 定位破坏 BUG-1367 基线必红", not m5)
    print(f"\nBUG-1402 --self-test: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv else main())
