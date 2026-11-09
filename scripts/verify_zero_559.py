#!/usr/bin/env python3
# verify_zero_559.py
#
# BUG-559 归零验收（静态代码事实断言，revert 修复即失败）。
#
# 四条 S2 验收探针曾与现行实现漂移（恒败），本脚本静态确认其断言已对齐到
# 现行、经裁定（ratified）的 UI 契约：
#   - _probe_bug353_download_selection.cjs  (F1)  : 选中控件选择器
#       input[data-testid=...]  ->  button[data-testid="download-item-select"]
#       （现行 RowCheckbox 是 <button role="checkbox" data-testid="download-item-select">）
#   - _probe_bug350_series_detail.cjs     (M2/M6): 播放钮期望被 BUG-369 裁定推翻
#       => 右栏禁止满宽 episode-play；断言已改写为守卫「右栏不得长出满宽播放钮」
#   - accept_series_page_contract_510_514.cjs (511-①): 播放全部 testid 已从
#       series-play-all 迁到 series-multi-play（series-episode-count 已随重排移除，
#       改用文本定位「N 集」），容差放宽以容纳经裁定的基线错位
#   - accept_series_page_contract_510_514.cjs (514-①): 样本改为多选来源集
#       (sources >= 2)，使「备用源行数 = 来源数 − 1」在真实多来源集上被可证伪验证
#
# 注意：本脚本**不**运行 .cjs（无 CDP/Playwright、亦不可起开发栈），只做静态断言。

import os
import sys

# 该判据必须包含此符号（统一管理台账引用）。
BUG_SYMBOL = "BUG-559"

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERIFY_DIR = os.path.join(REPO_ROOT, "tauri-shell", "verify")

BUG353 = os.path.join(VERIFY_DIR, "_probe_bug353_download_selection.cjs")
BUG350 = os.path.join(VERIFY_DIR, "_probe_bug350_series_detail.cjs")
ACCEPT = os.path.join(VERIFY_DIR, "accept_series_page_contract_510_514.cjs")


def read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def check(name, ok, detail=""):
    mark = "PASS" if ok else "FAIL"
    print(f"[{mark}] {name}" + (f"  :: {detail}" if detail else ""))
    return ok


def main():
    failures = []

    print("=== BUG-559 static verification of drifted S2 probes ===")

    # ---- bug353: F1 选中控件选择器 ----
    s353 = read(BUG353)
    if not check(
        "bug353: 旧选择器 input[data-testid=\"download-item-select\"] 已移除",
        'input[data-testid="download-item-select"]' not in s353,
    ):
        failures.append("bug353 still references input[data-testid=\"download-item-select\"]")
    if not check(
        "bug353: 旧选择器 input[data-testid=\"ingest-group-select\"] 已移除",
        'input[data-testid="ingest-group-select"]' not in s353,
    ):
        failures.append("bug353 still references input[data-testid=\"ingest-group-select\"]")
    if not check(
        "bug353: 新选择器 button[data-testid=\"download-item-select\"] 已就位",
        'button[data-testid="download-item-select"]' in s353,
    ):
        failures.append("bug353 missing button[data-testid=\"download-item-select\"]")

    # ---- bug350: M2/M6 被 BUG-369 裁定推翻，断言已对齐 ----
    s350 = read(BUG350)
    if not check(
        "bug350: 旧 M2 期望（episode-play 为主区首个子元素且唯一实心）已移除",
        "播放=主区首个子元素且是右栏唯一实心按钮" not in s350,
    ):
        failures.append("bug350 still asserts old M2 (episode-play first child / unique solid)")
    if not check(
        "bug350: 旧 M6 期望（episode-play 通栏主尺寸）已移除",
        "播放按钮保持通栏主尺寸" not in s350,
    ):
        failures.append("bug350 still asserts old M6 (episode-play full-width)")
    if not check(
        "bug350: 新断言对齐 BUG-369 裁定（右栏禁止满宽 episode-play）",
        "BUG-369" in s350 and "episode-play" in s350,
    ):
        failures.append("bug350 new assertion does not reference BUG-369 / episode-play")

    # ---- accept file: 511-① 与 514-① ----
    sacc = read(ACCEPT)
    if not check(
        "accept(511-①): 旧 testid series-play-all 已移除",
        "series-play-all" not in sacc,
    ):
        failures.append("accept still references series-play-all")
    if not check(
        "accept(511-①): 现行播放全部 testid series-multi-play 已就位",
        "series-multi-play" in sacc,
    ):
        failures.append("accept missing series-multi-play")
    if not check(
        "accept(511-①): 旧计数 testid series-episode-count 已移除（改文本定位）",
        "series-episode-count" not in sacc,
    ):
        failures.append("accept still references series-episode-count")
    if not check(
        "accept(514-①): 样本改为多来源集 (sources >= 2)，使契约被可证伪验证",
        "length >= 2" in sacc,
    ):
        failures.append("accept 514-① sample selection not changed to sources >= 2")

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
    print("PASS: all BUG-559 drifted S2 probes verified aligned to current ratified UI contract")
    sys.exit(0)


if __name__ == "__main__":
    main()
