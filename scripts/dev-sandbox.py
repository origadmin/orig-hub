#!/usr/bin/env python3
"""多对话并行修 BUG 的隔离层（2026-11-06 用户裁定：「最好代码可以多个 BUG 并发同时并行修复」）。

本机是**单库**：一个 main 工作树 + 全局 TG 数据根 + 固定端口 19786/19787 + 固定
TEMP 握手文件名。多对话同时改就会互相踩。已有但没串起来的通道：

  - `git worktree`            本机已有 2 个实例，机制可用 ⇒ 隔离**代码**
  - `ORIG_TG_DATA`            orig-daemon/src/state.rs:1283 ⇒ 隔离**数据根**（有单测）
  - `ORIG_DAEMON_PORT`        orig-daemon/src/config.rs:376 ⇒ 隔离**端口**
  - `ORIG_TG_OFFLINE=1`       orig-tg/src/main.rs ⇒ 不连 Telegram，避免同一会话双连接互踢
  - `ORIG_HUB_INSTANCE`       本次补入 dev_services.py ⇒ 隔离 PID / 重部署握手 / vite PID 文件

默认档（效率优先）：sandbox 只做「编辑 + cargo check/test」，不跑 daemon/vite/GUI，
共享主仓 `CARGO_TARGET_DIR`（cargo 自带文件锁，串行但不坏数据、不重复编译）。
需要跑完整栈时按 env 里的端口启动；tg 端口一律从 `/api/config` 的 `tg_port` 解析，不硬编码。

主栈（用户正在用的 dev/bin）**永不被本脚本创建/删除/重启**；GUI 验收统一回主栈。
worktree 落在系统临时目录，仓内零新增文件（不会常挂 `??`）。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parent.parent
ROOT = Path(os.environ.get("ORIG_HUB_SANDBOX_ROOT", str(DEFAULT_ROOT))).resolve()
BASE = Path(tempfile.gettempdir()) / "orig-hub-sandbox"
WT = BASE / "wt"
REGISTRY = BASE / "registry.json"
LOCK = BASE / "registry.lock"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")
PORT_BASE = 32000          # 避开 19786/19787(release) 与 29786/29787/5180(dev)
PORT_STRIDE = 4
MAX_SLOTS = 200


class Fail(Exception):
    pass


# ---------------------------------------------------------------- registry (原子读写)

class Lock:
    def __enter__(self):
        BASE.mkdir(parents=True, exist_ok=True)
        for _ in range(40):
            try:
                self.fd = os.open(str(LOCK), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                return self
            except FileExistsError:
                time.sleep(0.05)
        raise Fail(f"registry locked too long: {LOCK}")

    def __exit__(self, *a):
        try:
            os.close(self.fd)
        finally:
            try:
                LOCK.unlink()
            except OSError:
                pass


def load() -> dict:
    if not REGISTRY.is_file():
        return {"instances": {}}
    try:
        return json.loads(REGISTRY.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise Fail(f"registry unreadable: {e}") from e


def save(reg: dict) -> None:
    BASE.mkdir(parents=True, exist_ok=True)
    tmp = REGISTRY.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(reg, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, REGISTRY)


def git(*args: str) -> str:
    cp = subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True)
    if cp.returncode != 0:
        raise Fail(f"git {' '.join(args)} failed: {(cp.stderr or cp.stdout).strip()[:300]}")
    return cp.stdout.strip()


def norm(p) -> str:
    """git porcelain 输出正斜杠、Path 输出反斜杠；比较前统一 resolve，否则恒假阴性。"""
    return str(Path(p).resolve())


def worktrees() -> dict[str, str]:
    """`git worktree list --porcelain` → {归一化绝对路径: HEAD}。"""
    out = git("worktree", "list", "--porcelain")
    res: dict[str, str] = {}
    cur = None
    for line in out.splitlines():
        if line.startswith("worktree "):
            cur = norm(line[len("worktree "):].strip())
            res[cur] = ""
        elif line.startswith("HEAD ") and cur:
            res[cur] = line[5:].strip()
    return res


def port_free(p: int) -> bool:
    s = socket.socket()
    try:
        s.bind(("127.0.0.1", p))
        return True
    except OSError:
        return False
    finally:
        s.close()


def choose_slot(reg: dict) -> int:
    used = {v["slot"] for v in reg["instances"].values()}
    for slot in range(MAX_SLOTS):
        if slot in used:
            continue
        ports = [PORT_BASE + slot * PORT_STRIDE + i for i in range(PORT_STRIDE)]
        if all(port_free(p) for p in ports):
            return slot
    raise Fail("no free port slot (all 200 slots busy or excluded by Windows)")


def env_text(iid: str, slot: int, wtdir: Path) -> str:
    data = BASE / "data" / iid
    daemon_port = PORT_BASE + slot * PORT_STRIDE
    vite_port = daemon_port + 2
    # BUG-1163：沙箱必须隔离 **TG 端口**，不能只隔离 daemon。
    # 不设 ORIG_TG_PORT 时沙箱 daemon 会把 orig-tg 子进程绑到默认 19787 ——
    # 那是**主栈**的 TG 端口；主栈重建后 daemon 起不来 TG 子进程，媒体库误报
    # 「来源服务未连接（TG）」。slot 内 +1 专用 TG，+3 留作顺延余量。
    tg_port = daemon_port + 1
    return "\n".join([
        f"# orig-hub sandbox instance: {iid} (generated, do not edit in repo)",
        f"ORIG_HUB_INSTANCE={iid}",
        f"ORIG_TG_DATA={data.as_posix()}",
        f"ORIG_DAEMON_PORT={daemon_port}",
        f"ORIG_TG_PORT={tg_port}",
        f"ORIG_VITE_PORT={vite_port}",
        "ORIG_TG_OFFLINE=1",
        f"CARGO_TARGET_DIR={(DEFAULT_ROOT / 'download-engine' / 'target').as_posix()}",
        f"ORIG_HUB_SANDBOX_ENV={(BASE / (iid + '.env')).as_posix()}",
        f"# worktree={wtdir.as_posix()}",
        "# tg 端口在沙箱段内固定（非主栈 19787）：前端仍从 GET /api/config 的 tg_port 解析（AGENTS.md 铁律）",
        "",
    ])


# ---------------------------------------------------------------- actions

def create(iid: str) -> dict:
    if not ID_RE.match(iid):
        raise Fail(f"invalid instance id {iid!r} (expect ^[a-z0-9][a-z0-9-]{{1,40}}$)")
    with Lock():
        reg = load()
        if iid in reg["instances"]:
            raise Fail(f"instance {iid} already exists; use --list / --drop")
        wtdir = WT / iid
        WT.mkdir(parents=True, exist_ok=True)
        if wtdir.exists():
            raise Fail(f"stale worktree dir {wtdir}; inspect and remove manually")
        branch = f"bug/{iid}"
        git("worktree", "add", "-b", branch, str(wtdir), "HEAD")
        try:
            slot = choose_slot(reg)
            envfile = BASE / (iid + ".env")
            envfile.write_text(env_text(iid, slot, wtdir), encoding="utf-8")
            (BASE / "data" / iid).mkdir(parents=True, exist_ok=True)
            reg["instances"][iid] = {
                "worktree": str(wtdir), "branch": branch, "slot": slot,
                "env": str(envfile), "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
            }
            save(reg)
        except Exception:
            git("worktree", "remove", "--force", str(wtdir))
            raise
    ps = f'$env:ORIG_HUB_INSTANCE="{iid}"; Get-Content "{envfile}" | ForEach-Object {{ if ($_ -match "^([A-Z_]+)=(.*)$") {{ [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], "Process") }} }}'
    return {
        "created": iid, "worktree": str(wtdir), "branch": branch,
        "env": str(envfile), "ports": {"daemon": PORT_BASE + slot * PORT_STRIDE,
                                       "tg": PORT_BASE + slot * PORT_STRIDE + 1,
                                       "vite": PORT_BASE + slot * PORT_STRIDE + 2},
        "main_stack_untouched": True,
        "copy_paste_ps": ps,
        "copy_paste_bash": f'set -a; . "{envfile.as_posix()}"; set +a; cd "{wtdir.as_posix()}"',
        "verify_cmd": "cargo check --manifest-path download-engine/Cargo.toml -p orig-media",
    }


def drop(iid: str, purge: bool = False) -> dict:
    with Lock():
        reg = load()
        if iid not in reg["instances"]:
            raise Fail(f"unknown instance {iid}")
        info = reg["instances"][iid]
        wtdir = Path(info["worktree"])
        if wtdir.is_dir():
            dirty = subprocess.run(["git", "-C", str(wtdir), "status", "--porcelain"],
                                   capture_output=True, text=True).stdout.strip()
            if dirty:
                raise Fail(
                    f"WORKTREE_DIRTY: {wtdir} has uncommitted changes ({len(dirty.splitlines())} paths). "
                    "Commit or merge them first — dropping would lose work."
                )
            git("worktree", "remove", str(wtdir))
        Path(info["env"]).unlink(missing_ok=True)
        data = BASE / "data" / iid
        if purge and data.is_dir():
            shutil.rmtree(data, ignore_errors=True)
        del reg["instances"][iid]
        save(reg)
    return {"dropped": iid, "data_purged": purge, "main_stack_untouched": True}


def check() -> dict:
    reg = load()
    wt = worktrees()
    errs: list[str] = []
    slots: dict[int, str] = {}
    for iid, info in reg["instances"].items():
        w = norm(info["worktree"])
        if w not in wt:
            errs.append(f"{iid}: worktree missing in git worktree list ({w})")
        if not Path(info["env"]).is_file():
            errs.append(f"{iid}: env file missing ({info['env']})")
        s = info["slot"]
        if s in slots:
            errs.append(f"port slot {s} shared by {slots[s]} and {iid}")
        slots[s] = iid
    for w in wt:
        if norm(w).startswith(norm(WT) + os.sep):
            if not any(norm(i["worktree"]) == w for i in reg["instances"].values()):
                errs.append(f"orphan sandbox worktree not in registry: {w}")
    if norm(ROOT) in [norm(i["worktree"]) for i in reg["instances"].values()]:
        errs.append("main worktree must never be registered as a sandbox")
    return {"instances": len(reg["instances"]), "worktrees": len(wt), "errors": errs,
            "OK": not errs}


def list_instances() -> dict:
    reg = load()
    wt = worktrees()
    return {"instances": [
        {"id": k, **v, "present_in_git": norm(v["worktree"]) in wt,
         "dirty": bool(subprocess.run(["git", "-C", v["worktree"], "status", "--porcelain"],
                                      capture_output=True, text=True).stdout.strip())
         if Path(v["worktree"]).is_dir() else None}
        for k, v in reg["instances"].items()]}


# ---------------------------------------------------------------- 反向证伪

def self_test() -> int:
    results: list[dict] = []

    def rec(name: str, ok: bool, detail: str) -> None:
        results.append({"case": name, "PASS": bool(ok), "detail": detail})

    global ROOT, BASE, WT, REGISTRY, LOCK
    saved = (ROOT, BASE, WT, REGISTRY, LOCK)
    tmp = Path(tempfile.mkdtemp(prefix="orighub-sandbox-selftest-"))
    repo, sandbox = tmp / "repo", tmp / "sandbox"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.email", "t@t"], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.name", "t"], check=True)
    (repo / "a.txt").write_text("base\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(repo), "add", "a.txt"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
    ROOT, BASE, WT = repo.resolve(), sandbox, sandbox / "wt"
    REGISTRY, LOCK = sandbox / "registry.json", sandbox / "registry.lock"
    try:
        # S1 真建 worktree + env + registry
        r1 = create("bug-alpha")
        w1 = Path(r1["worktree"])
        rec("S1-create-real-worktree", w1.is_dir() and (w1 / "a.txt").is_file()
            and Path(r1["env"]).is_file(), f"worktree={w1.name} env_exists={Path(r1['env']).is_file()}")
        env1 = Path(r1["env"]).read_text(encoding="utf-8")
        rec("S1b-env-isolates-data-and-port",
            "ORIG_TG_DATA=" in env1
            and "ORIG_DAEMON_PORT=" in env1
            and "ORIG_TG_PORT=" in env1  # BUG-1163：TG 端口也必须隔离，否则撞主栈 19787
            and "ORIG_TG_OFFLINE=1" in env1,
            "data/daemon-port/tg-port/offline all present")
        rec("S1c-main-worktree-not-registered", check()["OK"], "check clean after create")

        # S2 第二个实例必须拿到不同端口段（并发隔离的核心）
        r2 = create("bug-beta")
        env2 = Path(r2["env"]).read_text(encoding="utf-8")
        tg1 = r1["ports"]["tg"]
        tg2 = r2["ports"]["tg"]
        rec("S2-parallel-slots-disjoint",
            r2["ports"]["daemon"] != r1["ports"]["daemon"]
            and tg2 != tg1
            and f"ORIG_TG_PORT={tg1}" in env1
            and f"ORIG_TG_PORT={tg2}" in env2
            and tg1 != 19787 and tg2 != 19787  # BUG-1163：任何沙箱都不得占主栈 TG 端口
            and check()["OK"],
            f"alpha daemon={r1['ports']['daemon']} tg={tg1} beta daemon={r2['ports']['daemon']} tg={tg2}")

        # S3 编辑互不干扰：alpha 的改动不出现在 beta
        (w1 / "only-alpha.txt").write_text("alpha\n", encoding="utf-8")
        w2 = Path(r2["worktree"])
        rec("S3-edits-isolated", not (w2 / "only-alpha.txt").exists(),
            f"beta_has_alpha_file={(w2 / 'only-alpha.txt').exists()}")

        # S4 脏 worktree 禁止 drop（防丢代码）
        try:
            drop("bug-alpha")
            rec("S4-dirty-drop-refused", False, "drop unexpectedly succeeded on dirty worktree")
        except Fail as e:
            rec("S4-dirty-drop-refused", "WORKTREE_DIRTY" in str(e) and w1.is_dir(), str(e)[:140])

        # S5 干净实例可 drop，且 registry / git 双向一致
        d = drop("bug-beta")
        rec("S5-drop-clean-and-consistent",
            d["dropped"] == "bug-beta" and not w2.exists() and check()["OK"],
            f"beta_removed={not w2.exists()}")

        # S6 不存在的实例不得静默成功
        try:
            drop("ghost")
            rec("S6-unknown-drop-fails", False, "unknown drop unexpectedly succeeded")
        except Fail as e:
            rec("S6-unknown-drop-fails", "unknown instance" in str(e), str(e))

        # S7 重复 create 必须失败（避免两个对话抢同一 id）
        try:
            create("bug-alpha")
            rec("S7-duplicate-create-fails", False, "duplicate create unexpectedly succeeded")
        except Fail as e:
            rec("S7-duplicate-create-fails", "already exists" in str(e), str(e))
    finally:
        ROOT, BASE, WT, REGISTRY, LOCK = saved
        shutil.rmtree(tmp, ignore_errors=True)

    passed = sum(1 for r in results if r["PASS"])
    shots = DEFAULT_ROOT / "verify_shots"
    shots.mkdir(parents=True, exist_ok=True)
    (shots / "dev_sandbox_selftest.json").write_text(
        json.dumps({"passed": passed, "total": len(results), "cases": results},
                   ensure_ascii=False, indent=2), encoding="utf-8")
    for r in results:
        print(f"  {r['case']}: {'PASS' if r['PASS'] else 'FAIL'} | {r['detail']}")
    print(f"SELFTEST {passed}/{len(results)} evidence=verify_shots/dev_sandbox_selftest.json")
    return 0 if passed == len(results) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="parallel BUG fixing via git worktree + env isolation")
    ap.add_argument("action", choices=("create", "list", "drop", "check", "self-test"))
    ap.add_argument("id", nargs="?")
    ap.add_argument("--purge", action="store_true", help="drop 时连实例数据目录一并删除")
    a = ap.parse_args()
    try:
        if a.action == "create":
            if not a.id:
                raise Fail("create requires <id>")
            out = create(a.id)
        elif a.action == "drop":
            if not a.id:
                raise Fail("drop requires <id>")
            out = drop(a.id, a.purge)
        elif a.action == "list":
            out = list_instances()
        elif a.action == "check":
            out = check()
            if not out["OK"]:
                raise Fail("CHECK_FAILED: " + "; ".join(out["errors"]))
        else:
            return self_test()
    except Fail as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False))
        return 1
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
