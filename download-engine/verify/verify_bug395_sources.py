#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BUG-520 子项验收：来源健康统一由 `/api/downloads`（= ActivitySnapshot.sources）携带，
冗余的独立端点 `/api/sources` 已移除（BUG-519 / BUG-520 裁定「sources 绝对没用、
不符合接口标准设计」）。

用法：
  python verify_bug395_sources.py --base http://127.0.0.1:19786

判据：
  1. GET /api/sources ⇒ 404（冗余端点已删除，健康不再是第二个请求面）；
  2. GET /api/downloads?scope=all ⇒ 200，JSON 含 sources[]（每项 kind/available，无 count）、
     counts{download,cache}、generated_at；
  3. sources[] 的 available 在 scope=active 与 scope=all 间口径一致；
  4. counts.download / counts.cache 必须分别等于其 tasks 中对应 kind 的实际条数
     （scope=active 与 scope=all 各验一次）；
  5. sources[] 不再含 count 字段（BUG-395 第二步遗留约束仍成立）。
"""
import argparse
import json
import sys
import urllib.request


def get_json(base: str, path: str):
    try:
        with urllib.request.urlopen(f"{base}{path}", timeout=30) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:  # 404 等是合法断言对象，不是异常退出
        return e.code, None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:19786")
    args = ap.parse_args()

    # 1. 冗余端点已移除
    st_src, _ = get_json(args.base, "/api/sources")
    assert st_src == 404, f"/api/sources 应已移除（404），实际 {st_src}"

    # 2. 统一端点携带健康 + 计数
    st, snap = get_json(args.base, "/api/downloads?scope=all")
    assert st == 200, f"/api/downloads 非 200: {st}"
    assert isinstance(snap.get("sources"), list), "缺少 sources[]"
    assert isinstance(snap.get("counts"), dict), "缺少 counts"
    assert "generated_at" in snap, "缺少 generated_at"
    for s in snap["sources"]:
        assert "kind" in s and "available" in s, "source 缺 kind/available"
        assert "count" not in s, "sources[] 不应含 count（BUG-395 第二步）"

    # 3. available 口径在 scope 间一致
    _, act = get_json(args.base, "/api/downloads?scope=active")
    assert act is not None and act.get("sources"), "/api/downloads?scope=active 缺 sources"
    amap = {s["kind"]: s for s in act.get("sources", [])}
    for s in snap["sources"]:
        a = amap.get(s["kind"])
        assert a is not None, f"scope=active 缺来源 {s['kind']}"
        assert a["available"] == s["available"], (
            f"available 口径不一致 kind={s['kind']}: "
            f"scope=all={s['available']} scope=active={a['available']}"
        )

    # 4. counts 判据：scope=active / scope=all 各自 counts 等于 tasks 实际条数
    for scope in ("active", "all"):
        _, s2 = get_json(args.base, f"/api/downloads?scope={scope}")
        dl = sum(1 for t in s2.get("tasks", []) if t.get("kind") == "download")
        ca = sum(1 for t in s2.get("tasks", []) if t.get("kind") == "cache")
        assert s2["counts"]["download"] == dl, (
            f"scope={scope} counts.download={s2['counts']['download']} != tasks download={dl}"
        )
        assert s2["counts"]["cache"] == ca, (
            f"scope={scope} counts.cache={s2['counts']['cache']} != tasks cache={ca}"
        )

    print("PASS: 冗余端点 /api/sources 已移除（404）；")
    print("      来源健康统一由 /api/downloads.sources 携带；")
    print("      counts 已上移至顶层且等于 tasks 实际条数；sources[] 不再含 count。")
    print(f"  /api/downloads.sources = {snap['sources']}")
    print(f"  /api/downloads.counts  = {snap['counts']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
