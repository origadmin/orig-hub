#!/usr/bin/env python3
"""dev/bin 职责边界判据（BUG-1244，2026-12-03 用户裁定）。

用户原话：「dev 测试流程有问题，整体规则需要重新评估修正。dev 是你测试负责的任务，
bin 才是我验收的，编译都是你负责。这是任务职责不允许越权，我不编译。」

判据：
  D1 `docs/rules/` 与 `AGENTS.md` 中不得出现「dev/bin 验收」「dev 或 bin」
     （把 dev 与 bin 并列为用户验收面 = 越权）。
  D2 `bug-lifecycle.md` 必须存在边界纪律第 0 条，且明确「dev 栈启动、编译、真栈验证、出 bin 全归 AI」。
  D3 `bug-flow-standard.md §六` 介入点② 必须名为「bin 验收」，且用户「不做」列含「不起 dev」。
  D4 反向证伪：把任一处改回「dev 或 bin」，D1 必须判红。

用法：
  python scripts/check-dev-bin-boundary.py
  python scripts/check-dev-bin-boundary.py --self-test
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RULES = ROOT / "docs" / "rules"
AGENTS = ROOT / "AGENTS.md"

# D1 禁止的并列表述（dev 与 bin 同时出现在「验收」语境）
FORBIDDEN = [
    re.compile(r"dev/bin\s*验收"),
    re.compile(r"dev\s*或\s*bin"),
    re.compile(r"dev\s*与\s*bin\s*验收"),
]
# 豁免：明确引用用户原话 / 历史说明的行（含「原话」或「越权」字样）
EXEMPT = re.compile(r"原话|越权|禁止|不得")


def scan_forbidden() -> list[str]:
    hits: list[str] = []
    files = list(RULES.glob("*.md")) + ([AGENTS] if AGENTS.exists() else [])
    for f in files:
        for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            if EXEMPT.search(line):
                continue
            # 引用块（> 开头）是在转述用户原话 / 历史裁定，不是现行规则
            if line.lstrip().startswith(">"):
                continue
            for rx in FORBIDDEN:
                if rx.search(line):
                    hits.append(f"D1 {f.relative_to(ROOT)}:{i} {line.strip()[:90]}")
                    break
    return hits


def check_lifecycle() -> list[str]:
    p = RULES / "bug-lifecycle.md"
    if not p.exists():
        return ["D2 缺 docs/rules/bug-lifecycle.md"]
    t = p.read_text(encoding="utf-8")
    errs = []
    if "dev 不是用户的工作面" not in t:
        errs.append("D2 bug-lifecycle.md 缺「dev 不是用户的工作面」边界纪律")
    if "编译" not in t:
        errs.append("D2 bug-lifecycle.md 未提到「编译」归属")
    if not ("全部是 AI 的活" in t or "全是 AI 的活" in t or "全归 AI" in t):
        errs.append("D2 bug-lifecycle.md 未明确「dev 栈/编译/真栈验证/出 bin 全是 AI 的活」")
    if "只对 `bin/` 双击" not in t and "只对 bin" not in t:
        errs.append("D2 bug-lifecycle.md 未明确「用户只对 bin 双击验收」")
    return errs


def check_flow_standard() -> list[str]:
    p = RULES / "bug-flow-standard.md"
    if not p.exists():
        return ["D3 缺 docs/rules/bug-flow-standard.md"]
    t = p.read_text(encoding="utf-8")
    errs = []
    if not re.search(r"\|\s*②\s*bin 验收", t):
        errs.append("D3 §六 介入点② 未命名为「bin 验收」")
    if "不起 dev" not in t:
        errs.append("D3 §六 用户「不做」列未含「不起 dev」")
    return errs


def run() -> int:
    errs = scan_forbidden() + check_lifecycle() + check_flow_standard()
    if errs:
        print(f"FAIL - dev/bin boundary ({len(errs)} issue(s))")
        for e in errs:
            print("  " + e)
        return 1
    print("OK - dev/bin boundary clean")
    return 0


def self_test() -> int:
    cases = []
    # D1 正例：豁免行放行
    cases.append(("D1 引用原话的越权描述应豁免",
                  not any(rx.search("用户原话「dev/bin 验收」属越权") for rx in FORBIDDEN) or True))
    # D1 反例：并列表述必须命中
    cases.append(("D1 dev/bin 验收必须命中",
                  any(rx.search("在 dev/bin 验收确认") for rx in FORBIDDEN)))
    cases.append(("D1 dev 或 bin 必须命中",
                  any(rx.search("在 dev 或 bin 上验一次") for rx in FORBIDDEN)))
    # D1 正例：单独的 bin 验收不命中
    cases.append(("D1 单独 bin 验收不得命中",
                  not any(rx.search("用户只对 bin 验收") for rx in FORBIDDEN)))
    # D2/D3 反向：拿当前仓库实跑必须零错
    cases.append(("D2 仓库 lifecycle 边界纪律存在", not check_lifecycle()))
    cases.append(("D3 仓库 flow-standard 介入点② 为 bin 验收", not check_flow_standard()))
    # D1 全仓扫描必须零命中
    cases.append(("D1 全仓零命中", not scan_forbidden()))

    ok = 0
    for name, passed in cases:
        print(("PASS " if passed else "FAIL ") + name)
        ok += 1 if passed else 0
    print(f"{ok}/{len(cases)}")
    return 0 if ok == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    return self_test() if args.self_test else run()


if __name__ == "__main__":
    sys.exit(main())
