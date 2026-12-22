#!/usr/bin/env python3
"""BUG-1400 零 Client 配置契约文案判据（verifier-first）。

判据取真源 = REV-B §11.2 B1/B4 / §11.6 + BUG-1400 修复方案。
旧实现（决策档 §2/§3 把「后台注册客户端」写成 hub 授权前置，按钮写「前往 OAuth 客户端管理」）
必须全红；修复后全绿。`--self-test` 注入旧表述必判红（验牙）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESIGN = "docs/design/decisions/hub-ee-third-party-oauth-2026-12-21.md"
ZH = "tauri-shell/src/i18n/locales/zh-CN.json"
EN = "tauri-shell/src/i18n/locales/en-US.json"
API = "tauri-shell/src/api/media.ts"
OAUTH = "download-engine/crates/orig-media/src/oauth_client.rs"
PANEL = "tauri-shell/src/components/settings/OAuthConnectionPanel.tsx"

# 旧表述：把后台注册写为 hub 闭环前置
REGISTRATION_AS_GATE = (
    "EE 后台设置里已注册该客户端",
    "注册 client_id",
    "配置 redirect_uri 白名单",
    "勾选 scope",
)


def read(rel: str) -> str:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def design_body(doc: str) -> str:
    """只取 §2 与 §3 正文，避免 §0 需求真源引述里的历史原文干扰。"""
    if "## 2." not in doc:
        return ""
    seg = doc.split("## 2.", 1)[1]
    if "## 4." in seg:
        seg = seg.split("## 4.", 1)[0]
    return seg


def c1(doc: str) -> bool:
    """决策档 §2/§3 改为零 Client 配置契约，无「后台注册客户端为 hub 前置」。"""
    seg = design_body(doc)
    no_gate = not any(old in seg for old in REGISTRATION_AS_GATE)
    has_contract = ("内置受保护公共客户端" in seg
                    and "零配置" in seg
                    and "OAUTH_CLIENT_ID" in seg)
    return check("C1 决策档 §2/§3 零 Client 配置契约", no_gate and has_contract,
                 f"no_gate={no_gate} contract={has_contract}")


def c2(zh_val: str, en_val: str) -> bool:
    """oauth.openSettings 中英文案对齐 OAuth 授权设置，去掉「客户端管理」注册语义。"""
    ok = (zh_val == "前往 OAuth 授权设置"
          and en_val == "Open OAuth connection settings")
    return check("C2 oauth.openSettings 文案对齐零配置授权设置", ok,
                 f"zh={zh_val!r} en={en_val!r}")


def c3(api: str, oauth: str, panel: str, zh_val: str) -> bool:
    """跨仓契约常量与入口不变，确保既有凭据与判据兼容。"""
    ok = ('OAUTH_CLIENT_ID: &str = "orighub-desktop"' in oauth
          and 'OAUTH_SCOPE: &str = "media.upload media.read"' in oauth
          and "'/admin/settings/oauth'" in api
          and 'data-testid="oauth-open-settings"' in panel
          and "客户端管理" not in zh_val)
    return check("C3 跨仓契约常量/跳转路径/data-testid 不变", ok)


def main() -> int:
    doc = read(DESIGN)
    zh = json.loads(read(ZH) or "{}")
    en = json.loads(read(EN) or "{}")
    results = [
        c1(doc),
        c2(zh.get("oauth.openSettings", ""), en.get("oauth.openSettings", "")),
        c3(read(API), read(OAUTH), read(PANEL), zh.get("oauth.openSettings", "")),
    ]
    n = sum(results)
    print(f"\nBUG-1400 零配置文案判据: {n}/{len(results)}")
    return 0 if n == len(results) else 1


OLD_DOC_FIXTURE = (
    "## 2. 端到端流程\n"
    "③ 用户在 EE 登录并同意授权（EE 后台设置里已注册该客户端）\n"
    "## 3. 两侧改动清单\n"
    "后台设置页：新增 OAuth 客户端管理（注册 client_id、配置 redirect_uri 白名单、勾选 scope）\n"
    "## 4. 判据\n"
)
NEW_DOC_FIXTURE = (
    "## 2. 端到端流程\n"
    "内置受保护公共客户端 orighub-desktop 由授权站点随代码发布提供，hub 固定 OAUTH_CLIENT_ID、零配置\n"
    "按钮用途是查看连接/授权状态与撤销，不是注册客户端\n"
    "## 3. 两侧改动清单\n"
    "## 4. 判据\n"
)


def self_test() -> int:
    """反向证伪：旧决策档/旧按钮文案必红，新锚点必绿，改坏单点必 FAIL。"""
    ok = True
    ok &= check("T1 旧决策档（注册为前置）必红", not c1(OLD_DOC_FIXTURE))
    ok &= check("T2 新决策档（零配置）必绿", c1(NEW_DOC_FIXTURE))
    ok &= check("T3 旧按钮文案必红、新文案必绿",
                (not c2("前往 OAuth 客户端管理", "Open OAuth client settings"))
                and c2("前往 OAuth 授权设置", "Open OAuth connection settings"))
    broken = NEW_DOC_FIXTURE.replace("内置受保护公共客户端", "管理员手工注册客户端")
    ok &= check("T4 改坏零配置契约 → C1 判红", not c1(broken))
    print(f"\nBUG-1400 --self-test: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv else main())
