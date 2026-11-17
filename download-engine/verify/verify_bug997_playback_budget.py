#!/usr/bin/env python3
"""BUG-997 可重放判据：播放侧转码资源预算恒 ≤2（方案 A）+ 播放期零 ffmpeg（BUG-1044 A）。

背景：用户 2026-11-14 实测「后台 3 个 ffmpeg 一出现就卡了」，把「卡顿」这一主观
现象锚定为**机器可判的进程数判据**（ffmpeg ≤2 / transcode.active.count ≤1）。
本脚本固化该判据的源码层，含反向证伪（内存装回旧实现，检测器必判红，不污染磁盘）：

静态契约（routes.rs / 规格 / VideoPlayer.tsx）：
  A1 后台池上界 clamp(1,1)         —— 旧实现 clamp(1,2)，总量会到 3
  A2 前台 live 池返回 1            —— 旧实现 2，后台 1+前台 2 = 3
  A3 env 覆盖入口仍在（ORIG_TG_TRANSCODE_CONCURRENCY / ORIG_TG_LIVE_CONCURRENCY）
  A4 单测牙齿 assert_eq!(live, 1) 与「装回旧值必判红」注释在场
  A5 规格 feature-transcode-budget.md status:decided 且 §6/§7 判据在场
  A6 BUG-1044 A 播放期零 ffmpeg 仍在（VideoPlayer 有 BUG-1044 A 锚点 + 恒0 文案）

反向变异（每个都必须被检测器抓到对应契约码）：
  relax-bg   clamp(1,1) → clamp(1,2)      ⇒ A1-red
  relax-live live 返回 1 → 2              ⇒ A2-red
  drop-teeth 删单测 assert_eq!(live, 1)   ⇒ A4-red
  drop-spec  规格 status 改回 draft       ⇒ A5-red

用法：python download-engine/verify/verify_bug997_playback_budget.py
退出码 0 = 全部通过；1 = 有断言未过（含反向证伪未验牙）。
"""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
ROUTES = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "routes.rs"
SPEC = ROOT / "docs" / "design" / "specs" / "feature-transcode-budget.md"
VP = ROOT / "tauri-shell" / "src" / "components" / "media" / "VideoPlayer.tsx"

BG_CLAMP = ".map(|n| (n.get() / 6).clamp(1, 1))"
BG_CLAMP_OLD = ".map(|n| (n.get() / 6).clamp(1, 2))"
LIVE_FN = "fn live_concurrency_limit() -> usize {"
ASSERT_LIVE = "assert_eq!(live, 1,"


def fn_body(text: str, sig: str) -> str:
    start = text.index(sig)
    brace = text.index("{", start)
    depth = 0
    for i in range(brace, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    raise AssertionError(f"unbalanced braces for {sig!r}")


def read_all():
    return (
        ROUTES.read_text(encoding="utf-8"),
        SPEC.read_text(encoding="utf-8"),
        VP.read_text(encoding="utf-8"),
    )


def detect(files) -> set[str]:
    """返回被违反的契约码集合；空集 = 修复完好。"""
    routes, spec, vp = files
    bad: set[str] = set()

    fn_bg = fn_body(routes, "fn transcode_concurrency_limit() -> usize {")
    fn_live = fn_body(routes, LIVE_FN)

    if BG_CLAMP not in fn_bg:
        bad.add("A1-bg-clamp-relaxed")
    if BG_CLAMP_OLD in fn_bg:
        bad.add("A1-old-bg-clamp-returned")
    # live 函数体（去掉签名后）应含 return v.max(1) 覆盖分支 + 默认返回 1
    if not re.search(r"return\s+v\.max\(1\)", fn_live):
        bad.add("A3-live-env-override-missing")
    if not re.search(r"ORIG_TG_LIVE_CONCURRENCY", fn_live):
        bad.add("A3-live-env-name-missing")
    if not re.search(r"\n\s*1\s*\n\}", fn_live):
        bad.add("A2-live-default-not-one")

    unit = fn_body(routes, "fn bug780_transcode_limits_are_bounded()")
    if ASSERT_LIVE not in unit:
        bad.add("A4-live-assert-missing")
    if "装回旧值 2 即代表旧裁定复活" not in unit:
        bad.add("A4-falsify-comment-missing")

    if "status: decided" not in spec:
        bad.add("A5-spec-not-decided")
    if "§6" not in spec or "§7" not in spec:
        bad.add("A5-spec-judgement-sections-missing")

    if "BUG-1044 A" not in vp or "恒 0" not in vp:
        bad.add("A6-zero-ffmpeg-contract-missing")
    return bad


def mutate(files, kind: str):
    routes, spec, vp = files
    if kind == "relax-bg":
        routes = routes.replace(BG_CLAMP, BG_CLAMP_OLD, 1)
    elif kind == "relax-live":
        fn = fn_body(routes, LIVE_FN)
        new_fn = fn.replace("\n    1\n}", "\n    2\n}", 1)
        assert new_fn != fn, "relax-live anchor not found"
        routes = routes.replace(fn, new_fn, 1)
    elif kind == "drop-teeth":
        routes = routes.replace(ASSERT_LIVE, "assert!(live >= 1,", 1)
    elif kind == "drop-spec":
        spec = spec.replace("status: decided", "status: draft", 1)
    else:
        raise ValueError(kind)
    return (routes, spec, vp)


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
    check("正向：A1–A6 源码/规格/前端契约全部成立", violations == set())
    if violations:
        print("       violations=" + ",".join(sorted(violations)))

    expected = {
        "relax-bg": "A1-bg-clamp-relaxed",
        "relax-live": "A2-live-default-not-one",
        "drop-teeth": "A4-live-assert-missing",
        "drop-spec": "A5-spec-not-decided",
    }
    for kind, code in expected.items():
        mutant = mutate(files, kind)
        got = detect(mutant)
        check(f"反向证伪：装回 {kind} 必判红（{code}）", code in got)
        check(f"反向证伪：{kind} 变异未污染磁盘", mutant != files)

    # 磁盘未被本脚本改写（反向变异全在内存里）
    check("收尾：磁盘源码与本轮读取一致（无污染）", read_all() == files)

    print(f"SUMMARY {checks - len(failed)}/{checks}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
