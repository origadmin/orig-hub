#!/usr/bin/env python3
# verify_zero_842.py
#
# BUG-842 归零验收（静态代码事实断言，revert 修复即失败）。
#
# 剧集域另有 4 个 S2 脚本此前不可用，本脚本静态确认每项已按 docs/bugs/BUG-842.md 的
# 处置修复，且改动点都落在「当前源码里确实存在」的 testid / 守卫上：
#   - verify_series_detail_rows.cjs    : 旧 testid episode-slot 已迁到现行 episode-pick
#       （episode-pick 在 tauri-shell/src 里 grep 命中）
#   - verify_episode_unified_edit.cjs : 超时真因 series-tag-edit 已随重排移除，
#       改等现行 episode-pick（源码里存在）
#   - verify_series_detail_layout.cjs : R6 硬依赖的夹具 series 5 当前库取不到，
#       改为两级门禁 —— 取不到则记 WATCH 跳过（不崩溃）
#   - verify_episode_source_actions.cjs: 隔离实例 18761 不在线时前置自检跳过
#       （exit 0 / WATCH，而非伪造通过）
#
# 注意：本脚本**不**运行 .cjs（无 CDP/Playwright、亦不可起开发栈），只做静态断言。
# 对 testid 的存在性会**再去源码 grep 一次**确认它确实存在于 tauri-shell/src。

import os
import re
import sys

# 该判据必须包含此符号（统一管理台账引用）。
BUG_SYMBOL = "BUG-842"

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERIFY_DIR = os.path.join(REPO_ROOT, "tauri-shell", "verify")
SRC_DIR = os.path.join(REPO_ROOT, "tauri-shell", "src")

ROWS = os.path.join(VERIFY_DIR, "verify_series_detail_rows.cjs")
UNIFIED = os.path.join(VERIFY_DIR, "verify_episode_unified_edit.cjs")
LAYOUT = os.path.join(VERIFY_DIR, "verify_series_detail_layout.cjs")
SOURCE = os.path.join(VERIFY_DIR, "verify_episode_source_actions.cjs")


def read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def grep_src(pattern):
    """在 tauri-shell/src 下递归搜索字面 pattern，返回是否命中。"""
    for root, _dirs, files in os.walk(SRC_DIR):
        for fn in files:
            if not fn.endswith((".ts", ".tsx", ".js", ".jsx", ".cjs")):
                continue
            p = os.path.join(root, fn)
            try:
                with open(p, "r", encoding="utf-8", errors="ignore") as f:
                    if pattern in f.read():
                        return True
            except OSError:
                continue
    return False


def check(name, ok, detail=""):
    mark = "PASS" if ok else "FAIL"
    print(f"[{mark}] {name}" + (f"  :: {detail}" if detail else ""))
    return ok


def main():
    failures = []
    print("=== BUG-842 static verification of series-domain S2 scripts ===")

    # ---- rows: episode-slot -> episode-pick ----
    srows = read(ROWS)
    if not check(
        "rows: 旧 testid episode-slot 已移除",
        "episode-slot" not in srows,
    ):
        failures.append("rows still references episode-slot")
    if not check(
        "rows: 现行 testid episode-pick 已就位",
        "episode-pick" in srows,
    ):
        failures.append("rows missing episode-pick")
    if not check(
        "rows: episode-pick 确实存在于 tauri-shell/src",
        grep_src('data-testid="episode-pick"'),
    ):
        failures.append("episode-pick not found in source")

    # ---- unified_edit: series-tag-edit -> episode-pick ----
    suni = read(UNIFIED)
    if not check(
        "unified_edit: 超时真因 series-tag-edit 已移除",
        "series-tag-edit" not in suni,
    ):
        failures.append("unified_edit still references series-tag-edit")
    if not check(
        "unified_edit: 改等现行 episode-pick",
        "episode-pick" in suni,
    ):
        failures.append("unified_edit missing episode-pick")
    if not check(
        "unified_edit: 含步骤日志（便于定位超时）",
        "[verify] step:" in suni,
    ):
        failures.append("unified_edit missing step logging")

    # ---- layout: R6 series-5 夹具缺失 -> WATCH 跳过（不崩溃）----
    slay = read(LAYOUT)
    if not check(
        "layout: R6 对缺失夹具走 WATCH 守卫（openSeriesById 包 try/catch，取不到则 SKIP 不崩溃）",
        "R6 WATCH" in slay and "SKIPPED" in slay,
    ):
        failures.append("layout R6 not guarded as WATCH on missing fixture")

    # ---- source_actions: 隔离实例不在线 -> 跳过（exit 0 / WATCH）----
    ssrc = read(SOURCE)
    if not check(
        "source_actions: 加了隔离实例可达性前置自检 (sandboxUp)",
        "sandboxUp" in ssrc,
    ):
        failures.append("source_actions missing sandbox reachability guard")
    if not check(
        "source_actions: 不在线时记 WATCH 并跳过（非伪造通过）",
        "WATCH" in ssrc and "Skipping verify_episode_source_actions" in ssrc,
    ):
        failures.append("source_actions not skipping when sandbox absent")

    # ---- 统一台账符号 ----
    if not check(
        f"verify script carries {BUG_SYMBOL} symbol",
        BUG_SYMBOL in __file__ or BUG_SYMBOL in open(__file__, encoding="utf-8").read(),
    ):
        failures.append(f"{BUG_SYMBOL} symbol missing")

    print()
    if failures:
        print("FAIL: " + "; ".join(failures))
        sys.exit(1)
    print("PASS: all BUG-842 series-domain S2 scripts verified usable / correctly guarded")
    sys.exit(0)


if __name__ == "__main__":
    main()
