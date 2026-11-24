#!/usr/bin/env python3
"""BUG-1158 数据侧收尾：清理「区间覆盖号内已有独立单集行」的冲突 episodeNoEnd。

真源路径 = 引擎 PATCH /api/media/episodes/:id 带 episodeNoEnd:null（改回单集），
**不**直接改 sqlite。原值录进证据 JSON 以便回滚。

用法：
  python scripts/verify_bug1158_range_cleanup.py --dry-run
  python scripts/verify_bug1158_range_cleanup.py --apply
  python scripts/verify_bug1158_range_cleanup.py --verify
  python scripts/verify_bug1158_range_cleanup.py --teeth

验收判据（verify）：3 部剧（1459/1168/114）内不存在「区间覆盖号被独立单集占用」的行。
反向变异（teeth）：用 apply 前录制的快照喂判据，必须 FAIL（否则判据恒绿）。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DAEMON = os.environ.get("BUG1158_DAEMON", "http://" + "127.0.0.1" + ":19786")
EVIDENCE = ROOT / "verify_shots" / "bug1158-range-cleanup.json"
TARGETS = (1459, 1168, 114)


def api(path: str, method: str = "GET", body: dict | None = None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        DAEMON + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        raw = r.read().decode("utf-8")
    return json.loads(raw) if raw else {}


def series_payload() -> dict[int, dict]:
    return {sid: api("/api/media/series/%s" % sid) for sid in TARGETS}


def conflicts(payload: dict[int, dict]) -> list[dict]:
    out: list[dict] = []
    for sid, d in payload.items():
        eps = d.get("episodes", [])
        for e in eps:
            end = e.get("episodeNoEnd")
            if not end:
                continue
            no, se, eid = e.get("episodeNo"), e.get("season"), e["id"]
            occupied = [
                x["episodeNo"]
                for x in eps
                if x["id"] != eid
                and x.get("season") == se
                and not x.get("episodeNoEnd")
                and no <= (x.get("episodeNo") or 0) <= end
            ]
            if occupied:
                out.append(
                    {
                        "series_id": sid,
                        "episode_id": eid,
                        "item_id": e.get("itemId"),
                        "season": se,
                        "start": no,
                        "end": end,
                        "occupied_by": occupied,
                    }
                )
    return out


def snapshot(payload: dict[int, dict]) -> dict[int, dict]:
    """只保留判据需要的字段，便于证据落盘与 teeth 回放。"""
    return {
        sid: {
            "episodes": [
                {
                    "id": e["id"],
                    "season": e.get("season"),
                    "episodeNo": e.get("episodeNo"),
                    "episodeNoEnd": e.get("episodeNoEnd"),
                }
                for e in d.get("episodes", [])
            ]
        }
        for sid, d in payload.items()
    }


def do_dry_run() -> int:
    found = conflicts(series_payload())
    print("DRY-RUN conflicts =", len(found))
    for c in found:
        print("  ", json.dumps(c, ensure_ascii=False))
    return 0


def do_apply() -> int:
    payload = series_payload()
    before = snapshot(payload)
    found = conflicts(payload)
    if not found:
        print("NO CONFLICT — nothing to apply")
        return 0
    applied, failed = [], []
    for c in found:
        try:
            r = api(
                "/api/media/episodes/%s" % c["episode_id"],
                method="PATCH",
                body={"episodeNoEnd": None},
            )
            applied.append({**c, "response": r})
            print("PATCH ok", c["series_id"], c["episode_id"], c["start"], c["end"])
        except Exception as exc:
            failed.append({**c, "error": str(exc)})
            print("PATCH FAIL", c["series_id"], c["episode_id"], exc)
    after = conflicts(series_payload())
    evidence = {
        "targets": list(TARGETS),
        "before": before,
        "planned": found,
        "applied": applied,
        "failed": failed,
        "after_conflicts": after,
        "rollback": [
            {"episode_id": c["episode_id"], "episodeNoEnd": c["end"]} for c in applied
        ],
    }
    EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
    print("EVIDENCE", EVIDENCE)
    print("AFTER conflicts =", len(after), "FAILED =", len(failed))
    return 0 if not after and not failed else 1


def do_verify() -> int:
    found = conflicts(series_payload())
    print("VERIFY conflicts =", len(found))
    for c in found:
        print("  ", json.dumps(c, ensure_ascii=False))
    return 0 if not found else 1


def do_teeth() -> int:
    if not EVIDENCE.exists():
        print("TEETH FAIL: no evidence snapshot (run --apply first)")
        return 1
    ev = json.loads(EVIDENCE.read_text(encoding="utf-8"))
    before = ev.get("before", {})
    after = {sid: d for sid, d in series_payload().items()}
    n_before, n_after = len(conflicts(before)), len(conflicts(after))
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
