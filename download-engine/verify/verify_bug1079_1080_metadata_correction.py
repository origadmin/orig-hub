#!/usr/bin/env python3
"""BUG-1079 / BUG-1080 已入库条目元数据可修正 可重放判据（静态 + 真栈库 + 反向证伪）。

用户 2026-11-19：
  BUG-1079「一部视频入库后就无法再选中了……之前大量错误逻辑导致入库的视频信息
            有严重问题，需要重新入库修正」。
  BUG-1080「入库视频明确选择了 PT,花絮,片段. 最终结果还是进入了正常集,
            编辑也无法修改(没有功能支持)」。

根因（代码级 + 真栈双证）：
  1080 入队登记协程在末尾后台协程里调 apply_ingest_content_type 写 content_type，
       但 enqueue_cache_task_core 的两个 early-return（alreadyIngested 短路 /
       requeue_task_covering 补字节）完全绕过它 ⇒ 已入库条目重复提交时选的
       PT/花絮被静默丢弃，全库 1327 条 media_item 全是 main。
  1079 已入库行复选框 disabled（勾选==选择下载），且没有独立的元数据修正入口 ⇒
       历史错误条目无任何修正路径。
  1080 次因：EpisodeEditPanel 编辑本集面板没有 content_type 控件（ItemEditDialog
       有但只在媒体库列表挂载）⇒ 剧集详情里改不了内容类型。

修复不变量（本脚本判据）：
  1080 A1 两个 early-return 在返回前都调 apply_ingest_content_type。
       A2 剧集编辑面板 EpisodeEditPanel 有 CONTENT_TYPES 控件 + patchMediaItem 写穿。
  1079 A3 筛选面板已入库行有独立「修正信息」入口（tg-filter-reingest），复用
       enqueue 端点下发全量 messageIds + 新 contentType，命中短路只改元数据。
       A4 中英 i18n 文案齐备。

判据清单：
  S1–S8 源码判据在位；D1/D2 真栈库可量化 content_type 分布。
  反向证伪（内存变异，不污染磁盘）：
    T1 删 alreadyIngested 分支补写 ⇒ S1 red；
    T2 删 requeue 分支补写 ⇒ S2 red；
    T3 删剧集编辑控件 ⇒ S5 red；
    T4 删筛选面板修正入口按钮 ⇒ S6 red；
    T5 删前端重登记提交 ⇒ S7 red。

用法：python download-engine/verify/verify_bug1079_1080_metadata_correction.py
退出码 0 = 全通过；1 = 有断言未过（含反向证伪未验牙）。
"""
from pathlib import Path
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[2]
ROUTES_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "routes.rs"
EP_EDIT_TS = ROOT / "tauri-shell" / "src" / "components" / "media" / "EpisodeEditPanel.tsx"
FILTER_TS = ROOT / "tauri-shell" / "src" / "components" / "TgFilterPanel.tsx"
ZH_JSON = ROOT / "tauri-shell" / "src" / "i18n" / "locales" / "zh-CN.json"
EN_JSON = ROOT / "tauri-shell" / "src" / "i18n" / "locales" / "en-US.json"

FILES = [ROUTES_RS, EP_EDIT_TS, FILTER_TS, ZH_JSON, EN_JSON]

checks = 0
fails = []


def check(name, cond, detail=""):
    global checks
    checks += 1
    ok = bool(cond)
    print(f"  {'✓' if ok else '✗'} {name}" + (f" — {detail}" if detail else ""))
    if not ok:
        fails.append(name)


def detect(txt):
    (routes, ep_edit, filt, zh, en) = txt
    bad = set()

    # ---------- BUG-1080 主因：两个 early-return 补写 content_type ----------
    # 数 apply_ingest_content_type 调用次数：末尾协程 1 次 + 两个早退分支各 1 次 = 3。
    n_apply = len(re.findall(r"apply_ingest_content_type\(", routes))
    if n_apply < 3:
        bad.add("S1-early-return-apply-missing")
    # 明确 alreadyIngested 分支内、return Ok 之前有 apply（按文本顺序：BUG-1080 注释 → apply → alreadyIngested return）
    m1 = re.search(
        r"BUG-1080/BUG-1079[\s\S]{0,1200}?apply_ingest_content_type\([\s\S]{0,400}?\"alreadyIngested\": true",
        routes,
    )
    if not m1:
        bad.add("S1-already-ingested-apply-not-before-return")
    # requeue 分支：refresh → apply → spawn
    m2 = re.search(
        r"BUG-1080：复用旧任务补字节的早退分支[\s\S]{0,600}?apply_ingest_content_type\([\s\S]{0,300}?spawn_cache_task",
        routes,
    )
    if not m2:
        bad.add("S2-requeue-apply-not-before-spawn")

    # ---------- BUG-1080 次因：剧集详情编辑面板有内容类型控件 ----------
    if "episode-edit-content-type" not in ep_edit:
        bad.add("S3-episode-edit-control-missing")
    if "CONTENT_TYPES.map" not in ep_edit or "contentTypeLabelKey" not in ep_edit:
        bad.add("S3-episode-edit-enum-missing")
    if "patchMediaItem(ep.itemId, { contentType })" not in ep_edit:
        bad.add("S4-episode-edit-write-through-missing")

    # ---------- BUG-1079：筛选面板已入库行独立修正入口 ----------
    if 'data-testid="tg-filter-reingest"' not in filt:
        bad.add("S5-reingest-button-missing")
    if "tg-filter-reingest-type" not in filt or "tg-filter-reingest-confirm" not in filt:
        bad.add("S6-reingest-dialog-missing")
    # 修正提交复用 enqueue，下发全量 messageIds（含已在盘） + 新 contentType
    if "confirmReingest" not in filt or "contentType: reingestType" not in filt:
        bad.add("S7-reingest-submit-missing")
    if "u.members.map((m) => m.messageId)" not in filt:
        bad.add("S7-reingest-full-ids-missing")
    # 复选框仍不可勾（勾选==下载，语义不混）
    if "disabled={!pickable}" not in filt:
        bad.add("S7-checkbox-still-locked-missing")
    # i18n 文案齐备
    for key in ("tg.filterReingest", "tg.filterReingestTitle", "tg.filterReingestConfirm"):
        if f'"{key}"' not in zh or f'"{key}"' not in en:
            bad.add(f"S8-i18n-{key}-missing")

    return bad


