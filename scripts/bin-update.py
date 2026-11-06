#!/usr/bin/env python3
"""dev/bin 更新的「处理前提醒 + 同意/取消双通道」执行器（2026-11-06 用户裁定）。

问题（用户原话）：「当前是要么不提供 dev/bin，要么我在处理东西被杀死了。」
根因：sync-sidecars.sh 第 5 处对 bin/orig-tg.exe 直接 cp -f，Windows 不允许覆盖
正在执行的 exe ⇒ 要么 fail 中断构建，要么走 --redeploy-request 停掉用户正在用的 orig-tg。

本脚本把「更新 bin」拆成互不相同的两条路径，**任何路径都不杀进程、不重启服务**：

  prepare     AI 可跑（只读探测 + 落待重命名文件）。产物放同目录 `<exe>.pending`，
              运行中的 exe 一个字节都不动；输出三段式提醒与「同意 / 取消」两条不同命令。
  apply       同意路径：用户退出 bin 任务后执行。旧 exe 改名 `<exe>.retired-<ts>`（可回退），
              pending 改名成正名；占用时拒绝，失败自动回滚。
  watch       同意路径的可选自动化：用户自行启动，检测到目标 PID 退出后自动 apply。
  cancel      取消路径：删 pending + 状态文件，原 exe 与运行态完全不变。
  probe       纯只读占用探查（AI 允许的探查范畴）。
  prune       清理 bin/ 过期副本（每 exe 留 1 份 retired；历史 locked-by/obsolete/.A 全删）。
              默认 dry-run，`--apply` 才删。`apply` 成功后与 `deliver.sh` 都会自带这一步。
  self-test   反向证伪；含「必中反例」证明探测器真的能命中，不是没报错就算干净。

用法：`python scripts/bin-update.py <动作> --target orig-tg.exe`（动作是位置参数，无 `--` 前缀）。

状态文件落系统临时目录（不进工作树，避免 `??` 常挂）；证据落 verify_shots/。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BIN = ROOT / "bin"
DEFAULT_SOURCE = ROOT / "download-engine" / "target" / "release" / "orig-tg.exe"
TARGETS = ("orig-tg.exe", "orig-daemon.exe")
STATE = Path(tempfile.gettempdir()) / (
    "orighub-bin-update-" + hashlib.sha256(str(ROOT).encode("utf-8")).hexdigest()[:8] + ".json"
)
SHOTS = ROOT / "verify_shots"

PENDING_SUFFIX = ".pending"
# 每个 exe 保留几个 `.retired-<ts>` 备份。留 1 个 = 可回退到上一版；
# 之前无上界，一天之内 bin/ 从 65MB 涨到 954MB（46 份退役 exe），
# 「提供 bin」时必带一次清理，否则磁盘被历史副本吃掉。
KEEP_RETIRED = 1
# 历史残留（2026-11-04 手工改名 / 旧 sync 机制），无任何脚本引用，见 sync-sidecars.sh:107 注释。
STALE_MARKERS = (".exe.locked-by-", ".exe.obsolete-")
STALE_SUFFIXES = (".exe.A",)


class Fail(Exception):
    pass


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sha(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _posix_running(path: Path) -> list[dict]:
    """Linux：/proc/<pid>/exe 精确比对。"""
    out: list[dict] = []
    proc = Path("/proc")
    if not proc.is_dir():
        return out
    target = str(path.resolve())
    for p in proc.iterdir():
        if not p.name.isdigit():
            continue
        try:
            if (p / "exe").resolve() == Path(target):
                out.append({"pid": int(p.name), "name": (p / "comm").read_text().strip()})
        except (OSError, RuntimeError):
            continue
    return out


def occupied(path: Path) -> bool:
    """**主判据**：这个 exe 此刻能不能被替换。

    不用 `Get-CimInstance.ExecutablePath` —— 实测 411 个进程里大量该字段为 null，
    用它判占用会静默漏报（假阴性），据此覆盖就会打断用户任务。
    Windows 上正在执行的 exe 映像节被锁，`open(path,'r+b')` 必抛 PermissionError；
    实测 `os.rename` 同样抛 WinError 5。二者都直接对应「能不能换文件」这个真问题。
    打不开一律按占用处理（fail-closed）：宁可多等一次，不可覆盖用户正在用的 bin。
    """
    if not path.is_file():
        return False
    if os.name != "nt":
        return bool(_posix_running(path))
    try:
        with open(path, "r+b"):
            pass
        return False
    except OSError:
        return True


def holder_pids(path: Path) -> list[dict]:
    """**辅助判据**：尽力给出「谁在用它」，只用于提醒文案，不参与占用判定。

    路径经环境变量传入 PowerShell：命令行里不出现 Windows 绝对路径，
    规避 MSYS 对含盘符参数的静默改写。取不到（权限/null）就返回空，不影响主判据。
    """
    if os.name != "nt":
        return _posix_running(path)
    env = os.environ.copy()
    env["ORIG_BIN_PROBE_PATH"] = str(path.resolve())
    cmd = [
        "powershell", "-NoProfile", "-NonInteractive", "-Command",
        "$p=[IO.Path]::GetFullPath($env:ORIG_BIN_PROBE_PATH); "
        "$r=@(Get-Process -ErrorAction SilentlyContinue | Where-Object { "
        "try { $_.Path -and ([IO.Path]::GetFullPath($_.Path) -ieq $p) } catch { $false } } | "
        "Select-Object Id,ProcessName); "
        "if ($r.Count -eq 0) { '' } else { $r | ConvertTo-Json -Compress }",
    ]
    try:
        cp = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=45)
    except (OSError, subprocess.TimeoutExpired):
        return []
    if cp.returncode != 0 or not (cp.stdout or "").strip():
        return []
    try:
        data = json.loads(cp.stdout.strip())
    except ValueError:
        return []
    if isinstance(data, dict):
        data = [data]
    return [{"pid": int(d["Id"]), "name": d.get("ProcessName", "")} for d in data]


def probe() -> dict:
    items = []
    for name in TARGETS:
        t = BIN / name
        p = t.with_suffix(t.suffix + PENDING_SUFFIX)
        items.append({
            "target": str(t),
            "exists": t.is_file(),
            "sha256": sha(t) if t.is_file() else None,
            "occupied": occupied(t) if t.is_file() else False,
            "holders": holder_pids(t) if t.is_file() else [],
            "pending": str(p) if p.is_file() else None,
            "pending_sha256": sha(p) if p.is_file() else None,
        })
    return {"at": now(), "bin": str(BIN),
            "occupied": any(i["occupied"] for i in items), "items": items}


def state_path(target_name: str) -> Path:
    """★ 每个 target 一份状态。

    旧实现用单个全局 STATE：先 `prepare orig-tg.exe` 再 `prepare orig-daemon.exe` 会
    覆盖掉前一份状态，`apply orig-tg.exe` 随即被「state/pending target mismatch」拒绝 ——
    两个宿主无法同时挂起。文件名从 STATE 派生，self-test 把 STATE 指到临时目录时
    也自动落在同一临时目录，不会污染系统临时目录。
    """
    return STATE.with_name(STATE.stem + "-" + target_name.replace(".", "_") + ".json")


def load_state(target_name: str) -> dict:
    p = state_path(target_name)
    if not p.is_file():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_state(st: dict, target_name: str) -> None:
    state_path(target_name).write_text(
        json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")


def prepare(target_name: str, source: Path) -> dict:
    """只读探测 + 落待重命名文件；绝不触碰运行中的 exe。"""
    if target_name not in TARGETS:
        raise Fail(f"unknown target: {target_name}")
    if not source.is_file():
        raise Fail(f"source missing: {source}")
    target = BIN / target_name
    pending = target.with_suffix(target.suffix + PENDING_SUFFIX)
    BIN.mkdir(parents=True, exist_ok=True)
    before = sha(target) if target.is_file() else None
    busy = occupied(target) if target.is_file() else False   # 文件写锁，不靠 CIM（实测恒漏报）
    who = holder_pids(target) if target.is_file() else []
    shutil.copyfile(source, pending)          # 同目录待重命名文件，不覆盖任何运行文件
    st = {
        "at": now(), "target": str(target), "pending": str(pending),
        "source": str(source), "source_sha256": sha(source),
        "target_sha256_before": before, "occupied_at_prepare": busy,
        "holders_at_prepare": who, "state": "STAGED",
    }
    save_state(st, target_name)
    unchanged = (sha(target) == before) if target.is_file() else True
    if not unchanged:
        raise Fail("INVARIANT BROKEN: prepare changed the running exe")
    apply_cmd = f'python scripts/bin-update.py apply --target {target_name}'
    cancel_cmd = f'python scripts/bin-update.py cancel --target {target_name}'
    pid_s = ", ".join(str(x["pid"]) for x in who) if who else "文件写锁已确认占用（PID 未取到，权限限制）"
    watch_cmd = (
        f'python scripts/bin-update.py watch --pid {who[0]["pid"]} --target {target_name}'
        if who else
        'python scripts/bin-update.py watch --pid <PID> --target orig-tg.exe'
        '（PID 见 python scripts/bin-update.py probe）'
    )
    return {
        "state": "STAGED", "occupied": busy, "holders": who,
        "pending": str(pending), "target_unchanged": unchanged,
        "reminder": {
            "因果": (f"检测到你正在使用 {target_name}（{pid_s}）；"
                     "直接覆盖会打断你的 bin 任务，或被 Windows 映像锁拒绝（实测 WinError 5）。") if busy
                    else f"{target_name} 当前无占用，但仍按「待重命名」流程走，替换前由你决定。",
            "处置": f"新产物已放同目录 {pending.name}，运行中的 {target_name} 一个字节未改、进程未被杀、服务未重启。",
            "请求": f"同意 → {apply_cmd}（或 {watch_cmd}）；取消 → {cancel_cmd}。",
        },
        "agree_cmd": apply_cmd, "watch_cmd": watch_cmd, "cancel_cmd": cancel_cmd,
    }


def prune(apply_changes: bool = False, keep: int = KEEP_RETIRED) -> dict:
    """清理 bin/ 的过期副本：每个 exe 只留最近 `keep` 份 `.retired-<ts>`，历史残留全删。

    只碰 **bin/ 第一层的普通文件**，不递归、不碰 `.pending`（待替换产物）、不碰目录
    （`thumb-cache/`、安装包、`download-engine.toml` 都不受影响）。
    默认 dry-run；`apply()` 成功后自动以 apply 模式跑一次，`deliver.sh` 也显式调一次。
    """
    if not BIN.is_dir():
        return {"state": "SKIPPED", "reason": "no bin/"}
    groups: dict[str, list[Path]] = {}
    stale: list[Path] = []
    for p in sorted(BIN.iterdir()):
        if not p.is_file():
            continue
        n = p.name
        if ".retired-" in n:
            groups.setdefault(n.split(".retired-", 1)[0], []).append(p)
        elif (any(m in n for m in STALE_MARKERS)
              or any(n.endswith(s) for s in STALE_SUFFIXES)):
            stale.append(p)
    keep_list: list[Path] = []
    doomed: list[Path] = list(stale)
    for paths in groups.values():
        paths.sort(key=lambda p: p.name.rsplit(".retired-", 1)[1], reverse=True)
        keep_list.extend(paths[:keep])
        doomed.extend(paths[keep:])
    freed = sum(p.stat().st_size for p in doomed)
    report = {
        "state": "PRUNED" if apply_changes else "DRY-RUN",
        "kept_retired": [p.name for p in keep_list],
        "removed": [p.name for p in doomed],
        "removed_count": len(doomed),
        "freed_mb": round(freed / 1048576, 1),
        "skipped": [],
    }
    if apply_changes:
        for p in doomed:
            try:
                p.unlink()
            except OSError as e:                       # 占用中不阻断交付，如实列出
                report["skipped"].append(f"{p.name}: {e}")
        report["removed_count"] -= len(report["skipped"])
    return report


def apply(target_name: str) -> dict:
    st = load_state(target_name)
    target = BIN / target_name
    pending = target.with_suffix(target.suffix + PENDING_SUFFIX)
    if not pending.is_file():
        raise Fail(f"no staged pending file: {pending} —— 先跑 --prepare")
    if st.get("target") and Path(st["target"]).resolve() != target.resolve():
        raise Fail("state/pending target mismatch; refusing to apply")
    if occupied(target):
        who = holder_pids(target)
        pid_s = ", ".join(str(x["pid"]) for x in who) if who else "PID 未取到，但文件写锁已确认占用"
        raise Fail(
            f"TARGET_IN_USE: {target_name} 仍被占用（{pid_s}）。"
            "请完成 bin 任务并退出后重试，或用 watch <pid> 自动等待；本次未改任何文件、未杀进程。"
        )
    before = sha(target) if target.is_file() else None
    retired = None
    if target.is_file():
        retired = target.with_suffix(target.suffix + ".retired-" + time.strftime("%Y%m%d%H%M%S"))
        os.rename(target, retired)            # Windows 允许 rename 运行中的 exe；此处已确认无占用
    try:
        os.rename(pending, target)            # 原子替换：同目录 rename
    except OSError as e:
        if retired and retired.is_file():
            os.rename(retired, target)        # 回滚，绝不留下「没有 exe」的窗口
        raise Fail(f"apply failed, rolled back: {e}")
    st.update({"state": "APPLIED", "applied_at": now(), "retired": str(retired) if retired else None,
               "target_sha256_after": sha(target)})
    save_state(st, target_name)
    pruned = prune(apply_changes=True)        # 替换成功后才清旧账（失败路径不删任何备份）
    return {"state": "APPLIED", "target": str(target), "sha256": sha(target),
            "retired": str(retired) if retired else None,
            "matches_source": sha(target) == st.get("source_sha256"),
            "pruned": pruned,
            "running_processes_killed": 0}


def cancel(target_name: str) -> dict:
    target = BIN / target_name
    pending = target.with_suffix(target.suffix + PENDING_SUFFIX)
    before = sha(target) if target.is_file() else None
    removed = pending.is_file()
    if removed:
        pending.unlink()
    st = load_state(target_name)
    st.update({"state": "CANCELLED", "cancelled_at": now(), "pending_removed": removed})
    save_state(st, target_name)
    after = sha(target) if target.is_file() else None
    result = {"state": "CANCELLED", "pending_removed": removed,
              "target_unchanged": before == after, "running_processes_killed": 0,
              "service_restarted": False}
    if not result["target_unchanged"]:
        raise Fail("INVARIANT BROKEN: cancel changed the running exe")
    return result


def watch(pid: int, target_name: str, timeout_s: float, interval_s: float) -> dict:
    """用户自行启动：等目标 PID 退出后自动 apply；期间不 kill、不重启。"""
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if not pid_alive(pid):
            # 双重确认：目标 exe 本身也不再被写锁占用，才允许替换。
            if occupied(BIN / target_name):
                raise Fail("WATCH_OCCUPIED: PID 已退出但目标 exe 仍被写锁占用；拒绝替换，请人工确认")
            return apply(target_name)
        time.sleep(interval_s)
    raise Fail(f"WATCH_TIMEOUT: PID {pid} still alive after {timeout_s}s; nothing changed")


def pid_alive(pid: int) -> bool:
    if os.name == "nt":
        cp = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command",
             f"@(Get-Process -Id {pid} -ErrorAction SilentlyContinue).Count"],
            capture_output=True, text=True, timeout=20)
        return (cp.stdout or "0").strip() not in ("", "0")
    return Path(f"/proc/{pid}").is_dir()


def self_test() -> int:
    """反向证伪：每条反例必须因自己的判据失败；含必中反例证明探测器有牙齿。"""
    results: list[dict] = []

    def rec(name: str, ok: bool, detail: str) -> None:
        results.append({"case": name, "PASS": bool(ok), "detail": detail})

    # T0 必中反例：当前自身 python.exe 正在运行 ⇒ 写锁探测必须判为占用。
    # T0b 反向变异：普通可写文件不得恒红。两条一起证明「探测器有牙齿且不乱咬」。
    plain = Path(tempfile.gettempdir()) / f"orighub-probe-plain-{os.getpid()}.txt"
    plain.write_text("plain", encoding="utf-8")
    try:
        hit = occupied(Path(sys.executable))
        rec("T0-probe-can-hit", hit is True,
            f"self_pid={os.getpid()} self_exe_write_locked={hit}")
        rec("T0b-probe-not-always-red", occupied(plain) is False,
            f"plain_file_occupied={occupied(plain)}")
    finally:
        plain.unlink(missing_ok=True)

    # 临时沙箱：完全不碰真实 bin/
    tmp = Path(tempfile.mkdtemp(prefix="orighub-bin-selftest-"))
    global BIN, STATE
    real_bin, real_state = BIN, STATE
    BIN, STATE = tmp / "bin", tmp / "state.json"
    BIN.mkdir(parents=True, exist_ok=True)
    try:
        target = BIN / "orig-tg.exe"
        old_bytes, new_bytes = b"OLD-BINARY-v1", b"NEW-BINARY-v2-WITH-MORE-BYTES"
        target.write_bytes(old_bytes)
        source = tmp / "orig-tg.exe"
        source.write_bytes(new_bytes)

        # T1 prepare 绝不改运行文件，且 pending 落同目录
        r1 = prepare("orig-tg.exe", source)
        rec("T1-prepare-does-not-touch-running-exe",
            r1["target_unchanged"] and target.read_bytes() == old_bytes
            and Path(r1["pending"]).parent == BIN,
            f"target={target.read_bytes()!r} pending={Path(r1['pending']).name}")
        rec("T1b-prepare-returns-both-paths",
            " cancel --target" in r1["cancel_cmd"] and " apply --target" in r1["agree_cmd"]
            and r1["cancel_cmd"] != r1["agree_cmd"],
            f"agree={r1['agree_cmd']} cancel={r1['cancel_cmd']}")

        # T2 取消路径：pending 消失、原 exe 不变、无重启
        r2 = cancel("orig-tg.exe")
        rec("T2-cancel-differs-from-agree",
            r2["pending_removed"] and r2["target_unchanged"] and target.read_bytes() == old_bytes
            and not Path(r1["pending"]).exists() and not r2["service_restarted"],
            f"pending_exists_after={Path(r1['pending']).exists()}")

        # T3 同意路径：原子替换且字节等于源，旧 exe 留 retired 可回退
        r3 = prepare("orig-tg.exe", source)
        r4 = apply("orig-tg.exe")
        retired = Path(r4["retired"]) if r4["retired"] else None
        rec("T3-apply-swaps-bytes",
            target.read_bytes() == new_bytes and r4["matches_source"]
            and retired is not None and retired.read_bytes() == old_bytes,
            f"after={target.read_bytes()!r} retired={retired.name if retired else None}")
        rec("T3b-apply-does-not-kill", r4["running_processes_killed"] == 0, "killed=0")

        # T4 无 pending 直接 apply 必须失败（禁止凭空替换）
        (BIN / "orig-tg.exe.pending").unlink(missing_ok=True)
        try:
            apply("orig-tg.exe")
            rec("T4-apply-without-pending-fails", False, "apply unexpectedly succeeded")
        except Fail as e:
            rec("T4-apply-without-pending-fails", "no staged pending" in str(e), str(e))

        # T8 过期副本清理：每个 exe 只留最近 keep 份 retired，历史标记文件全删，
        # dry-run 一个字节都不动。造 3 份 retired + 旧残留，验的是「真的删」而不是「没报错」。
        # 先清掉 T3 留下的 retired，否则「最近一份」会被它占住（时间戳是真实当下）。
        for p in list(BIN.iterdir()):
            if ".retired-" in p.name:
                p.unlink()
        for i, ts in enumerate(("20260101000000", "20260102000000", "20260103000000")):
            (BIN / f"orig-tg.exe.retired-{ts}").write_bytes(b"x" * (10 + i))
        (BIN / "orig-tg.exe.locked-by-4242").write_bytes(b"y")
        (BIN / "orig-tg.exe.A").write_bytes(b"z")
        before_names = {p.name for p in BIN.iterdir()}
        dry = prune(apply_changes=False)
        rec("T8a-prune-dry-run-touches-nothing",
            dry["removed_count"] == 4 and {p.name for p in BIN.iterdir()} == before_names,
            f"listed={dry['removed_count']} (expect 4: 2 old retired + locked-by + .A) "
            f"untouched={ {p.name for p in BIN.iterdir()} == before_names }")
        wet = prune(apply_changes=True)
        left = sorted(p.name for p in BIN.iterdir() if ".retired-" in p.name)
        rec("T8b-prune-keeps-newest-only",
            len(left) == 1 and left[0] == "orig-tg.exe.retired-20260103000000"
            and not (BIN / "orig-tg.exe.locked-by-4242").exists()
            and not (BIN / "orig-tg.exe.A").exists(),
            f"left={left} removed={wet['removed_count']} freed={wet['freed_mb']}MB")
        # 反向变异：keep 参数若被忽略成「恒删」或「恒不删」，下面两条必有一败。
        n_before = len([p for p in BIN.iterdir() if ".retired-" in p.name])
        noop = prune(apply_changes=True, keep=99)
        n_after = len([p for p in BIN.iterdir() if ".retired-" in p.name])
        rec("T8c-prune-keep-param-is-live", noop["removed_count"] == 0 and n_after == n_before,
            f"keep=99 removed={noop['removed_count']} retired {n_before}->{n_after}")

        # T5 占用时 apply 必须拒绝且不改文件（模拟 holders 命中）
        prepare("orig-tg.exe", source)
        before = target.read_bytes()
        orig_occupied = globals()["occupied"]
        globals()["occupied"] = lambda p: True if p == target else orig_occupied(p)
        try:
            try:
                apply("orig-tg.exe")
                rec("T5-occupied-apply-refused", False, "apply unexpectedly succeeded while occupied")
            except Fail as e:
                rec("T5-occupied-apply-refused",
                    "TARGET_IN_USE" in str(e) and target.read_bytes() == before,
                    str(e)[:160])
        finally:
            globals()["occupied"] = orig_occupied

        # T6 apply 第二步失败必须回滚（不能留下「没有 exe」的窗口）
        prepare("orig-tg.exe", source)
        real_rename = os.rename
        calls = {"n": 0}

        def flaky_rename(a, b):
            calls["n"] += 1
            if calls["n"] == 2:
                raise OSError("simulated rename failure")
            return real_rename(a, b)

        os.rename = flaky_rename
        try:
            try:
                apply("orig-tg.exe")
                rec("T6-apply-rollback", False, "apply unexpectedly succeeded")
            except Fail as e:
                rec("T6-apply-rollback", "rolled back" in str(e) and target.is_file(),
                    f"target_exists={target.is_file()} err={str(e)[:100]}")
        finally:
            os.rename = real_rename

        # T7 ★ 两个宿主（orig-tg / orig-daemon）连续 prepare 时状态不得互相覆盖。
        # sync-sidecars.sh 现在会为两个 exe 各落一份 `.pending`，旧的单全局 STATE
        # 会让 `apply orig-tg.exe` 被 state/pending target mismatch 拒绝。
        other = BIN / "orig-daemon.exe"
        other.write_bytes(old_bytes)
        source2 = tmp / "orig-daemon.exe"
        source2.write_bytes(new_bytes)
        prepare("orig-tg.exe", source)
        prepare("orig-daemon.exe", source2)
        s1 = load_state("orig-tg.exe").get("target", "")
        s2 = load_state("orig-daemon.exe").get("target", "")
        rec("T7-two-targets-state-isolated",
            s1.endswith("orig-tg.exe") and s2.endswith("orig-daemon.exe"),
            f"tg={Path(s1).name} daemon={Path(s2).name}")
        # 反向变异：装回「单全局 STATE」旧实现，隔离断言必须失败。
        real_state_path = globals()["state_path"]
        globals()["state_path"] = lambda _t: STATE
        try:
            save_state({"target": "MUTATION-SENTINEL"}, "orig-tg.exe")
            leaked = load_state("orig-daemon.exe").get("target", "")
            # 「装回旧实现」后 T7 的隔离判据必然失败：sentinel 会泄漏到另一个 target。
            # 断言这一失败确实发生，才证明 T7 不是恒绿。
            rec("T7b-mutation-single-global-state-is-caught",
                leaked == "MUTATION-SENTINEL", f"leaked={leaked!r}")
        finally:
            globals()["state_path"] = real_state_path
    finally:
        BIN, STATE = real_bin, real_state
        shutil.rmtree(tmp, ignore_errors=True)

    passed = sum(1 for r in results if r["PASS"])
    payload = {"at": now(), "script": "scripts/bin-update.py", "passed": passed,
               "total": len(results), "cases": results}
    SHOTS.mkdir(parents=True, exist_ok=True)
    (SHOTS / "bin_update_selftest.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    for r in results:
        print(f"  {r['case']}: {'PASS' if r['PASS'] else 'FAIL'} | {r['detail']}")
    print(f"SELFTEST {passed}/{len(results)} evidence=verify_shots/bin_update_selftest.json")
    return 0 if passed == len(results) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="dev/bin update: remind first, agree/cancel diverge")
    ap.add_argument("action", choices=("probe", "prepare", "apply", "cancel", "watch",
                                       "prune", "self-test"))
    ap.add_argument("--target", default="orig-tg.exe", choices=TARGETS)
    ap.add_argument("--source", default=str(DEFAULT_SOURCE))
    ap.add_argument("--pid", type=int)
    ap.add_argument("--timeout", type=float, default=1800.0)
    ap.add_argument("--interval", type=float, default=2.0)
    ap.add_argument("--apply", action="store_true",
                    help="prune：真删（默认 dry-run，只列清单）")
    ap.add_argument("--keep", type=int, default=KEEP_RETIRED,
                    help=f"prune：每个 exe 保留几份 .retired 备份（默认 {KEEP_RETIRED}）")
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()
    try:
        if a.action == "probe":
            out = probe()
        elif a.action == "prepare":
            out = prepare(a.target, Path(a.source))
        elif a.action == "apply":
            out = apply(a.target)
        elif a.action == "cancel":
            out = cancel(a.target)
        elif a.action == "watch":
            if a.pid is None:
                raise Fail("--watch requires --pid <占用中的进程号>")
            out = watch(a.pid, a.target, a.timeout, a.interval)
        elif a.action == "prune":
            out = prune(apply_changes=a.apply, keep=a.keep)
        else:
            return self_test()
    except Fail as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False))
        return 1
    if not a.quiet:
        print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
