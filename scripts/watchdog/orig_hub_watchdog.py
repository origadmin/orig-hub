#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
OrigHub 下载引擎守护进程保活看门狗（无控制台版）。

历史：Windows 计划任务 `OrigHubDaemonWatchdog`（每 1 分钟）调用本脚本。
**必须以 `pythonw.exe` 运行**（而非 `python.exe`），否则仍会弹出黑色控制台窗口。

BUG-663 结构性修复（2026-11-09）：遗留计划任务指向错误目录，每 60s 空转报错，
且可能拉起第二个 daemon/orig-tg，成为第二进程所有者。现在：
- **默认不再保活**：计划任务残留时只记录 WARNING + 给出注销命令，绝不拉起进程；
  常驻进程的 start/stop 只由壳内实现与用户掌握（见 AGENTS.md）。
- 只有显式 `--keepalive` 才走原来的 ensure/launch 分支（opt-in，不再是默认）。
- `--cleanup-task` 是**只读 dry-run**，只打印可直接复制的注销命令；
  加 `--apply` 才真正注销（该命令由用户执行，AI 不代跑）。

设计要点（保留）：
- 不依赖任何第三方库：进程检测用 `tasklist`，日志写入滚动文件。
- 所有输出走文件日志；`pythonw` 下没有控制台，print 会丢失，故不依赖 stdout。
- 启动被保活进程时用 `CREATE_NO_WINDOW`，避免被保活进程也闪控制台窗口。
- 单次运行即退出（配合计划任务每分钟调用）；不做常驻循环，避免与时间触发器打架。
"""

from __future__ import annotations

import argparse
import logging
import os
import subprocess
import sys
from logging.handlers import RotatingFileHandler


# ---------------------------------------------------------------------------
# 配置区：按部署环境修改，或用环境变量覆盖
# ---------------------------------------------------------------------------
APP_NAME = "OrigHub"
BUG663_LEGACY_TASK = "OrigHubDaemonWatchdog"
# 唯一状态点：保活是否允许由这一个开关决定，默认关闭 → 「看门狗擅自拉起第二份」
# 这个错误状态在代码里不可表达。
KEEPALIVE_OPT_IN = False


def _local_app_data() -> str:
    return (
        os.environ.get("LOCALAPPDATA")
        or os.environ.get("APPDATA")
        or os.path.expanduser("~")
    )


def _discover(exe_name: str, env_key: str) -> str:
    """按环境变量 → 常见部署目录的顺序定位 exe；找不到返回空串。"""
    env = os.environ.get(env_key)
    if env and os.path.isfile(env):
        return env
    candidates = [
        os.path.join(_local_app_data(), "OrigHub", exe_name),
        os.path.join(os.path.dirname(sys.executable), exe_name),
        os.path.join(os.getcwd(), exe_name),
    ]
    for c in candidates:
        if os.path.isfile(c):
            return c
    return ""


# 每个被保活进程：
#   image   —— 映像名，用于进程存在性检测
#   exe_env —— 覆盖 exe 路径的环境变量名
#   args    —— 启动参数
#   health  —— 可选健康检查 URL；设了之后若进程在但 URL 不可达会记警告（默认不自动kill）
DAEMONS = [
    {
        "image": "orig-daemon.exe",
        "exe_env": "ORIG_DAEMON_EXE",
        "args": [],
        "health": None,
    },
    {
        "image": "orig-tg.exe",
        "exe_env": "ORIG_TG_EXE",
        "args": [],
        "health": None,
    },
]

LOG_DIR = os.path.join(_local_app_data(), "OrigHub", "logs")
LOG_PATH = os.path.join(LOG_DIR, "watchdog.log")


# ---------------------------------------------------------------------------
# BUG-663：遗留计划任务的只读探测与清理分支
# ---------------------------------------------------------------------------
def cleanup_task_command() -> str:
    """可直接复制执行的注销命令（绝对路径无关，Windows 内置 cmdlet）。"""
    return ("Unregister-ScheduledTask -TaskName " + BUG663_LEGACY_TASK
            + " -Confirm:$false")


def scheduled_task_probe() -> str:
    """只读探测计划任务是否仍注册；任何异常都返回可判读文本，不抛。"""
    if os.name != "nt":
        return "SKIPPED(非 Windows，无计划任务)"
    try:
        out = subprocess.check_output(
            ["schtasks", "/Query", "/TN", BUG663_LEGACY_TASK, "/FO", "LIST"],
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        text = out.decode("utf-8", "ignore").strip()
        return "REGISTERED" if text else "NOT_FOUND"
    except subprocess.CalledProcessError as e:
        body = (e.output or b"").decode("utf-8", "ignore")
        if "ERROR: The system cannot find the file specified" in body or "找不到" in body:
            return "NOT_FOUND"
        return "NOT_FOUND(查询返回 " + str(e.returncode) + ")"
    except Exception as e:  # noqa: BLE001
        return "UNKNOWN(" + type(e).__name__ + ")"


def unregister_legacy_task() -> tuple[bool, str]:
    """真正注销（仅 --apply）。返回 (是否成功, 输出)。"""
    if os.name != "nt":
        return False, "非 Windows，跳过"
    try:
        out = subprocess.check_output(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
             cleanup_task_command()],
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return True, out.decode("utf-8", "ignore").strip() or "已注销"
    except Exception as e:  # noqa: BLE001
        return False, type(e).__name__ + ": " + str(e)


# ---------------------------------------------------------------------------
# 日志：无控制台，写入滚动文件
# ---------------------------------------------------------------------------
def setup_logging() -> logging.Logger:
    os.makedirs(LOG_DIR, exist_ok=True)
    logger = logging.getLogger("orighub_watchdog")
    logger.setLevel(logging.INFO)
    if not logger.handlers:
        fh = RotatingFileHandler(
            LOG_PATH, maxBytes=1_000_000, backupCount=3, encoding="utf-8"
        )
        fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        logger.addHandler(fh)
    return logger


# ---------------------------------------------------------------------------
# 进程检测 / 启动（仅在 --keepalive 显式开启时才会走到）
# ---------------------------------------------------------------------------
def is_running(image: str) -> bool:
    try:
        out = subprocess.check_output(
            ["tasklist", "/FO", "CSV", "/NH"],
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    except Exception:
        return False
    return image.lower() in out.decode("utf-8", "ignore").lower()


def launch(logger: logging.Logger, spec: dict) -> None:
    exe = _discover(spec["image"], spec["exe_env"])
    if not exe:
        logger.error(
            "找不到 %s，跳过启动（请设置环境变量 %s 或放入 %s）",
            spec["image"],
            spec["exe_env"],
            os.path.join(_local_app_data(), "OrigHub"),
        )
        return
    try:
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = subprocess.SW_HIDE
        subprocess.Popen(
            [exe, *spec["args"]],
            creationflags=subprocess.CREATE_NO_WINDOW
            | subprocess.CREATE_NEW_PROCESS_GROUP,
            startupinfo=si,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        logger.info("已启动 %s (%s)", spec["image"], exe)
    except Exception as e:  # noqa: BLE001
        logger.exception("启动 %s 失败: %s", spec["image"], e)


def ensure(logger: logging.Logger, spec: dict) -> None:
    if is_running(spec["image"]):
        logger.debug("%s 已在运行", spec["image"])
        return
    logger.warning("%s 未运行，尝试启动", spec["image"])
    launch(logger, spec)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="OrigHub 看门狗（BUG-663：默认不保活）")
    ap.add_argument("--cleanup-task", action="store_true",
                    help="只读探测遗留计划任务并打印注销命令（dry-run）")
    ap.add_argument("--apply", action="store_true",
                    help="配合 --cleanup-task 才真正注销计划任务（由用户执行）")
    ap.add_argument("--keepalive", action="store_true",
                    help="显式 opt-in 才允许保活启动进程；默认绝不拉起第二份")
    a = ap.parse_args(argv)
    logger = setup_logging()

    if a.cleanup_task:
        state = scheduled_task_probe()
        cmd = cleanup_task_command()
        print(f"BUG-663 DRY-RUN 计划任务={state}")
        print(f"注销命令（请自行执行）：{cmd}")
        logger.info("BUG-663 cleanup probe=%s", state)
        if not a.apply:
            print("未做任何变更；加 --apply 才注销。")
            return 0
        ok, detail = unregister_legacy_task()
        print(f"注销结果：{'OK' if ok else 'FAIL'} {detail}")
        logger.info("BUG-663 unregister ok=%s detail=%s", ok, detail)
        return 0 if ok else 1

    # 遗留计划任务存在 ⇒ 拒绝保活，只给出清理指引。这一条让「每分钟空转 +
    # 拉起第二个 daemon/orig-tg」在默认路径上不可达。
    state = scheduled_task_probe()
    if state.startswith("REGISTERED"):
        logger.warning("BUG-663: 遗留计划任务 %s 仍注册；默认拒绝保活，请先注销：%s",
                       BUG663_LEGACY_TASK, cleanup_task_command())
        print(f"BUG-663: 检测到遗留计划任务 {BUG663_LEGACY_TASK}，已拒绝保活。")
        print(f"注销命令（请自行执行）：{cleanup_task_command()}")
        return 0

    if not KEEPALIVE_OPT_IN and not a.keepalive:
        logger.info("BUG-663: 保活未启用（KEEPALIVE_OPT_IN=False），本次不启动任何进程")
        return 0

    logger.info("watchdog 触发（显式 --keepalive），检查 %d 个守护进程", len(DAEMONS))
    for spec in DAEMONS:
        try:
            ensure(logger, spec)
        except Exception as e:  # noqa: BLE001
            logger.exception("处理 %s 异常: %s", spec["image"], e)
    logger.info("watchdog 完成")
    return 0


if __name__ == "__main__":
    sys.exit(main())
