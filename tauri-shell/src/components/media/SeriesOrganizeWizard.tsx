import { useMemo, useState } from 'react'
import { DialogShell } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import {
  organizeSeriesApply,
  organizeSeriesPreview,
  type OrganizeReport,
  type OrganizeRow,
  type SeriesOrganizeReq,
} from '../../api/media'
import { useTranslation } from '../../i18n'
import { cn } from '../../lib/utils'
import { DirectoryPicker } from '../DirectoryPicker'
import { isTauri } from '../../lib/env'

/**
 * **剧集级整理向导**（BUG-469）—— 以一部剧为单位、按资产类型分派目录。
 *
 * ## 解决什么
 *
 * 条目级整理（BUG-311 / OrganizeWizard）的输入是「条目 id 集合」，剧集结构
 * （季 / 集 / 图归属 / 文字）在入口处就被摊平 —— 无法表达
 * 「视频进 `Season 01/`、图片进 `extras/`、文字导出成 metadata」。
 * 本组件的输入是 **seriesId**：三类资产各自一个子模板，可整组关掉（只整视频）。
 *
 * ## 安全边界（完整继承 BUG-311 四条红线，引擎夹具锁死）
 *
 * - 绝不修改 blob 或 `media_item.file_path`（播放永远走 blob）；
 * - 幂等：已就位 ⇒ `skip`，可反复重跑；
 * - 同名加序号，绝不静默覆盖；
 * - 产物不是唯一字节源。
 * 唯一差异动作是 `write`（metadata.json）：**派生数据** —— 内容一致 ⇒ skip，
 * 不一致 ⇒ 覆盖写（预览 note 如实标注）。
 */
