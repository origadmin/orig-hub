#!/usr/bin/env python3
"""BUG-807 批次 2 / D2-C：把旧 TG 流水表合入 daemon 自有媒体库（一次性，停机窗口内）。

为什么必须做
------------
D2-B 把媒体主数据迁进 `<data>/media/media_library.db`，并把旧库 `<data>/tg/store.db`
的 13 张媒体表清零；`transfer.rs::snapshot_into` 还 DROP 了新库里的 TG 域表。
但 daemon 侧 `Store::open` 会 `CREATE TABLE IF NOT EXISTS` 把这 7 张表重建为**空表**，
`/api/tg/cache/tasks` 的注册面、消费者与 `AppState.store` 又仍留在旧库 ——
于是「筛选入库」读 daemon 新库、写 orig-tg 旧库 ⇒ `series_filing_key(1021)` 查不到行
⇒ 404 `series 1021 not found`（分项判据全绿、组合功能不可用的假绿）。

D2-C 把 `orig-daemon/src/state.rs::tg_db_path()` 的默认值改为同一个 `media_library.db`。
此后 orig-tg 从新库读 TG 流水，若不把旧库 7 张表合入，频道 / 消息 / 监控 / 任务历史
会整体消失，`cache_task legacy=183 / new=0` 的分裂也没有归零。

安全约束
--------
* 默认只做只读核查（`--verify`），必须显式 `--apply` 才写用户数据。
* `--apply` 前拒绝任何 release/dev 端口在听（socket 连接是真判据，不用进程名猜）。
* 写前把两个库文件（含 -wal / -shm）备份到 `<data>/backup/d2c-<时间戳>/`。
* 只对 7 张 TG 域表做 `INSERT OR IGNORE`；绝不 DELETE / DROP / 改媒体表 / 改 app_setting。
* 合库后逐表行数、媒体表行数、`app_setting` 逐键值、`sqlite_sequence` 复核；
  任一不符即 rollback，备份保留。

用法：
    python scripts/merge_tg_into_media_store.py                    # 只读复核（合库前必 FAIL）
    python scripts/merge_tg_into_media_store.py --precheck         # 只核表结构，不判行数
    python scripts/merge_tg_into_media_store.py --apply            # 停机窗口内合库

退出码：0 = PASS，1 = FAIL。
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import pathlib
import shutil
import socket
import sqlite3
import sys

# 与 orig-media/src/schema.rs::TG_TABLES、check_single_media_store.py 逐字一致。
TG_TABLES = [
    "cache_task",
    "cache_task_item_wall",
    "dialog_cache",
    "media_message",
    "monitor_filter",
    "monitored_channel",
    "sync_cursor",
]

# AUTOINCREMENT 表：显式插入 id 后 sqlite_sequence 会自动跟进，这里再兜一次。
AUTOINCREMENT_TABLES = ["cache_task", "monitor_filter"]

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

LISTEN_PORTS = (19786, 19787, 29786, 29787)


def default_data_dir() -> pathlib.Path:
    if os.environ.get("ORIG_HUB_DATA_DIR"):
        return pathlib.Path(os.environ["ORIG_HUB_DATA_DIR"])
    appdata = os.environ.get("APPDATA") or str(pathlib.Path.home() / "AppData" / "Roaming")
    return pathlib.Path(appdata) / "com.origadmin.orighub"


def ro_connect(p: pathlib.Path) -> sqlite3.Connection:
    return sqlite3.connect("file:" + str(p).replace("\\", "/") + "?mode=ro", uri=True, timeout=5)


def rw_connect(p: pathlib.Path) -> sqlite3.Connection:
    return sqlite3.connect(str(p), timeout=15)


def table_names(con: sqlite3.Connection) -> set[str]:
    return {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def columns(con: sqlite3.Connection, table: str) -> list[str]:
    return [r[1] for r in con.execute(f'PRAGMA table_info("{table}")')]


def count(con: sqlite3.Connection, table: str) -> int:
    return int(con.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0])


def settings(con: sqlite3.Connection) -> dict[str, str]:
    return dict(con.execute("SELECT key, value FROM app_setting ORDER BY key").fetchall())


def listening_ports() -> list[int]:
    out: list[int] = []
    for port in LISTEN_PORTS:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.4)
            if s.connect_ex(("127.0.0.1", port)) == 0:
                out.append(port)
    return out


def precheck(legacy: pathlib.Path, target: pathlib.Path) -> tuple[list[str], list[str]]:
    errs: list[str] = []
    facts: list[str] = []
    if not legacy.is_file() or not target.is_file():
        return [f"库文件缺失：legacy={legacy} target={target}"], facts
    with ro_connect(legacy) as lc, ro_connect(target) as tc:
        ln, tn = table_names(lc), table_names(tc)
        for t in TG_TABLES:
            if t not in ln or t not in tn:
                errs.append(f"TG 域表 {t} 在某一侧不存在（表集合分裂）")
                continue
            lcols, tcols = columns(lc, t), columns(tc, t)
            if lcols != tcols:
                errs.append(f"TG 域表 {t} 列名/列序不一致，拒绝盲目 INSERT：legacy={lcols} target={tcols}")
                continue
            a, b = count(lc, t), count(tc, t)
            facts.append(f"{t}: legacy={a} target={b}")
        ls, ts = settings(lc), settings(tc)
        if ls.get("download_dir") != ts.get("download_dir"):
            errs.append("download_dir 在两库间漂移（字节位置会失联，BUG-420/421 同型）")
        facts.append(f"download_dir: legacy={ls.get('download_dir')} target={ts.get('download_dir')}")
        facts.append(f"app_setting 逐键值一致: {ls == ts}")
        facts.append(f"media_series: legacy={count(lc, 'media_series')} target={count(tc, 'media_series')}")
    return errs, facts


def verify(legacy: pathlib.Path, target: pathlib.Path) -> tuple[list[str], list[str]]:
    errs, facts = precheck(legacy, target)
    if errs:
        return errs, facts
    with ro_connect(legacy) as lc, ro_connect(target) as tc:
        for t in TG_TABLES:
            a, b = count(lc, t), count(tc, t)
            if b < a:
                errs.append(f"TG 域 {t} 未合库：target={b} < legacy={a}")
        if not count(tc, "media_series"):
            errs.append("daemon 自有库 media_series 为空（媒体主数据丢失）")
        if count(lc, "media_series") != 0:
            errs.append("旧库仍有媒体主数据（D2-B 清零判据被回写污染）")
        for t in AUTOINCREMENT_TABLES:
            lmax = lc.execute(f'SELECT coalesce(max(id), 0) FROM "{t}"').fetchone()[0]
            tmax = tc.execute(f'SELECT coalesce(max(id), 0) FROM "{t}"').fetchone()[0]
            facts.append(f"{t} max(id): legacy={lmax} target={tmax}")
            if tmax < lmax:
                errs.append(f"{t} 主键上界未跟进：target={tmax} < legacy={lmax}")
    return errs, facts


def backup(data_dir: pathlib.Path, legacy: pathlib.Path, target: pathlib.Path) -> pathlib.Path:
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    out = data_dir / "backup" / f"d2c-{stamp}"
    out.mkdir(parents=True, exist_ok=True)
    for p in (legacy, target):
        shutil.copy2(p, out / p.name)
        for suffix in ("-wal", "-shm"):
            side = pathlib.Path(str(p) + suffix)
            if side.is_file():
                shutil.copy2(side, out / side.name)
    return out


def apply(
    data_dir: pathlib.Path,
    legacy: pathlib.Path,
    target: pathlib.Path,
    guard_ports: bool = True,
) -> int:
    if guard_ports:
        live = listening_ports()
        if live:
            print(
                f"拒绝合库：这些端口仍在听 {live}；必须先停栈（停机窗口），"
                "否则 WAL 里可能有未落盘写入"
            )
            return 1
    else:
        print("  （隔离数据目录彩排：跳过端口护栏；真实库仍是只读）")

    errs, facts = precheck(legacy, target)
    print("前置检查：")
    for f in facts:
        print(f"  . {f}")
    if errs:
        for e in errs:
            print(f"  - {e}")
        return 1

    out = backup(data_dir, legacy, target)
    print(f"备份：{out}")

    # 停机后把两侧 WAL 截断落盘，避免备份之外的写入悬在 -wal 里。
    for p in (legacy, target):
        with rw_connect(p) as c:
            c.execute("PRAGMA wal_checkpoint(TRUNCATE)")

    before_media = {}
    before_settings: dict[str, str] = {}
    with ro_connect(target) as tc:
        before_media = {t: count(tc, t) for t in MEDIA_TABLES if t in table_names(tc)}
        before_settings = settings(tc)

    tc = rw_connect(target)
    lc = ro_connect(legacy)
    try:
        tc.execute("BEGIN IMMEDIATE")
        for t in TG_TABLES:
            cols = columns(tc, t)
            collist = ", ".join(f'"{c}"' for c in cols)
            marks = ", ".join("?" for _ in cols)
            rows = lc.execute(f'SELECT {collist} FROM "{t}"').fetchall()
            tc.executemany(
                f'INSERT OR IGNORE INTO "{t}" ({collist}) VALUES ({marks})', rows
            )
            print(f"  合入 {t}: {len(rows)} 行")
        # sqlite_sequence.name 没有可用的 UNIQUE 约束，ON CONFLICT(name) 会直接报错；
        # 显式 id 插入本来就会推进 seq，这里只做「取最大值」兜底，用读-改-写。
        for t in AUTOINCREMENT_TABLES:
            lmax = lc.execute(f'SELECT coalesce(max(id), 0) FROM "{t}"').fetchone()[0]
            cur = tc.execute("SELECT seq FROM sqlite_sequence WHERE name=?", (t,)).fetchone()
            if cur is None:
                tc.execute("INSERT INTO sqlite_sequence(name, seq) VALUES(?, ?)", (t, lmax))
            elif cur[0] < lmax:
                tc.execute("UPDATE sqlite_sequence SET seq=? WHERE name=?", (lmax, t))
        tc.commit()
    except Exception as e:  # noqa: BLE001 - 失败必须整体回滚并保留备份
        tc.rollback()
        print(f"合库失败，已 rollback：{e}")
        print(f"备份保留在 {out}")
        return 1
    finally:
        lc.close()
        tc.close()

    with ro_connect(target) as chk:
        for t, before in before_media.items():
            after = count(chk, t) if t in table_names(chk) else -1
            if after != before:
                print(f"媒体表 {t} 行数被改动：{before} -> {after}（备份 {out}）")
                return 1
        if settings(chk) != before_settings:
            print(f"app_setting 被改动（备份 {out}）")
            return 1

    errs, facts = verify(legacy, target)
    print("合库后复核：")
    for f in facts:
        print(f"  . {f}")
    for e in errs:
        print(f"  - {e}")
    if errs:
        print(f"复核未通过；备份保留在 {out}")
        return 1
    print("check_merge_tg: PASS")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="执行合库（默认只读）")
    ap.add_argument("--precheck", action="store_true", help="只核表结构，不判行数")
    ap.add_argument("--data-dir", default=None, help="覆盖数据目录")
    args = ap.parse_args()

    data_dir = pathlib.Path(args.data_dir) if args.data_dir else default_data_dir()
    legacy = data_dir / "tg" / "store.db"
    target = data_dir / "media" / "media_library.db"
    print(f"== merge_tg_into_media_store (BUG-807 批次 2 / D2-C) == ({data_dir})")

    if args.apply:
        # 显式 --data-dir 且不等于默认数据根 ⇒ 隔离副本彩排，端口护栏不适用。
        isolated = args.data_dir is not None and data_dir.resolve() != default_data_dir().resolve()
        return apply(data_dir, legacy, target, guard_ports=not isolated)

    if args.precheck:
        errs, facts = precheck(legacy, target)
        label = "表结构核查："
    else:
        # 默认就是合库判据（行数 + 主键上界）；合库前必须 FAIL，不能给只读模式假绿。
        errs, facts = verify(legacy, target)
        label = "合库复核："
    print(label)
    for f in facts:
        print(f"  . {f}")
    for e in errs:
        print(f"  - {e}")
    print(f"merge_tg_into_media_store: {'FAIL' if errs else 'PASS'}")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
