#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""git-bug 建档 / 阶段留痕的唯一入口。

为什么存在（2026-11-06 事故）：两个 `git bug bug new -F -` 后台线程挂死
3h58m、exit 255、零实体；标题把编号写在括号尾部 `(BUG-852)`，而 852 已被
eff526a 占用。手写编号 + 从 stdin 读正文 = 卡死与撞号两个错误状态都可表达。

本脚本让它们不可表达：
  1. 编号从 git-bug 全量实体标题自动取 max+1，禁止手写、自动跳过已占号；
  2. 正文走 --body-file 或直接参数，绝不从 stdin 读，不会挂住；
  3. 标题统一 `BUG-NNN: <title>`，含编号 / 括号尾部编号的旧标题直接拒绝；
  4. 按标题幂等：重跑不会造重复实体；
  5. 每次建档 / 阶段迁移都回读验证（状态 / 标签 / 正文 / 评论）；
  6. 写操作一律「发送 → 独立回读 → 断言」，mutation 响应（哪怕报错）不是
     写入结果的判据（BUG-891：`nonce is too small` 但标题已落库）。

端口不写死：webui 端口运行时漂移，`--url` 或环境变量 `GITBUG_GRAPHQL` 传入，
不把一次性会话状态写进仓库或数据。用法：

    python scripts/bug_create.py --url "$GITBUG_GRAPHQL" \
        --title "…" --body-file body.md
    python scripts/bug_create.py --url "$GITBUG_GRAPHQL" \
        --id 30df9b3 --note-file decision.md --label stage:确定
    python scripts/bug_create.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.request

# BUG-1000 事故（2026-11-14）：编号突破 999 后 `\d{3}` 认不出 4 位编号，
# max+1 永远停在 1000 ⇒ 连续建单全部撞成 `BUG-1000`（唯一性断言拦下，但实体
# 已被创建）。放宽为 3 位及以上，取号与审计对 4/5 位编号同源。
NUMBER_RE = re.compile(r"\bBUG[- ]?(\d{3,})\b")
TITLE_TEMPLATE = "BUG-{num:03d}: {title}"
ALL_BUGS = """query($after:String){repository{allBugs(first:100,after:$after){
  pageInfo{hasNextPage endCursor} nodes{humanId title status labels{name}}
}}}"""
CREATE = """mutation($title:String!,$message:String!){
  bugCreate(input:{title:$title,message:$message}){bug{humanId title status}}
}"""
# 本 webui 版本的输入字段拼作 `Removed`（大写 R）；用 `removed` 会
# GRAPHQL_VALIDATION_FAILED。阶段迁移时把旧 stage:* 标签一并摘掉。
LABELS = """mutation($prefix:String!,$added:[String!],$removed:[String!]){
  bugChangeLabels(input:{prefix:$prefix,added:$added,Removed:$removed}){
    bug{humanId labels{name}}
  }
}"""
COMMENT = """mutation($prefix:String!,$message:String!){
  bugAddComment(input:{prefix:$prefix,message:$message}){
    bug{humanId comments(last:1){nodes{message}}}
  }
}"""
READ = """query($id:String!){repository{bug(prefix:$id){
  humanId title status labels{name}
  body: comments(first:1){nodes{message}}
  last: comments(last:1){nodes{message}}
}}}"""


def gql(url: str, query: str, variables: dict) -> dict:
    """带瞬态重试：webui 在全量分页（11 页 × first:100）时偶发连接重置，
    实测 9147/12049 两个监听端口都会随机返回空 body（WinError 10054 /
    JSONDecodeError: Expecting value）。建号必须一次成功，不能因服务端抖动
    误判「实体不存在」或直接崩栈 —— 重试只读查询是安全的（mutation 不做
    自动重试，避免幂等边界外重复写入）。"""
    payload = json.dumps({"query": query, "variables": variables}).encode("utf-8")
    last: Exception | None = None
    for attempt in range(6):
        try:
            req = urllib.request.Request(
                url, data=payload, headers={"Content-Type": "application/json"}
            )
            # 先 read() 到完整 bytes 再 loads：json.load(response) 是流式读，
            # webui 重置时会在半截 JSON 上报 Expecting value，重试才能覆盖。
            raw = urllib.request.urlopen(req, timeout=60).read()
            out = json.loads(raw)
        except Exception as e:  # 瞬态重置 / JSON 截断：只读查询，重试安全
            last = e
            if attempt < 5:
                time.sleep(0.5 * (attempt + 1))
                continue
            raise
        if out.get("errors"):
            raise RuntimeError(str(out["errors"])[:600])
        return out["data"]
    raise last  # pragma: no cover - 循环内必返回或抛


def entities(url: str) -> list[dict]:
    rows: list[dict] = []
    after = None
    for _ in range(20):
        data = gql(url, ALL_BUGS, {"after": after})["repository"]["allBugs"]
        rows += data["nodes"]
        if not data["pageInfo"]["hasNextPage"]:
            break
        after = data["pageInfo"]["endCursor"]
    return rows


def numbered(titles: list[str]) -> list[int]:
    out = []
    for t in titles:
        out += [int(m) for m in NUMBER_RE.findall(t)]
    return out


def next_bug_id(titles: list[str]) -> int:
    """唯一取号规则：全量实体里最大编号 +1；空仓从 1 起。"""
    nums = numbered(titles)
    return max(nums) + 1 if nums else 1


def number_owners(titles: list[str]) -> tuple[dict[int, list[int]], int]:
    """Leading BUG-NNN -> occurrence list, plus the count of unnumbered titles.

    Pure function so the audit assertion can be proven to have teeth (BUG-881).
    """
    by: dict[int, list[int]] = {}
    no_num = 0
    for idx, title in enumerate(titles):
        m = re.match(r"\s*BUG[- ]?(\d{3,})\b", title or "")
        if m:
            by.setdefault(int(m.group(1)), []).append(idx)
        else:
            no_num += 1
    return by, no_num


def validate_title(title: str) -> bool:
    """拒绝手写编号（含 `(BUG-852)` 这种括号尾部写法）。"""
    return bool(title.strip()) and not NUMBER_RE.search(title)


# BUG-873 死BUG根因（2026-11-16 用户裁定）：git-bug 里图片只是 [imageN] 占位符，
# 消息原文一丢就永久不可追溯。建档时必须把图片内容转成文字写进现象。
PHEN_RE = re.compile(r"^##\s*现象\s*\n(.*?)(?=^## |\Z)", re.M | re.S)
IMG_PLACEHOLDER_RE = re.compile(
    r"\[image\d+\]|见截图|见图|截图见|\[图片\]|见附件", re.I)
CONCRETE_RE = re.compile(
    r"搜索框|按钮|下拉|输入|控件|菜单|标签|弹窗|列表|卡片|图标|侧栏|面板"
    r"|无反应|报错|错位|缺失|不显示|消失|重叠|截断"
    r"|BUG-\d+|历史编号|编号未提供|placeholder", re.I)
