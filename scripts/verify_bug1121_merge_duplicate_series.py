#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1121 存量 4 条「沉默的羔羊」归并验收与可复现归并工具。

真栈事实（2026-11-26）：
  - 真库 `%APPDATA%/com.origadmin.orighub/media/media_library.db` 当前该标题剧集 = 1（id 1168）；
  - 归并前备份目录（由 `BUG1121_PREMERGE_DB_DIR` 指定）中确有 4 条
    （id 1165/1166/1167/1168，四种 source_key）。即**存量归并已经发生**，本脚本把它
    变成可复核判据，并提供幂等 apply（若未来又出现 >1 条则走真源 API 合并）。

判据：
  A. dry-run 列真实 id/title/source_key/集数/字节归属（真库只读 + 运行 daemon API）。
  B. verify：真库与运行 daemon 中该标题剧集实体数均 == 1。
  C. apply：>1 时先备份 SQLite 到 verify_shots，再 `POST /api/media/series/<keep>/merge`
     真源 API 合并；=1 时 no-op（幂等）。绝不直接改 sqlite。
  D. teeth：独立临时 daemon 人为造 4 条同名剧集 ⇒ verify 必红；调用合并 ⇒ 4→1 判绿。

用法：
  python scripts/verify_bug1121_merge_duplicate_series.py --dry-run
  python scripts/verify_bug1121_merge_duplicate_series.py --verify
  python scripts/verify_bug1121_merge_duplicate_series.py --apply
  python scripts/verify_bug1121_merge_duplicate_series.py --teeth
