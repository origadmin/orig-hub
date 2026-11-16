#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""处理用户对 12 条方案评审的回复（幂等 + 回读校验）。

用户回复分三类，绝不把反问当拍板、也不把拍板当反问：
  1) 明确拍板（899=A / 896=给出完整存储模型）→ 写 ## 方案确认 + 推 stage:执行
  2) 反问/追加诉求 → 写「针对反问的查证答复」评论（带 file:line / commit 硬证据）
     + 若仍需用户定，给可原样复制的「请回复」句，保持 stage:方案评审
  3) 用户确认原问题已修（273 播放卡顿）→ 写答复 + 标记该子问题可关，新诉求单独立项

数据源：本文件内 ITEMS（按用户 2026-11-16 回复原文 + 四份只读调研证据构造）。
用法: python scripts/bug_review_followup.py [--dry]
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")
MARK = "## 对你回复的落实（2026-11-16）"

# (编号, humanId, 动作, 目标stage或None, 正文)
# 动作: CONFIRM=落方案确认并推stage / REPLY=写查证答复并保持方案评审 / REPLY_STAY=写答复但维持
ITEMS = [
    # ============ 1) 明确拍板 ============
    (899, "eeffbe5", "CONFIRM", "执行", """## 方案确认（2026-11-16 用户拍板）
- 批准来源：用户 2026-11-16 对交接单回复原话「A」。
- 采纳结论：方案 A——新增 check-bug-create.py 门禁，验「新增 BUG 有 git-bug 实体 + 无新增 md + fix 提交引号」，接进现有门禁链。
- 验收判据：脚本对「合规提交」PASS、对「新增 md 绕过 bugCreate」判红（反向证伪有牙）；门禁链接入后跑全量绿。
- 阶段：方案评审 → 执行（AI 全权落地，不再打扰用户）。"""),

    (896, "ff739f9", "CONFIRM", "执行", """## 方案确认（2026-11-16 用户拍板）
- 批准来源：用户 2026-11-16 回复原话「入库->存.blob. 整理后入剧集. .blob作为可清理项. 手动清理修正路径. 整理后剧集会存两份：1.blob路径 2.剧集路径. 清理后数据库需更正剧集路径作为替换blob路径的唯一解.」
- 采纳结论：采用用户给定的存储模型——入库先落 .blob，整理后入剧集；.blob 为可清理项；允许整理后暂存两份（blob + 剧集路径）；清理 .blob 时，数据库把剧集路径更正为替代 blob 路径的**唯一解**（即剧集路径成为清理后唯一有效指向）。模型记入 storage-layout.md 并把 status 从 draft 改为 decided、decided-by 落用户、landed-in 指向实体。
- 与 894（路径形态）/895（删索引）同源：三者的统一处置均以本模型为准。
- 验收判据：真栈跑「入库→整理→清理 blob→复查剧集路径仍可读」；清理后 DB 不再指向已删 blob（反向证伪）。
- 阶段：方案评审 → 执行（AI 全权落地，不再打扰用户）。"""),

    # ============ 2) 反问 → 查证答复 ============
    (898, "1febdd4", "REPLY", None, """针对你问「回退是否完全修复 / 方案A会不会又回退」——查证结论：

【回退已完全修复（代码层）】a60e6f20 是旧 hash，等价当前 HEAD 的 fee98a2a（17 files, 65+/464-）。它误改的 7 个功能/验收文件，已由 1bea5a55「re-apply move-to-slot fixes」重应用，HEAD 实测：SeriesDetail.tsx 的 series-split/move-selected/move-dialog 等 testid 齐全；accept_move_to_slot_bug771.cjs、verify_zero_named_features.cjs 与 MANIFEST 登记齐全；en/zh i18n 已恢复。第 7 项 BUG-868.md 不存在是全局 git-bug-only 迁移所致，非回退遗漏。
【未修复的是流程层】898 仍 OPEN；编号漂移后的 874/875/879 未落地；868/871/872 的 git-bug 实体 0 命中——这正是本条要治的。
【方案A是纯加强，不会造成产品回退】它只在 CI 扩展 scripts/check-commit-msgs.py 加一条拦截（revert/teardown 提交若同时改 docs/bugs 与 src/verify 则拦截），不碰任何产品代码/数据。注意点：check-commit-msgs.py:163-164 现直接跳过 Revert 提交，实施时必须改这处，否则门禁形同虚设。

请回复：BUG-898 选 A（采纳门禁加强）/ 其他。收到即落执行。"""),

    (902, "f41d37b", "REPLY", None, """针对你问「EP1-6 完整版可能是6个视频，也可能是1个视频对应1~6，怎么处理 / 单集入库变更点」——查证结论：

【当前真实行为】不区分两种情况，一律按「每条视频=一个单集」。前端 parseEpisodeHint（TgPanel.tsx:4653-4670）只取第一个集号、不解析区间，"EP1-6 完整版"→1。后端虽有 parse_episode_range（media.rs:11240）能解析区间，但 caption_range（routes.rs:3773-3792）按 BUG-205 裁定丢弃终点，自动入库绝不生成范围。所以：6 个视频=6 个单集（同标题会被判歧义、强制手动选编号）；1 个视频永远只落 EP1，不会展开成 1~6。
【"1视频=1~6集"当前无此能力】BUG-205 明确禁止自动合集，需新增产品能力（入库弹窗加「展开为 N 集」选项，或编辑面板手设合集范围）。
【单集入库当前变更点】5f553d34(BUG-205 单集优先)→0108da91(BUG-902 逐集改号端到端+歧义强制展开)→9ef387b5(BUG-901 编号推断折叠)→7d4dc805(BUG-867 撞号并入备用源)→c1ca893f(BUG-952 fromStart起点=minHint)→14bea8b9(BUG-958 默认改回append)。当前落点公式 ingestLanding.ts:36-44，后端 append_slot 以 episode_overrides 为最高优先。

请回复：BUG-902 选 A（在入库弹窗新增「展开为 N 集」能力，解 1视频=1~6）/ B（只保留现状 6视频=6单集，不做展开）/ C（不做）。收到即落执行。"""),

    (879, "b7e83ad", "REPLY", None, """针对你说的四点——全部成立，我原来的方案A确实不合格（只写"加一张表"，没说清解决什么）：

【1 显示标题】属实，现状规则行主标题就是 label（TgPanel.tsx:3350-3355），label≠keyword 才显第二行。
【2 +应该是弹窗】属实。当前 + 是 288px 侧栏内的行内展开（TgPanel.tsx:3203-3258），只有"显示名+关键词"两个 Input，放不下多文字/除外/标签三个维度。改成遮罩弹窗（复用 :5234 缓存入库弹窗形态），新建/编辑共用一份表单。
【3 筛选性能】属实且是硬约束。当前匹配是 SQL LIKE '%kw%' 前导通配符全表扫（store.rs:2560-2585），caption 无索引（唯一索引是 channel_id+group_id，:1381），list_filters 每条规则各做 2 次命中计数（:2200-2232），N 条规则=2N 次全表扫。方案必须同时：匹配收口单一函数、多词/exclude 下推 SQL（AND 串联 LIKE、exclude 用 NOT LIKE）、命中数改为同步时物化计数（列表 O(N) 单表查），加反向用例断言首屏查询次数不随词数线性增长。
【4 方案A看不懂】重写为可核契约：在现有 monitor_filter 表平滑演进（不新建黑箱表）——加 keywords(JSON数组，多文字)、match_mode(AND/OR)、exclude(JSON数组，除外文字)、target_tag(入库归入#标签)；标签写入复用已存在的 add_item_tags_by_name（media.rs:10853）与入库挂接点（routes.rs:4541-4568），无需新机制。解决的三件具体问题：多文字一条规则表达"与/或"、除外文字命中主词但含排除词则不匹配、命中内容入库时并入指定#标签。

需你拍板三个语义（档案原列待定）：①多文字 AND 还是 OR（默认建议 AND）；②标签写入时机（建议入库那一刻）；③确认按上述重写推进。
请回复：BUG-879 选「A-重写版，AND+入库写标签」/ 其他（写明你选 OR 或改时机）。收到即落执行。"""),

    (894, "cae0bec", "REPLY", None, """针对你追加问的 bin 路径下三个文件——查证结论（你说路径范围已确认，这里只回答这三个）：

【download-engine.toml】正常使用产物。daemon 的 Config::load/save 用相对文件名"CWD/download-engine.toml"（config.rs:356、routes.rs:2050/2432/2605），bin 这份含你真实配置（classify/proxy socks5/tg enabled）。位置不理想（没收敛到 app_data_dir），但不是错误。
【thumb-cache/】正常使用产物，但落点有缺陷。由 daemon 内嵌 media 缩略图逻辑写入（routes.rs:6812-6845，文件名 media_{id}_{w}.jpg，实证 bin 里都是这个格式），目录取 config.db_path.parent()，而 Config::default() 的 db_path=./tg_store.db 是相对路径（config.rs:64）⇒ 落到 CWD=bin。
【tg_store.db（0字节）】陈旧遗留空壳。正常路径下 daemon 注入绝对 ORIG_TG_DB=<data_dir>/media/media_library.db（state.rs:744/1460），不会在 bin 产生它；这个 0 字节是曾有人以 CWD=bin 裸跑 sidecar、用默认相对 ./tg_store.db 打开的残留。
【共同根因】相对 CWD 路径 + 外壳拉起 daemon 未固定 CWD（lib.rs:465-487 未设 current_dir）。三者都被 /bin/ 忽略、未入库，不违反 AGENTS.md §6；但 thumb-cache 漂移和 tg_store.db 空壳是真实技术债，且当前无 BUG 档专门承接。
【与 896 的关系】按你在 896 给的 .blob 存储模型，缩略图/库文件应归到数据目录，不落 bin——这三个是 896 落地时一并收敛的对象。

请回复：BUG-894 选 A（并入 896 统一收敛，bin 空壳清理掉）/ B（只清 tg_store.db 空壳，thumb-cache/toml 暂留）/ 其他。收到即落执行。"""),

    (897, "fb9c635", "REPLY", None, """针对你问「CDN已实现、正在重新评估，这条是重复还是多余、会不会和另一条设计冲突」——查证结论：

【不是整条重复，只有 1/5 子项重复】BUG-897 五项里，只有"GitHub 加速已实现但不可见"这一项与 CDN 重复——它已被 BUG-806(后端能力)/991(可达性)/992(弹窗UI, 提交 be811675 + 验收 verify_bug992_cdn_accel)完整吸收。
【其余四项是独立的 TG 链路问题，CDN 协议层不覆盖】90秒零字节（BUG-920/931，TG MTProto 停滞看门狗）、代理两套（BUG-876/877，tg/config.json vs HTTP 两套真源）、续传不可见（BUG-877/931）、插件契约（BUG-988）。GitHub CDN 是 HTTP 直链镜像，与 MTProto 无交集（docs/design/decisions/aria2-backend-and-cdn-accel-2026-11-14.md:151）。
【不与另一条设计冲突】你说的"重新评估"应指 BUG-988 通用插件模型（cdn-accel-plugin-2026-11-14.md）——它管"候选源供给"(插件侧)，BUG-992 管"任务侧可见性"，是分层不是冲突。

建议：BUG-897 收窄为「90s停滞+代理双源+续传不可见」三项跟踪实体（分别由 920/876/877/931 承接），重复的 CDN 子项并入 992 关闭，插件项并入 988。
请回复：BUG-897 选「按建议收窄+合并」/ 其他。收到即落执行。"""),

    (895, "56b3f46", "REPLY", None, """针对你说「这是媒体库的问题？方案和共享一样，是不是统一处理，方案我在共享回复了」——确认：是，统一处理。

【同一根因】has_bytes 谓词是 file_path IS NOT NULL（缓存承诺≠盘上真有字节），媒体库列表和共享访客页共用这个谓词，所以"库里有路径、盘上文件已删→点开404"在两边表现一致。你在 1035(共享) 给的约束——不即时匹配、共享访问只读、匹配点不在读取时——同样适用于媒体库。
【统一处置】按 896 你给的存储模型 + 1035 的对账思路：不做读时过滤（你已否）、不在共享/媒体库读取时写库，改由后台对账任务比对 file_path 与磁盘、生成 missing 标记，两侧读取端都只读该标记。这与 894/896/1035 是同一套存储治理。
【不删任何字节和索引】满足你"确保文件实体不重复、不浪费空间"且不误伤。

请回复：BUG-895 选「并入 1035+896 统一对账处置，本条随之关闭」/ 其他。收到即执行。"""),

    (273, "a957606", "REPLY_STAY", None, """针对你回复「播放已经处理，效果好很多了」——确认播放卡顿原问题（段级读写入串行+32槽背压）按你验收已解决，本条原诉求可收口。

【你提的新问题单独立项】「WEB访问下 共享流畅度>WEB流畅度，区别是什么/为什么/能否优化」——查证有据：①共享只播已落盘条目（has_bytes=true, share.rs:1017/1202）且直出 serve_local_file（:1686），永不进冷转码；WEB 的 HEVC/MPEG-4 等被黑名单（api/media.ts:512-513）判为不可直解，走 /stream live 冷转码（32槽 channel, routes.rs:8800）+ 前端一堆门控/换源/零帧兜底（MediaViewer.tsx:470-604、VideoPlayer.tsx:1696-1732），每次换源 abort 重建连接重缓冲。②服务端投递节流两者同源（delivery_bps 16MiB/s+4s burst），不是共享被放宽。③可优化：收窄 WEB 黑名单改按设备实测能力动态判定、让更多内容预烤成正式代理、减少换源重建连接。
【注意】以上差异是只读代码推断，未做运行时定量实测；新问题立为独立实体后，用 CDP 对比「/raw 直投 vs /stream 冷转码 vs 共享原生 video」的首帧时间与 waiting 次数坐实。

本条 273 我会把原播放卡顿诉求收口；新问题由新实体承接，不混在 273 里。请回复：BUG-273 确认原问题可关 / 其他。"""),

    # ============ 3) 未见回复 ============
    (119, "61d108b", "REPLY", None, """状态核对你本轮回复：119 的交接单之后未读到新评论（git-bug 实读末条仍是交接单）。若你已在别处回复，请再说一次；若尚未定，请给方向。
交接单摘要：图片归属层级，方案 A（推荐）media_asset/media_attachment 分层（新表+存量30图迁移，需停机）/ B（最小）media_item 加 parent_item_id 只解封面归属 / C 不做（留 2027 里程碑）。
请回复：BUG-119 选 A / B / C。"""),

    (259, "3281c67", "REPLY", None, """状态核对你本轮回复：259 的交接单之后未读到新评论（git-bug 实读末条仍是交接单）。若你已在别处回复，请再说一次；若尚未定，请给方向。
交接单摘要：方向3/4/6已修，剩方向1入口收敛（A保留编辑内标签区撤独立按钮 / B反之 / C都留）+ 方向2上限数值（建议标签数50/名长32）。
请回复：BUG-259 选 A/B/C + 上限数值。"""),

    (1035, "a1817c4", "REPLY", None, """状态核对你本轮回复：1035 的交接单之后未读到新评论（git-bug 实读末条仍是交接单）。你在 895 说"方案已在共享回复"——如果你指的是这里，请直接写在这里，便于按实体独立回读。
交接单摘要：方案 A（推荐）后台对账任务比对 file_path 与磁盘、生成 missing 标记，读取端只读（符合你"非即时+只读匹配点"约束）/ B 手动 CLI 对账 / C 读时过滤（你已否，仅对照）。
请回复：BUG-1035 选 A / B / 确认「按A且初次启动即跑一次对账」。"""),
]


