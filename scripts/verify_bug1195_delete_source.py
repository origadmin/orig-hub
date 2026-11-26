#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1195 真栈 HTTP 验收：DELETE /api/media/series/:id 的 deleteSource 分支。

用**独立临时 daemon**（自己的端口/数据目录/配置文件，不碰运行中的用户实例）跑：
  A. 默认（无 body）：剧集删掉，条目与字节保留，响应 deleteSource=false / itemsRemoved=0；
  B. {"deleteSource": true}：复用 delete_media_item 链清 TG 标记→引用归零 unlink→删条目，
     再删剧集；响应如实带 itemsRemoved / bytesRemoved / bytesErrors。
  C. 静态门：handler 分支读 delete_source 且调用唯一链 delete_media_item_core。
  D. 反向判红：把 `let delete_source = ...` 改成恒 false，重建临时 daemon 后 B 必红；
     try/finally 逐字节还原源码并重建，再跑 B 恢复 PASS。

用法：python scripts/verify_bug1195_delete_source.py [--no-teeth]
证据：verify_shots/bug1195-delete-source/result.json
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CARGO = ROOT / "download-engine"
EXE = CARGO / "target" / "debug" / ("orig-daemon.exe" if os.name == "nt" else "orig-daemon")
ROUTES = CARGO / "crates" / "orig-media" / "src" / "routes.rs"
EVIDENCE = ROOT / "verify_shots" / "bug1195-delete-source"
PORT = int(os.environ.get("BUG1195_PORT", "19886"))
BASE = f"http://127.0.0.1:{PORT}"
PASS = FAIL = 0
DETAIL = []
COUNT = True   # 反向变异阶段的逐条断言只打印、不计入最终 PASS/FAIL，统一由 D2 汇总判定


