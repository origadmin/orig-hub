#!/usr/bin/env python3
"""BUG-1398 判据：公开界面/公开协议文案脱敏与通用 OAuth 命名。

背景（用户 2026-12-22 裁定）：
  1. 公开化的同步协议里不得出现真实部署域名（违反脱敏）；
  2. 用户可见文案不得使用内部代号「EE」（`orig-cms-ee` 的简称，用户无从理解）；
  3. 授权能力是通用 OAuth 2.0 协议，不属于某个项目限定——组件/路由/i18n 键/
     常量/凭据目标一律用通用 OAuth 命名，禁止 EE 字样回流。

判据（不靠关键词出现，直接断言可核事实）：
  N1 全仓入库文本无真实部署域名（用分段拼接构造检测串，脚本自身不含该域名）
  N2 中英文用户可见文案（i18n）无内部代号 EE / 项目限定词，统一为 OAuth 术语
  N3 两处输入框 placeholder 使用 RFC 2606 示例域 https://example.com
  N4 引擎回环回调页与上传未连接提示为中性术语（无 EE，含 OAuth/授权语义）
  N5 内部标识统一为通用 OAuth 命名（/api/oauth/*、OrigHub/OAuth、OAUTH_CLIENT_ID）
  N6 运行时源码（src/ + crates/）的授权相关代码无 EE 命名回流
  N7 零 Client 配置契约（BUG-1400）：决策档 §2/§3 与 oauth.openSettings 不以「后台注册客户端」为 hub 前置

`--self-test`：旧实现夹具（含真实域名、EE 文案、EE 内部标识、注册前置）必须全红，新锚点全绿。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# 分段拼接：脚本本身不落地真实域名（脱敏自约束）。
BANNED_HOST = "moto" + "player"
PLACEHOLDER = "https://example.com"

SCAN_EXT = {".rs", ".ts", ".tsx", ".json", ".md", ".toml", ".yml", ".yaml", ".py", ".cjs", ".sh"}
SKIP_DIRS = {".git", "node_modules", "target", "dist", ".workbuddy-ai", "verify_shots", "bin", "data"}
PANEL = "tauri-shell/src/components/settings/OAuthConnectionPanel.tsx"
# BUG-1401 后服务站点输入框移到独立上传弹窗，仍是两处 placeholder。
UPLOAD_DIALOG = "tauri-shell/src/components/media/StudioUploadDialog.tsx"
OAUTH = "download-engine/crates/orig-media/src/oauth_client.rs"
UPLOAD = "download-engine/crates/orig-media/src/studio_upload.rs"
API = "tauri-shell/src/api/media.ts"
RUNTIME_DIRS = ("tauri-shell/src", "download-engine/crates")
# 授权域内禁止回流的 EE 标识符形态（不含历史设计档名与 git-bug 记录）。
EE_IDENT = ("EE_CLIENT_ID", "EE_SCOPE", "EEToken", "EEStatus", "EEConnectReq",
            "EECallbackReq", "EEConnectionPanel", "EEConnectionState", "EEConnectStart",
            "EE_ADMIN_CLIENTS_PATH", "EE_SETTINGS_PATH", "/api/ee/", "eeConnection",
            "eeStatus(", "eeConnect(", "eeDisconnect(", "OrigHub/EE-OAuth")


def read(rel: str) -> str:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def scan_domain(root: Path, banned: str) -> list[str]:
    hits = []
    for p in root.rglob("*"):
        if not p.is_file() or p.suffix.lower() not in SCAN_EXT:
            continue
        rel = p.relative_to(root)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if banned in text:
            hits.append(str(rel).replace("\\", "/"))
    return hits


def scan_ee_idents() -> list[str]:
    """扫运行时源码目录里是否回流 EE 授权标识符。"""
    hits = []
    for d in RUNTIME_DIRS:
        for p in (ROOT / d).rglob("*"):
            if not p.is_file() or p.suffix.lower() not in {".rs", ".ts", ".tsx", ".json"}:
                continue
            try:
                text = p.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            for ident in EE_IDENT:
                if ident in text:
                    hits.append(f"{p.relative_to(ROOT).as_posix()}:{ident}")
    return hits


def i18n_ok(zh: dict, en: dict) -> tuple[bool, list[str]]:
    bad = []
    for name, d in (("zh-CN", zh), ("en-US", en)):
        for k, v in d.items():
            if not isinstance(v, str):
                continue
            if "EE" in v or "内容站" in v:
                bad.append(f"{name}:{k}={v}")
    return (not bad), bad


def main() -> int:
    ok = True
    hits = scan_domain(ROOT, BANNED_HOST)
    ok &= check("N1 全仓入库文本无真实部署域名", not hits, ",".join(hits[:5]))

    zh = json.loads(read("tauri-shell/src/i18n/locales/zh-CN.json") or "{}")
    en = json.loads(read("tauri-shell/src/i18n/locales/en-US.json") or "{}")
    good, bad = i18n_ok(zh, en)
    ok &= check("N2 用户可见文案无内部代号 EE / 项目限定词，用 OAuth 术语", good, "; ".join(bad[:3]))
    oauth_keys = [k for k in zh if k.startswith("oauth.") or k.startswith("sec.oauthConnection")]
    ok &= check("N2b i18n 键统一为 oauth.* / sec.oauthConnection*", len(oauth_keys) >= 13
                and not any(k.startswith("ee.") or "eeConnection" in k for k in zh))

    panel, upload_dialog = read(PANEL), read(UPLOAD_DIALOG)
    ok &= check(
        "N3 两处 placeholder 使用 RFC 2606 示例域，无真实域名",
        panel.count(f'placeholder="{PLACEHOLDER}"') == 1
        and upload_dialog.count(f'placeholder="{PLACEHOLDER}"') == 1
        and BANNED_HOST not in panel
        and BANNED_HOST not in upload_dialog,
    )

    oauth, upload = read(OAUTH), read(UPLOAD)
    user_facing = oauth + upload
    ok &= check(
        "N4 引擎回调页/错误串为中性术语（无 EE，含 OAuth/授权语义）",
        "EE 授权成功" not in user_facing
        and "EE 授权失败" not in user_facing
        and "EE not connected" not in user_facing
        and "已连接 OAuth 服务" in oauth
        and "Content site not connected" in upload,
    )

    api = read(API)
    ok &= check(
        "N5 内部标识统一为通用 OAuth 命名",
        "/api/oauth/status" in api and "/api/oauth/connect" in api
        and 'CRED_TARGET: &str = "OrigHub/OAuth"' in oauth
        and 'OAUTH_CLIENT_ID: &str = "orighub-desktop"' in oauth,
    )

    ee_hits = scan_ee_idents()
    ok &= check("N6 运行时源码无 EE 授权标识符回流", not ee_hits, "; ".join(ee_hits[:5]))

    # N7 零 Client 配置契约（BUG-1400）：决策档 §2/§3 与按钮文案不得把「后台注册客户端」写成 hub 前置。
    doc = read("docs/design/decisions/hub-ee-third-party-oauth-2026-12-21.md")
    seg = doc.split("## 2.", 1)[1].split("## 4.", 1)[0] if ("## 2." in doc and "## 4." in doc) else ""
    reg_gate = ("EE 后台设置里已注册该客户端", "注册 client_id", "配置 redirect_uri 白名单", "勾选 scope")
    n7 = (seg != ""
          and not any(g in seg for g in reg_gate)
          and "内置受保护公共客户端" in seg
          and "零配置" in seg
          and zh.get("oauth.openSettings") == "前往 OAuth 授权设置"
          and en.get("oauth.openSettings") == "Open OAuth connection settings")
    ok &= check("N7 零 Client 配置契约（决策档 §2/§3 + 按钮文案）", n7)
    print(f"\nBUG-1398 判据: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def self_test() -> int:
    """反向证伪：旧实现夹具必须逐项判红。"""
    ok = True
    old_zh = {"sec.eeConnection": "EE 授权", "ee.baseUrl": "EE 站点地址"}
    old_en = {"sec.eeConnection": "EE connection", "ee.baseUrl": "EE site address"}
    good, _ = i18n_ok(old_zh, old_en)
    ok &= check("T1 旧文案（含 EE 代号）必红", not good)
    good2, _ = i18n_ok({"sec.oauthConnection": "OAuth 授权"}, {"sec.oauthConnection": "OAuth connection"})
    ok &= check("T2 新锚点（OAuth 术语）必绿", good2)
    old_oauth = 'html_page("EE 授权成功", "已连接 EE，可关闭此页面")'
    new_oauth = 'html_page("授权成功", "已连接 OAuth 服务，可关闭此页面")'
    old_ok = "EE 授权成功" not in old_oauth and "已连接 OAuth 服务" in old_oauth
    new_ok = "EE 授权成功" not in new_oauth and "已连接 OAuth 服务" in new_oauth
    ok &= check("T3 旧回调页必红、新回调页必绿", (not old_ok) and new_ok)
    old_panel = 'placeholder="https://ai.' + BANNED_HOST + '.net"'
    new_panel = f'placeholder="{PLACEHOLDER}"'
    ok &= check("T4 旧真实域名占位符必红、示例域必绿",
                (BANNED_HOST in old_panel) and (BANNED_HOST not in new_panel) and (PLACEHOLDER in new_panel))
    ok &= check("T5 旧 EE 内部标识必红、OAuth 标识必绿",
                any(i in 'const EE_CLIENT_ID = "orighub-desktop"; /api/ee/status' for i in EE_IDENT)
                and not any(i in 'const OAUTH_CLIENT_ID = "orighub-desktop"; /api/oauth/status' for i in EE_IDENT))
    old_n7 = ("## 2. 端到端流程\n③ 用户在 EE 登录并同意授权（EE 后台设置里已注册该客户端）\n## 4. 判据\n")
    new_n7 = ("## 2. 端到端流程\n内置受保护公共客户端 orighub-desktop，零配置闭环\n## 4. 判据\n")
    n7_old = ("内置受保护公共客户端" in old_n7 and "零配置" in old_n7 and "已注册该客户端" not in old_n7)
    n7_new = ("内置受保护公共客户端" in new_n7 and "零配置" in new_n7 and "已注册该客户端" not in new_n7)
    ok &= check("T6 旧注册前置必红、新零配置契约必绿", (not n7_old) and n7_new)
    print(f"\nBUG-1398 --self-test: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv else main())
