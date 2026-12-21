#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""文件域夹具隔离门禁（BUG-1389）。

为什么存在：验收脚本把 `POST /api/downloads` 的夹具写进生产受管下载根
（配置项 `download_dir`），脚本异常退出就永久残留，用户打开「文件管理」看到的
全是 `cdn-retry-*`、`bug322ui.bin` 之类的非下载文件。

判据：`tauri-shell/verify/*.cjs` 中任何向 `/api/downloads` 发 POST 的脚本，
文件内必须显式给出 `output_path`（指向临时目录/仓外目录），否则 FAIL。
GET / 仅做 URL 字符串检查的脚本不在范围内。

用法：
    python scripts/check-files-fixture-isolation.py
    python scripts/check-files-fixture-isolation.py --self-test
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERIFY_DIR = ROOT / "tauri-shell" / "verify"

POST_HINT = re.compile(r"['\"]POST['\"]", re.I)


def offenders(text: str) -> list[int]:
    """返回文件内「POST /api/downloads 但缺 output_path」的行号列表（1-based）。"""
    out: list[int] = []
    if "output_path" in text:
        return out
    for m in re.finditer(r"/api/downloads(?=['\"`])", text):
        lo = max(0, m.start() - 220)
        hi = min(len(text), m.end() + 220)
        if POST_HINT.search(text[lo:hi]):
            out.append(text.count("\n", 0, m.start()) + 1)
            break
    return out


def scan() -> list[tuple[Path, list[int]]]:
    bad: list[tuple[Path, list[int]]] = []
    for p in sorted(VERIFY_DIR.glob("*.cjs")):
        lines = offenders(p.read_text(encoding="utf-8", errors="replace"))
        if lines:
            bad.append((p, lines))
    return bad


def self_test() -> int:
    sample_bad = "await fetch(DAEMON + '/api/downloads', { method: 'POST', body: JSON.stringify({ url }) })"
    sample_ok = (
        "await fetch(DAEMON + '/api/downloads', { method: 'POST', "
        "body: JSON.stringify({ url, output_path: tmpDir }) })"
    )
    sample_get = "const r = await fetch(DAEMON + '/api/downloads')"
    checks = [
        ("缺 output_path 的 POST 被拒", bool(offenders(sample_bad))),
        ("带 output_path 的 POST 放行", not offenders(sample_ok)),
        ("GET 列表不误伤", not offenders(sample_get)),
    ]
    failed = 0
    for name, ok in checks:
        print(("PASS " if ok else "FAIL ") + name)
        if not ok:
            failed += 1
    return 1 if failed else 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    bad = scan()
    if bad:
        print("FAIL 夹具未隔离（POST /api/downloads 缺 output_path）：")
        for p, lines in bad:
            print(f"  {p.relative_to(ROOT)}:{lines[0]}")
        return 1
    print(f"PASS 文件域夹具隔离：{len(list(VERIFY_DIR.glob('*.cjs')))} 个 verify 脚本无未隔离下载夹具")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
