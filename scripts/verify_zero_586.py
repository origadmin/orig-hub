#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-586 验收：真实代码事实断言（符号被 revert 即失败，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(p):
    return io.open(os.path.join(ROOT, p), encoding="utf-8", errors="replace").read()


def main():
    checks = []
    daemon = read("download-engine/crates/orig-daemon/src/main.rs")
    # ① 退出留痕 helper 存在且被真实调用（三条终止路径：端口拒绝漂移 / serve 意外返回 / Ctrl+C）
    checks.append(("daemon_exit_logged helper 已定义", "fn daemon_exit_logged(" in daemon))
    calls = daemon.count("daemon_exit_logged(")
    checks.append((f"daemon_exit_logged 调用点 >= 4（定义+3 条终止路径），实测 {calls}", calls >= 4))
    checks.append(("端口拒绝漂移路径退出前留痕", "refusing to drift (BUG-616/614)" in daemon))
    checks.append(("axum::serve 意外返回路径留痕", "returned unexpectedly" in daemon))
    checks.append(("Ctrl+C 关停路径留痕", "shutdown signal (Ctrl+C)" in daemon))
    # ② 前端显式「引擎离线」态（BUG-586 的 UI 缺口：引擎死了没有任何提示）
    pill = read("tauri-shell/src/shell/PluginStatusPill.tsx")
    checks.append(("底栏 engineOfflineState 断连分支", "engineOfflineState" in pill))
    checks.append(("connected 真源接入", "useStore((s) => s.connected)" in pill))
    checks.append(("引擎离线状态档", "'engine-offline'" in pill))

    bad = [n for n, ok in checks if not ok]
    for n, ok in checks:
        print(("PASS - " if ok else "FAIL - ") + n)
    if bad:
        print("RESULT: FAIL")
        return 1
    print("PASS BUG-586: daemon 全部终止路径退出留痕 + 底栏显式「引擎离线」态")
    print("RESULT: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
