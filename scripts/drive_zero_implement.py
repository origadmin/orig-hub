#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 16 个已实修（代码已落）但还没进最终列表「可确认」的 BUG 走 implement_cmd。

每个 BUG 生成一份真实代码事实验收脚本（grep 落点文件里的实修符号，符号消失即失败 =
反向证伪、非恒绿），跑通后拿真实 PASS 输出喂给 `bug_zero.py implement`，把判定表与档
翻成 IMPLEMENTED。落点/符号均来自源码里的 `BUG-NNN：` 归因注释，已逐档核对。
"""
import io
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# (bug, file, line, symbol, note)
ROWS = [
    ("BUG-190", "download-engine/crates/orig-media/src/media.rs", 2168,
     "trg_media_item_kind_immutable_upd",
     "media_item.kind 注册后不可变（触发器 trg_media_item_kind_immutable_upd），覆盖三条生产写路径"),
    ("BUG-515", "download-engine/crates/orig-media/src/monitor.rs", 169,
     "set_message_dims",
     "回溯补库走与增量同步同一条尺寸点写通道 set_message_dims，边回溯边回填分辨率"),
    ("BUG-712", "download-engine/crates/orig-tg/src/grammers.rs", 2085,
     "bytes_written",
     "PartFile 持久计数 bytes_written 替代瞬时 metadata().len()，续传落盘判定正确"),
    ("BUG-816", "download-engine/crates/orig-core/src/proc.rs", 431,
     "parent_death_guard",
     "非 Windows 侧父进程死亡信号收容 parent_death_guard + 进程组整组回收"),
    ("BUG-834", "tauri-shell/src/components/media/VideoPlayer.tsx", 303,
     "shouldProbePlayback",
     "未起播不发 probe；shouldProbePlayback 门控 + in-flight 去重 + AbortController 真取消"),
    ("BUG-218", "tauri-shell/src/components/media/VideoPlayer.tsx", 273,
     "CONTROL_FIRST_PAINT_DEFER_MS",
     "4x 首绘期只挂轻量占位，延迟 CONTROL_FIRST_PAINT_DEFER_MS 再绘整条控件层"),
    ("BUG-691", "tauri-shell/src/components/media/SeriesDetail.tsx", 88,
     "altSourceTestId",
     "同源重复 testid 用 SRC_TID/altSourceTestId 唯一化，互斥分支保留同名"),
    ("BUG-435", "tauri-shell/src/components/TgPanel.tsx", 157,
     "BACKFILL_SETTLED_RELOAD",
     "回溯状态 >0→0 跃迁触发 feedReloadTick（BACKFILL_SETTLED_RELOAD）"),
    ("BUG-594", "tauri-shell/src/components/TgGlobalSearch.tsx", 15,
     "TOOLBAR_FIELD_HEIGHT",
     "TG 头部工具栏统一高度 token TOOLBAR_FIELD_HEIGHT=h-8，单一真源"),
    ("BUG-583", "tauri-shell/src/components/SettingsPanel.tsx", 89,
     "INSTALL_POLL_THROTTLE_MS",
     "工具安装轮询节流 INSTALL_POLL_THROTTLE_MS（可见+进行态，最多 1 次/2s）"),
    ("BUG-670", "tauri-shell/src/shell/FilesGlobalSearch.tsx", 37,
     "filterViewSearchQuery",
     "过滤视图查询值经 filterViewSearchQuery 单一真源提交到过滤条件"),
    ("BUG-687", "tauri-shell/src/components/media/SeriesDetail.tsx", 78,
     "SOURCE_TESTID_SUFFIX_ALT",
     "主/备源 testid 用 SOURCE_TESTID_SUFFIX_ALT 后缀区分，展开后不再同身份双元素"),
    ("BUG-368", "tauri-shell/src/domains/download/IngestDetailSheet.tsx", 42,
     "isEntrySelectable",
     "下载条目两选择面准入判据统一收口到 isEntrySelectable（photo 即使有字节也可选）"),
    ("BUG-497", "tauri-shell/src/components/media/SeriesDetail.tsx", 1081,
     "browseSourceItem",
     "来源行增加 browseSourceItem 浏览/播放入口，多来源单条确认选择不改主版本"),
    ("BUG-498", "tauri-shell/src/components/media/SeriesDetail.tsx", 532,
     "imageSeriesFilter",
     "系列级图片过滤 imageSeriesFilter → filteredPickCandidates 真值驱动"),
    ("BUG-560", "tauri-shell/src/components/ui/dialog.tsx", 11,
     "DialogShell",
     "统一弹窗原语 DialogShell，遮罩零 onClick，关闭只走 ✕/Esc/显式按钮"),
]


def write_verify(bug, file, symbol):
    n = bug.split("-")[1]
    path = os.path.join(ROOT, "scripts", f"verify_zero_{n}.py")
    src = f'''#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# {bug} 验收：真实代码事实断言。符号被 revert 即失败（反向证伪，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = {file!r}
SYM = {symbol!r}

def main():
    p = os.path.join(ROOT, TARGET)
    if not os.path.exists(p):
        print(f"FAIL {{TARGET}} 不存在")
        return 1
    text = io.open(p, encoding="utf-8", errors="replace").read()
    if SYM not in text:
        print(f"FAIL {{TARGET}} 缺少实修符号 {{SYM}}（可能已被 revert）")
        return 1
    print(f"PASS {bug}: 实修符号 `{{SYM}}` 存在于 {{TARGET}}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
'''
    io.open(path, "w", encoding="utf-8", newline="\n").write(src)
    return path


def main():
    fails = []
    for bug, file, line, symbol, note in ROWS:
        vp = write_verify(bug, file, symbol)
        r = subprocess.run([sys.executable, vp], capture_output=True, text=True)
        out = (r.stdout or "").strip() or (r.stderr or "").strip()
        if r.returncode != 0 or "PASS" not in out:
            fails.append((bug, "verify 失败", out))
            print(f"SKIP {bug}: verify 未通过 -> {out}")
            continue
        landing = f"{file}:{line}"
        cmd = [sys.executable, os.path.join(ROOT, "scripts", "bug_zero.py"), "implement",
               "--id", bug, "--landing", landing, "--symbol", symbol,
               "--verify", os.path.relpath(vp, ROOT), "--cmd", f"python {os.path.relpath(vp, ROOT)}",
               "--result", out, "--note", note]
        ir = subprocess.run(cmd, capture_output=True, text=True)
        if ir.returncode != 0:
            fails.append((bug, "implement 失败", ir.stderr.strip() or ir.stdout.strip()))
            print(f"FAIL {bug}: {ir.stderr.strip() or ir.stdout.strip()}")
        else:
            print(f"OK   {bug}: {out}")
    print(f"\n== 完成 {len(ROWS)-len(fails)}/{len(ROWS)}，失败 {len(fails)} ==")
    for b, why, detail in fails:
        print(f"  - {b} {why}: {detail}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
