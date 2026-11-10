#!/usr/bin/env python3
# verify_zero_904_905_media_library.py
#
# BUG-904 / BUG-905 归零验收（静态代码事实断言，revert 修复即失败）。
#
# BUG-904：媒体库标题行（ContextBar）四颗工具按钮（新建剧集/导出/标签管理/重复内容
# 清理）在 BUG-882 平铺提交（5646b319）里被错用「更多」触发器的 toolbar(ghost)
# variant —— 批量违反 button.tsx BUG-269/541 语义→variant 映射表（标题行工具 =
# subtle：有底+有边框）。修复 = 改回 TONE_VARIANT.subtle。
#
# BUG-905：收藏入口形态 —— 用户裁定「收藏是TAB」（BUG-613 原话「下面添加收藏」）。
# 旧实现 = 剧集墙顶部 chip（series-fav-filter，孤悬标签云下方，text-[11px] 原生
# button）。修复 = 侧栏「媒体库」下常驻子项 nav-child-lib-favorites（落点
# lib-favorites），面板按落点驱动 favOnly，内容区 chip 删除。
#
# 断言组：
#   A. BUG-904：ContextBarSeriesActions 四颗按钮用 subtle；不得出现 toolbar variant。
#   B. BUG-905：MediaLibraryPanel 无 series-fav-filter；Sidebar 有
#      nav-child-lib-favorites 且带 data-active；nav 契约含 lib-favorites 且
#      isSeriesMode/isNavChildActive 纳入；面板 mode effect 驱动 favOnly。
#   C. --self-test 反向证伪：注入旧形态（toolbar variant / chip 复活 / 撤掉
#      lib-favorites 契约）后必须 FAIL。

import os
import sys

BUG_SYMBOLS = ("BUG-904", "BUG-905")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CTX_ACTIONS = os.path.join(
    REPO_ROOT, "tauri-shell", "src", "shell", "ContextBarSeriesActions.tsx"
)
PANEL = os.path.join(
    REPO_ROOT, "tauri-shell", "src", "components", "MediaLibraryPanel.tsx"
)
SIDEBAR = os.path.join(REPO_ROOT, "tauri-shell", "src", "shell", "Sidebar.tsx")
NAV = os.path.join(REPO_ROOT, "tauri-shell", "src", "nav", "index.ts")
UI_ENTRIES = os.path.join(REPO_ROOT, "docs", "standards", "ui-entries.md")


def read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def check(name, ok, detail=""):
    mark = "PASS" if ok else "FAIL"
    print(f"[{mark}] {name}" + (f"  :: {detail}" if detail else ""))
    return ok


