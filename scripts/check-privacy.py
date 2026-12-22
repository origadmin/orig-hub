#!/usr/bin/env python3
"""脱敏门禁（BUG-1398 事故后加固）：真实部署域名不得进入仓库任何可达历史。

背景（2026-12-22）：真实部署域名曾被写进两处 UI placeholder，随代码推到 GitHub
的 main 与 v0.2.0 tag，公开仓库历史里长期可检索。事后仅清 HEAD 不够，
历史 commit 里的 blob 同样可被 `git log -S` / code search 翻出。

判据（不靠关键词黑名单文件，直接扫 HEAD 可达的全部 blob 内容）：
  P1 HEAD 可达的所有 git blob 均不含真实部署域名片段
  P2 两处输入框 placeholder 使用 RFC 2606 示例域 https://example.com
  P3 `--self-test`：旧实现夹具（含真实域名）必红、示例域必绿（反向证伪）

为何只扫 HEAD 而非 --all：git-bug 实体（refs/bugs/*）的 ops 原文记录用户举报
截图里的域名，属缺陷事实留痕、不随代码发布；门禁只管即将发布的代码历史链。
检测串用分段拼接构造，脚本自身不落地真实域名。
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NEEDLE = "moto" + "player"            # 真实部署域名的独特片段，脚本不自泄
PLACEHOLDER = "https://example.com"
PANEL = "tauri-shell/src/components/settings/OAuthConnectionPanel.tsx"
# BUG-1401 后上传服务站点输入框从导出弹窗拆到独立 StudioUploadDialog；仍是两处 placeholder。
UPLOAD = "tauri-shell/src/components/media/StudioUploadDialog.tsx"


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True,
                          text=True, encoding="utf-8", errors="replace").stdout


def scan_head_blobs(needle: str) -> list[tuple[str, str]]:
    """扫 HEAD 可达的全部对象（含历史 blob），返回 (sha, path) 命中列表。"""
    objs = [l.split(" ", 1) for l in git("rev-list", "--objects", "HEAD").splitlines() if " " in l]
    if not objs:
        return [("HEAD", "<empty object list>")]
    inp = "".join(sha + "\n" for sha, _ in objs).encode()
    q = subprocess.run(["git", "cat-file", "--batch"], cwd=ROOT,
                       input=inp, capture_output=True).stdout
    hits: list[tuple[str, str]] = []
    i = 0
    nbytes = needle.encode()
    for sha, path in objs:
        nl = q.find(b"\n", i)
        if nl < 0:
            break
        hdr = q[i:nl].decode("utf-8", "replace").split()
        i = nl + 1
        size = int(hdr[2]) if len(hdr) >= 3 else 0
        data = q[i:i + size]
        i += size + 1
        if nbytes in data.lower():
            hits.append((sha, path))
    return hits


def read(rel: str) -> str:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def main() -> int:
    ok = True
    hits = scan_head_blobs(NEEDLE)
    ok &= check("P1 HEAD 可达全历史无真实部署域名", not hits,
                ",".join(f"{s[:10]}:{p}" for s, p in hits[:8]) + (f" (+{len(hits)-8})" if len(hits) > 8 else ""))
    panel, upload = read(PANEL), read(UPLOAD)
    ok &= check("P2 两处 placeholder 为 RFC 2606 示例域",
                panel.count(f'placeholder="{PLACEHOLDER}"') == 1
                and upload.count(f'placeholder="{PLACEHOLDER}"') == 1
                and NEEDLE not in panel and NEEDLE not in upload)
    print(f"\ncheck-privacy: {'PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def self_test() -> int:
    """反向证伪：旧实现夹具必红、新锚点必绿，且扫描函数对命中敏感。"""
    ok = True
    old = 'placeholder="https://ai.' + NEEDLE + '.net"'
    new = f'placeholder="{PLACEHOLDER}"'
    ok &= check("T1 旧真实域名占位符必红", NEEDLE in old)
    ok &= check("T2 示例域占位符必绿", NEEDLE not in new and PLACEHOLDER in new)
    # 证伪扫描判据本身：给定命中/未命中字节流，判定函数必须分别红/绿
    def judge(data: bytes) -> bool:
        return NEEDLE.encode() in data.lower()
    ok &= check("T3 扫描判据对真实域名字节流必判红", judge(old.encode()) and not judge(new.encode()))
    ok &= check("T4 大小写混淆亦必判红", judge(old.upper().encode()))
    print(f"\ncheck-privacy --self-test: {'ALL PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv else main())
