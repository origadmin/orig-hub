#!/usr/bin/env python3
"""闸门：**任何子进程拉起点都必须显式无窗口**（BUG-660 / BUG-011）。

## 这条闸门防的是什么

`orig-daemon` 与 `orig-tg` 是 Windows GUI 子系统（`#![windows_subsystem = "windows"]`）
⇒ 没有控制台。Windows 的规则是：**无控制台进程 spawn 一个控制台程序时，系统为子进程
新建一个控制台会话**。Windows 11 的默认终端是 Windows Terminal ⇒ 每个新控制台 =
一个新标签页，标题取可执行文件路径。

用户看到的形态（BUG-660 原话）：「检查为什么那么多 Terminal 被开启？正常启动会出现吗？」
截图里一屏约 25 个标签，标题全是 `...\\OrigHub\\bin\\yt-dlp.exe`。用户对这类问题的
表述是「绝对不应该出现这种事情」—— 它是污染级缺陷，不是小瑕疵。

**为什么必须落成闸门**：全仓 12 个 spawn 点里曾有 4 个漏给标志，而其余 8 个都给了。
这说明「要给」早已是共识，共识靠记忆维持 ⇒ 必然再漏。判据必须可执行。

## 判定规则

对每个 `Command::new(`（std / tokio / 全限定都算）：

- 命中 `hidden_command` / `hidden_tokio_command`（`orig_core::proc`）⇒ 通过；
- 否则从该行向后找到**终止调用**（`.spawn(` / `.output(` / `.status(`，上限 120 行），
  这个区间里出现 `creation_flags(0x0800_0000)` ⇒ 通过（存量写法，不强制迁移）；
- 都不满足 ⇒ ERROR。

## 例外

需要**故意**弹窗的地方（调试探针、要用户看见的交互式子进程）在 `Command::new` 那行
或**上方 3 行内**写 `// no-console-ok: <理由>`。例外必须留痕，且理由要能被别人读懂。

## 不检查的地方

- `build.rs`（跑在 cargo 里，父进程有控制台，不会新建窗口）；
- `#[cfg(test)] mod tests { … }` 块内（测试环境无桌面，且常需要捕获输出）；
- `tests/` 目录。

用法：
    python scripts/verify_no_console_spawn.py           # 全仓扫描
    python scripts/verify_no_console_spawn.py --quiet    # 只报错
    python scripts/verify_no_console_spawn.py --self-test
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

# 扫描范围：引擎全部 crate + 桌面壳的 Rust 源。
SCAN_ROOTS = (
    REPO / "download-engine" / "crates",
    REPO / "tauri-shell" / "src-tauri" / "src",
)

CMD_RE = re.compile(r"\bCommand::new\s*\(")
HELPER_RE = re.compile(r"\bhidden_(?:tokio_)?command\b")
FLAGS_RE = re.compile(r"creation_flags\s*\(\s*0x0?800_?0000\s*\)|creation_flags\s*\(\s*CREATE_NO_WINDOW\s*\)")
TERMINAL_RE = re.compile(r"\.(?:spawn|output|status)\s*\(")
OK_MARK = "no-console-ok"
TEST_MOD_RE = re.compile(r"^\s*#\[cfg\(test\)\]")
NOT_WINDOWS_RE = re.compile(r"^\s*#\[cfg\(not\(windows\)\)\]")
MOD_OPEN_RE = re.compile(r"^\s*mod\s+\w+\s*\{")
WINDOW_LINES = 120


def strip_comments_for_scan(lines: list[str]) -> list[bool]:
    """标记哪些行是纯注释行（`//` 开头）——注释里提到 `Command::new` 不算拉起点。"""
    out = []
    for ln in lines:
        out.append(ln.lstrip().startswith("//"))
    return out


def test_module_ranges(lines: list[str]) -> list[tuple[int, int]]:
    """找出 `#[cfg(test)] mod tests { … }` 的区间（0 基，闭区间），按花括号配对。"""
    ranges: list[tuple[int, int]] = []
    i = 0
    n = len(lines)
    while i < n:
        if TEST_MOD_RE.match(lines[i]):
            # 往下找 mod 开括号
            j = i + 1
            while j < n and j < i + 4 and not MOD_OPEN_RE.match(lines[j]):
                j += 1
            if j < n and MOD_OPEN_RE.match(lines[j]):
                depth = 0
                k = j
                while k < n:
                    depth += lines[k].count("{") - lines[k].count("}")
                    if depth <= 0 and k > j:
                        break
                    k += 1
                ranges.append((i, min(k, n - 1)))
                i = k + 1
                continue
        i += 1
    return ranges


def not_windows_ranges(lines: list[str]) -> list[tuple[int, int]]:
    """找出 `#[cfg(not(windows))]` 覆盖的区间（0 基，闭区间）。

    这些代码在 Windows 上根本不编译 ⇒ 不可能弹出控制台窗口，闸门不该管。
    （`kill` / `lsof` 这类 Unix 工具本来也不在 Windows 上存在。）
    """
    ranges: list[tuple[int, int]] = []
    i = 0
    n = len(lines)
    while i < n:
        if NOT_WINDOWS_RE.match(lines[i]):
            j = i + 1
            # 跳过其它属性行，找到被修饰项的开括号
            while j < n and j < i + 6 and not (lines[j].strip().endswith("{") or "{" in lines[j]):
                j += 1
            if j < n and "{" in lines[j]:
                depth = 0
                k = j
                while k < n:
                    depth += lines[k].count("{") - lines[k].count("}")
                    if depth <= 0 and k >= j:
                        break
                    k += 1
                ranges.append((i, min(k, n - 1)))
                i = k + 1
                continue
            # 单行修饰项（如 `#[cfg(not(windows))] fn f() {…}` 被拆行）：给 15 行余量
            ranges.append((i, min(n - 1, i + 15)))
            i += 1
            continue
        i += 1
    return ranges


def scan_file(path: Path) -> list[tuple[int, str]]:
    """返回 [(行号 1 基, 违规描述)]。"""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError as e:
        return [(0, f"读取失败：{e}")]
    lines = text.splitlines()
    comment_only = strip_comments_for_scan(lines)
    skip_ranges = test_module_ranges(lines) + not_windows_ranges(lines)
    violations: list[tuple[int, str]] = []

    for idx, line in enumerate(lines):
        if comment_only[idx]:
            continue
        if not CMD_RE.search(line):
            continue
        # 注释行尾里的示例代码：`// let c = Command::new(...)` 已被上面过滤；
        # 但 `/// ` 文档注释同理。
        if line.lstrip().startswith("///") or line.lstrip().startswith("//!"):
            continue
        if any(a <= idx <= b for a, b in skip_ranges):
            continue
        if HELPER_RE.search(line):
            continue
        # 标记写在注释块里也行（理由常需要两行）⇒ 看本行与上方 3 行。
        if OK_MARK in line or any(OK_MARK in lines[k] for k in range(max(0, idx - 3), idx)):
            continue

        # 向后找终止调用，并在同一区间里找窗口标志
        end = min(len(lines), idx + WINDOW_LINES)
        span_ok = False
        terminated = False
        for j in range(idx, end):
            if FLAGS_RE.search(lines[j]):
                span_ok = True
            if TERMINAL_RE.search(lines[j]):
                terminated = True
                break
        if span_ok:
            continue
        # 没找到终止调用也没标志：可能是链式调用被拆行到 120 行以外，仍按违规处理
        # （要求显式写标志，而不是要求闸门去猜）。
        violations.append(
            (
                idx + 1,
                f"`Command::new` 未走 orig_core::proc::hidden_*_command，且终止调用前"
                f"没有 creation_flags(CREATE_NO_WINDOW){'' if terminated else '（未找到终止调用）'}",
            )
        )
    return violations


def iter_rs_files() -> list[Path]:
    out: list[Path] = []
    for root in SCAN_ROOTS:
        if not root.is_dir():
            continue
        for p in sorted(root.rglob("*.rs")):
            if p.name == "build.rs":
                continue
            if "tests" in p.parts:
                continue
            out.append(p)
    return out


SELF_TEST_SAMPLE_BAD = '''\
fn f() {
    let out = tokio::process::Command::new("yt-dlp").arg("--version").output();
}
'''

SELF_TEST_SAMPLE_GOOD_HELPER = '''\
fn f() {
    let out = orig_core::proc::hidden_tokio_command("yt-dlp").arg("--version").output();
}
'''

SELF_TEST_SAMPLE_GOOD_FLAGS = '''\
fn f() {
    let mut c = tokio::process::Command::new("ffmpeg");
    c.args(["-version"]);
    c.creation_flags(0x0800_0000);
    let out = c.output();
}
'''

SELF_TEST_SAMPLE_TEST_MOD = '''\
#[cfg(test)]
mod tests {
    #[test]
    fn t() {
        let out = std::process::Command::new("echo").output();
    }
}
'''

SELF_TEST_SAMPLE_OK_MARK = '''\
fn f() {
    // no-console-ok: 这是要求用户看见的交互式编辑器
    let out = std::process::Command::new("notepad").spawn();
}
'''


def self_test() -> int:
    import tempfile

    cases = [
        ("反例：裸 Command::new", SELF_TEST_SAMPLE_BAD, True),
        ("正例：hidden_tokio_command", SELF_TEST_SAMPLE_GOOD_HELPER, False),
        ("正例：显式 creation_flags", SELF_TEST_SAMPLE_GOOD_FLAGS, False),
        ("正例：测试模块内", SELF_TEST_SAMPLE_TEST_MOD, False),
        ("正例：no-console-ok 标记", SELF_TEST_SAMPLE_OK_MARK, False),
    ]
    bad = 0
    with tempfile.TemporaryDirectory() as d:
        for name, src, expect_violation in cases:
            p = Path(d) / "sample.rs"
            p.write_text(src, encoding="utf-8")
            got = bool(scan_file(p))
            if got != expect_violation:
                print(f"self-test FAIL {name}: 期望违规={expect_violation} 实际={got}")
                bad += 1
            else:
                print(f"self-test ok   {name}")
    print("self-test:", "OK" if bad == 0 else f"{bad} 项不符合预期")
    return 0 if bad == 0 else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quiet", action="store_true", help="只输出违规与结论")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    files = iter_rs_files()
    total = 0
    for p in files:
        for line_no, desc in scan_file(p):
            rel = p.relative_to(REPO).as_posix()
            print(f"ERROR {rel}:{line_no}: {desc}")
            total += 1

    if not args.quiet:
        print(f"扫描 {len(files)} 个 .rs 文件（{len(SCAN_ROOTS)} 个根）")
    if total:
        print(f"verify_no_console_spawn: FAIL - {total} 处子进程拉起点会新建控制台窗口（BUG-660）")
        return 1
    print("verify_no_console_spawn: OK - 所有子进程拉起点都显式无窗口")
    return 0


if __name__ == "__main__":
    sys.exit(main())
