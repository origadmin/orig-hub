#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""落实用户对 10 条方案评审的回复（2026-11-16 第二轮，幂等 + 回读校验）。

逐条实读末条评论后的分类（不凭关键词、不把疑问句当拍板）：
  - 明确拍板/确认可关（8 条）：898=A / 897=按建议收窄+合并 / 895=并入1035+896关本条 /
    894=A / 879=A-重写版 / 902=合集开关默认不选 / 1035=对账任务（据895选择+1035约束）/
    273=确认原问题可关 → 落 ## 方案确认 + 推 stage:确定；895/273 用户明确"关闭"额外 close。
  - 未回复（2 条）：259 / 119 末条仍是我方催办 → 不动，保持 stage:方案评审。

阶段口径（bug-lifecycle §一·补.1.3）：已拍板未执行 ⇒ 停在 确定 待执行，不后退、不越级。

用法: python scripts/bug_review_round2.py [--dry]
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")
MARK = "## 方案确认（2026-11-16 用户回复落实）"

# (编号, humanId, 目标stage或None, 是否关闭, 用户回复锚点(须在末10条评论出现), 正文)
ITEMS = [
    (898, "1febdd4", "确定", False, "A", """批准来源：用户本轮回复「A」（紧接我方对「回退是否完全修复/方案A会不会又回退」的查证答复）。
采纳结论：方案 A——在 CI 扩展 `scripts/check-commit-msgs.py` 增加一条拦截：revert/teardown 提交若同时改 `docs/bugs/` 与 `src/`、验收代码则拦下；须改该文件 :163-164 现直接跳过 Revert 的逻辑，否则门禁形同虚设。纯流程加强，不碰产品代码与数据。
验收判据：合规提交 PASS；构造「Revert 混改功能/验收文件」提交须判红（反向证伪有牙）。
阶段：方案评审 → 确定（AI 全权执行）。"""),

    (897, "fb9c635", "确定", False, "按建议收窄+合并", """批准来源：用户本轮回复「按建议收窄+合并」（紧接我方「不是整条重复、只有 CDN 子项重复」的查证答复）。
采纳结论：BUG-897 收窄为「90s 停滞 + 代理双源 + 续传不可见」三项跟踪实体（分别由 920/931、876/877、877/931 承接）；重复的 GitHub CDN 子项并入 992 关闭；插件契约项并入 988。设计锚点 `docs/design/decisions/aria2-backend-and-cdn-accel-2026-11-14.md:151`。
验收判据：收窄后本条正文只含三项 TG 链路问题；CDN/插件子项在 992/988 有承接评论，无孤儿诉求。
阶段：方案评审 → 确定（AI 全权执行收窄与合并留痕）。"""),

    (895, "56b3f46", None, True, "并入 1035+896 统一对账处置", """批准来源：用户本轮回复「并入 1035+896 统一对账处置，本条随之关闭」。
采纳结论：本条（重复内容清理删索引致 36 条存量失效引用）与 1035 同源——has_bytes 谓词 `file_path IS NOT NULL` 造成的「承诺≠盘上真有字节」。按 1035 的对账任务统一处置：后台比对 file_path 与磁盘、生成 missing 标记，读取端只读（遵守用户「不即时 / 共享只读 / 匹配点不在读取时」约束），不删任何字节与索引。
处置：本条作为并入项关闭；实际执行与验收由 1035 承接，不在此重复执行。
阶段：并入项关闭（所见问题由 1035 覆盖）。"""),

    (894, "cae0bec", "确定", False, "A", """批准来源：用户本轮回复「A」（紧接我方对 bin 下三文件的查证答复）。
采纳结论：方案 A——bin 下 `tg_store.db`（0 字节陈旧空壳）并入 896 存储模型统一收敛、清掉；`thumb-cache/` 与 `download-engine.toml` 按 896 模型收敛到数据目录（根因：相对 CWD 路径 + 外壳拉起未固定 current_dir，`lib.rs:465-487`）。三者均被 `/bin/` 忽略、未入库，不违反 AGENTS.md §6；收敛的是真实技术债。
验收判据：bin 下三文件不再由正常运行产生；缩略图落数据目录；daemon 配置加载路径不变、启动正常。
阶段：方案评审 → 确定（AI 全权执行）。"""),

    (879, "b7e83ad", "确定", False, "A-重写版", """批准来源：用户本轮回复「A-重写版，AND+入库写标签」。
采纳结论：按重写版方案 A 落地——在现有 `monitor_filter` 表平滑演进（不新建黑箱表）加 `keywords`(JSON 多文字)、`match_mode`(默认 AND)、`exclude`(JSON 除外)、`target_tag`(归入#标签)；标签写入复用 `add_item_tags_by_name`(`media.rs:10853`) 与入库挂接点(`routes.rs:4541-4568`)；`+` 改为遮罩弹窗、新建/编辑共用（当前是 288px 侧栏行内展开 `TgPanel.tsx:3203-3258`，空间不足）；匹配收口单一函数、多词/exclude 下推 SQL、命中数改同步时物化计数（当前每条规则 2 次 LIKE 全表扫 `store.rs:2560-2585`）。
验收判据：多文字 AND / 除外文字 / 入库写标签三场景真栈验；首屏查询次数不随词数线性增长（反向证伪）。
阶段：方案评审 → 确定（AI 全权执行）。"""),

    (902, "f41d37b", "确定", False, "单个[合集]开关选择按钮", """批准来源：用户本轮回复「6个视频对应6集很好处理；困难的是1集，这里可以添加展开、手动选择开启，没有选中就是单集、默认不选；「展开为 N 集」→ 单个[合集]开关选择按钮，这才是正解吧?」。
采纳结论：①6 视频=6 单集保持现状（前端 `parseEpisodeHint` `TgPanel.tsx:4653-4670` 取首个集号）；②1 视频默认落单集；③在入库弹窗新增**单个「合集」开关**，默认**不选**；用户手动开启后才把该视频「展开为 N 集」（复用后端 `parse_episode_range` `media.rs:11240`，但遵守 BUG-205 不自动展开的裁定——展开由用户显式触发）。落点公式 `ingestLanding.ts:36-44`，后端 `append_slot` 以 `episode_overrides` 为最高优先。
验收判据：默认不选⇒单视频只落 1 集；开启选 N⇒生成 1~N 集；6  videos 场景不回归。
阶段：方案评审 → 确定（AI 全权执行）。"""),

    (1035, "a1817c4", "确定", False, "基于这几点,方案重新评估", """批准来源：用户在 1035 给约束原话「①不应该是即时的，需要考虑数据和磁盘两者匹配的切入点；②确保共享访问只读，所有匹配点不应该在读取的时候；③基于这几点，方案重新评估能否确定?」；并在 895 明确选「并入 1035+896 统一对账处置」——"统一对账处置"即采纳对账任务方向。
采纳结论：方案 A（对账任务）——后台定时比对 `file_path` 与磁盘、生成 missing 标记；媒体库与共享两侧读取端都**只读该标记**（遵守「不即时 / 共享只读 / 匹配点不在读取时」）；不做读时过滤（用户已否）、不在读取时写库；不删任何字节与索引。设计锚点：与 894/896 同一套存储治理，storage-layout.md 身份轴/视图轴分离。
验收判据：造「库里有路径、盘上文件已删」条目⇒对账后生成 missing、点开不 404；对账不在读取路径触发；读期间 DB 无写入。
阶段：方案评审 → 确定（AI 全权执行）。"""),

    (273, "a957606", None, True, "BUG-273 确认原问题可关", """批准来源：用户本轮回复「BUG-273 确认原问题可关」（此前已报「播放已经处理，效果好很多了」）。
采纳结论：原播放卡顿诉求（段级读写入串行 + 32 槽背压）按用户 dev/bin 验收确认已解决，本条原问题关闭。
新诉求单独立项：用户另提「WEB 访问下 共享流畅度 > WEB 流畅度，区别/为什么/能否优化」。查证结论——共享只播已落盘条目（`share.rs:1017/1202`）直出 `serve_local_file`(:1686) 永不进冷转码；WEB 的 HEVC/MPEG-4 被黑名单(`api/media.ts:512-513`)判不可直解走 `/stream` 冷转码(32 槽 `routes.rs:8800`)+换源重缓冲。该新诉求另建独立 BUG 承接，不混入 273。
阶段：原问题关闭（用户 UAT 确认）。"""),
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


Q_STATE = ('query{repository{bug(prefix:"%s"){humanId status labels{name} '
           'comments(last:10){nodes{message}}}}}')
ADD_COMMENT = ('mutation{bugAddComment(input:{prefix:"%s",message:%s})'
               '{bug{humanId comments(last:1){nodes{message}}}}}')
ADD_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:["stage:%s"],Removed:[]}){bug{humanId labels{name}}}}'
RM_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:[],Removed:["stage:%s"]}){bug{humanId labels{name}}}}'
CLOSE = 'mutation{bugStatusClose(input:{prefix:"%s"}){bug{humanId status}}}'


