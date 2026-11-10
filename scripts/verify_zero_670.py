#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-670 验收：真实代码事实断言（TG 域搜索优先于过滤面板）。
# 选项 B 实修落点 = tauri-shell/src/components/TgPanel.tsx：
#   1) TGM-03 闭环 effect 去掉 `tgFilterId === null` 守卫（有词即进 search）；
#   2) 渲染层把过滤面板条件加 `&& tgMode !== 'search'`（命中 search 瞬态时让位搜索结果）。
# 符号被 revert 即失败（反向证伪，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = 'tauri-shell/src/components/TgPanel.tsx'

# 实修后的新形态（存在即证明选项 B 已落地）
NEW_EFFECT = "if (tgMode !== 'search') enterTransient('search')"
NEW_RENDER = "tgFilterId !== null && activeFilter && tgMode !== 'search'"

# 旧形态（被删除的守卫 / 旧渲染分支）；若仍残留说明修复被部分 revert
OLD_EFFECT_GUARD = "&& tgFilterId === null) enterTransient('search')"
OLD_RENDER = "(tgFilterId !== null && activeFilter) ? ("


def main():
    p = os.path.join(ROOT, TARGET)
    if not os.path.exists(p):
        print(f"FAIL {TARGET} 不存在")
        return 1
    text = io.open(p, encoding="utf-8", errors="replace").read()

    missing = []
    if NEW_EFFECT not in text:
        missing.append(NEW_EFFECT)
    if NEW_RENDER not in text:
        missing.append(NEW_RENDER)
    if missing:
        print(f"FAIL {TARGET} 缺少实修符号（可能已被 revert）：")
        for m in missing:
            print(f"  - {m}")
        return 1

    stale = []
    if OLD_EFFECT_GUARD in text:
        stale.append(OLD_EFFECT_GUARD)
    if OLD_RENDER in text:
        stale.append(OLD_RENDER)
    if stale:
        print(f"FAIL {TARGET} 仍残留旧形态（修复被部分 revert）：")
        for s in stale:
            print(f"  - {s}")
        return 1

    print(f"PASS BUG-670: 选项 B 实修符号齐全且旧守卫已移除（{TARGET}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
