#!/usr/bin/env python3
"""BUG-1047 架构收敛可重放判据：可播性判据单一真源 + 播放端只读布尔 + 错误状态不可表达。

用户 2026-11-18 连续纠正：前几轮把「格式」误当容器/后缀、误归编解码黑名单，都没触及
根本事实 —— proxy（ffmpeg 转 H.264 落盘代理）已废弃（BUG-1044 A），但一整套围绕它的
世界观（三态/投递态 proxy/底栏「转码代理流」标签/运行时试错切源）还在运转，这正是
「可直放却显示转码/缓存、同编码有的转有的不转、状态乱」的同一根因。

方案 A（用户拍板）固化判据（源码层，含反向证伪，内存变异不污染磁盘）：

静态契约：
  A1 后端唯一判据 derive_direct_playable 存在；BUG-1078 已把 HEVC 族移出黑名单
  A2 /format 两条返回路径（缓存命中 + 新鲜探测）都下发 directPlayable
  A3 前端 isBrowserNativePlayable 只读 fmt.directPlayable，本地黑名单常量已删
  A4 前端删 onError 自动切 compatSrc（BUG-1047 A 锚点在场，SRC_NOT_SUPPORTED 不再 import）
  A5 手动出口 onNeedPlayableCopy 从 MediaViewer 接线到 VideoPlayer（不再死代码）
  A6 底栏不再有 proxy prop / 「转码代理流」谎称，data-source 不再有 proxy 值
  A7 useStreamReadiness 伪三态 preparing 已删
  A8 文档勘误（BUG-1078 反转）：feature-playback 必须声明 HEVC 可直投，旧「黑名单含 HEVC」表述必须消失
  A9 单测牙齿 derive_direct_playable_allows_hevc... 在场

反向变异（每个必被检测器抓到对应契约码）：
  restore-hevc-blacklist 后端装回 hevc 族黑名单          ⇒ A1-red
  restore-blacklist  前端装回本地黑名单正则             ⇒ A3-red
  restore-errorswitch 装回 onError 自动切 compatSrc        ⇒ A4-red
  restore-proxy-label 底栏装回 proxy prop + 转码代理流     ⇒ A6-red
  drop-backend-field  /format 去掉 directPlayable 下发     ⇒ A2-red

用法：python download-engine/verify/verify_bug1047_convergence.py
退出码 0 = 全部通过；1 = 有断言未过（含反向证伪未验牙）。
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
MEDIA_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "media.rs"
ROUTES = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "routes.rs"
API_TS = ROOT / "tauri-shell" / "src" / "api" / "media.ts"
MV = ROOT / "tauri-shell" / "src" / "components" / "MediaViewer.tsx"
VP = ROOT / "tauri-shell" / "src" / "components" / "media" / "VideoPlayer.tsx"
PSB = ROOT / "tauri-shell" / "src" / "components" / "media" / "PlaybackStatusBar.tsx"
SR = ROOT / "tauri-shell" / "src" / "components" / "media" / "useStreamReadiness.ts"
SPEC_PB = ROOT / "docs" / "design" / "specs" / "feature-playback.md"
SPEC_OHC = ROOT / "docs" / "design" / "specs" / "feature-ohc.md"

FILES = [MEDIA_RS, ROUTES, API_TS, MV, VP, PSB, SR, SPEC_PB, SPEC_OHC]


def read_all():
    return [p.read_text(encoding="utf-8") for p in FILES]


def detect(txt) -> set[str]:
    media_rs, routes, api_ts, mv, vp, psb, sr, spec_pb, spec_ohc = txt
    bad: set[str] = set()

    # A1 后端唯一判据（BUG-1078：HEVC 族必须不在黑名单）
    if "pub fn derive_direct_playable(format_json: Option<&str>) -> Option<bool>" not in media_rs:
        bad.add("A1-backend-derive-missing")
    deny_at = media_rs.find("const DENY_CODEC")
    deny_block = media_rs[deny_at: media_rs.find("];", deny_at)] if deny_at >= 0 else ""
    if re.search(r'"(hevc|hev1|hvc1)"', deny_block):
        bad.add("A1-hevc-still-in-deny")
    for token in ["mpeg4", "mpegts", "DENY_CODEC", "DENY_CONTAINER"]:
        if token not in media_rs:
            bad.add(f"A1-blacklist-{token}-missing")

    # A2 /format 两条路径都下发（缓存命中 + 新鲜探测）
    if routes.count('"directPlayable": direct_playable') < 2:
        bad.add("A2-format-not-emitting-directPlayable")

    # A3 前端只读布尔，黑名单正则已删
    if "return fmt?.directPlayable !== false" not in api_ts:
        bad.add("A3-frontend-not-reading-boolean")
    if "NATIVE_DENY_CODEC" in api_ts or "NATIVE_DENY_CONTAINER" in api_ts:
        bad.add("A3-local-blacklist-returned")

    # A4 删 onError 自动切 compatSrc
    if "MEDIA_ERR_SRC_NOT_SUPPORTED," in vp:
        bad.add("A4-src-not-supported-still-imported")
    if "BUG-1047 A" not in vp or "删除 `MEDIA_ERR_SRC_NOT_SUPPORTED ⇒ 自动切 compatSrc`" not in vp:
        bad.add("A4-error-switch-removal-anchor-missing")
    if "setActiveSrc(compat)" in vp:
        bad.add("A4-auto-switch-still-live")

    # A5 手动出口接线；BUG-1049 后必须再过 nativePlayable 二次闸。
    if "createTranscodeJob" not in mv or "needPlayableCopy" not in mv:
        bad.add("A5-manual-exit-not-wired")
    if not re.search(
        r"onNeedPlayableCopy=\{\s*cur\.mediaItemId != null && nativePlayable === false \? needPlayableCopy : undefined\s*\}",
        mv,
    ):
        bad.add("A5-manual-exit-not-passed")

    # A6 底栏不谎称。只看代码行（去掉 // 注释）——修正说明里允许提到旧词。
    psb_code = "\n".join(
        l.split("//")[0].split("*")[0]
        for l in psb.splitlines()
        if not l.lstrip().startswith("*")
    )
    if "proxy: boolean" in psb_code or "转码代理流" in psb_code or "data-source={proxy" in psb_code:
        bad.add("A6-proxy-label-returned")
    if "nativePlayable" not in psb_code or "needs-copy" not in psb_code:
        bad.add("A6-honest-source-missing")
    mv_code = "\n".join(
        l.split("//")[0].split("*")[0]
        for l in mv.splitlines()
        if not l.lstrip().startswith("*")
    )
    if "proxy={Boolean(cur.streamSrc)}" in mv_code:
        bad.add("A6-proxy-prop-returned")

    # A7 伪三态已删
    if "preparing" in sr and "export type StreamReadiness" in sr:
        # 允许注释里提到历史，但类型定义不得含 preparing
        type_line = [l for l in sr.splitlines() if "export type StreamReadiness" in l]
        if any("preparing" in l for l in type_line):
            bad.add("A7-fake-preparing-state-returned")
    if "streamReadiness.phase === 'preparing'" in mv:
        bad.add("A7-preparing-consumer-returned")

    # A8 文档勘误（BUG-1078 反转）：旧说法「解不动 HEVC / 不能再说 HEVC 可直出」必须消失。
    for name, doc in [("playback", spec_pb)]:
        if "解不动 HEVC" in doc or "不能**再说" in doc or "不能再说「黑名单不含 hevc" in doc:
            bad.add(f"A8-{name}-stale-hevc-deny-claim")
        if "HEVC 可直投" not in doc:
            bad.add(f"A8-{name}-missing-hevc-allow-claim")

    # A9 单测牙齿
    if "derive_direct_playable_allows_hevc_and_denies_only_real_failures_bug1078" not in media_rs:
        bad.add("A9-unit-test-missing")
    if 'for codec in ["hevc", "hev1", "hvc1"]' not in media_rs:
        bad.add("A9-hevc-allow-assertion-missing")
    return bad


def mutate(txt, kind: str):
    media_rs, routes, api_ts, mv, vp, psb, sr, spec_pb, spec_ohc = txt
    if kind == "restore-hevc-blacklist":
        media_rs = media_rs.replace(
            'const DENY_CODEC: &[&str] = &["mpeg4"',
            'const DENY_CODEC: &[&str] = &["hevc", "hev1", "hvc1", "mpeg4"',
            1,
        )
    elif kind == "restore-blacklist":
        api_ts = api_ts.replace(
            "return fmt?.directPlayable !== false",
            'const NATIVE_DENY_CODEC = /^(hevc|mpeg4)/\n  return !NATIVE_DENY_CODEC.test(fmt?.format?.codec ?? "")',
            1,
        )
    elif kind == "restore-errorswitch":
        vp = vp.replace(
            "setHalted(true)",
            "setActiveSrc(compat)\n    setHalted(true)",
            1,
        )
    elif kind == "restore-proxy-label":
        psb = psb.replace("nativePlayable?: boolean | null", "proxy: boolean", 1)
        psb = psb.replace(
            "? zh ? '需兼容副本' : 'Needs compatible copy'",
            "? zh ? '转码代理流' : 'Transcoded proxy stream'",
            1,
        )
        mv = mv.replace(
            "nativePlayable={nativePlayable}",
            "proxy={Boolean(cur.streamSrc)}",
            1,
        )
    elif kind == "drop-backend-field":
        routes = routes.replace('"directPlayable": direct_playable,', "", 2)
    else:
        raise ValueError(kind)
    return [media_rs, routes, api_ts, mv, vp, psb, sr, spec_pb, spec_ohc]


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
    check("正向：A1–A9 架构收敛契约全部成立", violations == set())
    if violations:
        print("       violations=" + ",".join(sorted(violations)))

    expected = {
        "restore-hevc-blacklist": "A1-hevc-still-in-deny",
        "restore-blacklist": "A3-local-blacklist-returned",
        "restore-errorswitch": "A4-auto-switch-still-live",
        "restore-proxy-label": "A6-proxy-label-returned",
        "drop-backend-field": "A2-format-not-emitting-directPlayable",
    }
    for kind, code in expected.items():
        mutant = mutate(files, kind)
        got = detect(mutant)
        check(f"反向证伪：装回 {kind} 必判红（{code}）", code in got)
        check(f"反向证伪：{kind} 变异未污染磁盘", mutant != files)

    check("收尾：磁盘源码与本轮读取一致（无污染）", read_all() == files)

    print(f"SUMMARY {checks - len(failed)}/{checks}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
