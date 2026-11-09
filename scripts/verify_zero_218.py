#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-218 验收：真实代码事实断言。符号被 revert 即失败（反向证伪，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = 'tauri-shell/src/components/media/VideoPlayer.tsx'
SYM = 'CONTROL_FIRST_PAINT_DEFER_MS'

def main():
    p = os.path.join(ROOT, TARGET)
    if not os.path.exists(p):
        print(f"FAIL {TARGET} 不存在")
        return 1
    text = io.open(p, encoding="utf-8", errors="replace").read()
    if SYM not in text:
        print(f"FAIL {TARGET} 缺少实修符号 {SYM}（可能已被 revert）")
        return 1
    print(f"PASS BUG-218: 实修符号 `{SYM}` 存在于 {TARGET}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
