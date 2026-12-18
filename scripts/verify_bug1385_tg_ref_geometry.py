#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1385 P3（2026-12-18 用户看截图「排版肯定有问题」续报）：tree-stream 排版结构判据。

与 P1（元素存在性）不同，本判据专治「元素都在但视觉错乱」。四处缺陷：
  G1 顶栏搜索独占整行且被 grid 拉伸出 231px 空洞：topSearch 必须收进紧凑工具条
     （与 filter-bar 同一工具条容器，或 shrink-0 固定高度行），不得 `col-span-3` 独占。
  G2 消息行所有列 + 三个按钮塞进同一 flex-wrap 行：必须拆成「主信息行 + 元信息/动作行」
     两段结构（两行），标题独占主行，动作按钮沉到次行右对齐。
  G3 弹窗字段 label 固定 w-24（96px）导致长标签截断：label 须改为弹性/网格
     且带 min-w-0 + break-words，值区不再被 w-24 挤压错位。
  G4 三栏顶对齐、gap 一致：grid 容器不得让 topSearch 参与列宽分配。

判据锚定「修复会引入、旧实现不存在」的结构守卫串，反向变异必红。
--self-test 用 fixture 验证好/坏实现，不依赖真栈。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RENDERER = ROOT / "tauri-shell" / "src" / "shell" / "TemplateRenderer.tsx"

PASS: list[str] = []
FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    (PASS if ok else FAIL).append(name)
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}")


def live() -> None:
    src = RENDERER.read_text(encoding="utf-8", errors="replace")

    # G1 顶栏搜索收进紧凑工具条：col-span-3 独占必须消失，改为 shrink-0 工具条内嵌。
    g1 = ("col-span-3 flex shrink-0 items-center gap-2" not in src
          and 'data-testid="plugin-top-search"' in src
          and "plugin-toolbar-row" in src
          and "data-testid=\"plugin-toolbar-row\"" in src)
    check("G1 顶栏搜索收进紧凑工具条（无 col-span-3 独占）", g1,
          f"no-spacer={'col-span-3 flex shrink-0 items-center gap-2' not in src} toolbar={'plugin-toolbar-row' in src}")

    # G2 消息行两行结构：主行（标题）+ 次行（元信息/动作），各自独立 testid。
    g2 = ("plugin-stream-row-main" in src and "plugin-stream-row-meta" in src
          and "plugin-stream-row-actions" in src
          and "flex flex-wrap items-center gap-x-2 gap-y-0.5" not in src)
    check("G2 消息行拆主/次两行（标题与动作分离）", g2,
          f"main={'plugin-stream-row-main' in src} meta={'plugin-stream-row-meta' in src} actions={'plugin-stream-row-actions' in src}")

    # G3 弹窗 label 弹性：w-24 shrink-0 固定宽必须消失，改 grid 两列 + min-w-0。
    g3 = ("w-24 shrink-0" not in src
          and "plugin-ingest-field-label" in src
          and "min-w-0 break-words" in src)
    check("G3 弹窗 label 弹性（无 w-24 截断）", g3,
          f"no-w24={'w-24 shrink-0' not in src} label={'plugin-ingest-field-label' in src}")

    # G4 三栏顶对齐：grid 只含三栏，工具条在外层；grid 首个子节点是 tree-pane。
    g4 = ("data-testid=\"plugin-tree-pane\"" in src
          and "grid min-h-0 flex-1 grid-cols-[minmax(11rem,18%)_minmax(0,1fr)_minmax(13rem,26%)] gap-3" not in src
          and "grid min-h-0 flex-1 grid-cols-[minmax(12rem,20%)_minmax(0,1fr)_minmax(14rem,24%)]" in src)
    check("G4 三栏容器独立且顶对齐", g4)

    # G5 topSearch 必须渲染在 stream-pane 内（内容栏头部下），不再全宽独占整行。
    g5 = ('data-testid="plugin-top-search"' in src
          and 'border-b border-border-subtle px-2 py-1.5" data-testid="plugin-top-search"' in src)
    check("G5 全局搜索收进内容栏（非全宽独占）", g5)


def self_test() -> None:
    old = ("col-span-3 flex shrink-0 items-center gap-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 "
           "w-24 shrink-0 grid min-h-0 flex-1 grid-cols-[minmax(11rem,18%)_minmax(0,1fr)_minmax(13rem,26%)] gap-3")
    new = ("plugin-toolbar-row plugin-stream-row-main plugin-stream-row-meta plugin-stream-row-actions "
           "plugin-ingest-field-label min-w-0 break-words "
           'border-b border-border-subtle px-2 py-1.5" data-testid="plugin-top-search" '
           "grid min-h-0 flex-1 grid-cols-[minmax(12rem,20%)_minmax(0,1fr)_minmax(14rem,24%)]")

    def g1(s: str) -> bool:
        return "col-span-3 flex shrink-0 items-center gap-2" not in s and "plugin-toolbar-row" in s
    def g2(s: str) -> bool:
        return all(x in s for x in ("plugin-stream-row-main", "plugin-stream-row-meta", "plugin-stream-row-actions")) and "flex flex-wrap items-center gap-x-2 gap-y-0.5" not in s
    def g3(s: str) -> bool:
        return "w-24 shrink-0" not in s and "plugin-ingest-field-label" in s and "min-w-0 break-words" in s
    def g4(s: str) -> bool:
        return "grid min-h-0 flex-1 grid-cols-[minmax(11rem,18%)_minmax(0,1fr)_minmax(13rem,26%)] gap-3" not in s

    def g5(s: str) -> bool:
        return 'border-b border-border-subtle px-2 py-1.5" data-testid="plugin-top-search"' in s

    check("T1 fixture 新实现五判据全过", g1(new) and g2(new) and g3(new) and g4(new) and g5(new))
    check("T2 fixture 旧实现五判据全红", not g1(old) and not g2(old) and not g3(old) and not g4(old) and not g5(old))
    check("T3 fixture 任一缺失即红",
          not g1(new + " col-span-3 flex shrink-0 items-center gap-2")
          and not g2(new + " flex flex-wrap items-center gap-x-2 gap-y-0.5")
          and not g3(new + " w-24 shrink-0")
          and not g5(new.replace('border-b border-border-subtle px-2 py-1.5" data-testid="plugin-top-search"', 'data-testid="plugin-top-search"')))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        self_test()
    else:
        live()
    print(f"\nBUG-1385 geometry: {len(PASS)}/{len(PASS) + len(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    sys.exit(main())
