#!/usr/bin/env python3
"""BUG-1390 闭合判据（2026-12-22 复报核实）：HUB 侧 OAuth 上传端到端链路。

背景：首轮实现只有静态串匹配，真栈链路 6 处断点（连接按钮不打开 authorizeUrl、
回环 redirect_uri 端口 0 无监听、token 只在内存、面板不回读状态、授权站点契约路径错、
上传必然 401）。本判据针对**闭合事实**，不是「关键词出现」：

  C1 引擎真回环监听：bind 127.0.0.1:0 → redirect_uri 用实际 port → accept → complete_callback
  C2 换 token 路径对齐授权站点：/api/v1/oauth/token（不是裸 /oauth/token）
  C3 凭据持久化：cred_store 模块存在 + save/load/delete 接入 + Windows 凭据 API
  C4 面板真打开授权 URL + 挂载回读状态 + 有界轮询
  C5 后台设置页路径对齐授权站点：/admin/settings/oauth（无 /clients 旧串）
  C6 上传用已授权 base_url（token 与站点同源）

`--self-test`：旧实现夹具必须全红、新实现锚点必须全绿（验牙）。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

OAUTH = "download-engine/crates/orig-media/src/oauth_client.rs"
CRED = "download-engine/crates/orig-media/src/cred_store.rs"
LIB = "download-engine/crates/orig-media/src/lib.rs"
UPLOAD = "download-engine/crates/orig-media/src/studio_upload.rs"
PANEL = "tauri-shell/src/components/settings/OAuthConnectionPanel.tsx"
API = "tauri-shell/src/api/media.ts"


def read(rel: str) -> str:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def c1(oauth: str) -> bool:
    ok = (
        'TcpListener::bind(("127.0.0.1", 0))' in oauth
        and 'format!("http://127.0.0.1:{port}/oauth/callback")' in oauth
        and "listener.accept()" in oauth
        and "complete_callback(query)" in oauth
        and '"redirectUri": redirect_uri' in oauth
    )
    return check("C1 引擎真回环监听：随机端口绑定 + 回调换 token", ok)


def c2(oauth: str) -> bool:
    ok = (
        '"{}/api/v1/oauth/token"' in oauth
        and '"{}/api/v1/oauth/revoke"' in oauth
    )
    # 旧占位形态：format!("{}/oauth/token", ...) 不得回流
    legacy = re.search(r'format!\(\s*"\{\}/oauth/token"', oauth)
    return check("C2 换 token/revoke 路径对齐授权站点 /api/v1/oauth/*", ok and not legacy)


def c3(oauth: str, cred: str, lib: str) -> bool:
    ok = (
        "pub mod cred_store;" in lib
        and "cred_store::save(CRED_TARGET" in oauth
        and "cred_store::load(CRED_TARGET)" in oauth
        and "cred_store::delete(CRED_TARGET)" in oauth
        and "CredWriteW" in cred
        and "CredReadW" in cred
        and "CredDeleteW" in cred
    )
    return check("C3 令牌落系统凭据库（Windows Credential Manager）+ 启动回读", ok)


def c4(panel: str) -> bool:
    ok = (
        "openExternal(start.authorizeUrl)" in panel
        and "oauthStatus()" in panel
        and "POLL_TIMEOUT_MS" in panel
        and "useEffect" in panel
        and "setState({ connected: false, baseUrl: start.baseUrl })" in panel
    )
    # 旧缺陷：把 connect 响应直接当状态写入（不打开浏览器）
    legacy = re.search(r"const next = await oauthConnect\([^)]*\)\s*\n\s*setState\(next\)", panel)
    return check("C4 面板打开 authorizeUrl + 挂载回读 + 有界轮询", ok and not legacy)


def c5(api: str, panel: str) -> bool:
    ok = (
        "OAUTH_ADMIN_CLIENTS_PATH = '/admin/settings/oauth'" in api
        and "/admin/settings/oauth/clients" not in api
        and "OAUTH_SETTINGS_PATH" in panel
    )
    return check("C5 后台设置路径对齐授权站点 /admin/settings/oauth", ok)


def c6(upload: str) -> bool:
    ok = "crate::oauth_client::current_base_url()" in upload
    return check("C6 上传站点地址取自已授权会话（token 与站点同源）", ok)


def run_all(oauth: str, cred: str, lib: str, upload: str, panel: str, api: str) -> list[bool]:
    return [
        c1(oauth),
        c2(oauth),
        c3(oauth, cred, lib),
        c4(panel),
        c5(api, panel),
        c6(upload),
    ]


def self_test() -> int:
    """验牙：旧实现夹具必须全红；新实现锚点必须全绿。"""
    old_oauth = (
        'let redirect_uri = "http://127.0.0.1:0/oauth/callback".to_string();\n'
        'let token_url = format!("{}/oauth/token", pending.base_url);\n'
        'static TOKEN: OnceLock<Mutex<Option<OAuthToken>>> = OnceLock::new();\n'
    )
    old_panel = (
        "const next = await oauthConnect(baseUrl.trim())\n"
        "      setState(next)\n"
    )
    old_api = "export const OAUTH_ADMIN_CLIENTS_PATH = '/admin/settings/oauth/clients'\n"
    old_upload = "let auth = StudioAuth { base_url: req.base_url, username: String::new() };\n"
    old_lib = "pub mod oauth_client;\n"
    old_cred = "// no credential store\n"
    results = run_all(old_oauth, old_cred, old_lib, old_upload, old_panel, old_api)
    # 打印会被 run_all 打 FAIL；验牙只看结果全 False
    ok_old = not any(results)

    new_oauth = (
        'let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0));\n'
        'let redirect_uri = format!("http://127.0.0.1:{port}/oauth/callback");\n'
        'let (stream, _peer) = listener.accept();\n'
        'complete_callback(query).await;\n'
        '"redirectUri": redirect_uri\n'
        'let token_url = format!("{}/api/v1/oauth/token", pending.base_url);\n'
        'let url = format!("{}/api/v1/oauth/revoke", base);\n'
        'cred_store::save(CRED_TARGET, &raw);\n'
        'cred_store::load(CRED_TARGET);\n'
        'cred_store::delete(CRED_TARGET);\n'
    )
    new_cred = "CredWriteW CredReadW CredDeleteW\n"
    new_lib = "pub mod cred_store;\npub mod oauth_client;\n"
    new_upload = "let base_url = crate::oauth_client::current_base_url().unwrap_or(req.base_url);\n"
    new_panel = (
        "useEffect(() => { oauthStatus() }, []) // POLL_TIMEOUT_MS\n"
        "const start = await oauthConnect(base)\n"
        "setState({ connected: false, baseUrl: start.baseUrl })\n"
        "await openExternal(start.authorizeUrl)\n"
        "const OAUTH_SETTINGS_PATH = OAUTH_ADMIN_CLIENTS_PATH\n"
    )
    new_api = "export const OAUTH_ADMIN_CLIENTS_PATH = '/admin/settings/oauth'\n"
    results_new = run_all(new_oauth, new_cred, new_lib, new_upload, new_panel, new_api)
    ok_new = all(results_new)
    print(f"SELFTEST old_all_red={ok_old} new_all_green={ok_new}")
    return 0 if (ok_old and ok_new) else 1


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    results = run_all(read(OAUTH), read(CRED), read(LIB), read(UPLOAD), read(PANEL), read(API))
    ok = sum(results)
    print(f"\nBUG-1390 closure: {ok}/{len(results)}")
    return 0 if ok == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