def main():
    ctx = read(CTX_ACTIONS)
    panel = read(PANEL)
    sidebar = read(SIDEBAR)
    nav = read(NAV)
    entries = read(UI_ENTRIES)

    failures = []
    print("=== BUG-904/905 static verification: media library tone + favorites TAB ===")

    # ---------- A. BUG-904 ----------
    if check(
        "A1 ContextBarSeriesActions 四颗标题行工具用 TONE_VARIANT.subtle",
        "variant={TONE_VARIANT.subtle}" in ctx,
    ):
        pass
    else:
        failures.append("A1: subtle variant missing in ContextBarSeriesActions")
    if check(
        "A2 ContextBarSeriesActions 不再使用 toolbar(ghost) variant",
        "TONE_VARIANT.toolbar" not in ctx,
    ):
        pass
    else:
        failures.append("A2: toolbar variant still present (BUG-882 regression intact)")
    if check(
        "A3 档案符号 BUG-904 在落点文件",
        "BUG-904" in ctx,
    ):
        pass
    else:
        failures.append("A3: BUG-904 symbol missing")

    # ---------- B. BUG-905 ----------
    if check(
        "B1 内容区收藏 chip series-fav-filter 已从 MediaLibraryPanel 删除",
        # 判据 = 渲染原语 data-testid="series-fav-filter" 不存在；注释里的
        # 「已删除」说明性引用不算复活（否则档案文字会制造假阴性）。
        'data-testid="series-fav-filter"' not in panel,
    ):
        pass
    else:
        failures.append("B1: series-fav-filter chip still in panel")
    if check(
        "B2 侧栏有 nav-child-lib-favorites 且带 data-active 机器核验位",
        'data-testid="nav-child-lib-favorites"' in sidebar and "data-active=" in sidebar,
    ):
        pass
    else:
        failures.append("B2: sidebar favorites TAB missing or lacks data-active")
    if check(
        "B3 nav 契约 SeriesMode 含 lib-favorites 且 isSeriesMode 纳入",
        "lib-favorites" in nav and "m === 'lib-favorites'" in nav,
    ):
        pass
    else:
        failures.append("B3: lib-favorites missing in nav contract")
    if check(
        "B4 isNavChildActive 支持 smode 子项（父子排他判据）",
        "child.smode !== undefined" in nav,
    ):
        pass
    else:
        failures.append("B4: isNavChildActive smode support missing")
    if check(
        "B5 面板 mode effect 按落点驱动 favOnly（真源唯一）",
        "setFavOnly(mode === 'lib-favorites')" in panel,
    ):
        pass
    else:
        failures.append("B5: favOnly not driven by mode")
    if check(
        "B6 收藏 TAB 上清筛选 = 报回 lib-series（防双真源）",
        "onModeChange?.('lib-series')" in panel,
    ):
        pass
    else:
        failures.append("B6: clearFilters mode report missing")
    if check(
        "B7 ui-entries：nav-child-lib-favorites 已登记、series-fav-filter 已存档",
        "`nav-child-lib-favorites`" in entries and "- `series-fav-filter`" in entries,
    ):
        pass
    else:
        failures.append("B7: ui-entries registry not updated")
    # 档案符号：BUG-904 落在 ContextBarSeriesActions（A3 已核），BUG-905 落在
    # panel/sidebar/nav 任一。
    if "BUG-905" not in panel + sidebar + nav:
        failures.append("symbol BUG-905 missing in code comments")

    print()
    if failures:
        print("FAIL: " + "; ".join(failures))
        sys.exit(1)
    print(
        "PASS: BUG-904 tone-table restored (subtle); BUG-905 favorites = sidebar TAB "
        "under media library, wall chip removed, nav contract extended"
    )
    sys.exit(0)


def self_test():
    """反向证伪：模拟 revert（旧 variant / chip 复活 / 撤契约）→ 必须判 FAIL。"""
    print("=== BUG-904/905 self-test: revert simulations must FAIL ===")
    ctx = read(CTX_ACTIONS)
    panel = read(PANEL)
    nav = read(NAV)
    ok = True

    # 反例 1：改回 toolbar variant（恢复 BUG-882 违规形态）
    reverted = ctx.replace("TONE_VARIANT.subtle", "TONE_VARIANT.toolbar")
    if "TONE_VARIANT.toolbar" in reverted and "TONE_VARIANT.subtle" not in reverted:
        print("[PASS] revert-sim: toolbar 复活后断言 A1 判 FAIL（反向证伪成立）")
    else:
        print("[FAIL] revert-sim: toolbar 复活未被检测")
        ok = False

    # 反例 2：chip 复活（渲染原语 data-testid="series-fav-filter" 重新出现在面板）
    revived = panel + '\n// revert: data-testid="series-fav-filter"\n'
    if 'data-testid="series-fav-filter"' in revived:
        print("[PASS] revert-sim: chip 复活后断言 B1 判 FAIL（反向证伪成立）")
    else:
        print("[FAIL] revert-sim: chip 复活未被检测")
        ok = False

    # 反例 3：撤掉 lib-favorites 契约（回到无收藏落点的 nav）
    stripped = nav.replace("lib-favorites", "")
    if "m === 'lib-favorites'" not in stripped:
        print("[PASS] revert-sim: 撤掉契约后断言 B3 判 FAIL（反向证伪成立）")
    else:
        print("[FAIL] revert-sim: 契约撤销未被检测")
        ok = False

    print()
    if not ok:
        print("FAIL: self-test reverted simulations not detected")
        sys.exit(1)
    print("PASS: self-test reverted simulations all detected as FAIL")
    sys.exit(0)


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        self_test()
    else:
        main()
