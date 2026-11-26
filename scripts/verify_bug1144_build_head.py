#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1144 验收：build.rs 必须把 git HEAD / 目标 ref 声明为 rerun 触发源。

可反向证伪：把当前 build.rs 换成提交里的旧版（无 rerun-if-changed），
同一套断言必须 FAIL；不带 git 的环境必须优雅降级（exit 0 + unknown）。

判据：
  A. 当前 build.rs 编译后运行，stdout 含 `cargo:rerun-if-changed=<...>/HEAD`；
  B. 还含 HEAD 指向的 `refs/heads/<name>` 目标 ref（checkout 真正改写的是它）；
  C. 含 ORIG_BUILD_COMMIT / GIT_DIR / ORIG_TG_API_ID / ORIG_TG_API_HASH 的
     rerun-if-env-changed；
  D. 含 `cargo:rustc-env=ORIG_BUILD_COMMIT=<非 unknown>`（真栈 git 可取提交号）；
  E. 反向：从 `git show HEAD:<path>` 取旧 build.rs 跑同一套断言，必须缺 HEAD 触发而红；
  F. 优雅降级：在 GIT_DIR 指向不存在目录时运行，exit=0 且提交号为 unknown。

用法：python scripts/verify_bug1144_build_head.py
证据：verify_shots/bug1144-build-head/result.json
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILD_RS = ROOT / "download-engine" / "crates" / "orig-daemon" / "build.rs"
CRATE = BUILD_RS.parent
EVIDENCE = ROOT / "verify_shots" / "bug1144-build-head"
PASS = FAIL = 0
DETAIL = []


def ok(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("PASS " + name)
    else:
        FAIL += 1
        print("FAIL " + name + (" — " + str(detail) if detail else ""))
    DETAIL.append({"name": name, "ok": bool(cond), "detail": str(detail)})


def probe(src: Path, cwd: Path, tmp: Path, tag: str, env_extra=None):
    """把 build.rs 当普通 Rust 程序编译运行，返回 (exit, stdout, stderr)。"""
    exe = tmp / f"probe_{tag}.exe"
    cp = subprocess.run(
        ["rustc", "--edition", "2021", str(src), "-o", str(exe)],
        cwd=str(tmp), capture_output=True, text=True,
    )
    if cp.returncode != 0:
        return cp.returncode, "", cp.stderr
    env = os.environ.copy()
    env.pop("ORIG_BUILD_COMMIT", None)
    if env_extra:
        env.update(env_extra)
    rp = subprocess.run([str(exe)], cwd=str(cwd), capture_output=True, text=True, env=env)
    return rp.returncode, rp.stdout, rp.stderr


def directives(out: str, key: str):
    return [ln[len(key):] for ln in out.splitlines() if ln.startswith(key)]


def main():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="bug1144-probe-"))
    try:
        code, out, err = probe(BUILD_RS, CRATE, tmp, "current")
        ok("A0 build.rs 可独立编译运行", code == 0, err[-400:])
        changed = directives(out, "cargo:rerun-if-changed=")
        envchg = directives(out, "cargo:rerun-if-env-changed=")
        rustenv = directives(out, "cargo:rustc-env=")

        head_lines = [p for p in changed if p.replace("\\", "/").endswith("/HEAD")]
        ok("A HEAD 文件声明为 rerun-if-changed", bool(head_lines), changed)
        ok("B HEAD 目标 ref（refs/heads/*）也声明为 rerun",
           any("/refs/" in p.replace("\\", "/") for p in changed), changed)
        for var in ("ORIG_BUILD_COMMIT", "GIT_DIR", "ORIG_TG_API_ID", "ORIG_TG_API_HASH"):
            ok(f"C rerun-if-env-changed={var}", var in envchg, envchg)
        commits = [x for x in rustenv if x.startswith("ORIG_BUILD_COMMIT=")]
        ok("D 注入真实提交号（非 unknown）",
           bool(commits) and commits[0].split("=", 1)[1] != "unknown", commits)

        # E 反向证伪：旧 build.rs 必红
        old = subprocess.run(
            ["git", "show", f"HEAD:{BUILD_RS.relative_to(ROOT).as_posix()}"],
            cwd=str(ROOT), capture_output=True, text=True,
        )
        ok("E0 能取到提交里的旧 build.rs", old.returncode == 0, old.stderr[-200:])
        if old.returncode == 0:
            old_src = tmp / "old_build.rs"
            old_src.write_text(old.stdout, encoding="utf-8")
            ocode, oout, oerr = probe(old_src, CRATE, tmp, "old")
            old_changed = directives(oout, "cargo:rerun-if-changed=")
            ok("E1 旧 build.rs 无任何 rerun-if-changed（反向判红基准成立）",
               ocode == 0 and not old_changed, (ocode, old_changed, oerr[-200:]))
            ok("E2 旧 build.rs 的 HEAD 断言必 FAIL",
               not any(p.replace("\\", "/").endswith("/HEAD") for p in old_changed),
               old_changed)

        # F 无 git 优雅降级：GIT_DIR 指向不存在目录
        dead_git = tmp / "no-git-here"
        dead_git.mkdir()
        fcode, fout, ferr = probe(
            BUILD_RS, dead_git, tmp, "nogit",
            {"GIT_DIR": str(dead_git / "missing"), "GIT_WORK_TREE": str(dead_git)},
        )
        fcommits = [x for x in directives(fout, "cargo:rustc-env=")
                    if x.startswith("ORIG_BUILD_COMMIT=")]
        ok("F1 无 git 时 build.rs 不 panic", fcode == 0, ferr[-300:])
        ok("F2 无 git 时回落 unknown",
           bool(fcommits) and fcommits[0].endswith("=unknown"), fcommits)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    result = {
        "bug": "BUG-1144", "pass": PASS, "fail": FAIL,
        "directives": {
            "rerun-if-changed": changed,
            "rerun-if-env-changed": envchg,
            "rustc-env": rustenv,
        },
        "checks": DETAIL,
    }
    (EVIDENCE / "result.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=== BUG-1144: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
