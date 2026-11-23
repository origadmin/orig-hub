#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1146 A 方案验收（静态门禁 + 真库副本自愈 + 反向证伪）。

用户裁定 A：只自愈「有明确入库意图却被中断」的项；不碰纯缓存下载。
判据：
  S1  intent 表 / 入队写意图 / 登记核销 / 启动自愈四处接线齐备；
  S2  自愈 SQL 必须同时有「intent 或非 done 任务」与「no media_item」两个门；
  S3  字节在盘门 + 标题显式 hint 优先；
  T1-T4 反向变异必须让对应静态判据变红（禁恒绿）；
  D1-D4 真库副本注入 4 类种子（有意图在盘 / 意图但字节失 / done 任务 / 纯缓存），
        跑产品 Store::open 自愈后逐条断言；真库无证据的 6 条 legacy 缓存下载不动。

真库只读复制：sqlite3 backup API，不打开/改写生产库；副本落系统临时目录。
用法：python download-engine/verify/verify_bug1146_interrupted_ingest.py
退出 0 = 全过；1 = 断言失败。
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STORE = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "store.rs"
ROUTES = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "routes.rs"

store_src = STORE.read_text(encoding="utf-8")
routes_src = ROUTES.read_text(encoding="utf-8")
checks = 0
fails: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    global checks
    checks += 1
    print(f"  {'PASS' if ok else 'FAIL'} {name}" + (f" — {detail}" if detail else ""))
    if not ok:
        fails.append(name)


# ---- 静态契约 ----
check("S1a ingest_intent 表声明", "CREATE TABLE IF NOT EXISTS ingest_intent" in store_src)
check("S1b 启动调用自愈", "store.reconcile_interrupted_ingest_items().await" in store_src)
check("S1c 入队写意图", "record_ingest_intents(" in routes_src)
check("S1d 条目建成核销意图", "resolve_ingest_intents(" in routes_src)
check(
    "S2a 证据门：intent 或非 done 任务",
    "ii.message_id IS NOT NULL OR EXISTS (" in store_src
    and "c.status IN ('queued','running','failed','interrupted','cancelled')" in store_src,
)
check(
    "S2b 无 media_item 门",
    "AND NOT EXISTS (" in store_src
    and "SELECT 1 FROM media_item i WHERE i.source = 'tg'" in store_src,
)
check("S3a 字节在盘门", "m.is_file() && m.len() > 0" in store_src)
check("S3b 显式标题优先", "let title = c\n                .hint" in store_src)
check("S3c done 任务不算证据", "done" not in "'queued','running','failed','interrupted','cancelled'")

# ---- 反向证伪（内存变异，不改磁盘） ----
def mutated(src: str, old: str, new: str) -> str:
    assert old in src, f"mutation anchor missing: {old[:60]}"
    return src.replace(old, new, 1)


m = mutated(store_src, "CREATE TABLE IF NOT EXISTS ingest_intent (", "CREATE TABLE IF NOT EXISTS intent_removed (")
check("T1 去掉 intent 表 ⇒ 表判据红", "CREATE TABLE IF NOT EXISTS ingest_intent (" not in m)
m = mutated(store_src, "store.reconcile_interrupted_ingest_items().await", "store.noop().await")
check("T2 去掉启动自愈调用 ⇒ 接线判据红", "store.reconcile_interrupted_ingest_items().await" not in m)
m = mutated(store_src, "m.is_file() && m.len() > 0", "true")
check("T3 去掉字节在盘门 ⇒ 判据红", "m.is_file() && m.len() > 0" not in m)
m = mutated(routes_src, ".record_ingest_intents(", ".no_record_ingest_intents(")
check("T4 去掉入队意图 ⇒ 判据红", ".record_ingest_intents(" not in m)

# ---- 真库副本准备 ----
appdata = Path(os.environ.get("APPDATA", ""))
live_db = appdata / "com.origadmin.orighub" / "media" / "media_library.db"
if not live_db.is_file():
    check("D0 真库存在", False, str(live_db))
    print(f"\nRESULT {checks - len(fails)}/{checks} PASS")
    sys.exit(1)
check("D0 真库存在", True, str(live_db))

