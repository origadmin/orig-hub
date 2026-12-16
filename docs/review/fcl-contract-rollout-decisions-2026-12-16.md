# FCL 功能契约补齐方案（BUG-1381 方案评审）

> 日期：2026-12-16 ｜ 关联 BUG：`BUG-1381`（git-bug `d225769`）｜ 状态：待用户拍板
> 前置规则：[`docs/standards/feature-contract/00-STANDARD.md`](../standards/feature-contract/00-STANDARD.md)、
> [`04-ENUMERATION.md`](../standards/feature-contract/04-ENUMERATION.md)、
> 实测分诊 [`ADAPTER-NOTES.md`](../standards/feature-contract/ADAPTER-NOTES.md)

## 1. 现状与问题

FCL 接入后功能普查（`scan-features.py`）实测：

| 模块（API 文件） | 导出方法 | URL | 当前契约状态 | 相关现有规格 |
|---|---:|---:|---|---|
| `tg`（tg.ts） | 73 | 31 | 无 | feature-tg / feature-ingest / feature-stream-ingest / feature-tg-precheck |
| `media`（media.ts） | 117 | 56 | 仅 1 份样板（studio-upload） | feature-media-* / feature-watermark-* / feature-ohc / feature-preview-frames |
| `daemon`（daemon.ts） | 46 | 25 | 无 | feature-download / feature-plugins / download-path-lifecycle / daemon-keepalive |
| `transcode`（transcode.ts） | 22 | 11 | 无 | feature-transcode-budget / feature-plugins |
| `tgReadDedup`（tgReadDedup.ts） | 10 | 0 | 无 | feature-tg |
| `guest`（guest.ts） | 9 | 1 | 无 | feature-share |
| `share`（share.ts） | 9 | 7 | 无 | feature-share |
| `tauri`（tauri.ts） | 8 | 0 | 无 | daemon-keepalive / shell-statusbar |
| `files`（files.ts） | 2 | 1 | 无 | feature-download / files 域 |
| `useDaemonWatchdog`（useDaemonWatchdog.ts） | 1 | 0 | 无 | daemon-keepalive |

- B7 HARD 命中 9 条（上述除 `media` 外的 9 个模块），已锁在 `fcs.registry.baseline.json`。
- `media` 目前因 `identity.domain=media` 命中模块匹配而不再报 B7，但 117 个方法里只有 studio-upload 一份契约；模块级匹配掩盖了功能级覆盖缺口，这是 B7 判据的粗粒度，需要在方案里一并处理。

## 2. 目标与验收

1. 每个有前端动作的模块在 `docs/standards/feature-contract/examples/` 下有功能级 `*.contract.json`，且 `check-fcs.py` 0 violation。
2. `scan-features.py` 的 B7 HARD 签名逐份递减，每补一份契约同步缩减 `fcs.registry.baseline.json`。
3. 每份契约 `display[].fields` 全部由 `data_sources[].provides` 提供（幽灵字段 0），`fcs.deviations.json` 不增长。
4. 契约锚定既有 `docs/design/specs/feature-*.md` 与 `tauri-shell/src` 真实入口/实现行号，不凭猜测填字段。

## 3. 决策项

### D1. 功能契约补齐采用哪种粒度与推进顺序？

- **问题**: 功能契约按「功能级分批」还是「模块级一模块一份」补齐，推进顺序怎么定？
- **现状与代价**: BUG-1381 实测 9 个模块无契约（180 个导出方法 / 76 个 URL 在册），`media` 仅有一份样板。不补 → 功能语义层继续只有样板，B7 基线 9 条长期挂账；新增模块无契约会被 ratchet FAIL，但存量模块的展示/动作/数据源仍无法机器校验。
- **设计锚点**: `docs/standards/feature-contract/00-STANDARD.md` §2 R1（每个面向用户的功能有且仅有一份 `*.contract.json`）、§3 契约结构；`docs/standards/feature-contract/04-ENUMERATION.md` §3 B7（模块有动作但无契约即 HARD）
- **请求**: 选 A、B 还是 C？

**选项**

**A. 功能级分批补齐（推荐）**
- 涉及: `docs/standards/feature-contract/examples/`（将新建多份 `<feature>.contract.json`）、`docs/standards/feature-contract/fcs.registry.baseline.json`
- 量化: 覆盖 9 个无契约模块（180 方法 / 76 URL）及 `media` 其余功能；按现有 26 份 `docs/design/specs/feature-*.md` 映射，首批 4–6 份，全量份数在映射表产出后实测确定
- 回归风险: 低 — 只新增契约 JSON 与缩减基线，不改运行代码；风险仅在契约字段与真实实现漂移，由 `check-fcs.py` 与 `scan-features.py` 复核
- 后果: B7 基线分 3–4 批递减至 0，契约与用户可见功能一一对应；可逆（删除新增 JSON 即回到基线状态）

**B. 模块级一模块一份大契约**
- 涉及: `docs/standards/feature-contract/examples/`（将新建 9 份模块契约）、`docs/standards/feature-contract/fcs.registry.baseline.json`
- 量化: 9 份契约覆盖 180 个导出方法 / 76 个 URL；`media` 另计 117 方法 / 56 URL
- 回归风险: 中 — 单份契约体量大、与 R1「一功能一契约」粒度冲突，后续功能变更难以定位契约条目
- 后果: B7 基线可较快清零，但契约沦为模块动作清单，后续仍要拆分为功能级契约；可逆但返工成本高

**C. 先薄模块后核心模块**
- 涉及: `docs/standards/feature-contract/examples/`（先建 `files` / `guest` / `tauri` / `tgReadDedup` / `useDaemonWatchdog` 5 份）、`docs/standards/feature-contract/fcs.registry.baseline.json`
- 量化: 5 份契约 / 30 个导出方法 / 2 个 URL；B7 HARD 从 9 降到 4
- 回归风险: 低 — 薄模块契约简单，但 `tg` / `daemon` / `transcode` / `share` 四个高频模块仍无契约
- 后果: 短期基线数字下降最快，但核心功能仍无机器可读契约，B7 剩余 4 条长期挂账；可逆

**D. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（9 条 B7 HARD 基线保留）
- 后果: 功能语义层继续只有 `media.studio-upload` 一份样板；存量 9 模块无契约可校验，后续改动只能靠人读代码/散文

## 4. 若选 A 的推进计划（工程师执行细节，供预览）

1. **映射表**：按模块列出功能 → 现有 spec → 入口组件 → 后端路由，产出 `docs/standards/feature-contract/ADAPTER-NOTES.md` 的覆盖表；不做新设计文档，契约 `identity.anchor` 直接指向既有 spec。
2. **第 1 批**：`tg` 与 `share` 的功能级契约（先监控/入库/筛选与共享配置/令牌），每份补齐 `display` / `actions` / `data_sources` / `flow` / `acceptance`。
3. **第 2 批**：`daemon` 与 `transcode`（下载列表/配置/插件与转码任务），同步核对 `tauri` / `useDaemonWatchdog` 这类薄封装归属。
4. **第 3 批**：`media` 其余功能、`files`、`guest`、`tgReadDedup`。
5. 每批执行：
   - 跑 `python scripts/check-fcs.py --root . --adapter docs/standards/feature-contract/fcs.adapter.json`（0 violation）；
   - 跑 `python scripts/scan-features.py ...`（棘轮通过，更新 `fcs.registry.json` / `FEATURE_REGISTRY.md`，同步裁剪 `fcs.registry.baseline.json`）；
   - 生成物转 LF、裁尾空行后提交，提交信息引 `BUG-1381`。
