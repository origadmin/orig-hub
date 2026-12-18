#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1387 静态判据：TG 工作台三处布局回归。

G1 订阅分组节头分隔线上下各留 4px（filter 段 pb-1 / channel 段 pt-1），M40 的
   xs/h-7 收藏按钮与 h-8 节头口径不变。
G2 筛选工作台三条行统一 h-10；剧集条内层 overflow-y-hidden，消除上下箭头；
   三行共用 tg-workbench-row 作用域，伪命中区 inset 收到 -8px 以装进 40px 行。
G3 两枚可变按钮从 context-bar-header 移到 tg-actions-row；门禁基线不再豁免。
G4 历史计数封顶函数存在且被按钮调用（边界值由 CJS 真跑）。

用法：
  python scripts/verify_bug1387_tg_workbench_layout.py
  python scripts/verify_bug1387_tg_workbench_layout.py --self-test
  python scripts/verify_bug1387_tg_workbench_layout.py --teeth
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PANEL = ROOT / "tauri-shell/src/components/TgPanel.tsx"
FILTER = ROOT / "tauri-shell/src/components/TgFilterPanel.tsx"
STYLE = ROOT / "tauri-shell/src/styles.css"
CTX = ROOT / "tauri-shell/src/shell/ContextBar.tsx"
ACTIONS = ROOT / "tauri-shell/src/components/TgDomainActions.tsx"
COUNT = ROOT / "tauri-shell/src/domains/tg/historyCount.ts"
GATE = ROOT / "scripts/check_toolbar_content.py"