def main():
    txt = [p.read_text(encoding="utf-8") for p in FILES]

    print("\n[静态源码判据]")
    bad = detect(txt)
    check("S1 alreadyIngested 早退分支在返回前补写 content_type",
          "S1-already-ingested-apply-not-before-return" not in bad and "S1-early-return-apply-missing" not in bad)
    check("S2 requeue 早退分支在起 worker 前补写 content_type",
          "S2-requeue-apply-not-before-spawn" not in bad and "S1-early-return-apply-missing" not in bad)
    check("S3 剧集编辑面板有内容类型控件且复用唯一枚举",
          "S3-episode-edit-control-missing" not in bad and "S3-episode-edit-enum-missing" not in bad)
    check("S4 剧集编辑内容类型写穿主条目 media_item",
          "S4-episode-edit-write-through-missing" not in bad)
    check("S5 筛选面板已入库行有独立修正入口按钮",
          "S5-reingest-button-missing" not in bad)
    check("S6 修正确认弹窗有类型选择与确认按钮",
          "S6-reingest-dialog-missing" not in bad)
    check("S7 修正提交复用 enqueue、下发全量消息号、复选框语义不混",
          "S7-reingest-submit-missing" not in bad and "S7-reingest-full-ids-missing" not in bad
          and "S7-checkbox-still-locked-missing" not in bad)
    check("S8 中英 i18n 文案齐备", not any(x.startswith("S8-i18n") for x in bad),
          ",".join(sorted(x for x in bad if x.startswith("S8-i18n"))))

    print("\n[真栈库：content_type 分布可量化]")
    # 数据根目录从 env 取（跨机器可核），缺省按平台约定从用户 AppData 解析，
    # 仓库内不出现任何机器绝对路径（AGENTS.md §7 污染门禁）。
    import os
    base = os.environ.get("APPDATA") or os.environ.get("LOCALAPPDATA")
    db = Path(base) / "com.origadmin.orighub" / "media" / "media_library.db" if base else None
    if not db or not db.exists():
        check("D1 真栈 media_library.db 存在", False, str(db))
    else:
        check("D1 真栈 media_library.db 存在", True)
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        rows = con.execute("SELECT content_type, COUNT(*) FROM media_item GROUP BY content_type").fetchall()
        con.close()
        check("D2 content_type 分布可查询（非枚举外脏值）",
              all(ct in ("main", "pv", "pt", "omake", "trailer", "special", "other") for ct, _ in rows),
              f"{rows}")

    print("\n[反向证伪：内存变异必须判红]")
    def red(name, code, mutated):
        tmp = list(txt)
        tmp[code] = mutated
        b = detect(tuple(tmp))
        hit = any(x.startswith(name) for x in b)
        check(f"{name} 变异必红", hit, f"bad={sorted(x for x in b if x.startswith(name))}")

    routes, ep_edit, filt, _, _ = txt
    # T1 删 alreadyIngested 分支补写：把 BUG-1080/BUG-1079 注释段里的 apply 调用去掉
    r1 = re.sub(
        r"(BUG-1080/BUG-1079[\s\S]{0,1200}?)apply_ingest_content_type\([\s\S]{0,400}?\);",
        r"\1/* removed */",
        routes,
        count=1,
    )
    red("S1", 0, r1)

    # T2 删 requeue 分支补写
    r2 = re.sub(
        r"(BUG-1080：复用旧任务补字节的早退分支[\s\S]{0,600}?)apply_ingest_content_type\([\s\S]{0,300}?\);",
        r"\1/* removed */",
        routes,
        count=1,
    )
    red("S2", 0, r2)

    # T3 删剧集编辑控件
    red("S3", 1, ep_edit.replace('testId="episode-edit-content-type"', 'testId="removed"'))

    # T4 删筛选面板修正入口按钮
    red("S5", 2, filt.replace('data-testid="tg-filter-reingest"', 'data-testid="removed"'))

    # T5 删前端重登记提交
    red("S7", 2, filt.replace("contentType: reingestType", "contentType: 'main'"))

    print(f"\n总计 {checks} 项，失败 {len(fails)} 项")
    if fails:
        for f in fails:
            print(f"  FAIL {f}")
        return 1
    print("VERDICT PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
