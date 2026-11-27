#!/usr/bin/env python3
"""BUG-1200 可重放判据：缓存任务重启恢复只复活本轮 running。

正向：store 复位函数只改 status/error，不碰 done、墙钟、`.part`；
      main 在降级前取 running id，复活只走本轮 id，按优先级排序并经唯一 spawn 入口。
反向证伪：把任一条修复在内存里装回旧实现，检测器必须判红；磁盘源码不改。

用法：python download-engine/verify/verify_bug1200_cache_restart_recovery.py
退出码 0 = 全部通过；1 = 有断言未过（恒绿检测器也会被反向变异抓住）。
"""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
STORE = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "store.rs"
MAIN = ROOT / "download-engine" / "crates" / "orig-tg" / "src" / "main.rs"
FEATURE = ROOT / "docs" / "design" / "specs" / "feature-download.md"
MEDIA = ROOT / "docs" / "MEDIA-DESIGN.md"

SORT_LINE = (
    "recover.sort_by(|a, b| b.priority.cmp(&a.priority)"
    ".then_with(|| a.id.cmp(&b.id)));"
)
SPAWN_LINE = "orig_tg::routes::spawn_cache_task(state.clone(), head);"


def read_all():
    return tuple(
        p.read_text(encoding="utf-8") for p in (STORE, MAIN, FEATURE, MEDIA)
    )