PASS: list[str] = []
FAIL: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    (PASS if cond else FAIL).append(name)
    print(f"{'PASS' if cond else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))


def tag_class(src: str, marker: str) -> str:
    i = src.find(marker)
    if i < 0:
        return ""
    a = max(src.rfind("<section", 0, i), src.rfind("<div", 0, i), src.rfind("<header", 0, i))
    if a < 0:
        return ""
    b = src.find(">", i)
    return src[a:b + 1] if b > a else ""


def spacing_ok(panel: str) -> bool:
    filter_cls = tag_class(panel, 'id="tg-section-filter"')
    channel_cls = tag_class(panel, 'id="tg-section-channels"')
    header_cls = tag_class(panel, 'className="flex h-8 items-center gap-1.5 px-3"')
    return (
        'border-b' in filter_cls and 'pb-1' in filter_cls
        and 'pt-1' in channel_cls
        and 'flex h-8 items-center gap-1.5 px-3' in header_cls
        and 'py-1.5' not in header_cls
    )


def rows_ok(src: str) -> bool:
    header = tag_class(src, 'data-testid="tg-filter-panel"')
    # TgFilterPanel 根容器不是 header；header 由下一句单独取。
    i = src.find('<header className="tg-workbench-row')
    header = src[i:src.find('>', i) + 1] if i >= 0 else ''
    episode_outer = tag_class(src, 'data-testid="tg-filter-episode-bar"')
    inner = ''
    j = src.find('data-testid="tg-filter-episode-bar"')
    if j >= 0:
        k = src.find('<div', j)
        inner = src[k:src.find('>', k) + 1] if k >= 0 else ''
    tools = tag_class(src, 'data-testid="tg-filter-list-tools"')
    return (
        'tg-workbench-row' in header and 'h-10' in header and 'py-2.5' not in header
        and 'tg-workbench-row' in episode_outer and 'h-10' in episode_outer
        and 'overflow-y-hidden' in inner and 'overflow-x-auto' in inner
        and 'tg-workbench-row' in tools and 'h-10' in tools and 'py-1' not in tools
    )


def hit_area_ok(css: str) -> bool:
    return (
        '.tg-workbench-row .tg-compact-hit::after' in css
        and 'inset: -8px -3px' in css
    )


def actions_ok(ctx: str, actions: str, panel: str, gate: str) -> bool:
    moved = (
        'data-testid="tg-monitor-menu"' not in ctx
        and 'data-testid="tg-history-menu"' not in ctx
        and 'TgMonitorMenuButton' not in ctx and 'TgHistoryMenuButton' not in ctx
    )
    landed = (
        'data-testid="tg-actions-row"' in actions
        and 'data-testid="tg-monitor-menu"' in actions
        and 'data-testid="tg-history-menu"' in actions
        and '<TgDomainActions />' in panel
        and 'TgDomainActions' in panel
    )
    m = re.search(r'BASELINE_VIOLATIONS\s*=\s*\{([^}]*)\}', gate, re.S)
    baseline_clean = bool(m) and not any(
        tid in m.group(1) for tid in ('tg-monitor-menu', 'tg-history-menu', 'tg-history-count')
    )
    return moved and landed and baseline_clean


def count_shape_ok(count: str, actions: str) -> bool:
    return (
        'formatTgHistoryCount' in count
        and 'TG_HISTORY_COUNT_CAP' in count
        and 'formatTgHistoryCount' in actions
        and 'data-exact={doneCount}' in actions
    )


def self_test() -> int:
    good_panel = (
        '<section id="tg-section-filter" className="flex min-h-0 flex-1 flex-col border-b pb-1">'
        '<section id="tg-section-channels" className="shrink-0 pt-1">'
        '<div className="flex h-8 items-center gap-1.5 px-3">'
    )
    check('SELF-1 节头留白合法形态通过', spacing_ok(good_panel))
    check('SELF-2 去掉 pb-1 必红', not spacing_ok(good_panel.replace(' pb-1', '')))
    check('SELF-3 去掉 pt-1 必红', not spacing_ok(good_panel.replace(' pt-1', '')))
    good_rows = (
        '<header className="tg-workbench-row h-10 items-center" data-testid="tg-filter-panel">'
        '<div className="tg-workbench-row h-10" data-testid="tg-filter-episode-bar">'
        '<div className="overflow-x-auto overflow-y-hidden">'
        '<div className="tg-workbench-row h-10" data-testid="tg-filter-list-tools">'
    )
    check('SELF-4 三行 h-10 合法形态通过', rows_ok(good_rows))
    check('SELF-5 恢复旧 header py-2.5 必红',
          not rows_ok(good_rows.replace('h-10 items-center', 'py-2.5 items-center')))
    check('SELF-6 恢复纵向滚动必红',
          not rows_ok(good_rows.replace('overflow-y-hidden', 'overflow-y-auto')))
    good_css = '.tg-workbench-row .tg-compact-hit::after { inset: -8px -3px; }'
    check('SELF-7 作用域命中区通过', hit_area_ok(good_css))
    check('SELF-8 命中区恢复 -10px 必红', not hit_area_ok(good_css.replace('-8px', '-10px')))
    good_ctx = '<header>page-title</header>'
    good_actions = '<div data-testid="tg-actions-row"><button data-testid="tg-monitor-menu"/><button data-testid="tg-history-menu" data-exact={doneCount}/></div>'
    check('SELF-9 按钮下沉合法形态通过',
          actions_ok(good_ctx, good_actions, '<TgDomainActions />',
                     'BASELINE_VIOLATIONS = {"page-primary-action"}'))
    check('SELF-10 按钮留在工具栏必红',
          not actions_ok(good_ctx.replace('</header>', '<button data-testid="tg-monitor-menu"/></header>'),
                         good_actions, '<TgDomainActions />', 'BASELINE_VIOLATIONS = {"page-primary-action"}'))
    check('SELF-11 计数函数形态通过',
          count_shape_ok('export function formatTgHistoryCount(v:number){const TG_HISTORY_COUNT_CAP=999}',
                         'formatTgHistoryCount(doneCount) data-exact={doneCount}'))
    check('SELF-12 去掉封顶函数必红',
          not count_shape_ok('export function count(v:number){return v}', good_actions))
    return 1 if FAIL else 0


def teeth(panel: str, filt: str, css: str, ctx: str, actions_src: str, count: str) -> int:
    mutant = lambda name, broken: check('牙齿 ' + name, broken)
    mutant('G1 去掉分隔线上留白', not spacing_ok(panel.replace(' border-b border-border-subtle/60 pb-1', ' border-b border-border-subtle/60')))
    mutant('G1 去掉分隔线下留白',
           not spacing_ok(panel.replace('className="shrink-0 pt-1"', 'className="shrink-0"')))
    mutant('G2 第一批行高回退',
           not rows_ok(filt.replace('tg-workbench-row flex h-10 shrink-0 items-center gap-2 border-b',
                                    'flex shrink-0 items-center gap-2 border-b', 1)))
    mutant('G2 剧集条恢复纵向滚动',
           not rows_ok(filt.replace('overflow-x-auto overflow-y-hidden', 'overflow-x-auto overflow-y-auto')))
    mutant('G3 命中区回退 -10px', not hit_area_ok(css.replace('inset: -8px -3px', 'inset: -10px -3px')))
    mutant('G3 监控按钮搬回工具栏',
           not actions_ok(ctx.replace('      </div>', '        <TgMonitorMenuButton />\n      </div>', 1),
                          actions_src, '<TgDomainActions />', GATE.read_text(encoding='utf-8')))
    mutant('G4 去掉计数封顶', not count_shape_ok(count.replace('formatTgHistoryCount', 'rawCount'), actions_src))
    return 1 if FAIL else 0


def live() -> int:
    panel = PANEL.read_text(encoding='utf-8', errors='replace')
    filt = FILTER.read_text(encoding='utf-8', errors='replace')
    css = STYLE.read_text(encoding='utf-8', errors='replace')
    ctx = CTX.read_text(encoding='utf-8', errors='replace')
    actions_src = ACTIONS.read_text(encoding='utf-8', errors='replace') if ACTIONS.exists() else ''
    count = COUNT.read_text(encoding='utf-8', errors='replace') if COUNT.exists() else ''
    gate = GATE.read_text(encoding='utf-8', errors='replace')
    check('G1 订阅节头分隔线上下留白（M40 尺寸不变）', spacing_ok(panel))
    check('G2 筛选工作台三行统一 h-10 且无纵向滚动条', rows_ok(filt))
    check('G2 作用域伪命中区适配 40px 行', hit_area_ok(css))
    check('G3 监控/历史按钮移入次级工具栏', actions_ok(ctx, actions_src, panel, gate))
    check('G4 历史计数封顶函数与徽标接线', count_shape_ok(count, actions_src))
    return 1 if FAIL else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--self-test', action='store_true')
    ap.add_argument('--teeth', action='store_true')
    args = ap.parse_args()
    if args.self_test:
        rc = self_test()
    elif args.teeth:
        panel = PANEL.read_text(encoding='utf-8', errors='replace')
        filt = FILTER.read_text(encoding='utf-8', errors='replace')
        css = STYLE.read_text(encoding='utf-8', errors='replace')
        ctx = CTX.read_text(encoding='utf-8', errors='replace')
        actions_src = ACTIONS.read_text(encoding='utf-8', errors='replace') if ACTIONS.exists() else ''
        count = COUNT.read_text(encoding='utf-8', errors='replace') if COUNT.exists() else ''
        rc = teeth(panel, filt, css, ctx, actions_src, count)
    else:
        rc = live()
    print(f"\nRESULT pass={len(PASS)} fail={len(FAIL)}")
    return rc


if __name__ == '__main__':
    sys.exit(main())