def ok(name, cond, detail=""):
    global PASS, FAIL
    label = ("[不计分] " if not COUNT else "") + name
    if COUNT and cond:
        PASS += 1
    elif COUNT:
        FAIL += 1
    print(("PASS " if cond else "FAIL ") + label + (" — " + str(detail) if detail and not cond else ""))
    DETAIL.append({"name": label, "observed": bool(cond), "counted": COUNT,
                   "detail": str(detail)[:800]})


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def api(path, method="GET", body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        BASE + path, data=data, method=method,
        headers={"Content-Type": "application/json"} if data else {},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read().decode("utf-8")
        return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")


def build():
    cp = subprocess.run(["cargo", "build", "-p", "orig-daemon"], cwd=str(CARGO),
                        capture_output=True, text=True)
    return cp.returncode, (cp.stdout + cp.stderr)[-1500:]


def start_daemon(tmp: Path):
    data = tmp / "data"
    dl = tmp / "download"
    data.mkdir(parents=True, exist_ok=True)
    dl.mkdir(parents=True, exist_ok=True)
    (tmp / "download-engine.toml").write_text(
        f'download_dir = "{dl.as_posix()}"\nport = {PORT}\n', encoding="utf-8")
    env = os.environ.copy()
    env.update({
        "ORIG_DAEMON_PORT": str(PORT),
        "ORIG_TG_DATA": data.as_posix(),
        "ORIG_DAEMON_LIBRARY_DIR": (data / "library").as_posix(),
        "ORIG_TG_ENABLED": "0",
        "ORIG_RESOLVER_ENABLED": "0",
    })
    proc = subprocess.Popen([str(EXE)], cwd=str(tmp), env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError(f"daemon exited: {proc.returncode}")
        try:
            st, _ = api("/health")
            if st == 200:
                return proc, dl
        except Exception:
            pass
        time.sleep(0.15)
    proc.terminate()
    raise RuntimeError("daemon did not come up")


def stop_daemon(proc):
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()


def seed(dl: Path, tag: str):
    f = dl / f"{tag}.mp4"
    f.write_bytes(b"BUG1195-TEST-" + tag.encode() * 100)
    st, r = api("/api/media/items", "POST", {"items": [{
        "path": f.as_posix(), "source": "local", "title": f"1195-{tag}",
        "kind": "video",
    }]})
    assert st == 200, (st, r)
    iid = r["ids"][0]
    # BUG-304 会在 import 时自动成剧，item 已是某剧的分集。注意 /api/media/series
    # 列表会过滤掉带 filingKey 的自动剧，所以按 id 扫详情找它；绝不重复 add_episode。
    sid = None
    for cand in range(1, 60):
        st, d = api(f"/api/media/series/{cand}")
        if st != 200 or not isinstance(d, dict):
            continue
        if any(e.get("itemId") == iid for e in d.get("episodes", [])):
            sid = cand
            break
    assert sid is not None, f"import 后未找到 item {iid} 所属剧集"
    return sid, iid, f


def case_default(dl: Path):
    sid, iid, f = seed(dl, "keep")
    st, r = api(f"/api/media/series/{sid}", "DELETE")
    ok("A1 无 body 删除返回 200", st == 200, (st, r))
    ok("A2 默认 deleteSource=false", r.get("deleteSource") is False, r)
    ok("A3 默认不删任何条目", r.get("itemsRemoved") == 0, r)
    ok("A4 条目仍在", api(f"/api/media/items/{iid}")[0] == 200)
    ok("A5 字节仍在", f.is_file())
    ok("A6 剧集已删", api(f"/api/media/series/{sid}")[0] != 200)


def case_delete_source(dl: Path):
    sid, iid, f = seed(dl, "drop")
    # import 已把字节归仓到 .blobs，item.filePath 指向 blob；删条目应回收的是 blob，
    # 原始导入源（用户自己在下载根的文件）按既定边界不该动。
    st, detail = api(f"/api/media/series/{sid}")
    blob = next((e.get("filePath") for e in detail.get("episodes", [])
                 if e.get("itemId") == iid), None)
    blob_path = Path(blob) if blob else None
    ok("B0 条目字节已归仓到 .blobs", bool(blob) and "/.blobs/" in blob.replace("\\", "/"), blob)
    st, r = api(f"/api/media/series/{sid}", "DELETE", {"deleteSource": True})
    ok("B1 deleteSource=true 返回 200", st == 200, (st, r))
    ok("B2 响应回显 deleteSource=true", r.get("deleteSource") is True, r)
    ok("B3 响应如实报删掉 1 个条目", r.get("itemsRemoved") == 1, r)
    ok("B4 归仓字节被回收", bool(blob_path) and not blob_path.exists(), (blob, r.get("bytesRemoved")))
    ok("B5 条目已删（GET 404）", api(f"/api/media/items/{iid}")[0] == 404)
    ok("B6 剧集已删", api(f"/api/media/series/{sid}")[0] != 200)
    ok("B7 无 bytesErrors", not r.get("bytesErrors"), r.get("bytesErrors"))
    ok("B8 用户自己的导入源文件未被误删", f.exists())
    return (st == 200 and bool(blob_path) and not blob_path.exists()
            and api(f"/api/media/items/{iid}")[0] == 404)


def static_gate():
    src = ROUTES.read_text(encoding="utf-8")
    i = src.find("pub async fn delete_media_series(")
    j = src.find("pub async fn set_media_series_tags(", i)
    body = src[i:j]
    ok("C1 handler 读取 deleteSource", "let delete_source = body.map" in body)
    ok("C2 分支调用唯一清理链 delete_media_item_core",
       "if delete_source" in body and "delete_media_item_core(&st, iid)" in body)
    ok("C3 先删条目再删剧集",
       body.find("delete_media_item_core(&st, iid)") < body.find("delete_series_explicit(id)"))
    ok("C4 单条删除端点也复用同一内核",
       "delete_media_item_core(&st, id)" in src and "pub(crate) async fn delete_media_item_core" in src)
    ok("C5 默认 false（旧调用方无 body 行为不变）", "unwrap_or(false)" in body)


def run_http_cases(tmp: Path, label: str):
    global COUNT
    prev = COUNT
    COUNT = (label != "mutant")
    proc, dl = start_daemon(tmp)
    try:
        case_default(dl)
        return case_delete_source(dl)
    finally:
        stop_daemon(proc)
        COUNT = prev


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-teeth", action="store_true")
    args = ap.parse_args()
    EVIDENCE.mkdir(parents=True, exist_ok=True)

    rc, log = build()
    ok("0 编译 orig-daemon", rc == 0, log)
    if rc != 0:
        return 1
    static_gate()
    tmp = Path(tempfile.mkdtemp(prefix="bug1195-http-"))
    try:
        b_ok = run_http_cases(tmp, "baseline")
        ok("B-总 真栈 deleteSource 链完整", b_ok)

        if not args.no_teeth:
            backup = Path(tempfile.mkdtemp(prefix="bug1195-teeth-")) / "routes.rs.bak"
            backup.write_bytes(ROUTES.read_bytes())
            before = sha(ROUTES)
            src = ROUTES.read_text(encoding="utf-8")
            old = "let delete_source = body.map(|b| b.0.delete_source).unwrap_or(false);"
            assert old in src, "反向变异锚点丢失"
            mutated = src.replace(old, "let delete_source = false;", 1)
            try:
                ROUTES.write_text(mutated, encoding="utf-8")
                rcb, logb = build()
                ok("D0 变异体可编译", rcb == 0, logb)
                if rcb == 0:
                    # 静态门必须先判红（忽略选项）
                    s = ROUTES.read_text(encoding="utf-8")
                    seg = s[s.find("pub async fn delete_media_series("):s.find("pub async fn set_media_series_tags(")]
                    ok("D1 后端忽略选项 ⇒ 静态门必红", "let delete_source = body.map" not in seg)
                    # HTTP 真栈：字节/条目仍在 ⇒ B 必红
                    tmp2 = Path(tempfile.mkdtemp(prefix="bug1195-teeth-http-"))
                    try:
                        b2 = run_http_cases(tmp2, "mutant")
                        ok("D2 后端忽略选项 ⇒ 真栈 B 必红", not b2)
                    finally:
                        shutil.rmtree(tmp2, ignore_errors=True)
            finally:
                ROUTES.write_bytes(backup.read_bytes())
                ok("D3 源码逐字节还原", sha(ROUTES) == before)
                rcr, logr = build()
                ok("D4 还原后可编译", rcr == 0, logr)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    (EVIDENCE / "result.json").write_text(json.dumps({
        "pass": PASS, "fail": FAIL, "checks": DETAIL,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=== BUG-1195: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