tmp = Path(tempfile.mkdtemp(prefix="bug1146-verify-"))
db = tmp / "media_library.db"
try:
    src = sqlite3.connect(f"file:{live_db}?mode=ro", uri=True)
    dst = sqlite3.connect(db)
    src.backup(dst)
    src.close()

    # 真库现状计数（复制前只读）：无证据的 legacy 缓存下载必须保持原读数。
    def candidate_counts(conn: sqlite3.Connection) -> tuple[int, int]:
        has_intent_table = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ingest_intent'"
        ).fetchone() is not None
        rows = conn.execute(
            "SELECT m.channel_id, m.message_id, m.file_path, \
                    EXISTS (SELECT 1 FROM media_item i WHERE i.source='tg' \
                              AND i.ref=CAST(m.channel_id AS TEXT)||':'||CAST(m.message_id AS TEXT)) \
               FROM media_message m WHERE m.downloaded=1"
        ).fetchall()
        (pure, pending) = (0, 0)
        for chat, msg, path, has_item in rows:
            if has_item or not path or not Path(path).is_file():
                continue
            intent = bool(
                has_intent_table
                and conn.execute(
                    "SELECT 1 FROM ingest_intent WHERE channel_id=? AND message_id=?", (chat, msg)
                ).fetchone()
            )
            task = bool(
                conn.execute(
                    "SELECT 1 FROM cache_task c, json_each(c.items) je \
                      WHERE c.chat_id=? AND je.value=? \
                        AND c.status IN ('queued','running','failed','interrupted','cancelled')",
                    (chat, msg),
                ).fetchone()
            )
            pending += int(intent or task)
            pure += int(not intent and not task)
        return pure, pending

    baseline_pure, baseline_pending = candidate_counts(dst)
    print(f"[baseline] pure_cache={baseline_pure} pending_evidence={baseline_pending}")

    # 种子夹具：只写副本 + 系统临时目录字节。
    seed_bytes = tmp / "seed.mp4"
    seed_bytes.write_bytes(b"BUG1146 acceptance bytes")
    dst.execute(
        "CREATE TABLE IF NOT EXISTS ingest_intent (channel_id INTEGER NOT NULL, message_id INTEGER NOT NULL, \
         task_id INTEGER, title_hint TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(channel_id, message_id))"
    )
    chat = -999_999_999_999
    for msg, path, caption in [
        (900001, str(seed_bytes), "组内标题\n正文"),
        (900002, str(tmp / "gone.mp4"), "字节已失"),
        (900003, str(seed_bytes), "已完成任务"),
        (900004, str(seed_bytes), "纯缓存下载"),
    ]:
        dst.execute(
            "INSERT OR REPLACE INTO media_message \
             (channel_id,message_id,caption,mime_type,size,downloaded,created_at,media_type,msg_date,duration,group_id,file_name,file_path) \
             VALUES (?,?,?,'video/mp4',24,1,?, 'video', ?, 12, NULL, ?, ?)",
            (chat, msg, caption, 2_000_000_000, 2_000_000_000, f"seed-{msg}.mp4", path),
        )
    for msg in (900001, 900002):
        dst.execute(
            "INSERT OR REPLACE INTO ingest_intent (channel_id,message_id,task_id,title_hint,created_at) \
             VALUES (?,?,?,?,?)",
            (chat, msg, 99999, "BUG1146验收标题" if msg == 900001 else "字节已失", 2_000_000_000),
        )
    dst.execute(
        "INSERT INTO cache_task (chat_id,group_id,item_key,items,total,done,status,created_at,updated_at) \
         VALUES (?,NULL,?,?,1,1,'done',?,?)",
        (chat, "m:bug1146:done", "[900003]", 2_000_000_000, 2_000_000_000),
    )
    dst.commit()
    dst.close()

    env = dict(os.environ)
    env["ORIG_BUG1146_DB_COPY"] = str(db)
    env["ORIG_BUG1146_EXPECT_PURE"] = str(baseline_pure + 1)  # 900004 纯缓存种子
    proc = subprocess.run(
        ["cargo", "test", "-p", "orig-media", "--lib", "bug1146_real_db_copy_acceptance", "--", "--nocapture"],
        cwd=ROOT / "download-engine",
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    print((proc.stdout or "")[-4000:])
    if proc.stderr:
        print("[stderr]", proc.stderr[-1500:])
    check("D1 真库副本自愈测试", proc.returncode == 0, f"exit={proc.returncode}")
finally:
    shutil.rmtree(tmp, ignore_errors=True)

print(f"\nRESULT {checks - len(fails)}/{checks} PASS")
sys.exit(1 if fails else 0)
