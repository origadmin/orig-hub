#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HTML-in-Git 原型视觉 / 语义门禁。

常态：共享 CSS token 齐备；三份 HTML 零外部依赖、有评审分区与锚点；
任务栏原型必须给出 7 槽固定序、6 项插件总览、3 个播放槽，且不含占位读数
或 SKIP 假绿。--teeth：反向变异必须全红。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / "docs" / "prototypes"
CSS = DIR / "prototype.css"
FILES = {
    "tg": DIR / "tg-channel-content.html",
    "stream": DIR / "stream-ingest-card.html",
    "taskbar": DIR / "taskbar-status-plugin.html",
}
FOOTER_EXPECT = [
    ("slot.status.aggregate", "1"),
    ("slot.library.readout", "2"),
    ("slot.plugin.tg", "3"),
    ("slot.ingest.entry", "4"),
    ("slot.debug.entry", "5"),
    ("slot.conn.state", "6"),
    ("slot.notification", "7"),
]
VIEWER_EXPECT = [
    ("slot.viewer.file", "1"),
    ("slot.viewer.progress", "2"),
    ("slot.viewer.cache", "3"),
]
PLUGIN_NAMES = [
    "Telegram", "FFmpeg", "yt-dlp", "在线流入库", "Telegram · 参考插件", "水印文字检测",
]
CSS_TOKENS = [
    "--font-sans", "--font-mono", "--ink", "--ink-2", "--muted", "--line",
    "--surface", "--surface-2", "--surface-3", "--accent", "--ok", "--bad",
    "--radius", "--space-4", "--space-8",
]


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.is_file() else ""


def block(text: str, testid: str) -> str:
    marker = f'data-testid="{testid}"'
    if marker not in text:
        return ""
    start = text.index(marker)
    end = text.find("</div>", start)
    return text[start:end if end > start else len(text)]


def slots(text: str, testid: str) -> list[tuple[str, str]]:
    return re.findall(r'data-slot="([^"]+)"\s+data-slot-order="(\d+)"', block(text, testid))


def check(css: str, contents: dict[str, str]) -> list[str]:
    fails: list[str] = []
    if not css.strip():
        fails.append("prototype.css 缺失或为空")
    for token in CSS_TOKENS:
        if token not in css:
            fails.append(f"prototype.css 缺视觉 token {token}")

    for key, path in FILES.items():
        text = contents.get(key, "")
        if not text.strip():
            fails.append(f"{path.name} 缺失或为空")
            continue
        if "data-prototype-root" not in text or 'data-tool="html-in-git"' not in text:
            fails.append(f"{path.name} 缺静态原型根标记")
        if 'rel="stylesheet" href="prototype.css"' not in text:
            fails.append(f"{path.name} 未链接共享样式")
        if "<script" in text.lower() or "http://" in text or "https://" in text:
            fails.append(f"{path.name} 含外部依赖或运行时脚本")
        if text.count("data-section=") < 3 or text.count("data-review-anchor=") < 3:
            fails.append(f"{path.name} 评审分区 / 锚点不足")

    taskbar = contents.get("taskbar", "")
    if taskbar.strip():
        got_footer = slots(taskbar, "statusbar")
        if got_footer != FOOTER_EXPECT:
            fails.append(f"任务栏底栏槽位序错误: {got_footer} != {FOOTER_EXPECT}")
        got_viewer = slots(taskbar, "viewer-status-bar")
        if got_viewer != VIEWER_EXPECT:
            fails.append(f"任务栏播放槽序错误: {got_viewer} != {VIEWER_EXPECT}")
        if taskbar.count('class="plugin-row"') != 6:
            fails.append(f"插件总览不是 6 项: {taskbar.count('class=\"plugin-row\"')}")
        for name in PLUGIN_NAMES:
            if f"<span>{name}</span>" not in taskbar:
                fails.append(f"插件总览缺 {name}")
        if taskbar.count('data-state="ok"') != 3 or taskbar.count('data-state="bad"') != 3:
            fails.append("插件总览状态不是 3 正常 + 3 不可用")
        for anti in ("占用 —", "登记 —", "SKIP", ">—</span>"):
            if anti in taskbar:
                fails.append(f"任务栏原型含占位 / 假绿文本 {anti}")
        if "占用 12.4 GB / 256 GB" not in taskbar or "通知 3" not in taskbar:
            fails.append("任务栏原型缺真实可读读数")
        if "内容级预检态不进底栏" not in taskbar:
            fails.append("任务栏原型缺预检态边界")

    stream = contents.get("stream", "")
    if stream.strip():
        for name in ("剧名 A", "剧名 B", "剧名 C"):
            if name not in stream:
                fails.append(f"在线流原型缺卡片 {name}")
        if "202 + taskId" not in stream:
            fails.append("在线流原型缺后台任务判据")

    tg = contents.get("tg", "")
    if tg.strip():
        for name in ("三大模块", "点缩略图 = 看图", "相册 · 10 图单层网格", "服务消息（弱化不隐藏）"):
            if name not in tg:
                fails.append(f"TG 原型缺锚点 {name}")
    return fails


