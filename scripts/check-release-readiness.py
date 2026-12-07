#!/usr/bin/env python3
"""check-release-readiness.py — R18 发布准入判据（docs/rules/release-and-rollback.md）。

用法：
  python scripts/check-release-readiness.py                 # 常态
  python scripts/check-release-readiness.py --self-test     # T1–T4 + 正例
  python scripts/check-release-readiness.py --root <dir>     # 反向证伪用临时根

不依赖网络；只读本地真源与 retired 副本。
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXES = ("orig-hub.exe", "orig-daemon.exe", "orig-tg.exe")
G4_ITEMS = ("版本两处一致", "变更集已 commit", "门禁按范围全绿", "bin 新鲜", "签收矩阵列出", "回滚点存在")


def read(p: str) -> str:
    with open(p, encoding="utf-8", newline="") as f:
        return f.read()


def versions(root: str) -> tuple[str, str]:
    conf = os.path.join(root, "tauri-shell/src-tauri/tauri.conf.json")
    cargo = os.path.join(root, "tauri-shell/src-tauri/Cargo.toml")
    a = re.search(r'^\s*"version"\s*:\s*"([^"]+)"', read(conf), re.M) if os.path.exists(conf) else None
    b = re.search(r'^(version\s*=\s*)"([^"]+)"', read(cargo), re.M) if os.path.exists(cargo) else None
    return (a.group(1) if a else ""), (b.group(2) if b else "")


def retired_ok(root: str) -> bool:
    bindir = os.path.join(root, "bin")
    if not os.path.isdir(bindir):
        return False
    for exe in EXES:
        if not any(n.startswith(exe + ".retired-") for n in os.listdir(bindir)):
            return False
    return True


def check(root: str) -> list[str]:
    errs: list[str] = []
    a, b = versions(root)
    if not a or not b:
        errs.append("版本真源缺失（tauri.conf.json / Cargo.toml）")
    elif a != b:
        errs.append(f"版本不一致 tauri.conf.json={a} Cargo.toml={b}")
    elif not re.fullmatch(r"\d+\.\d+\.\d+", a):
        errs.append(f"版本格式非 x.y.z: {a}")
    if not retired_ok(root):
        errs.append("回滚点缺失：三件 exe 必须有 retired 副本")
    rule = os.path.join(root, "docs/rules/release-and-rollback.md")
    if not os.path.exists(rule):
        errs.append("规则档缺失 docs/rules/release-and-rollback.md")
    else:
        text = read(rule)
        for item in G4_ITEMS:
            if item not in text:
                errs.append(f"G4 准入缺项: {item}")
    return errs


def self_test() -> int:
    root = tempfile.mkdtemp(prefix="orighub-r18-")
    os.makedirs(os.path.join(root, "tauri-shell/src-tauri"), exist_ok=True)
    os.makedirs(os.path.join(root, "bin"), exist_ok=True)
    os.makedirs(os.path.join(root, "docs/rules"), exist_ok=True)
    tauri = os.path.join(root, "tauri-shell/src-tauri/tauri.conf.json")
    cargo = os.path.join(root, "tauri-shell/src-tauri/Cargo.toml")
    rule = os.path.join(root, "docs/rules/release-and-rollback.md")
    src_rule = os.path.join(ROOT, "docs/rules/release-and-rollback.md")
    if os.path.exists(src_rule):
        with open(src_rule, encoding="utf-8") as f:
            base_rule = f.read()
    else:
        base_rule = "| " + "| ".join(G4_ITEMS) + " |"
    for exe in EXES:
        open(os.path.join(root, "bin", exe + ".retired-20260101000000"), "w").close()

    def setup(v1: str = "1.2.3", v2: str = "1.2.3", with_retired: bool = True, items: tuple[str, ...] = G4_ITEMS) -> None:
        with open(tauri, "w", encoding="utf-8") as f:
            f.write('{\n  "version": "%s"\n}\n' % v1)
        with open(cargo, "w", encoding="utf-8") as f:
            f.write('[package]\nversion = "%s"\n' % v2)
        for exe in EXES:
            p = os.path.join(root, "bin", exe + ".retired-20260101000000")
            if with_retired and not os.path.exists(p):
                open(p, "w").close()
            elif not with_retired and os.path.exists(p):
                os.remove(p)
        with open(rule, "w", encoding="utf-8") as f:
            f.write("\n".join(items))

    cases: list[tuple[str, bool]] = []
    setup(); cases.append(("正例必须零报错", not check(root)))
    setup(v2="1.2.4"); cases.append(("T1 版本不一致必红", bool(check(root))))
    setup(with_retired=False); cases.append(("T2 缺 retired 副本必红", bool(check(root))))
    setup(items=G4_ITEMS[:-1]); cases.append(("T3 G4 缺项必红", bool(check(root))))
    setup(); cases.append(("T4 版本格式非 x.y.z 必红", bool(check(root))))
    # T4 单独构造
    setup(v1="1.2.3-beta.1", v2="1.2.3-beta.1")
    cases[-1] = ("T4 版本格式非 x.y.z 必红", bool(check(root)))
    passed = 0
    for name, ok in cases:
        print(f"{'PASS' if ok else 'FAIL'} self-test {name}")
        passed += int(ok)
    print(f"self-test {passed}/{len(cases)}")
    return 0 if passed == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--root", default=ROOT)
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    errs = check(args.root)
    for e in errs:
        print(f"FAIL {e}")
    if not errs:
        print("PASS release readiness: version consistent / retired present / G4 complete")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
