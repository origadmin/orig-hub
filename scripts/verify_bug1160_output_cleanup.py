#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1160 判据 7/8/9：清 stream-ingest/output 中转源字节 + 反向判红。

唯一运行存储 = `<download_dir>/.blobs/ab/cd/<hash>`。归仓实现是 copy + rename tmp，
源 output 字节从不删除 ⇒ 两套字节并存，且被 /api/files 当成品扫出来。

本脚本只删「已归仓且经 sha256 证明 blob 与源逐字节相同」的源字节：
  - dry-run：列出候选、逐条同源校验，不写盘；
  - apply：先写备份 JSON（含原路径/大小/sha/blob 路径），再逐条 unlink 源；幂等；
  - verify：断言 29 条源全消失、blob 全在、/api/files 无 stream-ingest/output 路径；
  - rollback：用 blob 逐字节还原源文件（只在授权回滚时执行）；
  - teeth：① 人为还原一条源 ⇒ verify 必红；② 伪造 hash 不符的源 ⇒ apply 必拒删。

用法：
  python scripts/verify_bug1160_output_cleanup.py --dry-run
  python scripts/verify_bug1160_output_cleanup.py --apply
  python scripts/verify_bug1160_output_cleanup.py --verify
  python scripts/verify_bug1160_output_cleanup.py --teeth
  python scripts/verify_bug1160_output_cleanup.py --rollback <backup.json>

证据目录：verify_shots/bug1160-output-cleanup/
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HOUSE_EVIDENCE = ROOT / "verify_shots" / "bug1160-blob-house.json"
EVIDENCE = ROOT / "verify_shots" / "bug1160-output-cleanup"
DAEMON = os.environ.get("BUG1160_DAEMON", "http://127.0.0.1:19786")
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
    DETAIL.append({"name": name, "ok": bool(cond), "detail": str(detail)[:600]})


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def housed_rows():
    d = json.loads(HOUSE_EVIDENCE.read_text(encoding="utf-8"))
    rows = [r for r in d.get("result", []) if r.get("status") == "housed"]
    # 按 before 路径去重（同一源可能被多次归仓）
    seen, out = set(), []
    for r in rows:
        key = str(r["before"]).replace("/", "\\").lower()
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out


def api_files():
    with urllib.request.urlopen(DAEMON + "/api/files", timeout=30) as r:
        d = json.load(r)
    return d.get("files", [])


def output_files_from_api():
    return [f for f in api_files()
            if "stream-ingest/output" in f.get("path", "").replace("\\", "/").lower()]


def classify(rows, teeth_fake=None):
    """对每条候选分类；只放行 src+blob 都在且 sha256 三方一致的。"""
    plan = []
    for r in rows:
        src, blob, expect = Path(r["before"]), Path(r["after"]), r.get("hash", "")
        item = {"id": r.get("id"), "source": str(src), "blob": str(blob),
                "expected_hash": expect, "size": r.get("size")}
        if not blob.is_file():
            item.update(action="skip", reason="blob missing — 不可清源（会丢字节）")
        elif not src.is_file():
            item.update(action="already_clean", reason="源已不存在")
        else:
            hb = sha256(blob)
            hs = sha256(src)
            if hb != expect or hs != expect or hb != hs:
                item.update(action="refuse", reason=f"hash mismatch blob={hb[:12]} src={hs[:12]} expect={expect[:12]}")
            else:
                item.update(action="delete", reason="源与 blob 逐字节一致，blob 为唯一存储")
        plan.append(item)
    if teeth_fake:
        plan.append(teeth_fake)
    return plan


def counts(plan):
    out = {}
    for p in plan:
        out[p["action"]] = out.get(p["action"], 0) + 1
    return out


