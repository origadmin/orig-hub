#!/usr/bin/env python3
"""BUG-1403 模态关闭按钮可见性与定位门禁（verifier-first）。

判据真源 = 真浏览器几何：`.btn-hit{position:relative}`（BUG-1389）在构建 CSS 中
覆盖 Tailwind `.absolute{position:absolute}`，使 `DialogShell` 的关闭按钮失去右上角
绝对定位，落到面板左上角外侧（弹窗看起来没有关闭按钮）。

旧实现必红；修复 `.btn-hit` 不覆盖定位类后全绿。`--self-test` 注入旧实现与单点改坏
必判红（验牙），并与 `tauri-shell/verify/verify_bug1403_dialog_close_visible.cjs`
的真浏览器几何判据同源。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STYLES_REL = "tauri-shell/src/styles.css"
DIALOG_REL = "tauri-shell/src/components/ui/dialog.tsx"
DETAIL_REL = "tauri-shell/src/components/media/ItemDetailDialog.tsx"
ASSET_DIR = ROOT / "tauri-shell/dist/assets"

# 允许「排除定位类」的写法；拒绝无条件 .btn-hit { position: relative } 覆盖 absolute。
POSITIONED_EXCLUDE = re.compile(r":not\(\.(?:absolute|fixed|sticky)\)")


def read(rel: str) -> str:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def built_css() -> tuple[str, str]:
    files = sorted(
        ASSET_DIR.glob("styles-*.css"),
        key=lambda p: p.stat().st_mtime_ms if hasattr(p.stat(), "st_mtime_ms") else p.stat().st_mtime,
        reverse=True,
    )
    return (files[0].read_text(encoding="utf-8"), files[0].name) if files else ("", "")


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def btn_hit_rule(styles: str) -> str:
    for m in re.finditer(r"(?m)^\.btn-hit(?!::)[^{]*\{[^}]*\}", styles):
        if "position:" in m.group(0):
            return m.group(0)
    return ""


def evaluate(styles: str, css: str, dialog: str, detail: str) -> tuple[bool, bool, bool, bool]:
    rule = btn_hit_rule(styles)
    # C1：源码层 .btn-hit 排除绝对/固定/粘滞定位类，或不再声明 position
    sel = rule.split("{", 1)[0]
    has_position = "position:" in rule
    c1 = bool(rule) and (not has_position or bool(POSITIONED_EXCLUDE.search(sel)))
    # C2：构建 CSS 层无「无条件 .btn-hit{position:relative}」覆盖 absolute
    css_rules = re.findall(r"([^{}]*\.btn-hit[^{}]*)\{([^}]*)\}", css)
    unguarded = [s for s, body in css_rules
                 if "position:relative" in body.replace(" ", "")
                 and not POSITIONED_EXCLUDE.search(s)]
    c2 = bool(css_rules) and not unguarded
    # C3：DialogShell 关闭契约不退化 + CLOSE_BTN 保留绝对右上角锚点
    close_btn = (dialog.split("const CLOSE_BTN =", 1)[1].split("\n\n", 1)[0]
                 if "const CLOSE_BTN =" in dialog else "")
    c3 = (all(k in close_btn for k in ("absolute", "right-3", "top-3", "z-30", "btn-hit"))
          and "onClick={onClose}" in dialog
          and "data-testid={closeTestId}" in dialog
          and "addEventListener('keydown'" in dialog
          and "className={overlayClassName}" in dialog
          and "onClick=" not in dialog.split("data-dialog-overlay-closable", 1)[1].split(">", 1)[0])
    # C4：文件管理详情弹窗仍走 DialogShell 并接 onClose
    c4 = "<DialogShell" in detail and "onClose={onClose}" in detail and 'testId="item-detail-overlay"' in detail
    return c1, c2, c3, c4


def main() -> int:
    styles, dialog, detail = read(STYLES_REL), read(DIALOG_REL), read(DETAIL_REL)
    css, name = built_css()
    c1, c2, c3, c4 = evaluate(styles, css, dialog, detail)
    ok = True
    ok &= check("C1 源码 .btn-hit 不覆盖 absolute/fixed/sticky 定位", c1, btn_hit_rule(styles))
    ok &= check("C2 构建 CSS 无无条件 .btn-hit{position:relative}", c2, f"css={name}")
    ok &= check("C3 DialogShell 关闭按钮右上角锚点与三条关闭路径保留", c3)
    ok &= check("C4 文件管理详情弹窗仍走 DialogShell 并接 onClose", c4)
    print(f"\nBUG-1403: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def self_test() -> int:
    styles, dialog, detail = read(STYLES_REL), read(DIALOG_REL), read(DETAIL_REL)
    css, _ = built_css()
    ok = True
    # 旧实现夹具：无条件 .btn-hit{position:relative} 且构建 CSS 在 .absolute 之后
    old_rule = ".btn-hit {\n  position: relative;\n}"
    old_css = ".absolute{position:absolute}.btn-hit{position:relative}"
    o1, o2, _, _ = evaluate(old_rule, old_css, dialog, detail)
    ok &= check("T1 旧实现（.btn-hit 覆盖 absolute）必红", not o1 and not o2)
    n1, n2, n3, n4 = evaluate(styles, css, dialog, detail)
    ok &= check("T2 新实现全绿", n1 and n2 and n3 and n4)
    m1, m2, _, _ = evaluate(old_rule, css, dialog, detail)
    ok &= check("T3 源码回退无条件 .btn-hit 必红", not m1)
    _, m4, _, _ = evaluate(styles, old_css, dialog, detail)
    ok &= check("T4 构建 CSS 回归无条件 .btn-hit 必红", not m4)
    _, _, m5, _ = evaluate(styles, css,
                           dialog.replace("absolute right-3 top-3 z-30", "right-3 top-3 z-30"), detail)
    ok &= check("T5 关闭按钮去掉 absolute 必红", not m5)
    _, _, m6, _ = evaluate(styles, css, dialog.replace("onClick={onClose}", "onClick={undefined}"), detail)
    ok &= check("T6 关闭按钮去掉 onClick 必红", not m6)
    _, _, _, m7 = evaluate(styles, css, dialog, detail.replace("onClose={onClose}", "onClose={() => {}}"))
    ok &= check("T7 详情弹窗断开 onClose 必红", not m7)
    print(f"\nBUG-1403 --self-test: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv else main())
