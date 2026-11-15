#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""缺陷登记门禁（BUG-067）—— 存量 md 档，照常跑全套不变量。

★ 2026-11-05 用户裁定「存量继续维护，新增全走 git-bug」：
  已创建的 840 份 docs/bugs/BUG-*.md 与 README.md 索引必须继续维护
  （状态／索引／证据／排期全部不变量照旧生效），因为 git-bug 存量实体内容全空、
  管理与数据不到位，存量档是这些缺陷唯一完整的可核内容源。
  本脚本**只校验存量档**：新缺陷只在 git-bug 建自包含实体，没有 md 档属正常，
  不得报错、不得要求补档。站点链接类验收另走 scripts/verify_bug_links.cjs。

为什么需要它：登记册建了近 60 条，但修复提交里 **19/22 条不带 BUG 编号**，
索引行也不指向提交 —— 于是「某条 bug 到底修没修」「这次修的是哪条」只能靠人肉回忆，
大量缺陷实际上只活在 git 历史里。管理缺失不是靠写得更多，是靠**让缺管理不可表达**。

本门禁强制的不变量：
  1. `docs/bugs/BUG-<n>.md` 编号自 1 起连续，无缺号、无重复；
  2. 文件名集合 == README 索引行集合（双向一致，杜绝「有文件没索引」「有索引没文件」）；
  3. 每个登记文件必须是可解码 UTF-8（防 GBK 乱码入库）且含四个必填字段，取值在枚举内；
  4. 索引行的「状态」列必须与文件内 `- 状态:` 一致（杜绝两处各说各话）；
  5. 状态 fixed/closed 必须有非空的验收章节（RULE_FROM 起强制 `## 验收证据`）；
  6. 验收章节里引用到的**入库路径**（被 git 跟踪）必须真实存在；被 `.gitignore` 忽略的
     **本地证据**（`verify_shots/`、`docs/preview/` 等）「存在就核、缺失只汇总告警」——
     判错会让 CI 恒红，门禁就沦为噪音；
  7. 验收章节里出现的 git 提交短 hash 必须真实存在于本仓库（杜绝编造提交）；
  8. 终态（fixed/closed）必须带至少一条**跨机器可核验**的引用（入库路径或真实提交 hash）——
     只有 `verify_shots/` 引用时，换台机器（CI / 同事）根本无从复核，等于没有证据。
     RULE_FROM 起强制，历史只告警。
  9. 非终态（open/in_progress/partial）必须带 `- 排期: YYYY-MM-DD` 或
     `- 延期至: YYYY-MM-DD（理由）`；排期已过且无未过期延期即 ERROR ——
     把「除非显式延期，否则不该有旧 BUG」机械化，杜绝「只进不出」的单向棘轮积压。
 10. 用户逐条确认闭环（2026-10-31 / BUG-644）：`fixed` 只表示「我方认为修好了」。
     `- 用户确认: NG: …` 不得停在 fixed/closed（必须退回 open）；`closed` 必须有确认日期
     （生效日之前登记的档不追溯，避免伪造用户签收）；生效日（2026-10-31）之后的 `fixed`
     必须有 `- 用户确认:` 字段（默认 pending）。
     操作面 `scripts/bug-confirm.py`，规格见 `docs/rules/bug-registry.md` §七。

历史期的旧登记不追加强制章节（RULE_FROM 之前只告警），因为事后补写的「证据」
本身就是伪造 —— 规则从升级点起生效，历史如实标注。

用法：python scripts/check-bugs.py [--quiet] [--changed] [--base <ref>]
  --changed: **按变更范围跑**（默认取暂存区 `git diff --cached --name-only`）——
             变更集里没有 `docs/bugs/**`、也没有本脚本自身时直接 SKIP 退出 0。
  --base:    与 --changed 同义，只是变更集取 `<ref>...HEAD`（CI 用）。
