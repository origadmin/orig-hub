#!/usr/bin/env python3
"""模块入口台账（NG 审计的分母）。

为什么需要它：2026-11-02 用户判「媒体库全 NG / 设置全 NG / TG 插件全 NG」。
这类判定要么变成一次全量台账，要么永远停在「感觉都不行」——抽样审计只会
得到「抽样到的那几条修了」，剩下的照旧。

本脚本把**用户可点的面**全量枚举出来（`data-testid` 是唯一可枚举的锚点），
按模块分组，产出 `docs/audit/module-surfaces.md`：一行一个面，状态列留空
（`待验`）。判 NG / OK 由人逐行写，判据见 `docs/rules/acceptance-flow.md`。

用法：
    python scripts/audit_surfaces.py            # 生成/覆盖台账
    python scripts/audit_surfaces.py --check    # 台账与代码不一致则 exit 1（新增面没进台账）

为什么状态列不自动判定：能不能点 ≠ 对不对。脚本只负责**分母不漏**，
分子（哪条 NG）必须由人给依据，否则就是自己给自己发合格证。
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "tauri-shell" / "src"
OUT = ROOT / "docs" / "audit" / "module-surfaces.md"

# 路径前缀 → 模块。顺序有意义（先具体后笼统）。
MODULES: list[tuple[str, str]] = [
    ("components/media/", "媒体库"),
    ("components/MediaLibraryPanel.tsx", "媒体库"),
    ("components/MediaViewer.tsx", "媒体库"),
    ("components/SettingsPanel.tsx", "设置"),
    ("components/CacheManagerDialog.tsx", "TG 插件"),
    ("components/TgPanel.tsx", "TG 插件"),
    ("components/Tg", "TG 插件"),
    ("domains/tg/", "TG 插件"),
    ("domains/download/", "下载"),
    ("shell/", "外壳"),
    ("components/", "其它"),
    ("domains/", "其它"),
]

# 字面量 testid 与模板 testid（`album-${id}` ⇒ 前缀 album-*）
LITERAL = re.compile(r'data-testid="([^"]+)"')
TEMPLATE = re.compile(r"data-testid=\{`([^`]*)\$\{")


def module_of(rel: str) -> str:
    for prefix, name in MODULES:
        if rel.startswith(prefix):
            return name
    return "其它"


def scan() -> list[dict]:
    rows: list[dict] = []
    for path in sorted(SRC.rglob("*")):
        if path.suffix not in (".tsx", ".jsx"):
            continue
        rel = path.relative_to(SRC).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        seen: set[str] = set()
        for m in LITERAL.finditer(text):
            tid = m.group(1)
            if tid in seen:
                continue
            seen.add(tid)
            line = text[: m.start()].count("\n") + 1
            rows.append({"id": tid, "module": module_of(rel), "file": rel, "line": line})
        for m in TEMPLATE.finditer(text):
            prefix = m.group(1).strip()
            tid = f"{prefix}*" if prefix.endswith("-") else f"{prefix}-*"
            if tid in seen:
                continue
            seen.add(tid)
            line = text[: m.start()].count("\n") + 1
            rows.append({"id": tid, "module": module_of(rel), "file": rel, "line": line})
    return rows


HEADER = """# 模块入口台账（NG 审计分母）

> 生成：`python scripts/audit_surfaces.py`（**不要手改**，改代码后重跑）
> 判据：`docs/rules/acceptance-flow.md`
> 状态列只允许 `OK` / `NG` / `待验`；`NG` 必须带 bug 号，`OK` 必须带可重放的证据。

## 为什么要全量

用户 2026-11-02 判定「媒体库全 NG / 设置全 NG / TG 插件全 NG」。
「全 NG」不是一个可以抽样验证的结论：抽样只能证明抽到的那几条，剩下的照旧。
所以先把**分母**固定下来（本台账），再逐行判分子。分母漏一条，就是漏掉一个
用户能点到的面 —— 这正是 2026-10 以来反复出现「修了一个、冒出三个」的机制。

## 状态填写规则

| 状态 | 含义 | 必填 |
| --- | --- | --- |
| `待验` | 还没人看过（默认值，也是唯一允许的空状态） | — |
| `OK` | 在当前构建上点过、行为符合判据 | 证据（脚本路径 + 截图 + 数值） |
| `NG` | 点过且不符合判据 | bug 号（`docs/bugs/BUG-xxx.md`） |

## 台账

| 模块 | testid | 文件:行 | 状态 | 依据 |
| --- | --- | --- | --- | --- |
"""


def render(rows: list[dict]) -> str:
    order = ["媒体库", "设置", "TG 插件", "下载", "外壳", "其它"]
    rows = sorted(rows, key=lambda r: (order.index(r["module"]), r["id"]))
    lines = [HEADER]
    for r in rows:
        lines.append(f"| {r['module']} | `{r['id']}` | {r['file']}:{r['line']} | 待验 | |\n")
    counts: dict[str, int] = {}
    for r in rows:
        counts[r["module"]] = counts.get(r["module"], 0) + 1
    lines.append("\n## 计数\n\n| 模块 | 入口数 |\n| --- | --- |\n")
    for name in order:
        if name in counts:
            lines.append(f"| {name} | {counts[name]} |\n")
    lines.append(f"| **合计** | **{len(rows)}** |\n")
    return "".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="台账是否覆盖当前代码的全部入口")
    args = ap.parse_args()

    rows = scan()
    text = render(rows)

    if args.check:
        if not OUT.exists():
            print(f"audit_surfaces: 台账不存在，先跑 python scripts/audit_surfaces.py")
            return 1
        old = set(re.findall(r"\| `([^`]+)` \|", OUT.read_text(encoding="utf-8")))
        new = {r["id"] for r in rows}
        missing = sorted(new - old)
        if missing:
            print(f"audit_surfaces: FAIL — {len(missing)} 个入口不在台账里：{missing[:10]}")
            return 1
        print(f"audit_surfaces: OK — 台账覆盖 {len(new)} 个入口")
        return 0

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding="utf-8", newline="\n")
    counts: dict[str, int] = {}
    for r in rows:
        counts[r["module"]] = counts.get(r["module"], 0) + 1
    print(f"audit_surfaces: 写入 {OUT.relative_to(ROOT)} — {len(rows)} 个入口")
    for k, v in counts.items():
        print(f"  {k}: {v}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
