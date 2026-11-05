#!/usr/bin/env python3
"""BUG-807 批次 2 / D2-C 的 S2：合库彩排 + 先红后绿 + 反向证伪。

真实库全程只读：先用 SQLite backup API 把两份库做成一致快照到 `%TEMP%`，
所有 `--apply` / 变异都落在副本上。停机窗口里对真实库执行的同一条
`merge_tg_into_media_store.py --apply`，其逻辑在这里先跑一遍并被证伪过。

判据：
  R1 先红：未合库的副本，`merge_tg_into_media_store.py` 与
           `check_single_media_store.py` 都必须 FAIL。
  R2 反向证伪：旧库对 `SELECT source_key FROM media_series WHERE id=?` 无行
              ⇒ `enqueue_cache_task_core` 必回 404 `series N not found`；
              新库同一 SQL 有非空归集键 ⇒ 可解析。
  G1 合库：对副本 `--apply` 必须 PASS。
  G2 后绿：两道门禁对合库后的副本都必须 PASS。
  C1 TG 域 7 张表逐表合入；C2 媒体表行数零改动；
  C3 app_setting 逐键值零改动；C4 AUTOINCREMENT 主键上界跟进。
  --teeth：合库后故意删一张 TG 表 / 清空归集键，门禁必须重新判红。

用法：
    python scripts/verify_d2c_merge.py
    python scripts/verify_d2c_merge.py --teeth

退出码：0 = PASS，1 = FAIL。
"""

from __future__ import annotations

import argparse
import os
import pathlib
import shutil
import sqlite3
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MERGE = ROOT / "scripts" / "merge_tg_into_media_store.py"
STORE = ROOT / "scripts" / "check_single_media_store.py"

TG_TABLES = [
    "cache_task",
    "cache_task_item_wall",
    "dialog_cache",
    "media_message",
    "monitor_filter",
    "monitored_channel",
    "sync_cursor",
]
MEDIA_TABLES = [
    "media_series",
    "media_series_removed",
    "media_series_tag",
    "media_episode",
    "media_episode_removed",
    "media_episode_image",
    "media_episode_source",
    "media_episode_skip_segment",
    "media_item",
    "media_item_tag",
    "media_blob",
    "media_tag",
    "media_publish",
]
AUTOINCREMENT_TABLES = ["cache_task", "monitor_filter"]


def data_dir() -> pathlib.Path:
    if os.environ.get("ORIG_HUB_DATA_DIR"):
        return pathlib.Path(os.environ["ORIG_HUB_DATA_DIR"])
    appdata = os.environ.get("APPDATA") or str(pathlib.Path.home() / "AppData" / "Roaming")
    return pathlib.Path(appdata) / "com.origadmin.orighub"


def ro(p: pathlib.Path) -> sqlite3.Connection:
    return sqlite3.connect("file:" + str(p).replace("\\", "/") + "?mode=ro", uri=True, timeout=10)


def count(con: sqlite3.Connection, table: str) -> int:
    return int(con.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0])


def run(script: pathlib.Path, *args: str, expect: int) -> bool:
    proc = subprocess.run([sys.executable, str(script), *args], capture_output=True, text=True)
    ok = proc.returncode == expect
    print(
        f"  {'PASS' if ok else 'FAIL'} {script.name} {' '.join(args)}: "
        f"rc={proc.returncode} (期望 {expect})"
    )
    if not ok:
        print("    " + (proc.stdout or proc.stderr).strip().replace("\n", "\n    ")[-1200:])
    return ok


def snapshot(src: pathlib.Path, dst: pathlib.Path) -> None:
    s = sqlite3.connect("file:" + str(src).replace("\\", "/") + "?mode=ro", uri=True, timeout=15)
    d = sqlite3.connect(str(dst))
    try:
        s.backup(d)
    finally:
        d.close()
        s.close()


def make_tmp() -> pathlib.Path:
    tmp = pathlib.Path(os.environ.get("TEMP") or "/tmp") / "orighub_d2c_rehearsal"
    if tmp.exists():
        shutil.rmtree(tmp)
    (tmp / "tg").mkdir(parents=True)
    (tmp / "media").mkdir(parents=True)
    return tmp