UNRESOLVED_RE = re.compile(
    r"具体控件(?:未知|未暴露|待定位|不清楚)|无法(?:看到|确定|定位|从档内)"
    r"|截图裁剪未暴露", re.I)
# BUG-964（2026-11-16）：范围词空壳（「规则加强」）无具体控件状态 = 死BUG源头。
# 若用户当下确实只给范围词，必须写 `## 待补资料清单` 安排补充，否则建号即拒。
SCOPE_WORD_RE = re.compile(
    r"(?:规则)?加强|(?:规则)?优化|改进|完善|增强|梳理"
    r"|处理一下|看看|研究一下|待定|再说", re.I)
CONCRETE_PHEN_RE = re.compile(
    r"搜索框|按钮|下拉|输入|控件|菜单|标签|弹窗|列表|卡片|图标|侧栏|面板|窗口"
    r"|无反应|报错|错位|缺失|不显示|消失|重叠|截断|失败|异常|卡死"
    r"|BUG-\d+|历史编号|placeholder|[:：]\s*\S|\d+\s*(?:秒|ms|条|个|次)", re.I)
PENDING_LIST_RE = re.compile(r"^##\s*待补资料清单", re.M)
PHEN_MIN_CHARS = 40

# BUG-1088（2026-11-19 用户裁定）：首报必须写清「种属」——层（前端/后端/都有）、
# 域（模块/共通/交互）、页面、位置（含布局/坐标）。否则读到档的人无法判断
# 分析是否落错层/落错组件，正是用户说的「这样才能知道是否分析错误」。
TAXONOMY_RE = re.compile(r"^##\s*首报种属\s*\n(.*?)(?=^## |\Z)", re.M | re.S)
TAXONOMY_DIMS = ("层", "域", "页面", "位置")


def validate_taxonomy(body: str) -> tuple[bool, str]:
    m = TAXONOMY_RE.search(body)
    if not m:
        return False, "missing '## 首报种属' section (BUG-1088)"
    seg = m.group(1)
    missing = [d for d in TAXONOMY_DIMS if not re.search(rf"^-\s*{d}[:：]", seg, re.M)]
    if missing:
        return False, "'## 首报种属' missing dimensions: " + ",".join(missing)
    return True, ""


# 检查清单口径演进（只记录事实，不把旧口径强加给新单）：
#   v1 BUG-1337：逐分支清单；v2 BUG-1339：可勾选；v3 BUG-1346：被用户判「四不像」撤回；
#   v4 BUG-1347（2026-12-10 19:14 用户裁定）：确认前/确认后是**同一个检查项的两个时点**，
#     不是两个签字人、不是自检与验收。确认前 = 修复前状态，确认后 = 修复后状态，
#     各自单选 OK/NG。确认前 NG 的行本身就是修复项，不需要另设 NG 段或出口说明；
#     确认前 OK 的行本来正确，无需修改；确认后 OK/NG 就是检查结果，不假定全 OK。
#   v4 不派生整单结论、不设自签禁令、不要求额外 NG 章节 —— 那些都是实现方自行叠加的机制。
CHECKLIST_RE = re.compile(r"^##\s*检查清单\s*\n(.*?)(?=^## |\Z)", re.M | re.S)
CHECKLIST_COLS_V1 = ("分支", "做什么", "怎么检查", "通过判据")
CHECKLIST_COLS_V2 = ("分支", "做什么", "怎么检查", "通过判据", "确认前", "确认后", "证据")
CHECKLIST_V2_FROM = 1339
# BUG-1346（2026-12-10 19:02 用户裁定）：v2 的 `☐OK ☐NG` 两个未判单元格是伪勾选，
# 读表人无法回答「到底确认了没有 / 是 OK 还是 NG」。v3 拆开三件事：
#   · 确认前 / 确认后 = 纯复选框（☐ 或 ☑），只表达「谁已经确认」；
#   · 结果 = 唯一判定（OK / NG / 未判），一行一个值，禁止双选项并置；
#   · `## 清单结论` = 由全部行派生的整单终态（待确认 / NG 退回 / 已确认通过）。
CHECKLIST_COLS_V3 = ("分支", "做什么", "怎么检查", "通过判据", "确认前", "确认后", "结果", "证据")
CHECKLIST_V3_FROM = 1346
CONFIRM_BOX_RE = re.compile(r"^[☐☑]$")
RESULT_OK = {"OK", "☑OK", "✓OK"}
RESULT_NG = {"NG", "☑NG", "✗NG"}
CONCLUSION_RE = re.compile(r"^-\s*清单结论\s*[:：]\s*(待确认|NG\s*退回|已确认通过)\s*$", re.M)
CHECKLIST_COLS_V4 = ("分支", "做什么", "怎么检查", "确认前", "确认后", "证据")
CHECKLIST_V4_FROM = 1347
VERDICT_RE = re.compile(r"^(OK|NG|☑OK|☑NG|✓OK|✗NG|未判)$", re.I)
CHECKLIST_ROW_RE = re.compile(r"^C\d+$")
BOX_RE = re.compile(r"([☐☑])\s*(OK|NG)", re.I)
NG_SECTION_RE = re.compile(r"^##\s*限制与\s*NG\s*\n(.*?)(?=^## |\Z)", re.M | re.S)
NG_EXIT_RE = re.compile(r"新\s*BUG|新方案|复测|BUG-\d+")
EVIDENCE_EMPTY = {"", "—", "-", "无", "待", "待补", "TBD"}
# BUG-1343（2026-12-10）：状态类判断必须先做「写入 / 读取 / 提交派生」三查。
# 根因：我曾把只用于展示的 probes.status 当成决策状态，虚构「双写冲突」，
# 再提出第三态 decision，反而制造了用户否决的 NG 态。判据不靠自觉，靠建号拒收。
STATE_CLAIM_RE = re.compile(r"状态位|双写|唯一性|状态冲突|同一状态|selected|probes|第三态|三态")
TRIAD_RE = re.compile(r"^##\s*状态三查\s*\n(.*?)(?=^## |\Z)", re.M | re.S)
TRIAD_COLS = ("字段", "写入点", "读取点", "提交派生")
LOC_RE = re.compile(r"[\w./-]+\.(?:tsx|ts|rs|py):\d+")


