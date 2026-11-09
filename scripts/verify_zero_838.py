#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-838 验收：真实代码事实断言（符号被 revert 即失败，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(p):
    return io.open(os.path.join(ROOT, p), encoding="utf-8", errors="replace").read()


def main():
    checks = []
    routes = read("download-engine/crates/orig-media/src/routes.rs")
    # ① probe 响应下发真实路径（proxyPath / sourcePath）
    checks.append(("probe 响应含 sourcePath 字段", '"sourcePath": src.display().to_string()' in routes))
    checks.append(("probe 响应含 proxyPath（成品代理）", 'serde_json::Value::String(final_p.display().to_string())' in routes))
    checks.append(("probe 响应含 proxyPath（在途 .part）", 'serde_json::Value::String(part_p.display().to_string())' in routes))
    checks.append(("probe 响应 BUG-838 归因注释", "BUG-838：下发真实文件路径" in routes))
    # ② transcode/active 快照随行下发产物文件路径
    checks.append(("ActiveFfmpegJob 增加 file 字段", "file: Option<String>" in routes))
    checks.append(("注册点写入 final_p/part_p 真实路径", "final_p.display().to_string()" in routes and "part_p.display().to_string()" in routes))
    # ③ 前端类型透传（不编造）
    api = read("tauri-shell/src/api/media.ts")
    checks.append(("media.ts StreamProbeResult 增 proxyPath", "proxyPath: string | null" in api))
    checks.append(("media.ts StreamProbeResult 增 sourcePath", "sourcePath: string | null" in api))
    checks.append(("media.ts 解析只透传引擎下发值", "(data as { proxyPath?: unknown }).proxyPath" in api))

    bad = [n for n, ok in checks if not ok]
    for n, ok in checks:
        print(("PASS - " if ok else "FAIL - ") + n)
    if bad:
        print("RESULT: FAIL")
        return 1
    print("PASS BUG-838: probe/active 响应下发真实代理与源文件路径，前端只透传")
    print("RESULT: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
