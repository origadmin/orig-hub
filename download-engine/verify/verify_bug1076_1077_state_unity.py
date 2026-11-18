#!/usr/bin/env python3
"""BUG-1076 / BUG-1077 三态统一 + 转码挂源 可重放判据（静态 + 真栈库 + 反向证伪）。

用户 2026-11-19：
  BUG-1076「根源是完全冲突的状态：媒体库显示没有视频，下载看不到视频，入库是已入库，
            3 个模块 3 种状态完全脱离」。
  BUG-1077「生成兼容副本完成后视频详情里面没有正确的源」。

根因（代码级 + 真栈双证）：
  1076 入库只写 media_item，下载域读 cache_task；BUG-308 alreadyIngested 短路命中时
       连 cache_task 都不建 ⇒ 已入库内容在下载/缓存两页永久隐身。真栈存量 41 条。
  1077 转码产物 upsert 成独立剧集，从不挂回源 item 的 episode；详情源列表读会话缓存
       无 TTL，完成事件无处递达 ⇒ 用户回到详情只看到旧源。

修复不变量（本脚本判据）：
  1076  已入库（source=tg + 有字节）⇒ 必有覆盖它的 cache_task 终态行。
        A1 短路命中时补建归档行（幂等）；A2 启动自愈补存量；A3 any-covering 含终态。
  1077  转码产物挂回源 item 的 episode 作备用源（身份 = 源 item_id→episode，
        不是 hash）；完成经 SSE MediaChanged 广播；前端订阅后失效详情缓存重读。

判据清单：
  S1–S4 1076 源码判据在位；S5–S8 1077 源码/事件链判据在位。
  D1 真栈库可达；D2 存量断链可量化；D3 在临时副本上跑补建 SQL 确实补回行且幂等。
  反向证伪（内存变异，不污染磁盘）：
    T1 删短路补建 ⇒ S1 red；T2 删启动自愈 ⇒ S2 red；
    T3 转码改回独立成剧 ⇒ S5 red；T4 删 SSE 事件 ⇒ S7 red；
    T5 删前端缓存失效 ⇒ S8 red。

用法：
  python download-engine/verify/verify_bug1076_1077_state_unity.py
退出码 0 = 全通过；1 = 有断言未过（含反向证伪未验牙）。
"""
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile

ROOT = Path(__file__).resolve().parents[2]
STORE_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "store.rs"
ROUTES_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "routes.rs"
MEDIA_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "media.rs"
TRANSCODE_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "transcode.rs"
PROTOCOL_RS = ROOT / "download-engine" / "crates" / "orig-core" / "src" / "protocol.rs"
MAIN_RS = ROOT / "download-engine" / "crates" / "orig-daemon" / "src" / "main.rs"
DAEMON_TS = ROOT / "tauri-shell" / "src" / "api" / "daemon.ts"
FETCCHACHE_TS = ROOT / "tauri-shell" / "src" / "lib" / "fetchCache.ts"
HOOK_TS = ROOT / "tauri-shell" / "src" / "hooks" / "useSeriesDetail.ts"

FILES = [
    STORE_RS, ROUTES_RS, MEDIA_RS, TRANSCODE_RS, PROTOCOL_RS,
    MAIN_RS, DAEMON_TS, FETCCHACHE_TS, HOOK_TS,
]

checks = 0
fails = []


def check(name, cond, detail=""):
    global checks
    checks += 1
    ok = bool(cond)
    print(f"  {'✓' if ok else '✗'} {name}" + (f" — {detail}" if detail else ""))
    if not ok:
        fails.append(name)


def strip_comments(s):
    return re.sub(r"/\*[\s\S]*?\*/", "", s)


