#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1146 验收：入队响应返回瞬间条目必须已在库（T0 同步登记）。

判据（全部可反向证伪）：
  A. 源码静态门：enqueue_cache_task_core 在 `Ok(json!(task))` 之前有同步的
     `register_media_item_t0` 循环；耗时 enrich 在 tokio::spawn 里；
     `ingest_intent` / `reconcile_interrupted_ingest_items` 旧自愈补丁已撤销。
  B. 真单测 1：enqueue_response_guarantees_item_fact_before_return_bug1146
     （SlowMetaClient 延迟 1200ms，响应返回后立即查 tg:{chat}:{msg}，file_path=NULL）。
  C. 真单测 2：enqueue_rejects_item_registration_failure_bug1146
     （DB 故障注入，登记失败 ⇒ 入队 500，不留半截任务）。
  D. 反向判红：把同步循环临时改回 `tokio::spawn + let _ =`（旧实现），同一条 B 单测
     必须 FAIL；脚本用 try/finally 逐字节还原源码，并复跑 B 确认恢复后 PASS。

用法：python scripts/verify_bug1146_sync_t0.py [--no-teeth]
证据：verify_shots/bug1146-sync-t0/result.json
"""
import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CARGO = ROOT / "download-engine"
ROUTES = CARGO / "crates" / "orig-media" / "src" / "routes.rs"
EVIDENCE = ROOT / "verify_shots" / "bug1146-sync-t0"
PASS = FAIL = 0
DETAIL = []

TEST_OK = "enqueue_response_guarantees_item_fact_before_return_bug1146"
TEST_FAIL = "enqueue_rejects_item_registration_failure_bug1146"


def ok(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("PASS " + name)
    else:
        FAIL += 1
        print("FAIL " + name + (" — " + str(detail) if detail else ""))
    DETAIL.append({"name": name, "ok": bool(cond), "detail": str(detail)[:800]})


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def cargo_test(test_name: str):
    cp = subprocess.run(
        ["cargo", "test", "-p", "orig-media", "--lib", test_name],
        cwd=str(CARGO), capture_output=True, text=True,
    )
    return cp.returncode, (cp.stdout + cp.stderr)[-4000:]


def mutate_spawn(src: str):
    """把 T0 同步登记循环替换为旧实现的 spawn + 吞错（延迟保证必红）。"""
    start_marker = "    for msg_id in &req.message_ids {\n        if register_media_item_t0("
    end_marker = "    // 耗时部分留后台"
    i = src.find(start_marker)
    j = src.find(end_marker, i + 1)
    if i < 0 or j < 0:
        return None
    mutant = (
        "    {\n"
        "        let st_bg_t0 = st.clone();\n"
        "        let chat_t0 = req.chat_id;\n"
        "        let ids_t0 = req.message_ids.clone();\n"
        "        let hint_t0 = req.title_hint.clone();\n"
        "        tokio::spawn(async move {\n"
        "            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;\n"
        "            for msg_id in &ids_t0 {\n"
        "                let _ = register_media_item_t0(\n"
        "                    &st_bg_t0, chat_t0, *msg_id, false, None, None, hint_t0.as_deref(),\n"
        "                ).await;\n"
        "            }\n"
        "        });\n"
        "    }\n"
    )
    return src[:i] + mutant + src[j:]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-teeth", action="store_true", help="跳过反向变异（默认执行）")
    args = ap.parse_args()
    EVIDENCE.mkdir(parents=True, exist_ok=True)

    src = ROUTES.read_text(encoding="utf-8")
    core_start = src.find("pub(crate) async fn enqueue_cache_task_core(")
    core_end = src.find("/// BUG-181：任务 JSON 注入条目内字节进度", core_start)
    core = src[core_start:core_end]
    resp = core.rfind("Ok(json!(task))")  # 末尾那条才是最终响应；早退分支也有一条
    t0 = core.find("for msg_id in &req.message_ids {\n        if register_media_item_t0(")
    ok("A1 存在同步 T0 登记循环", t0 >= 0)
    ok("A2 T0 登记位于响应返回之前", t0 >= 0 and resp > t0, (t0, resp))
    ok("A3 耗时 enrich 留后台 tokio::spawn",
       "tokio::spawn" in core and "enrich_enqueued_items" in core)
    ok("A4 登记失败直接 return Err",
       "T0 registration failed" in core and "return Err(ApiError::new(" in core[t0:resp])
    ok("A5 旧 ingest_intent 自愈补丁已撤销",
       "ingest_intent" not in src.replace(
           "之前的「ingest_intent + 启动自愈」只是事后补洞，不保证入队当刻的事实，已废止。", ""),
       "注释残留已白名单，源码不得有真实 ingest_intent 逻辑")
    ok("A6 reconcile_interrupted_ingest_items 已撤销",
       "reconcile_interrupted_ingest_items" not in src)

    rc, log = cargo_test(TEST_OK)
    ok("B 真栈单测：响应瞬间条目可查且 file_path=NULL", rc == 0, log)
    rc2, log2 = cargo_test(TEST_FAIL)
    ok("C 真栈单测：登记失败入队必 500", rc2 == 0, log2)

    if not args.no_teeth:
        backup = Path(tempfile.mkdtemp(prefix="bug1146-teeth-")) / "routes.rs.bak"
        backup.write_bytes(ROUTES.read_bytes())
        before = sha(ROUTES)
        mutant = mutate_spawn(src)
        ok("D0 能构造 spawn 反向变异体", mutant is not None)
        if mutant is not None:
            try:
                ROUTES.write_text(mutant, encoding="utf-8")
                rc3, log3 = cargo_test(TEST_OK)
                ok("D1 改回 spawn 后 B 单测必红", rc3 != 0, log3[-1200:])
            finally:
                ROUTES.write_bytes(backup.read_bytes())
                after = sha(ROUTES)
                ok("D2 源码逐字节还原", before == after, (before, after))
                rc4, log4 = cargo_test(TEST_OK)
                ok("D3 还原后 B 单测恢复 PASS", rc4 == 0, log4[-600:])

    result = {"bug": "BUG-1146", "pass": PASS, "fail": FAIL, "checks": DETAIL}
    (EVIDENCE / "result.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=== BUG-1146: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
