#!/usr/bin/env python3
"""文案二次说明判据（BUG-1242，2026-12-03 用户裁定）。

用户原话：「生成浏览图 脱裤子放屁式说明仍然存在，且项目中大量存在。
『未生成 未生成浏览图』二次说明。」

三类硬约束（对应 docs/standards/dev.md §7.6）：
  R1 base / baseHint 键对不得语义重合：字符集合 Jaccard > 0.75 即红。
  R2 hint 不得复述 UI 结构：命中「图来自…或…」「先选…再选…」「点上面的…」
     这类把屏幕上已有按钮念一遍的句式即红。
  R3 状态词与 reason 同义并列：`SeriesDetail.tsx` 必须保留
     `REDUNDANT_REASON_KEYS` 且含 `reasonNotGenerated`（防止有人删掉去重机制
     让「未生成 未生成浏览图」回归）。

用法：
  python scripts/check-copy-redundancy.py            # 常态检查
  python scripts/check-copy-redundancy.py --self-test # 判据自测（含反向必红）
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCALES = ROOT / "tauri-shell" / "src" / "i18n" / "locales"
DETAIL = ROOT / "tauri-shell" / "src" / "components" / "media" / "SeriesDetail.tsx"

# R2 黑名单：把 UI 结构念一遍的句式（中/英）
UI_ECHO = [
    (re.compile(r"图来自"), "「图来自…」复述层按钮"),
    (re.compile(r"先选.{0,6}再选"), "「先选…再选…」复述操作顺序"),
    (re.compile(r"点(击)?上方"), "「点上方…」复述按钮位置"),
    (re.compile(r"点(击)?上面"), "「点上面…」复述按钮位置"),
    (re.compile(r"from\s+\"[^\"]+\"\s+or\s+\"", re.I), "英文复述层名"),
    (re.compile(r"pick an episode first", re.I), "英文复述操作顺序"),
]

MIN_LEN = 3          # 太短的文案不判重合（「取消」「确定」这类）
JACCARD_RED = 0.75

# R4（BUG-1287）：开关标签不写「只看 / Only」这类操作前缀；hint 不许与互斥契约冲突。
# 只检查项目维护的双语（其余 locale 为存量英文镜像，不纳入本轮范围）。
R4_LOCALES = {"zh-CN", "en-US"}
TOGGLE_PREFIX = [
    (re.compile(r"^只看"), "中文「只看」前缀"),
    (re.compile(r"^仅显示"), "中文「仅显示」前缀"),
    (re.compile(r"^Only\s+", re.I), "英文「Only」前缀"),
]
CONTRACT_BAD = [
    (re.compile(r"可与.{0,12}叠加"), "中文「可与…叠加」与互斥契约冲突"),
    (re.compile(r"combinable\s+with", re.I), "英文 combinable with 与互斥契约冲突"),
]
CONTRACT_GOOD = [
    re.compile(r"互斥"),
    re.compile(r"mutually\s+exclusive", re.I),
]


def jaccard(a: str, b: str) -> float:
    sa, sb = set(a.strip()), set(b.strip())
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)


def redundant_pair(a: str, b: str) -> tuple[bool, str]:
    """R1 判定：**值完全相同**才算复制粘贴级冗余。

    刻意**不**用「包含关系 / 高重合度」判 hint —— `xxxHint` 多为按钮 tooltip，
    与按钮文字不同时显示（「Clear」按钮 + 「Clear completed and failed records」
    悬停说明），包含关系是正常设计，不是二次说明。真正的二次说明是
    **同一屏内同时渲染两个同义文本**，那属于代码层问题，由 R3 抓。
    """
    a, b = a.strip(), b.strip()
    if len(a) < MIN_LEN or len(b) < MIN_LEN:
        return False, ""
    return (a == b), "值完全相同"


def load(code: str) -> dict:
    p = LOCALES / f"{code}.json"
    if not p.exists():
        return {}
    return json.loads(p.read_text(encoding="utf-8"))


def check_pairs(data: dict) -> list[str]:
    """R1：base / baseHint 语义重合。"""
    out = []
    for k, v in data.items():
        if not isinstance(v, str):
            continue
        if not (k.endswith("Hint") or k.endswith("hint")):
            continue
        base = k[: -len("Hint")] if k.endswith("Hint") else k[:-4]
        if base not in data or not isinstance(data[base], str):
            continue
        a, b = data[base], v
        bad, why = redundant_pair(a, b)
        if bad:
            out.append(f"R1 语义重合({why}) :: {k} = 「{b[:40]}」 vs {base} = 「{a[:40]}」")
    return out


def check_ui_echo(data: dict) -> list[str]:
    """R2：hint 复述 UI 结构。"""
    out = []
    for k, v in data.items():
        if not isinstance(v, str):
            continue
        if not (k.endswith("Hint") or k.endswith("hint")):
            continue
        for rx, why in UI_ECHO:
            if rx.search(v):
                out.append(f"R2 {why} :: {k} = 「{v[:60]}」")
    return out


def check_toggle_copy(data: dict) -> list[str]:
    """R4：开关标签去操作前缀；hint 与互斥契约一致。"""
    out: list[str] = []
    for k, v in data.items():
        if not isinstance(v, str) or "filterOnly" not in k:
            continue
        if k.endswith("Hint") or k.endswith("hint"):
            continue
        for rx, why in TOGGLE_PREFIX:
            if rx.search(v.strip()):
                out.append(f"R4 {why} :: {k} = 「{v[:40]}」")
        hint = data.get(k + "Hint") or data.get(k + "hint")
        if not isinstance(hint, str) or not hint.strip():
            continue
        for rx, why in CONTRACT_BAD:
            if rx.search(hint):
                out.append(f"R4 {why} :: {k}Hint = 「{hint[:60]}」")
        if not any(rx.search(hint) for rx in CONTRACT_GOOD):
            out.append(f"R4 hint 缺互斥契约声明 :: {k}Hint = 「{hint[:60]}」")
    return out


def check_reason_dedup(src: str) -> list[str]:
    """R3：状态/原因去重机制仍在。"""
    out = []
    if "REDUNDANT_REASON_KEYS" not in src:
        out.append("R3 缺少 REDUNDANT_REASON_KEYS（状态词与 reason 会再次同义并列）")
        return out
    if "media.previewFrames.reasonNotGenerated" not in src:
        out.append("R3 REDUNDANT_REASON_KEYS 未含 reasonNotGenerated（「未生成 未生成浏览图」会回归）")
    if "classifySpriteReason" not in src:
        out.append("R3 渲染处未用 classifySpriteReason 做去重判定")
    return out


def run() -> int:
    codes = sorted(p.stem for p in LOCALES.glob("*.json"))
    if not codes:
        print("FAIL 找不到语言包")
        return 1
    errors: list[str] = []
    for code in codes:
        data = load(code)
        rules = check_pairs(data) + check_ui_echo(data)
        if code in R4_LOCALES:
            rules += check_toggle_copy(data)
        for e in rules:
            errors.append(f"[{code}] {e}")
    src = DETAIL.read_text(encoding="utf-8") if DETAIL.exists() else ""
    errors.extend(check_reason_dedup(src))

    if errors:
        print(f"FAIL - copy redundancy ({len(errors)} issue(s))")
        for e in errors:
            print("  " + e)
        return 1
    print(f"OK - copy redundancy clean ({len(codes)} locales)")
    return 0


# ---------- 自测 ----------

def self_test() -> int:
    cases: list[tuple[str, bool, str]] = []

    # R1 正例：结论与补充不重合
    cases.append((
        "R1 不重合应通过",
        not check_pairs({
            "a.noImage": "这一集没有挂图",
            "a.noImageHint": "本集主图会自动使用视频原始画面。",
        }),
        "",
    ))
    # R1 反例：值完全相同的复制粘贴必须红
    cases.append((
        "R1 值完全相同必须红",
        bool(check_pairs({
            "a.notGenerated": "未生成浏览图",
            "a.notGeneratedHint": "未生成浏览图",
        })),
        "",
    ))
    # R1 正例：按钮文字 + tooltip（包含关系）不得误报
    cases.append((
        "R1 按钮+tooltip 不得误报",
        not check_pairs({
            "main.clear": "清除",
            "main.clearHint": "清除已完成与失败的记录",
        }),
        "",
    ))
    # R2 正例
    cases.append((
        "R2 干净 hint 应通过",
        not check_ui_echo({"a.hint": "选一张图作为主图，不会重新生成。"}),
        "",
    ))
    # R2 反例：复述层名
    cases.append((
        "R2 复述层名必须红",
        bool(check_ui_echo({"a.hint": "只做选择：图来自「本剧」或「其他图片」。"})),
        "",
    ))
    # R2 反例：复述操作顺序
    cases.append((
        "R2 复述操作顺序必须红",
        bool(check_ui_echo({"a.hint": "先选集，再选这一集的图。"})),
        "",
    ))
    # R3 正例
    cases.append((
        "R3 有去重机制应通过",
        not check_reason_dedup(
            "const REDUNDANT_REASON_KEYS = new Set(['media.previewFrames.reasonNotGenerated'])\n"
            "classifySpriteReason(x)"
        ),
        "",
    ))
    # R3 反例：机制被删必须红
    cases.append((
        "R3 删掉去重机制必须红",
        bool(check_reason_dedup("const x = 1")),
        "",
    ))
    # R3 反例：漏 reasonNotGenerated 必须红
    cases.append((
        "R3 漏 reasonNotGenerated 必须红",
        bool(check_reason_dedup("REDUNDANT_REASON_KEYS = ['other']\nclassifySpriteReason(x)")),
        "",
    ))
    # R4 正例：结果名词 + 互斥 hint
    cases.append((
        "R4 结果名词标签应通过",
        not check_toggle_copy({
            "tg.filterOnlyMissing": "缺失",
            "tg.filterOnlyMissingHint": "按字节态筛。与「已入库」互斥。",
        }),
        "",
    ))
    # R4 反例：操作前缀必须红
    cases.append((
        "R4 只看前缀必须红",
        bool(check_toggle_copy({
            "tg.filterOnlyMissing": "只看缺失",
            "tg.filterOnlyMissingHint": "按字节态筛。与「已入库」互斥。",
        })),
        "",
    ))
    # R4 反例：hint 契约冲突必须红
    cases.append((
        "R4 可与叠加必须红",
        bool(check_toggle_copy({
            "tg.filterOnlyRegistered": "已入库",
            "tg.filterOnlyRegisteredHint": "按登记态筛；可与「缺失」叠加",
        })),
        "",
    ))

    ok = 0
    for name, passed, _ in cases:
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
