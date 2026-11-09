#!/usr/bin/env python3
"""BUG-679 归零验收脚本（revert-fails 断言）。

判据（来自 docs/bugs/BUG-679.md）：
- C1 TG 插件当前状态在常驻位置（底栏）可见。
- C2 从该位置可一键重启该插件（复用 store.restartTg，daemon 托管，不新造进程 kill）。
- C3 重启走 daemon 托管路径，store.db 路径不变 ⇒ 任务不丢（本脚本只验 UI 落点，
  路径不变属于引擎层既有保证，不在前端改任何引擎 / db 路径）。

落点：
- 状态栏组件：tauri-shell/src/shell/PluginStatusPill.tsx
- SettingsPanel.tsx 仅用于确认未引入重复/冲突的 about-engine* 重启入口。
"""
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PILL = f"{ROOT}/tauri-shell/src/shell/PluginStatusPill.tsx"
SETTINGS = f"{ROOT}/tauri-shell/src/components/SettingsPanel.tsx"

BUG_TAG = "BUG-679"


def main() -> int:
    pill = open(PILL, encoding="utf-8").read()
    settings = open(SETTINGS, encoding="utf-8").read()

    # 必须引用 BUG-679
    assert BUG_TAG in pill, f"状态栏组件缺少 {BUG_TAG} 标记"

    # C1：TG 插件状态指示（pluginStatusPill 符号，含 status 推导 + 状态点渲染）
    assert "pluginStatusPill" in pill, "缺少 pluginStatusPill 状态指示符号"
    assert 'data-testid="plugin-status-pill"' in pill, "缺少 plugin-status-pill 渲染落点"
    # 状态档必须覆盖 running/stopped/error（不只是单态）
    for st in ("running", "stopped", "error"):
        assert f"'{st}'" in pill, f"pluginStatusPill 未覆盖状态档 {st}"

    # C2：一键重启动作（restartPluginAction 符号，复用 store.restartTg）
    assert "restartPluginAction" in pill, "缺少 restartPluginAction 重启动作符号"
    assert 'data-testid="restart-plugin-action"' in pill, "缺少 restart-plugin-action 渲染落点"
    assert "restartTg()" in pill, "重启未复用 store.restartTg（daemon 托管）"

    # C3：未触碰任何引擎 / db 路径（前端只调 daemon 托管重启，不拼 store.db）
    assert "store.db" not in pill, "BUG-679 C3：状态栏组件不应触碰 store.db 路径"

    # 反向约束：关于区不应再出现 TG 插件重启入口（引擎卡已迁走，避免双入口）
    about_tg_restart = len(re.findall(r'data-testid="about-engine-restart"', settings))
    assert about_tg_restart == 0, "关于区仍残留 about-engine-restart 入口（应已迁走）"

    # 挂载点：PluginStatusPill 必须被底栏（MainLayout footer）渲染
    mainlayout = open(
        f"{ROOT}/tauri-shell/src/shell/MainLayout.tsx", encoding="utf-8"
    ).read()
    assert "PluginStatusPill" in mainlayout, "PluginStatusPill 未挂载到底栏 MainLayout"

    print("PASS: BUG-679 底栏 TG 插件状态指示 + 一键重启（复用 restartTg）已落地")
    return 0


if __name__ == "__main__":
    sys.exit(main())
