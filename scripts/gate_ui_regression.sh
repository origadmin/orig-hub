#!/bin/sh
# 防再犯门禁：媒体库 UI 回归守卫（BUG-904 / BUG-905 后续）
#
# 作用：把「标题行工具必须 subtle（非 ghost）」「收藏必须是侧栏 TAB、内容区不得再出现
# series-fav-filter chip」这两条**已锁定的裁定**固化成一个可独立运行的门禁。
# 任何把 ghost 按钮复活 / 把收藏 chip 复活 / 撤掉 nav 契约的改动，本脚本都会以非 0
# 退出，从而在交付链里 FAIL（而非等到用户肉眼发现回退）。
#
# 反向证伪（`--self-test`）已证明：上述三种回退形态本脚本均判 FAIL。
#
# 接入方式（任一即可，均不修改 check-bugs.py 中心校验器以免波及全部门禁）：
#   - pre-commit / CI：调用 `sh scripts/gate_ui_regression.sh`
#   - 手动复跑：       `python scripts/verify_zero_904_905_media_library.py`
#
# 退出码：0 = 通过；2 = 检测到回归（断言失败）；1 = 运行环境异常（python 缺失等）
set -e
cd "$(dirname "$0")/.." || exit 1
exec python scripts/verify_zero_904_905_media_library.py "$@"
