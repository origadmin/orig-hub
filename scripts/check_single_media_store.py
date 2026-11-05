#!/usr/bin/env python3
"""BUG-807 批次 2 / D2-C 门禁：入库任务域与媒体库必须是同一个库文件。

背景（2026-11-06 用户报「筛选入库 -> series 1021 not found」）：
D2-B 把媒体主数据迁进 `<data>/media/media_library.db` 并把旧库媒体行清零，
但 `/api/tg/cache/tasks` 的注册面、消费者与 `AppState.store` 仍留在
`<data>/tg/store.db`。同一次操作「读新库、写旧库」⇒ `series_filing_key(1021)`
查不到行 ⇒ 404 `series 1021 not found`。分项判据（旧库清零 / 新库 4459 行）
全绿、组合功能不可用，是 `docs/standards/dev.md §8` 第 5 条禁止的假绿。

本门禁钉死两件事：
  静态：daemon 注入给 orig-tg 的 ORIG_TG_DB 默认值必须指向 daemon 自有媒体库；
  实测：两个库里的 TG 域行数一致（合库后），媒体主数据只在新库。

用法：
    python scripts/check_single_media_store.py              # 静态 + 实测
    python scripts/check_single_media_store.py --static     # 只跑静态
    python scripts/check_single_media_store.py --teeth      # 反向证伪：故意改错源码必 FAIL

退出码：0 = PASS，1 = FAIL（任何一项不满足）。
"""

from __future__ import annotations

import argparse
import os
import pathlib
import re
import sqlite3
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
STATE_RS = ROOT / "download-engine" / "crates" / "orig-daemon" / "src" / "state.rs"

# 与 orig-media/src/schema.rs::TG_TABLES 逐字一致；新增表必须两处同步。
TG_TABLES = [
    "cache_task",
    "cache_task_item_wall",
    "dialog_cache",
    "media_message",
    "monitor_filter",
    "monitored_channel",
    "sync_cursor",
]

WANT_DEFAULT = 'data_dir.join("media/media_library.db")'
BAD_DEFAULT = 'data_dir.join("tg/store.db")'


def default_data_dir() -> pathlib.Path:
    if os.environ.get("ORIG_HUB_DATA_DIR"):
        return pathlib.Path(os.environ["ORIG_HUB_DATA_DIR"])
    appdata = os.environ.get("APPDATA") or str(pathlib.Path.home() / "AppData" / "Roaming")
    return pathlib.Path(appdata) / "com.origadmin.orighub"


def tg_db_path_body(source: str) -> str:
    """取 `fn tg_db_path` 的函数体（到下一个 `fn`/`}` 区块边界为止，足够定位默认路径）。"""
    m = re.search(r"fn\s+tg_db_path\s*\([^)]*\)\s*->\s*PathBuf\s*\{", source)
    if not m:
        raise RuntimeError("找不到 fn tg_db_path")
    start = m.end()
    tail = source[start:]
    # 到第一个独立成行的 '}' 为止（该函数体无嵌套大括号）
    end = tail.find("\n}")
    if end < 0:
        raise RuntimeError("tg_db_path 函数体未闭合")
    return tail[:end]


def static_check(source: str) -> list[str]:
    errs: list[str] = []
    try:
        body = tg_db_path_body(source)
    except RuntimeError as e:
        return [str(e)]
    if WANT_DEFAULT not in body:
        errs.append(f"ORIG_TG_DB 默认值未指向 daemon 自有媒体库（缺 {WANT_DEFAULT}）")
    if BAD_DEFAULT in body:
        errs.append("ORIG_TG_DB 默认值仍指向 tg/store.db（库分裂未清零）")
    if 'std::env::var("ORIG_TG_DB")' not in body:
        errs.append("ORIG_TG_DB 显式覆盖丢失（用户自定义库路径必须继续生效）")
    return errs


def ro_connect(p: pathlib.Path) -> sqlite3.Connection:
    uri = "file:" + str(p).replace("\\", "/") + "?mode=ro"
    return sqlite3.connect(uri, uri=True, timeout=5)


def count(con: sqlite3.Connection, table: str) -> int | None:
    row = con.execute(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone()
    if not row or not row[0]:
        return None
    return int(con.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0])


