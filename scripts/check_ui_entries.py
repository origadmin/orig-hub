#!/usr/bin/env python3
"""P8/P9 门禁：**新增的 UI 入口必须登记「受体 + 层」**。

为什么需要它
------------
`docs/standards/page-structure-standard.md` 的 P8/P9 是判断（「动作归属于内容的承载者，
不归属于清单」「能不能渲染 ≠ 该不该给入口」），但判断写在文档里，**代码可以绕过去**：
BUG-667 那颗「在线播放」就是一路绿灯合进来的 —— `tsc` 与 `vite build` 都不管语义。

本门禁把判断变成**提交前必须回答的两个字段**：每个 `data-testid`（= 一个用户可点的入口）
要么在 `docs/standards/ui-entries.md` 里有一行「受体 / 层」，要么在基线里（存量豁免）。
新增入口不登记 ⇒ FAIL。它不判断你说得对不对，只强制你**说出来**。

三个文件
--------
- `docs/standards/ui-entry-baseline.txt`：存量 testid 快照（一次生成，只增不改；
  删掉某个入口时**不要**从基线里摘 —— 基线是「历史豁免名单」，不是现状清单）。
- `docs/standards/ui-entries.md`：新入口的登记表（`| testid | 受体 | 层 | 判据 |`）。
- 本脚本：只做集合差，不做语义判断。

用法
----
    python scripts/check_ui_entries.py              # 门禁（CI / 本地）
    python scripts/check_ui_entries.py --self-test  # 反向证伪：四种情形各自结论必须正确
    python scripts/check_ui_entries.py --update-baseline   # 人工确认后重建基线

退出码：0 = 全部登记；1 = 存在未登记入口或登记表格式错误。
"""

from __future__ import annotations

import argparse
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "tauri-shell", "src")
BASELINE = os.path.join(ROOT, "docs", "standards", "ui-entry-baseline.txt")
REGISTRY = os.path.join(ROOT, "docs", "standards", "ui-entries.md")

# `data-testid="x"` —— 只认字面量。模板串（``data-testid={`a-${id}`}``）无法静态判全集，
# 由登记表按前缀登记（登记表里写 `a-*` 也算覆盖），见 `declared_prefix_match`。
TESTID_RE = re.compile(r'data-testid="([^"]+)"')
TEMPLATE_RE = re.compile(r"data-testid=\{\s*`([^`]+)`\s*\}")
# 间接字面量：`testId="x"`（组件 prop）、`testid: 'x'`（配置对象）、`testid="x"`（属性）。
# BUG-1267 补 `reingestTestId="x"`：修正归属下沉共享模板后，各面只传锚点 prop，
# 真实 `data-testid` 由 TgCardReingestButton 渲染；扫描器必须认这个 prop，
# 否则登记表里的真实入口被误报 stale、新增入口也不触发 P8/P9。
# 负向后顾 `(?<![-\w])` 排除 `data-testid` 里的 `-testid`，避免与 TESTID_RE 混在一起。
INDIRECT_RE = re.compile(r"(?<![-\w])(?:reingestTestId|testId|testid)\s*[:=]\s*['\"]([^'\"]+)['\"]")
SKIP_DIRS = {"node_modules", "dist", "verify"}


def iter_tsx(root: str):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if name.endswith((".tsx", ".jsx")) and not name.endswith((".test.tsx", ".spec.tsx")):
                yield os.path.join(dirpath, name)


def scan_testids(root: str = SRC) -> tuple[set[str], set[str]]:
    """返回 (字面量 testid 集合〔含间接 prop/对象属性〕, 模板前缀集合)。"""
    literal: set[str] = set()
    prefixes: set[str] = set()
    for path in iter_tsx(root):
        try:
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
        except OSError:
            continue
        literal.update(TESTID_RE.findall(text))
        literal.update(INDIRECT_RE.findall(text))
        for tpl in TEMPLATE_RE.findall(text):
            # `a-${id}` → 前缀 `a-`
            cut = tpl.find("${")
            prefixes.add(tpl[:cut] if cut > 0 else tpl)
    return literal, prefixes


def load_lines(path: str) -> list[str]:
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            out.append(line)
    return out


def load_registry(path: str = REGISTRY) -> tuple[dict[str, str], list[str]]:
    """登记表 → ({testid: 整行}, 格式错误)。

    行格式：`| `tg-hit-row` | 内容气泡 | 承载者 | 受体是这条内容的字节 |`
    表头行（首格为 `testid`）与分隔行（`---`）跳过。
    """
    rows: dict[str, str] = {}
    errors: list[str] = []
    if not os.path.exists(path):
        return rows, [f"登记表不存在：{os.path.relpath(path, ROOT)}"]
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
            line = raw.rstrip("\n")
            if not line.strip().startswith("|"):
                continue
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if len(cells) < 3:
                continue
            head = cells[0].strip("`")
            if head.lower() in ("testid", "") or set(head) <= set("-: "):
                continue
            if not head:
                continue
            # 至少要有「受体」「层」两列有内容
            if len(cells) < 3 or not cells[1] or not cells[2]:
                errors.append(f"登记行缺「受体/层」：{line.strip()}")
                continue
            rows[head] = line.strip()
    return rows, errors


