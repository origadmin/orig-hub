import { useState } from 'react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { patchSeries, setSeriesTags } from '../../api/media'
import type { MediaSeriesDetail, MediaTag } from '../../api/media'
import { TagPicker } from './TagManagerDialog'
import { useTranslation } from '../../i18n'
import { cleanTitle } from '../../lib/titleClean'

/**
 * 年份输入框的默认值来源（BUG-634）。模块加载时取一次即可 —— 面板不跨年存活。
 * 单测/验收注入不了系统时间，故集中在这一处常量，验证据此对账。
 */
const CURRENT_YEAR = new Date().getFullYear()

/**
 * 剧集编辑面板：`title` / `description` / `year` / `tags` **一次提交**（R10）。
 *
 * **BUG-258 产品裁定（kind 收敛）**：剧集类型收敛为唯一值 `series`，本面板
 * **不再渲染任何 kind 编辑控件**（此前是单选项下拉，属于无效 UI）。提交时
 * **不携带 `kind` 键**（缺省 = 后端按「不改」处理），亦无隐藏的 kind 编辑通道。
 * 引擎侧保留 `SERIES_KINDS` 枚举 422 校验与一次性迁移作为数据层防线。
 *
 * 本面板**吸收了原来的独立「改名」铅笔**（`series-title-edit`）：改名能力没有删除，
 * 只是不再单列一个入口 —— 剧集头里「改名」类独立入口数必须为 0（R10 判据）。
 *
 * 提交分三路（都是现状已有的 API，不新增后端契约）：
 *   - `patchSeries(id, { title, description, year })`
 *   - `setSeriesTags(id, ids)`
 *   - 就地新建标签由父层 `onCreateTag` 提供（建完父层刷新，返回 id 让选择器立即勾上）
 *
 * `description` 与 `year` 都是「缺省 = 不改 / `null` = 显式清空」。
 * 年份此前**只发键不发值**：字段为空时展开式把整个 `year` 键省掉，而后端
 * `Option<i64>` 把 `None` 理解为「不改」—— 于是「空」与「不改」在契约上
 * 不可区分，**填错就永远清不掉**。现在按下方的 `yearTouched` 三态下发。
 */