def validate_state_triad(body: str, number: int | None) -> tuple[bool, str]:
    """状态类正文缺 `## 状态三查` 即拒收（v2 起，BUG-1343）。

    判据取自 `docs/rules/interaction-change-gate.md §2 闸 4`：
    写入点与提交派生必须给 file:line；只有写入、无决策读取的字段不是决策状态。
    """
    if number is not None and number < CHECKLIST_V2_FROM:
        return True, ""
    if not STATE_CLAIM_RE.search(body):
        return True, ""
    sec = TRIAD_RE.search(body)
    if not sec:
        return False, ("状态类判断缺 '## 状态三查' 表（字段/写入点/读取点/提交派生）"
                       "—— 不得只凭界面字面判状态冲突")
    head, rows = [], []
    for line in sec.group(1).splitlines():
        s = line.strip()
        if not s.startswith("|"):
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        if not head:
            head = cells
            continue
        if cells and all((not c) or set(c) <= set("-: ") for c in cells):
            continue
        if cells and cells[0]:
            rows.append(cells)
    if not head or not all(any(c in h for h in head) for c in TRIAD_COLS):
        return False, ("'## 状态三查' 缺列: " + ",".join(TRIAD_COLS))
    if not rows:
        return False, "'## 状态三查' 无字段行"
    for i, cells in enumerate(rows, 1):
        for col in TRIAD_COLS[1:]:
            idx = next((j for j, h in enumerate(head) if col in h), None)
            cell = cells[idx] if idx is not None and idx < len(cells) else ""
            if not cell:
                return False, f"'## 状态三查' 第 {i} 行 {col} 为空"
        for col in ("写入点", "提交派生"):
            idx = next((j for j, h in enumerate(head) if col in h), 0)
            cell = cells[idx] if idx < len(cells) else ""
            # 明确声明「无决策读取 / 不进提交集」是合法结论，但必须写明，不能留空或含糊。
            if col == "提交派生" and re.match(r"^(无|不进提交集)", cell):
                continue
            if not LOC_RE.search(cell):
                return False, (f"'## 状态三查' 第 {i} 行 {col} 缺 file:line 证据: {cell[:60]}")
    return True, ""
SUCCESS_BRANCH_RE = re.compile(r"成功|命中|正常|连续|连贯|匹配成功|原序", re.I)
FAILURE_BRANCH_RE = re.compile(r"失败|异常|歧义|错误|断开|分割|不连续|空|NG|阻断|撞号", re.I)
BOUNDARY_BRANCH_RE = re.compile(r"边界|组合|叠加|跨组|区间|上限|极值|手改|回归", re.I)


def parse_boxes(cell: str) -> str | None:
    """把勾选单元格解析成 ''（未判）/ 'OK' / 'NG'；语法非法返回 None。

    合法形态：`☐OK ☐NG`（未判）、`☑OK`、`☑OK ☐NG`、`☐OK ☑NG`。
    至少出现一个勾选框，且最多一个被勾 —— `☑OK ☑NG` 与裸 `OK` / `PASS` 都非法。
    """
    toks = BOX_RE.findall(cell or "")
    if not toks:
        return None
    checked = [v.upper() for b, v in toks if b == "☑"]
    if len(checked) > 1:
        return None
    return checked[0] if checked else ""


def validate_checklist_v4(rows: list[list[str]], cell_of) -> tuple[bool, str]:
    """v4：确认前/确认后 = 同一检查项的修复前 / 修复后状态，各单选 OK/NG。

    不派生整单结论、不设自签禁令、不要求 NG 出口 —— 用户裁定那些都是自行叠加的机制。
    """
    for i, cells in enumerate(rows, 1):
        for col in ("确认前", "确认后"):
            v = cell_of(cells, col).strip()
            if not VERDICT_RE.fullmatch(v):
                return False, ("'## 检查清单' C%d %s 必须是单一 OK / NG（或勾选形态）；"
                               "禁止 ☐OK ☐NG 双选项并置" % (i, col))
    return True, ""


def validate_checklist_v3(body: str, rows: list[list[str]], cell_of,
                          ng_sec: re.Pattern, ng_exit: re.Pattern) -> tuple[bool, str]:
    """v3 清单：确认前/后是纯复选框，结果是唯一值，整单结论由行派生。

    回答三个基础问题：确认了没有（两列复选框）/ 是 OK 还是 NG（单一结果列）/
    整单什么态（`## 清单结论` 派生行）。禁止 `☐OK ☐NG` 这种双未判伪勾选。
    """
    results: list[str] = []
    posts: list[str] = []
    for i, cells in enumerate(rows, 1):
        pre = cell_of(cells, "确认前").strip()
        post = cell_of(cells, "确认后").strip()
        raw = cell_of(cells, "结果").strip()
        if not CONFIRM_BOX_RE.fullmatch(pre):
            return False, ("'## 检查清单' C%d 确认前 只能是 ☐ 或 ☑（谁自检）" % i)
        if not CONFIRM_BOX_RE.fullmatch(post):
            return False, ("'## 检查清单' C%d 确认后 只能是 ☐ 或 ☑（谁验收）" % i)
        if post == "☑":
            return False, ("'## 检查清单' C%d 确认后 建档时必须为 ☐"
                           "—— 用户未验收，AI 不得代签" % i)
        if raw in RESULT_OK:
            result = "OK"
        elif raw in RESULT_NG:
            result = "NG"
        elif raw == "未判":
            result = "未判"
        else:
            return False, ("'## 检查清单' C%d 结果 必须是 OK / NG / 未判 单一值；"
                           "禁止 ☐OK ☐NG 双选项并置（无人能读出结论）" % i)
        if result == "OK" and pre != "☑":
            return False, ("'## 检查清单' C%d 结果 OK 但确认前为 ☐"
                           "—— 未自检就判通过" % i)
        if result == "OK" and cell_of(cells, "证据").strip() in EVIDENCE_EMPTY:
            return False, ("'## 检查清单' C%d 结果 OK 但证据为空" % i)
        results.append(result)
        posts.append(post)

    ng_rows = [i for i, r in enumerate(results, 1) if r == "NG"]
    if ng_rows:
        sec = ng_sec.search(body)
        if not sec:
            return False, ("'## 检查清单' 结果 NG（%s）但缺 '## 限制与 NG' 段"
                           % ",".join("C%d" % i for i in ng_rows))
        for i in ng_rows:
            line = next((l for l in sec.group(1).splitlines()
                         if re.match(r"^-\s*C%d\b" % i, l.strip())), "")
            if not line:
                return False, "'## 限制与 NG' 缺 C%d 的处置行" % i
            if not ng_exit.search(line):
                return False, "'## 限制与 NG' C%d 未给出口（新 BUG / 新方案 / 复测）" % i

    if "NG" in results:
        expected = "NG 退回"
    elif all(r == "OK" for r in results) and all(p == "☑" for p in posts):
        expected = "已确认通过"
    else:
        expected = "待确认"
    m = CONCLUSION_RE.search(body)
    if not m:
        return False, ("缺 '- 清单结论: 待确认|NG 退回|已确认通过' 行"
                       "—— 清单必须给出整单终态，不能让人猜")
    got = re.sub(r"\s+", "", m.group(1))
    if got != re.sub(r"\s+", "", expected):
        return False, ("'清单结论: %s' 与逐行派生值 %s 不一致" % (got, expected))
    return True, ""


