#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1095 后端验收：TG 凭据优先级 user > build > bundled > none + credentialSource 掩码出参。

判据：
  A. 静态门：build.rs 声明 option_env 的 rerun-if-env-changed；state.rs 用
     option_env!(ORIG_TG_API_ID/HASH) 且优先级顺序正确；/api/config 暴露
     tgCredentialSource{source,apiIdMasked,apiHashMasked,updatedAt} 且不回完整 hash。
  B. 单测：credential_priority_user_build_bundled_none_bug1095（四档全覆盖）
     与 user_config_wins_over_bundled_toml_bug1095。
  C. 真栈 HTTP：独立临时 daemon —— 缺省 none；随包 TOML ⇒ bundled；
     tg/config.json ⇒ user 且掩码不泄露完整 hash；代理来源标签不受影响。
     另以 ORIG_TG_API_ID/HASH 编译一次 ⇒ build 来源且压过 TOML。
  D. 反向判红：把优先级改成随包 TOML 优先，B 的两条单测必须 FAIL；
     try/finally 逐字节还原后复跑恢复 PASS。

用法：python scripts/verify_bug1095_credential_priority.py [--no-teeth] [--skip-build-source]
证据：verify_shots/bug1095-credential-priority/result.json
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CARGO = ROOT / "download-engine"
EXE = CARGO / "target" / "debug" / ("orig-daemon.exe" if os.name == "nt" else "orig-daemon")
STATE = CARGO / "crates" / "orig-daemon" / "src" / "state.rs"
BUILD_RS = CARGO / "crates" / "orig-daemon" / "build.rs"
DROUTES = CARGO / "crates" / "orig-daemon" / "src" / "routes.rs"
EVIDENCE = ROOT / "verify_shots" / "bug1095-credential-priority"
PORT = int(os.environ.get("BUG1095_PORT", "19896"))
BASE = f"http://127.0.0.1:{PORT}"
FULL_HASH = "0123456789abcdef0123456789abcdef"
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
    DETAIL.append({"name": name, "ok": bool(cond), "detail": str(detail)[:800]})


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def build(build_env=None):
    env = os.environ.copy()
    env.pop("ORIG_TG_API_ID", None)
    env.pop("ORIG_TG_API_HASH", None)
    if build_env:
        env.update(build_env)
    cp = subprocess.run(["cargo", "build", "-p", "orig-daemon"], cwd=str(CARGO),
                        env=env, capture_output=True, text=True)
    return cp.returncode, (cp.stdout + cp.stderr)[-1200:]


def unit(test):
    cp = subprocess.run(["cargo", "test", "-p", "orig-daemon", "--bin", "orig-daemon", test],
                        cwd=str(CARGO), capture_output=True, text=True)
    return cp.returncode, (cp.stdout + cp.stderr)[-1600:]


def static_gate():
    br = BUILD_RS.read_text(encoding="utf-8")
    st = STATE.read_text(encoding="utf-8")
    rt = DROUTES.read_text(encoding="utf-8")
    ok("A1 build.rs rerun-if-env-changed=ORIG_TG_API_ID",
       'rerun-if-env-changed=ORIG_TG_API_ID' in br)
    ok("A2 build.rs rerun-if-env-changed=ORIG_TG_API_HASH",
       'rerun-if-env-changed=ORIG_TG_API_HASH' in br)
    ok("A3 state.rs 使用编译期 option_env!",
       'option_env!("ORIG_TG_API_ID")' in st and 'option_env!("ORIG_TG_API_HASH")' in st)
    fn = st[st.find("pub(crate) fn resolve_tg_credential_priority("):]
    fn = fn[:fn.find("pub fn resolve_tg_env(")]
    p_user, p_build, p_bundled = (fn.find(x) for x in ('"user")', '"build")', '"bundled")'))
    ok("A4 优先级顺序 user > build > bundled",
       0 <= p_user < p_build < p_bundled, (p_user, p_build, p_bundled))
    ok("A5 /api/config 暴露 tgCredentialSource 与两路掩码",
       '"tgCredentialSource"' in rt and '"apiIdMasked"' in rt and '"apiHashMasked"' in rt)
    seg = rt[rt.find('"tgCredentialSource":'):][:400]
    ok("A6 响应不回传完整 api_hash",
       "env.api_hash" not in seg and "cred.api_hash" not in seg, seg)
    ok("A7 代理来源出参未改动", '"tgSource": tg_env.and_then' in rt)


