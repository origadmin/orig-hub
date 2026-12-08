---
status: implemented
topic: ux
module: shell
date: 2026-12-03
decided-by: 用户（2026-12-03「1. 先加基础语种，8 国语言(?)，后续再加其他的。以英语为基础，读取系统语言显示正确的语言。」+ 两轮 AskUserQuestion 裁定）
decided-at: 2026-12-03
landed-in: tauri-shell/src/i18n/index.ts；tauri-shell/src/i18n/locales/{ja-JP,ko-KR,zh-TW,de-DE,fr-FR,es-ES,ru-RU,zh-HK,th-TH,vi-VN}.json；scripts/check-i18n-keys.py；scripts/gen_locale_skeleton.py；tauri-shell/verify/verify_bug1239_locale_detection.cjs
superseded-by: —
scope: 界面语种包从 2 扩到 12；翻译源=英语（用户「以英语为基础」）；默认语种与缺键回退仍 zh-CN（用户「默认仍中文」）；系统语言精确匹配。不含媒体内容列表按语言切换（读法 B 已排除）
enforced-by: 新增语种只放 JSON（BUG-236 机制）；12 语 key 1:1 是后续统一补足目标；当前修复回合只新增/补齐 zh-CN 与 en-US；detectLanguage 只在已装语种里匹配
ref: BUG-1239(f61b8fc)；BUG-236(72e3e85, CLOSED)；docs/standards/dev.md §7；AGENTS.md §3/§8
---

# 界面语种扩展到 12 种（BUG-1239）

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | shell / i18n |
| 关联 BUG | BUG-1239（配置语言切换只有中英两项） |
| 关联决策 | BUG-236（语种=locales 目录，加文件即扩展，CLOSED） |
| 语言包 | 12 个（zh-CN / en-US + 10 新增） |

## 1. 不做什么（边界）

- 不做媒体内容列表（剧名/分类标签）按语言切换——那是读法 B，用户 2026-12-03 明确选读法 A（界面语种包太少），已排除。
- 不改 `DEFAULT_LANGUAGE`（仍 zh-CN）——用户「默认仍中文」。缺键回退链不变。
- 不把翻译源改成中文：REFERENCE 从 zh-CN.json 改 en-US.json，用户「以英语为基础」=只做翻译源。
- 不为加语种改任何 UI 代码——BUG-236 机制已是「加 JSON 即扩展」。

## 2. 12 语种清单（用户三轮裁定合并去重）

| 组 | 语种 | 来源 |
|---|---|---|
| 原有 | zh-CN / en-US | 既有 |
| 推荐组 | ja-JP / ko-KR / zh-TW / de-DE / fr-FR / es-ES | 选项 1 |
| 加俄语 | ru-RU（替 fr-FR，但用户「1,2,3 都要」⇒ 两者都留） | 选项 2 |
| 东亚为主 | zh-HK / th-TH / vi-VN（ja-JP/ko-KR/zh-TW 已在推荐组） | 选项 3 |

用户选「1,2,3 都要」⇒ 三组合并去重 = 12 语种。翻译源 en-US。

## 3. 机制与判据

1. `i18n/index.ts`：
   - `LANGUAGE_LABELS` 覆盖 12 语种本族语自称（无 Intl 时也有正确显示名）；
   - `detectLanguage()` 精确匹配优先：zh-TW/zh-HK/zh-MO 按繁体分流，zh-SG 等落简体 zh-CN；de-AT→de-DE / fr-BE→fr-FR / es-MX→es-ES 同族匹配；都不中→en-US；
   - 不再有 `nav.startsWith('zh')` 霸道归简体的硬编码。
2. `scripts/check-i18n-keys.py` REFERENCE=en-US.json；占位符一致性以英语为准。
3. 12 语言包 key 全 1:1（2105 键），`check-i18n-keys.py` OK。

## 4. 骨架中间态（明确不是终态）

10 个新语言包由 `scripts/gen_locale_skeleton.py` 从 en-US 派生：
- 全量 2105 key 复制（门禁过、界面不白屏）；
- 每个语种 17 个高频核心 UI 词（导航/通用动作/设置）已做本族语真实翻译；
- 其余 key 暂用英语值——**这是待补译的中间态**，不是"已完整翻译"。反例：用户切到 ja-JP 后首屏/导航是日语，详情深层说明仍是英语。
- 后续补译只需覆盖对应 JSON 的值，不改代码、不改 key（BUG-236 机制）。

## 5. 验收判据（`verify_bug1239_locale_detection.cjs`）

- A 静态 5 项：12 包齐全 / LABELS 覆盖 / DEFAULT 仍 zh-CN / REFERENCE en-US / 无 zh 硬编码。
- B 行为 15 组系统语言映射（含繁简分流与 en-US 兜底）。
- C 反向证伪 2 组：装回 zh 霸道硬编码 / REFERENCE 改回 zh-CN ⇒ 必判红。
- 常态 + teeth **22/22 PASS**；`check-i18n-keys.py` 12 locales/2105 keys OK；`tsc --noEmit` exit 0。

## 6. 当前补键范围收窄（2026-12-08 用户裁定）

用户原话：

> 多语言不处理,当前只处理中文和英文语种.其他后续统一补足,不浪费时间.

本裁定的范围：

- 12 语种机制、语言包清单、`detectLanguage()` 与 `DEFAULT_LANGUAGE` 均不撤，仍是 BUG-1239 的已落地能力。
- 当前修复回合新增/修改 UI 文案时，只同步 `zh-CN.json` 与 `en-US.json`；不为其余 10 个语言包逐个补键。
- 其余 10 个语言包的存量缺键记为后续统一补足债务，不作为当前缺陷修复的阻塞项，也不再为对齐它们反复消耗验证时间。

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话/时机 |
|---|---|---|---|
| `M1` | 读法 A=界面语种包太少（排除读法 B 媒体内容列表） | BUG-1239 评论 + 本档 §1 | 2026-12-03 AskUserQuestion「界面语种包太少」 |
| `M2` | 8 国基础语种，三组都要 ⇒ 合并去重 12 语种 | 本档 §2 | 2026-12-03「先加基础语种，8 国语言(?)」+ AskUserQuestion「1,2,3 都要」 |
| `M3` | 以英语为基础=只做翻译源，默认仍中文 | REFERENCE=en-US；DEFAULT_LANGUAGE 不变 | 2026-12-03 AskUserQuestion「只做翻译源，默认仍中文」 |
| `M4` | 读取系统语言显示正确的语言 ⇒ detectLanguage 精确匹配 + 繁简分流 | index.ts::detectLanguage + 判据 B 15 组 | 2026-12-03「读取系统语言显示正确的语言」 |
| `M5` | 骨架先行：key 全量 + 17 核心词真译 + 其余继承英语，明确中间态 | gen_locale_skeleton.py + 本档 §4 | 本轮实现取舍（2105×10 全量真译不可一次完成） |
| `M6` | 当前只处理 zh-CN / en-US，其他 10 语后续统一补足，不逐个补键也不阻塞本轮 | 本档 §6 + `.workbuddy-ai/memory/MEMORY.md` | 2026-12-08「多语言不处理,当前只处理中文和英文语种.其他后续统一补足,不浪费时间.」 |