def validate_checklist(body: str, number: int | None = None) -> tuple[bool, str]:
    """拒绝无逐分支检查清单的 BUG 正文；返回 (ok, reason)。

    `number < CHECKLIST_V2_FROM`（含 None 以外的小号）走旧四列口径；
    否则要求 `确认前` / `确认后` / `证据` 三列 + 勾选语法 + NG 出口。
    """
    m = CHECKLIST_RE.search(body)
    if not m:
        return False, "missing '## 检查清单' section (BUG-1337)"
    v4 = number is None or number >= CHECKLIST_V4_FROM
    v3 = not v4 and number is not None and number >= CHECKLIST_V3_FROM
    v2 = not v4 and not v3 and (number is None or number >= CHECKLIST_V2_FROM)
    cols = (CHECKLIST_COLS_V4 if v4 else CHECKLIST_COLS_V3 if v3
            else CHECKLIST_COLS_V2 if v2 else CHECKLIST_COLS_V1)
    head: list[str] = []
    rows: list[list[str]] = []
    for line in m.group(1).splitlines():
        s = line.strip()
        if not s.startswith("|"):
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        if not head:
            head = cells
            continue
        if cells and all((not c) or set(c) <= set("-: ") for c in cells):
            continue  # 分隔行 |---|---|
        if cells and CHECKLIST_ROW_RE.fullmatch(cells[0]):
            rows.append(cells)
    if not head or not all(any(col in h for h in head) for col in cols):
        return False, ("'## 检查清单' missing columns: " + ",".join(cols))
    if len(rows) < 3:
        return False, f"'## 检查清单' has {len(rows)} branches (< 3)"

    def cell_of(cells: list[str], col: str) -> str:
        idx = next((j for j, h in enumerate(head) if col in h), None)
        return cells[idx] if idx is not None and idx < len(cells) else ""

    for i, cells in enumerate(rows, 1):
        if cells[0] != "C%d" % i:
            return False, "'## 检查清单' row numbering broken: %r != C%d" % (cells[0], i)
        for col in cols[1:]:
            if not cell_of(cells, col):
                return False, "'## 检查清单' C%d empty cell: %s" % (i, col)

    text = " ".join(" ".join(c) for c in rows)
    for name, rx in (("success", SUCCESS_BRANCH_RE),
                     ("failure", FAILURE_BRANCH_RE),
                     ("boundary", BOUNDARY_BRANCH_RE)):
        if not rx.search(text):
            return False, "'## 检查清单' has no %s branch" % name

    if v4:
        return validate_checklist_v4(rows, cell_of)
    if v3:
        return validate_checklist_v3(body, rows, cell_of, NG_SECTION_RE, NG_EXIT_RE)

    if not v2:
        return True, ""

    ng_rows: list[int] = []
    for i, cells in enumerate(rows, 1):
        pre = parse_boxes(cell_of(cells, "确认前"))
        post = parse_boxes(cell_of(cells, "确认后"))
        if pre is None:
            return False, ("'## 检查清单' C%d 确认前 勾选非法（须 ☐OK ☐NG / ☑OK / ☑NG）" % i)
        if post is None:
            return False, ("'## 检查清单' C%d 确认后 勾选非法（须 ☐OK ☐NG / ☑OK / ☑NG）" % i)
        if post:
            return False, ("'## 检查清单' C%d 确认后 必须未判定（☐OK ☐NG）"
                           "—— 用户验收前 AI 不得自签" % i)
        if pre == "OK" and cell_of(cells, "证据").strip() in EVIDENCE_EMPTY:
            return False, ("'## 检查清单' C%d 勾了 ☑OK 但证据为空"
                           "—— 无证据的通过等于假定通过" % i)
        if pre == "NG":
            ng_rows.append(i)

    if ng_rows:
        sec = NG_SECTION_RE.search(body)
        if not sec:
            return False, ("'## 检查清单' 有 ☑NG（%s）但缺 '## 限制与 NG' 段"
                           % ",".join("C%d" % i for i in ng_rows))
        body_txt = sec.group(1)
        for i in ng_rows:
            line = next((l for l in body_txt.splitlines()
                         if re.match(r"^-\s*C%d\b" % i, l.strip())), "")
            if not line:
                return False, ("'## 限制与 NG' 缺 C%d 的处置行（- C%d NG → 新 BUG/新方案/复测）"
                               % (i, i))
            if not NG_EXIT_RE.search(line):
                return False, ("'## 限制与 NG' C%d 未给出口（新 BUG 编号 / 新方案 / 复测条件）" % i)
    return True, ""


def validate_body(body: str, number: int | None = None) -> tuple[bool, str]:
    """拒绝空壳现象：无 ## 现象 / 图片占位无文字转述 / 自认关键信息未转述。

    返回 (ok, reason)。只校验建号正文；阶段追加 note 不走此校验。
    """
    if not body.strip():
        return False, "empty body (self-contained body is mandatory)"
    m = PHEN_RE.search(body)
    if not m:
        return False, "missing '## 现象' section"
    phen = m.group(1).strip()
    # BUG-964: 用户当下只给范围词时，写全 `## 待补资料清单` 是合法索取流程，
    # 不受现象字数门槛约束（清单本身就是「已知信息不全、待补」的显式声明）。
    if len(phen) < PHEN_MIN_CHARS and not PENDING_LIST_RE.search(body):
        return False, f"'## 现象' too thin ({len(phen)} < {PHEN_MIN_CHARS} chars)"
    if UNRESOLVED_RE.search(phen):
        return False, "'## 现象' declares key info unresolved (dead-BUG precursor)"
    if IMG_PLACEHOLDER_RE.search(phen):
        stripped = IMG_PLACEHOLDER_RE.sub("", phen).strip()
        if len(stripped) < PHEN_MIN_CHARS or not CONCRETE_RE.search(stripped):
            return False, ("image placeholder without concrete text transcription "
                           "(control name + state + BUG number required)")
    # BUG-964: range-word-only phenomenon (e.g. "规则加强") with no concrete
    # control/state and no `## 待补资料清单` = dead-BUG precursor; reject at creation.
    if SCOPE_WORD_RE.search(phen) and not CONCRETE_PHEN_RE.search(phen):
        if not PENDING_LIST_RE.search(body):
            return False, ("range-word-only phenomenon without concrete control/state "
                           "and without '## 待补资料清单' (dead-BUG precursor, BUG-964)")
    # BUG-1088：种属四维缺一即拒（建档时写清，事后才补等于没记录）。
    ok_tax, why_tax = validate_taxonomy(body)
    if not ok_tax:
        return False, why_tax
    # BUG-1337：逐分支检查清单，与现象/种属同级强制（缺一即拒建档）。
    ok_cl, why_cl = validate_checklist(body, number)
    if not ok_cl:
        return False, why_cl
    ok_tri, why_tri = validate_state_triad(body, number)
    if not ok_tri:
        return False, why_tri
    return True, ""


def compose_title(num: int, title: str) -> str:
    return TITLE_TEMPLATE.format(num=num, title=title.strip())