def api(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read().decode("utf-8")
        return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")


def start_daemon(tmp: Path, toml_extra=""):
    dl = tmp / "download"
    data = tmp / "data"
    dl.mkdir(parents=True, exist_ok=True)
    data.mkdir(parents=True, exist_ok=True)
    (tmp / "download-engine.toml").write_text(
        f'download_dir = "{dl.as_posix()}"\nport = {PORT}\n{toml_extra}', encoding="utf-8")
    env = os.environ.copy()
    env.update({
        "ORIG_DAEMON_PORT": str(PORT),
        "ORIG_TG_DATA": data.as_posix(),
        "ORIG_DAEMON_LIBRARY_DIR": (data / "library").as_posix(),
        "ORIG_TG_ENABLED": "0",
        "ORIG_RESOLVER_ENABLED": "0",
    })
    proc = subprocess.Popen([str(EXE)], cwd=str(tmp), env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError(f"daemon exited {proc.returncode}")
        try:
            if api("/health")[0] == 200:
                return proc, data
        except Exception:
            pass
        time.sleep(0.15)
    proc.terminate()
    raise RuntimeError("daemon did not start")


def stop(proc):
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()


def credential_of(cfg):
    return cfg.get("tgCredentialSource", {})


def http_cases(tmp: Path, with_build: bool):
    # ① 无凭据 ⇒ none
    p, data = start_daemon(tmp)
    try:
        st, cfg = api("/api/config")
        ok("C1 /api/config 200", st == 200, st)
        v = credential_of(cfg)
        ok("C2 无凭据 ⇒ none", v.get("source") == "none", v)
        ok("C3 无凭据时掩码为空", not v.get("apiIdMasked") and not v.get("apiHashMasked"), v)
        ok("C4 代理来源标签仍在（未被凭据改动污染）",
           "tgSource" in cfg.get("proxy", {}) and "tgEffective" in cfg.get("proxy", {}))
    finally:
        stop(p)

    # ② 随包 TOML [tg] ⇒ bundled（被 build 预置压过时 source=build）
    toml = f'[tg]\napi_id = "bundled777"\napi_hash = "{FULL_HASH}"\n'
    p, data = start_daemon(tmp, toml)
    try:
        st, cfg = api("/api/config")
        v = credential_of(cfg)
        want = "build" if with_build else "bundled"
        ok("C5 随包 TOML ⇒ 正确来源", v.get("source") == want, (want, v))
        ok("C6 掩码不泄露完整 hash",
           v.get("apiHashMasked") != FULL_HASH
           and FULL_HASH[:4] not in (v.get("apiHashMasked") or ""), v)
    finally:
        stop(p)

    # ③ 用户 config.json 覆盖 TOML/build ⇒ user
    (data / "tg").mkdir(parents=True, exist_ok=True)
    (data / "tg" / "config.json").write_text(
        json.dumps({"api_id": 888888, "api_hash": FULL_HASH}), encoding="utf-8")
    p, _ = start_daemon(tmp, toml)
    try:
        st, cfg = api("/api/config")
        v = credential_of(cfg)
        ok("C7 用户 config.json 压过 TOML/预置 ⇒ user", v.get("source") == "user", v)
        ok("C8 user 来源带 updatedAt", bool(v.get("updatedAt")), v)
        ok("C9 掩码仍不泄露完整 hash",
           FULL_HASH[:4] not in (v.get("apiHashMasked") or ""), v)
    finally:
        stop(p)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-teeth", action="store_true")
    ap.add_argument("--skip-build-source", action="store_true",
                    help="跳过用 ORIG_TG_API_ID/HASH 重新编译（省时间，仅留单测覆盖 build 档）")
    args = ap.parse_args()
    EVIDENCE.mkdir(parents=True, exist_ok=True)

    static_gate()
    for t in ("credential_priority_user_build_bundled_none_bug1095",
              "user_config_wins_over_bundled_toml_bug1095"):
        rc, log = unit(t)
        ok(f"B 单测 {t}", rc == 0, log)

    rc, log = build()
    ok("C0 默认编译", rc == 0, log)
    if rc == 0:
        tmp = Path(tempfile.mkdtemp(prefix="bug1095-http-"))
        try:
            http_cases(tmp, with_build=False)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    if not args.skip_build_source:
        rc2, log2 = build({"ORIG_TG_API_ID": "424242", "ORIG_TG_API_HASH": FULL_HASH})
        ok("C10 以 ORIG_TG_API_ID/HASH 编译", rc2 == 0, log2)
        if rc2 == 0:
            tmp2 = Path(tempfile.mkdtemp(prefix="bug1095-buildsrc-"))
            try:
                p, data = start_daemon(tmp2)
                try:
                    st, cfg = api("/api/config")
                    v = credential_of(cfg)
                    ok("C11 编译期预置 ⇒ source=build", v.get("source") == "build", v)
                    ok("C12 build 来源掩码不泄露 hash",
                       FULL_HASH[:4] not in (v.get("apiHashMasked") or ""), v)
                    # 用户写入后必须覆盖 build
                    (data / "tg").mkdir(parents=True, exist_ok=True)
                    (data / "tg" / "config.json").write_text(
                        json.dumps({"api_id": 999, "api_hash": "f" * 32}), encoding="utf-8")
                finally:
                    stop(p)
                p, _ = start_daemon(tmp2)
                try:
                    st, cfg = api("/api/config")
                    ok("C13 用户输入覆盖编译期预置", credential_of(cfg).get("source") == "user",
                       credential_of(cfg))
                finally:
                    stop(p)
            finally:
                shutil.rmtree(tmp2, ignore_errors=True)
        rb, lb = build()
        ok("C14 还原为公开版编译", rb == 0, lb)

    if not args.no_teeth:
        backup = Path(tempfile.mkdtemp(prefix="bug1095-teeth-")) / "state.rs.bak"
        backup.write_bytes(STATE.read_bytes())
        before = sha(STATE)
        src = STATE.read_text(encoding="utf-8")
        old = """    let (api_id, from_id) = if let Some(v) = non_empty(&file.api_id) {
        (Some(v), "user")
    } else if let Some(v) = build_id {"""
        new = """    let (api_id, from_id) = if let Some(v) = non_empty(&cfg.tg_api_id) {
        (Some(v), "bundled")
    } else if let Some(v) = non_empty(&file.api_id) {"""
        ok("D0 反向变异锚点存在", old in src)
        if old in src:
            try:
                STATE.write_text(src.replace(old, new, 1), encoding="utf-8")
                r1, l1 = unit("credential_priority_user_build_bundled_none_bug1095")
                ok("D1 改成 TOML 优先 ⇒ 优先级单测必红", r1 != 0, l1[-900:])
                r2, l2 = unit("user_config_wins_over_bundled_toml_bug1095")
                ok("D2 改成 TOML 优先 ⇒ 用户覆盖单测必红", r2 != 0, l2[-900:])
            finally:
                STATE.write_bytes(backup.read_bytes())
                ok("D3 源码逐字节还原", sha(STATE) == before)
                r3, l3 = unit("credential_priority_user_build_bundled_none_bug1095")
                ok("D4 还原后单测恢复 PASS", r3 == 0, l3[-500:])

    (EVIDENCE / "result.json").write_text(json.dumps({
        "pass": PASS, "fail": FAIL, "checks": DETAIL,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"=== BUG-1095: {PASS} PASS / {FAIL} FAIL ===")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
