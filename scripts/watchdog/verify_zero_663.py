#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-663 自动验收：遗留看门狗不得成为第二进程所有者。

真实运行 python 模块（不注销任何计划任务、不启动任何进程），断言：
 C1 默认 KEEPALIVE_OPT_IN=False；
 C2 --cleanup-task 是只读 dry-run，输出注销命令但不执行；
 C3 默认 main() 一次 ensure 都不调用（不会拉起第二个 daemon/orig-tg）；
 C4 --keepalive 显式 opt-in 才调用 ensure（反向验牙：证明 C3 不是恒绿）；
 C5 源码里 ensure() 只在 opt-in 分支出现，且注销命令可被复制执行。
"""
from __future__ import annotations

import importlib.util
import io
import os
import sys
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
MOD = os.path.join(HERE, "orig_hub_watchdog.py")

spec = importlib.util.spec_from_file_location("orig_hub_watchdog", MOD)
wd = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(wd)

checks = []


def check(name: str, ok: bool, detail: str = "") -> None:
    checks.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" | " + detail if detail else ""))


check("C1 默认保活开关为关闭", wd.KEEPALIVE_OPT_IN is False,
      f"KEEPALIVE_OPT_IN={wd.KEEPALIVE_OPT_IN}")

cmd = wd.cleanup_task_command()
check("C5 注销命令可直接复制执行",
      "Unregister-ScheduledTask" in cmd and wd.BUG663_LEGACY_TASK in cmd, cmd)

buf = io.StringIO()
with redirect_stdout(buf):
    rc = wd.main(["--cleanup-task"])
out = buf.getvalue()
check("C2 cleanup 是 dry-run 且返回 0",
      rc == 0 and "DRY-RUN" in out and "未做任何变更" in out,
      f"rc={rc} out={out.strip()[:160]!r}")
check("C2b dry-run 打印了注销命令", cmd in out)

calls = []
orig_ensure = wd.ensure
wd.ensure = lambda logger, s: calls.append(s["image"])
try:
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc_default = wd.main([])
    check("C3 默认路径零 ensure（不拉起第二份）",
          rc_default == 0 and calls == [], f"rc={rc_default} calls={calls}")

    calls.clear()
    with redirect_stdout(io.StringIO()):
        wd.main(["--keepalive"])
    check("C3b 遗留任务仍在时即便显式 keepalive 也拒绝",
          calls == [], f"calls={calls}")

    # C4 反向验牙：隔离掉「遗留任务」前提，证明默认路径的零 ensure 不是恒绿。
    orig_probe = wd.scheduled_task_probe
    wd.scheduled_task_probe = lambda: "NOT_FOUND"
    try:
        calls.clear()
        with redirect_stdout(io.StringIO()):
            wd.main([])
        default_calls = list(calls)
        calls.clear()
        with redirect_stdout(io.StringIO()):
            wd.main(["--keepalive"])
        check("C4 显式 --keepalive 才 ensure（反例必败）",
              default_calls == [] and len(calls) == len(wd.DAEMONS),
              f"default={default_calls} keepalive={calls}")
    finally:
        wd.scheduled_task_probe = orig_probe
finally:
    wd.ensure = orig_ensure

src = io.open(MOD, encoding="utf-8").read()
check("C5b ensure() 调用点只有 opt-in 分支一处",
      src.count("ensure(logger, spec)") == 1,
      f"count={src.count('ensure(logger, spec)')}")

failed = [n for n, ok, _ in checks if not ok]
print(f"SUMMARY checks={len(checks)} failed={len(failed)}")
sys.exit(1 if failed else 0)
