#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""纠正 20 条被关键词误判卡在 stage:方案评审 的实体（幂等 + 回读校验）。

根因（2026-11-16 用户裁定）：bug_analysis_push.py 用正文「待拍板」字样判 A，
把已拍板/已执行/AI未分析完的条目也打成「需用户拍板」，且停点评论只写
「下一步：出 ≥2 方案」——没有方案、没有用户动作，导致全量卡死。

本脚本按每条 git-bug 真实历史重判，写一条「停点交接单」评论 + 迁移到正确阶段：
  组1 已拍板已执行 → stage:完成（待 UAT），交接单给可执行命令 + 验收点
  组1b 用户已给方案方向 → stage:执行（AI 全权落地，不停用户）
  组2 AI 分析未完成 → stage:分析（写明 AI 待办，不占用户）
  组3 真需用户拍板 → 保持 stage:方案评审，交接单给 ≥2 实质方案 + 推荐 + 可原样复制的「请回复」句

分组判据只认「当前无拍板/无执行/无验收 + 确有≥2代价不同方案」，不用关键词。
用法: python scripts/bug_stall_repair.py [--dry]
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request

URL = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")
MARK = "## 停点交接单（2026-11-16 流程修复）"

# (编号, humanId, 目标stage, 交接单正文) —— 正文含三样：现状 / ≥2方案或待办 / 用户动作
ITEMS = [
    # ===== 组1：已拍板 + 已执行，唯一待办是用户 stop→apply→start =====
    (908, "10cce4f", "完成", """现状：你 2026-11-11 18:05 已拍板「重建+重启」。引擎已 cargo build --release 重建 + sync-sidecars，externalBin 源与壳 target 已更新；运行中的 bin/ 副本已落 .pending（未杀进程）。verify_bug908_recache_gap.cjs 静态/哈希 12/12 PASS，唯一未验的 B_restart 需重启后复跑。
误判纠正：上一条复核结论凭正文历史「待拍板」字样把它退回「方案评审」并要求你「出 ≥2 方案」——这是错的，方案早已拍板且已执行，不需要你再出方案。
你唯一要做的事（可原样整段复制到 PowerShell，AI 不代跑常驻进程）：
  python scripts/dev_services.py --stop
  python scripts/bin-update.py apply --target orig-daemon.exe
  python scripts/bin-update.py apply --target orig-tg.exe
  python scripts/dev_services.py --start
  set BUG908_REQUIRE_ENGINE=1 && node tauri-shell/verify/verify_bug908_recache_gap.cjs
验收点：`POST /api/media/series/<不存在id>/recache-gap` 由恒 503 改为 404「series not found」；bin/orig-daemon.exe 构建时间晚于 8f91c20b。
请回复：BUG-908 用户确认: ok / NG（NG 请附新二进制 /health 与 POST 响应体）。"""),

    (910, "b63765c", "完成", """现状：你 2026-11-11 18:05 已拍板「整任务粒度清零墙钟」。修复提交 80980a89（retry_cache_task 清墙钟 + 早退路径收尾悬挂 started_at）已编入新二进制并落 .pending。你末条原话：「重试已经可以续传了，但是点击没有开始直接出 download too slow 是否修复没有确认」——待验的就是这一条。
误判纠正：它已被拍板且已执行，不该停在「方案评审」让你出方案。
你唯一要做的事：停栈→apply→启（同 BUG-908 三条命令），随后在下载页对一条「download too slow」历史失败项点重试，确认它从 0 开始真正起下载、不再秒报 too slow。
验收点：重试后 3 秒内出现真实进度（非 too slow）；cache_task_item_wall 该项墙钟归零。
请回复：BUG-910 用户确认: ok / NG。"""),

    (803, "890361f", "完成", """现状：你 2026-11-04 已裁定「媒体库脱离 TG 第一优先级立即处理」、11-06「都做」授权完整切流。D2-A（orig-media crate 建立、DDL 定义权移出 orig-tg）、D2-B（完整切流 + 数据迁移 + 路由迁移 + 前端基址切换 + S2 验收）两份落地回执已在评论里。
误判纠正：这是你已裁定且已执行的架构批次，不是待你拍板的新方案。
你唯一要做的事：在 bin 上验收媒体库走 daemon 19786（不是 TG 19787）：打开媒体库列表能加载、能播放、能被访客站读取；确认 /api/media/* 在 TG 19787 上已不再注册。
请回复：BUG-803 用户确认: ok / NG。"""),

    (805, "669d391", "完成", """现状：你 11-04「803 开工」批准整批、11-06 点名 P0。批次 1 已落地：orig-media crate、核心 DDL 定义权移出 orig-tg/src/media.rs、daemon 自有库 <data_dir>/media/media_library.db、/api/media/library/status 诊断端点。D2-B 完整切流回执同批。
误判纠正：已裁定已执行，不该停「方案评审」。
你唯一要做的事：bin 上验 daemon 自有库存在且媒体库页面可读（详情见 BUG-803 验收点）。
请回复：BUG-805 用户确认: ok / NG。"""),

    # ===== 组1b：用户已给明确方案方向，AI 全权落地 =====
    (906, "adca7f3", "执行", """现状：你已给明确方向原话「大小写不重要，重要的是能否查询的时候忽略大小写。如果可以按照第一次入库内容存，如果不能忽略大小写按照小写统一存，查询」——方案已定，不需要你再选。
AI 直接执行（不再打扰你）：create_tag/update_tag 查询层改大小写不敏感（按你给的方向：优先保留首次入库原名、查询忽略大小写；若实现不可行则统一小写存储+查询）。补 CDP/引擎真栈验收：建 #AI 与 #ai 不得产生两条，按任一大小写查询命中同一条；反向证伪（去掉归一）判红。
完成定义：验收 PASS + 反向证伪有牙 → 直接 CLOSED，不挂你 UAT。"""),

    # ===== 组2：AI 分析未完成，退回分析，写明 AI 待办 =====
    (670, "2b3e814", "分析", """现状：本条登记时为「代码路径判定，未在活栈复现」，正文无根因段——AI 分析未完成，不是待你拍板。
误判纠正：无 ≥2 方案可给，把它标「方案评审」是空的。
AI 待办（不占你）：在活栈过滤视图下输入搜索词，抓 /api 请求与 TgPanel.tsx tgFilter 状态流，确认「界面无反应」是过滤把输入控件一起隐了、还是 onChange 未接；产出 ## 根因 后再分诊。你不需动作。"""),

    (873, "da8a6f9", "分析", """现状：正文写「需先定位被引用的是哪一条历史 BUG、当前界面落在哪个控件上」——根因待定，AI 定位未完成，不是待你拍板。
误判纠正：没有方案可给。
AI 待办（不占你）：按你截图定位媒体库工具条对应控件，grep 历史 BUG 中标记「严重+未修复」且指向工具条的编号，产出 ## 根因 后再分诊。你不需动作。"""),

    # ===== 组4：用户已表态给原因即可关 → AI 补原因后进确定 =====
    (446, "1018c0d", "确定", """现状：你末条原话「这个当前没问题了，之前不是修复过吗？能找到原因吗？给出问题原因修复方案就能关了」——你要的是原因+方案，不是让你在多个方案里选。
原因（已查明）：挂起点在 WebView2 运行时探测/初始化（CreateCoreWebView2EnvironmentWithOptions 挂起，msedgewebview2.exe 从未拉起）；旁证 npx tauri info 同样挂起，说明非本项目代码。
方案（AI 执行，不再让你选）：① 壳加 webview2-com 显式环境初始化 + 超时，把「静默挂起」变「可读错误」；② 保留系统级重装 Evergreen Runtime 作为兜底（需你授权才动系统）。
误判纠正：不该停「方案评审」让你出方案。
AI 待办：按 ① 落地 + 可读错误验收；若你本机已不复现，供你 bin 上确认后关闭。请回复（可选）：BUG-446 用户确认: ok / NG。"""),

    # ===== 组3：真需用户拍板 → ≥2 实质方案 + 推荐 + 可原样复制请求 =====
    (273, "a957606", "方案评审", """现状：你 2026-11-06 已拍板选项 A′（动引擎修「待缓存视频 2x 每约 10 秒等待缓存」）。AI 按「动代码三步」执行到②读判据时停住：本档 2026-10-10 写下的 A′ 前提（响应通道 32 槽背压）已被 11-05 之后多轮修复改变，硬套原 A′ 会制造新回归——这正是你批评过的「半成品 + 假完成」。方案未废，但前提需重认。
误判纠正：不该当「无方案待你出」停着；方案已在，是前提变了要你重新拍。
方案 A′（原推荐，需重认）：生产停止判据由「响应通道满」改为「距播放点 > N 秒」有界滑动窗口（routes.rs:4140-4142）。现状通道语义已变，需先只读复核控制流再落地。
方案 B（保守）：只把 32 槽窗口调大 + 复测卡顿是否消失，不动停止判据。代价小但治标。
方案 C（不做）：接受 2x 每 10 秒卡顿，本轮关闭。
请回复：BUG-273 选 A′ / B / C（选 A′ 即授权 AI 重做只读复核后落地，不需你评审过程）。"""),

    (119, "61d108b", "方案评审", """现状：图片只能挂剧集，无法表达「某集下某视频的图」；已延期至 2027-01-31（设计级 epic）。AI 复核有根因与分层方案，但属多方案取舍 + 大代价，按三分法需你拍板。
方案 A（推荐，一劳永逸）：随分层改造引入 media_asset / media_attachment——内容型图（TG 独立成组）建 media_asset(kind=photo) 挂 episode；展示型图（封面/随视频）建 attachment 挂 item。代价：新表 + 存量 30 张图迁移，需停机窗口。
方案 B（最小改动）：media_item 加 parent_item_id，图片挂到所属视频，不建新表。代价小，但不解决「图集」归属，只解决「封面归属某视频」。
方案 C（不做）：维持现状，留在 2027 里程碑，本轮关闭不再调度。
请回复：BUG-119 选 A / B / C（一句即可，收到即落执行，不需你评审过程）。"""),

    (259, "3281c67", "方案评审", """现状：方向 3/4/6 已实施并验收；仅剩「方向 1 入口收敛」与「方向 2 上限数值」待你拍板（这是你档里自己写的待拍板项）。
方案 A（推荐）：保留「编辑」面板内标签区、撤独立「标签」按钮（撤前先跑 BUG-149 影响的 series-tag-edit 验收，防撤掉已验收功能）；上限取 标签数 50 / 名长 32。
方案 B：保留独立「标签」按钮、撤「编辑」内标签区；上限同上但不设数量上限（只限名长）。
方案 C：两个入口都留、只加上限（不收敛入口，仅治性能）。
请回复：BUG-259 选 A / B / C（或给出你想要的上限数值）。"""),

    (879, "b7e83ad", "方案评审", """现状：收集规则当前单关键字子串匹配；你要的「多文字 / 除外文字 / 入库归入 #标签」需先定数据模型。多方案代价不同，需你拍板。
方案 A（推荐，结构化）：新建 media_collect_rule 表，字段 keywords[] / exclude[] / target_tag；规则→标签落点显式。代价：新表 + 对话框改造 + 迁移旧规则。
方案 B（零迁移）：复用现有单字符串字段，用分隔符编码「与/非」（如 a,b|-c）。代价小但表达力弱、易与正文冲突。
方案 C（不做）：维持单关键字，本轮关闭。
请回复：BUG-879 选 A / B / C。"""),

    (894, "cae0bec", "方案评审", """现状：本机活库 896 行 file_path 实测 6 种形态混存（含测试夹具）。统一标准目录涉及一次性数据迁移（不可逆），按三分法需你拍板。
方案 A（推荐，渐进安全）：新写入一律走标准相对路径（由 download_root/library_root 派生），存量不动；读时兼容 6 形态。代价：存量仍乱但零迁移风险。
方案 B（彻底）：全量迁移到标准相对路径 + 删除绝对/别名形态，一次性数据迁移。代价：不可逆，须先备份 + 停机窗口。
方案 C（不做）：维持现状。
请回复：BUG-894 选 A / B / C（选 B 需你明确授权数据迁移）。"""),

    (895, "56b3f46", "方案评审", """现状：重复内容「清理」不删字节但删索引行，足以让图片/视频「看不见」（36 条存量失效引用）。三种修法代价与风险不同，需你拍板。
方案 A（读时过滤）：has_bytes 加磁盘 stat 校验，缺文件的不列出。代价：破坏服务端分页 offset（总数漂移），不推荐。
方案 B（自愈回写）：读到 404 即标记 is_missing 并回写库。代价：共享只读访问下写库有风险，且误判会隐藏真实文件。
方案 C（推荐，对账任务）：独立后台对账定期扫盘、比对 file_path，生成 missing 标记（不删任何索引/字节）；列为独立工作项。代价：非即时，但最稳。
请回复：BUG-895 选 A / B / C。"""),

    (896, "ff739f9", "方案评审", """现状：storage-layout.md 仍是 draft（状态「待拍板」、decided-by 空、landed-in 无）；存储模型未定，与 894/895 同源。需你拍板模型方向。
方案 A（推荐）：按草案落地「身份轴」content_hash + media_blob.refcount + 「视图轴」（剧集/图片/视频/信息分离），一次定模型、分批落地。代价大但终结反复入库/多消息组问题。
方案 B（最小）：不建 blob 层，只在 media_item 加 content_hash + 唯一约束去重；视图结构不动。代价小，但多消息组仍可能重复。
方案 C（不做）：维持 draft，本轮关闭。
请回复：BUG-896 选 A / B / C。"""),

    (897, "fb9c635", "方案评审", """现状：代理来源已查明（两套独立配置），续传与 GitHub 加速已实现但不可见/未启用；你第 N 次复报「反复提及」。代理模型 v5 已裁定（顶层全局/独立二选一），这部分不再问你。剩下两个取舍需拍板：
方案 A（推荐）：按已裁定的 v5 代理模型统一下载通道配置（去掉 tg/config.json 第二套源，统一读 [proxy]），同时把已实现的续传/GitHub 加速入口在 UI 显式呈现。代价：改配置读取链 + UI，需回归代理验收。
方案 B：只做 UI 呈现（把已实现的功能显出来），代理两套配置暂不合并。代价小，但「两套源」隐患保留。
方案 C：只合并代理配置，不做 UI 呈现。
请回复：BUG-897 选 A / B / C。"""),

    (898, "1febdd4", "方案评审", """现状：历史上一次 revert（a60e6f20）删缺陷档的同时误改 7 个功能/验收文件，导致功能回滚 + 编号漂移。防再次发生涉及流程不可逆操作，需你拍板。
方案 A（推荐，可执行门禁）：写脚本门禁——revert/teardown 类提交若同时改 docs/bugs 与 src/*/verify/*，直接 CI 拦截（check-commit-msgs 扩展）。代价：需维护脚本 + 存量违规豁免清单。
方案 B（约定）：仅规则文字强化「revert 只碰缺陷档」，无自动阻断。代价：可重犯（正是 BUG-899 指出的问题）。
方案 C（不做）：本轮关闭。
请回复：BUG-898 选 A / B / C。"""),

    (899, "eeffbe5", "方案评审", """现状：规则全是文字规约（AGENTS.md §3.1/§2/§8），没有任何门禁检查「新缺陷是否走 bugCreate」——你原话「一个不能按流程规则执行的流程有什么用」。修法代价不同，需你拍板。
方案 A（推荐，可执行门禁）：新增 check-bug-create.py，扫最近 N 个提交/新建实体，验「新增 BUG 有 git-bug 实体 + 无新增 md + fix 引号」，接进现有门禁链。代价：新脚本 + 误报豁免。
方案 B：在既有 check-bug-lifecycle.py 内加同类检查，不新增脚本。代价：耦合，但改动小。
方案 C（不做）：维持文字规约。
请回复：BUG-899 选 A / B / C。"""),

    (902, "f41d37b", "方案评审", """现状：EP 徽标只显首号（parseEpisodeHint 取第一个数字）、逐集不可编辑、追加默认跨批累加。其中「逐集可编辑」是功能范围取舍，需你拍板。
方案 A（推荐，完整）：显示层改用后端真实 slot 号（消费落位 API，不再前端猜），并开放逐集编辑；追加默认「同批续号」而非跨批累加。代价：改 parseEpisodeHint + 新增编辑入口 + 验收。
方案 B（只修显示）：徽标改真实 slot 号，逐集编辑留后续。代价小，但「可编辑」诉求未解。
方案 C（不做）：本轮关闭。
请回复：BUG-902 选 A / B / C。"""),

    (1035, "a1817c4", "方案评审", """现状：has_bytes 谓词是 file_path IS NOT NULL（缓存承诺，非盘上真有），库里有路径但盘上文件已删的条目点开 404 黑屏。你已给约束原话「①不应该是即时的，需要考虑数据和磁盘两者匹配的切入点；②确保共享访问只读，匹配点不应在读取时；③方案重新评估，能否确定？」——按此重评，你否掉了「读时过滤」，剩下的取舍需你确认。
方案 A（推荐，对账任务）：后台定时扫盘比对 file_path 与磁盘，生成 missing 标记；读取端只读该标记、不做磁盘 I/O。完全符合你「非即时 + 只读匹配点」约束。代价：非即时（首次黑屏仍可能出现，直到对账跑过）。
方案 B（手动对账命令）：提供 CLI 手动触发扫盘标记，不常驻。代价：需人工触发。
方案 C（即时读时过滤）：读取时 stat 校验——已被你约束①排除，仅列出供对照，不建议。
请回复：BUG-1035 选 A / B / C（也可确认「按 A，加初次启动即跑一次对账」）。"""),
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


Q_STATE = 'query{repository{bug(prefix:"%s"){humanId status labels{name} comments(last:50){nodes{message}}}}}'
ADD_COMMENT = ('mutation{bugAddComment(input:{prefix:"%s",message:%s})'
               '{bug{humanId comments(first:1){nodes{message}}}}}')
ADD_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:["stage:%s"],Removed:[]}){bug{humanId labels{name}}}}'
RM_LABEL = 'mutation{bugChangeLabels(input:{prefix:"%s",added:[],Removed:["stage:%s"]}){bug{humanId labels{name}}}}'


