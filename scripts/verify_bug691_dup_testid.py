#!/usr/bin/env python3
"""BUG-691 C1/C2/C3：同文件重复 data-testid 的机器可查裁定 + 反向证伪。

判据（见 docs/bugs/BUG-691.md §3）：
  C1 每组重复二选一并写进代码注释：互斥分支保留同名 + 注明分支；真冲突改名唯一化。
  C2 扫描出来的每一组重复，都能在文件头「BUG-691 重复 testid 裁定表」里找到
     同名条目且标注「互斥分支」；找不到即 FAIL。
  C3 反向证伪：把代码改回旧形态（三处同名 / 删裁定表 / 注释当作真实标签）
     必须 FAIL + exit 1，而不是恒绿。

用法：
  python scripts/verify_bug691_dup_testid.py
  python scripts/verify_bug691_dup_testid.py --self-test
"""

from __future__ import annotations

import pathlib
import re
import sys
from collections import defaultdict

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "tauri-shell" / "src"
TAG = re.compile(r'data-testid\s*=\s*"([^"]+)"')
RULING_LINE = re.compile(r"^\s*\*\s*-\s*([A-Za-z0-9_-]+)\s*:")
RULING_HEADER = "BUG-691 重复 testid 裁定表"


def strip_comments(line: str, in_block: bool) -> tuple[str, bool]:
    """剥掉 // 与 /* ... */（含同行跨块、JSX {/* */}），返回代码文本与块注释状态。"""
    out: list[str] = []
    i = 0
    while i < len(line):
        if in_block:
            j = line.find("*/", i)
            if j < 0:
                return "".join(out), True
            i = j + 2
            in_block = False
            continue
        if line.startswith("/*", i):
            in_block = True
            i += 2
            continue
        if line.startswith("//", i) and (i == 0 or line[i - 1] != ":"):
            break
        out.append(line[i])
        i += 1
    return "".join(out), in_block


def scan_text(text: str) -> dict[str, list[int]]:
    """返回 {testid: [行号...]}，只收静态字面量，跳过注释与模板字符串。"""
    found: dict[str, list[int]] = defaultdict(list)
    in_block = False
    for ln, raw in enumerate(text.splitlines(), 1):
        code, in_block = strip_comments(raw, in_block)
        if "`" in code:  # 模板字符串里的 ${...} testid 属动态值，不参与静态裁定
            continue
        m = TAG.search(code)
        if m:
            found[m.group(1)].append(ln)
    return {k: v for k, v in found.items() if len(v) > 1}


def scan_all() -> dict[tuple[str, str], list[int]]:
    groups: dict[tuple[str, str], list[int]] = {}
    for f in sorted(SRC.rglob("*.tsx")):
        rel = f.relative_to(SRC).as_posix()
        for tid, lines in scan_text(f.read_text(encoding="utf-8", errors="replace")).items():
            groups[(rel, tid)] = lines
    return groups


def parse_rulings(text: str) -> set[str]:
    """读文件头裁定表：只认带「互斥分支」字样的条目。"""
    out: set[str] = set()
    head = text.splitlines()[:40]
    if not any(RULING_HEADER in ln for ln in head):
        return out
    for ln in head:
        m = RULING_LINE.match(ln)
        if m and "互斥" in ln:
            out.add(m.group(1))
    return out


def check(groups: dict[tuple[str, str], list[int]], src: pathlib.Path) -> list[str]:
    """返回所有「未裁定」的重复组描述；空列表 = PASS。"""
    missing: list[str] = []
    by_file: dict[str, list[tuple[str, list[int]]]] = defaultdict(list)
    for (rel, tid), lines in groups.items():
        by_file[rel].append((tid, lines))
    for rel, items in by_file.items():
        rulings = parse_rulings((src / rel).read_text(encoding="utf-8", errors="replace"))
        for tid, lines in items:
            if tid not in rulings:
                missing.append(f"  {rel}: {tid} @ {lines} —— 缺「互斥分支」裁定或属真冲突未改名")
    return missing


def self_test() -> int:
    # ① 注释里的 data-testid 必须被跳过；真实两行同名必须被识别
    fake = (
        "/* 旧文档提到 data-testid=\"ghost-id\" */\n"
        "<div data-testid=\"dup-id\">\n"
        "// data-testid=\"dup-id\"\n"
        "<span data-testid=\"dup-id\">\n"
    )
    groups = scan_text(fake)
    if groups != {"dup-id": [2, 4]}:
        print(f"FAIL self-test ①: 注释未剥离或重复未捕获 => {groups}")
        return 1

    # ② 裁定表解析：有表头 + 「互斥」才放行（check 依赖文件 IO，这里直接验证判定式）
    ruling_text = (
        "/* BUG-691 重复 testid 裁定表\n"
        " * - dup-id: A / B 互斥分支，同时只渲染一处。\n"
        " */\n"
    )
    if parse_rulings(ruling_text) != {"dup-id"}:
        print("FAIL self-test ②: 裁定表解析失效")
        return 1
    if parse_rulings("/* no header */\n * - dup-id: 互斥分支\n") != set():
        print("FAIL self-test ②: 无表头的伪裁定被误认")
        return 1
    if "dup-id" in parse_rulings("/* BUG-691 重复 testid 裁定表\n * - dup-id: 待定\n */\n"):
        print("FAIL self-test ②: 未写「互斥」的裁定被误放行")
        return 1

    # ③ 把 VideoPlayer 三处改回同名 ⇒ 必须出现无裁定的重复组（反向证伪有效）
    vp = (SRC / "components/media/VideoPlayer.tsx").read_text(encoding="utf-8")
    reverted = vp.replace('data-testid="player-open-original-fatal"', 'data-testid="player-open-original"')
    reverted = reverted.replace('data-testid="player-open-original-halted"', 'data-testid="player-open-original"')
    back = scan_text(reverted).get("player-open-original", [])
    if len(back) != 3:
        print(f"FAIL self-test ③: 回退后应出现 3 处同名，实测 {back}")
        return 1
    if "player-open-original" in parse_rulings(reverted):
        print("FAIL self-test ③: 回退形态竟有互斥裁定（恒绿风险）")
        return 1

    print("PASS self-test: 注释可剥离 / 裁定表可判 / 回退三处同名必 FAIL（反向证伪有效）")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()

    # 新形态存在：真冲突已唯一化、主备源仍唯一
    vp = (SRC / "components/media/VideoPlayer.tsx").read_text(encoding="utf-8")
    for token in ('data-testid="player-open-original-fatal"', 'data-testid="player-open-original-halted"'):
        if token not in vp:
            print(f"FAIL BUG-691: 唯一化符号缺失 {token}")
            return 1
    sd = (SRC / "components/media/SeriesDetail.tsx").read_text(encoding="utf-8")
    if "altSourceTestId" not in sd or "SRC_TID" not in sd:
        print("FAIL BUG-691: 主/备源唯一化（SRC_TID / altSourceTestId）丢失")
        return 1

    groups = scan_all()
    missing = check(groups, SRC)
    print(f"扫描 {len(list(SRC.rglob('*.tsx')))} 个 tsx，同文件同名静态 testid 共 {len(groups)} 组：")
    for (rel, tid), lines in sorted(groups.items()):
        print(f"  {rel}: {tid} @ {lines}")
    if missing:
        print(f"FAIL BUG-691: {len(missing)} 组未裁定 / 未唯一化")
        for m in missing:
            print(m)
        return 1
    print(f"PASS BUG-691: {len(groups)} 组重复全部有「互斥分支」裁定，真冲突已唯一化")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
