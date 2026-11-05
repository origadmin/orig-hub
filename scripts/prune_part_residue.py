#!/usr/bin/env python3
"""BUG-846: list / reclaim dead download `.part` carriers in `.blobs/_tmp`.

Read-only by default. The classification is byte-for-byte the same policy as
`download-engine/crates/orig-tg/src/blob.rs`:

  * name must be `cache-<chat>_<msg>.part` to be resumable; anything else
    (legacy UUID naming) is `legacy_orphan` => reclaimable regardless of age;
  * resumable + age > ttl (7d)          => `expired`   => reclaimable;
  * resumable + age <= active (30m)     => `active`     => NEVER removed;
  * resumable + otherwise               => `resumable`  => kept for retry;
  * when total bytes > max_bytes (20 GiB, same as the proxy budget), oldest `resumable` entries become
    `budget_overflow` until the total fits; `active` is never demoted.

Deleting requires BOTH `--apply` and `--yes`. The `--apply` command is meant to
be executed by the user after reviewing the dry-run list (2026-11-05 ruling).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

TTL_SECS = int(os.environ.get("ORIG_PART_TTL_DAYS", "7")) * 86400
ACTIVE_SECS = int(os.environ.get("ORIG_PART_ACTIVE_SECS", str(30 * 60)))
# Same as Rust PartPolicy::default() and the existing proxy budget (20 GiB).
MAX_BYTES = int(os.environ.get("ORIG_PART_MAX_BYTES", str(20 * 1024**3)))
# Rust `is_resumable_part_name`: `cache-` + optional leading `-` (negative
# chat id) + digits + `_` + digits + `.part`. Keep the two spellings identical.
RESUMABLE_RE = re.compile(r"^cache--*\d+_\d+\.part$")
DAEMON_CONFIG = "http://127.0.0.1:19786/api/config"
RECLAIMABLE = {"legacy_orphan", "expired", "budget_overflow"}


def resolve_download_root(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit)
    try:
        with urllib.request.urlopen(DAEMON_CONFIG, timeout=5) as r:
            cfg = json.loads(r.read().decode("utf-8", errors="replace"))
        for key in ("effective_download_root", "download_root", "downloadRoot",
                    "manual_download_root", "download_dir", "downloadDir"):
            v = cfg.get(key)
            if isinstance(v, str) and v.strip():
                return Path(v)
    except Exception as e:  # daemon may be stopped during a redeploy window
        print(f"[warn] daemon config unavailable ({e}); pass --download-root", file=sys.stderr)
    raise SystemExit("cannot resolve download root: use --download-root <abs path>")


def is_resumable(name: str) -> bool:
    return bool(RESUMABLE_RE.match(name))


def classify(name: str, age: int) -> str:
    if not is_resumable(name):
        return "legacy_orphan"
    if age > TTL_SECS:
        return "expired"
    if age <= ACTIVE_SECS:
        return "active"
    return "resumable"


def scan(root: Path) -> list[dict]:
    tmp = root / ".blobs" / "_tmp"
    if not tmp.is_dir():
        return []
    now = time.time()
    out: list[dict] = []
    for p in tmp.iterdir():
        if not p.is_file() or p.suffix != ".part":
            continue
        st = p.stat()
        age = max(0, int(now - st.st_mtime))
        out.append({
            "path": str(p),
            "name": p.name,
            "bytes": st.st_size,
            "ageSecs": age,
            "class": classify(p.name, age),
        })
    total = sum(e["bytes"] for e in out)
    excess = max(0, total - MAX_BYTES)
    if excess:
        cand = sorted(
            (e for e in out if e["class"] == "resumable"),
            key=lambda e: (-e["ageSecs"], e["name"]),
        )
        for e in cand:
            if excess <= 0:
                break
            e["class"] = "budget_overflow"
            excess -= e["bytes"]
    out.sort(key=lambda e: (-e["ageSecs"], e["name"]))
    return out


def report(entries: list[dict]) -> dict:
    reclaim = [e for e in entries if e["class"] in RECLAIMABLE]
    return {
        "policy": {"ttlSecs": TTL_SECS, "activeSecs": ACTIVE_SECS, "maxBytes": MAX_BYTES},
        "count": len(entries),
        "bytes": sum(e["bytes"] for e in entries),
        "reclaimable": len(reclaim),
        "reclaimableBytes": sum(e["bytes"] for e in reclaim),
        "keptActive": sum(1 for e in entries if e["class"] == "active"),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--download-root", help="absolute download root (default: daemon /api/config)")
    ap.add_argument("--apply", action="store_true", help="actually delete reclaimable files")
    ap.add_argument("--yes", action="store_true", help="required together with --apply")
    ap.add_argument("--json", help="write the full list + report as JSON evidence")
    args = ap.parse_args()

    root = resolve_download_root(args.download_root)
    entries = scan(root)
    rep = report(entries)
    print(f"# download_root = {root}")
    print(f"# policy ttl={TTL_SECS}s active={ACTIVE_SECS}s max_bytes={MAX_BYTES}")
    print(f"# scanned={rep['count']} bytes={rep['bytes']} reclaimable={rep['reclaimable']} "
          f"reclaimable_bytes={rep['reclaimableBytes']} kept_active={rep['keptActive']}")
    print("# class | age_days | MiB | path")
    for e in entries:
        print(f"{e['class']:>16} | {e['ageSecs'] / 86400:8.2f} | "
              f"{e['bytes'] / 1024**2:8.1f} | {e['path']}")

    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(
            json.dumps({"report": rep, "items": entries}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    if not args.apply:
        print("\nDRY-RUN: nothing deleted. Review the list, then run with --apply --yes.")
        return 0
    if not args.yes:
        print("ERROR: --apply requires --yes (explicit confirmation).", file=sys.stderr)
        return 2

    victims = [e for e in entries if e["class"] in RECLAIMABLE]
    print("\n⚠️ 此操作非常危险，可能导致不可逆的数据丢失！")
    print(f"About to delete {len(victims)} files / "
          f"{sum(e['bytes'] for e in victims) / 1024**3:.2f} GiB. Active downloads are NOT touched.")
    for e in victims:
        print(f"  DELETE {e['class']:>16} {e['path']}")
    removed = 0
    removed_bytes = 0
    for e in victims:
        try:
            Path(e["path"]).unlink()
            removed += 1
            removed_bytes += e["bytes"]
        except OSError as err:
            print(f"  FAILED {e['path']}: {err}", file=sys.stderr)
    print(f"removed={removed} removed_bytes={removed_bytes}")
    return 0 if removed == len(victims) else 1


if __name__ == "__main__":
    raise SystemExit(main())