def main() -> int:
    dry = "--dry" in sys.argv
    ok = skip = fail = 0
    for n, hid, target, body in ITEMS:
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
            print(f"BUG-{n} {hid}: {cur}→{target} {'写交接单' if not has else '已有交接单'}")
            continue
        if not has:
            gql(ADD_COMMENT % (hid, json.dumps(MARK + "\n\n" + body, ensure_ascii=False)))
            back = gql('query{repository{bug(prefix:"%s"){comments(last:1){nodes{message}}}}}' % hid)
            if MARK not in back["repository"]["bug"]["comments"]["nodes"][-1]["message"]:
                print(f"BUG-{n} 评论回读失败"); fail += 1; continue
        if cur != target:
            if cur:
                gql(RM_LABEL % (hid, cur))
            gql(ADD_LABEL % (hid, target))
            back = gql(Q_STATE % hid)["repository"]["bug"]
            got = [l["name"] for l in back["labels"] if l["name"].startswith("stage:")]
            if got != [f"stage:{target}"]:
                print(f"BUG-{n} 标签回读失败 期望 {target} 实得 {got}"); fail += 1; continue
        print(f"BUG-{n} {hid} OK → stage:{target}")
        ok += 1
    print(f"\nSUMMARY ok={ok} skip={skip} fail={fail}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
