#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-190 验收：真实代码事实断言。符号被 revert 即失败（反向证伪，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = 'download-engine/crates/orig-media/src/media.rs'
SYM = 'trg_media_item_kind_immutable_upd'

def main():
    p = os.path.join(ROOT, TARGET)
    if not os.path.exists(p):
        print(f"FAIL {TARGET} 不存在")
        return 1
    text = io.open(p, encoding="utf-8", errors="replace").read()
    if SYM not in text:
        print(f"FAIL {TARGET} 缺少实修符号 {SYM}（可能已被 revert）")
        return 1
    # 例外条款：登记语义允许两条合法跃迁（NULL→值 为 T0 首写；'file'→真值 为 strengthen 单向升级）。
    # 缺失任一即会 ABORT 掉 BUG-248 的 T0 补强路径（回归实证过），必须一并锁定。
    for clause in ("OLD.kind IS NOT NULL", "OLD.kind IS NOT 'file'"):
        if clause not in text:
            print(f"FAIL {TARGET} 的 {SYM} 缺少登记语义例外条款 `{clause}`")
            return 1
    print(f"PASS BUG-190: 实修符号 `{SYM}` 存在于 {TARGET}，且含登记语义例外条款（NULL→值 / 'file'→真值）")
    return 0

if __name__ == "__main__":
    sys.exit(main())