export function SeriesEditPanel(props: {
  series: MediaSeriesDetail
  tags: MediaTag[]
  onClose: () => void
  onSaved: () => void
  onError: (msg: string) => void
  /** 就地新建标签：返回新标签 id（与 `TagPicker.onCreate` 同契约） */
  onCreateTag: (name: string) => Promise<number | null>
}) {
  const { t } = useTranslation()
  const { series, tags, onClose, onSaved, onError, onCreateTag } = props
  const [title, setTitle] = useState(series.title)
  /** BUG-264 D1-a：清理剥空时提示「这条需要手工命名」，而不是静默保留/写空 */
  const [cleanFellBack, setCleanFellBack] = useState(false)
  const [desc, setDesc] = useState(series.description ?? '')
  /**
   * 年份（BUG-634）：空值开框时**预填当前年**。
   *
   * 三态语义随之调整（BUG-258 的 `touched` 保留，只是初值不再恒为 false）：
   *   - 原值非空 ⇒ 预填原值、`touched=false`（不改就不写回，避免无意义 UPDATE）；
   *   - 原值为空 ⇒ 预填当前年、`touched=true`（用户看到的就是「今年」，保存即落库；
   *     否则预填值只是幻觉，下次打开又是空的，等于没填）。
   */
  const prefilledYear = series.year != null ? String(series.year) : String(CURRENT_YEAR)
  const [year, setYear] = useState(prefilledYear)
  const [yearTouched, setYearTouched] = useState(series.year == null)
  const [selected, setSelected] = useState<number[]>(series.tags.map((x) => x.id))
  const [busy, setBusy] = useState(false)

  /**
   * 保存。
   *
   * 标题是列表/卡片的主标识，`NOT NULL` —— **空值前端先拦**：空标题会让剧集在墙上
   * 变成一张无法辨认的卡。前端拦下一道，避免发一次必然 422 的请求。
   */
  const save = async () => {
    const nextTitle = title.trim()
    if (!nextTitle) {
      onError(t('media.series.errTitleEmpty'))
      return
    }
    const yearRaw = year.trim()
    let yearValue: number | null = null
    if (yearRaw !== '') {
      const y = Number(yearRaw)
      if (!Number.isInteger(y) || y < 0) {
        onError(t('media.series.errYear'))
        return
      }
      yearValue = y
    }
    setBusy(true)
    try {
      await patchSeries(series.id, {
        title: nextTitle,
        // 空介绍 = 显式清空（null），不是「不改」
        description: desc.trim() || null,
        // BUG-258 产品裁定：不携带 kind 键（缺省 = 后端按「不改」处理）。
        // 年份三态：碰过就发（空 ⇒ null = 清空），没碰过 ⇒ 省键 = 不改。
        ...(yearTouched ? { year: yearValue } : {}),
      })
      await setSeriesTags(series.id, selected)
      onSaved()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    /*
      BUG-633（用户 2026-10-31 第 1 条）：**点弹窗外不再关闭**。
      旧实现遮罩层挂 `onClick={onClose}`：面板里正在填标题/介绍/年份/标签，
      手一抖点在遮罩上（或拖动选中文本时在遮罩上松手）⇒ 立刻关闭且无确认，
      全部输入静默丢失。本面板承载的是**表单**而非只读信息，误关的代价是重填。
      现在只有「取消 / 保存」能关闭；遮罩仅作视觉分隔与点击拦截。
    */
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6">
      <div
        className="flex max-h-[80vh] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-lg border border-border-subtle bg-surface p-4"
        data-testid="series-edit-panel"
      >
        <h4 className="text-[13px] font-semibold text-fg-strong">
          {t('media.series.editMeta')}
        </h4>

        <label className="flex flex-col gap-1 text-[11px] text-muted">
          <span>{t('media.series.editTitle')}</span>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-7 text-[13px]"
            autoFocus
            data-testid="series-title-input"
          />
          {/* BUG-264 D1-a（用户拍板）：清理是**用户点的按钮**，结果填回输入框，
              可预览/手改/放弃；保存路径一行不改，所以不存在「没看清就被改名」。
              剥空回退原值并提示，绝不写空（空标题在列表里是不可辨识条目，BUG-240）。 */}
          <span className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => {
                const r = cleanTitle(title)
                setTitle(r.text)
                setCleanFellBack(r.fellBack)
              }}
              data-testid="series-title-clean"
            >
              {t('media.title.clean')}
            </Button>
            {cleanFellBack && (
              <span className="text-[11px] text-warning" data-testid="series-title-clean-empty">
                {t('media.title.cleanEmpty')}
              </span>
            )}
          </span>
        </label>

        <label className="flex flex-col gap-1 text-[11px] text-muted">
          <span>{t('media.series.editDesc')}</span>
          <textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder={t('media.descEmptySeries')}
            aria-label={t('media.series.editDesc')}
            data-testid="series-desc-input"
            rows={4}
            className="w-full resize-none rounded-md border border-border-subtle bg-surface px-2 py-1.5 text-[11.5px] text-fg-strong"
          />
        </label>

        {/* BUG-258 产品裁定：不再渲染 kind 编辑控件（单选项下拉属无效 UI，直接删除而非禁用） */}
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[11px] text-muted">
            <span>{t('media.series.editYear')}</span>
            <Input
              /* BUG-634：**不用 `type="number"`** —— 原生 spinner 的上下箭头会挤进
                 96px 宽的框里（用户：「数字上下破坏样式」）。改成文本 + 数字键盘，
                 过滤在 onChange 内做（只留数字，最多 4 位），提交前仍有整数校验。 */
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={year}
              onChange={(e) => {
                setYear(e.target.value.replace(/\D+/g, '').slice(0, 4))
                setYearTouched(true)
              }}
              className="h-7 w-24 text-[11.5px] tabular-nums"
              aria-label={t('media.series.editYear')}
              data-testid="series-year-input"
            />
          </label>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-muted">{t('media.series.editTags')}</span>
          <TagPicker
            tags={tags}
            selected={selected}
            onChange={setSelected}
            onCreate={onCreateTag}
          />
        </div>

        <div className="mt-1 flex justify-end gap-2">
          <Button variant="outline" size="sm" className="h-7 px-3 text-[11px]" onClick={onClose}>
            {t('media.cancel')}
          </Button>
          <Button
            size="sm"
            className="h-7 px-3 text-[11px]"
            disabled={busy || !title.trim()}
            onClick={() => void save()}
            data-testid="series-save"
          >
            {t('media.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}
