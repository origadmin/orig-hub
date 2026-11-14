#!/usr/bin/env python3
"""BUG-1005 可重放判据：缓存 worker 单飞门禁必须靠 RAII 释放。

正向：三处源码契约同时成立（守卫 Drop / spawn 挂 guard / 删行前置取消令牌）。
反向证伪：把任一条修复**在内存里装回旧实现**，检测器必须判红；磁盘源码不改。

用法：python download-engine/verify/verify_bug_1005_cache_worker_guard.py
退出码 0 = 全部通过；1 = 有断言未过（恒绿检测器也会被反向变异抓住）。
"""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "download-engine" / "crates" / "orig-media" / "src"
FILES = ("state.rs", "routes.rs", "cache.rs")

GUARD_DECL = "let _guard = crate::state::CacheWorkerGuard { owner: st.clone() };"
CANCEL_CALL = "st.request_cache_cancel(id);"


def read_all():
    return tuple((SRC / name).read_text(encoding="utf-8") for name in FILES)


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


def detect(files) -> set[str]:
    """返回被违反的契约码集合；空集 = 修复完好。"""
    state, routes, cache = files
    bad: set[str] = set()
    spawn = fn_body(routes, "pub fn spawn_cache_task(")
    delete = fn_body(cache, "async fn delete_task(")

    if "pub struct CacheWorkerGuard" not in state:
        bad.add("A1-no-guard-struct")
    if not re.search(r"impl\s+Drop\s+for\s+CacheWorkerGuard", state):
        bad.add("A2-no-drop-impl")
    drop_body = (
        fn_body(state, "impl Drop for CacheWorkerGuard")
        if "impl Drop for CacheWorkerGuard" in state
        else ""
    )
    if "release_cache_worker()" not in drop_body:
        bad.add("A3-drop-does-not-release")
    if GUARD_DECL not in spawn:
        bad.add("A4-spawn-missing-guard")
    # 旧实现：循环末尾手写 release ⇒ 异常出口漏放，必须消失
    if "release_cache_worker()" in spawn:
        bad.add("A5-handwritten-release-returned")
    if CANCEL_CALL not in delete:
        bad.add("A6-delete-missing-cancel-token")
    elif delete.index(CANCEL_CALL) > delete.index("delete_cache_task(id)"):
        bad.add("A7-cancel-after-delete")
    for name, text in zip(FILES, files):
        if "BUG-XXX" in text:
            bad.add(f"A8-placeholder-in-{name}")
    return bad


def mutate(files, kind: str):
    state, routes, cache = files
    if kind == "drop-guard":
        routes = routes.replace(GUARD_DECL, "// BUG-1005 regression: guard removed", 1)
    elif kind == "handwritten-release":
        routes = routes.replace(
            "        }\n    });\n}\n\n/// 消息元数据登记的唯一真源",
            "        }\n        st.release_cache_worker();\n    });\n}\n\n/// 消息元数据登记的唯一真源",
            1,
        )
    elif kind == "no-drop":
        state = state.replace("impl Drop for CacheWorkerGuard", "impl CacheWorkerGuard", 1)
    elif kind == "no-cancel":
        cache = cache.replace("    " + CANCEL_CALL + "\n", "", 1)
    elif kind == "placeholder":
        routes = routes.replace("（BUG-1005）", "（BUG-XXX）", 1)
    else:
        raise ValueError(kind)
    return (state, routes, cache)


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
    check("正向：三处源码契约全部成立", violations == set())
    if violations:
        print("       violations=" + ",".join(sorted(violations)))

    # 反向证伪：每个变异都必须被检测器抓住，且抓住的正是对应契约码。
    expected = {
        "drop-guard": "A4-spawn-missing-guard",
        "handwritten-release": "A5-handwritten-release-returned",
        "no-drop": "A2-no-drop-impl",
        "no-cancel": "A6-delete-missing-cancel-token",
        "placeholder": "A8-placeholder-in-routes.rs",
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