def live_check(data_dir: pathlib.Path) -> tuple[list[str], list[str]]:
    errs: list[str] = []
    facts: list[str] = []
    legacy = data_dir / "tg" / "store.db"
    target = data_dir / "media" / "media_library.db"
    if not legacy.is_file() or not target.is_file():
        return [f"库文件缺失：legacy={legacy} target={target}"], facts
    with ro_connect(legacy) as lc, ro_connect(target) as tc:
        facts.append(f"legacy={legacy} target={target}")
        for t in TG_TABLES:
            a, b = count(lc, t), count(tc, t)
            facts.append(f"TG 域 {t}: legacy={a} target={b}")
            if a is None or b is None:
                errs.append(f"TG 域表 {t} 在某一侧不存在（表集合分裂）")
            elif b < a:
                errs.append(f"TG 域 {t} 未合库：target={b} < legacy={a}")
        ls, ts = count(lc, "media_series"), count(tc, "media_series")
        facts.append(f"媒体主数据 media_series: legacy={ls} target={ts}")
        if not ts:
            errs.append("daemon 自有库里 media_series 为空（媒体主数据不在新库）")
        keys = int(
            tc.execute(
                "SELECT count(*) FROM media_series "
                "WHERE source_key IS NOT NULL AND trim(source_key) <> ''"
            ).fetchone()[0]
        )
        facts.append(f"media_series 非空归集键: {keys}/{ts}")
        if not keys:
            errs.append("media_series 归集键全空（入库面 seriesId 解析必然失败）")
        da = lc.execute(
            "SELECT value FROM app_setting WHERE key='download_dir'"
        ).fetchone()
        db = tc.execute(
            "SELECT value FROM app_setting WHERE key='download_dir'"
        ).fetchone()
        facts.append(f"download_dir: legacy={da} target={db}")
        if da != db:
            errs.append("下载根配置在两库之间漂移（字节位置会失联，BUG-420/421 同型）")
    return errs, facts


def teeth() -> bool:
    """反向证伪：把默认值改回旧库 / 删掉真默认值，静态判据必须 FAIL。"""
    src = STATE_RS.read_text(encoding="utf-8")
    mutants = [
        src.replace(WANT_DEFAULT, BAD_DEFAULT),
        src.replace(WANT_DEFAULT, 'data_dir.join("media/other.db")'),
    ]
    for i, mut in enumerate(mutants, 1):
        if mut == src:
            print(f"  teeth {i}: MUTATION-NOT-APPLIED")
            return False
        errs = static_check(mut)
        if not errs:
            print(f"  teeth {i}: 变异体仍判 PASS（门禁没有牙齿）")
            return False
        print(f"  teeth {i}: 变异体按预期 FAIL -> {errs[0]}")
    # 真实源码必须 PASS（否则是恒红门禁）
    if static_check(src):
        print("  teeth 0: 真实源码未 PASS（恒红门禁）")
        return False
    print("  teeth 0: 真实源码 PASS")
    return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--static", action="store_true", help="只跑静态判据")
    ap.add_argument("--teeth", action="store_true", help="反向证伪（变异体必须 FAIL）")
    ap.add_argument("--data-dir", default=None, help="覆盖数据目录")
    args = ap.parse_args()

    print("== check_single_media_store (BUG-807 批次 2 / D2-C) ==")
    errs: list[str] = []
    src = STATE_RS.read_text(encoding="utf-8")
    errs += static_check(src)
    print(f"静态: {'FAIL' if errs else 'PASS'}")
    for e in errs:
        print(f"  - {e}")

    if not args.static and not args.teeth:
        data_dir = pathlib.Path(args.data_dir) if args.data_dir else default_data_dir()
        live_errs, facts = live_check(data_dir)
        print(f"实测: {'FAIL' if live_errs else 'PASS'} ({data_dir})")
        for f in facts:
            print(f"  . {f}")
        for e in live_errs:
            print(f"  - {e}")
        errs += live_errs

    if args.teeth:
        ok = teeth()
        print(f"验牙: {'PASS' if ok else 'FAIL'}")
        if not ok:
            errs.append("反向证伪失败：门禁无牙齿")

    verdict = "FAIL" if errs else "PASS"
    print(f"check_single_media_store: {verdict}")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