def filing_key(con: sqlite3.Connection, sid: int) -> str | None:
    row = con.execute("SELECT source_key FROM media_series WHERE id = ?", (sid,)).fetchone()
    return row[0] if row else None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true", help="额外做反向变异证伪")
    args = ap.parse_args()

    print("== verify_d2c_merge (BUG-807 批次 2 / D2-C；真实库只读) ==")
    real = data_dir()
    legacy_real, target_real = real / "tg" / "store.db", real / "media" / "media_library.db"
    if not legacy_real.is_file() or not target_real.is_file():
        print(f"FAIL 库文件缺失：{legacy_real} / {target_real}")
        return 1

    tmp = make_tmp()
    legacy, target = tmp / "tg" / "store.db", tmp / "media" / "media_library.db"
    snapshot(legacy_real, legacy)
    snapshot(target_real, target)
    print(f"副本：{tmp}")

    with ro(target) as tc, ro(legacy) as lc:
        before_media = {t: count(tc, t) for t in MEDIA_TABLES}
        before_settings = dict(tc.execute("SELECT key, value FROM app_setting ORDER BY key"))
        before_tg = {t: count(lc, t) for t in TG_TABLES}
        sid = int(
            tc.execute(
                "SELECT id FROM media_series WHERE source_key IS NOT NULL "
                "AND trim(source_key) <> '' ORDER BY id DESC LIMIT 1"
            ).fetchone()[0]
        )
        new_key, old_key = filing_key(tc, sid), filing_key(lc, sid)
    print(f"被测 seriesId={sid} 新库归集键={new_key!r} 旧库={old_key!r}")

    failures: list[str] = []

    # R1 先红
    print("R1 先红（未合库副本必须判红）")
    if not run(MERGE, "--data-dir", str(tmp), expect=1):
        failures.append("R1a 未合库时合库判据没有判红")
    if not run(STORE, "--data-dir", str(tmp), expect=1):
        failures.append("R1b 未合库时单一库门禁没有判红")

    # R2 反向证伪
    print("R2 反向证伪（旧库必 404，新库必可解析）")
    r2 = bool(new_key) and old_key is None
    print(f"  {'PASS' if r2 else 'FAIL'} 旧库无行 ⇒ 404 series {sid} not found；新库有非空归集键")
    if not r2:
        failures.append("R2 反向证伪不成立")

    # G1 合库
    print("G1 对副本合库")
    if not run(MERGE, "--apply", "--data-dir", str(tmp), expect=0):
        failures.append("G1 合库失败")

    # G2 后绿
    print("G2 后绿（合库后两道门禁必须 PASS）")
    if not run(MERGE, "--data-dir", str(tmp), expect=0):
        failures.append("G2a 合库后合库判据仍红")
    if not run(STORE, "--data-dir", str(tmp), expect=0):
        failures.append("G2b 合库后单一库门禁仍红")

    with ro(target) as tc, ro(legacy) as lc:
        after_media = {t: count(tc, t) for t in MEDIA_TABLES}
        after_settings = dict(tc.execute("SELECT key, value FROM app_setting ORDER BY key"))
        after_tg = {t: count(tc, t) for t in TG_TABLES}
        c1 = all(after_tg[t] >= before_tg[t] for t in TG_TABLES)
        c2 = after_media == before_media
        c3 = after_settings == before_settings
        c4 = all(
            tc.execute(f'SELECT coalesce(max(id), 0) FROM "{t}"').fetchone()[0]
            >= lc.execute(f'SELECT coalesce(max(id), 0) FROM "{t}"').fetchone()[0]
            for t in AUTOINCREMENT_TABLES
        )
    print("C1 TG 域逐表合入:", "PASS" if c1 else "FAIL", after_tg)
    print("C2 媒体表零改动  :", "PASS" if c2 else "FAIL")
    print("C3 app_setting 零改动:", "PASS" if c3 else "FAIL")
    print("C4 主键上界跟进  :", "PASS" if c4 else "FAIL")
    for tag, ok in (("C1", c1), ("C2", c2), ("C3", c3), ("C4", c4)):
        if not ok:
            failures.append(f"{tag} 不成立")

    if args.teeth:
        print("--teeth 反向变异（门禁必须有牙齿）")
        # M1：故意删掉一张 TG 表的合入结果 ⇒ 两道门禁必须重新判红。
        with sqlite3.connect(str(target)) as mut:
            mut.execute("DELETE FROM media_message")
            mut.commit()
        m1 = run(MERGE, "--data-dir", str(tmp), expect=1) and run(
            STORE, "--data-dir", str(tmp), expect=1
        )
        if not m1:
            failures.append("M1 少合一张表时门禁没有判红")
        # M2：清空归集键 ⇒ 单一库门禁必须判红（即使行数全对）。
        # 先用备份把 media_message 补回来，避免 M1 掩盖 M2。
        snapshot(target_real, target)
        with sqlite3.connect(str(target)) as mut:
            for t in TG_TABLES:
                cols = [r[1] for r in mut.execute(f'PRAGMA table_info("{t}")')]
                cl = ", ".join(f'"{c}"' for c in cols)
                mk = ", ".join("?" for _ in cols)
                lc2 = ro(legacy)
                rows = lc2.execute(f'SELECT {cl} FROM "{t}"').fetchall()
                lc2.close()
                mut.executemany(f'INSERT OR IGNORE INTO "{t}" ({cl}) VALUES ({mk})', rows)
            mut.execute("UPDATE media_series SET source_key = NULL")
            mut.commit()
        m2 = run(STORE, "--data-dir", str(tmp), expect=1)
        if not m2:
            failures.append("M2 归集键全空时门禁没有判红")

    print()
    if failures:
        for f in failures:
            print(f"  - {f}")
        print(f"verify_d2c_merge: FAIL ({len(failures)})")
        return 1
    print("verify_d2c_merge: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