def gql(q: str, tries: int = 6) -> dict:
    for i in range(tries):
        try:
            req = urllib.request.Request(
                URL, data=json.dumps({"query": q}).encode("utf-8"),
                headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                out = json.loads(r.read().decode("utf-8"))
            if out.get("errors"):
                raise RuntimeError(json.dumps(out["errors"], ensure_ascii=False)[:300])
            return out["data"]
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2)


Q_STATE = 'query{repository{bug(prefix:"%s"){humanId status labels{name} comments(last:60){nodes{message}}}}}'
ADD_COMMENT = ('mutation{bugAddComment(input:{prefix:"%s",message:%s})'
               '{bug{humanId comments(first:1){nodes{message}}}}}')
ADD_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:["stage:%s"],Removed:[]}){bug{humanId labels{name}}}}'
RM_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:[],Removed:["stage:%s"]}){bug{humanId labels{name}}}}'


def main() -> int:
    dry = "--dry" in sys.argv
    ok = skip = fail = 0
    for n, hid, action, target, body in ITEMS:
        try:
            d = gql(Q_STATE % hid)["repository"]["bug"]
        except Exception as e:
            print(f"BUG-{n} 读失败 {e}"); fail += 1; continue
        if not d or d["status"] != "OPEN":
            print(f"BUG-{n} 非 OPEN skip"); skip += 1; continue
        stages = [l["name"] for l in d["labels"] if l["name"].startswith("stage:")]
        cur = stages[0][6:] if stages else None
        has = any(MARK in m["message"] for m in d["comments"]["nodes"])
        if dry:
            tgt = target if action == "CONFIRM" else (cur or "-")
            print(f"BUG-{n} {action} {cur}→{tgt} {'写落实' if not has else '已有落实跳过'}")
            continue
        if has:
            print(f"BUG-{n} 已有落实 skip"); skip += 1; continue
        gql(ADD_COMMENT % (hid, json.dumps(MARK + "\n\n" + body, ensure_ascii=False)))
        back = gql('query{repository{bug(prefix:"%s"){comments(last:1){nodes{message}}}}}' % hid)
        if MARK not in back["repository"]["bug"]["comments"]["nodes"][-1]["message"]:
            print(f"BUG-{n} 评论回读失败"); fail += 1; continue
        if action == "CONFIRM" and target and cur != target:
            if cur:
                gql(RM_LABEL % (hid, cur))
            gql(ADD_LABEL % (hid, target))
            back = gql(Q_STATE % hid)["repository"]["bug"]
            got = [l["name"] for l in back["labels"] if l["name"].startswith("stage:")]
            if got != [f"stage:{target}"]:
                print(f"BUG-{n} 标签回读失败 期望 {target} 实得 {got}"); fail += 1; continue
        print(f"BUG-{n} {action} OK → {target or (cur or '保持')}")
        ok += 1
    print(f"\nSUMMARY ok={ok} skip={skip} fail={fail}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
