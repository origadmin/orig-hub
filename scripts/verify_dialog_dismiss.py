#!/usr/bin/env python3
"""浮层关闭契约门禁：**禁止点击框外关闭**（2026-11-02，BUG-666）。

为什么需要它
------------
用户原话：「缓存入库 点击框外被意外关闭,这个是回退错误. 标准强调禁止任何弹窗
点击框外关闭. 这是强制性的. 当前依然大量存在这种违反BUG」。

「大量存在」是实测事实：`fixed inset-0` 遮罩里 21 处把 onClick 绑成关闭，
其中 19 处连 Esc 都没有。逐处手改一轮之后没有任何东西阻止下一次新增弹窗再写一遍
`onClick={onClose}` —— 这个脚本就是那道闸门（`docs/standards/dialog.md` D1/D6）。

判据
----
1. **D1（ERROR）**：`fixed inset-0` 遮罩容器上不得存在触发关闭的 `onClick`。
   允许 `onMouseDown`/`onClick` 里出现 `stopPropagation`（那是阻挡，不是关闭）。
2. **D2（WARN）**：同一个 .tsx 里若出现遮罩弹窗却没有 `Escape` 处理，提示补 Esc。
3. **D3（WARN）**：遮罩弹窗里既没有「取消」类文案也没有 `aria-label="关闭"` 的
   ✕，提示补可见关闭控件。

为什么不查「DOM 里点了会不会关」：那要起 WebView2 + 真点，成本高且沙箱跑不起来
（见 memory：agent 沙箱内 msedgewebview2 子进程为 0）。静态判据能覆盖 100% 的
写法层回归，这正是本项目返工的来源。

用法
----
    python scripts/verify_dialog_dismiss.py              # 扫 tauri-shell/src
    python scripts/verify_dialog_dismiss.py --quiet      # 只打汇总
    python scripts/verify_dialog_dismiss.py --self-test  # 自检正则（不扫仓）

退出码：0 = 全绿；1 = 有 ERROR / 自检失败。WARN 不影响退出码。
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "tauri-shell" / "src"

BACKDROP_RE = re.compile(r"fixed\s+inset-0")
# 遮罩容器自身（或紧随其后 3 行内）出现 onClick=…
ONCLICK_RE = re.compile(r"onClick=\{([^}]*)\}")
STOP_ONLY_RE = re.compile(r"stopPropagation")
ESC_RE = re.compile(r"""key\s*===\s*['"]Escape['"]""")
CANCEL_RE = re.compile(r"取消|Cancel|cancel|关闭|Close|✕|aria-label=[\"']关闭")


def _is_comment(line: str) -> bool:
    s = line.lstrip()
    return s.startswith("*") or s.startswith("//")


def scan_file(path: Path) -> tuple[list[tuple[int, str]], list[str]]:
    """返回 (errors, warns)。errors 元素 = (行号, 该行 onClick 内容)。"""
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.split("\n")
    errors: list[tuple[int, str]] = []
    warns: list[str] = []
    has_backdrop = False

    for i, line in enumerate(lines):
        if _is_comment(line):
            continue  # 跳过注释行：JSDoc / //（避免 dialog.tsx 注释里的示例代码误判）
        if not BACKDROP_RE.search(line):
            continue
        has_backdrop = True
        # 遮罩容器的属性可能跨行：看本行 + 后面 3 行（同样跳过注释行）
        window_lines = [l for l in lines[i : i + 4] if not _is_comment(l)]
        window = "\n".join(window_lines)
        for m in ONCLICK_RE.finditer(window):
            body = m.group(1)
            if STOP_ONLY_RE.search(body):
                continue
            errors.append((i + 1, body.strip()))

    # 使用共享 DialogShell 的浮层：Esc 与 ✕ 由原语保证（dialog.tsx），
    # 不再对本文件里透传的 overlayClassName="fixed inset-0 …" 误报（BUG-1389）。
    uses_shell = "DialogShell" in text
    if has_backdrop and not uses_shell:
        if not ESC_RE.search(text):
            warns.append("遮罩弹窗缺少 Escape 关闭（dialog.md D2）")
        if not CANCEL_RE.search(text):
            warns.append("遮罩弹窗没有可见关闭控件（取消/✕）（dialog.md D3）")
    return errors, warns


def self_test() -> int:
    bad = '<div className="fixed inset-0 z-50" onClick={onClose}>'
    good = '<div className="fixed inset-0 z-50" onClick={(e) => e.stopPropagation()}>'
    ok = True
    if not (BACKDROP_RE.search(bad) and ONCLICK_RE.search(bad)):
        print("self-test FAIL: 反例未命中")
        ok = False
    m = ONCLICK_RE.search(good)
    if not (BACKDROP_RE.search(good) and m and STOP_ONLY_RE.search(m.group(1))):
        print("self-test FAIL: 正例被误判")
        ok = False
    print("self-test", "OK" if ok else "FAIL")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    if not SRC.is_dir():
        print(f"FAIL: 找不到 {SRC}")
        return 1

    total_err = 0
    total_warn = 0
    for path in sorted(SRC.rglob("*.tsx")):
        errors, warns = scan_file(path)
        rel = path.relative_to(ROOT)
        for line_no, body in errors:
            total_err += 1
            print(f"ERROR {rel}:{line_no}: 遮罩上绑了关闭 onClick（{body}）—— dialog.md D1")
        if warns and not args.quiet:
            for w in warns:
                total_warn += 1
                print(f"warn  {rel}: {w}")

    print(f"\nverify_dialog_dismiss: {'FAIL' if total_err else 'PASS'} - "
          f"{total_err} 项违反（warn {total_warn} 项）")
    return 1 if total_err else 0


if __name__ == "__main__":
    sys.exit(main())
