#!/usr/bin/env python3
"""BUG-1404 选择条单行排版判据（verifier-first）。

根因：`SelectionBar` 容器 `absolute bottom-4 left-1/2 -translate-x-1/2` 宽度 auto，
绝对定位 shrink-to-fit 的可用宽度按包含块 50% 计算（760px 父容器 → 380px 条宽），
9 个控件被迫折成两行、第二行只剩 2 个按钮。修法：显式 `w-max` + `max-w` 约束，
让条按内容取宽并在正常右栏宽下保持单行，窄容器才允许换行。

判据（S）：
  S1 容器显式 w-max + max-w 约束，保留 BUG-1367 定位与 flex-wrap 基线
  S2 style.md §2 同步宽度约束与单行/窄屏换行说明
  S3 既有选择条判据锚点未破坏（1367 定位 / 1402 圆角）
  T1–T3 牙齿：去 w-max / 去 max-w / 标准回退必红
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SB = ROOT / "tauri-shell/src/components/ui/selection-bar.tsx"
STYLE = ROOT / "docs/standards/style.md"
V1367 = ROOT / "tauri-shell/verify/verify_bug1367_batch_action_bar.cjs"
V1402 = ROOT / "tauri-shell/verify/verify_selectionbar_no_wrap_deform.cjs"


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.exists() else ""


def bar_class(src: str) -> str:
    m = re.search(r'className="([^"]*bottom-4[^"]*)"', src)
    return m.group(1) if m else ""


def style_sec2(style: str) -> str:
    return (style.split("## 2. ", 1)[1] if "## 2. " in style else "").split("## 3. ", 1)[0]


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def evaluate(src: str, style: str, v1367: str, v1402: str) -> list[tuple[str, bool, str]]:
    cls = bar_class(src)
    sec2 = style_sec2(style)
    return [
        (
            "S1 容器 w-max + max-w 约束且保留定位/换行基线",
            bool(cls)
            and re.search(r"\bw-max\b", cls) is not None
            and re.search(r"\bmax-w-\[[^\]]+\]|\bmax-w-full\b", cls) is not None
            and all(k in cls for k in ("absolute", "bottom-4", "left-1/2", "-translate-x-1/2", "flex-wrap")),
            f"class={cls}",
        ),
        (
            "S2 标准 §2 同步宽度约束与单行说明",
            "w-max" in sec2 and "max-w" in sec2 and ("单行" in sec2 or "一行" in sec2),
            f"sec2={sec2[:120]}",
        ),
        (
            "S3 既有判据锚点未破坏（1367 定位 / 1402 圆角）",
            "bottom-4" in v1367 and "-translate-x-1/2" in v1367
            and "flex-wrap" in v1402 and "rounded-full" in v1402,
            "既有锚点仍在",
        ),
    ]


def run_all(src: str, style: str, v1367: str, v1402: str) -> bool:
    return all(ok for _, ok, _ in evaluate(src, style, v1367, v1402))


OLD_CLASS = "absolute bottom-4 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-3xl border border-accent/40 bg-surface/95 px-3 py-2 shadow-lg backdrop-blur-md"
NEW_CLASS = "absolute bottom-4 left-1/2 z-40 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-3xl border border-accent/40 bg-surface/95 px-3 py-2 shadow-lg backdrop-blur-md"


def fixture(cls: str, style: str) -> tuple[str, str]:
    src = f'<div data-testid="series-selection-bar" className="{cls}" />\n'
    return src, style


def self_test() -> bool:
    ok = True
    style = read(STYLE)
    v1367 = read(V1367)
    v1402 = read(V1402)
    old_src, _ = fixture(OLD_CLASS, style)
    new_src, _ = fixture(NEW_CLASS, style)
    new_style = style.replace(
        "rounded-3xl border border-accent/40",
        "w-max max-w-[calc(100%-2rem)] rounded-3xl border border-accent/40",
        1,
    ) + "\n单行\n"
    ok &= check("T1 旧实现（无 w-max/max-w）→ S1 判红",
                not evaluate(old_src, style, v1367, v1402)[0][1])
    ok &= check("T2 只加 w-max 去掉 max-w → S1 判红",
                not evaluate(new_src.replace(" max-w-[calc(100%-2rem)]", ""), style, v1367, v1402)[0][1])
    ok &= check("T3 标准 §2 回退旧规则（无 w-max）→ S2 判红",
                not evaluate(new_src, style.replace("w-max", ""), v1367, v1402)[1][1])
    ok &= check("T4 新实现夹具 → 全绿", run_all(new_src, new_style, v1367, v1402))
    print("\nBUG-1404 self-test:", "ALL PASS" if ok else "FAIL")
    return ok


def main() -> int:
    src, style, v1367, v1402 = read(SB), read(STYLE), read(V1367), read(V1402)
    res = evaluate(src, style, v1367, v1402)
    for label, ok, detail in res:
        check(label, ok, detail)
    n = sum(1 for _, ok, _ in res if ok)
    print(f"\nBUG-1404 选择条单行判据: {n}/{len(res)}")
    return 0 if n == len(res) else 1


if __name__ == "__main__":
    sys.exit(0 if self_test() else 1) if "--self-test" in sys.argv else sys.exit(main())