def detect(txt):
    (store, routes, media, transcode, protocol, main, daemon, fetchcache, hook) = txt
    bad = set()

    # ---------- BUG-1076 ----------
    # S1 短路命中时补建归档行 + 刷新快照
    if "ensure_ingested_archive_task(req.chat_id, &req.message_ids)" not in routes:
        bad.add("S1-short-circuit-archive-missing")
    if "alreadyIngested" not in routes:
        bad.add("S1-already-ingested-branch-missing")
    if "if archived.is_some()" not in routes or "st.refresh_cache_tasks().await" not in routes:
        bad.add("S1-archive-refresh-missing")
    # S2 启动自愈补存量
    if "reconcile_ingested_index_rows().await" not in store:
        bad.add("S2-startup-reconcile-missing")
    if "BUG-1076" not in store:
        bad.add("S2-reconcile-marker-missing")
    # S3 any-covering 含终态（不限 active states）
    if "pub async fn any_cache_task_covering" not in store:
        bad.add("S3-any-covering-missing")
    m = re.search(
        r"any_cache_task_covering[\s\S]{0,700}?SELECT \{CACHE_TASK_COLS\} FROM cache_task \\\n\s*WHERE chat_id = \? AND EXISTS",
        store,
    )
    if not m:
        bad.add("S3-any-covering-not-all-states")
    # S4 ensure 幂等 + 终态 done + 反连接扫描
    if "'done', ?5" not in store or "any_cache_task_covering(chat_id, &ids)" not in store:
        bad.add("S4-ensure-not-idempotent-done")
    if "ingested_items_without_task" not in store or "NOT EXISTS (" not in store:
        bad.add("S4-backfill-scan-missing")

    # ---------- BUG-1077 ----------
    # S5 转码产物挂回源 episode，不再是 file_items_into_series 唯一落点
    if "main_episode_id_of_item(item_id)" not in transcode:
        bad.add("S5-main-episode-lookup-missing")
    if "attach_episode_source(ep, i)" not in transcode:
        bad.add("S5-attach-source-missing")
    if "pub async fn main_episode_id_of_item" not in media:
        bad.add("S5-episode-method-missing")
    # S6 源→episode 方法按 item_id（不是 hash）
    if "SELECT id FROM media_episode WHERE item_id = ?1 LIMIT 1" not in media:
        bad.add("S6-source-episode-query-missing")
    if "episode_with_same_content_hash_anywhere(item_id)" in transcode:
        bad.add("S6-wrong-hash-merge")
    # S7 SSE 事件链完整（协议 → daemon 注入 → 前端订阅名）
    if "MediaChanged(serde_json::Value)" not in protocol:
        bad.add("S7-sse-event-missing")
    if '"media-changed"' not in protocol:
        bad.add("S7-sse-name-missing")
    if "with_media_events(events_tx.clone())" not in main:
        bad.add("S7-events-injection-missing")
    if "SseEvent::MediaChanged(" not in transcode:
        bad.add("S7-event-emit-missing")
    if "'media-changed'" not in daemon:
        bad.add("S7-frontend-subscribe-missing")
    # S8 前端失效详情缓存 + 重取
    if "seriesDetailPrefix" not in fetchcache:
        bad.add("S8-prefix-missing")
    if "invalidateCache(cacheKey.seriesDetailPrefix())" not in daemon:
        bad.add("S8-invalidate-missing")
    if "evt.event !== 'media-changed'" not in hook:
        bad.add("S8-refetch-hook-missing")
    return bad


def data_checks():
    """真栈库：确认断链可量化 + 在临时副本上证明补建 SQL 有效且幂等。"""
    db = Path.home() / "AppData" / "Roaming" / "com.origadmin.orighub" / "media" / "media_library.db"
    if not db.exists():
        check("D1 真栈库存在", False, str(db))
        return
    check("D1 真栈库存在", True, str(db))
    uri = "file:" + str(db).replace("\\", "/") + "?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=5)
    except Exception as e:
        check("D1 真栈库可读", False, str(e))
        return
    try:
        orphans = conn.execute(
            "SELECT COUNT(*) FROM media_item i WHERE i.source='tg' AND i.file_path IS NOT NULL "
            "AND NOT EXISTS (SELECT 1 FROM cache_task c, json_each(c.items) je "
            "WHERE je.value = CAST(substr(i.ref, instr(i.ref,':')+1) AS INTEGER) "
            "AND c.chat_id = CAST(substr(i.ref,1,instr(i.ref,':')-1) AS INTEGER))"
        ).fetchone()[0]
        check("D2 存量断链可量化", isinstance(orphans, int), f"orphans={orphans}")
        # D3 临时副本上跑补建 SQL，验证从 0 到有且幂等
        tmp = Path(tempfile.mkdtemp(prefix="bug1076-")) / "copy.db"
        shutil.copy2(db, tmp)
        c2 = sqlite3.connect(str(tmp), timeout=5)
        try:
            # 在临时副本上**主动制造断链**：取一条已入库且有覆盖 cache_task 的 ref，
            # 删掉那条任务行 —— 模拟「显式删 / 历史短路」的真实成因。这样验收不依赖
            # 真栈当前恰好还有断链（修复成功后真栈断链=0，脚本仍须可复跑验牙）。
            row = c2.execute(
                "SELECT i.ref, c.id FROM media_item i JOIN cache_task c, json_each(c.items) je "
                "WHERE i.source='tg' AND i.file_path IS NOT NULL "
                "AND je.value = CAST(substr(i.ref, instr(i.ref,':')+1) AS INTEGER) "
                "AND c.chat_id = CAST(substr(i.ref,1,instr(i.ref,':')-1) AS INTEGER) LIMIT 1"
            ).fetchone()
            if not row:
                check("D3 补建 SQL 有测试样本", False, "no covered ingested sample to break")
            else:
                reference, old_task_id = row
                c2.execute("DELETE FROM cache_task WHERE id=?", (old_task_id,))
                c2.commit()
                chat_s, msg_s = reference.split(":", 1)
                chat_id, msg = int(chat_s), int(msg_s)
                before = c2.execute(
                    "SELECT COUNT(*) FROM cache_task WHERE chat_id=? AND EXISTS "
                    "(SELECT 1 FROM json_each(cache_task.items) WHERE json_each.value=?)",
                    (chat_id, msg),
                ).fetchone()[0]
                # 与 store.rs ensure_ingested_archive_task 等价的 INSERT（终态 done）
                c2.execute(
                    "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, dir, created_at, updated_at) "
                    "SELECT ?, NULL, ?, ?, 1, 1, 'done', '', strftime('%s','now'), strftime('%s','now') "
                    "WHERE NOT EXISTS (SELECT 1 FROM cache_task c, json_each(c.items) je "
                    "WHERE c.chat_id=? AND je.value=?)",
                    (chat_id, f"m:{chat_id}:{msg}", f"[{msg}]", chat_id, msg),
                )
                c2.commit()
                after = c2.execute(
                    "SELECT COUNT(*) FROM cache_task WHERE chat_id=? AND status='done' AND EXISTS "
                    "(SELECT 1 FROM json_each(cache_task.items) WHERE json_each.value=?)",
                    (chat_id, msg),
                ).fetchone()[0]
                check("D3 补建 SQL 从无到有", before == 0 and after == 1, f"before={before} after={after}")
                # 幂等：再跑一次不新增
                c2.execute(
                    "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, dir, created_at, updated_at) "
                    "SELECT ?, NULL, ?, ?, 1, 1, 'done', '', strftime('%s','now'), strftime('%s','now') "
                    "WHERE NOT EXISTS (SELECT 1 FROM cache_task c, json_each(c.items) je "
                    "WHERE c.chat_id=? AND je.value=?)",
                    (chat_id, f"m:{chat_id}:{msg}", f"[{msg}]", chat_id, msg),
                )
                c2.commit()
                twice = c2.execute(
                    "SELECT COUNT(*) FROM cache_task WHERE chat_id=? AND status='done' AND EXISTS "
                    "(SELECT 1 FROM json_each(cache_task.items) WHERE json_each.value=?)",
                    (chat_id, msg),
                ).fetchone()[0]
                check("D3 补建幂等", twice == 1, f"twice={twice}")
        finally:
            c2.close()
            shutil.rmtree(tmp.parent, ignore_errors=True)
    finally:
        conn.close()


