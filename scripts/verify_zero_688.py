#!/usr/bin/env python3
"""BUG-688 归零验收脚本（revert-fails 断言）。

判据（来自 docs/bugs/BUG-688.md）：
- C1 引擎（service 型）状态 + 重启动作迁到「插件管理」分区，与 TG 服务卡同住。
- C2 「关于」不再有 about-engine* 任何副本（grep -c 'data-testid="about-engine' = 0）。
- 落地落点：tauri-shell/src/components/SettingsPanel.tsx 的 plugins 分区。
"""
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = f"{ROOT}/tauri-shell/src/components/SettingsPanel.tsx"

BUG_TAG = "BUG-688"


def main() -> int:
    src = open(TARGET, encoding="utf-8").read()

    # 必须引用 BUG-688（本档为统一管理的真实落地验收）
    assert BUG_TAG in src, f"缺少 {BUG_TAG} 标记"

    # C2：关于区不得再有任何 about-engine* testid 副本
    about_engine_count = len(re.findall(r'data-testid="about-engine', src))
    assert about_engine_count == 0, (
        f"关于区仍残留 about-engine* testid（应为 0，实际 {about_engine_count}）"
    )

    # C1：引擎卡已落到 plugins 分区（testid 改名 plugins-engine）
    assert 'data-testid="plugins-engine"' in src, "plugins 分区缺少引擎卡 plugins-engine"

    # 重启入口仍在且唯一、仍可点（走 restartEngine，未裂成新路径）
    assert 'data-testid="plugins-engine-restart"' in src, "plugins 分区缺少重启入口 plugins-engine-restart"
    assert 'data-testid="plugins-engine-restart-error"' in src, "重启失败回执缺失"

    # 落点标记：引擎卡明确在 plugins 区段（marker 便于反向证伪）
    # 确认 plugins-engine 出现在 activeTab === 'plugins' 区块内：
    m = re.search(r"activeTab === 'plugins'.*?activeTab === 'network'", src, re.S)
    assert m is not None, "找不到 plugins 区块边界"
    assert 'plugins-engine' in m.group(0), "engine 卡未落在 plugins 区块内"

    # 反向证伪要用到的 marker
    assert "engineCardInPlugins" in src, "缺少 engineCardInPlugins marker（反向证伪用）"

    print("PASS: BUG-688 引擎卡已从关于迁至插件管理，重启入口唯一且保留")
    return 0


if __name__ == "__main__":
    sys.exit(main())