def state(hid: str) -> dict:
    b = gql(Q_STATE % hid)["repository"]["bug"]
    if not b:
        raise RuntimeError(f"实体不存在 {hid}")
    return {"status": b["status"],
            "stages": [l["name"][6:] for l in b["labels"] if l["name"].startswith("stage:")],
            "msgs": [n["message"] for n in b["comments"]["nodes"]]}


def main() -> int:
    dry = "--dry" in sys.argv
    ok = skip = fail = 0
    for n, hid, target, close, anchor, body in ITEMS:
        try:
            d = state(hid)
        except Exception as e:
            print(f"BUG-{n} 读失败 {e}"); fail += 1; continue
        if d["status"] != "OPEN":
            print(f"BUG-{n} 非 OPEN skip"); skip += 1; continue
        if any(MARK in m for m in d["msgs"]):
            print(f"BUG-{n} 已有本轮方案确认 skip"); skip += 1; continue
        cur = d["stages"][0] if d["stages"] else None
        if cur not in (None, "方案评审", "确定"):
            print(f"BUG-{n} 当前 stage:{cur} 非预期，防倒退 skip"); skip += 1; continue
        if not any(anchor in m for m in d["msgs"]):
            print(f"BUG-{n} 未见用户回复锚点「{anchor}」skip（防误落实）"); skip += 1; continue
        if dry:
            print(f"BUG-{n} {cur}→{target or '关'} close={close} OK(干跑)")
            ok += 1; continue
        # 1) 写方案确认评论
        text = MARK + "\n" + body
        gql(ADD_COMMENT % (hid, json.dumps(text, ensure_ascii=False)))
        back = gql('query{repository{bug(prefix:"%s"){comments(last:1){nodes{message}}}}}' % hid)
        if MARK not in back["repository"]["bug"]["comments"]["nodes"][-1]["message"]:
            print(f"BUG-{n} 评论回读失败"); fail += 1; continue
        # 2) 阶段迁移（确定；关闭项不必迁）
        if target and cur != target:
            if cur:
                gql(RM_LABEL % (hid, cur))
            gql(ADD_LABEL % (hid, target))
            got = state(hid)["stages"]
            if got != [target]:
                print(f"BUG-{n} 标签回读失败 期望 {target} 实得 {got}"); fail += 1; continue
        # 3) 关闭（用户明确"关闭"项）
        if close and state(hid)["status"] != "CLOSED":
            gql(CLOSE % hid)
            if state(hid)["status"] != "CLOSED":
                print(f"BUG-{n} 关闭回读失败"); fail += 1; continue
        fin = state(hid)
        print(f"BUG-{n} OK → {fin['status']} stage:{fin['stages'] or '-'}")
        ok += 1
    print(f"\nSUMMARY ok={ok} skip={skip} fail={fail}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