def covered(name: str, baseline: set[str], registry: dict[str, str], prefixes: set[str]) -> bool:
    if name in baseline or name in registry:
        return True
    # 模板入口按前缀登记：`album-*`
    for pre in prefixes:
        if pre and (name.startswith(pre) or pre.startswith(name)):
            return True
    return False


def check() -> int:
    literal, prefixes = scan_testids()
    baseline = set(load_lines(BASELINE))
    registry, reg_errors = load_registry()
    for e in reg_errors:
        print(f"ERROR {e}")

    unregistered = sorted(
        n for n in literal if not covered(n, baseline, registry, prefixes)
    )
    for n in unregistered:
        print(
            f"ERROR 未登记的 UI 入口：data-testid=\"{n}\" —— 在 "
            f"docs/standards/ui-entries.md 加一行「受体 / 层」（P8/P9）"
        )

    # 反向：登记了但代码里已经没有 —— 只告警（可能是本分支新增、主干还没有）
    stale = sorted(k for k in registry if k not in literal and not any(k.startswith(p) for p in prefixes))
    for n in stale:
        print(f"warn  登记表里的 `{n}` 在代码中找不到（入口被删？删了就从登记表移除）")

    print(
        f"check_ui_entries: {len(literal)} 个字面量入口 / 基线 {len(baseline)} / "
        f"登记 {len(registry)} / 未登记 {len(unregistered)}"
    )
    if unregistered or reg_errors:
        print("check_ui_entries: FAIL")
        return 1
    print("check_ui_entries: OK - 所有 UI 入口都已登记受体与层级")
    return 0


def self_test() -> int:
    """反向证伪：四种情形各自必须得到正确结论（不碰真实仓库）。"""
    baseline = {"old-btn"}
    registry = {"new-btn": "| `new-btn` | 内容气泡 | 承载者 | x |"}
    prefixes = {"album-"}
    cases = [
        ("存量豁免", "old-btn", True),
        ("已登记", "new-btn", True),
        ("模板前缀", "album-cover", True),
        ("未登记", "brand-new-btn", False),
    ]
    failed = 0
    for label, name, want in cases:
        got = covered(name, baseline, registry, prefixes)
        if got != want:
            print(f"self-test FAIL: {label} 期望 {want} 实得 {got}")
            failed += 1
        else:
            print(f"self-test ok: {label} → {got}")
    # 扫描器：识别字面量 + 间接 prop/对象属性，忽略模板串；并反向证伪「撤掉间接识别会漏」
    import tempfile

    src = (
        '<div data-testid="lit-one" />\n'
        '<div data-testid={`dyn-${x}`} />\n'
        '<Button testId="via-prop" />\n'
        '<TgCardRow reingestTestId="via-shared-anchor" />\n'
        "{ testid: 'via-object', onClick: noop }\n"
    )
    with tempfile.TemporaryDirectory() as tmp:
        with open(os.path.join(tmp, "A.tsx"), "w", encoding="utf-8") as fh:
            fh.write(src)
        literal, prefs = scan_testids(tmp)
        want = {"lit-one", "via-prop", "via-shared-anchor", "via-object"}
        if literal != want:
            print(f"self-test FAIL: 字面量扫描得到 {literal}，期望 {want}")
            failed += 1
        else:
            print("self-test ok: 字面量 + 间接 prop/对象属性都收")
        if prefs != {"dyn-"}:
            print(f"self-test FAIL: 模板前缀得到 {prefs}")
            failed += 1
        else:
            print("self-test ok: 模板串按前缀收")
        # 反向证伪：旧形态（只扫 data-testid 字面量）必须漏掉三个间接入口，
        # 否则「加了 INDIRECT_RE」是恒绿装饰、撤掉也不会 FAIL。
        old_only = set(TESTID_RE.findall(src))
        if any(x in old_only for x in ("via-prop", "via-shared-anchor", "via-object")):
            print("self-test FAIL: 旧扫描器不该识别间接 testid（反向证伪前提被破坏）")
            failed += 1
        elif not covered("via-prop", set(), {"via-prop": "| `via-prop` | x | y | z |"}, set()):
            print("self-test FAIL: 间接入口无法由登记表覆盖")
            failed += 1
        else:
            print("self-test ok: 撤掉间接识别 ⇒ 两个真实入口重新成为漏检/stale（反向证伪有效）")
    if failed:
        print(f"self-test: FAIL ({failed})")
        return 1
    print("self-test: OK")
    return 0


def update_baseline() -> int:
    literal, _ = scan_testids()
    os.makedirs(os.path.dirname(BASELINE), exist_ok=True)
    header = (
        "# UI 入口基线（存量豁免名单）\n"
        "# 由 `python scripts/check_ui_entries.py --update-baseline` 生成。\n"
        "# 只增不改：入口被删时**不要**从这里摘除 —— 它是历史豁免，不是现状清单。\n"
        "# 新入口请登记到 `docs/standards/ui-entries.md`（受体 / 层），不要加进本文件。\n"
    )
    with open(BASELINE, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(header)
        for name in sorted(literal):
            fh.write(name + "\n")
    print(f"已写入 {len(literal)} 个基线入口 → {os.path.relpath(BASELINE, ROOT)}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="P8/P9：UI 入口登记门禁")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--update-baseline", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if args.update_baseline:
        return update_baseline()
    return check()


if __name__ == "__main__":
    sys.exit(main())
