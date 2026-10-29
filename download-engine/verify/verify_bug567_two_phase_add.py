#!/usr/bin/env python3
"""BUG-567 验收：添加下载两阶段化（先落记录 → 后台解析 → 更新下载信息）。

判定（对真实运行栈的 daemon）：
  P1 POST /api/downloads 对不可达 URL 在 ~ms 级返回 201，响应体带 id + filename
     （修前：同步探测，卡满超时窗口后 500，一条记录都不留）；
  P2 提交后立即可见 status=resolving 的占位行（filename=URL 末段、total=0）；
  P3 解析失败后占位行翻 status=error 且带非空 error 文案（行留在列表，不消失）；
  P4 resolving 行可被 cancel 撤销（无活体句柄也 200），撤销后行消失且不复活
     （后台 record_exists 守卫）；
  P5 验收夹具自己清干净：残留 = 0。
"""
import json
import sys
import time
import urllib.request
import urllib.error

DAEMON = "http://127.0.0.1:19786"
# 不可达端口：连接立即被拒，探测必然失败（不碰真实网络）。
UNREACHABLE = "http://127.0.0.1:9/orig-bug567-probe.bin"

results = []


def ok(name, cond, detail=""):
    results.append(("PASS" if cond else "FAIL", name, detail))


def req(method, path, body=None, timeout=10):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(
        DAEMON + path, data=data, method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode() or "{}")
        except Exception:
            return e.code, {}


def find_row(rows, rid):
    # 统一列表的行 id 带 `dl:` 来源前缀；POST/DELETE 端点用裸 id。按后缀匹配。
    for r in rows:
        if r.get("id", "").endswith(rid):
            return r
    return None


def get_all():
    st, body = req("GET", "/api/downloads")
    return body if isinstance(body, list) else body.get("tasks", [])


def wait_status(rid, want, timeout_s, contain=None):
    """轮询直到 id 的 status 进入 want（或包含 contain 子串），超时返回最后快照。"""
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        last = find_row(get_all(), rid)
        if last is None:
            return None
        s = last.get("status", "")
        if s == want or (contain and contain in s):
            return last
        time.sleep(0.3)
    return last


def main():
    created = []

    # P1: 两阶段 —— 201 快速返回（修前这里会卡到探测超时才 5xx）
    t0 = time.time()
    st, body = req("POST", "/api/downloads", {"url": UNREACHABLE})
    elapsed = time.time() - t0
    rid = body.get("id")
    ok("P1 201 快速返回且带 id/filename",
       st == 201 and bool(rid) and body.get("filename") == "orig-bug567-probe.bin",
       f"status={st} elapsed={elapsed:.2f}s body={json.dumps(body, ensure_ascii=False)[:120]}")
    if not rid:
        print_report()
        return
    created.append(rid)
    ok("P1a 返回耗时 < 2s（无同步探测阻塞）", elapsed < 2.0, f"elapsed={elapsed:.2f}s")

    # P2: 占位行立刻可见（resolving / total=0）
    row = find_row(get_all(), rid)
    ok("P2 提交后立即可见 resolving 占位行",
       row is not None and row.get("status") == "resolving" and row.get("total", 0) == 0,
       f"row={json.dumps(row, ensure_ascii=False)[:160] if row else 'None'}")

    # P3: 解析失败 → error 留行可重试（不是消失）
    row = wait_status(rid, "error", 20)
    ok("P3 解析失败翻 error 且带原因、行保留",
       row is not None and row.get("status") == "error" and bool(row.get("error")),
       f"status={row.get('status') if row else None} error={str(row.get('error'))[:80] if row else None}")

    # P3a: error 行可重试（端点受理；探测仍失败则行保持 error —— 记录不丢）
    st2, body2 = req("POST", f"/api/downloads/{rid}/retry")
    ok("P3a retry 端点受理 error 行", st2 in (200, 502), f"status={st2} body={json.dumps(body2, ensure_ascii=False)[:100]}")

    # P4: resolving 行撤销（无活体句柄的 cancel）→ 行消失且不复活
    st3, body3 = req("POST", "/api/downloads", {"url": UNREACHABLE})
    rid2 = body3.get("id", "")
    if rid2:
        created.append(rid2)
    st4, body4 = req("POST", f"/api/downloads/{rid2}?action=cancel")
    ok("P4a resolving 行 cancel 受理", st4 == 200 and body4.get("status") == "cancelled",
       f"status={st4} body={json.dumps(body4, ensure_ascii=False)[:100]}")
    gone = find_row(get_all(), rid2) is None
    time.sleep(3.0)  # 等后台探测落地，验证 record_exists 守卫不复活
    still_gone = find_row(get_all(), rid2) is None
    ok("P4b 撤销后行消失且不复活", gone and still_gone,
       f"立即消失={gone} 3s 后仍在={not still_gone}")

    # P5: 清理夹具
    residue = []
    for cid in created:
        req("DELETE", f"/api/downloads/{cid}")
    time.sleep(0.5)
    for cid in created:
        if find_row(get_all(), cid) is not None:
            residue.append(cid)
    ok("P5 夹具残留 = 0", len(residue) == 0, f"residue={residue}")

    print_report()


def print_report():
    fails = 0
    for verdict, name, detail in results:
        print(f"{verdict} {name}" + (f" | {detail}" if detail else ""))
        if verdict == "FAIL":
            fails += 1
    print(f"\n合计 {len(results)} 项，PASS {len(results) - fails}，FAIL {fails}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