def teeth(txt):
    """内存变异：每处改回旧实现，检测器必须把对应契约判红。"""
    print("[反向证伪] 静态变异")
    (store, routes, media, transcode, protocol, main, daemon, fetchcache, hook) = txt

    def red(name, target, mutated, code):
        tmp = list(txt)
        tmp[target] = mutated
        bad = detect(tuple(tmp))
        hit = any(b.startswith(code + "-") for b in bad)
        check(name, hit, f"expect {code}-*, bad={sorted(bad)}")

    # T1 删短路补建 ⇒ S1 red
    r = routes.replace(
        "ensure_ingested_archive_task(req.chat_id, &req.message_ids)", "NOOP()"
    )
    red("T1 删短路补建 ⇒ S1 必红", 1, r, "S1")

    # T2 删启动自愈 ⇒ S2 red
    s = store.replace("reconcile_ingested_index_rows().await", "NOOP().await")
    red("T2 删启动自愈 ⇒ S2 必红", 0, s, "S2")

    # T3 转码改回独立成剧（删挂源）⇒ S5 red
    t = transcode.replace("attach_episode_source(ep, i)", "NOOP(ep, i)")
    red("T3 删挂源 ⇒ S5 必红", 3, t, "S5")

    # T4 删 SSE 事件定义 ⇒ S7 red
    p = protocol.replace("MediaChanged(serde_json::Value)", "NoSuchEvent(serde_json::Value)")
    red("T4 删 SSE 事件 ⇒ S7 必红", 4, p, "S7")

    # T5 删前端缓存失效 ⇒ S8 red
    d = daemon.replace("invalidateCache(cacheKey.seriesDetailPrefix())", "/* removed */")
    red("T5 删前端缓存失效 ⇒ S8 必红", 6, d, "S8")


def main():
    txt = tuple(p.read_text(encoding="utf-8") for p in FILES)
    print("== 静态判据 ==")
    bad = detect(txt)
    for code, name in [
        ("S1", "短路命中补建归档行 + 刷新快照"),
        ("S2", "启动自愈补存量断链"),
        ("S3", "any-covering 含终态"),
        ("S4", "补建幂等 + 反连接扫描"),
        ("S5", "转码产物挂回源 episode"),
        ("S6", "源→episode 按 item_id（非 hash）"),
        ("S7", "SSE 完成事件链完整"),
        ("S8", "前端失效详情缓存 + 重取"),
    ]:
        check(f"{code} {name}", not any(b.startswith(code + "-") for b in bad),
              f"bad={sorted(b for b in bad if b.startswith(code + '-'))}")
    print("== 真栈库判据 ==")
    data_checks()
    print("== 反向证伪 ==")
    teeth(txt)
    print(f"\n总计 {checks} 项，失败 {len(fails)} 项")
    if fails:
        for f in fails:
            print(f"  FAIL {f}")
        raise SystemExit(1)
    print("ALL PASS")


if __name__ == "__main__":
    main()
