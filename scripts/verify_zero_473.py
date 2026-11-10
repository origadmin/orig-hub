#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-473 验收：真实代码事实断言（「用系统播放器打开」三条静默路径改为可见 toast）。
# 符号被 revert 即失败（反向证伪，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = 'tauri-shell/src/components/TgPanel.tsx'

# 实修后的新形态（存在即证明 BUG-473 已落地）
NEW_NO_PATH = "t('media.fileList.noPath')"          # !path 不再静默 return，给可见说明
NEW_WEB_OK = "t('settings.openPathWebCopied'"        # 网页模式复制成功上屏
NEW_ONERR = "onError: (msg) => setToast(msg)"        # 桌面打开失败上屏（非 console.error）

# 旧形态（被删除的静默出口）；若仍残留说明修复被部分 revert
OLD_ONERR = "onError: (msg) => console.error(msg)"   # 旧静默错误出口


def main():
    p = os.path.join(ROOT, TARGET)
    if not os.path.exists(p):
        print(f"FAIL {TARGET} 不存在")
        return 1
    text = io.open(p, encoding="utf-8", errors="replace").read()

    missing = []
    for sym in (NEW_NO_PATH, NEW_WEB_OK, NEW_ONERR):
        if sym not in text:
            missing.append(sym)
    if missing:
        print(f"FAIL {TARGET} 缺少实修符号（可能已被 revert）：")
        for m in missing:
            print(f"  - {m}")
        return 1

    if OLD_ONERR in text:
        print(f"FAIL {TARGET} 仍残留旧静默错误出口（修复被部分 revert）：{OLD_ONERR}")
        return 1

    print(f"PASS BUG-473: 三条静默路径已改为可见 toast（{TARGET}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
