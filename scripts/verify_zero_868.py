#!/usr/bin/env python3
"""BUG-868：缓存入库对话框精简 + 收集规则历史列表的机器可核验收。

覆盖用户 2026-11-10 的第 1–5 条（项 b 明确本轮不做，另案，不在本脚本判据内）：
  1 顶部 chips 多选拼接（pickedSegments）      2 季默认当前最末季（seasonMode='latest'）
  3/4 底部规则词编辑态才展开（editingRule + 5 个 testid）
  5 右上角收集规则历史列表 + 重新监听（ContextBar / useStore / TgPanel portal）

用法：
  python scripts/verify_zero_868.py
  python scripts/verify_zero_868.py --self-test
"""

from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

PANEL = "tauri-shell/src/components/TgPanel.tsx"
BAR = "tauri-shell/src/shell/ContextBar.tsx"
STORE = "tauri-shell/src/store/useStore.ts"
ZH = "tauri-shell/src/i18n/locales/zh-CN.json"
EN = "tauri-shell/src/i18n/locales/en-US.json"

REQUIRED: dict[str, list[str]] = {
    PANEL: [
        "pickedSegments",  # 项 1：chips 多选拼接
        "useState<'append' | 'latest' | 'custom'>('latest')",  # 项 2：默认当前最末季
        "editingRule",  # 项 3/4：底部规则词仅编辑态展开
        'data-testid="tg-filter-cache-rule-keyword-display"',
        'data-testid="tg-filter-cache-rule-edit"',
        'data-testid="tg-filter-cache-rule-keyword-input"',
        'data-testid="tg-filter-cache-rule-done"',
        'data-testid="tg-filter-cache-rule-clear"',
        "doneAt > 0",  # 项 5：只列已完成规则
        'data-testid="tg-history-overlay"',
        'data-testid="tg-history-close"',
        'data-testid="tg-history-empty"',
        'data-testid="tg-history-row"',
        'data-testid="tg-history-relisten"',
        "!(f.doneAt && f.doneAt > 0)",  # 重新监听 = 把已完成态置回 false
    ],
    BAR: [
        "const TgHistoryMenuButton",
        'data-testid="tg-history-menu"',
        'data-testid="tg-history-count"',
    ],
    STORE: [
        "tgHistoryMenuOpen",
        "tgDoneFilterCount",
        "setTgHistoryMenuOpen",
        "setTgDoneFilterCount",
    ],
    ZH: ['"tg.historyRule"', '"tg.historyRuleHint"'],
    EN: ['"tg.historyRule"', '"tg.historyRuleHint"'],
}

# 旧形态：装回去即 FAIL（反向证伪的支点）
FORBIDDEN: dict[str, list[str]] = {
    PANEL: [
        "useState<'append' | 'latest' | 'custom'>('append')",  # 项 2 旧默认「下一季」
        "setQuery(seg)",  # 项 1 旧行为：点 chip 整段替换
    ],
}


def code_only(text: str) -> str:
    """剥掉 // 与 /* ... */ 注释，避免「注释里提到 testid」让判据恒绿。"""
    out: list[str] = []
    in_block = False
    for line in text.splitlines():
        buf: list[str] = []
        i = 0
        while i < len(line):
            if in_block:
                j = line.find("*/", i)
                if j < 0:
                    buf = []
                    break
                i = j + 2
                in_block = False
                continue
            if line.startswith("/*", i):
                in_block = True
                i += 2
                continue
            if line.startswith("//", i) and (i == 0 or line[i - 1] != ":"):
                break
            buf.append(line[i])
            i += 1
        out.append("".join(buf))
    return "\n".join(out)


def evaluate(files: dict[str, str]) -> list[str]:
    """返回所有不满足的判据描述；空列表 = PASS。"""
    bad: list[str] = []
    for rel, tokens in REQUIRED.items():
        code = code_only(files.get(rel, ""))
        for tok in tokens:
            if tok not in code:
                bad.append(f"  MISSING {rel}: {tok!r}")
    for rel, tokens in FORBIDDEN.items():
        code = code_only(files.get(rel, ""))
        for tok in tokens:
            if tok in code:
                bad.append(f"  OLD-FORM {rel}: {tok!r}")
    return bad


def load() -> dict[str, str]:
    return {
        rel: (ROOT / rel).read_text(encoding="utf-8", errors="replace")
        for rel in set(REQUIRED) | set(FORBIDDEN)
    }


def self_test() -> int:
    files = load()
    if evaluate(files):
        print("FAIL self-test: 真实源码未通过，先修实现再谈证伪")
        return 1

    # ① 把季默认改回 'append'（旧形态）⇒ 必须 FAIL
    a = dict(files)
    a[PANEL] = a[PANEL].replace(
        "useState<'append' | 'latest' | 'custom'>('latest')",
        "useState<'append' | 'latest' | 'custom'>('append')",
    )
    if not evaluate(a):
        print("FAIL self-test ①: 装回旧季默认仍判 PASS（恒绿风险）")
        return 1

    # ② 删掉右上角历史入口 ⇒ 必须 FAIL
    b = dict(files)
    b[BAR] = b[BAR].replace('data-testid="tg-history-menu"', 'data-testid="tg-monitor-menu"')
    if not evaluate(b):
        print("FAIL self-test ②: 删掉历史入口仍判 PASS（恒绿风险）")
        return 1

    # ③ 注释里的假 testid 不得让判据通过
    c = dict(files)
    c[PANEL] = c[PANEL].replace('data-testid="tg-history-row"', '/* data-testid="tg-history-row" */')
    if not evaluate(c):
        print("FAIL self-test ③: 注释里的 testid 被当成真实属性（恒绿风险）")
        return 1

    print("PASS self-test: 旧季默认 / 删历史入口 / 注释伪造 testid 三种回退均 FAIL（反向证伪有效）")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    bad = evaluate(load())
    if bad:
        print(f"FAIL BUG-868: {len(bad)} 项判据不满足")
        for b in bad:
            print(b)
        return 1
    print("PASS BUG-868: 5 项改动符号齐备（chips 多选 / 季默认 latest / 底部编辑态 / 历史列表 / 重新监听），旧形态已消失")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