def teeth(css: str, contents: dict[str, str]):
    def c(**updates) -> dict[str, str]:
        return {**contents, **updates}

    t = contents["taskbar"]
    s = contents["stream"]
    g = contents["tg"]
    swapped = t.replace(
        'data-slot="slot.status.aggregate" data-slot-order="1"',
        'data-slot="slot.status.aggregate" data-slot-order="2"',
    )
    cases = [
        ("CSS token 被删", css.replace("--font-sans", "--missing-font"), contents),
        ("CSS 为空", "", contents),
        ("底栏槽位顺序漂移", css, c(taskbar=swapped)),
        ("删底栏槽位", css, c(taskbar=t.replace('<span data-slot="slot.notification" data-slot-order="7" data-testid="notification-bell">通知 3</span>', ""))),
        ("删插件总览一项", css, c(taskbar=t.replace('<div class="plugin-row"><span>yt-dlp</span><span data-state="ok">完全正常</span></div>', ""))),
        ("删播放槽", css, c(taskbar=t.replace('<span data-slot="slot.viewer.cache" data-slot-order="3" data-testid="viewer-status-cache">缓存文件 1.8 GB / 2.9 GB</span>', ""))),
        ("占位读数回流", css, c(taskbar=t.replace("占用 12.4 GB / 256 GB", "占用 —"))),
        ("SKIP 假绿回流", css, c(taskbar=t.replace("默认视图跳过不计 PASS。", "默认视图 SKIP 不计 PASS。"))),
        ("评审锚点被删", css, c(taskbar=t.replace("data-review-anchor=", "data-no-anchor="))),
        ("外部脚本回流", css, c(taskbar=t.replace("</body>", '<script src="http://example.invalid/x.js"></script></body>'))),
        ("删在线流卡片", css, c(stream=s.replace('<div class="proto-card"><h3>剧名 C · #短剧</h3><p>评分 8.6 · 32 集</p><p>简介：重生逆袭</p><p>主动作：入库</p></div>', ""))),
        ("删 TG 相册锚点", css, c(tg=g.replace("相册 · 10 图单层网格", "相册"))),
        ("插件状态位被删", css, c(taskbar=t.replace('data-state="bad"', "data-state"))),
    ]
    return [
        (name, bool(check(cs, ct)))
        for name, cs, ct in cases
    ]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true")
    args = ap.parse_args()

    css = read(CSS)
    contents = {key: read(path) for key, path in FILES.items()}
    failures = check(css, contents)
    if failures:
        for f in failures:
            print(f"FAIL {f}")
        return 1
    print("PASS: HTML prototype style gate — tokens / slots / plugin states / playback / anchors")
    print(f"      files: {', '.join(p.name for p in FILES.values())}")

    if args.teeth:
        red = teeth(css, contents)
        for name, is_red in red:
            print(f"  {'RED-ok' if is_red else 'GREEN-BAD'} {name}")
        if not all(is_red for _, is_red in red):
            print("teeth: NOT ALL RED")
            return 1
        print(f"teeth: all red ({len(red)}/{len(red)})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
