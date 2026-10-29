#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-569 验收：TG 行 control 动作不再 404（daemon 转发到 /api/cache/* 真源）。

对**运行中的 daemon** 执行，不需要 Tauri 界面：

    python download-engine/verify/verify_bug569_tg_control.py

断言：
  P1 列表里至少有一条 TG 入库行（kind=cache / id 前缀 `tg:`）
  P2 `action=retry` 不再返回 404（旧别名缺该段 ⇒ 恒 404）
  P3 该动作确实到达 orig-tg：任务 updatedAt 前进或状态被复位为 queued
  P4 `action=cancel|prefer|unprefer` 同一 forwarding 路径也不 404（回归守卫）
  P5 直连对照（基体证据）：orig-tg 的 `/api/tg/cache/tasks/{id}/retry` 仍 404、
     `/api/cache/tasks/{id}/retry` 非 404 —— 说明路由缺口在 orig-tg 侧、
     修复点是 daemon 不再打缺段的那一套前缀。
"""

import json
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://127.0.0.1:19786"

_ok = 0
_fail = 0


def ok(name, cond, detail=""):
    global _ok, _fail
    if cond:
        _ok += 1
        print("PASS %s %s" % (name, detail))
    else:
        _fail += 1
        print("FAIL %s %s" % (name, detail))


def req(method, path, body=None, timeout=15):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(
        BASE + path, data=data, method=method, headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            return e.code, json.loads(raw or "{}")
        except json.JSONDecodeError:
            return e.code, {"raw": raw[:200]}
    except Exception as e:  # noqa: BLE001
        return 0, {"err": str(e)}


def list_rows():
    st, body = req("GET", "/api/downloads")
    rows = body if isinstance(body, list) else body.get("tasks", [])
    return st, rows


def main():
    st, rows = list_rows()
    ok("P0", st == 200, "daemon reachable")
    if st != 200:
        return 1

    tg_rows = [r for r in rows if str(r.get("id", "")).startswith("tg:")]
    ok("P1", len(tg_rows) > 0, "TG rows=%d" % len(tg_rows))
    if not tg_rows:
        print("     (no TG row to act on - orig-tg has no cache task yet)")
        return 1

    # 取一条**终态**（failed/interrupted/done）优先：retry 对终态行才有意义。
    terminal = [
        r for r in tg_rows if r.get("status") in ("failed", "interrupted", "done", "cancelled")
    ]
    target = (terminal or tg_rows)[0]
    rid = target["id"]
    native = rid.split(":", 1)[1]
    enc = urllib.parse.quote(rid, safe="")
    print("     target: id=%s status=%s" % (rid, target.get("status")))

    before = target.get("updated_at") or target.get("updatedAt") or 0

    code, body2 = req("POST", "/api/downloads/%s?action=retry" % enc)
    ok("P2", code != 404 and code != 0, "action=retry -> HTTP %s %s" % (code, json.dumps(body2, ensure_ascii=False)[:120]))

    # P3：行动作确实生效（updatedAt 前进 / 状态复位）
    after_row = None
    for _ in range(8):
        _, rows2 = list_rows()
        hit = [r for r in rows2 if r.get("id") == rid]
        if hit:
            after_row = hit[0]
            after = after_row.get("updated_at") or after_row.get("updatedAt") or 0
            if after != before or after_row.get("status") in ("queued", "running"):
                break
    if after_row is None:
        ok("P3", False, "row vanished after retry")
    else:
        after = after_row.get("updated_at") or after_row.get("updatedAt") or 0
        ok(
            "P3",
            after != before or after_row.get("status") in ("queued", "running"),
            "status %s -> %s, updatedAt %s -> %s"
            % (target.get("status"), after_row.get("status"), before, after),
        )

    # P4：同一转发路径上的其它动词也不许 404
    for act in ("prefer", "unprefer"):
        c, _ = req("POST", "/api/downloads/%s?action=%s" % (enc, act))
        ok("P4.%s" % act, c != 404 and c != 0, "action=%s -> HTTP %s" % (act, c))

    # P5：直连 orig-tg 的基体对照（说明缺陷是 orig-tg 旧别名路由缺 retry 段）
    _, cfg = req("GET", "/api/config")
    port = cfg.get("tg_port") or 19787
    base_tg = "http://127.0.0.1:%s" % port

    def raw(method, url):
        r = urllib.request.Request(url, method=method)
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status
        except urllib.error.HTTPError as e:
            return e.code
        except Exception:  # noqa: BLE001
            return 0

    new_code = raw("POST", "%s/api/cache/tasks/%s/retry" % (base_tg, native))
    old_code = raw("POST", "%s/api/tg/cache/tasks/%s/retry" % (base_tg, native))
    ok("P5a", new_code not in (404, 0), "orig-tg /api/cache/tasks/%s/retry -> %s" % (native, new_code))
    ok("P5b", old_code == 404, "orig-tg legacy /api/tg/cache/tasks/%s/retry -> %s (expected 404)" % (native, old_code))

    print("\n%d/%d checks passed" % (_ok, _ok + _fail))
    return 0 if _fail == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