def read_back(url: str, hid: str) -> dict:
    return gql(url, READ, {"id": hid})["repository"]["bug"]


class WriteNotVerified(RuntimeError):
    """An independent read-back contradicts the intended git-bug write."""


def assert_write(read: dict, *, title: str | None = None,
                 label: str | None = None,
                 note_contains: str | None = None) -> dict:
    """BUG-891: the ONLY truth about a write is the entity read back.

    `bugSetTitle` on old entities returns `nonce is too small` while the write
    has actually landed. Asserting against the entity makes "error response but
    landed" and "success response but not landed" both impossible to misreport.
    """
    if title is not None and read.get("title") != title:
        raise WriteNotVerified("title read-back mismatch: got=%r expected=%r"
                               % (read.get("title"), title))
    if label is not None:
        names = [x["name"] for x in read.get("labels", [])]
        if label not in names or any(n.startswith("stage:") and n != label
                                     for n in names):
            raise WriteNotVerified("label read-back mismatch: got=%r expected=%r"
                                   % (names, label))
    if note_contains is not None:
        nodes = (read.get("last") or {}).get("nodes", [])
        if not nodes or note_contains not in nodes[0]["message"]:
            raise WriteNotVerified("comment read-back mismatch: last=%r expected_contains=%r"
                                   % (nodes[0]["message"][:80] if nodes else None,
                                      note_contains[:80]))
    return read


def verify_write(mutation_error: str | None, read: dict, *, title: str | None = None,
                 label: str | None = None,
                 note_contains: str | None = None) -> dict:
    """Pure outcome decision: the mutation response is evidence, never the verdict."""
    try:
        return assert_write(read, title=title, label=label,
                            note_contains=note_contains)
    except WriteNotVerified as exc:
        raise WriteNotVerified("%s; mutation_error=%s" % (exc, mutation_error)) from exc


def write_and_verify(url: str, query: str, variables: dict, hid: str, *,
                     title: str | None = None, label: str | None = None,
                     note_contains: str | None = None) -> dict:
    """Send a git-bug write, then decide the outcome by an independent read-back."""
    err = None
    try:
        gql(url, query, variables)
    except Exception as exc:  # a reported error may still have landed (BUG-891)
        err = str(exc)
    return verify_write(err, read_back(url, hid), title=title, label=label,
                        note_contains=note_contains)


def label_delta(current: list[str], target: str) -> tuple[list[str], list[str]] | None:
    """返回 (added, removed)；无需改动时返回 None。

    2026-11-06 实证：目标标签已在、又没有旧标签时仍发 `bugChangeLabels`，
    本 webui 版本会回 `no label added or removed` 并把整个阶段留痕中断
    （评论根本没写出去）。让「无变化」这个状态不可表达成一次写操作。
    """
    old = [x for x in current if x.startswith("stage:") and x != target]
    added = [] if target in current else [target]
    if not added and not old:
        return None
    return added, old


def stage(url: str, hid: str, label: str | None, note: str | None) -> dict:
    if label:
        cur = [x["name"] for x in read_back(url, hid)["labels"]]
        delta = label_delta(cur, label)
        if delta:
            added, old = delta
            write_and_verify(url, LABELS,
                             {"prefix": hid, "added": added, "removed": old},
                             hid, label=label)
    marker = note[:80] if note else None
    if note:
        write_and_verify(url, COMMENT, {"prefix": hid, "message": note},
                         hid, note_contains=marker)
    return assert_write(read_back(url, hid), label=label, note_contains=marker)


def create(url: str, title: str, body: str, label: str | None) -> dict:
    if not validate_title(title):
        raise SystemExit("REJECT: title must not contain a BUG-NNN number; "
                         "the number is assigned from live git-bug state")
    ok, why = validate_body(body)
    if not ok:
        raise SystemExit("REJECT: " + why)
    rows = entities(url)
    num = next_bug_id([r["title"] for r in rows])
    composed = compose_title(num, title)
    hit = next((r for r in rows if r["title"] == composed), None)
    if hit:
        hid = hit["humanId"]
        print("EXISTS(idempotent)", hid, composed)
    else:
        created = gql(url, CREATE, {"title": composed, "message": body})[
            "bugCreate"
        ]["bug"]
        hid = created["humanId"]
        print("CREATED", hid, created["status"], composed)
    # BUG-881: a number must resolve to exactly one entity. Read the live state
    # back after every create / idempotent hit; a collision is a hard failure,
    # never a silently accepted duplicate number.
    owners = [r["humanId"] for r in entities(url)
              if re.match(r"^BUG-%03d\b" % num, r["title"] or "")]
    if owners != [hid]:
        raise RuntimeError("BUG-%03d is not unique after create: owners=%s expected=%s"
                           % (num, owners, hid))
    read = stage(url, hid, label or "stage:分析", None)
    return {"humanId": hid, "number": num, "title": read["title"],
            "status": read["status"], "labels": [x["name"] for x in read["labels"]],
            "body_len": len(read["body"]["nodes"][0]["message"])
            if read["body"]["nodes"] else 0}


