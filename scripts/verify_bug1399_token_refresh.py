#!/usr/bin/env python3
"""BUG-1399 hub OAuth access_token 续期判据（verifier-first）。

判据取真源 = BUG-1399 修复方案 + REV-B §3.2 T4 / §10.4 H4。
旧实现（current_token 原样返回过期 token、无 refresh 消费路径）必须全红；
修复后全绿。L1 行为由 oauth_client.rs 的 Rust 单测（真 stub）覆盖；
本脚本负责 L2 结构判据 + L3 反向证伪（--self-test 注入旧实现片段必判红）。
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OAUTH = ROOT / "download-engine/crates/orig-media/src/oauth_client.rs"
UPLOAD = ROOT / "download-engine/crates/orig-media/src/studio_upload.rs"


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def c1(oauth: str) -> bool:
    """续期入口 + 刷新授权请求（grant_type=refresh_token + client_id）。"""
    ok = ("pub async fn ensure_valid_token" in oauth
          and '"grant_type": "refresh_token"' in oauth
          and "client_id" in oauth
          and "/api/v1/oauth/token" in oauth)
    return check("C1 续期入口 + grant_type=refresh_token 换发", ok)


def c2(oauth: str) -> bool:
    """过期判据：绝对过期时刻 + 提前量 + 纯函数 should_refresh。"""
    ok = ("expires_at_secs" in oauth
          and "REFRESH_MARGIN_SECS" in oauth
          and "fn should_refresh" in oauth)
    return check("C2 过期判据（expires_at_secs + 提前量 + should_refresh）", ok)


def c3(oauth: str) -> bool:
    """凭据轮换回写：新 access/refresh 落内存与系统凭据库（授权 + 续期各一次）。"""
    ok = (oauth.count("persist_session(") >= 2
          and oauth.count("st.session = Some(") >= 2
          and "obtained_at_secs" in oauth)
    return check("C3 凭据轮换回写（内存 + persist_session）", ok)


def c4(oauth: str) -> bool:
    """续期失败明确原因 + 清理会话，不静默、不回落账号密码。"""
    seg = ""
    if "pub async fn ensure_valid_token" in oauth:
        rest = oauth.split("pub async fn ensure_valid_token", 1)[1]
        seg = rest.split("// ── hub 侧客户端端点", 1)[0]
    ok = ("st.session = None" in seg
          and "st.last_error" in seg
          and "refresh" in seg
          and "username" not in seg)
    return check("C4 续期失败清理会话 + last_error 明确原因", ok)


def c5(oauth: str) -> bool:
    """并发单飞：tokio 异步互斥锁串行化续期，避免重复消费旧 refresh_token。"""
    ok = ("tokio::sync::Mutex<()>" in oauth
          and "fn refresh_lock" in oauth
          and ".lock().await" in oauth)
    return check("C5 并发续期单飞（tokio::sync::Mutex + lock().await）", ok)


def c6(upload: str) -> bool:
    """上传消费续期：主动 ensure_valid_token + 401 强制续期重试。"""
    ok = ("ensure_valid_token(false)" in upload
          and "ensure_valid_token(true)" in upload
          and "401" in upload)
    return check("C6 上传路径主动续期 + 401 强制续期重试", ok)


CHECKS = [c1, c2, c3, c4, c5, c6]


def run_all(oauth: str, upload: str) -> bool:
    return all(fn(oauth) if fn in (c1, c2, c3, c4, c5) else fn(upload) for fn in CHECKS)


# 新实现夹具：覆盖 C1–C6 全部行为锚点（self-test 独立于当前源码状态，只验证判据本身的特异性）。
NEW_OAUTH_FIXTURE = (
    "expires_at_secs: Option<u64>\n"
    "obtained_at_secs: Option<u64>\n"
    "const REFRESH_MARGIN_SECS: u64 = 60;\n"
    "fn should_refresh(s: &StoredSession, now: u64) -> bool { false }\n"
    "fn refresh_lock() -> &'static tokio::sync::Mutex<()> { unimplemented!() }\n"
    "pub async fn ensure_valid_token(force: bool) -> Result<OAuthToken, String> {\n"
    "    let _s = refresh_lock().lock().await;\n"
    "    let body = serde_json::json!({\"grant_type\": \"refresh_token\", \"client_id\": OAUTH_CLIENT_ID});\n"
    "    let url = format!(\"{}/api/v1/oauth/token\", base);\n"
    "    if failed { st.session = None; st.last_error = Some(\"refresh failed\".into()); }\n"
    "    persist_session(&session);\n"
    "    st.session = Some(session.clone());\n"
    "}\n"
    "fn complete_callback() { persist_session(&session); st.session = Some(session.clone()); }\n"
    "// ── hub 侧客户端端点\n"
)
NEW_UPLOAD_FIXTURE = (
    "ensure_valid_token(false).await\n"
    "if status == 401 { ensure_valid_token(true).await }\n"
)


def self_test() -> bool:
    """反向证伪：注入旧实现（无续期）必须全红；新夹具全绿；改坏单点必 FAIL。"""
    # 旧实现：ensure_valid_token 不存在、grant_type=refresh_token 不存在、
    # expires_at_secs 不存在、单飞锁不存在、上传不调续期。
    old_oauth = ("pub fn current_token() -> Option<OAuthToken> {\n"
                 "    let mut st = lock_state();\n"
                 "    ensure_loaded(&mut st);\n"
                 "    st.session.as_ref().map(StoredSession::to_token)\n"
                 "}\n")
    old_upload = "let token = current_token().map(|t| t.access_token);\n"
    old_results = [c1(old_oauth), c2(old_oauth), c3(old_oauth), c4(old_oauth), c5(old_oauth), c6(old_upload)]
    old_all_red = not any(old_results)
    r0 = check("T1 旧实现注入 → 全红（验牙）", old_all_red,
               f"old_pass={sum(old_results)}/6")

    # 新夹具必须全绿
    new_ok = all([c1(NEW_OAUTH_FIXTURE), c2(NEW_OAUTH_FIXTURE), c3(NEW_OAUTH_FIXTURE),
                  c4(NEW_OAUTH_FIXTURE), c5(NEW_OAUTH_FIXTURE), c6(NEW_UPLOAD_FIXTURE)])
    r1 = check("T2 新实现夹具 → 全绿", new_ok)

    # 改坏单点必 FAIL（L3）：把 grant_type 换成 authorization_code
    broken = NEW_OAUTH_FIXTURE.replace('"grant_type": "refresh_token"', '"grant_type": "authorization_code"')
    r2 = check("T3 改坏续期 grant_type → C1 判红", not c1(broken))

    # 改坏单飞锁必 FAIL
    broken2 = NEW_OAUTH_FIXTURE.replace("tokio::sync::Mutex<()>", "std::sync::Mutex<()>")
    r3 = check("T4 改坏单飞锁（同步 Mutex 跨 await）→ C5 判红", not c5(broken2))

    # 改坏上传续期调用必 FAIL
    broken3 = NEW_UPLOAD_FIXTURE.replace("ensure_valid_token(false)", "current_token()")
    r4 = check("T5 改坏上传主动续期 → C6 判红", not c6(broken3))

    return r0 and r1 and r2 and r3 and r4


def main() -> int:
    if "--self-test" in sys.argv:
        ok = self_test()
        print("\nBUG-1399 self-test:", "ALL PASS" if ok else "FAIL")
        return 0 if ok else 1
    oauth, upload = read(OAUTH), read(UPLOAD)
    results = [c1(oauth), c2(oauth), c3(oauth), c4(oauth), c5(oauth), c6(upload)]
    n = sum(results)
    print(f"\nBUG-1399 续期判据: {n}/{len(results)}")
    return 0 if n == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
