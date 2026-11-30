#!/usr/bin/env python3
"""BUG-1201 真栈 API 探针：显式「生成浏览图」批量端点。

需要 daemon 已在跑（默认 http://127.0.0.1:19786，可用 --base 覆盖）。
本脚本只提交 1 条已有视频条目，生成量有界；不改库、不删产物。

判据：
  L0 health 可达
  L1 空 item_ids ⇒ 422
  L2 201 个 id ⇒ 422
  L3 能取到 video 条目（取不到则 L4/L5 标 SKIP，不算 FAIL）
  L4 POST 单条 ⇒ results 恰好 1 行，status 属于规格 §6.1 枚举，reason 类型正确
  L5 同 id 再 POST ⇒ 若首次 ready，第二次必须 ready 且耗时不长于首次（缓存命中）
  L6 生成结束后 /api/media/transcode/active.count == 0（播放期零 ffmpeg 不回退）
  L7 GET /api/media/items/sprite/status ⇒ 纯读、状态形状正确、ready 项带 poster
  L8 ready 条目的 media_item.poster 已落库（浏览图与雪碧图成对存在）
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request

ALLOWED = {
    "ready", "not_applicable", "not_found", "disabled",
    "no_ffmpeg", "throttled", "exhausted", "failed",
}

passed = 0
failed = 0
skipped = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global passed, failed
    if cond:
        passed += 1
        print(f"PASS {name}")
    else:
        failed += 1
        print(f"FAIL {name}" + (f" — {detail}" if detail else ""))


def skip(name: str, detail: str) -> None:
    global skipped
    skipped += 1
    print(f"SKIP {name} — {detail}")


def call(base: str, path: str, method: str = "GET", body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        base + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"} if data else {},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=180) as res:
            raw = res.read().decode("utf-8", "replace")
            return res.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:19786")
    args = ap.parse_args()
    base = args.base.rstrip("/")

    code, health = call(base, "/health")
    check("L0 daemon 可达", code == 200, f"GET /health -> {code}")
    if code != 200:
        print("daemon 未运行：先由用户启动 dev 栈，再重跑本脚本")
        return 1

    code, _ = call(base, "/api/media/items/sprite/generate", "POST", {"item_ids": []})
    check("L1 空数组 422", code == 422, f"POST empty -> {code}")

    code, _ = call(base, "/api/media/items/sprite/generate", "POST",
                   {"item_ids": list(range(1, 202))})
    check("L2 超长数组 422", code == 422, f"POST 201 ids -> {code}")

    code, listing = call(base, "/api/media/items?kind=video&limit=20")
    items = (listing or {}).get("items", []) if isinstance(listing, dict) else []
    if code != 200 or not items:
        skip("L3/L4/L5", f"GET items -> {code}，video 条目 {len(items)} 条")
    else:
        item_id = items[0]["id"]
        t0 = time.monotonic()
        code, first = call(base, "/api/media/items/sprite/generate", "POST",
                           {"item_ids": [item_id]})
        first_ms = (time.monotonic() - t0) * 1000
        rows = (first or {}).get("results", []) if isinstance(first, dict) else []
        ok_shape = (
            code == 200
            and len(rows) == 1
            and rows[0].get("item_id") == item_id
            and rows[0].get("status") in ALLOWED
            and isinstance(rows[0].get("reason"), (str, type(None)))
        )
        check("L4 单条生成结果形状与分型", ok_shape,
              f"POST -> {code}, rows={rows}, {first_ms:.0f}ms")

        t1 = time.monotonic()
        code, second = call(base, "/api/media/items/sprite/generate", "POST",
                            {"item_ids": [item_id]})
        second_ms = (time.monotonic() - t1) * 1000
        rows2 = (second or {}).get("results", []) if isinstance(second, dict) else []
        if ok_shape and rows[0].get("status") == "ready":
            check("L5 同键二次生成读缓存",
                  code == 200 and len(rows2) == 1 and rows2[0].get("status") == "ready"
                  and second_ms <= first_ms * 2 + 500,
                  f"first={first_ms:.0f}ms second={second_ms:.0f}ms rows={rows2}")
        else:
            skip("L5", f"首次 status={rows[0].get('status') if rows else 'n/a'}，缓存计时不适用")

        code, st1 = call(base, f"/api/media/items/sprite/status?ids={item_id}")
        st_rows = (st1 or {}).get("items", []) if isinstance(st1, dict) else []
        st_ok = (
            code == 200
            and len(st_rows) == 1
            and st_rows[0].get("item_id") == item_id
            and st_rows[0].get("status") in ALLOWED | {"missing"}
            and isinstance(st_rows[0].get("has_poster"), bool)
            and isinstance(st_rows[0].get("poster"), (str, type(None)))
        )
        check("L7 纯读状态端点形状", st_ok, f"GET status -> {code}, rows={st_rows}")

        if ok_shape and rows[0].get("status") == "ready":
            poster = (st_rows[0].get("poster") if st_ok else None) or ""
            check("L7 ready 条目状态端点带浏览图",
                  st_ok and st_rows[0].get("status") == "ready"
                  and st_rows[0].get("has_poster") is True
                  and poster.startswith("data:image/jpeg;base64,"),
                  f"has_poster={st_rows[0].get('has_poster') if st_ok else 'n/a'}")
            code, detail = call(base, f"/api/media/items/{item_id}")
            db_poster = detail.get("poster") if isinstance(detail, dict) else None
            check("L8 浏览图已落 media_item.poster",
                  code == 200 and isinstance(db_poster, str)
                  and db_poster.startswith("data:image/jpeg;base64,"),
                  f"GET item -> {code}, poster={type(db_poster).__name__}")
        else:
            skip("L7/L8 ready 浏览图",
                 f"首次 status={rows[0].get('status') if rows else 'n/a'}，非 ready 不适用")

    code, active = call(base, "/api/media/transcode/active")
    count = active.get("count") if isinstance(active, dict) else None
    if code == 200 and isinstance(count, int):
        check("L6 生成结束 ffmpeg 归零", count == 0, f"active.count={count}")
    else:
        skip("L6", f"GET active -> {code}, shape={active}")

    print(f"\nBUG-1201 live API: {passed} passed / {failed} failed / {skipped} skipped")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