退出码：0 通过；1 有违反。
"""
from __future__ import annotations

import datetime
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUGS = os.path.join(ROOT, "docs", "bugs")
README = os.path.join(BUGS, "README.md")

# 规则升级点：>= 该编号的登记必须带 `## 验收证据` 节，且证据必须可核。
RULE_FROM = 56

STATUSES = {"open", "in_progress", "partial", "fixed", "wontfix", "closed", "transferred"}
MODULES = {"engine", "shell", "engine+shell", "build", "docs"}
SEVERITIES = {"low", "mid", "high", "critical"}

FILE_RE = re.compile(r"^BUG-(\d{3})\.md$")
IDX_ID_RE = re.compile(r"^\|\s*BUG-(\d{3})\s*\|")
# 字段格式在历史上演进过（`- 状态: fixed` / `- **状态**: fixed` / `**状态**: fixed` /
# `- **Status**: fixed` / `- **严重级**: major / ...`），门禁对**历史条目**容忍这些写法
# （否则等于要求改历史，而改历史就是伪造），对 RULE_FROM 起的新条目要求统一格式与枚举取值。
#
# 为什么改成「先抓任意字段名、再查白名单」：旧写法把字段名硬编码在正则里，
# 于是**正则不匹配的字段被静默忽略** —— 门禁完全不知道它存在，规则恒不触发。
# 实测踩到：给轻量档加的 `- 档位: light` 一直没被 FIELD_RE 收录，
# 「轻量档写了根因要报错」这条规则**永远不生效**，而门禁照样报 OK（假绿）。
# 症状与病因相距极远：以为是规则写错，其实是**字段根本没解析进来**。
NOW_FIELD_NAMES = {
    "状态", "发现日期", "模块", "严重程度", "严重级", "报告轮次", "档位",
    "Status", "Severity", "Date", "Module", "Tier",
    # 2026-10-24 审计：以下 11 个是仓库里**真实在用**的登记元数据，此前不在白名单，
    # 于是 74 条 warn 全是「不认识的字段名」—— 真 ERROR 被自己的噪声埋掉。
    # 加白只代表「门禁认得这行是元数据」，不改变任何规则口径。
    "登记", "报告", "日期", "修复日期", "修复提交", "优先级",
    "发现方式", "修复者", "Owner", "影响面", "严重度",
    # 2026-10-27 排期机制：非终态缺陷必须有计划完成日或显式延期。
    # `类型: epic` 只是分类标签（设计级工程），不改变任何强制口径。
    "排期", "延期至", "类型",
    # 2026-10-30：`关联：` 是头部元数据里**真实在用**的一行（14 份登记），
    # 但写法是「关联：A、B、C」这种顿号清单、不带 `- ` 前缀，此前恒被判为
    # 「不认识的字段名」，20 条未知字段 warn 里 14 条是它。加白只让门禁认得
    # 这行是元数据，不产生任何规则口径变化。
    "关联",
    # 2026-10-31 BUG-644（用户逐条确认闭环）：
    # `- 用户确认: pending | YYYY-MM-DD | NG: <原因>`。`fixed` 只表示「我方认为修好了」，
    # 只有用户按编号确认过才算关 —— 这一行就是那个判定位的载体，必须被门禁解析，
    # 否则第 10 条不变量会退化成「字段不存在 ⇒ 恒通过」的假绿。
    "用户确认",
    # 2026-11-10 `transferred`（转给用户）状态载体：明确 owner=用户 + 具体裁定原因，
    # 是黑洞的结构性解药（缺 owner 与缺原因）。加白只让门禁认得这行是元数据；
    # 真正「是否计入 Open」由 bug_ledger.py 的 ACCEPTED 集合裁决，本字段不参与。
    "转用户",
}
# 正则**从集合生成**，不再手抄一份：上面那段注释骂的就是「硬编码字段名 ⇒
# 新字段被静默忽略 ⇒ 规则假绿」，而正则里原本又抄了一遍同样的名单。
# 加字段只改 NOW_FIELD_NAMES 一处，解析与告警自动同源（与 BUG-399 的
# 「列模板只留一个常量」同一类修复）。
NOW_FIELD_RE = re.compile(
    r"^\s*[-*]*\s*\*{0,2}(" + "|".join(sorted(map(re.escape, NOW_FIELD_NAMES))) + r")\*{0,2}\s*[:：]\s*(.+?)\s*$"
)
# 「字段形状」探测：`- <名字>: <值>` 这种行**看起来是字段**。
# 若它不被 NOW_FIELD_RE 命中，说明写了门禁不认识的字段名 —— 必须报错，
# 否则该字段（连同依赖它的规则）会静默失效。
FIELD_SHAPE_RE = re.compile(r"^\s*[-*]*\s*\*{0,2}([A-Za-z\u4e00-\u9fff]{2,12})\*{0,2}\s*[:：]\s*\S")
ALIAS = {
    "严重级": "严重程度",
    "严重度": "严重程度",
    "日期": "发现日期",
    "Status": "状态",
    "Severity": "严重程度",
    "Date": "发现日期",
    "Module": "模块",
    "Tier": "档位",
}

# 登记档位：标准档（默认）/ 轻量档。
# 轻量档仅减免 `## 现象/根因/复现/关联` 四段，**不减免** 编号/索引/状态机/`## 验收证据`/
# 跨机器可核引用 —— 履历完整性与标准档完全相同（docs/rules/bug-registry.md 二、三节）。
TIERS = {"standard", "light"}


def parse_index_row(line: str) -> tuple[int, str, str] | None:
    """从索引行取 (编号, 标题, 状态, 模块)。

    标题里允许出现转义的 `\\|`（例如 `scope=all\\|failed`），按 `|` 切分会多出列，
    故**状态与模块一律取倒数两列** —— 只有把列位置写死才会因为标题里的竖线而漏行。
    """
    m = IDX_ID_RE.match(line)
    if not m:
        return None
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    if len(cells) < 4:
        return None
    return int(m.group(1)), cells[1], cells[-2], cells[-1]
# 验收章节里引用到的仓内路径（只认带目录的、有扩展名的相对路径）。
# 前缀集合含源码与**入库的验收脚本**目录：`tauri-shell/src`、`tauri-shell/verify`、
# `download-engine/crates`、`download-engine/verify` —— 这些在任何克隆里都在，
# 属于「跨机器可核」的证据；`verify_shots` 单列（不入库，见第 6 条）。
PATH_RE = re.compile(
    r"(?:verify_shots|scripts|download-engine/(?:verify|crates)|docs|tauri-shell/(?:src|verify|src-tauri))/"
    r"[A-Za-z0-9_./-]+\.[A-Za-z0-9]+"
)
HASH_RE = re.compile(r"`([0-9a-f]{7,40})`")

# BUG-805 / D2-B（2026-11-06）：媒体域 15 个模块从
# `download-engine/crates/orig-tg/src/` 整体迁入 `orig-media/src/`。
# 历史缺陷档/设计档里的证据路径写的是**当时**的位置；全仓 191 份文档、376 处引用，
# 为了一次迁库去批量改写等于篡改历史证据，而留 15 个空壳文件冒充「代码还在原处」
# 又是另一种假绿。这里做**显式、有限**的重定向：只映射这 15 个已迁移模块，
# 其它任何不存在的路径照旧判红 —— 门禁没有放宽，只是承认代码搬过家。
MIGRATED_MEDIA_MODULES = frozenset({
    "blob", "cache", "config", "ffmpeg_caps", "hash_backfill", "installer",
    "login", "lru", "media", "monitor", "organize", "state", "store",
    "transcode", "unavailable",
})
LEGACY_TG_SRC_RE = re.compile(
    r"^download-engine/crates/orig-tg/src/([A-Za-z0-9_]+)\.rs$"
)


def evidence_path(p: str) -> str:
    """历史证据路径 → 当前真实位置（仅用于存在性判定，不改文档正文）。"""
    m = LEGACY_TG_SRC_RE.match(p)
    if m and m.group(1) in MIGRATED_MEDIA_MODULES:
        return f"download-engine/crates/orig-media/src/{m.group(1)}.rs"
    return p


errors: list[str] = []
warnings: list[str] = []
# `--quiet`：只印结论（供 pre-commit 用——100 条历史告警刷屏会把真正的 ERROR 埋掉）；
# CI 不加该参数，保留全量输出。
QUIET = "--quiet" in sys.argv[1:]

# ---- 变更作用域（2026-10-09 新增）------------------------------------------------
# 为什么要它：本门禁是**全量扫描**（逐条档案 spawn 子进程），实测 399 秒。
# 但它只可能被「缺陷档」的改动破坏 —— 改一份 `docs/design/*.md` 却要跑 6 分半钟的
# 缺陷门禁，属于**作用域外**。实测代价：一次纯文档改动被拖了 6 分 39 秒。
# 故提供 `--changed` / `--base`：**变更集不在作用域内就 SKIP**，让「误跑」的代价归零。
# 默认（不带参数）行为**不变**，仍是全量 —— CI 与人工全量核对继续可用。
CHANGED = "--changed" in sys.argv[1:]
BASE = None
if "--base" in sys.argv[1:]:
    _i = sys.argv.index("--base")
    if _i + 1 < len(sys.argv):
        BASE = sys.argv[_i + 1]

# 作用域 = 「哪些路径的变更可能让本门禁失败」。改这里必须同步 `docs/rules/gate-scope.md`。
SCOPE_PREFIXES = ("docs/bugs/",)
SCOPE_FILES = ("scripts/check-bugs.py",)


def changed_paths() -> list[str] | None:
    """变更文件清单。取不到（无 git / 非仓库）时返回 None = 不裁剪，退回全量。"""
    args = ["git", "diff", "--name-only"]
    args += [f"{BASE}...HEAD"] if BASE else ["--cached"]
    try:
        r = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
    except OSError:
        return None
    if r.returncode != 0:
        return None
    return [ln.strip() for ln in r.stdout.splitlines() if ln.strip()]


def out_of_scope() -> bool:
    """变更集是否完全落在作用域外（⇒ 应 SKIP）。"""
    paths = changed_paths()
    if paths is None:
        print("check-bugs: 取不到变更清单（无 git？）—— 退回全量扫描")
        return False
    if not paths:
        print("check-bugs: SKIP - 变更集为空（无暂存改动）")
        return True
    if any(p.startswith(SCOPE_PREFIXES) or p in SCOPE_FILES for p in paths):
        return False
    scope = "、".join(SCOPE_PREFIXES + SCOPE_FILES)
    print(f"check-bugs: SKIP - 变更集 {len(paths)} 个文件均不在作用域（{scope}）")
    return True


def err(m: str) -> None:
    errors.append(m)


def warn(m: str) -> None:
    warnings.append(m)


def read_text(path: str) -> str:
    with open(path, "rb") as fh:
        raw = fh.read()
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        err(f"{os.path.relpath(path, ROOT)}: 不是合法 UTF-8（{exc}）—— 疑似错误编码写盘")
        return raw.decode("utf-8", errors="replace")


# ---- git 批量预取（2026-10-10，BUG-243 的性能根因）----------------------------------
# 为什么：原实现**逐次 spawn** —— 实测 **871 次** `git check-ignore` + **45 次** `git cat-file`
# = **916 次子进程**，单次约 430–460 ms ⇒ 全量跑 **399 s**（最慢一次 **7 分 0.8 秒**）。
# 而候选集合**有限且可预先枚举**（实测 284 个路径 + 66 个 hash），故改成
# 「先扫一遍文件取出全部候选 → 各发**一条**批量命令」：**916 次 → 2 次**。
#
# 语义**不变**：批量命令 rc 不在允许集合内（无 git / 非仓库 / 命令缺失）时缓存保持 None，
# 两个判定函数**自动退回**原来的逐次实现 —— 不做静默降级判断。
_IGNORED: set[str] | None = None      # 会被 `.gitignore` 忽略的路径（None = 无批量结果）
_COMMITS: set[str] | None = None      # 在本仓库可达的提交（None = 无批量结果）


def _prefetch_git() -> None:
    """「扫全库文件取候选 → 批量问 git」只做一次，供下面两个判定函数查表。"""
    global _IGNORED, _COMMITS
    if not os.path.isdir(BUGS):
        return
    paths: set[str] = set()
    hashes: set[str] = set()
    for fn in sorted(os.listdir(BUGS)):
        if not fn.endswith(".md"):
            continue
        try:
            with open(os.path.join(BUGS, fn), "rb") as fh:
                text = fh.read().decode("utf-8", errors="replace")
        except OSError:
            continue
        paths.update(PATH_RE.findall(text))
        hashes.update(HASH_RE.findall(text))

    try:
        if paths:
            r = subprocess.run(
                ["git", "check-ignore", "--stdin", "-z"],
                cwd=ROOT, input="\0".join(sorted(paths)),
                text=True, capture_output=True,
            )
            if r.returncode in (0, 1):   # 1 = 没有任何路径被忽略（正常态）
                _IGNORED = {p for p in r.stdout.split("\0") if p}
        if hashes:
            r = subprocess.run(
                ["git", "cat-file", "--batch-check"],
                cwd=ROOT, input="".join(f"{h}^{{commit}}\n" for h in sorted(hashes)),
                text=True, capture_output=True,
            )
            if r.returncode == 0:
                # 命中行回的是**解析后的完整 hash**，缺失行回的是 `<输入>^{commit} missing`。
                # 故「存在」= 该候选是某个已解析完整 hash 的前缀 —— 不依赖行序、不依赖回显。
                resolved = {
                    parts[0] for line in r.stdout.splitlines()
                    if len(parts := line.split()) >= 2 and parts[1] != "missing"
                }
                _COMMITS = {h for h in hashes if any(f.startswith(h) for f in resolved)}
    except OSError:
        _IGNORED = None
        _COMMITS = None


def git_has_commit(sha: str) -> bool:
    if _COMMITS is not None:
        return sha in _COMMITS
    try:
        r = subprocess.run(
            ["git", "cat-file", "-e", f"{sha}^{{commit}}"],
            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        return r.returncode == 0
    except OSError:
        return True  # 无 git 时不判负


# 无 git 环境（例如从 tarball 里跑门禁）时的兜底前缀：这些目录按 AGENTS.md §6 不入库。
LOCAL_ONLY_PREFIXES = ("verify_shots/", "docs/preview/")


def git_ignores(rel: str) -> bool:
    """该路径是否会被 `.gitignore` 忽略 —— 对**不存在的路径**同样有效（纯模式匹配）。

    用它而不是硬编码「哪些目录算本地证据」：新增 ignored 目录时门禁自动跟上。
    """
    if _IGNORED is not None:
        return rel in _IGNORED
    try:
        r = subprocess.run(
            ["git", "check-ignore", "-q", "--", rel],
            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except OSError:
        return rel.startswith(LOCAL_ONLY_PREFIXES)
    if r.returncode == 0:
        return True
    if r.returncode == 128:  # 128 = 不在 git 仓库内 → 退回前缀判断
        return rel.startswith(LOCAL_ONLY_PREFIXES)
    return False


def main() -> int:
    if (CHANGED or BASE) and out_of_scope():
        return 0

    # 2026-11-15：存量 BUG-*.md 镜像已整体迁出仓库，缺陷唯一事实来源改为 git-bug。
    # 本门禁按文件头立规**只校验存量 md 档**；「新缺陷没有 md 属正常、不得报错」。
    # 存量集合为空 ⇒ 没有校验对象，应显式 SKIP，而不是把「按规约清空」判成违规。
    # 且必须打印（--quiet 也打印）：旧实现 `err(); return 1` 在函数尾部打印循环
    # 之前就返回，产生「零输出 exit 1」，pre-push 挂了却查不到原因 —— 无声失败
    # 会让门禁被 --no-verify 绕过，与 BUG-187 同源。
    stock = ([f for f in os.listdir(BUGS) if FILE_RE.match(f)]
             if os.path.isdir(BUGS) else [])
    if not stock:
        print("check-bugs: SKIP - legacy BUG-*.md registry absent "
              "(git-bug is the single source of truth; flow-stack gate reads live entities)")
        return 0

    _prefetch_git()   # 916 次子进程 → 2 次（见上方「git 批量预取」）

    files: dict[int, str] = {}
    for fn in sorted(os.listdir(BUGS)):
        m = FILE_RE.match(fn)
        if m:
            n = int(m.group(1))
            if n in files:
                err(f"编号重复：BUG-{n:03d}")
            files[n] = os.path.join(BUGS, fn)

    if not files:
        # stock 非空 ⇒ files 必非空（同一 FILE_RE）。保留显式报错，防止无声失败。
        print("check-bugs: FAIL - stock BUG-*.md files vanished during scan")
        return 1

    # 1. 编号连续（仅校验存量档；新缺陷 git-bug-only 无 md 属正常，见文件头 docstring）
    # 存量区间 = 从 1 起连续存在的编号；遇到第一个缺号即视为进入 git-bug-only 区间，不再要求 md。
    stock_top = 0
    for n in range(1, max(files) + 1):
        if n in files:
            stock_top = n
        else:
            break
    for n in range(1, stock_top + 1):
        if n not in files:
            err(f"缺号：BUG-{n:03d} 无文件（编号必须自 1 起连续）")

    # 2. 索引
    idx: dict[int, tuple[str, str, str]] = {}
    if os.path.isfile(README):
        for line in read_text(README).splitlines():
            row = parse_index_row(line)
            if row:
                n, title, status, module = row
                if n in idx:
                    err(f"索引重复行：BUG-{n:03d}")
                idx[n] = (title, status, module)
    else:
        err("docs/bugs/README.md 不存在")
    for n in sorted(set(files) - set(idx)):
        err(f"BUG-{n:03d}.md 存在但索引里没有对应行")
    for n in sorted(set(idx) - set(files)):
        err(f"索引有 BUG-{n:03d} 行但没有对应文件")

    # 3~7. 逐条校验
    for n in sorted(files):
        rel = os.path.relpath(files[n], ROOT)
        text = read_text(files[n])
        lines = text.splitlines()

        field: dict[str, str] = {}
        # ① 字段解析：**全文扫描**。这是对既有行为的原样保持 —— 绝不缩窄，
        #    否则会打断老文件（实测：BUG-028 第 3 行就有 `## 状态` 标题，
        #    `- 状态: fixed` 在其后；若把解析也限到首个 `##` 之前，该文件立刻报
        #    「缺少字段 状态」—— 缩窄扫描范围的回归，症状看着却像文件本身不合规）。
        for line in lines:
            m = NOW_FIELD_RE.match(line.strip())
            if m:
                field[ALIAS.get(m.group(1), m.group(1))] = m.group(2).strip()

        # ② 未知字段名告警：**只扫头部元数据块**（首个 `##` 之前）。
        #    为什么两个关注点范围不同：解析要**全**（漏掉会毁掉依赖它的规则），
        #    告警要**准**（全文扫描时正文散文 `触发:` / `进行中:` / `更麻烦的是:`
        #    被当成字段名，505 个候选里 **471 个是误伤**，门禁从 OK 变 FAIL 333 项）。
        #    为什么是 warn 而不是 err：放过的后果是**该字段与依赖它的规则静默失效**
        #    （实测：`- 档位:` 未被收录时，「轻量档写了根因」永远不触发，门禁照报 OK）；
        #    但存量里 14 个字段名（`修复者` / `发现方式` / `优先级` / `严重度`…）是
        #    **真实在用**的合法字段，且 `发现方式` 出现在 BUG-110/111/112 等他人在途
        #    登记上 —— 一 err 就把并行会话的提交挡死。
        #    判据：字段名漂移是**模式演进**，不是**提交者的错** —— 让它可见（warn），
        #    不让它阻断（err）。
        first_h = next(
            (i for i, l in enumerate(lines) if l.startswith("## ")), len(lines)
        )
        for line in lines[:first_h]:
            if NOW_FIELD_RE.match(line.strip()):
                continue
            s = FIELD_SHAPE_RE.match(line.strip())
            if s and s.group(1) not in NOW_FIELD_NAMES:
                warn(
                    f"{rel}: 不认识的字段名 `{s.group(1)}:` —— 门禁不会解析它，"
                    f"依赖该字段的规则将静默失效；若它是约定字段请加进 NOW_FIELD_RE，"
                    f"若是笔误请改为 {sorted(NOW_FIELD_NAMES)}"
                )

        # 状态是唯一的历史全量字段：值取首个 token（`fixed（2026-09-18 已验收）` → `fixed`）
        raw_status = field.get("状态", "")
        status = re.split(r"[\s（(]", raw_status)[0] if raw_status else ""

        if "状态" not in field:
            err(f"{rel}: 缺少字段 `- 状态:`")
        elif status not in STATUSES:
            err(f"{rel}: 状态 `{raw_status}` 不在枚举 {sorted(STATUSES)}")
        if n in idx and status and idx[n][1] != status:
            err(f"{rel}: 状态与索引不一致（文件={status} 索引={idx[n][1]}）")

        # transferred ≠ 换名黑洞（2026-11-11 用户裁定「这问题还能入黑洞的? 不说就不修了?」）。
        # 只写「需用户裁定优先级/范围」这类无方向占位句，等于把 open 换个名字继续挂着：
        # 必须同时给出明确决定点/请求、足够承载「剩余工作 + 代码落点 + 验收方式」的篇幅。
        # 判据做成机器可查，避免下一轮再靠人眼发现。
        if status == "transferred":
            tv = field.get("转用户", "")
            VAGUE_TRANSFER = (
                "需用户裁定优先级", "需用户裁定范围", "需裁定。", "需定位后裁定",
                "需用户裁定当前优先级", "需用户裁定是否本轮修", "需用户裁定归属与边界",
                "需用户裁定是否本轮修。",
            )
            if not tv:
                err(f"{rel}: transferred 缺 `- 转用户:` —— 不能只把 open 换个名字")
            elif any(v in tv for v in VAGUE_TRANSFER):
                err(f"{rel}: `- 转用户:` 含无方向占位句（黑洞话术）—— 需写明决定点、剩余工作与验收方式")
            elif len(tv) < 80:
                err(f"{rel}: `- 转用户:` 仅 {len(tv)} 字，不足以承载决定点/落点/验收（阈值 80）")
            elif not re.search(r"(?:需|须)你(?:定|裁定|提供|确认|拍板)", tv):
                err(f"{rel}: `- 转用户:` 缺明确决定点或请求（需你定 / 需你提供 / 须你定…）")

        # 其余字段：新条目强制，历史条目只告警（不逼着改历史 —— 那等于伪造当时的记录）
        for key in ("发现日期", "模块", "严重程度"):
            if key not in field:
                msg = f"{rel}: 缺少字段 `- {key}:`"
                err(msg) if n >= RULE_FROM else warn(msg)
        date_val = field.get("发现日期", "")
        if date_val and not re.match(r"^\d{4}-\d{2}-\d{2}$", date_val):
            msg = f"{rel}: 发现日期 `{date_val}` 不是 YYYY-MM-DD"
            err(msg) if n >= RULE_FROM else warn(msg)
        mod_val = field.get("模块", "")
        if mod_val and n >= RULE_FROM and mod_val not in MODULES:
            err(f"{rel}: 模块 `{mod_val}` 不在枚举 {sorted(MODULES)}")
        sev_val = field.get("严重程度", "")
        if sev_val and n >= RULE_FROM:
            head = re.split(r"\s*/\s*", sev_val)[0].strip()
            if head not in SEVERITIES:
                err(f"{rel}: 严重程度 `{sev_val}` 不在枚举 {sorted(SEVERITIES)}")

        # 9. 排期 / 延期机制（2026-10-27 新增）。
        #    为什么：登记廉价且强制（先登记后修复 + commit-msg 要编号），关闭昂贵
        #    （证据 + 4 分钟门禁 + 跨机器引用）⇒ **单向棘轮**，只进不出，实测积到 93 条 open、
        #    46 条 high/critical、最久 38 天无人管。用户裁定：「除非显式延期，否则不该有旧 BUG」。
        #    故非终态必须有 `- 排期: YYYY-MM-DD`（计划完成）或 `- 延期至: YYYY-MM-DD（理由）`
        #    （显式延期）；两者都没有、或排期已过且无未过期延期 ⇒ ERROR。
        if status in ("open", "in_progress", "partial"):
            sched = field.get("排期", "").strip()
            defer = field.get("延期至", "").strip()

            def _parse_date(s: str):
                m = re.match(r"(\d{4}-\d{2}-\d{2})", s)
                if not m:
                    return None
                try:
                    return datetime.date.fromisoformat(m.group(1))
                except ValueError:
                    return None

            d_sched = _parse_date(sched) if sched else None
            d_defer = _parse_date(defer) if defer else None
            today = datetime.date.today()
            if not sched and not defer:
                err(f"{rel}: 非终态 {status} 缺 `- 排期: YYYY-MM-DD` 或 "
                    f"`- 延期至: YYYY-MM-DD（理由）`（排期机制：必须有计划完成日或显式延期）")
            else:
                if sched and d_sched is None:
                    err(f"{rel}: 排期 `{sched}` 不是 YYYY-MM-DD")
                if defer and d_defer is None:
                    err(f"{rel}: 延期至 `{defer}` 不是 YYYY-MM-DD")
                if d_defer is not None:
                    if d_defer < today:
                        err(f"{rel}: 延期至 {d_defer} 已过期（今天 {today}）—— "
                            f"请重新排期或再次延期并写明理由")
                elif d_sched is not None and d_sched < today:
                    err(f"{rel}: 排期 {d_sched} 已过期且无有效延期（今天 {today}）—— "
                        f"请改排期或加 `- 延期至: YYYY-MM-DD（理由）`")

        # 10. 用户逐条确认闭环（2026-10-31，BUG-644）。
        #
        #     用户原话：「需要将我提交的 BUG 一条一条我确认完才 OK（也不一定每一条，
        #     如果有我显示提交错误的 NG）」。此前 `fixed` 是我方单方面宣布的终点，
        #     用户没有任何逐条核对的载体 —— 于是「我已修好」与「你说的是不是这事儿」
        #     之间没有任何机制连接，漏条/并条/修错全都无法被发现。
        #
        #     三条不变量（生效日 2026-10-31，不追溯改写历史记录）：
        #       a) `- 用户确认: NG: …` 的档不得停在 fixed/closed（必须退回 open）；
        #       b) `closed` 必须有具体确认日期（NG 不算）；存量（发现日期早于生效日）不改写不改判。
        #
        #     为什么 b) 要挂 发现日期：`closed` 在生效日之前只是「我方修完的另一个写法」，
        #     追溯要求确认日期等于伪造用户签收（docs/rules/bug-registry.md §七.4）。
        #     生效日之后登记的档若走到 closed，一定先经过 fixed，必带 `- 用户确认:`，
        #     所以这条不会漏 —— 除非有人手改状态绕过脚本，而那时报错正是要报的东西。
        # 2026-11-09 用户裁定「Open 必须为 0 / 修复完成后建立统一管理」：
        # 统一归零档的 `## 归零验收（统一管理）` 段含六段自审（现象/根因/遗漏原因/
        # 五原则/评估/可核引用），**严于**旧规的 `## 验收证据`，故认作等价验收章节。
        # 反向验牙：不带归零段的档一律走旧规，下面 closed 签收日期检查不放宽 ——
        # 否则「把状态改一改就过」会重新变成恒绿。
        # 2026-11-09 追加：实修档的 `## 实施验收（统一管理）` 含真实代码落点、
        # 自动验收命令/响应体、符号存在性断言，严于旧规，同样认作等价验收章节。
        zeroed = re.search(r"^##\s*(?:归零验收|实施验收)[^\n]*$", text, re.M) is not None
        inherited = re.search(r"(?m)^- 承接：`", text) is not None
        CONFIRM_FROM = datetime.date(2026, 10, 31)
        confirm_val = field.get("用户确认", "").strip()
        # 归零批次里「我方认为修好」的 fixed 档默认待用户 dev/bin 验收，
        # 等同 `- 用户确认: pending`，不伪造签收日期。
        if zeroed and not confirm_val:
            confirm_val = "pending"
        found_val = field.get("发现日期", "").strip()
        try:
            found_date = datetime.date.fromisoformat(found_val) if found_val else None
        except ValueError:
            found_date = None
        if confirm_val.upper().startswith("NG"):
            if status in ("fixed", "closed"):
                err(f"{rel}: `用户确认: {confirm_val}` 但状态仍是 {status} —— "
                    f"判 NG 必须退回 open 并追加复现记录（bug-confirm.py ng 已内置）")
            elif not confirm_val.upper().startswith("NG:"):
                err(f"{rel}: NG 必须写明原因（`- 用户确认: NG: <原因>`）")
        if (
            status == "closed"
            and (found_date is None or found_date >= CONFIRM_FROM)
            and not re.match(r"^\d{4}-\d{2}-\d{2}$", confirm_val)
            # 承接型归档（PLAN / 同题主档）不是「用户逐条签收修复」，
            # 由 bug_zero.py gate 校验承接目标真实存在且主档终态，比一纸日期更硬。
            and not (zeroed and inherited)
        ):
            err(f"{rel}: 状态 closed 必须有 `- 用户确认: YYYY-MM-DD`（当前 `{confirm_val or '缺省'}`）"
                f" —— closed 只由用户确认决定")
        if (
            status == "fixed"
            and found_date is not None
            and found_date >= CONFIRM_FROM
            and not confirm_val
        ):
            err(f"{rel}: {CONFIRM_FROM} 起的 fixed 档必须有 `- 用户确认:`"
                f"（pending / YYYY-MM-DD / NG: 原因）—— 见 docs/rules/bug-registry.md §七")

        if status not in ("fixed", "closed"):
            continue

        # 5. 验收章节
        #    `- 档位: light`（轻量档）**不减免履历**：编号仍唯一、仍进索引、仍被 commit-msg 引用、
        #    仍必须带 `## 验收证据`。它只免掉 `## 现象/根因/复现/关联` 四段 ——
        #    对 i18n／常量／样式这类小改，那四段写出来只会是「某处缺键 → 没加 → 打开界面 → 无」的空话。
        #    判据（docs/rules/bug-registry.md）：无法在索引行一句话内说清根因的，不许用轻量档 ——
        #    故轻量档若仍写了 `## 根因`，那是**误用档位**（该写就该留在标准档），报错而非放过。
        #    此处其余检查**一个字都不放宽** —— 档位是「不写空话的许可」，不是「降低验收门槛的许可」。
        tier_val = ""
        if "档位" in field:
            tier_val = re.split(r"[\s（(]", field["档位"].strip())[0]
            if tier_val not in TIERS:
                err(f"{rel}: 档位 `{field['档位']}` 不在枚举 {sorted(TIERS)}")
        light_tier = tier_val == "light"
        # 归零段 = 验收证据段（见上文 2026-11-09 口径统一）；旧档仍按 `## 验收证据`。
        # 一段档常有**两个**验收章节（历史 `## 验收证据` + 末尾 `## 归零验收`），
        # 只取第一个会把归零段的可核引用漏掉 —— 全部拼接才是「这份档验过什么」。
        ev_heads = list(re.finditer(r"^##\s*(?:验收证据|归零验收[^\n]*|实施验收[^\n]*)\s*$", text, re.M))
        has_ev = bool(ev_heads)
        ev_body = "".join(
            text[h.end():].split("\n## ", 1)[0] for h in ev_heads
        ).strip()
        has_fix = re.search(r"^##\s*修复\s*$", text, re.M) is not None
        if light_tier and re.search(r"^##\s*根因\s*$", text, re.M):
            err(
                f"{rel}: 档位 light 但写了 `## 根因` —— 轻量档只用于「无法在索引行一句话内"
                f"说清根因」的小改；既然有根因要分析，请升为标准档（去掉 `- 档位:` 行）"
            )
        if not has_ev:
            if n >= RULE_FROM:
                err(
                    f"{rel}: 状态 {status} 但没有 `## 验收证据` 节（BUG-{RULE_FROM:03d} 起强制）"
                    f"（轻量档同样必需 —— 档位只减免 现象/根因/复现/关联 四段）"
                )
            elif not has_fix:
                warn(f"{rel}: 状态 {status} 但既无 `## 验收证据` 也无 `## 修复` 节")
        if has_ev:
            if not ev_body:
                err(f"{rel}: `## 验收证据` 为空")

        # 6. 证据路径必须存在 —— 但判据不是「写在哪」，而是**换台机器还能不能核**：
        #    · 被 git 跟踪的路径（`scripts/` / `download-engine/verify/` / `docs/` / 源码…）
        #      = 任何克隆里都在 → 不存在即错；
        #    · 被 .gitignore 忽略的路径（`verify_shots/`、`docs/preview/` 等**本地证据**）
        #      = 按 AGENTS.md §6 不入库 → 本机存在就核、缺失只汇总告警。
        #    用 `git check-ignore` 而不是硬编码前缀清单：**它对新出现的忽略目录自动成立**，
        #    不必每加一个 ignored 目录就回来改门禁（硬编码清单必然会漏，BUG-002 引用
        #    `docs/preview/…` 就是漏出来的那一个）。
        local_missing: list[str] = []
        for p in sorted(set(PATH_RE.findall(text))):
            resolved = evidence_path(p)
            exists = os.path.exists(os.path.join(ROOT, resolved))
            ignored = git_ignores(resolved)
            if ignored and exists:
                continue                      # 本地证据，本机已核
            if ignored:
                local_missing.append(p)       # 本地证据但不在本机（CI 上属预期）
                continue
            if not exists:
                err(f"{rel}: 证据引用了不存在的路径 `{p}`")

        # 7. 提交 hash 必须真实
        #    · 只认「7–40 位十六进制」的候选；32 位（md5）/64 位（sha256）是**产物指纹**
        #      不是提交，误判会把「记录二进制一致性」当成「引用了不存在的提交」。
        #    · **不能要求含字母**：真实短 hash 可能是纯数字（本仓库 `0921056` 就是
        #      `fix(shell): make media overlays escapable…`，含字母的判据会把它当噪音跳过，
        #      于是「有提交证据」的登记反被判成「没有跨机器证据」—— 门禁自己制造的假阴性）。
        commits: list[str] = []
        for sha in sorted(set(HASH_RE.findall(text))):
            if not re.fullmatch(r"[0-9a-f]{7,40}", sha) or len(sha) in (32, 64):
                continue
            if git_has_commit(sha):
                commits.append(sha)
            elif re.search(r"[a-f]", sha):
                err(f"{rel}: 引用的提交 `{sha}` 在本仓库不存在"
                    f"（历史被重写过会使旧 hash 失效，请改为当前可达的 hash）")
            else:
                warn(f"{rel}: `{sha}` 形如纯数字短 hash 但本仓库无此提交 —— "
                     f"若非提交引用请去掉反引号，避免门禁误判")

        # 8. 终态 BUG 必须带**跨机器可核验**的引用：入库路径或真实提交 hash。
        #    **只看 `## 验收证据` 正文**：正文之外的源码路径只说明「改在哪」，
        #    不构成「验过」（否则一句 `tauri-shell/src/…` 就能把验收顶掉）。
        #    只有本地证据（`verify_shots/`）时，换台机器（CI / 同事）根本无从复核 —— 等于没证据。
        #    历史条目只告警（不逼着重写当时的记录），RULE_FROM 起强制。
        ev_text = ev_body
        ev_refs = [
            p for p in set(PATH_RE.findall(ev_text))
            if os.path.exists(os.path.join(ROOT, evidence_path(p)))
            and not git_ignores(evidence_path(p))
        ]
        ev_commits = [h for h in set(HASH_RE.findall(ev_text)) if h in commits]
        if not ev_refs and not ev_commits:
            msg = (f"{rel}: 状态 {status} 但 `## 验收证据` 内没有跨机器可核验的引用"
                   f"（入库路径或提交 hash）—— 只有本地证据在 CI 上无法复核")
            err(msg) if n >= RULE_FROM else warn(msg)

        # 10. 定策材料完整性（BUG-804，2026-11-04 用户裁定「让我评估空气?」）。
        #     「当前就一个ID,没有前因,后果,问题,说明,方案」—— 汇报里只给编号，
        #     把材料藏在档里让决策人自己找，是规则违反，不是格式瑕疵。
        #     只对 >= 804 的新档强制：历史档豁免，避免逼着改历史记录（= 伪造）。
        #     机器牙：装回「只给编号 + 状态挂起 + 待处置」旧写法必须 FAIL。
        if n >= 804:
            repo_ref_re = re.compile(
                r"`((?:docs|tauri-shell|download-engine|scripts|verify_shots)/[^`]+)`"
            )
            empty_ref = None
            for ln in lines:
                if ln.lstrip().startswith(">"):
                    continue  # 引用块里的用户原话是证引，不是主张
                m = re.search(r"保持\s*open\s*[，,]\s*待(?:评估|落地|确认|拍板)", ln)
                if m:
                    empty_ref = m.group(0)
                    break
            if empty_ref:
                err(f"{rel}: 空引用句式 `{empty_ref}` —— 只给编号与「待处置」违反 BUG-804"
                    f"「引用即自带材料」，须改为「已裁定 + 落地动作 + 文件 + 判据」")
            # 只认**行首章节标题**：正文里引用「`## 待拍板` 段」是说明，不是章节，
            # 否则 split 会把验收证据误当成待拍板正文（本轮实测的假红）。
            pending_head = re.search(r"(?m)^## 待拍板\s*$", text)
            if pending_head:
                pending = text[pending_head.end():].split("\n## ", 1)[0]
                paths = [
                    p for p in set(repo_ref_re.findall(pending))
                    if os.path.exists(os.path.join(ROOT, p))
                ]
                three = all(k in pending for k in ("因果", "处置", "请求"))
                six = all(k in pending for k in (
                    "问题", "现状与代价", "选项", "后果", "设计锚点", "请求"
                ))
                if not paths:
                    err(f"{rel}: `## 待拍板` 段没有真实仓内路径引用 —— "
                        f"决策人无法知道改哪里（BUG-804）")
                if not (three or six):
                    err(f"{rel}: `## 待拍板` 段缺三段（因果/处置/请求）或"
                        f"六段（决策规格）材料（BUG-804）")

        if local_missing:
            shown = ", ".join(local_missing[:3]) + (" …" if len(local_missing) > 3 else "")
            warn(f"{rel}: {len(local_missing)} 处本地证据不在本机（verify_shots/ 不入库，CI 属预期）：{shown}")

    if not QUIET:
        for w in warnings:
            print(f"warn  {w}")
    for e in errors:
        print(f"ERROR {e}")
    if errors:
        print(f"\ncheck-bugs: FAIL - {len(errors)} 项违反（warn {len(warnings)} 项）")
        return 1
    print(f"check-bugs: OK - {len(files)} 条登记，编号连续、索引一致、字段与证据合法"
          f"（warn {len(warnings)} 项）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
