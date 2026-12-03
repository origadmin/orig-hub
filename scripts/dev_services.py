#!/usr/bin/env python3
"""Debug-mode service bootstrap (BUG-179 / 测试增强 2026-10-16).

设计边界（用户裁定）：本脚本**不是**自治监督者。它只做三件事——
一次性把 daemon 拉起来（DETACHED，不挂在控制台）、让 agent 经文件信号
请求 daemon 重启它的 orig-tg 子进程（用于更新）、以及把 vite 拉起/停下（DETACHED）。
**绝不**自己杀第三方进程、绝不自治自愈。

vite 归属（用户 2026-10-28 裁定，推翻旧的「vite 归用户」边界）：**用户只负责验收，
永不运行 `npm run dev` 等开发工具命令（禁止）**。dev 工具链（daemon/orig-tg/vite）
全生命周期归脚本/AI；用户侧唯一动作 = 浏览器打开 http://localhost:5180 验收。

daemon 才是常驻进程，它自己负责：
  - 拉起并**自愈 orig-tg 子进程**（子进程挂了 5s 内拉回，BUG-321/177）；
  - 消费重部署信号（收到 request→停 orig-tg→写 stopped；收到 built→重启 orig-tg→写 done）；
  - 把生命周期提示落 `logs/orig-daemon.log`（daemon 是 windows_subsystem，无控制台）。

两种“挂掉”的处置（用户模型）：
  1) 开发 kill 了**整个 daemon** → daemon 无了，日志留「shutting down」或直接消失；
     用户**再启动一次**（`--start`）即可。这是 daemon 二进制更新的正常路径。
  2) 只是 **orig-tg 子进程**死了 → daemon 自动监听并重启（即“更新”也走这条：
     agent 写信号→daemon 停子进程→agent 构建→写信号→daemon 重启子进程拾取新二进制）。

用法::

    # 第一次（用户，建议提权，规避 Windows 端口排除区间）：
    python scripts/dev_services.py --start          # 拉起 daemon（DETACHED），然后退出
    python scripts/dev_services.py --vite           # 拉起 vite(:5180)（DETACHED，幂等），然后退出
    python scripts/dev_services.py --vite-stop      # 停 vite

排他契约（BUG-481）：规范端口 19786/19787 是 dev 栈与 release 壳栈的**排他资源**
（两者共享数据根，双栈并跑会互相覆盖端点文件、争 SQLite 写锁、TG 同 session 双连接）。
因此：
  - 19786 被非 dev 栈占用时 --start **拒绝启动**（exit 3）并打印占用者身份，绝不漂移、
    绝不代杀第三方进程；
  - dev daemon 启动后必须应答在规范端口上，否则 kill 自己刚拉起的子进程并报错
    （exit 6）—— 漂移状态不可存在；
  - --status 区分应答者归属（owner=dev/release-shell/…），非 dev 应答视为未就绪
    （exit 7），不再输出全 null 的假就绪。

    # 之后每次代码更新：
    #   a) 只改了 orig-tg（最常见）：
    python scripts/dev_services.py --redeploy-request   # 写信号→daemon 停 orig-tg、回 stopped
    cargo build --release -p orig-tg                    # 构建
    sh scripts/sync-sidecars.sh                         # 同步五副本（含 dev 栈 bin/orig-tg.exe，BUG-848）
    python scripts/dev_services.py --redeploy-done       # 写信号→daemon 重启 orig-tg、回 done
    #   b) 改了 daemon 自身：
    python scripts/dev_services.py --stop               # 停 daemon（连 orig-tg 树）
    cargo build --release -p orig-daemon -p orig-tg
    sh scripts/sync-sidecars.sh
    python scripts/dev_services.py --start              # 重启 daemon（自动拉起 orig-tg）

    python scripts/dev_services.py --status     # 只探测健康，exit 0=就绪
    python scripts/dev_services.py --stop       # 停 daemon（连 orig-tg 树）
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DAEMON_EXE = REPO / "download-engine" / "target" / "release" / "orig-daemon.exe"
DEFAULT_PORT = 19786

# 实例隔离（2026-11-06 连续流程 + 并行修复）：多对话同时跑 dev 工具链时，PID / 日志
# 若共用全局文件名，第二个实例会写进第一个实例的文件 —— 表现为「--status 显示别人的
# daemon」「vite 误判为已在跑」。`ORIG_HUB_INSTANCE` 由 `scripts/dev-sandbox.py` 生成；
# 未设置时文件名与端口和原版逐字一致，主栈零行为变化。
# REDEPLOY_* 刻意不隔离：daemon 侧是编译期常量（state.rs:1443），隔离需重编译，而
# sandbox 默认档不跑 daemon（只做编辑 + cargo check/test），GUI 验收统一回主栈。
_INSTANCE = os.environ.get("ORIG_HUB_INSTANCE", "").strip()
_SUFFIX = ("-" + _INSTANCE) if _INSTANCE and len(_INSTANCE) <= 48 and all(
    c.isalnum() or c in "-_" for c in _INSTANCE) else ""
RUNTIME_DIR = Path(os.environ.get("TEMP", str(REPO)))


def _rt(name: str) -> Path:
    return RUNTIME_DIR / (name + _SUFFIX)


PID_FILE = _rt("orighub-dev-daemon.pid")
LOG_FILE = _rt("orighub-dev-daemon.log")
# 重部署握手信号（与 daemon 约定同一临时目录；daemon 才是消费者）：
#   agent 写 REQUEST → daemon 停 orig-tg、写 STOPPED（可安全构建）→
#   agent 构建 + sync → 写 BUILT → daemon 重启 orig-tg、写 DONE。
REDEPLOY_REQUEST = RUNTIME_DIR / "orighub-redeploy-request"
REDEPLOY_STOPPED = RUNTIME_DIR / "orighub-redeploy-stopped"
REDEPLOY_BUILT = RUNTIME_DIR / "orighub-redeploy-built"
REDEPLOY_DONE = RUNTIME_DIR / "orighub-redeploy-done"
REDEPLOY_TIMEOUT_S = 120.0
HEALTH_TIMEOUT_S = 60.0  # BUG-1252：/api/config 冷启动探测慢，20s 会误杀正在起来的 daemon
# vite（BUG-481 追记，用户 2026-10-28 裁定：用户只验收，dev 工具链归脚本/AI）。
VITE_DIR = REPO / "tauri-shell"
try:
    VITE_PORT = int(os.environ.get("ORIG_VITE_PORT") or "5180")
except ValueError:
    VITE_PORT = 5180
VITE_PID_FILE = _rt("orighub-dev-vite.pid")
VITE_LOG_FILE = _rt("orighub-dev-vite.log")
VITE_TIMEOUT_S = 90.0  # 冷启动首次整页可 >30s（见 AGENTS：vite 变更后慢加载），给足余量
DETACHED = getattr(subprocess, "DETACHED_PROCESS", 0x8)
NEW_GROUP = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200)


def daemon_base(port: int) -> str:
    return f"http://127.0.0.1:{port}"


def http_get_json(url: str, timeout: float = 1.5):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
        return None


def resolve_data_dir(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit).expanduser().resolve()
    appdata = os.environ.get("APPDATA")
    cand = Path(appdata) / "com.origadmin.orighub" if appdata else None
    if cand and (cand / "tg").is_dir():
        return cand
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return Path(local) / "OrigHub"
    raise SystemExit("[dev-services] cannot resolve a data dir; pass --data-dir")


def probe(port: int):
    """冷启动 `/api/config` 会同步跑一次 ffmpeg/yt-dlp 能力探测，
    单次 1.5s 超时会把还在启动的 daemon 误判为不健康并在 20s 后杀掉它。
    BUG-1252：配置端点不该替状态端点干活；在职责分离落地前，探活超时
    放宽到 8s，HEALTH_TIMEOUT_S 相应 60s。「是真就绪」仍由 config 回执判定，
    不是改成无条件放行。"""
    return http_get_json(f"{daemon_base(port)}/api/config", timeout=8.0)


def free_port(port: int) -> None:
    """清理占着规范端口的 **dev 栈自身僵尸**（与 DAEMON_EXE 同路径的监听者）。

    第三方监听者（release 壳的 daemon、任何其他进程）**绝不碰** —— 它们的存在由
    --start 主流程显式拒绝并报告（BUG-481：此前的静默 taskkill 会误杀用户的
    release 壳后端，引发端口战争）。只在本进程**启动 daemon 之前**用一次。
    """
    pid = listener_pid(port)
    if not pid:
        return
    if is_dev_daemon_exe(exe_of(pid)):
        subprocess.run(["taskkill", "/PID", pid, "/T", "/F"], capture_output=True)


def listener_pid(port: int) -> str | None:
    """返回正在 LISTEN 该端口的 pid；无监听者返回 None。"""
    try:
        out = subprocess.run(
            ["netstat", "-ano", "-p", "TCP"],
            capture_output=True,
            encoding="gbk",
            errors="replace",
        ).stdout
        for line in out.splitlines():
            cols = line.split()
            if len(cols) < 5:
                continue
            local, state, pid = cols[1], cols[3], cols[4]
            if f":{port}" in local and state == "LISTENING" and pid.isdigit():
                return pid
    except Exception:
        pass
    return None


def exe_of(pid: str) -> str:
    """解析 pid 的可执行文件路径（失败返回空串 —— 调用方按 fail-closed 处理）。"""
    try:
        out = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                f"(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').ExecutablePath",
            ],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
        ).stdout.strip()
        return out
    except Exception:
        return ""


def is_dev_daemon_exe(exe: str) -> bool:
    if not exe:
        return False
    try:
        return Path(exe).resolve() == DAEMON_EXE.resolve()
    except Exception:
        return False


def classify_owner(exe: str) -> str:
    """按可执行路径归属监听者。fail-closed：认不出 = unknown（视同非 dev）。"""
    e = exe.replace("/", "\\").lower()
    if is_dev_daemon_exe(exe):
        return "dev"
    if "src-tauri" in e and e.endswith("orig-daemon.exe"):
        return "release-shell"
    if e.endswith("orig-daemon.exe"):
        return "other-daemon"
    return "unknown"


def start_daemon(
    data_dir: Path, port: int, extra_env: dict[str, str] | None = None
) -> subprocess.Popen | None:
    if not DAEMON_EXE.exists():
        print(
            f"[dev-services] daemon binary missing: {DAEMON_EXE}\n"
            "  build it first: cargo build --release -p orig-daemon -p orig-tg",
            file=sys.stderr,
        )
        return None
    # 仅启动前清一次僵尸，确保落在规范端口（不漂移）。
    free_port(port)
    free_port(port + 1)
    env = os.environ.copy()
    env["ORIG_TG_DATA"] = str(data_dir)
    # dev 栈与 release 壳共用数据根时，运行态（端口/端点文件/任务库/会话）必须分开，
    # 否则两边互相覆盖：端点文件决定壳连谁，会话文件决定 TG 登录态，任务库决定列表。
    # 调用方显式给出，本函数不猜。
    if extra_env:
        env.update({k: str(v) for k, v in extra_env.items()})
    log_handle = LOG_FILE.open("a", encoding="utf-8", errors="replace", buffering=1)
    try:
        proc = subprocess.Popen(
            [str(DAEMON_EXE)],
            cwd=str(data_dir),
            env=env,
            stdout=log_handle,
            stderr=subprocess.STDOUT,
            creationflags=DETACHED | NEW_GROUP,
        )
    finally:
        log_handle.close()
    PID_FILE.write_text(str(proc.pid), encoding="ascii")

    # 明确提示用户“启动了什么、归谁管、怎么停、怎么更新”（对应“启动内容要有明确提示”）。
    print(
        f"[dev-services] started orig-daemon pid={proc.pid} (DETACHED, not tied to this console)\n"
        f"  - it self-heals orig-tg: if orig-tg exits, daemon restarts it within ~15s\n"
        f"  - lifecycle log: {LOG_FILE}  (daemon is a windows-subsystem app, no console)\n"
        f"  - to STOP:       python scripts/dev_services.py --stop\n"
        f"  - to UPDATE orig-tg (no daemon restart):  --redeploy-request … build … --redeploy-done\n"
        f"  - to UPDATE daemon itself:                --stop … rebuild … --start\n"
        f"  - to START vite (UI, :5180):              python scripts/dev_services.py --vite"
    )
    return proc


def vite_up() -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{VITE_PORT}/", timeout=2) as resp:
            return resp.status == 200
    except Exception:
        return False


def start_vite() -> int:
    """拉起 vite（DETACHED，幂等）：已在应答就复用；否则启动并等到 HTTP 200。

    归属裁定（用户 2026-10-28）：用户只验收、永不跑 npm 命令，vite 生命周期归本脚本。
    """
    if vite_up():
        print(f"[dev-services] vite already serving on :{VITE_PORT}")
        return 0
    if not (VITE_DIR / "package.json").exists():
        print(f"[dev-services] vite project missing: {VITE_DIR}", file=sys.stderr)
        return 11
    log_handle = VITE_LOG_FILE.open("a", encoding="utf-8", errors="replace", buffering=1)
    try:
        proc = subprocess.Popen(
            ["cmd.exe", "/c", "npm", "run", "dev"],
            cwd=str(VITE_DIR),
            stdout=log_handle,
            stderr=subprocess.STDOUT,
            creationflags=DETACHED | NEW_GROUP,
        )
    finally:
        log_handle.close()
    VITE_PID_FILE.write_text(str(proc.pid), encoding="ascii")
    deadline = time.monotonic() + VITE_TIMEOUT_S
    while time.monotonic() < deadline:
        if vite_up():
            print(
                f"[dev-services] vite serving on http://localhost:{VITE_PORT}/ "
                f"(launcher pid={proc.pid}, DETACHED; log: {VITE_LOG_FILE})"
            )
            return 0
        time.sleep(1.0)
    print(
        f"[dev-services] vite did not become ready within {VITE_TIMEOUT_S:.0f}s; see {VITE_LOG_FILE}",
        file=sys.stderr,
    )
    return 12


def stop_vite() -> None:
    if VITE_PID_FILE.exists():
        pid = VITE_PID_FILE.read_text(encoding="ascii", errors="ignore").strip()
        if pid.isdigit():
            subprocess.run(["taskkill", "/PID", pid, "/T", "/F"], capture_output=True)
            print(f"[dev-services] stopped vite launcher pid {pid} (and its node child)")
        VITE_PID_FILE.unlink(missing_ok=True)
    else:
        print("[dev-services] no vite pid file; was it started via --vite?")


def pid_alive(pid: int) -> bool:
    try:
        out = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}"],
            capture_output=True,
            encoding="gbk",
            errors="replace",
        ).stdout
        return str(pid) in out
    except Exception:
        return False


def stop_daemon() -> None:
    """停 daemon（连 orig-tg 子进程树）；清理重部署信号，避免残留握手卡住。"""
    for f in (REDEPLOY_REQUEST, REDEPLOY_STOPPED, REDEPLOY_BUILT, REDEPLOY_DONE):
        f.unlink(missing_ok=True)
    if PID_FILE.exists():
        pid = PID_FILE.read_text(encoding="ascii", errors="ignore").strip()
        if pid.isdigit():
            subprocess.run(["taskkill", "/PID", pid, "/T", "/F"], capture_output=True)
            print(f"[dev-services] stopped daemon pid {pid} (and its orig-tg child)")
        PID_FILE.unlink(missing_ok=True)
    else:
        print("[dev-services] no pid file; is the daemon running? (it may have been killed directly)")


def wait_healthy(port: int, timeout_s: float) -> dict | None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        cfg = probe(port)
        if cfg is not None:
            return cfg
        time.sleep(0.25)
    return None


def tg_plugin_of(cfg: dict) -> dict | None:
    """从 /api/config 的 plugins[] 按 id 取 TG 插件运行态（与前端 findPlugin 同一真源）。

    BUG-481 追记：config 顶层从来只有 `plugins[]`，旧代码读的顶层 `tg_port/tg_running`
    是不存在的字段 —— 永远 null 的假 WARN 就来自这里。
    """
    plugins = cfg.get("plugins")
    if isinstance(plugins, list):
        for p in plugins:
            if isinstance(p, dict) and p.get("id") == "tg":
                return p
    return None


def emit_status(port: int, cfg: dict | None) -> int:
    if cfg is None:
        print(json.dumps({"ready": False, "port": port}, ensure_ascii=False))
        return 1
    pid = listener_pid(port)
    exe = exe_of(pid) if pid else ""
    owner = classify_owner(exe)
    tg = tg_plugin_of(cfg)
    tg_running = bool(tg.get("running")) if tg else False
    print(
        json.dumps(
            {
                "ready": owner == "dev" and tg_running,
                "owner": owner,
                "holder_pid": pid,
                "holder_exe": exe,
                "port": cfg.get("port"),
                "tg_port": tg.get("port") if tg else None,
                "tg_enabled": tg.get("enabled") if tg else None,
                "tg_running": tg_running,
                "tg_last_error": tg.get("lastError") if tg else None,
                "default_download_dir": cfg.get("default_download_dir"),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    if owner != "dev":
        print(
            f"[dev-services] WARN: port {port} is served by a NON-dev stack "
            f"(owner={owner}, pid={pid}, {exe or 'unknown path'}); "
            "this is NOT your dev engine. Close the release shell app, then --start.",
            file=sys.stderr,
        )
        return 7
    if not tg_running:
        print("[dev-services] WARN: orig-tg not running; check logs/orig-daemon.log", file=sys.stderr)
        return 5
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data-dir", help="override the TG/daemon data dir (ORIG_TG_DATA)")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help="expected daemon port")
    ap.add_argument("--start", action="store_true", help="start the daemon (DETACHED) then exit")
    ap.add_argument("--status", action="store_true", help="probe only, do not start (exit 0 = ready)")
    ap.add_argument("--stop", action="store_true", help="stop the daemon (and its orig-tg child)")
    ap.add_argument(
        "--vite",
        action="store_true",
        help="start vite on :5180 (DETACHED, idempotent; user only does acceptance in browser)",
    )
    ap.add_argument("--vite-stop", action="store_true", help="stop vite started via --vite")
    ap.add_argument(
        "--redeploy-request",
        action="store_true",
        help="request redeploy: daemon stops orig-tg and writes stopped (safe to build)",
    )
    ap.add_argument(
        "--redeploy-done",
        action="store_true",
        help="notify build done: daemon restarts orig-tg and writes done",
    )
    args = ap.parse_args()

    # ---- redeploy 握手（agent 侧：只写文件；daemon 才是消费者）----
    if args.redeploy_request:
        if probe(args.port) is None:
            print("[dev-services] daemon not running; start it first (`--start`)", file=sys.stderr)
            return 9
        # 清掉上一轮残留的 STOPPED/DONE/BUILT，避免误判“已可构建”。
        REDEPLOY_STOPPED.unlink(missing_ok=True)
        REDEPLOY_DONE.unlink(missing_ok=True)
        REDEPLOY_BUILT.unlink(missing_ok=True)
        REDEPLOY_REQUEST.touch()
        deadline = time.monotonic() + REDEPLOY_TIMEOUT_S
        while time.monotonic() < deadline:
            if REDEPLOY_STOPPED.exists():
                REDEPLOY_STOPPED.unlink(missing_ok=True)
                print(json.dumps(
                    {"redeploy": "stopped", "engine": "down", "safe_to_build": True}, ensure_ascii=False
                ))
                return 0
            time.sleep(0.5)
        print("[dev-services] TIMEOUT: daemon did not acknowledge redeploy-request", file=sys.stderr)
        return 9

    if args.redeploy_done:
        if probe(args.port) is None:
            print("[dev-services] daemon not running; start it first (`--start`)", file=sys.stderr)
            return 10
        REDEPLOY_DONE.unlink(missing_ok=True)
        REDEPLOY_BUILT.touch()
        deadline = time.monotonic() + REDEPLOY_TIMEOUT_S
        while time.monotonic() < deadline:
            if REDEPLOY_DONE.exists():
                REDEPLOY_DONE.unlink(missing_ok=True)
                print(json.dumps({"redeploy": "done", "engine": "up"}, ensure_ascii=False))
                return 0
            time.sleep(0.5)
        print("[dev-services] TIMEOUT: daemon did not acknowledge redeploy-built", file=sys.stderr)
        return 10

    if args.stop:
        stop_daemon()
        return 0

    if args.vite_stop:
        stop_vite()
        return 0

    if args.vite:
        return start_vite()

    if args.status:
        return emit_status(args.port, probe(args.port))

    # 默认 / --start：起或复用 daemon（一次性，然后退出——本脚本不常驻）。
    cfg = probe(args.port)
    if cfg is not None:
        # 19786 上已有人在应答：先回答「是谁」（BUG-481）。dev 自身 → 复用；
        # 其他栈 → 拒绝并报告，绝不漂移、绝不代杀。
        pid = listener_pid(args.port)
        exe = exe_of(pid) if pid else ""
        owner = classify_owner(exe)
        if owner == "dev":
            print("[dev-services] reusing healthy dev daemon")
            return emit_status(args.port, cfg)
        print(
            json.dumps(
                {
                    "ready": False,
                    "refused": True,
                    "reason": f"canonical port {args.port} is held by a non-dev stack",
                    "holder": {"pid": pid, "exe": exe, "owner": owner},
                },
                ensure_ascii=False,
                indent=2,
            ),
            file=sys.stderr,
        )
        print(
            f"[dev-services] REFUSED: port {args.port} is held by pid {pid} "
            f"({exe or 'unknown path'}, owner={owner}).\n"
            "  This is usually the release-shell stack auto-started by the OrigHub app;\n"
            "  dev and release stacks are mutually exclusive on the canonical ports.\n"
            "  → close the OrigHub shell app, wait a few seconds, then run --start again;\n"
            "  → or explicitly approve cleanup of the release stack. This script will NOT kill it.",
            file=sys.stderr,
        )
        return 3
    data_dir = resolve_data_dir(args.data_dir)
    print(f"[dev-services] starting orig-daemon (ORIG_TG_DATA={data_dir})")
    proc = start_daemon(data_dir, args.port)
    if proc is None:
        return 2
    cfg = wait_healthy(args.port, HEALTH_TIMEOUT_S)
    if cfg is None:
        print(
            f"[dev-services] daemon did not become healthy within {HEALTH_TIMEOUT_S}s; "
            "see LOG_FILE",
            file=sys.stderr,
        )
        return 4
    # 防漂移自证（BUG-481）：daemon 必须应答在规范端口上；漂移即 kill 自己刚拉起的
    # 子进程（不是第三方进程）并显式报错 —— 漂移状态不可存在。
    if cfg.get("port") != args.port:
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
        print(
            json.dumps(
                {
                    "ready": False,
                    "reason": f"dev daemon drifted to port {cfg.get('port')} instead of {args.port}; killed our own child",
                },
                ensure_ascii=False,
            ),
            file=sys.stderr,
        )
        return 6
    return emit_status(args.port, cfg)


if __name__ == "__main__":
    sys.exit(main())
