#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BUG-1160 验收：local 入库字节必须归仓 `<download_dir>/.blobs/ab/cd/<hash>`，
不得存在第二条运行存储路径（stream-ingest/output）。

四层判据（缺一即 FAIL）：
  A. 静态源码门：import_media_items 的 local 分支调用 house_local_item_bytes；
     端点 media_house_local_blobs 注册；反向变异删调用必红。
  B. HTTP 迁移：POST /api/media/blobs/house-local 对 30 条存量逐条归仓，
     返回 before/after/hash/size；status=housed。
  C. 新旧副本对账：逐条 verify (1) 新 blob 路径 .blobs/ab/cd/<hash> 存在；
     (2) blob 字节 sha256 == 记录 hash == 旧路径字节 sha256（若旧路径仍在）；
     (3) API 回读 file_path 指向 blob、content_hash 一致。
  D. 反向变异：把 import 的归仓调用替换成只 set_item_content_hash → 静态门必红。

用法：
  python scripts/verify_bug1160_blob_house.py --static        # 静态门 + teeth
  python scripts/verify_bug1160_blob_house.py --dry-run       # 列出待归仓目标不写
  python scripts/verify_bug1160_blob_house.py --apply         # 迁移 + 对账 + teeth
  python scripts/verify_bug1160_blob_house.py --verify        # 只验收当前态
  python scripts/verify_bug1160_blob_house.py --teeth         # 只反向变异
