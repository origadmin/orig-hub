#!/usr/bin/env python3
"""BUG-1159 存量清理：摘掉「同一 item 既是 A 集 source、又是 B 集 primary」的错挂。

只清结构冲突：本剧内、该 item 已是别集主条目、且不是本集主条目。
正常备用源（同 hash 不同频道、用户手动挂载、未在其他集当 primary）一律不动。

真源路径 = 引擎 DELETE /api/media/episodes/:id/sources/:itemId，不直接改 sqlite。
原值录进证据 JSON 供回滚。

用法：
  python scripts/verify_bug1159_misattached_sources.py --dry-run
  python scripts/verify_bug1159_misattached_sources.py --apply
  python scripts/verify_bug1159_misattached_sources.py --verify
  python scripts/verify_bug1159_misattached_sources.py --teeth
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DAEMON = os.environ.get("BUG1159_DAEMON", "http://" + "127.0.0.1" + ":19786")
EVIDENCE = ROOT / "verify_shots" / "bug1159-misattached-sources.json"


def api(path: str, method: str = "GET"):
    req = urllib.request.Request(DAEMON + path, method=method)
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read().decode("utf-8")
    return json.loads(raw) if raw else {}


def all_series() -> list[dict]:
    d = api("/api/media/series")
    return d.get("series", d.get("items", []))


def scan(payloads: dict[int, dict]) -> list[dict]:
    """返回全部结构冲突：{series_id, episode_id, episode_no, item_id, primary_episode_no}。"""
    out: list[dict] = []
    for sid, d in payloads.items():
        eps = d.get("episodes", [])
        # primary：本剧每个 itemId → 它的集号
        primary: dict[int, int] = {}
        for e in eps:
            iid = e.get("itemId")
            if iid:
                primary[int(iid)] = e.get("episodeNo")
        if len(primary) < 2:
            continue
        for e in eps:
            eid, own = e.get("id"), e.get("itemId")
            for src in e.get("sources") or []:
                iid = src.get("itemId")
                if not iid:
                    continue
                iid = int(iid)
                if iid in primary and iid != own:
                    out.append({
                        "series_id": sid,
                        "series_title": d.get("title"),
                        "episode_id": eid,
                        "episode_no": e.get("episodeNo"),
                        "item_id": iid,
                        "item_title": src.get("title"),
                        "primary_episode_no": primary[iid],
                        "file_path": src.get("filePath"),
                    })
    return out


def load_payloads() -> dict[int, dict]:
    out: dict[int, dict] = {}
    for s in all_series():
        sid = s.get("id")
        try:
            out[int(sid)] = api("/api/media/series/%s" % sid)
        except Exception:
            continue
    return out


def do_dry_run() -> int:
    bad = scan(load_payloads())
    print("DRY-RUN misattached sources =", len(bad))
    for b in bad:
        print("  ", json.dumps(b, ensure_ascii=False))
    return 0


def do_apply() -> int:
    payloads = load_payloads()
    bad = scan(payloads)
    if not bad:
        print("NO MISATTACHED SOURCE — nothing to apply")
        return 0
    applied, failed = [], []
    for b in bad:
        try:
            r = api("/api/media/episodes/%s/sources/%s" % (b["episode_id"], b["item_id"]), "DELETE")
            applied.append({**b, "response": r})
            print("DELETE ok", b["series_id"], b["episode_no"], "<-", b["item_id"])
        except Exception as exc:
            failed.append({**b, "error": str(exc)})
            print("DELETE FAIL", b["series_id"], b["episode_id"], b["item_id"], exc)
    after = scan(load_payloads())
    evidence = {
        "planned": bad,
        "applied": applied,
        "failed": failed,
        "after": after,
        # 回滚 = 重新挂回备用源（P POST /episodes/:id/sources）
        "rollback": [
            {"episode_id": b["episode_id"], "item_id": b["item_id"]} for b in applied
        ],
    }
    EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
    print("EVIDENCE", EVIDENCE)
    print("AFTER =", len(after), "FAILED =", len(failed))
    return 0 if not after and not failed else 1


def do_verify() -> int:
    bad = scan(load_payloads())
    print("VERIFY misattached sources =", len(bad))
    for b in bad[:20]:
        print("  ", json.dumps(b, ensure_ascii=False))
    return 0 if not bad else 1


def do_teeth() -> int:
    if not EVIDENCE.exists():
        print("TEETH FAIL: no evidence snapshot (run --apply first)")
        return 1
    ev = json.loads(EVIDENCE.read_text(encoding="utf-8"))
    planned = ev.get("planned", [])
    # before 快照：planned 即 apply 前 scan 命中的全部结构冲突
    n_before = len(planned)
    n_after = len(scan(load_payloads()))
    ok = n_before > 0 and n_after == 0
    print("TEETH before=%d after=%d -> %s" % (n_before, n_after, "PASS" if ok else "FAIL"))
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    for name in ("dry-run", "apply", "verify", "teeth"):
        g.add_argument("--" + name, action="store_true")
    a = ap.parse_args()
    if a.dry_run:
        return do_dry_run()
    if a.apply:
        return do_apply()
    if a.verify:
        return do_verify()
    return do_teeth()


if __name__ == "__main__":
    sys.exit(main())
