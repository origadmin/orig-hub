/**
 * 缓存入库逐行落位号（BUG-952）：纯函数，无 React / 无 DOM 依赖，供验收脚本反向证伪。
 *
 * 三种编号方式的真实落点：
 * - `append`：接在目标季已有最大集号之后（后端 `episodeCount` + 行序）。
 * - `custom`：从自定义起始号起递推。
 * - `fromStart`：**从标题集号最小提示号 `minHint` 起递推**（BUG-952 修复点）；
 *   无标题提示时退化为 1。此前 fromStart 硬编码 `i + 1`，忽略 `minHint`，
 *   导致徽标/后端落点 = EP1，而集行 `epText`(=minHint) 显示 EP2，三者口径不一，
 *   且违反 `docs/standards/ingest-dialog-standard.md:181` 反向证伪条款
 *   （「标题含 EP3 的行落位号 = 3」）。
 *
 * `override`（BUG-902-B 逐集编辑）永远优先于递推。
 */
export type IngestNumberingMode = 'append' | 'fromStart' | 'custom'

export interface IngestRowLandingInput {
  /** 编号方式（与 TgPanel `effNumbering` 同源）。 */
  numbering: IngestNumberingMode
  /** 该行在视频序列中的 0 基下标（图片不占行）。 */
  index: number
  /** 本批标题/文件名能否解析出集号提示。 */
  hasHints: boolean
  /** 解析出的集号最小值（BUG-952 修复后的 fromStart 起点）。 */
  minHint: number
  /** 自定义起始号（custom 模式）。 */
  effStartNoNum: number
  /** 目标季内已有最大集号（append 模式递推基）。 */
  epMaxInSeason: number
  /** 已选剧集的集数（append 模式递推基；缺省 0）。 */
  chosenEpisodeCount: number
  /** BUG-902-B 逐集编辑覆盖值；存在时优先。 */
  override?: number
}

export function ingestRowLanding(p: IngestRowLandingInput): number {
  const base =
    p.numbering === 'append'
      ? p.chosenEpisodeCount + p.index + 1
      : p.numbering === 'custom'
        ? p.effStartNoNum + p.index
        : (p.hasHints ? p.minHint : 1) + p.index
  return p.override ?? base
}
