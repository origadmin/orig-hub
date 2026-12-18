#!/usr/bin/env python3
"""工具栏内容分级门禁（docs/standards/toolbar-content-standard.md G2）。

判据（静态可核）：
  T1 标题栏（context-bar-header）子树内不得出现功能/可变按钮 testid；
  T2 有功能按钮的页面必须有次级工具栏（*-actions-row）容器；
  T3 同一文件 data-testid="page-title" 不得出现 2 次（跨文件由 T6 管）；
  T4 可变标记（aria-expanded / 动态计数徽标 / data-mode）不得出现在标题栏子树；
  T5 插件 ui/*.json 若有 actions 且无 toolbar 分层声明 → 报存量（warn，V5）；
  T6 标题落位（BUG-1135）：ContextBar 必须无条件渲染 page-title，插件视图不得豁免；
     内容区不得渲染 plugin-page-title；禁止向 PageTemplate 传 title=。

存量豁免：ui-entry-baseline.txt 里的 testid 为历史豁免，新增的才判红。
  BUG-1135 起「插件模板页标题另计」不再是豁免 —— 那是把违规写进门禁的根因。
反向证伪：--self-test 用六个变异夹具验证 T1/T2/T3/T4/T6 各自能杀红。

用法：
  python scripts/check_toolbar_content.py
  python scripts/check_toolbar_content.py --self-test
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "tauri-shell", "src")
PLUGINS = os.path.join(ROOT, "..")
BASELINE = os.path.join(ROOT, "docs", "standards", "ui-entry-baseline.txt")

# 功能/可变按钮 testid 清单（在标题栏出现即违规）。来自 toolbar-content-standard.md §4。
FUNCTION_OR_VARIABLE = {
    "tg-monitor-menu", "tg-history-menu", "tg-history-count",
    "series-multi-play", "transcode-pick-source", "transcode-clear-finished",
    "transcode-concurrency", "transcode-settings-open",
    "media-import", "media-new-series", "media-export", "media-tag-manage",
    "media-dedupe", "page-primary-action",
}
# 存量豁免（历史裁定固化在标题栏的，清单见标准 §4；待用户拍板后逐项删除）。
# BUG-1387：tg-monitor-menu / tg-history-menu / tg-history-count 已下沉到
# TgDomainActions（tg-actions-row），不再是工具栏存量豁免。
BASELINE_VIOLATIONS = {
    "page-primary-action",
}

TESTID_RE = re.compile(r'data-testid=["\']([^"\']+)["\']')
HEADER_RE = re.compile(r'data-testid=["\']context-bar-header["\']')
ACTIONS_ROW_RE = re.compile(r'data-testid=["\']([^"\']*actions-row)["\']')
VARIABLE_MARK_RE = re.compile(r'aria-expanded|data-mode=|history-count')


def read(path: str) -> str:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return ""


def scan_sources(root: str = SRC) -> list[tuple[str, str]]:
    out = []
    for dirpath, _dirs, files in os.walk(root):
        for fn in files:
            if fn.endswith((".tsx", ".ts")):
                p = os.path.join(dirpath, fn)
                out.append((os.path.relpath(p, root), read(p)))
    return out


def extract_header_block(text: str) -> str:
    """从 context-bar-header 起截到该 <header> 的闭合标签（朴素括号配平）。"""
    m = HEADER_RE.search(text)
    if not m:
        return ""
    start = text.rfind("<header", 0, m.start())
    if start < 0:
        start = m.start()
    depth = 0
    i = start
    while i < len(text):
        if text.startswith("<header", i):
            depth += 1
            i += 7
        elif text.startswith("</header>", i):
            depth -= 1
            i += 9
            if depth == 0:
                return text[start:i]
        else:
            i += 1
    return text[start:]


def header_violations(block: str) -> set[str]:
    """标题栏块里出现的功能/可变按钮 testid（已排除存量豁免）。"""
    return {
        t for t in TESTID_RE.findall(block)
        if t in FUNCTION_OR_VARIABLE and t not in BASELINE_VIOLATIONS
    }


def count_page_titles(text: str) -> int:
    """同文件内 page-title 字面量数（跨文件同屏落位由 T6 管，不再另计豁免）。"""
    return sum(1 for t in TESTID_RE.findall(text) if t == "page-title")


def strip_comments(text: str) -> str:
    """去掉 // 与 /* */ 注释，避免注释里提到的 testid 字面量误伤静态判据。"""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"//[^\n]*", "", text)
    return text


