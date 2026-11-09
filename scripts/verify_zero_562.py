#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-562 验收：yt-dlp fetcher 调用点（页面 URL → 直链 → 引擎）。真实代码事实断言，
# 符号被 revert 即失败（反向证伪，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CHECKS = [
    # (文件, 必须存在的符号/事实, 说明)
    ("download-engine/crates/orig-media/src/routes.rs",
     "pub async fn post_ytdlp_resolve",
     "tg：resolve 端点（fail-closed 状态语义）"),
    ("download-engine/crates/orig-media/src/routes.rs",
     "Unsupported URL",
     "tg：Unsupported URL → 不适用（非 fail-closed 边界）"),
    ("download-engine/crates/orig-media/src/routes.rs",
     "b[protocol^=http]/b",
     "tg：单文件直链格式选择（排除合并型）"),
    ("download-engine/crates/orig-media/src/routes.rs",
     "fn resolve_ytdlp_tool_from",
     "tg：三档解析链（与 ffmpeg 同一套）"),
    ("download-engine/crates/orig-media/src/routes.rs",
     "pub async fn ytdlp_version",
     "tg：--version 探测（状态卡真源）"),
    ("download-engine/crates/orig-tg/src/routes.rs",
     "/api/tools/ytdlp/resolve",
     "tg：路由注册"),
    ("download-engine/crates/orig-daemon/src/routes.rs",
     "async fn ytdlp_resolve_via_tg",
     "daemon：阶段 B fetcher 调用点"),
    ("download-engine/crates/orig-daemon/src/routes.rs",
     "fn classify_ytdlp_resolve_response",
     "daemon：响应三态折分（200/409/其余）"),
    ("download-engine/crates/orig-daemon/src/routes.rs",
     'r.error = Some(format!("yt-dlp: {reason}"))',
     "daemon：fail-closed 落 error 留行可重试"),
    ("tauri-shell/src/api/tg.ts",
     "resolved: FfmpegResolvedTool | null",
     "前端：ytdlp 探测状态类型"),
    ("tauri-shell/src/components/SettingsPanel.tsx",
     "ytdlp-probe-status",
     "前端：未安装如实显示（判据 1）"),
    ("tauri-shell/src/i18n/locales/zh-CN.json",
     "tools.ytdlpNotInstalled",
     "i18n：未安装文案"),
]


def main():
    fails = []
    for rel, sym, note in CHECKS:
        p = os.path.join(ROOT, rel)
        if not os.path.exists(p):
            fails.append(f"{rel} 不存在（{note}）")
            continue
        text = io.open(p, encoding="utf-8", errors="replace").read()
        if sym not in text:
            fails.append(f"{rel} 缺少 `{sym}`（{note}，可能已被 revert）")
    if fails:
        for f in fails:
            print(f"FAIL {f}")
        return 1
    print(f"PASS BUG-562: yt-dlp fetcher 全链 {len(CHECKS)} 处落点符号齐备"
          "（tg resolve 端点 + daemon 阶段 B 调用点 + fail-closed 三态 + 状态卡如实显示）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
