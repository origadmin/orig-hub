#!/usr/bin/env python3
"""BUG-906: merge case-insensitive duplicate media tags.

The media library allowed tags that differ only in letter case (e.g.
`ai成人短剧` vs `Ai成人短剧`) to coexist as separate rows, because
`media_tag.name` UNIQUE is case-sensitive in SQLite and `create_tag`
looked up by exact name. This script cleans up the *existing* duplicates.

The recurrence prevention lives in the engine (media.rs `create_tag`/
`update_tag` now dedup by `lower(name)`) and ships with the next build.

This script is DRY-RUN by default. With `--apply` it reassigns all
item/series links from each duplicate tag to the canonical tag, then
deletes the duplicate tag rows, inside one transaction.

Usage:
  python scripts/merge_duplicate_tags.py --db /path/to/tg_store.db          # dry-run
  python scripts/merge_duplicate_tags.py --db /path/to/tg_store.db --apply  # destructive

WARNING: `--apply` is destructive. Stop the daemon / orig-tg first so the
database is not locked, run the dry-run, review the plan, then apply.
"""
import argparse
import sqlite3
import sys

LINK_TABLES = ("media_item_tag", "media_series_tag")


def find_groups(conn):
    cur = conn.execute(
        """
        SELECT lower(name) AS nk, id, name,
               (SELECT COUNT(*) FROM media_item_tag t WHERE t.tag_id = m.id) AS ic,
               (SELECT COUNT(*) FROM media_series_tag s WHERE s.tag_id = m.id) AS sc
        FROM media_tag m
        ORDER BY nk, ic + sc DESC, id
        """
    )
    rows = cur.fetchall()
    groups = {}
    for nk, tid, name, ic, sc in rows:
        groups.setdefault(nk, []).append((tid, name, ic, sc))
    return {k: v for k, v in groups.items() if len(v) > 1}


def choose_canon(members):
    # most total links wins; tie-break smallest id (keeps the oldest/most used)
    return max(members, key=lambda m: (m[2] + m[3], -m[0]))


def main():
    ap = argparse.ArgumentParser(description="Merge case-insensitive duplicate media tags (BUG-906).")
    ap.add_argument("--db", required=True, help="path to the media library db (e.g. tg_store.db)")
    ap.add_argument("--apply", action="store_true", help="actually merge (default: dry-run)")
    args = ap.parse_args()

    if not args.apply:
        conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
        groups = find_groups(conn)
        print(f"DRY-RUN: {len(groups)} case-duplicate group(s)\n")
        total_dups = 0
        for nk, members in groups.items():
            canon = choose_canon(members)
            dups = [m for m in members if m[0] != canon[0]]
            total_dups += len(dups)
            print(
                f"group '{nk}': canon = id {canon[0]} '{canon[1]}' "
                f"(item {canon[2]}, series {canon[3]})"
            )
            for tid, name, ic, sc in dups:
                print(f"    merge -> canon: id {tid} '{name}' (item {ic}, series {sc})")
        print(f"\nWould delete {total_dups} duplicate tag row(s). No changes made (dry-run).")
        return

    conn = sqlite3.connect(args.db)
    conn.isolation_level = None  # manual transaction control
    groups = find_groups(conn)
    if not groups:
        print("No case-duplicate groups found. Nothing to do.")
        return
    print(f"APPLY: merging {len(groups)} group(s)...")
    conn.execute("BEGIN IMMEDIATE")
    try:
        for nk, members in groups.items():
            canon = choose_canon(members)
            for tid, name, ic, sc in members:
                if tid == canon[0]:
                    continue
                for link in LINK_TABLES:
                    col = "item_id" if link == "media_item_tag" else "series_id"
                    conn.execute(
                        f"INSERT OR IGNORE INTO {link} ({col}, tag_id) "
                        f"SELECT {col}, ? FROM {link} WHERE tag_id = ?",
                        (canon[0], tid),
                    )
                    conn.execute(f"DELETE FROM {link} WHERE tag_id = ?", (tid,))
                conn.execute("DELETE FROM media_tag WHERE id = ?", (tid,))
                print(f"  merged id {tid} '{name}' -> canon id {canon[0]} '{canon[1]}'")
        conn.execute("COMMIT")
        print("Done. Duplicate tags merged.")
    except Exception as e:  # noqa: BLE001
        conn.execute("ROLLBACK")
        print(f"ERROR, rolled back: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
