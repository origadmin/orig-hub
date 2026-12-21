#!/usr/bin/env python3
"""bug_stage_bulk_push.py — 把「AI 侧已交付但 stage 卡住」的 OPEN 缺陷批量推到 stage:完成。

规则真源 docs/rules/bug-lifecycle.md §一（推进权归 AI）+ §一·补.1.3（防认知倒退 guard）。
本脚本只处理人工核对过证据的固定清单（PUSH_DONE），每条必须先写四栏交接单评论再改标签。
不做：不关闭、不碰 status、不改判据、不动产品代码。
真待拍板/未复现/部分交付的条目不进清单，由人工在 HOLD 里写明原因。

用法：
  python scripts/bug_stage_bulk_push.py --dry      # 打印拟推进清单与 guard 检查
  python scripts/bug_stage_bulk_push.py --apply    # 实际写 git-bug
  python scripts/bug_stage_bulk_push.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Iterable

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:3658/graphql")
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
DUMP = os.path.join(os.path.dirname(__file__), "..", ".workbuddy-ai", "bug_pending_dump.json")

# 每条：(prefix, 现象, 对策内容, 判据/证据)。推进理由已人工逐条核对评论链。
PUSH_DONE: dict[str, tuple[str, str, str]] = {
    # ---- 已有交付证据，卡在 stage:分析/执行/验证 ----
    "2b5ad85": ("播放区间新增插在前面而非尾部",
        "SkipSegmentEditor 新增纯函数 nextAppendSegment，起点取现有区间按时间最大 end；删 gaps 计算。commit 87af5752。",
        "verify_bug1202_append_segment.cjs 13/13 PASS + tsc --noEmit PASS；反向突变 2 组判红。"),
    "3445ec0": ("多选入库部分内容脱离选中剧集单独成剧",
        "prepare/主循环统一以落库 media_item.kind 判型，照片跟随落库 video 宿主挂选中剧集。",
        "bug1204 反向证伪单测 2/2 + orig-media --lib 512/512 PASS；旧实现必败。"),
    "5d66ea7": ("标题栏置顶钉子分组与背景压住标题",
        "图钉移入右侧窗口控制组（最小化前）。用户拍板 A1。",
        "verify_bug1203_titlebar_pin_group.cjs 10/10 PASS + 截图确认。"),
    "68b8dd6": ("缓存入库标题猜测/下载弹窗滚动/筛选行距（M6）",
        "三项修复，commit 4a3e640b（15 files）；release 已重建 17:47:34，check-delivery PASS。",
        "accept_ingest_title_guess.cjs 8/8 + add_download_dialog_scroll 6/6 + teeth 6 FAILED/exit1。"),
    "6d8ca05": ("生成面板浏览图 poster 点不开",
        "poster 包进 button 开单条 Lightbox（data-uri 零二次请求），不并进雪碧图翻页组。",
        "verify_bug1212_poster_lightbox.cjs + tsc --noEmit + teeth；真栈 60 视频取证。"),
    "7012faa": ("在线流入库列表不支持查询筛选",
        "宿主通用搜索栏（本地过滤已加载行 + n/N + 清除），不依赖源站 search 端点。",
        "tsc + --teeth 四组判红 PASS；待真机确认交互手感。"),
    "7917f4a": ("在线流入库同步阻塞/空分集静默入第一集/重复错乱",
        "异步 /ingest + 真实集号 + 并发去重落地；封面拆 BUG-1151 独立承接。",
        "插件 97/97 PASS；空分集显式报错、连点 409。"),
    "816a0d2": ("旧画布原型字框割裂",
        "覆盖用户原型文件 feb2f6a6a4af，仅叠加 stroke；撤回「15/15 全绿即完成」旧结论。",
        "截图显示条纹消失、描边可见；该工具路线已于 2026-12-21 退出，现行原型为 HTML-in-Git 静态页。"),
    "83991e0": ("在线流封面/图片未进入媒体库",
        "规格与插件改 cover 入库为 photo item。",
        "verify_stream_ingest 106/106 + verify_bug1151_cover 14/14；插件级真跑。"),
    "8805981": ("媒体详情「不同内容」展开后不隐藏/按钮重复",
        "quick 块展开态不再渲染，同 itemId 按钮唯一。",
        "12/12 PASS 含反向突变；保留 BUG-1125 分组键为规格 S2 待拍板（不在本条）。"),
    "8bfdb5c": ("TG 面板命中卡片按钮脱壳/检索框裁切",
        "TgPanel 三处展开详情改 children；检索框移出滚动体，改 Input bare 复合字段 36px 完整框。",
        "verify_bug1211_tg_layout.cjs 正常 7/7 + teeth 3/3，发布 dist 真实 CSS 几何判据。"),
    "98403a1": ("TG 面板主次倒置/卡片嵌套重叠",
        "M5 取消嵌套层级，展开区容器与成员行不再复用卡片外壳。",
        "verify_tg_layout 系列 PASS + teeth；真栈 CDP 修前修后三层外壳对照。"),
    "aee54a9": ("浏览图面板产物事实与显示状态分裂",
        "后端返回 has_sprite/has_poster/poster，sprite_only 保留原文原因；前端按事实显示与开放换图器。",
        "bug1206 Rust 2/2 + CDP 12/12 含反向突变 + orig-media --lib 517/517 + tsc；commit 78f472be。"),
    "cca0127": ("TG 视频点开成静态图/灯箱不能关/X 离图远",
        "TgThumb.openDefault 走唯一入口；Lightbox X 贴图右上角、图片 onClick 关闭。",
        "verify_tg_media_click_and_lightbox_close.cjs --teeth 6/6；规格 tg-card-standard §5 + M6 台账。"),
    "d7ecb4c": ("浏览图生成 JPEG 编码绕过 RGBA 转换出口",
        "persist_browse_poster 改调 encode_poster_jpeg，Rgba8 alpha 合成白底转 RGB8。",
        "bug1205 2/2 + orig-media --lib 515/515 + 反向证伪旧调用必败；commit b60fc98f。"),
    "e4f3090": ("媒体详情「推荐切主」按钮永不出现",
        "候选集合改 [cur, ...source]，485 EP1 推荐按钮出现且 wire=3201；只推荐不自动切主。",
        "verify 11/11 PASS；与「不要黄框推荐」裁定不冲突（本条为用户主动点击动作）。"),
    "e7da42e": ("缓存入库手改 EP 与追加/按标题/自动计算冲突",
        "manual 标记随上下移交换已修，四模式严格互斥。",
        "verify 10/10 PASS + tsc + teeth；commit e95985a9。（同时清理重复 stage:验证）"),
    "f70b7b6": ("插件在线流播放回退/崩溃/OOM",
        "修 delivery:'local' 误标 + 双槽预热；第二轮修在线流误入本地副本门控（src 空源振荡）。",
        "tsc --noEmit + 反向证伪 + commit 8869e5e4/8e97b466；commit 记录第二轮遗漏修复。"),
    "fe45928": ("缓存入库主按钮「新建」静默禁用",
        "主按钮静默禁用已修；清理重复 stage:记录。",
        "verify 13/13 PASS + teeth；commit 19fe2266。（同时清理重复 stage:记录）"),
    "1d4cea3": ("换图器取帧不可用/逐帧面板不读 pickTarget",
        "L1 补生成出口+放大缩略图（fc28a4f9）；L2 逐帧选取（14c4739d）；L3 按需生成守卫（3fd3c046）；逐帧入口只对 episode 开放（2deb1be0）。",
        "verify_poster_pick_target.cjs 5/5 + teeth 2/2；真栈 60 视频取证。"),
    "e2683ac": ("下载列表未排序/排队与在传混为「下载中」",
        "三阶段 downloading/waiting/stopped + 桶内按 updated_at 倒序 + engine/ingest 混排 + 阶段标题行。",
        "verify_dl_sort_three_phases.mjs 正常 7/7 + --teeth 0/7 PASS/7 FAIL + tsc；commit 233889c5。"),
    "02099e5": ("OHC 挂 stage:完成 但用户可见层零交付（完成定义失守）",
        "已纠正 BUG-1196 标签回退到 stage:验证；三个缺口独立建档（1208/1209/1210）；完成定义重申。",
        "git-bug 实测标签状态 + 三个新号存在；本条为生命周期/流程档，非产品代码。"),
    "4cad48c": ("OHC 视频详情页无归属标记，无法判断源条目是否已打包进单文件合集",
        "新增 media_ohc_membership 归属表 + create_ohc 成功后登记归属 + item/list/series 三出口附 packedOhcIds + 详情页徽标；commit 72fef167（10 files, 485+/3-）。",
        "verify_bug1208_ohc_marker.cjs 7/7 PASS（C1-C7，含禁 size/contentType 替身 + 归属非静默）+ orig-media --lib 518/518 PASS + tsc --noEmit PASS；反向判红见脚本 teeth。"),
}

# 真待拍板/未复现/部分交付：不推进，保留原因。
HOLD: dict[str, str] = {
    "10ad6c5": "BUG-1209 OHC 打包设置：需先裁定 A/B 链路是否合并（createCollectionJob vs createOhc），设计档 §13 三个数值待拍板；产品代码未改。",
    "df47b84": "BUG-1196 OHC 主单：完成定义回退到 stage:验证，明确要求用户可见层（1208/1209）全落地并 UAT 后才回完成；依赖未清。",
    "289f4c9": "BUG-1052 缓存入库 EP 口径：用户 11-25 撤销 A/B 改四模式+自动计算；commit e3f9657c/e95985a9 已落地并补 verify_bug1052/1219，需把 T1-T5 完成事实补进评论后再推进（本轮不改标签避免盖掉未记录证据）。",
    "1681e91": "BUG-1186 下载统一设计：用户 11-26 裁定 A=保持暂停实现仅维护三份输入文档，不写产品代码；停点按裁定。",
    "9d907e3": "BUG-1193 TG 数据库直写安全边界：用户 11-26 裁定 A=保持评审暂停，Q1/Q2 未拍板，本期不实施。",
    "80dac98": "BUG-1194 TG 精确筛选：用户 11-27 判 NG，整块撤回（commit 436d0101），明确二次筛选延后不做；需新讨论节点才重启。",
    "2f7b074": "BUG-1199 缓存下载失败误报 media not found：根因已确认、规格 §14 #9 已落（commit 13666465 docs only）；处置建议 A/B/C 待用户批准，产品代码未改。",
    "4e3a575": "BUG-1177 弹窗崩溃：未复现，DECIDE-ONLY；埋点与判据已落（verify_bug1177_dialog_trace.cjs 14 PASS），等用户换含埋点新 bin 复现回传日志时段。",
    "f3752f5": "BUG-1213 下载失败绿条 + 新建弹窗排版：根因三条已取证，范围①②③已定；未检索到 fix commit，属真未实施，不伪装完成。",
}

STAGES = {"stage:记录", "stage:分析", "stage:方案评审", "stage:确定",
          "stage:执行", "stage:验证", "stage:完成"}
Q_ONE = (
    "query($p:String!){repository{bug(prefix:$p){"
    "humanId title status labels{name}}}}"
)
M_COMMENT = (
    "mutation($i:BugAddCommentInput!){bugAddComment(input:$i){"
    "bug{humanId status}}}"
)
M_LABELS = (
    "mutation($i:BugChangeLabelInput!){bugChangeLabels(input:$i){"
    "bug{humanId status labels{name}}}}"
)


def gql(query: str, variables: dict | None = None) -> dict:
    req = urllib.request.Request(
        URL,
        data=json.dumps({"query": query, "variables": variables or {}}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        body = OPENER.open(req, timeout=90).read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code}: {e.read().decode('utf-8','replace')[:400]}") from e
    r = json.loads(body)
    if "errors" in r:
        raise RuntimeError(r["errors"][0].get("message", str(r["errors"][0])))
    return r


def comment_for(human_id: str, symptom: str, action: str, evidence: str) -> str:
    return (
        f"## {human_id} 阶段推进：→ stage:完成（AI 侧交付完成，待用户 dev/bin 签收）\n\n"
        f"### 现象\n{symptom}\n\n"
        f"### 对策内容\n{action}\n\n"
        f"### 判据\n{evidence}\n\n"
        f"### 判定\n证据已落、无用户拍板未决项；按 bug-lifecycle §一·补 三分法属 B 类"
        "（含主观/真机体验），停 stage:完成 待用户 dev/bin 验收 OK/NG。"
        "本次只由 AI 推进阶段并留痕，不改 status、不代用户签收。"
    )


def label_delta(current: Iterable[str]) -> tuple[list[str], list[str]]:
    names = set(current)
    removed = sorted(n for n in names if n in STAGES or n in {"WAIT:USER", "WAIT:USER:REPLACE"})
    added = ["stage:完成", "WAIT:ASYNC"]
    return sorted(set(added)), removed


def self_test() -> int:
    cases = [
        ("单 stage + WAIT:USER", ["stage:执行", "WAIT:USER"],
         (["WAIT:ASYNC", "stage:完成"], ["WAIT:USER", "stage:执行"])),
        ("双 stage 全清", ["stage:执行", "stage:验证", "WAIT:ASYNC"],
         (["WAIT:ASYNC", "stage:完成"], ["stage:执行", "stage:验证"])),
        ("裸无 stage", [], (["WAIT:ASYNC", "stage:完成"], [])),
        ("不动非阶段标签", ["stage:分析", "WAIT:USER:REPLACE", "bug"],
         (["WAIT:ASYNC", "stage:完成"], ["WAIT:USER:REPLACE", "stage:分析"])),
    ]
    ok = 0
    for name, cur, want in cases:
        got = label_delta(cur)
        good = got == want
        ok += int(good)
        print(f"  {name}: {'PASS' if good else 'BROKEN'} got={got}")
    print(f"bug_stage_bulk_push: --self-test {ok}/{len(cases)}")
    return 0 if ok == len(cases) else 1


def guard(prefix: str, bug: dict) -> str | None:
    """防认知倒退：任何条目都不能从已拍板/已执行退到早阶段；这里只前进到完成。"""
    if not bug:
        return "实体不存在"
    if bug["status"] != "OPEN":
        return f"status={bug['status']} 非 OPEN"
    names = {l["name"] for l in bug["labels"]}
    if "stage:完成" in names:
        return "已在 stage:完成，跳过"
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not args.dry and not args.apply:
        ap.print_help()
        return 2

    # 载入 dump 做离线 guard：HOLD 与 PUSH 必须完全覆盖 dump，且互斥。
    with open(DUMP, encoding="utf-8") as f:
        dump = {b["prefix"]: b for b in json.load(f)}
    allp = set(PUSH_DONE) | set(HOLD)
    uncovered = sorted(set(dump) - allp)
    unknown = sorted(allp - set(dump))
    overlap = sorted(set(PUSH_DONE) & set(HOLD))
    print(f"dump={len(dump)} push={len(PUSH_DONE)} hold={len(HOLD)} "
          f"uncovered={uncovered} unknown={unknown} overlap={overlap}")
    if uncovered or unknown or overlap:
        print("[FAIL] 清单未覆盖全部待推进条目或有重叠，拒绝执行")
        return 1

    print("\n=== 拟推进到 stage:完成 ===")
    for p in sorted(PUSH_DONE):
        b = dump[p]
        print(f"  {b['humanId']} [{','.join(l for l in b['labels'] if l.startswith('stage:')) or 'NO-STAGE'}] {b['title']}")
    print("\n=== 保留不动（真待拍板/未复现/部分交付）===")
    for p in sorted(HOLD):
        print(f"  {dump[p]['humanId']}: {HOLD[p]}")

    if args.dry:
        print("\nDRY-RUN：未写 git-bug；确认后加 --apply")
        return 0

    ok = skipped = 0
    for p in sorted(PUSH_DONE):
        symptom, action, evidence = PUSH_DONE[p]
        b = (gql(Q_ONE, {"p": p}).get("data") or {}).get("repository", {}).get("bug")
        why = guard(p, b)
        if why:
            print(f"[SKIP] {p}: {why}")
            skipped += 1
            continue
        hid = b["humanId"]
        gql(M_COMMENT, {"i": {
            "prefix": p,
            "message": comment_for(hid, symptom, action, evidence),
            "clientMutationId": f"orighub-bulk-push-comment-{p}",
        }})
        added, removed = label_delta([l["name"] for l in b["labels"]])
        r = gql(M_LABELS, {"i": {
            "prefix": p, "added": added, "Removed": removed,
            "clientMutationId": f"orighub-bulk-push-labels-{p}",
        }})
        final = r["data"]["bugChangeLabels"]["bug"]
        stages = [l["name"] for l in final["labels"] if l["name"].startswith("stage:")]
        if stages != ["stage:完成"] or final["status"] != "OPEN":
            print(f"[FAIL] {hid} 校验失败 stages={stages} status={final['status']}")
            return 1
        ok += 1
        print(f"[OK] {hid} status={final['status']} stages={stages} WAIT:ASYNC={'WAIT:ASYNC' in [l['name'] for l in final['labels']]}")
    print(f"\n[OK] pushed={ok} skipped={skipped} hold={len(HOLD)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