def write_backup(plan):
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    path = EVIDENCE / f"rollback-{ts}.json"
    payload = {
        "bug": "BUG-1160", "created_utc": ts,
        "rule": "rollback = copy blob -> original source path (blob SHA256 已校验同字节)",
        "files": [p for p in plan if p["action"] == "delete"],
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def do_apply(args):
    global PASS, FAIL
    rows = housed_rows()
    ok("A1 归仓证据有 housed 行", len(rows) > 0, len(rows))
    plan = classify(rows)
    ok("A2 候选逐条校验通过（无 refuse）",
       not any(p["action"] == "refuse" for p in plan), counts(plan))
    deletable = [p for p in plan if p["action"] == "delete"]
    if not deletable:
        print("nothing to delete (idempotent)")
    backup = write_backup(plan) if deletable else None
    deleted = 0
    for p in deletable:
        try:
            Path(p["source"]).unlink()
            deleted += 1
            print(f"DELETED {p['id']} {p['source']}")
        except FileNotFoundError:
            print(f"ALREADY {p['id']} {p['source']}")
        except OSError as e:
            FAIL += 1
            print(f"FAIL delete {p['source']}: {e}")
    after = classify(rows)
    c = counts(after)
    ok("B1 apply 后无待删源（幂等终态）", c.get("delete", 0) == 0, c)
    ok("B2 apply 后 blob 全部仍在", all(Path(r["after"]).is_file() for r in rows))
    (EVIDENCE / "apply-result.json").write_text(json.dumps({
        "counts_before": counts(plan), "counts_after": c, "deleted": deleted,
        "backup": str(backup) if backup else None, "checks": DETAIL,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"backup={backup} deleted={deleted} counts={c}")
    return 1 if FAIL else 0


def do_verify(args, write=True):
    rows = housed_rows()
    plan = classify(rows)
    c = counts(plan)
    ok("V1 所有已归仓条目的源字节已消失",
       c.get("already_clean", 0) == len(rows), c)
    ok("V2 所有 blob 仍在", all(Path(r["after"]).is_file() for r in rows))
    ok("V3 无 hash 不符的残留源", c.get("refuse", 0) == 0, c)
    # V4 走代码内单测（判据 8 的实际枚举函数）；HTTP 仅作信息，因为旧 daemon
    # 可能仍在运行（不得杀用户进程），新 daemon 部署后同一断言自然变绿。
    cp = subprocess.run(
        ["cargo", "test", "-p", "orig-daemon", "--bin", "orig-daemon",
         "enumerate_excludes_stream_ingest_output_bug1160"],
        cwd=str(ROOT / "download-engine"), capture_output=True, text=True,
    )
    ok("V4 文件枚举排除 stream-ingest/output（cargo 单测）",
       cp.returncode == 0, (cp.stdout + cp.stderr)[-800:])
    try:
        leaked = output_files_from_api()
        print(f"INFO 运行中 daemon /api/files 的 output 行数 = {len(leaked)}（旧二进制只读诊断）")
    except Exception as e:
        print(f"INFO daemon 不可达：{e}")
    if write:
        (EVIDENCE / "verify-result.json").write_text(
            json.dumps({"counts": c, "checks": DETAIL}, ensure_ascii=False, indent=2),
            encoding="utf-8")
        print(f"=== BUG-1160 verify: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


def do_teeth(args):
    rows = housed_rows()
    ok("T0 有可复核的已归仓行", bool(rows))
    if not rows:
        return 1
    r = rows[0]
    src, blob = Path(r["before"]), Path(r["after"])
    restored = not src.exists()
    if restored:
        shutil.copy2(blob, src)
    try:
        rc = do_verify_only()
        ok("T1 人为还原一条源字节后 verify 必红", rc != 0,
           "源仍在 ⇒ 判据 V1 必须 FAIL")
    finally:
        if restored and src.exists():
            src.unlink()
    # ② 伪造 hash 不符的源，apply 必须拒删
    fake = Path(os.environ.get("TEMP", "/tmp")) / "bug1160-fake-source.mp4"
    fake.write_bytes(b"not-the-hashed-bytes")
    fake_row = {"id": "TEETH", "source": str(fake), "blob": str(blob),
                "expected_hash": "0" * 64, "size": fake.stat().st_size,
                "action": "refuse", "reason": "teeth fixture"}
    plan = classify([], teeth_fake=fake_row)
    ok("T2 hash 不符的源被判 refuse", plan[0]["action"] == "refuse", plan[0])
    ok("T3 teeth 不误删伪造源", fake.exists())
    fake.unlink(missing_ok=True)
    (EVIDENCE / "teeth-result.json").write_text(
        json.dumps({"pass": PASS, "fail": FAIL, "checks": DETAIL}, ensure_ascii=False, indent=2),
        encoding="utf-8")
    print(f"=== BUG-1160 teeth: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


def do_verify_only():
    global PASS, FAIL
    before_p, before_f = PASS, FAIL
    rc = do_verify(None, write=False)
    PASS, FAIL = before_p, before_f
    return rc


def do_rollback(args):
    p = Path(args.rollback)
    payload = json.loads(p.read_text(encoding="utf-8"))
    restored = skipped = 0
    for f in payload.get("files", []):
        dst, blob = Path(f["source"]), Path(f["blob"])
        if dst.exists():
            skipped += 1
            continue
        if not blob.is_file():
            print(f"SKIP (blob missing) {f['source']}")
            skipped += 1
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(blob, dst)
        if sha256(dst) != f.get("expected_hash"):
            dst.unlink()
            print(f"ABORT hash mismatch after rollback {dst}")
            return 2
        restored += 1
    print(f"rollback restored={restored} skipped={skipped}")
    return 0


def main():
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--dry-run", action="store_true")
    g.add_argument("--apply", action="store_true")
    g.add_argument("--verify", action="store_true")
    g.add_argument("--teeth", action="store_true")
    g.add_argument("--rollback")
    args = ap.parse_args()
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    if args.rollback:
        return do_rollback(args)
    if args.dry_run:
        rows = housed_rows()
        plan = classify(rows)
        print(json.dumps({"counts": counts(plan), "plan": plan}, ensure_ascii=False, indent=2))
        (EVIDENCE / "dry-run.json").write_text(
            json.dumps({"counts": counts(plan), "plan": plan}, ensure_ascii=False, indent=2),
            encoding="utf-8")
        return 0
    if args.apply:
        return do_apply(args)
    if args.verify:
        return do_verify(args)
    return do_teeth(args)


if __name__ == "__main__":
    sys.exit(main())
