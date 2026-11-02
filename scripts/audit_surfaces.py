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


def duplicates() -> list[tuple[str, str, list[int]]]:
    """同一文件里出现多次的 testid。

    台账按 `(文件, testid)` 去重，所以这种「同一个身份两个元素」在台账里看不见 ——
    但它是真缺陷：展开后 `document.querySelector` 只命中第一个，第二个面永远没被验过
    （BUG-687 主/备源 7 个 testid 就是这样）。这里单独列出来，让它有地方可查。
    """
    out: list[tuple[str, str, list[int]]] = []
    for path in sorted(SRC.rglob("*")):
        if path.suffix not in (".tsx", ".jsx"):
            continue
        rel = path.relative_to(SRC).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        lines: dict[str, list[int]] = {}
        for m in LITERAL.finditer(text):
            lines.setdefault(m.group(1), []).append(text[: m.start()].count("\n") + 1)
        for tid, ls in lines.items():
            if len(ls) > 1:
                out.append((rel, tid, ls))
    return out


def load_status() -> dict[tuple[str, str], tuple[str, str]]:
    """读回上一次的判定（`(文件, testid) → (状态, 依据)`）。

    没有这一步，每次重跑生成器都会把人工判定抹成 `待验` —— 台账就退化成
    「每次都从零开始」的表格，没人会认真填第二遍。
    """
    if not OUT.exists():
        return {}
    kept: dict[tuple[str, str], tuple[str, str]] = {}
    row = re.compile(r"^\| ([^|]+) \| `([^`]+)` \| ([^|]+) \| ([^|]+) \| (.*?) \|$")
    for line in OUT.read_text(encoding="utf-8").splitlines():
        m = row.match(line)
        if not m:
            continue
        _, tid, where, status, basis = m.groups()
        status = status.strip()
        if status == "待验" and not basis.strip():
            continue
        file = where.strip().rsplit(":", 1)[0]
        kept[(file, tid)] = (status, basis.strip())
    return kept



HEADER = """# 模块入口台账（NG 审计分母）

> 生成：`python scripts/audit_surfaces.py`（**行由脚本生成，状态列由人填**；重跑会保留已填的判定）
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

判定必须写清 N1–N5 中的哪一类（`acceptance-flow.md` §2），只写「不好看」不算 NG。

## 台账

| 模块 | testid | 文件:行 | 状态 | 依据 |
| --- | --- | --- | --- | --- |
"""


def render(rows: list[dict], kept: dict[tuple[str, str], tuple[str, str]]) -> str:
    order = ["媒体库", "设置", "TG 插件", "下载", "外壳", "其它"]
    rows = sorted(rows, key=lambda r: (order.index(r["module"]), r["id"]))
    lines = [HEADER]
    for r in rows:
        status, basis = kept.get((r["file"], r["id"]), ("待验", ""))
        lines.append(f"| {r['module']} | `{r['id']}` | {r['file']}:{r['line']} | {status} | {basis} |\n")
    counts: dict[str, int] = {}
    ng: dict[str, int] = {}
    ok: dict[str, int] = {}
    for r in rows:
        counts[r["module"]] = counts.get(r["module"], 0) + 1
        status = kept.get((r["file"], r["id"]), ("待验", ""))[0]
        if status == "NG":
            ng[r["module"]] = ng.get(r["module"], 0) + 1
        elif status == "OK":
            ok[r["module"]] = ok.get(r["module"], 0) + 1
    lines.append("\n## 计数\n\n| 模块 | 入口数 | NG | OK | 待验 |\n| --- | --- | --- | --- | --- |\n")
    for name in order:
        if name in counts:
            n = counts[name]
            lines.append(
                f"| {name} | {n} | {ng.get(name, 0)} | {ok.get(name, 0)} | "
                f"{n - ng.get(name, 0) - ok.get(name, 0)} |\n"
            )
    lines.append(
        f"| **合计** | **{len(rows)}** | **{sum(ng.values())}** | **{sum(ok.values())}** | "
        f"**{len(rows) - sum(ng.values()) - sum(ok.values())}** |\n"
    )

    dups = duplicates()
    lines.append(
        "\n## 同一文件内重复的 testid\n\n"
        "台账按 `(文件, testid)` 去重，所以「同一个身份两个元素」在台账里看不见。\n"
        "两个都渲染时，`document.querySelector` 只命中第一个 —— 第二个面永远没被验过。\n"
        "裁定见 BUG-687（主/备源 7 个）、BUG-691（其余 11 处）。\n\n"
        "| 文件 | testid | 行 |\n| --- | --- | --- |\n"
    )
    for rel, tid, ls in dups:
        lines.append(f"| {rel} | `{tid}` | {', '.join(str(x) for x in ls)} |\n")
    lines.append(f"\n合计 **{len(dups)}** 处。\n")
    return "".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="台账是否覆盖当前代码的全部入口")
    ap.add_argument("--mark", action="store_true", help="按 --file/--testid 批量写判定（写进台账并保留）")
    ap.add_argument("--file", help="目标文件（相对 tauri-shell/src），配合 --mark")
    ap.add_argument("--testid", action="append", default=[], help="只标这些 testid（可多次）；省略=该文件全部")
    ap.add_argument("--status", choices=["NG", "OK", "待验"], default="NG")
    ap.add_argument("--bug", help="NG 必填：BUG-<编号> 或 OK 的证据引用")
    ap.add_argument("--basis", default="", help="依据（N 类 + 一句可重放的话）")
    args = ap.parse_args()

    rows = scan()
    kept = load_status()

    if args.mark:
        if not args.file:
            print("audit_surfaces: --mark 需要 --file")
            return 1
        if args.status == "NG" and not args.bug:
            print("audit_surfaces: 判 NG 必须给 --bug（否则就是没有依据的判定）")
            return 1
        want = set(args.testid)
        target = [r for r in rows if r["file"] == args.file and (not want or r["id"] in want)]
        if not target:
            print(f"audit_surfaces: {args.file} 里没有匹配的入口")
            return 1
        basis = f"{args.bug} · {args.basis}".strip(" ·") if args.bug else args.basis
        for r in target:
            if args.status == "待验":
                kept.pop((r["file"], r["id"]), None)
            else:
                kept[(r["file"], r["id"])] = (args.status, basis)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(render(rows, kept), encoding="utf-8", newline="\n")
        print(f"audit_surfaces: {args.file} — 标记 {len(target)} 行为 {args.status}（{basis}）")
        return 0

    text = render(rows, kept)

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
        naked = [f"{f}:{t}" for (f, t), (s, b) in kept.items() if s == "NG" and not b]
        if naked:
            print(f"audit_surfaces: FAIL — {len(naked)} 行判了 NG 但没写 bug 号：{naked[:10]}")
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
    ng = sum(1 for r in rows if kept.get((r["file"], r["id"]), ("待验", ""))[0] == "NG")
    ok = sum(1 for r in rows if kept.get((r["file"], r["id"]), ("待验", ""))[0] == "OK")
    print(f"  判定保留: NG {ng} / OK {ok} / 待验 {len(rows) - ng - ok}")
    print(f"  同文件重复 testid: {len(duplicates())} 处")
    return 0



if __name__ == "__main__":
    sys.exit(main())