def self_test() -> int:
    vb = lambda b: validate_body(b, 1338)  # noqa: E731 - 存量口径夹具
    checks = 0
    failed = []

    def check(name: str, cond: bool) -> None:
        nonlocal checks
        checks += 1
        if not cond:
            failed.append(name)
        print(("PASS " if cond else "FAIL ") + name)

    def raises(fn) -> bool:
        try:
            fn()
            return False
        except WriteNotVerified:
            return True

    check("T1 852 被占 ⇒ 自动顺延 853",
          next_bug_id(["BUG-852: 批量入库季/集"]) == 853)
    check("T2 853/854 已建 ⇒ 下一个取 855",
          next_bug_id(["BUG-853: 代理码流", "BUG-854: PV/PT"]) == 855)
    check("T3 无编号仓从 1 起", next_bug_id([]) == 1)
    check("T4 重复号不影响取号（只看最大值）",
          next_bug_id(["BUG-841: a", "BUG-841: b", "BUG-852: c"]) == 853)
    check("T5 拒绝括号尾部编号 `…(BUG-852)`",
          not validate_title("代理流编码按分辨率分级码率上限(BUG-852)"))
    check("T6 拒绝标题前缀手写编号", not validate_title("BUG-853: xxx"))
    check("T7 接受无编号标题", validate_title("入库 PV/PT/花絮缺第一等字段"))
    check("T8 标题模板为 `BUG-NNN: title`",
          compose_title(853, "代理码流") == "BUG-853: 代理码流")
    check("T9 正则能抓到空格写法 `BUG 852`",
          numbered(["BUG 852: x"]) == [852])
    # 反向证伪：装回「手写固定编号」的旧实现，必与自动取号结果冲突。
    legacy_next_bug_id = lambda titles: 852  # noqa: E731 - 旧实现
    check("T10 反向证伪：装回固定 852 旧实现必判错",
          legacy_next_bug_id(["BUG-852: 已被占用"]) != next_bug_id(
              ["BUG-852: 已被占用"]))
    # 反向证伪：装回「不校验手写编号」的旧实现，括号尾部编号必被放过。
    legacy_validate_title = lambda t: bool(t.strip())  # noqa: E731
    check("T11 反向证伪：旧校验会放过 `(BUG-852)`",
          legacy_validate_title("代理流(BUG-852)") is True
          and validate_title("代理流(BUG-852)") is False)
    # 脚本自身不得出现端口常量（webui 端口漂移，禁止把会话状态写进数据）。
    # 用正则而非字面数字，避免自检把自己的判据当成命中（自指陷阱）。
    src = open(__file__, encoding="utf-8").read()
    check("T12 脚本无硬编码 webui 端口",
          not re.search(r"127\.0\.0\.1:\d{4,5}", src)
          and not re.search(r":\s*\d{4,5}\b", src))
    check("T13 目标标签已在且无旧标签 ⇒ 不发写操作",
          label_delta(["stage:分析", "bug"], "stage:分析") is None)
    check("T14 有旧阶段标签 ⇒ 必须发 added/removed",
          label_delta(["stage:记录", "stage:分析"], "stage:确定")
          == (["stage:确定"], ["stage:记录", "stage:分析"]))
    check("T15 标签不在但无旧标签 ⇒ 只加不删",
          label_delta([], "stage:分析") == (["stage:分析"], []))
    # BUG-881: duplicate leading numbers must be detectable, not silently green.
    by, unnumbered = number_owners(
        ["BUG-841: a", "BUG-841: b", "BUG-842: c", "no number", "BUG-842: d"])
    check("T16 重复前缀编号可被检出", len(by[841]) == 2 and len(by[842]) == 2)
    check("T17 无编号标题单独计数", unnumbered == 1)
    legacy_number_owners = lambda titles: ({}, 0)
    legacy_by, _ = legacy_number_owners(["BUG-841: a", "BUG-841: b"])
    check("T18 反向证伪：忽略重复的旧实现必被抓出",
          not legacy_by.get(841) and len(by[841]) == 2)
    # BUG-873: 空壳现象必须建不了号（图片占位无文字转述 = 死BUG源头）。
    shell_873 = ("## 现象\n用户原话：「3.[image2] 问题严重提过BUG，未修复。」"
                 "截图裁剪未暴露具体控件，无法从档内定位。\n## 根因\n待定。")
    good = ("## 现象\n用户报告：媒体库工具条搜索框「搜索标题...」输入后无反应，"
            "排序按钮点击不生效；用户称此前提过严重BUG（编号未提供）。"
            "复现：打开媒体库→输入关键词→界面无结果。\n"
            "## 首报种属\n- 层：前端\n- 域：模块\n- 页面：媒体库\n- 位置：工具条搜索框\n"
            "## 检查清单\n"
            "| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 证据 |\n"
            "|---|---|---|---|---|---|\n"
            "| C1 | 搜索命中成功 | 输入已有标题 | 真栈输入后读列表 | 返回该条 | t1 |\n"
            "| C2 | 搜索失败空结果 | 输入不存在词 | 真栈输入后读列表 | 空态可见 | t2 |\n"
            "| C3 | 边界：清空回退 | 退格清空搜索框 | 真栈读列表 | 恢复全量 | t3 |\n"
            "## 根因\n待查。")
    check("T19 拒绝无 ## 现象", vb("只有正文无章节")[0] is False)
    check("T20 拒绝图片占位+自认未转述（873 原型）",
          vb(shell_873)[0] is False)
    check("T21 接受含控件/状态/编号的完整现象", vb(good)[0] is True)
    legacy_validate_body = lambda b: bool(b.strip())  # noqa: E731 - 旧实现只查非空
    check("T22 反向证伪：旧校验会放过 873 空壳现象",
          legacy_validate_body(shell_873) is True
          and vb(shell_873)[0] is False)
    # BUG-964: 范围词空壳必须建不了号；写了待补清单的放行。
    shell_964 = ("## 现象\n用户要求「缓存入库 规则加强」。\n"
                 "## 诊断\n加强项需用户拍板。")
    with_list_964 = ("## 现象\n用户要求「缓存入库 规则加强」。\n"
                     "## 待补资料清单\n1. 具体到哪个控件；2. 异常态；3. 历史编号。\n"
                     "## 首报种属\n- 层：后端\n- 域：模块\n- 页面：TG 入库\n- 位置：规则列表\n"
                     "## 检查清单\n| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 证据 |\n"
                     "|---|---|---|---|---|---|\n"
                     "| C1 | 规则命中成功 | 补资料后重判 | 真栈入库 | 按标题落位 | 待补 |\n"
                     "| C2 | 规则失败空结果 | 构造无归档键 | 真栈提交 | 阻断并提示 | 待补 |\n"
                     "| C3 | 边界：区间叠加手改 | 区间+手改 | 真栈落位 | 无撞号 | 待补 |\n")
    check("T23 拒绝范围词空壳（964 原型）", vb(shell_964)[0] is False)
    check("T24 接受范围词+待补资料清单", vb(with_list_964)[0] is True)
    check("T25 反向证伪：旧校验会放过 964 范围词空壳",
          legacy_validate_body(shell_964) is True
          and vb(shell_964)[0] is False)
    # BUG-1088: 种属四维缺一即拒；旧校验（无种属段）必须被反向证伪。
    no_tax = good.replace("## 首报种属\n- 层：前端\n- 域：模块\n- 页面：媒体库\n- 位置：工具条搜索框\n", "")
    missing_dim = good.replace("- 位置：工具条搜索框\n", "")
    check("T27 拒绝无种属段的首报", vb(no_tax)[0] is False)
    check("T28 拒绝种属缺「位置」维度", vb(missing_dim)[0] is False)
    check("T29 反向证伪：旧校验会放过无种属首报",
          legacy_validate_body(no_tax) is True and vb(no_tax)[0] is False)
    # BUG-891: a mutation error is not the verdict; the read-back entity is.
    good = {"humanId": "abc1234", "title": "BUG-891: 写后回读", "status": "OPEN",
            "labels": [{"name": "stage:验证"}],
            "last": {"nodes": [{"message": "## 处置证据：写入已落库"}]}}
    check("T19 回读标题不符 ⇒ 写入判定失败",
          raises(lambda: verify_write(None, dict(good, title="BUG-891: 旧标题"),
                                      title="BUG-891: 写后回读")))
    check("T20 mutation 报错但回读已达目标 ⇒ 判定成功",
          verify_write("nonce is too small", good,
                       title="BUG-891: 写后回读", label="stage:验证",
                       note_contains="## 处置证据")["humanId"] == "abc1234")
    check("T21 mutation 报错且回读未达目标 ⇒ 判定失败（不吞真实失败）",
          raises(lambda: verify_write("nonce is too small",
                                      dict(good, title="BUG-891: 旧标题"),
                                      title="BUG-891: 写后回读")))
    check("T22 回读标签残留旧 stage ⇒ 判定失败",
          raises(lambda: verify_write(None,
                                      dict(good, labels=[{"name": "stage:分析"},
                                                         {"name": "stage:验证"}]),
                                      label="stage:验证")))
    legacy_verify = lambda err, read: None if err else read  # noqa: E731
    check("T23 反向证伪：只看响应的旧实现把已落库的写入误判为失败",
          legacy_verify("nonce is too small", good) is None
          and verify_write("nonce is too small", good,
                           title="BUG-891: 写后回读")["humanId"] == "abc1234")
    # BUG-1000 事故：编号突破 999 后旧 `\d{3}` 认不出 4 位，max+1 恒为 1000。
    check("T24 4 位编号可继续取号",
          next_bug_id(["BUG-999: a", "BUG-1000: b"]) == 1001)
    check("T25 number_owners 能识别 4 位编号",
          number_owners(["BUG-999: a", "BUG-1000: b"])[0].get(1000) == [1])
    legacy_numbered = lambda titles: [int(x) for x in re.findall(r"\bBUG[- ]?(\d{3})\b", " ".join(titles))]
    check("T26 反向证伪：旧 3 位正则漏掉 1000 会停滞在 1000",
          max(legacy_numbered(["BUG-999: a", "BUG-1000: b"])) + 1 == 1000
          and next_bug_id(["BUG-999: a", "BUG-1000: b"]) == 1001)
    # BUG-1337（2026-12-10）：CheckList 强制 + 反向证伪。
    cl_head = ("## 现象\n用户报告：媒体库工具条搜索框「搜索标题...」输入后无反应，"
               "排序按钮点击不生效；用户称此前提过严重BUG（编号未提供）。"
               "复现：打开媒体库→输入关键词→界面无结果。\n"
               "## 首报种属\n- 层：前端\n- 域：模块\n- 页面：媒体库\n- 位置：工具条搜索框\n")
    cl_good = cl_head + (
        "## 检查清单\n"
        "| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 证据 |\n"
        "|---|---|---|---|---|---|\n"
        "| C1 | 搜索命中成功 | 输入已有标题 | 真栈输入并读列表 | 返回该条 | t1 |\n"
        "| C2 | 搜索失败空结果 | 输入不存在词 | 真栈输入并读列表 | 空态可见 | t2 |\n"
        "| C3 | 边界：清空回退 | 清空搜索框 | 真栈读列表 | 恢复全量 | t3 |\n"
        "## 根因\n待查。")
    no_cl = cl_head + "## 旧段落\n无清单。\n"
    check("T30 拒绝无检查清单的 BUG", vb(no_cl)[0] is False)
    cut = "| C3 | 边界：清空回退 | 清空搜索框 | 真栈读列表 | 恢复全量 | t3 |\n"
    check("T31 拒绝少于 3 个分支的清单",
          vb(cl_good.replace(cut, ""))[0] is False)
    check("T32 拒绝缺「怎么检查」列",
          vb(cl_good.replace("怎么检查", "备注"))[0] is False)
    happy_only = cl_head + (
        "## 检查清单\n| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 证据 |\n"
        "|---|---|---|---|---|---|\n"
        "| C1 | 搜索命中成功 | 输入标题 | 真栈读列表 | 有结果 | t1 |\n"
        "| C2 | 连续成功 | 连续输入 | 真栈读列表 | 有结果 | t2 |\n"
        "| C3 | 匹配成功 | 输入词 | 真栈读列表 | 有结果 | t3 |\n")
    check("T33 拒绝只列成功分支的清单", vb(happy_only)[0] is False)
    check("T34 接受成功/失败/边界齐全的清单", vb(cl_good)[0] is True)
    legacy_validate_cl = lambda b: True  # noqa: E731 - 旧实现不检查清单
    check("T35 反向证伪：旧校验会放过无清单 BUG",
          legacy_validate_cl(no_cl) is True and vb(no_cl)[0] is False)
    # BUG-1339（2026-12-10）：清单可勾选 —— v2 口径必须被接受，缺列/自签必须被拒。
    cl_v2 = cl_head + (
        "## 检查清单\n"
        "| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 确认前 | 确认后 | 证据 |\n"
        "|---|---|---|---|---|---|---|---|\n"
        "| C1 | 搜索命中成功 | 输入标题 | 真栈读列表 | 返回该条 | ☑OK | ☐OK ☐NG | t1 |\n"
        "| C2 | 搜索失败空结果 | 输入不存在词 | 真栈读列表 | 空态可见 | ☐OK ☐NG | ☐OK ☐NG | — |\n"
        "| C3 | 边界：清空回退 | 清空搜索框 | 真栈读列表 | 恢复全量 | ☐OK ☐NG | ☐OK ☐NG | — |\n")
    check("T36 接受 v2 双勾选清单", validate_body(cl_v2, 1343)[0] is True)
    check("T37 拒绝缺「确认后」列的清单",
          validate_body(cl_v2.replace("| 确认后 ", "| 备注 "), 1343)[0] is False)
    check("T38 拒绝确认后自签（用户未验收）",
          validate_body(cl_v2.replace("☑OK | ☐OK ☐NG | t1",
                                      "☑OK | ☑OK | t1"), 1343)[0] is False)
    # BUG-1343（2026-12-10）：状态类判断必须先做三查，缺表/缺 file:line 必拒。
    state_bad = cl_v2 + "## 根因\n两个状态位双写导致冲突（selected/probes）。\n"
    state_good = state_bad + (
        "## 状态三查\n"
        "| 字段 | 写入点 | 读取点 | 提交派生 |\n"
        "|---|---|---|---|\n"
        "| selected | TgFilterPanel.tsx:600 | TgFilterPanel.tsx:152 | TgFilterPanel.tsx:152 |\n"
        "| probes.status | TgFilterPanel.tsx:600 | 无（仅展示，TgFilterPanel.tsx:156） | 无（不进提交集） |\n")
    check("T39 状态类判断缺三查表必拒", validate_body(state_bad, 1343)[0] is False)
    check("T40 三查表齐全且带 file:line 必过", validate_body(state_good, 1343)[0] is True)
    check("T41 三查表提交派生缺 file:line 必拒",
          validate_body(state_good.replace("| TgFilterPanel.tsx:152 | TgFilterPanel.tsx:152 |",
                                           "| TgFilterPanel.tsx:152 | ingest() |"), 1343)[0] is False)
    # BUG-1346（19:02 用户裁定）：v3 把「谁确认」与「结果」拆开，并派生整单结论。
    cl_v3 = cl_head + (
        "## 检查清单\n"
        "| # | 分支 | 做什么 | 怎么检查 | 通过判据 | 确认前 | 确认后 | 结果 | 证据 |\n"
        "|---|---|---|---|---|---|---|---|---|\n"
        "| C1 | 搜索命中成功 | 输入标题 | 真栈读列表 | 返回该条 | ☑ | ☐ | OK | t1 |\n"
        "| C2 | 搜索失败空结果 | 输入不存在词 | 真栈读列表 | 空态可见 | ☐ | ☐ | 未判 | — |\n"
        "| C3 | 边界：清空回退 | 清空搜索框 | 真栈读列表 | 恢复全量 | ☑ | ☐ | NG | t3 |\n"
        "## 限制与 NG\n"
        "- C3 NG → 新 BUG BUG-1347；复测：装回旧实现必红\n"
        "- 清单结论: NG 退回\n")
    check("T42 v3 单一结果 + 派生结论通过", validate_body(cl_v3, 1346)[0] is True)
    check("T43 结果写 ☐OK ☐NG 双未判必拒",
          validate_body(cl_v3.replace("| ☐ | OK |", "| ☐ | ☐OK ☐NG |", 1))[0] is False)
    check("T44 结论与逐行派生不一致必拒",
          validate_body(cl_v3.replace("- 清单结论: NG 退回", "- 清单结论: 待确认"), 1346)[0] is False)
    check("T45 确认后自签必拒",
          validate_body(cl_v3.replace("| ☑ | ☐ | OK |", "| ☑ | ☑ | OK |", 1))[0] is False)
    check("T46 结果 OK 但确认前未勾必拒",
          validate_body(cl_v3.replace("| ☑ | ☐ | OK |", "| ☐ | ☐ | OK |", 1))[0] is False)
    check("T47 缺整单结论行必拒",
          validate_body(cl_v3.replace("- 清单结论: NG 退回\n", ""), 1346)[0] is False)
    # BUG-1347（19:14 用户裁定）：确认前/确认后是同一项的两个时点，各自单选 OK/NG。
    cl_v4 = cl_head + (
        "## 检查清单\n"
        "| # | 分支 | 做什么 | 怎么检查 | 确认前 | 确认后 | 证据 |\n"
        "|---|---|---|---|---|---|---|\n"
        "| C1 | 搜索命中成功 | 输入标题 | 真栈读列表 | NG | OK | t1 |\n"
        "| C2 | 搜索失败空结果 | 输入不存在词 | 真栈读列表 | NG | NG | t2 |\n"
        "| C3 | 边界：清空回退 | 清空搜索框 | 真栈读列表 | OK | OK | t3 |\n")
    check("T48 v4 两时点 OK/NG 直接通过（无需结论行/NG 段）", validate_body(cl_v4)[0] is True)
    check("T49 v4 确认前写 ☐OK ☐NG 必拒",
          validate_body(cl_v4.replace("| NG | OK |", "| ☐OK ☐NG | OK |", 1))[0] is False)
    check("T50 v4 确认前 OK 的行不需额外注明",
          validate_body(cl_v4.replace("| OK | OK | t3 |", "| OK | OK | — |"))[0] is True)
    check("T51 v4 确认前 NG 的行不要求限制与 NG 段",
          "限制与 NG" not in cl_v4 and validate_body(cl_v4)[0] is True)
    print("SELFTEST %d/%d%s" % (checks - len(failed), checks,
                                "" if not failed else " FAILED=" + str(failed)))
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=os.environ.get("GITBUG_GRAPHQL"),
                    help="git-bug webui GraphQL endpoint (no port is hardcoded)")
    ap.add_argument("--title", help="title without BUG-NNN prefix")
    ap.add_argument("--body", help="self-contained body text")
    ap.add_argument("--body-file", help="read body from file")
    ap.add_argument("--id", help="attach to an existing entity instead of creating")
    ap.add_argument("--note", help="stage-transition comment")
    ap.add_argument("--note-file", help="read stage-transition comment from file")
    ap.add_argument("--label", help="stage label, e.g. stage:确定")
    ap.add_argument("--dry-run", action="store_true",
                    help="print the number/title that would be used")
    ap.add_argument("--audit-numbers", action="store_true",
                    help="audit live git-bug titles for duplicate leading numbers (BUG-881)")
    ap.add_argument("--readback", action="store_true",
                    help="BUG-891: verify an entity by independent read-back (no writes)")
    ap.add_argument("--expect-title", help="with --readback: assert the exact title")
    ap.add_argument("--expect-label",
                    help="with --readback: assert label and no other stage:* label")
    ap.add_argument("--expect-note-contains",
                    help="with --readback: assert the last comment contains this text")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not args.url:
        raise SystemExit("REJECT: --url / GITBUG_GRAPHQL required "
                         "(probe the webui port at runtime; never hardcode it)")
    if args.readback:
        if not args.id:
            raise SystemExit("REJECT: --readback needs --id")
        if not any((args.expect_title, args.expect_label,
                    args.expect_note_contains)):
            raise SystemExit("REJECT: --readback needs at least one --expect-* "
                             "(a read with no assertion is always green)")
        read = read_back(args.url, args.id)
        try:
            assert_write(read, title=args.expect_title, label=args.expect_label,
                         note_contains=args.expect_note_contains)
        except WriteNotVerified as exc:
            print("READBACK FAIL", args.id, exc)
            return 1
        print("READBACK OK", read["humanId"], read["status"],
              [x["name"] for x in read["labels"]])
        return 0
    if args.audit_numbers:
        rows = entities(args.url)
        by_num, no_num = number_owners([r["title"] for r in rows])
        dups = {n: [rows[i]["humanId"] for i in idxs]
                for n, idxs in by_num.items() if len(idxs) > 1}
        print("AUDIT numbers=%d max=%d duplicates=%d no_number=%d"
              % (len(by_num), max(by_num) if by_num else 0, len(dups), no_num))
        for n in sorted(dups):
            print("  DUP BUG-%03d -> %s" % (n, dups[n]))
        return 1 if dups else 0
    body = args.body
    if args.body_file:
        body = open(args.body_file, encoding="utf-8").read()
    note = args.note
    if args.note_file:
        note = open(args.note_file, encoding="utf-8").read()
    if args.id:
        read = stage(args.url, args.id, args.label, note)
        print("ATTACHED", read["humanId"], read["status"],
              [x["name"] for x in read["labels"]],
              "last=", (read["last"]["nodes"][0]["message"][:60].replace("\n", " ")
                        if read["last"]["nodes"] else ""))
        return 0
    if not args.title:
        raise SystemExit("REJECT: --title required (or use --id to attach)")
    titles = [r["title"] for r in entities(args.url)]
    num = next_bug_id(titles)
    composed = compose_title(num, args.title)
    if args.dry_run:
        print("DRYRUN", num, composed)
        return 0
    result = create(args.url, args.title, body or "", args.label)
    print("VERIFIED", json.dumps(result, ensure_ascii=False))
    print("LINK /_/issues/" + result["humanId"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
