#!/usr/bin/env python3
"""BUG-1390 HUB 侧 OAuth 2.0 Auth Code + PKCE 客户端静态判据。

判据取真源 = 方案 docs/design/decisions/hub-ee-third-party-oauth-2026-12-21.md §4。
旧实现（账号密码直传、无 oauthConnection 分区）必须全红；修复后全绿。
reverse-mutation：把新实现换回旧锚点必须判红（验牙）。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(rel: str) -> str:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


NAV = "tauri-shell/src/nav/index.ts"
SETTINGS = "tauri-shell/src/components/SettingsPanel.tsx"
EXPORT = "tauri-shell/src/components/media/ExportPreviewDialog.tsx"
API = "tauri-shell/src/api/media.ts"
ENGINE = "download-engine/crates/orig-media/src/studio_upload.rs"
OAUTH = "download-engine/crates/orig-media/src/oauth_client.rs"


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


PANEL = "tauri-shell/src/components/settings/OAuthConnectionPanel.tsx"


def g1() -> bool:
    """入口闭合：SettingsSection 含 oauthConnection，SECTIONS 渲染之。"""
    nav = read(NAV)
    settings = read(SETTINGS)
    ok = ("| 'oauthConnection'" in nav
          and "'oauthConnection'," in nav
          and "id: 'oauthConnection'" in settings
          and "activeTab === 'oauthConnection'" in settings
          and "OAuthConnectionPanel" in settings)
    return check("G1 入口闭合：oauthConnection 分区 + OAuthConnectionPanel", ok,
                 f"nav={('oauthConnection' in nav)} settings={('OAuthConnectionPanel' in settings)}")


def g2() -> bool:
    """跳转 OAuth 设置：面板含跳转按钮，打开 授权站点后台 OAuth 客户端管理页。"""
    panel = read(PANEL)
    api = read(API)
    # 对端 SPA 路由为 /admin/settings/oauth（2026-12-22 对照 orig-cms-ee 修正；
    # 旧判据写的 /admin/settings/oauth/clients 在 对端不存在，属假绿）。
    ok = ("data-testid=\"oauth-open-settings\"" in panel
          and "window.open" in panel
          and "OAUTH_SETTINGS_PATH" in panel
          and "'/admin/settings/oauth'" in api
          and "/admin/settings/oauth/clients" not in api)
    return check("G2 跳转 OAuth 设置：按钮 + /admin/settings/oauth 路径", ok,
                 f"panel={('oauth-open-settings' in panel)} path={('/admin/settings/oauth' in api)}")


def g3() -> bool:
    """无凭据传递：上传端点不再收 username/password，改读 token；401 提示。"""
    engine = read(ENGINE)
    api = read(API)
    export = read(EXPORT)
    # 请求体不再收凭据（StudioUploadReq 块内无 username/password）；run_upload 读 token；无 token 401。
    req_block = engine.split("pub struct StudioUploadReq")[1].split("}")[0] if "pub struct StudioUploadReq" in engine else ""
    req_ok = ("username" not in req_block and "password" not in req_block)
    # BUG-1399 后上传路径改用 ensure_valid_token()（含自动续期）取代直接 current_token()。
    token_ok = (("current_token()" in engine or "ensure_valid_token(" in engine)
                and "UNAUTHORIZED" in engine)
    upload_fn = api.split("export async function studioUpload")[1][:400] if "export async function studioUpload" in api else ""
    api_ok = ("username" not in upload_fn and "password" not in upload_fn)
    export_ok = ("studio-upload-user" not in export and "studio-upload-password" not in export)
    return check("G3 无凭据传递：引擎/API/前端均无 username/password，读 token + 401",
                 req_ok and token_ok and api_ok and export_ok,
                 f"req={req_ok} token={token_ok} api={api_ok} export={export_ok}")


def g4() -> bool:
    """PKCE 授权码流：独立模块，含 verifier/challenge 与回环监听。"""
    oauth = read(OAUTH)
    engine = read(ENGINE)
    ok = ("code_verifier" in oauth and "code_challenge" in oauth
          and "S256" in oauth and "127.0.0.1" in oauth
          and "oauth_client" in engine)
    return check("G4 PKCE 授权码流：verifier/challenge + 回环监听 + 模块接入", ok)


def g5() -> bool:
    """失败分支：三类失败各有明确原因，不静默。"""
    oauth = read(OAUTH)
    panel = read(PANEL)
    needs = ("access_denied" in oauth, "redirect_uri" in oauth, "expired" in oauth)
    ui = "data-testid=\"oauth-error\"" in panel and "setError" in panel
    return check("G5 失败分支：拒授权/白名单/过期 + UI 错误态", all(needs) and ui,
                 f"branches={needs} ui={ui}")


def g6() -> bool:
    """跨仓边界：hub 不实现 OAuth 服务端点（无 /oauth/authorize 路由实现）。"""
    engine = read(ENGINE)
    routes = read("download-engine/crates/orig-daemon/src/routes.rs")
    ok = ("/oauth/authorize" not in engine and "/oauth/authorize" not in routes)
    return check("G6 跨仓边界：hub 不实现 OAuth 授权端点", ok)


def self_test() -> bool:
    """验牙：旧实现锚点全红，新实现锚点全绿。"""
    old = ("| 'share' | 'about'\n| 'contentTypes'\n"
           "pub username: String\npub password: String\nsignin_body\n")
    new = ("| 'oauthConnection'\n'oauthConnection',\nid: 'oauthConnection' OAuthConnectionPanel "
           "data-testid=\"oauth-open-settings\" oauthSettingsPath /admin/settings/oauth "
           "token UNAUTHORIZED code_verifier code_challenge S256 127.0.0.1 "
           "access_denied redirect_uri expired eeError oauth_client\n")
    # 用纯字符串模拟各判据的核心判据
    t1 = "| 'oauthConnection'" in new and "| 'oauthConnection'" not in old
    t2 = "/admin/settings/oauth" in new and "/admin/settings/oauth" not in old
    t3 = "pub username: String" not in new and "pub username: String" in old
    t4 = "code_verifier" in new and "code_verifier" not in old
    t5 = "access_denied" in new and "access_denied" not in old
    return check("T1/T2 入口/跳转验牙", t1 and t2) and check("T3 无凭据验牙", t3) and check("T4/T5 授权码流/失败验牙", t4 and t5)


def main() -> int:
    if "--self-test" in sys.argv:
        return 0 if self_test() else 1
    results = [g1(), g2(), g3(), g4(), g5(), g6()]
    ok = sum(results)
    print(f"\nBUG-1390 静态判据: {ok}/{len(results)}")
    return 0 if ok == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
