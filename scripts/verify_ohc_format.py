#!/usr/bin/env python3
"""BUG-1196 / OHC schema=3 字节层反向验收（可反向证伪）。

运行：python scripts/verify_ohc_format.py [--fixtures]

强制门：
  1. 静态结构：解析器/写入器存在，路由按 schema 分流，meta 不含业务元数据；
  2. cargo 单测：F01–F11 逐字节夹具 + xxHash64 向量 + 路由层判据必须全绿；
  3. 反向守卫：删除任一夹具或装回「恒 seekable=true / meta 返回 title」必须判红。

真栈 HTTP 门：daemon 不可达时按 BUG-1182 前置契约 SKIP（不冒充 PASS）；
daemon 可达时仍以 cargo 夹具为字节真源，端到端播放由用户在 GUI 终验。
"""

from __future__ import annotations

import argparse
import os
import re
import socket
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OHC_RS = ROOT / "download-engine/crates/orig-media/src/ohc.rs"
ROUTES_RS = ROOT / "download-engine/crates/orig-media/src/routes.rs"

FAILURES: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    status = "PASS" if cond else "FAIL"
    print(f"[{status}] {name}{(' - ' + detail) if detail and not cond else ''}")
    if not cond:
        FAILURES.append(name)


def static_gate() -> None:
    ohc = OHC_RS.read_text(encoding="utf-8") if OHC_RS.exists() else ""
    routes = ROUTES_RS.read_text(encoding="utf-8") if ROUTES_RS.exists() else ""
    check("ohc.rs 存在", bool(ohc))
    check("magic = OHC3\\r\\n\\x1a\\n", "0x4F, 0x48, 0x43, 0x33" in ohc)
    check("parse_ohc_bytes 实现", "pub fn parse_ohc_bytes" in ohc)
    check("build_ohc_bytes 实现", "pub fn build_ohc_bytes" in ohc)
    check("11 类失败码齐全", all(
        v in ohc for v in [
            "BadMagic", "UnsupportedSchema", "UnsupportedMinor", "BadHeaderSize",
            "UnknownFlags", "BadRecordTable", "BadPayloadLayout",
            "TruncatedOrTrailingBytes", "ChecksumMismatch",
            "PayloadHashMismatch", "MediaChecksumMismatch",
        ]
    ))
    check("create_ohc 调用 schema=3 写入器", "crate::ohc::build_ohc_bytes" in routes)
    check("meta/segment 调用 schema=3 解析器", routes.count("crate::ohc::parse_ohc_bytes") >= 2)
    check("segment 对 schema=3 直投 .ohc 自身", "&path_str," in routes)

    m = re.search(r"fn ohc_meta_json_schema3.*?\n}", routes, re.S)
    meta_fn = m.group(0) if m else ""
    check("meta 构造函数存在", bool(meta_fn))
    for key in ["title", "source", "note", "file", "createdAt"]:
        check(f"meta 不返回 {key}", f'"{key}"' not in meta_fn)

    create = re.search(r"pub async fn create_ohc.*?\n}", routes, re.S)
    create_fn = create.group(0) if create else ""
    check("create_ohc 未硬编码 seekable=true", "seekable: true" not in create_fn)
    check("create_ohc 未硬编码 playable", "playable: Some" not in create_fn and "playable: true" not in create_fn)

    # 反向守卫：夹具被删除即判红，防止「源码还在、牙被拔掉」。
    for i in range(1, 12):
        check(f"F{i:02d} 夹具存在", f"fn f{i:02d}_" in ohc)


def cargo_gate() -> None:
    proc = subprocess.run(
        ["cargo", "test", "-p", "orig-media", "ohc", "--lib"],
        cwd=ROOT / "download-engine",
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=900,
    )
    out = proc.stdout
    tail = "\n".join(out.strip().splitlines()[-12:])
    check("cargo test -p orig-media ohc exit 0", proc.returncode == 0, tail)
    check("cargo 汇总 0 failed", re.search(r"test result: ok\..*0 failed", out) is not None, tail)
    for i in range(1, 12):
        check(f"F{i:02d} 运行通过", re.search(rf"f{i:02d}_[a-z_]+ \.\.\. ok", out) is not None)
    check("xxHash64 参考向量通过", "xxhash64_matches_reference_vectors ... ok" in out)
    check("meta 无业务元数据单测通过", "schema3_meta_never_exposes_business_fields ... ok" in out)
    check("id 穿越单测通过", "ohc_id_rejects_traversal_and_accepts_uuid_shape ... ok" in out)


def daemon_preflight() -> None:
    port = int(os.environ.get("ORIG_DAEMON_PORT", "19786"))
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1.5):
            reachable = True
    except OSError:
        reachable = False
    if reachable:
        print(f"[INFO] daemon 127.0.0.1:{port} 可达；字节真源仍以 cargo 夹具为准，GUI 播放由用户终验")
    else:
        print(f"[SKIP] daemon 127.0.0.1:{port} 不可达：按 BUG-1182 前置契约跳过 HTTP 门（静态 + cargo 门已强制）")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--fixtures", action="store_true", help="兼容规格 §7.2 的命令形状；夹具由 cargo test 执行")
    parser.parse_args()
    static_gate()
    cargo_gate()
    daemon_preflight()
    if FAILURES:
        print(f"VERIFY_OHC_FORMAT FAIL {len(FAILURES)}: {', '.join(FAILURES)}")
        return 1
    print("VERIFY_OHC_FORMAT PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