# T6 的三条子判据（BUG-1135）。每条单独成函数，便于 self-test 定向证伪。
PLUGIN_TITLE_EXEMPT_RE = re.compile(r"isPluginView\s*\([^)]*\)\s*\?\s*null\s*:")
PAGE_TEMPLATE_TITLE_RE = re.compile(r"<PageTemplate\b(?:(?!>).)*?\btitle\s*=", re.S)


def t6_violations(sources: list[tuple[str, str]]) -> list[str]:
    """标题落位判据：工具栏必须有唯一 page-title，内容区不得再有标题。

    - 源码先 strip_comments，注释里写的 testid / 作废判据不算违规；
    - ContextBar 必须出现 page-title 渲染，且不得再用 isPluginView ? null 把插件视图排除；
    - 任何内容区组件不得渲染 plugin-page-title；
    - 任何调用点不得给 PageTemplate 传 title=（那会在内容区再造一个 page-title）。
    """
    out: list[str] = []
    # Windows 下 os.path.relpath 产出反斜杠；统一成正斜杠，夹具与真实扫描才能对齐。
    clean = {rel.replace("\\", "/"): strip_comments(txt) for rel, txt in sources}
    cb = clean.get("shell/ContextBar.tsx", "")
    if not TESTID_RE.search(cb) or not any(t == "page-title" for t in TESTID_RE.findall(cb)):
        out.append("T6a ContextBar.tsx 未渲染 page-title（标题位缺失）")
    if PLUGIN_TITLE_EXEMPT_RE.search(cb):
        out.append("T6b ContextBar.tsx 仍用 isPluginView ? null 豁免插件标题")
    for rel, txt in clean.items():
        if any(t == "plugin-page-title" for t in TESTID_RE.findall(txt)):
            out.append(f"T6c {rel} 内容区渲染 plugin-page-title")
        if PAGE_TEMPLATE_TITLE_RE.search(txt):
            out.append(f"T6d {rel} 向 PageTemplate 传 title=（内容区第二标题）")
    return out


def check(root: str = ROOT) -> tuple[list[str], list[str]]:
    fails: list[str] = []
    warns: list[str] = []
    files = scan_sources(os.path.join(root, "tauri-shell", "src"))

    header_hits: set[str] = set()
    for rel, text in files:
        block = extract_header_block(text)
        if block:
            for tid in header_violations(block):
                header_hits.add(f"{rel}: {tid}")
            if VARIABLE_MARK_RE.search(block) and header_violations(block):
                fails.append(
                    f"T4 标题栏出现可变标记且含新增按钮 {rel}: {sorted(header_violations(block))}"
                )
        # T3：同一文件两个 page-title 字面量（跨文件同屏落位交 T6，不再有插件页豁免）
        if count_page_titles(text) > 1:
            fails.append(f"T3 {rel} 同文件 page-title 出现 {count_page_titles(text)} 次")

    # T6（BUG-1135）：标题唯一落位工具栏；插件页无豁免。
    fails.extend(t6_violations(files))

    if header_hits:
        fails.append("T1 标题栏出现功能/可变按钮：" + "; ".join(sorted(header_hits)))

    # T2：有 transcode-actions-row 之外的功能按钮页也要有 actions-row（抽样核 transcode）
    tx = [t for r, t in files if "TranscodePanel" in r]
    if tx and not ACTIONS_ROW_RE.search(tx[0]):
        fails.append("T2 transcode 页缺少次级工具栏（*-actions-row）")

    # T5：插件 ui/*.json actions 无 toolbar 声明 → warn（V5 存量）
    for pdir in ("orig-hub-stream-ingest", "orig-hub-tg-ref"):
        for fn in ("list.json", "config.json"):
            p = os.path.join(root, "..", pdir, "ui", fn)
            data = read(p)
            if '"actions"' in data and '"toolbar"' not in data:
                warns.append(f"V5 {pdir}/ui/{fn} 有 actions 无工具栏分层（存量待拍板）")

    return fails, warns


