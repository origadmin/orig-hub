#!/usr/bin/env python3
"""交付守门（BUG-589）：bin/ 产物新鲜度检查。

回答一个问题：**改动送达了吗？** bin/ 里的壳与引擎副本是编译期内嵌产物
（tauri.conf.json frontendDist=../dist；sidecar 由 sync-sidecars 复制），
源码改动后不重打壳/不同步，改动就只活在 dev 页 —— 「改了相当于没改」。

判据（mtime 单向比较，零主观）：
  - bin/orig-hub.exe      必须 ≥ tauri-shell/{src/**,index.html,package.json,
                            src-tauri/src/**,src-tauri/tauri.conf.json} 全部文件；
  - bin/orig-daemon.exe   必须 ≥ download-engine/crates/** 全部 *.rs；
  - bin/orig-tg.exe       同上（同一真源，四处副本之一）。

用法：python scripts/check-delivery.py
Exit: 0 = PASS（产物新鲜）；1 = FAIL（列陈旧产物与领先它的最新源文件）；
      2 = bin/ 缺产物（从未交付过）。
"""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
BIN = REPO / "bin"

SHELL_SRC = [
    REPO / "tauri-shell" / "src",
    REPO / "tauri-shell" / "index.html",
    REPO / "tauri-shell" / "package.json",
    REPO / "tauri-shell" / "src-tauri" / "src",
    REPO / "tauri-shell" / "src-tauri" / "tauri.conf.json",
]
ENGINE_SRC = REPO / "download-engine" / "crates"

CHECKS = [
    ("bin/orig-hub.exe", SHELL_SRC, ("*.ts", "*.tsx", "*.css", "*.json", "*.html", "*.rs")),
    ("bin/orig-daemon.exe", [ENGINE_SRC], ("*.rs",)),
    ("bin/orig-tg.exe", [ENGINE_SRC], ("*.rs",)),
]


def newest_source(roots, patterns):
    """返回 (mtime, path)：roots 下匹配任一 pattern 的最新文件。"""
    best = (0.0, None)
    for root in roots:
        if root.is_file():
            st = root.stat()
            if st.st_mtime > best[0]:
                best = (st.st_mtime, root)
            continue
        if not root.is_dir():
            continue
        for pat in patterns:
            for p in root.rglob(pat):
                if p.is_file():
                    st = p.stat()
                    if st.st_mtime > best[0]:
                        best = (st.st_mtime, p)
    return best


def fmt(ts: float) -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(ts))


def boundary_gate() -> int:
    """BUG-803 / BUG-807：交付链守住模块边界目标态。

    `--strict` 曾是人工验证开关；D2-B 之后目标态已达成（orig-tg 媒体路由=0、
    ffmpeg-spawn=0、daemon 注册媒体端点），继续用宽松模式等于允许把越权代码
    悄悄装回去。这里切成默认，让「回归」在交付链上直接判红。
    """
    r = subprocess.run(
        [sys.executable, str(REPO / "scripts" / "check-module-boundary.py"), "--strict"],
        capture_output=True, text=True,
    )
    print(r.stdout.strip())
    if r.stderr.strip():
        print(r.stderr.strip())
    if r.returncode != 0:
        print("FAIL check-delivery: 模块边界门禁未通过")
        return 1
    return 0


def main() -> int:
    failures = 0
    missing = 0
    failures += boundary_gate()
    for artifact, roots, patterns in CHECKS:
        art = REPO / artifact
        if not art.is_file():
            print(f"FAIL {artifact}: 不存在（从未交付过，先跑 scripts/deliver.sh）")
            missing += 1
            continue
        art_mtime = art.stat().st_mtime
        src_mtime, src_path = newest_source(roots, patterns)
        if src_path is None:
            print(f"WARN {artifact}: 无可比源文件，跳过")
            continue
        if src_mtime > art_mtime:
            lag = int(src_mtime - art_mtime)
            print(
                f"FAIL {artifact}: 产物 {fmt(art_mtime)} 落后最新源码 "
                f"{fmt(src_mtime)}（{src_path.relative_to(REPO)}，滞后 {lag}s）"
                f" —— 改动未送达，先跑 scripts/deliver.sh"
            )
            failures += 1
        else:
            print(f"PASS {artifact}: {fmt(art_mtime)}（≥ 最新源码 {fmt(src_mtime)}）")

    if failures or missing:
        print(f"\ncheck-delivery: FAIL（陈旧 {failures}，缺失 {missing}）")
        return 1
    print("\ncheck-delivery: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
