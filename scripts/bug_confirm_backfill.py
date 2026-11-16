#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""补录用户已拍板但尚未落成 ## 方案确认 的实体，并从方案评审推进到确定。

背景（2026-11-16）：BUG-991/992/995 的用户拍板原话早在 2026-11-14 就已写在
git-bug 评论里，但当时按沟通纪律只标 WAIT:USER、未落 ## 方案确认，导致阶段卡在
方案评审。用户本轮明确「需要我处理的都已经回复，方案评审部分」，确认这些已拍板。
本脚本把原话补录为方案确认并推进阶段，幂等。
"""
from __future__ import annotations

import json
import os
import time
import urllib.request

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")
MARK = "## 方案确认（2026-11-16 补录"

ITEMS = {
    "a4b9c29": ("991", "## 方案确认（2026-11-16 补录，用户原话已落）\n"
        "- 批准来源：用户 2026-11-14 对 BUG-991 回复原话：「需要整个流程图,不能破坏当前的核心设计. "
        "这部分设计走整个插件模块的流程设计. 同时评估,插件注册->新建下载 的CDN支持显示与支持. "
        "要做到模块剥离,考虑CDN插件没有安装的情况下和安装的情况下,其他相同类型的多个插件被安装的情况的显示和功能调配.」\n"
        "- 采纳结论：①先出「插件注册 → 新建下载」完整流程图，不破坏现有核心设计；②设计纳入统一插件模块流程；"
        "③评估 CDN 插件未安装/已安装/多同类插件三种情形的显示与功能调配。\n"
        "- 验收判据：流程图与插件模块设计文档落库且评审；三种插件情形各有明确显示/功能规则；反向证伪 FAIL 即退回。\n"
        "- 阶段：方案评审 → 确定（执行前置：先出设计文档）。"),
    "53cbf2d": ("992", "## 方案确认（2026-11-16 补录，用户原话已落）\n"
        "- 批准来源：用户 2026-11-14 对 BUG-992 回复原话：「CDN 加速不应该在没有输入任何地址的情况下显示…"
        "只有在符合规则的情况下才能显示CDN列表。1.代理只需针对自己的状态,设置都在设置里,这里只需自己的开关。"
        "2.自动分类覆盖下载仅需一行+开关。3.CDN一行开关+列表选择,注意控制高度。」\n"
        "- 采纳结论：CDN 列表按地址规则条件显示（空地址不显示）；github 加速仅对 github 地址生效；"
        "下载区三项控件收口为——代理仅开关、自动分类一行+开关、CDN 一行开关+列表且限高。\n"
        "- 验收判据：CDP 真栈逐项断言三控件形态与 CDN 条件显示；空地址不得出现 CDN 列表；反向证伪 FAIL 即退回。\n"
        "- 阶段：方案评审 → 确定（进入执行）。"),
    "4ef2025": ("995", "## 方案确认（2026-11-16 补录，用户原话已落）\n"
        "- 批准来源：用户 2026-11-14 对 BUG-995 回复原话：「根据A方案执行.」\n"
        "- 采纳结论：按既定 A 方案执行格式转换状态的分段/TAB 迁移。\n"
        "- 验收判据：A 方案落地的真栈验收脚本 PASS + 反向证伪判红。\n"
        "- 阶段：方案评审 → 确定（进入执行）。"),
}

Q = 'query{repository{bug(prefix:"%s"){humanId labels{name} comments(last:30){nodes{message}}}}}'
LAST = 'query{repository{bug(prefix:"%s"){comments(last:1){nodes{message}}}}}'
ADDC = ('mutation{bugAddComment(input:{prefix:"%s",message:%s})'
        '{bug{humanId comments(first:1){nodes{message}}}}}')
RM = 'mutation{bugChangeLabels(input:{prefix:"%s",added:[],Removed:["stage:方案评审"]}){bug{humanId labels{name}}}}'
AD = 'mutation{bugChangeLabels(input:{prefix:"%s",added:["stage:确定"],Removed:[]}){bug{humanId labels{name}}}}'
ST = 'query{repository{bug(prefix:"%s"){labels{name}}}}'


def gql(q, tries=6):
    for i in range(tries):
        try:
            req = urllib.request.Request(URL, data=json.dumps({"query": q}).encode("utf-8"),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                out = json.loads(r.read().decode("utf-8"))
            if out.get("errors"):
                raise RuntimeError(json.dumps(out["errors"], ensure_ascii=False)[:200])
            return out["data"]
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2)


def main():
    for hid, (label, body) in ITEMS.items():
        d = gql(Q % hid)["repository"]["bug"]
        if any(MARK in c["message"] for c in d["comments"]["nodes"]):
            print(f"BUG-{label} 已补录，skip")
            continue
        gql(ADDC % (hid, json.dumps(body, ensure_ascii=False)))
        last = gql(LAST % hid)["repository"]["bug"]["comments"]["nodes"][-1]["message"]
        if MARK not in last:
            print(f"BUG-{label} 评论回读 FAIL")
            continue
        stages = [l["name"] for l in d["labels"] if l["name"].startswith("stage:")]
        if "stage:方案评审" in stages:
            gql(RM % hid)
        if "stage:确定" not in stages:
            gql(AD % hid)
        got = [l["name"] for l in gql(ST % hid)["repository"]["bug"]["labels"]
               if l["name"].startswith("stage:")]
        print(f"BUG-{label} 方案确认已落 stage={got}")


if __name__ == "__main__":
    main()