def self_test() -> int:
    """四个变异夹具：每个都必须被对应判据杀红，否则门禁自身失效。"""
    ok = True

    # 变异 1：把一个【非豁免】功能按钮挪进标题栏 → T1 必须判红
    f1 = '<header data-testid="context-bar-header"><Button data-testid="transcode-pick-source"/></header>'
    got1 = bool(header_violations(extract_header_block(f1)))
    print(f"{'PASS' if got1 else 'FAIL'}  self-test T1 功能按钮进标题栏判红")
    ok &= got1

    # 变异 2：删掉动作行 → T2 必须判红
    got2 = not ACTIONS_ROW_RE.search('<div data-testid="transcode-panel"></div>')
    print(f"{'PASS' if got2 else 'FAIL'}  self-test T2 缺次级工具栏判红")
    ok &= got2

    # 变异 3：同屏两个 page-title → T3 必须判红
    f3 = '<div data-testid="page-title">a</div><div data-testid="page-title">b</div>'
    got3 = count_page_titles(f3) > 1
    print(f"{'PASS' if got3 else 'FAIL'}  self-test T3 双 page-title 判红")
    ok &= got3

    # 变异 4：标题栏内可变按钮带 aria-expanded → T4 必须判红
    f4 = '<header data-testid="context-bar-header"><Button data-testid="transcode-settings-open" aria-expanded="true"/></header>'
    block4 = extract_header_block(f4)
    got4 = bool(VARIABLE_MARK_RE.search(block4) and header_violations(block4))
    print(f"{'PASS' if got4 else 'FAIL'}  self-test T4 可变标记进标题栏判红")
    ok &= got4

    # 变异 5a-d（BUG-1135）：标题落位四条子判据各自必须能杀红
    cases = [
        (
            "T6a 工具栏无 page-title 判红", "T6a",
            [("shell/ContextBar.tsx", "export const ViewTitle = () => <span>{title}</span>")],
        ),
        (
            "T6b 插件视图标题豁免判红", "T6b",
            [("shell/ContextBar.tsx",
              "const v = isPluginView(view) ? null : <span data-testid=\"page-title\">x</span>")],
        ),
        (
            "T6c 内容区 plugin-page-title 判红", "T6c",
            [("shell/TemplateRenderer.tsx", "<h2 data-testid=\"plugin-page-title\">x</h2>")],
        ),
        (
            "T6d PageTemplate title= 判红", "T6d",
            [("shell/PluginPage.tsx", "<PageTemplate testId=\"plugin-page\" title={pageTitle}>x</PageTemplate>")],
        ),
    ]
    for name, code, fixture in cases:
        got = any(code in v for v in t6_violations(fixture))
        print(f"{'PASS' if got else 'FAIL'}  self-test {name}")
        ok &= got

    # 阴性对照 1：合规标题栏（仅标题 + 输入框 + 固定按钮）必须放行
    clean = '<header data-testid="context-bar-header"><span data-testid="page-title">x</span><input data-testid="page-filter"><Button data-testid="global-refresh"/></header>'
    got_clean = bool(header_violations(extract_header_block(clean)))
    print(f"{'PASS' if not got_clean else 'FAIL'}  self-test 阴性对照 合规标题栏放行")
    ok &= not got_clean

    # 阴性对照 2：合规标题落位（工具栏唯一 page-title + PageTemplate 无 title）必须放行
    clean6 = [
        ("shell/ContextBar.tsx", '<span data-testid="page-title">{viewTitle}</span>'),
        ("shell/PluginPage.tsx", '<PageTemplate testId="plugin-page">{children}</PageTemplate>'),
    ]
    got_clean6 = t6_violations(clean6)
    print(f"{'PASS' if not got_clean6 else 'FAIL'}  self-test T6 阴性对照 合规标题落位放行")
    ok &= not got_clean6
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    fails, warns = check()
    for w in warns:
        print(f"WARN  {w}")
    for f in fails:
        print(f"FAIL  {f}")
    if fails:
        print(f"check_toolbar_content: FAIL ({len(fails)} fails / {len(warns)} warns)")
        return 1
    print(f"check_toolbar_content: OK (0 fails / {len(warns)} warns)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