def fn_body(text: str, sig: str) -> str:
    """按花括号配平截出一个 Rust 函数体；签名从 sig 首次出现处开始。"""
    start = text.index(sig)
    brace = text.index("{", start)
    depth = 0
    for i in range(brace, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    raise AssertionError(f"unbalanced braces for {sig!r}")


def replace_in_fn(text: str, sig: str, old: str, new: str) -> str:
    """只改目标函数体，避免同名 SQL 片段在别处被先替换掉。"""
    body = fn_body(text, sig)
    start = text.index(body)
    if old not in body:
        raise AssertionError(f"mutation target not found in {sig!r}: {old!r}")
    return text[:start] + body.replace(old, new, 1) + text[start + len(body) :]


def recovery_block(main: str) -> str:
    """只检查启动恢复段，避免 main 其余代码干扰判据。"""
    start = main.index("let stale_running_ids =")
    end = main.index("state.refresh_cache_tasks().await;", start)
    return main[start:end]


def detect(files) -> set[str]:
    store, main, feature, media = files
    bad: set[str] = set()
    ids = fn_body(store, "pub async fn running_cache_task_ids(")
    requeue = fn_body(store, "pub async fn requeue_cache_task_after_restart(")
    block = recovery_block(main)

    if "status = 'running' ORDER BY id ASC" not in ids:
        bad.add("A1-ids-must-read-running-before-downgrade")
    if "SET status = 'queued'" not in requeue:
        bad.add("A2-requeue-must-set-queued")
    if "WHERE id = ?2 AND status = 'interrupted'" not in requeue:
        bad.add("A3-requeue-only-interrupted")
    for forbidden in (
        "clear_task_item_walls",
        "retry_cache_task",
        "remove_file",
        "remove_dir",
        "DELETE FROM",
        "done = 0",
    ):
        if forbidden in requeue:
            bad.add("A4-requeue-touched-" + forbidden)

    if "let stale_running_ids = match state.store.running_cache_task_ids().await" not in block:
        bad.add("A5-main-must-capture-running-ids")
    if (
        "running_cache_task_ids().await" in block
        and "mark_stale_cache_tasks().await" in block
        and block.index("running_cache_task_ids().await")
        > block.index("mark_stale_cache_tasks().await")
    ):
        bad.add("A6-main-captures-after-downgrade")
    if "for id in stale_running_ids {" not in block:
        bad.add("A7-main-revives-all-interrupted")
    if "requeue_cache_task_after_restart(id)" not in block:
        bad.add("A8-main-must-use-restart-requeue")
    if "retry_cache_task(" in block:
        bad.add("A9-main-used-user-retry-entry")
    if SORT_LINE not in main:
        bad.add("A10-recovery-order-not-priority-fifo")
    if main.count(SPAWN_LINE) != 1:
        bad.add("A11-spawn-entry-not-unique")

    if "queued` 与**本轮被降级的 running**" not in feature:
        bad.add("A12-spec-missing-current-boot-invariant")
    if "历史 `interrupted` 不自动复活" not in feature:
        bad.add("A13-spec-missing-historical-guard")
    if "不得清 `done`" not in feature:
        bad.add("A14-spec-missing-done-preservation")
    if "当前队列进程宿主仍是 orig-tg" not in media:
        bad.add("A15-design-missing-owner-note")
    return bad


def mutate(files, kind: str):
    store, main, feature, media = list(files)
    requeue_sig = "pub async fn requeue_cache_task_after_restart("
    if kind == "query-interrupted":
        store = replace_in_fn(
            store,
            "pub async fn running_cache_task_ids(",
            "status = 'running' ORDER BY id ASC",
            "status = 'interrupted' ORDER BY id ASC",
        )
    elif kind == "clear-walls":
        store = replace_in_fn(
            store,
            requeue_sig,
            "        self.conn\n            .execute(\n                \"UPDATE cache_task SET status = 'queued'",
            "        self.clear_task_item_walls(id).await?;\n"
            "        self.conn\n            .execute(\n"
            "                \"UPDATE cache_task SET status = 'queued'",
        )
    elif kind == "done-zero":
        store = replace_in_fn(
            store,
            requeue_sig,
            "SET status = 'queued', error = NULL",
            "SET status = 'queued', done = 0, error = NULL",
        )
    elif kind == "capture-after":
        main = main.replace(
            "let stale_running_ids = match state.store.running_cache_task_ids().await {",
            "let stale_running_ids = Vec::new();",
            1,
        )
    elif kind == "revive-all":
        main = main.replace("for id in stale_running_ids {", "for id in all_ids {", 1)
    elif kind == "user-retry":
        main = main.replace(
            "requeue_cache_task_after_restart(id)", "retry_cache_task(id)", 1
        )
    elif kind == "no-sort":
        main = main.replace(SORT_LINE + "\n", "", 1)
    elif kind == "no-spec-guard":
        feature = feature.replace("历史 `interrupted` 不自动复活", "历史 `interrupted` 也自动复活", 1)
    else:
        raise ValueError(kind)
    return (store, main, feature, media)


def main() -> int:
    files = read_all()
    checks = 0
    failed = []

    def check(label: str, ok: bool) -> None:
        nonlocal checks
        checks += 1
        print(("PASS " if ok else "FAIL ") + label)
        if not ok:
            failed.append(label)

    violations = detect(files)
    check("正向：重启恢复源码契约全部成立", violations == set())
    if violations:
        print("       violations=" + ",".join(sorted(violations)))

    expected = {
        "query-interrupted": "A1-ids-must-read-running-before-downgrade",
        "clear-walls": "A4-requeue-touched-clear_task_item_walls",
        "done-zero": "A4-requeue-touched-done = 0",
        "capture-after": "A5-main-must-capture-running-ids",
        "revive-all": "A7-main-revives-all-interrupted",
        "user-retry": "A8-main-must-use-restart-requeue",
        "no-sort": "A10-recovery-order-not-priority-fifo",
        "no-spec-guard": "A13-spec-missing-historical-guard",
    }
    for kind, code in expected.items():
        mutant = mutate(files, kind)
        got = detect(mutant)
        check(f"反向证伪：装回 {kind} 必判红（{code}）", code in got)
        check(f"反向证伪：{kind} 变异未污染磁盘", mutant != files)

    print(f"SUMMARY {checks - len(failed)}/{checks}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
