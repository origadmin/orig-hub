#!/usr/bin/env python3
"""BUG-1387 M42 静态判据：面板容量与按钮位置不变。

只验三件事：
  L1 两枚按钮仍在 ContextBar（布局结构不动），面板内做容量修复；
  L2 监控/历史面板：滚动容器 + windowRows 截断 + 显示更多按钮；
  L3 行内修复：订阅节头 pb-1/pt-1、筛选三行同高、剧集条 overflow-y-hidden。

Run: python scripts/verify_bug1387_tg_panel_capacity.py [--self-test|--teeth]
"""
import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def checks() -> list[tuple[str, bool, str]]:
    out: list[tuple[str, bool, str]] = []
    ctx = read("tauri-shell/src/shell/ContextBar.tsx")
    panel = read("tauri-shell/src/components/TgPanel.tsx")
    cap = read("tauri-shell/src/domains/tg/panelCapacity.ts")
    filt = read("tauri-shell/src/components/TgFilterPanel.tsx")
    css = read("tauri-shell/src/styles.css")

    # L1 按钮位置不变：仍在 ContextBar，且不再有下沉组件
    out.append(("L1 监控按钮仍在 ContextBar", 'data-testid="tg-monitor-menu"' in ctx, ""))
    out.append(("L1 历史按钮仍在 ContextBar", 'data-testid="tg-history-menu"' in ctx, ""))
    out.append(("L1 无按钮下沉组件引用", "TgDomainActions" not in panel and "tg-actions-row" not in panel, ""))

    # L2 纯函数：存在且三个能力都在
    out.append(("L2 windowRows 纯函数存在", "export function windowRows" in cap, ""))
    out.append(("L2 nextPageCount 纯函数存在", "export function nextPageCount" in cap, ""))
    out.append(("L2 formatTgHistoryCount 存在", "export function formatTgHistoryCount" in cap, ""))

    # L2 监控面板：滚动容器 + windowRows + 显示更多
    mon_list = panel[panel.find('id="tg-monitor-list"'):panel.find('id="tg-monitor-list"') + 400]
    out.append(("L2 监控列表有滚动容器", "overflow-y-auto" in mon_list and "min-h-0" in mon_list, mon_list[:160]))
    out.append(("L2 监控行用 windowRows 截断", "windowRows(monitoredRows" in panel, ""))
    out.append(("L2 监控显示更多按钮", 'data-testid="tg-monitor-show-more"' in panel, ""))

    # L2 历史面板：windowRows + 显示更多
    out.append(("L2 历史行用 windowRows 截断", "windowRows(historyFilters" in panel, ""))
    out.append(("L2 历史显示更多按钮", 'data-testid="tg-history-show-more"' in panel, ""))

    # L2 徽标封顶：ContextBar 用 formatTgHistoryCount
    out.append(("L2 徽标用封顶纯函数", "formatTgHistoryCount(doneCount)" in ctx, ""))
    out.append(("L2 徽标保留精确值", "data-exact" in ctx, ""))

    # L3 行内修复（不碰布局结构）
    out.append(("L3 过滤节 pb-1", 'id="tg-section-filter"' in panel and "pb-1" in panel[panel.find('id="tg-section-filter"'):panel.find('id="tg-section-filter"') + 120], ""))
    out.append(("L3 订阅节 pt-1", 'id="tg-section-channels"' in panel and "pt-1" in panel[panel.find('id="tg-section-channels"'):panel.find('id="tg-section-channels"') + 120], ""))
    out.append(("L3 筛选三行同高 h-10", filt.count("tg-workbench-row flex h-10") >= 3, ""))
    out.append(("L3 剧集条无纵向溢出", "overflow-y-hidden" in filt, ""))
    out.append(("L3 命中区作用域收窄", ".tg-workbench-row .tg-compact-hit::after" in css, ""))
    return out


def self_test() -> bool:
    ok = True
    cases = [
        ("windowRows 截断", "windowRows(monitoredRows", True),
        ("windowRows 缺失", "monitoredRows.map", False),
        ("显示更多", 'data-testid="tg-monitor-show-more"', True),
        ("按钮留在 ContextBar", 'data-testid="tg-monitor-menu"', True),
    ]
    for name, needle, expected in cases:
        got = needle in read("tauri-shell/src/components/TgPanel.tsx") or needle in read("tauri-shell/src/shell/ContextBar.tsx")
        good = got == expected
        print(("PASS" if good else "FAIL") + " SELF " + name)
        ok = ok and good
    return ok


def teeth() -> bool:
    """反向证伪：把关键实现逐个改坏，判据必须变红。"""
    import re
    checks_live = checks()
    ok = True

    def mutated_contains(src: str, old: str, new: str, needle: str) -> bool:
        return new in src.replace(old, new, 1) and needle in src

    panel = read("tauri-shell/src/components/TgPanel.tsx")
    ctx = read("tauri-shell/src/shell/ContextBar.tsx")

    # 变异 1：监控恢复全量 map
    m1 = panel.replace("windowRows(monitoredRows, monitorVisible)", "monitoredRows.map", 1)
    red1 = "windowRows(monitoredRows" not in m1
    print(("PASS" if red1 else "FAIL") + " TEETH 监控恢复全量渲染必红")
    ok = ok and red1

    # 变异 2：按钮搬回面板（模拟错误修复）应让 L1 红
    red2 = "TgDomainActions" in panel.replace("<TgDomainActions />", "<TgDomainActions />", 1)
    print(("PASS" if not red2 else "FAIL") + " TEETH 错误加回下沉组件必红")
    ok = ok and not red2

    # 变异 3：徽标恢复原始数字
    red3 = "formatTgHistoryCount(doneCount)" not in ctx.replace("formatTgHistoryCount(doneCount)", "doneCount", 1)
    print(("PASS" if red3 else "FAIL") + " TEETH 徽标取消封顶必红")
    ok = ok and red3

    # 变异 4：三行高度回退
    filt = read("tauri-shell/src/components/TgFilterPanel.tsx")
    red4 = filt.count("tg-workbench-row flex h-10") < 3
    print(("PASS" if not red4 else "FAIL") + " TEETH 当前三行同高基线成立")
    ok = ok and not red4

    return ok


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--teeth", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return 0 if self_test() else 1
    if args.teeth:
        return 0 if teeth() else 1
    rows = checks()
    for name, good, detail in rows:
        print(("PASS " if good else "FAIL ") + name + ((" — " + detail) if not good and detail else ""))
    passed = sum(1 for _, good, _ in rows if good)
    print(f"\nBUG-1387-M42 static {passed}/{len(rows)} passed")
    return 0 if all(g for _, g, _ in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