证据：verify_shots/bug1121-merge-duplicate-series/
"""
import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "verify_shots" / "bug1121-merge-duplicate-series"
TITLE = "沉默的羔羊"
PREMERGE = Path(os.environ.get("BUG1121_PREMERGE_DB_DIR", "")) if os.environ.get("BUG1121_PREMERGE_DB_DIR") else None
DAEMON = os.environ.get("BUG1121_DAEMON", "http://127.0.0.1:19786")
TEETH_PORT = int(os.environ.get("BUG1121_TEETH_PORT", "19896"))
PASS = FAIL = 0
DETAIL = []


def ok(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("PASS " + name)
    else:
        FAIL += 1
        print("FAIL " + name + (" — " + str(detail) if detail else ""))
    DETAIL.append({"name": name, "ok": bool(cond), "detail": str(detail)[:800]})


def live_db() -> Path:
    return Path(os.path.expandvars(r"%APPDATA%\com.origadmin.orighub\media\media_library.db"))


def db_rows(db: Path):
    if not db.exists():
        return []
    con = sqlite3.connect("file:" + db.as_posix() + "?mode=ro", uri=True)
    try:
        rows = con.execute(
            "SELECT id,title,source_key,description FROM media_series WHERE title = ? ORDER BY id",
            (TITLE,),
        ).fetchall()
    finally:
        con.close()
    out = []
    for i, t, k, d in rows:
        out.append({"id": i, "title": t, "sourceKey": k,
                    "descriptionHead": (d or "")[:60]})
    return out


def byte_ownership(db: Path, ids):
    """每个剧集的分集条目数与 blob 字节归属（只读）。"""
    if not db.exists():
        return {}
    con = sqlite3.connect("file:" + db.as_posix() + "?mode=ro", uri=True)
    out = {}
    try:
        for sid in ids:
            eps = con.execute(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?", (sid,)).fetchone()[0]
            blobs = con.execute(
                "SELECT COUNT(DISTINCT i.content_hash) FROM media_episode e "
                "JOIN media_item i ON i.id = e.item_id WHERE e.series_id = ?", (sid,)).fetchone()[0]
            out[sid] = {"episodes": eps, "distinctContentHashes": blobs}
    finally:
        con.close()
    return out


def api_get(base, path):
    with urllib.request.urlopen(base + path, timeout=30) as r:
        return json.load(r)


def api_post(base, path, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(base + path, data=data, method="POST",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read().decode("utf-8")
    return json.loads(raw) if raw else {}


def api_series(base):
    d = api_get(base, "/api/media/series")
    return [s for s in d.get("series", d.get("items", [])) if s.get("title") == TITLE]


def do_dry_run():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    db = live_db()
    live = db_rows(db)
    own = byte_ownership(db, [r["id"] for r in live])
    for r in live:
        r.update(own.get(r["id"], {}))
    pre = db_rows(PREMERGE) if PREMERGE else []
    preown = byte_ownership(PREMERGE, [r["id"] for r in pre]) if PREMERGE else {}
    for r in pre:
        r.update(preown.get(r["id"], {}))
    try:
        running = api_series(DAEMON)
    except Exception as e:
        running = []
        print("INFO 运行 daemon 不可达:", e)
    result = {
        "title": TITLE,
        "liveDb": str(db), "liveCount": len(live), "live": live,
        "preMergeBackup": str(PREMERGE), "preMergeCount": len(pre), "preMerge": pre,
        "runningDaemon": DAEMON, "runningCount": len(running),
        "running": [{"id": s["id"], "filingKey": s.get("filingKey"),
                     "episodeCount": s.get("episodeCount")} for s in running],
    }
    (EVIDENCE / "dry-run.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def do_verify(base=None):
    base = base or DAEMON
    db = live_db()
    live = db_rows(db)
    ok("V1 真库该标题剧集实体数 == 1", len(live) == 1, [r["id"] for r in live])
    try:
        running = api_series(base)
        ok("V2 运行 daemon 该标题剧集实体数 == 1", len(running) == 1,
           [s["id"] for s in running])
    except Exception as e:
        ok("V2 运行 daemon 可达且实体数 == 1", False, str(e))
    (EVIDENCE / "verify-result.json").write_text(
        json.dumps({"pass": PASS, "fail": FAIL, "checks": DETAIL}, ensure_ascii=False, indent=2),
        encoding="utf-8")
    print(f"=== BUG-1121 verify: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


def do_apply():
    global PASS, FAIL
    db = live_db()
    rows = db_rows(db)
    if len(rows) <= 1:
        ok("A0 真库已归并（≤1），apply 幂等 no-op", True, [r["id"] for r in rows])
        return 1 if FAIL else 0
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = EVIDENCE / f"rollback-{ts}.db"
    shutil.copy2(db, backup)
    ok("A1 SQLite 已备份", backup.exists(), str(backup))
    # 真源 API 合并：保留最小 id，其余 sourceIds 一次事务搬入。
    keep = min(r["id"] for r in rows)
    sources = [r["id"] for r in rows if r["id"] != keep]
    res = api_post(DAEMON, f"/api/media/series/{keep}/merge", {"sourceIds": sources})
    ok("A2 真源合并 API 返回", bool(res), res)
    after = db_rows(db)
    ok("A3 apply 后实体数 == 1", len(after) == 1, [r["id"] for r in after])
    (EVIDENCE / "apply-result.json").write_text(json.dumps({
        "keep": keep, "sources": sources, "backup": str(backup),
        "before": rows, "after": after, "pass": PASS, "fail": FAIL,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return 1 if FAIL else 0


def start_teeth_daemon(tmp: Path):
    dl = tmp / "download"
    data = tmp / "data"
    dl.mkdir(parents=True, exist_ok=True)
    data.mkdir(parents=True, exist_ok=True)
    (tmp / "download-engine.toml").write_text(
        f'download_dir = "{dl.as_posix()}"\nport = {TEETH_PORT}\n', encoding="utf-8")
    env = os.environ.copy()
    env.update({
        "ORIG_DAEMON_PORT": str(TEETH_PORT),
        "ORIG_TG_DATA": data.as_posix(),
        "ORIG_DAEMON_LIBRARY_DIR": (data / "library").as_posix(),
        "ORIG_TG_ENABLED": "0",
        "ORIG_RESOLVER_ENABLED": "0",
    })
    exe = ROOT / "download-engine" / "target" / "debug" / (
        "orig-daemon.exe" if os.name == "nt" else "orig-daemon")
    proc = subprocess.Popen([str(exe)], cwd=str(tmp), env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{TEETH_PORT}"
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError(f"teeth daemon exited {proc.returncode}")
        try:
            if api_get(base, "/health"):
                return proc, base
        except Exception:
            pass
        time.sleep(0.15)
    proc.terminate()
    raise RuntimeError("teeth daemon not up")


def do_teeth():
    cp = subprocess.run(["cargo", "build", "-p", "orig-daemon"],
                        cwd=str(ROOT / "download-engine"), capture_output=True, text=True)
    ok("T0 编译 daemon", cp.returncode == 0, (cp.stdout + cp.stderr)[-800:])
    if cp.returncode != 0:
        return 1
    tmp = Path(tempfile.mkdtemp(prefix="bug1121-teeth-"))
    try:
        proc, base = start_teeth_daemon(tmp)
        try:
            ids = []
            for n in range(4):
                r = api_post(base, "/api/media/series", {"title": TITLE})
                ids.append(r["id"])
            ok("T1 人为造 4 条同名剧集", len(ids) == 4 and len(set(ids)) == 4, ids)
            before = api_series(base)
            ok("T2 造 4 条后 verify 必红", len(before) == 4 and len(before) != 1,
               [s["id"] for s in before])
            api_post(base, f"/api/media/series/{ids[0]}/merge",
                     {"sourceIds": ids[1:]})
            after = api_series(base)
            ok("T3 真源合并后实体数 == 1", len(after) == 1,
               [s["id"] for s in after])
            ok("T4 合并后 verify 判绿", len(after) == 1)
            (EVIDENCE / "teeth-result.json").write_text(json.dumps({
                "createdIds": ids, "before": len(before), "after": len(after),
                "pass": PASS, "fail": FAIL, "checks": DETAIL,
            }, ensure_ascii=False, indent=2), encoding="utf-8")
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"=== BUG-1121 teeth: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


def main():
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--dry-run", action="store_true")
    g.add_argument("--verify", action="store_true")
    g.add_argument("--apply", action="store_true")
    g.add_argument("--teeth", action="store_true")
    args = ap.parse_args()
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    if args.dry_run:
        return do_dry_run()
    if args.verify:
        return do_verify()
    if args.apply:
        return do_apply()
    return do_teeth()


if __name__ == "__main__":
    sys.exit(main())