export function SeriesOrganizeWizard(props: {
  seriesId: number
  seriesTitle: string
  onClose: () => void
  onError: (msg: string) => void
}) {
  const { seriesId, seriesTitle, onClose, onError } = props
  const { t } = useTranslation()
  const [includeVideo, setIncludeVideo] = useState(true)
  const [includeImages, setIncludeImages] = useState(true)
  const [includeText, setIncludeText] = useState(true)
  const [videoTemplate, setVideoTemplate] = useState(
    t('media.seriesOrganize.videoTemplateDefault'),
  )
  const [imageTemplate, setImageTemplate] = useState(
    t('media.seriesOrganize.imageTemplateDefault'),
  )
  const [metadataFile, setMetadataFile] = useState('metadata.json')
  const [targetDir, setTargetDir] = useState('')
  const [preview, setPreview] = useState<OrganizeReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [applying, setApplying] = useState(false)
  const [result, setResult] = useState<OrganizeReport | null>(null)

  const rows = useMemo(() => result?.rows ?? preview?.rows ?? [], [result, preview])
  const summary = result?.summary ?? preview?.summary

  const anyGroup = includeVideo || includeImages || includeText
  const canPreview = anyGroup && targetDir.trim().length > 0 && !busy
  const actionable = (summary?.total ?? 0) - (summary?.missing ?? 0) - (summary?.blocked ?? 0)

  const buildReq = (): SeriesOrganizeReq => ({
    seriesId,
    targetDir: targetDir.trim(),
    includeVideo,
    includeImages,
    includeText,
    videoTemplate: videoTemplate.trim(),
    imageTemplate: imageTemplate.trim(),
    metadataFile: metadataFile.trim() || undefined,
  })

  const runPreview = async () => {
    setBusy(true)
    try {
      setResult(null)
      setPreview(await organizeSeriesPreview(buildReq()))
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const runApply = async () => {
    setApplying(true)
    try {
      const r = await organizeSeriesApply(buildReq())
      setResult(r)
      setPreview(null)
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setApplying(false)
    }
  }

  /** 动作徽标：颜色即语义（与条目级 OrganizeWizard 同款）。 */
  const actionStyle: Record<string, string> = {
    link: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600',
    copy: 'border-sky-500/40 bg-sky-500/10 text-sky-600',
    skip: 'border-border-subtle bg-surface-2 text-muted',
    missing: 'border-amber-500/40 bg-amber-500/10 text-amber-600',
    blocked: 'border-destructive/40 bg-destructive/10 text-destructive',
    write: 'border-violet-500/40 bg-violet-500/10 text-violet-600',
  }

  /** 预览行按资产类型分组（video → image → text），组头如实计数（0 组不出现）。 */
  const groups = useMemo(() => {
    const order: Array<'video' | 'image' | 'text'> = ['video', 'image', 'text']
    return order
      .map((g) => ({ g, items: rows.filter((r) => r.assetType === g) }))
      .filter((x) => x.items.length > 0)
  }, [rows])

  const toggleRow = (
    checked: boolean,
    setter: (v: boolean) => void,
    label: string,
    testid: string,
  ) => (
    <label className="flex items-center gap-2 text-[11px] text-fg" data-testid={testid}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => setter(e.target.checked)}
        className="h-3.5 w-3.5 accent-[var(--accent,#3b82f6)]"
      />
      {label}
    </label>
  )

  return (
    <DialogShell
      title={t('media.seriesOrganize.title', { title: seriesTitle })}
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-3xl"
    >
      <div
        className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-lg border border-border-subtle bg-surface shadow-lg"
        data-testid="series-organize-wizard"
      >
        <h4 className="border-b border-border-subtle/60 px-4 py-3 text-[13px] font-semibold text-fg-strong">
          {t('media.seriesOrganize.title', { title: seriesTitle })}
        </h4>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {/* ① 资产组开关 + 各组子模板 */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {toggleRow(includeVideo, setIncludeVideo, t('media.seriesOrganize.groupVideo'), 'series-organize-include-video')}
              {toggleRow(includeImages, setIncludeImages, t('media.seriesOrganize.groupImages'), 'series-organize-include-images')}
              {toggleRow(includeText, setIncludeText, t('media.seriesOrganize.groupText'), 'series-organize-include-text')}
            </div>

            {includeVideo ? (
              <div>
                <label className="block text-[11px] text-muted" htmlFor="series-organize-video-template">
                  {t('media.seriesOrganize.videoTemplate')}
                </label>
                <Input
                  id="series-organize-video-template"
                  value={videoTemplate}
                  onChange={(e) => setVideoTemplate(e.target.value)}
                  className="mt-1 h-8 text-xs"
                  data-testid="series-organize-video-template"
                />
              </div>
            ) : null}
            {includeImages ? (
              <div>
                <label className="block text-[11px] text-muted" htmlFor="series-organize-image-template">
                  {t('media.seriesOrganize.imageTemplate')}
                </label>
                <Input
                  id="series-organize-image-template"
                  value={imageTemplate}
                  onChange={(e) => setImageTemplate(e.target.value)}
                  className="mt-1 h-8 text-xs"
                  data-testid="series-organize-image-template"
                />
              </div>
            ) : null}
            {includeText ? (
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-[11px] text-muted" htmlFor="series-organize-metafile">
                  {t('media.seriesOrganize.metadataFile')}
                </label>
                <Input
                  id="series-organize-metafile"
                  value={metadataFile}
                  onChange={(e) => setMetadataFile(e.target.value)}
                  className="h-8 w-48 text-xs"
                  data-testid="series-organize-metafile"
                />
              </div>
            ) : null}
            <p className="text-[10px] leading-relaxed text-muted/80">
              {t('media.seriesOrganize.varsHint')}
            </p>
          </div>

          {/* ② 产物根目录 */}
          <div>
            <label className="block text-[11px] text-muted" htmlFor="series-organize-target">
              {t('media.organize.targetDir')}
            </label>
            <div className="mt-1 flex items-center gap-2">
              <Input
                id="series-organize-target"
                value={targetDir}
                onChange={(e) => setTargetDir(e.target.value)}
                placeholder={t('media.organize.targetPlaceholder')}
                className="h-8 min-w-0 flex-1 text-xs"
                data-testid="series-organize-target"
              />
              {isTauri() ? (
                <DirectoryPicker value={targetDir} onChange={setTargetDir} />
              ) : null}
            </div>
            <p className="mt-1 text-[10px] leading-relaxed text-muted/80">
              {t('media.organize.targetHint')}
            </p>
          </div>

          {/* ③ 汇总 + 预览全表（按资产组分节） */}
          {summary ? (
            <div className="space-y-2" data-testid="series-organize-summary">
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-muted">{t('media.organize.summary')}</span>
                {(['link', 'copy', 'write', 'skip', 'missing', 'blocked'] as const).map((k) => (
                  <span
                    key={k}
                    className={cn(
                      'rounded border px-1.5 py-0.5 text-[10px] tabular-nums',
                      (summary[k] ?? 0) > 0 ? actionStyle[k] : 'border-transparent text-muted/50',
                    )}
                    data-testid={`series-organize-sum-${k}`}
                  >
                    {t(`media.organize.action.${k}`)} {summary[k] ?? 0}
                  </span>
                ))}
                {result ? (
                  <span className="text-emerald-600 tabular-nums" data-testid="series-organize-written">
                    {t('media.organize.written', { n: result.summary.written })}
                  </span>
                ) : null}
              </div>

              {groups.map(({ g, items }) => (
                <div key={g}>
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                    {t(`media.seriesOrganize.group.${g}`)} · {items.length}
                  </div>
                  <ul className="divide-y divide-border-subtle/40 rounded border border-border-subtle/60">
                    {items.map((r: OrganizeRow, idx: number) => (
                      <li
                        key={`${r.itemId}-${idx}`}
                        className="flex items-start gap-2 px-2 py-1.5 text-[11px]"
                      >
                        <span
                          className={cn(
                            'mt-0.5 shrink-0 rounded border px-1 py-px text-[9.5px]',
                            actionStyle[r.action] ?? actionStyle.blocked,
                          )}
                          data-testid={`series-organize-row-action-${r.itemId}`}
                        >
                          {t(`media.organize.action.${r.action}`)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-fg-strong" title={r.targetPath}>
                            {r.targetPath}
                          </span>
                          {r.note ? (
                            <span className="block truncate text-[10px] text-muted" title={r.note}>
                              {r.note}
                            </span>
                          ) : null}
                          {r.conflict ? (
                            <span className="block text-[10px] text-amber-600">
                              {t('media.organize.conflict')}
                            </span>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle/60 px-4 py-3">
          <span className="text-[10px] text-muted/80">{t('media.organize.safeHint')}</span>
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" className="h-8 px-3 text-xs" onClick={onClose}>
              {t('media.cancel')}
            </Button>
            {result ? (
              <Button size="sm" className="h-8 px-3 text-xs" onClick={onClose}>
                {t('media.done')}
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-3 text-xs"
                  disabled={!canPreview}
                  onClick={() => void runPreview()}
                  data-testid="series-organize-preview"
                >
                  {busy ? t('media.item.saving') : t('media.organize.preview')}
                </Button>
                <Button
                  size="sm"
                  className="h-8 px-3 text-xs"
                  disabled={!preview || actionable <= 0 || applying}
                  onClick={() => void runApply()}
                  data-testid="series-organize-apply"
                >
                  {applying ? t('media.item.saving') : t('media.organize.apply')}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </DialogShell>
  )
}