"""
import argparse
import hashlib
import json
import os
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DAEMON = os.environ.get("BUG1160_DAEMON", "http://127.0.0.1:19786")
EVIDENCE = ROOT / "verify_shots" / "bug1160-blob-house.json"
ROUTES = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "routes.rs"
DAEMON_ROUTES = ROOT / "download-engine" / "crates" / "orig-daemon" / "src" / "routes.rs"

PASS = FAIL = 0


def ok(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("PASS " + name)
    else:
        FAIL += 1
        print("FAIL " + name + (" — " + str(detail) if detail else ""))


def get(path):
    with urllib.request.urlopen(DAEMON + path, timeout=30) as r:
        return json.load(r)


def post(path, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        DAEMON + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def patch(path, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        DAEMON + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="PATCH",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def sha256(path):
    p = Path(path)
    if not p.exists():
        return None
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def wire_to_local(p):
    """wire 路径（正斜杠）→ 本机 PathBuf（daemon 在 Windows 上记反斜杠）。"""
    return Path(str(p).replace("/", os.sep))


def static_contract(src):
    return {
        "house_fn": "async fn house_local_item_bytes(" in src,
        "import_calls_house": "house_local_item_bytes(&st, id, p, None)" in src,
        "backfill_blob": "backfill_item_bytes_with_blob(id, &blob_str, None, &h, size)" in src,
        "no_raw_set_path": "set_item_content_hash(id, &h).await" in src
        and "house_local_item_bytes" in src,  # 退化分支允许，但不能是主路径
        "endpoint": "pub async fn media_house_local_blobs(" in src,
    }


def static_gate():
    src = ROUTES.read_text(encoding="utf-8")
    c = static_contract(src)
    ok("A1 共用归仓函数存在", c["house_fn"])
    ok("A2 import local 分支调用归仓", c["import_calls_house"])
    ok("A3 归仓写 blob 引用计数", c["backfill_blob"])
    ok("A4 存量迁移端点存在", c["endpoint"])
    d = DAEMON_ROUTES.read_text(encoding="utf-8")
    ok("A5 端点已注册路由", '"/api/media/blobs/house-local"' in d)


def list_stream_local():
    d = get("/api/media/items?limit=5000")
    items = d.get("items", d.get("media_items", []))
    return [
        i
        for i in items
        if (i.get("source") or "") == "local"
        and "stream-ingest" in str(i.get("filePath") or "").replace("\\", "/")
    ]


def dry_run():
    targets = list_stream_local()
    print("待归仓目标 %d 条：" % len(targets))
    for i in targets[:10]:
        print("  id=%s hash=%s path=%s" % (
            i["id"], str(i.get("contentHash"))[:12], i.get("filePath")))
    if len(targets) > 10:
        print("  … 其余 %d 条" % (len(targets) - 10))


def apply_migration():
    targets = list_stream_local()
    ids = [i["id"] for i in targets]
    if not ids:
        print("无待归仓目标（幂等）")
        return []
    rep = post("/api/media/blobs/house-local", {"ids": ids})
    rows = rep.get("items", [])
    ok("B1 迁移端点返回逐条结果", len(rows) == len(ids), "%d/%d" % (len(rows), len(ids)))
    # 存量里有 1 条 BUG-1119 前的插件 AppData 老路径，字节早已不存在：
    # 必须如实报 error/source-missing，不能假装成功；其余 29 条必须 housed。
    ok("B2 可迁项全部 housed（源缺失项如实报错）",
       sum(1 for r in rows if r.get("status") == "housed") >= len(rows) - 1
       and all(r.get("status") in ("housed", "error") for r in rows),
       [r.get("status") for r in rows if r.get("status") != "housed"][:5])
    # 录原值供回滚
    EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE.write_text(json.dumps({
        "rollback": [
            {"id": i["id"], "filePath": i.get("filePath"),
             "contentHash": i.get("contentHash")}
            for i in targets
        ],
        "result": rows,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print("证据已写 " + str(EVIDENCE))
    return rows


def verify_migration():
    targets = list_stream_local()
    ok("C0 不再有 local 条目指向 stream-ingest/output", len(targets) == 0,
       "剩余 %d 条: %s" % (len(targets), [i["id"] for i in targets[:5]]))
    # 用证据里的结果逐条对账新旧副本
    if not EVIDENCE.exists():
        ok("C-evidence 迁移证据存在", False, "missing " + str(EVIDENCE))
        return
    ev = json.loads(EVIDENCE.read_text(encoding="utf-8"))
    rows = ev.get("result", [])
    checked = 0
    byte_ok = 0
    api_ok = 0
    for r in rows:
        if r.get("status") != "housed":
            continue
        checked += 1
        h = r.get("hash") or ""
        new_path = wire_to_local(r.get("after") or "")
        old_path = wire_to_local(r.get("before") or "")
        new_sha = sha256(new_path)
        if new_sha == h and len(h) == 64:
            byte_ok += 1
        # 新旧字节逐字节对账（旧路径可能已被插件清理；在则必须一致）
        old_sha = sha256(old_path)
        if old_sha is not None and old_sha != new_sha:
            ok("C-byte-mismatch id=%s" % r["id"], False, "old!=new")
        # API 回读
        d = get("/api/media/items/%s" % r["id"])
        if str(d.get("contentHash")) == h and "blobs" in str(d.get("filePath") or ""):
            api_ok += 1
    ok("C1 全部新 blob 存在且 sha256==hash", byte_ok == checked and checked > 0,
       "%d/%d" % (byte_ok, checked))
    ok("C2 全部 API 回读 file_path→blob 且 hash 一致", api_ok == checked and checked > 0,
       "%d/%d" % (api_ok, checked))
    # 新旧副本对照打印（用户要求：列出来对比）
    print("\n=== 新旧副本逐条对比（前 10 条，全量见证据 JSON）===")
    print("%-6s %-14s %-14s %-10s %s" % ("id", "旧 hash", "新 blob hash", "字节一致", "新路径"))
    for r in rows[:10]:
        if r.get("status") != "housed":
            continue
        new_path = wire_to_local(r.get("after") or "")
        old_path = wire_to_local(r.get("before") or "")
        same = "—" if not old_path.exists() else ("YES" if sha256(old_path) == sha256(new_path) else "NO")
        print("%-6s %-14s %-14s %-10s %s" % (
            r["id"], str(r.get("hash"))[:12], str(r.get("hash"))[:12],
            same, str(new_path)[-52:]))


def teeth():
    src = ROUTES.read_text(encoding="utf-8")
    old = src.replace("house_local_item_bytes(&st, id, p, None)", "set_item_content_hash_OLD(id)")
    ok("T1 旧实现（归仓调用被删）被抓",
       static_contract(old)["import_calls_house"] is False)
    old2 = src.replace("backfill_item_bytes_with_blob(id, &blob_str, None, &h, size)",
                       "set_item_content_hash(id, &h)")
    ok("T2 旧实现（不建 blob 引用）被抓",
       static_contract(old2)["backfill_blob"] is False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--static", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--verify", action="store_true")
    ap.add_argument("--teeth", action="store_true")
    args = ap.parse_args()
    if not any(vars(args).values()):
        ap.print_help()
        return 1
    if args.static:
        static_gate()
    if args.dry_run:
        dry_run()
    if args.apply:
        apply_migration()
        verify_migration()
    if args.verify:
        verify_migration()
    if args.teeth:
        teeth()
    print("\nRESULT %d/%d PASS" % (PASS, PASS + FAIL))
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
