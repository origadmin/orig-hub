import { useEffect, useState } from 'react'
import { DialogShell } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { NativeSelect } from '../ui/select'
import {
  addBlacklist,
  addManualWatermarkCandidate,
  correctWatermarkCandidate,
  decideWatermarkCandidate,
  deleteBlacklist,
  detectWatermarkCandidates,
  ignoreWatermarkCandidate,
  listBlacklist,
  listWatermarkCandidates,
  patchMediaItem,
  patchWatermarkListState,
  setItemTags,
} from '../../api/media'
import type {
  ContentType,
  MediaItem,
  MediaTag,
  WatermarkBlacklistItem,
  WatermarkCandidate,
  WatermarkListRuleState,
  WatermarkVerdict,
} from '../../api/media'
import {
  WATERMARK_VERDICTS,
  useContentTypes,
  contentTypeLabel,
  kindLabelKey,
  mediaItemUrl,
  watermarkVerdictLabelKey,
} from '../../api/media'
import { TagPicker } from './TagManagerDialog'
// 媒体库不直接碰 TG 模块：清缓存是「库」的动作，来源知识封在 mediaSources 里
import {
  clearCachedBytes,
  coverFit,
  fmtSize,
  hasMediaBytes,
  sourceLabelKey,
} from '../../lib/mediaSources'
import { useTranslation } from '../../i18n'
import { cleanTitle } from '../../lib/titleClean'
import { normalizeWatermarkCorrection } from '../../domains/media/watermarkCorrection'

/**
 * 单条内容编辑：**标题 + 介绍 + 标签**（封面由卡片自动抽帧生成，也可在此预览）。
 *
 * 为什么必须有「介绍」位：剧集侧一直有 `description`，条目侧此前只有标题 ——
 * 正文无处可去，只能被塞进标题里，于是同一条 TG 消息在剧集详情页标题干净、
 * 介绍完整，点开视频却是一整坨原文（用户报的「剧集正确、视频错误」）。
 * 两个字段现在同源同切法，编辑也必须成对出现，否则用户改得掉标题、改不掉正文。
 */
export function ItemEditDialog(props: {
  item: MediaItem
  tags: MediaTag[]
  onClose: () => void
  onSaved: () => void
  onError: (msg: string) => void
  /**
   * 就地新建标签（供 `TagPicker` 的「新建 #xxx」使用）。
   *
   * `tags` 是父层传下来的只读列表，本对话框自己没有刷新标签的通道 ——
   * 让用户在打标签时搜不到就得先关掉对话框去「标签管理」绕一圈，是把
   * 两个动作硬拆成两处。创建 + 刷新必须由父层做（它持有 `listTags` 的刷新路径）。
   */
  onCreateTag?: (name: string) => Promise<number | null>
}) {
  const { item, tags, onClose, onSaved, onError, onCreateTag } = props
  const { t } = useTranslation()
  const [title, setTitle] = useState(item.title)
  /** BUG-264 D1-a：清理剥空时提示「这条需要手工命名」 */
  const [cleanFellBack, setCleanFellBack] = useState(false)
  const [desc, setDesc] = useState(item.description ?? '')
  const [selected, setSelected] = useState<number[]>(item.tags.map((t) => t.id))
  /** ②c：内容类型（正片/PV/PT/花絮…）与水印标记 —— 入库冲突对比维度的可编辑入口。 */
  // BUG-1283：类型来自运行时列表；落库值即真源，不用编译期常量门禁回显。
  const contentTypes = useContentTypes()
  const [contentType, setContentType] = useState<ContentType>(item.contentType ?? 'main')
  const [hasWatermark, setHasWatermark] = useState<boolean>(item.hasWatermark === true)
  /** BUG-1085：人工水印判定；未标 = 0，不让「自动检测尚未实现」被误读成原厂。 */
  const [watermarkVerdict, setWatermarkVerdict] = useState<WatermarkVerdict>(
    item.watermarkVerdict ?? 0,
  )
  /** BUG-1250 / WM8：候选是证据，裁定权仍留在下面三态下拉与候选行的三个按钮。 */
  const [candidates, setCandidates] = useState<WatermarkCandidate[]>([])
  const [wmState, setWmState] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'unavailable' | 'error'>('idle')
  const [wmMessage, setWmMessage] = useState('')
  const [detecting, setDetecting] = useState(false)
  /** BUG-1250 黑名单：与候选同屏编辑；增删后重读候选让标识即时刷新。 */
  const [blacklist, setBlacklist] = useState<WatermarkBlacklistItem[]>([])
  const [blacklistInput, setBlacklistInput] = useState('')
  const [blacklistErr, setBlacklistErr] = useState('')
  /** BUG-1377：人工补录/纠正只改候选证据，不改下面的 item verdict 真源。 */
  const [manualText, setManualText] = useState('')
  const [manualConfidence, setManualConfidence] = useState('')
  const [manualError, setManualError] = useState('')
  const [correctingCid, setCorrectingCid] = useState<number | null>(null)
  const [correctText, setCorrectText] = useState('')
  const [correctConfidence, setCorrectConfidence] = useState('')
  const [correctionError, setCorrectionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearing, setClearing] = useState(false)
  /**
   * 有字节才可清；没有时不显示入口（比显示后报 422 诚实）。
   * BUG-132：判据改为与卡片 / 分集**同一套**（后端字节真值）——
   * 原先只看 `filePath`，文件被外部删掉后这里仍显示「清除缓存」，点了才发现没东西可清。
   */
  const canClear = hasMediaBytes(item)

  /** 来源原文（只读事实，D24-A / BUG-310）：条目第一次入库时的名字。 */
  const sourceTitle = (item.sourceTitle ?? '').trim()

  /**
   * 类型文案（BUG-258）：走 `media.kindVideo / kindPhoto / kindAudio / kindFile`
   * 四个既有 i18n 键，与卡片角标共用 `api/media#kindLabelKey` 一份映射。
   *
   * 缺陷原形是 `<p>类型：{item.kind}</p>` —— 硬编码中文标签 + **直接渲染后端原始
   * 枚举**（`video` / `photo` / `audio` / `file`），既没本地化也没说明它是只读的。
   * 用户于是在同一个词「类型」上遇到两种行为：剧集面板**可改**（下拉），
   * 内容弹窗**只读**（纯文本），且两边都不说为什么。
   *
   * 未知类型回落到「文档」而不是**透出原值**：一个界面无法解释的枚举被显示出来，
   * 会被读成「这是一个合法类型」（这正是 BUG-258 病症的一半）。
   */
  const kindText = t(kindLabelKey(item.kind) ?? 'media.kindFile')

  useEffect(() => {
    setTitle(item.title)
    setDesc(item.description ?? '')
    setSelected(item.tags.map((t) => t.id))
    setContentType(item.contentType ?? 'main')
    setHasWatermark(item.hasWatermark === true)
    setWatermarkVerdict(item.watermarkVerdict ?? 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item.title, item.description, item.tags, item.contentType, item.hasWatermark, item.watermarkVerdict])

  // 候选只在打开条目编辑时读一次；裁定后局部刷新，不轮询、不触发生成。
  const loadCandidates = () =>
    listWatermarkCandidates(item.id).then((d) => {
      const list = d.candidates ?? []
      setCandidates(list)
      setWmState(list.length ? 'ready' : 'empty')
    })
  useEffect(() => {
    let alive = true
    setCandidates([])
    setWmMessage('')
    setWmState('loading')
    void listBlacklist().then((list) => { if (alive) setBlacklist(list) }).catch(() => {})
    void listWatermarkCandidates(item.id)
      .then((d) => {
        if (!alive) return
        const list = d.candidates ?? []
        setCandidates(list)
        setWmState(list.length ? 'ready' : 'empty')
      })
      .catch(() => {
        if (!alive) return
        setWmState('error')
      })
    return () => {
      alive = false
    }
  }, [item.id])

  const doAddBlacklist = async () => {
    const text = blacklistInput.trim()
    if (!text) return
    setBlacklistErr('')
    try {
      await addBlacklist(text)
      setBlacklistInput('')
      setBlacklist(await listBlacklist())
      await loadCandidates() // 命中标识实时派生，增删后重读刷新
    } catch (e) {
      setBlacklistErr(e instanceof Error ? e.message : String(e))
    }
  }
  const doDeleteBlacklist = async (id: number) => {
    setBlacklistErr('')
    try {
      await deleteBlacklist(id)
      setBlacklist(await listBlacklist())
      await loadCandidates()
    } catch (e) {
      setBlacklistErr(e instanceof Error ? e.message : String(e))
    }
  }
  /** 名单三态原位切换；候选标识实时派生，改态后重读即变（不重跑 OCR）。 */
  const doSetListState = async (id: number, state: WatermarkListRuleState) => {
    setBlacklistErr('')
    try {
      await patchWatermarkListState(id, state)
      setBlacklist(await listBlacklist())
      await loadCandidates()
    } catch (e) {
      setBlacklistErr(e instanceof Error ? e.message : String(e))
    }
  }

  const doDetectWatermark = async () => {
    setDetecting(true)
    setWmMessage('')
    try {
      await detectWatermarkCandidates(item.id)
      const d = await listWatermarkCandidates(item.id)
      const list = d.candidates ?? []
      setCandidates(list)
      setWmState(list.length ? 'ready' : 'empty')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('watermark-ocr-engine-unavailable')) {
        setWmState('unavailable')
        setWmMessage(t('media.watermark.notConfigured'))
      } else {
        setWmState('error')
        setWmMessage(msg)
      }
    } finally {
      setDetecting(false)
    }
  }

  const doDecideCandidate = async (cid: number, verdict: WatermarkVerdict) => {
    try {
      await decideWatermarkCandidate(item.id, cid, verdict)
      setWatermarkVerdict(verdict)
      const d = await listWatermarkCandidates(item.id)
      setCandidates(d.candidates ?? [])
      setWmState((d.candidates ?? []).length ? 'ready' : 'empty')
      onSaved()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    }
  }

  const doIgnoreCandidate = async (cid: number) => {
    try {
      await ignoreWatermarkCandidate(item.id, cid)
      const d = await listWatermarkCandidates(item.id)
      setCandidates(d.candidates ?? [])
      setWmState((d.candidates ?? []).length ? 'ready' : 'empty')
      onSaved()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    }
  }

  /** BUG-1377：补录只写候选表；成功后只刷新候选列表，不动 item verdict。 */
  const doAddManualCandidate = async () => {
    const normalized = normalizeWatermarkCorrection({
      text: manualText,
      confidence: manualConfidence,
    })
    if (!normalized) {
      setManualError(t('media.watermark.manualInvalid'))
      return
    }
    setManualError('')
    try {
      await addManualWatermarkCandidate(item.id, normalized.text, normalized.confidence)
      setManualText('')
      setManualConfidence('')
      await loadCandidates()
    } catch (e) {
      setManualError(e instanceof Error ? e.message : String(e))
    }
  }

  const beginCorrection = (candidate: WatermarkCandidate) => {
    setCorrectingCid(candidate.id)
    setCorrectText(candidate.text)
    setCorrectConfidence(String(candidate.confidence ?? 0))
    setCorrectionError('')
  }

  /** BUG-1377：纠正候选文字/可信度；请求不带 verdict，item 判定仍由用户裁定。 */
  const doSaveCorrection = async (cid: number) => {
    const normalized = normalizeWatermarkCorrection({
      text: correctText,
      confidence: correctConfidence,
    })
    if (!normalized) {
      setCorrectionError(t('media.watermark.manualInvalid'))
      return
    }
    setCorrectionError('')
    try {
      await correctWatermarkCandidate(item.id, cid, normalized)
      setCorrectingCid(null)
      await loadCandidates()
    } catch (e) {
      setCorrectionError(e instanceof Error ? e.message : String(e))
    }
  }

  const save = async () => {
    setBusy(true)
    try {
      const patch: {
        title?: string
        description?: string | null
        contentType?: ContentType
        hasWatermark?: boolean
        watermarkVerdict?: WatermarkVerdict
      } = {}
      const nextTitle = title.trim()
      if (nextTitle && nextTitle !== item.title) patch.title = nextTitle
      const prevDesc = (item.description ?? '').trim()
      const nextDesc = desc.trim()
      if (nextDesc !== prevDesc) {
        // 空 = 显式清空（后端 nullable 契约）；否则写入新值。
        patch.description = nextDesc || null
      }
      // ②c：只在真的改了才发 —— 老后端不下发这两个字段时，编辑其它字段不会
      // 顺手把类型/水印覆写成默认值。
      if (item.contentType !== undefined && contentType !== item.contentType) {
        patch.contentType = contentType
      }
      if (item.hasWatermark !== undefined && hasWatermark !== (item.hasWatermark === true)) {
        patch.hasWatermark = hasWatermark
      }
      // BUG-1085：只在真的改了判定才发；未标（0）也是显式的合法状态，不靠缺省推断。
      if (watermarkVerdict !== (item.watermarkVerdict ?? 0)) {
        patch.watermarkVerdict = watermarkVerdict
      }
      if (Object.keys(patch).length > 0) await patchMediaItem(item.id, patch)
      await setItemTags(item.id, selected)
      onSaved()
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const doClearCache = async () => {
    setClearing(true)
    try {
      await clearCachedBytes(item.id)
      setConfirmClear(false)
      onSaved()
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setClearing(false)
    }
  }

  return (
    <DialogShell
      title={t('media.item.editMeta')}
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-md"
    >
      <div
        className="flex max-h-[85vh] w-full max-w-md flex-col overflow-y-auto rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"
        data-testid="item-edit-dialog"
      >
        <h2 className="text-base font-semibold text-fg-strong">{t('media.item.editMeta')}</h2>

        <div className="mt-3 flex gap-3">
          <div className="h-20 w-36 shrink-0 overflow-hidden rounded-md bg-surface-2">
            {item.kind === 'photo' ? (
              <img src={mediaItemUrl(item.id)} alt="" className="h-full w-full object-contain" />
            ) : item.poster ? (
              <img src={item.poster} alt="" className={`h-full w-full ${coverFit(item.kind)}`} />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-xl text-muted">
                {item.kind === 'video' ? '🎬' : item.kind === 'audio' ? '🎵' : '📄'}
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-1 text-[10.5px] text-muted">
            {/*
             * 类型：**派生值，只读**（BUG-258）。
             *
             * 刻意渲染成 disabled 的 `<select>` 而不是普通文本：同名的「类型」在
             * 剧集面板里是个可改的下拉，用户在这里看到一个长得像输入框却点不开的控件，
             * 才知道「这一项不能改」。纯文本行做不到这点（BUG-148 裁定：能力边界必须
             * 在用户正因此受阻时**出现在界面上**，而不是留一个看起来能改的同名字段）。
             *
             * `title` 用既有键 `media.episode.editAffectsAll` 说明「取自内容本身」——
             * 这也是**为什么**不可改：`set_item_bytes` 每次按扩展名重算 `kind`，
             * 任何手改都会在下一次字节变更时无声回退。
             */}
            <label className="flex items-center gap-1.5" title={t('media.episode.editAffectsAll')}>
              <span className="shrink-0">{t('media.item.kind')}</span>
              <NativeSelect
                className="min-w-0 flex-1"
                triggerClassName="h-6 cursor-not-allowed bg-surface-2 px-1 text-[10.5px] text-muted opacity-70"
                value={item.kind}
                disabled
                onChange={() => {}}
                ariaLabel={t('media.series.editKind')}
                testId="item-edit-kind"
                options={[{ value: item.kind, label: kindText }]}
              />
            </label>
            {/* 来源（S2）：库只存 `source` 这个可扩展的来源类型，展示层问 mediaSources 拿标签 */}
            <p className="truncate" data-testid="item-edit-source">
              {t('media.fromSource', { source: t(sourceLabelKey(item.source)) })}
            </p>
            {/*
             * 来源原文（D24-A / BUG-310）：**只读事实字段** —— 这条内容第一次被写下的
             * 名字（caption 首行 / 来源原文）。用户改名只动上面的「标题」，本字段不随之
             * 改变，是显名规则「…＞ 来源原文」那一层的真源。
             *
             * 只在**与当前标题不同**时渲染：相同则无信息量（用户读两遍同一个名字），
             * 这正是 BUG-148「能力边界只在用户正因此受阻时出现」的口径。
             */}
            {sourceTitle && sourceTitle !== item.title.trim() ? (
              <p
                className="truncate"
                title={sourceTitle}
                data-testid="item-edit-source-title"
              >
                {t('media.item.sourceTitle', { title: sourceTitle })}
              </p>
            ) : null}
            <p className="truncate">{t('media.item.size', { size: fmtSize(item.size) })}</p>
            {/* P2：filePath 是库内规范形式（相对路径），展示用后端解析好的绝对路径 */}
            <p className="truncate" title={item.absolutePath ?? item.filePath ?? ''}>
              {t('media.item.path', { path: item.absolutePath ?? item.filePath ?? '—' })}
            </p>
            {item.seriesTitle ? (
              <p className="truncate">{t('media.item.series', { series: item.seriesTitle })}</p>
            ) : null}
          </div>
        </div>

        <div className="mt-3 space-y-2">
          <label className="block text-[11px] text-muted" htmlFor="item-edit-title">
            {t('media.item.title')}
          </label>
          <Input
            id="item-edit-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-8 text-xs"
            autoFocus
            data-testid="item-edit-title"
          />
          {/* BUG-264 D1-a：与剧集面板同一条规则、同一个函数（单点） */}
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
              data-testid="item-title-clean"
            >
              {t('media.title.clean')}
            </Button>
            {cleanFellBack && (
              <span className="text-[11px] text-warning" data-testid="item-title-clean-empty">
                {t('media.title.cleanEmpty')}
              </span>
            )}
          </span>
          {/* ②c：内容类型 + 水印。BUG-883：这里是**事后修正**，不是类型的产生点 ——
              产生点是入库动作的批级选择项。两处共用 `CONTENT_TYPES` / 同一 NativeSelect，
              不允许出现两份不同的类型清单。 */}
          <label className="flex items-center gap-2">
            <span className="shrink-0 text-[11px] text-muted">
              {t('media.contentType.label')}
            </span>
            <NativeSelect
              className="min-w-0 flex-1"
              triggerClassName="h-7 text-[11px]"
              value={contentType}
              onChange={(v) => setContentType(v as ContentType)}
              ariaLabel={t('media.contentType.label')}
              testId="item-edit-content-type"
              options={contentTypes
                .filter((x) => x.enabled || x.code === contentType)
                .map((x) => ({ value: x.code, label: contentTypeLabel(x.code, contentTypes) }))}
            />
          </label>
          <label className="flex items-center gap-2 text-[11px] text-fg-strong">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 shrink-0"
              checked={hasWatermark}
              onChange={(e) => setHasWatermark(e.target.checked)}
              data-testid="item-edit-watermark"
            />
            {t('media.contentType.watermark')}
          </label>
          <label className="flex items-center gap-2">
            <span className="shrink-0 text-[11px] text-muted">
              {t('media.watermark.verdictLabel')}
            </span>
            <NativeSelect
              className="min-w-0 flex-1"
              triggerClassName="h-7 text-[11px]"
              value={String(watermarkVerdict)}
              onChange={(v) => setWatermarkVerdict(Number(v) as WatermarkVerdict)}
              ariaLabel={t('media.watermark.verdictLabel')}
              testId="item-edit-watermark-verdict"
              options={WATERMARK_VERDICTS.map((v) => ({
                value: String(v),
                label: t(watermarkVerdictLabelKey(v)),
              }))}
            />
          </label>
          {/* BUG-1250 / WM8：候选区必须与三态判定同屏，否则「识别到了但用户看不见」仍是死链。 */}
          <div className="rounded-md border border-border-subtle bg-surface-2 p-2" data-testid="watermark-candidates-panel">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-fg-strong">
                {t('media.watermark.candidatesTitle')}
              </span>
              {candidates.some((c) => c.listState === 'new') ? (
                <span
                  className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning"
                  data-testid="watermark-new-count"
                  title={t('media.watermark.newCountTitle')}
                >
                  {t('media.watermark.newCount', {
                    n: candidates.filter((c) => c.listState === 'new').length,
                  })}
                </span>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 shrink-0 px-2 text-[11px]"
                disabled={detecting}
                onClick={() => void doDetectWatermark()}
                data-testid="watermark-detect-button"
              >
                {detecting ? t('media.watermark.detecting') : t('media.watermark.detect')}
              </Button>
            </div>
            <p className="mt-1 text-[10px] leading-4 text-muted">{t('media.watermark.detectHint')}</p>
            {/* BUG-1377：人眼读到但 OCR 漏检的文字，在这里补成候选证据。 */}
            <div className="mt-2 border-t border-border-subtle pt-2">
              <div className="text-[11px] font-medium text-fg-strong">
                {t('media.watermark.manualTitle')}
              </div>
              <p className="mt-0.5 text-[10px] leading-4 text-muted">
                {t('media.watermark.manualHint')}
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                <Input
                  value={manualText}
                  onChange={(e) => setManualText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void doAddManualCandidate() } }}
                  placeholder={t('media.watermark.manualPlaceholder')}
                  className="min-w-0 flex-1"
                  data-testid="watermark-manual-text"
                />
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={manualConfidence}
                  onChange={(e) => setManualConfidence(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void doAddManualCandidate() } }}
                  placeholder={t('media.watermark.confidencePlaceholder')}
                  className="w-20 shrink-0"
                  data-testid="watermark-manual-confidence"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 shrink-0 px-2 text-[10px]"
                  onClick={() => void doAddManualCandidate()}
                  data-testid="watermark-manual-add"
                >
                  {t('media.watermark.manualAdd')}
                </Button>
              </div>
              {manualError ? (
                <p className="mt-1 text-[10.5px] text-danger" data-testid="watermark-manual-error">{manualError}</p>
              ) : null}
            </div>
            {wmMessage ? (
              <p className="mt-1 text-[10.5px] text-warning" data-testid="watermark-detect-message">{wmMessage}</p>
            ) : null}
            {!wmMessage && wmState === 'empty' ? (
              <p className="mt-1 text-[10.5px] text-muted" data-testid="watermark-candidates-empty">
                {t('media.watermark.noCandidate')}
              </p>
            ) : null}
            <div className="mt-1 max-h-28 space-y-1 overflow-y-auto">
              {candidates.map((c) => (
                <div
                  key={c.id}
                  className="rounded border border-border-subtle bg-surface px-2 py-1"
                  data-testid="watermark-candidate-row"
                >
                  <div className="flex items-center gap-1">
                    <span className="min-w-0 truncate text-[11px] text-fg-strong" title={c.text}>
                      {c.text}
                    </span>
                    {c.source === 'manual' ? (
                      <span
                        className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent"
                        data-testid="watermark-candidate-source"
                      >
                        {t('media.watermark.manualSource')}
                      </span>
                    ) : null}
                    {typeof c.confidence === 'number' && c.confidence > 0 ? (
                      <span
                        className="shrink-0 text-[10px] text-muted"
                        data-testid="watermark-candidate-confidence"
                      >
                        {Math.round(c.confidence)}%
                      </span>
                    ) : null}
                    {c.listState === 'new' ? (
                      <span
                        className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning"
                        title={t('media.watermark.newTitle')}
                        data-testid="watermark-candidate-new"
                      >
                        {t('media.watermark.newBadge')}
                      </span>
                    ) : null}
                    {c.listState === 'white' ? (
                      <span
                        className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success"
                        title={t('media.watermark.whiteTitle')}
                        data-testid="watermark-candidate-list-state"
                        data-state="white"
                      >
                        {t('media.watermark.whiteBadge')}
                      </span>
                    ) : null}
                    {c.listState === 'middle' ? (
                      <span
                        className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted"
                        title={t('media.watermark.middleTitle')}
                        data-testid="watermark-candidate-list-state"
                        data-state="middle"
                      >
                        {t('media.watermark.middleBadge')}
                      </span>
                    ) : null}
                    {c.blacklisted ? (
                      <span
                        className="shrink-0 rounded bg-danger/15 px-1.5 py-0.5 text-[10px] text-danger"
                        title={t('media.watermark.blacklistHitTitle', { text: c.matchedText ?? '' })}
                        data-testid="watermark-candidate-blacklist-hit"
                      >
                        {t('media.watermark.blacklistHit')}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[10px] text-muted" data-testid="watermark-candidate-meta">
                    {t('media.watermark.candidateMeta', {
                      x: c.bboxX,
                      y: c.bboxY,
                      first: c.firstT,
                      last: c.lastT,
                      span: c.spanSec,
                      coverage: Math.round(c.coverage * 100),
                    })}
                  </div>
                  {c.originalText ? (
                    <div
                      className="mt-0.5 text-[10px] text-fg-mid"
                      data-testid="watermark-candidate-original"
                      title={c.originalText}
                    >
                      {t('media.watermark.originalText', { text: c.originalText })}
                    </div>
                  ) : null}
                  {correctingCid === c.id ? (
                    <div className="mt-1 space-y-1 rounded border border-border-subtle bg-surface-2 p-1">
                      <Input
                        value={correctText}
                        onChange={(e) => setCorrectText(e.target.value)}
                        placeholder={t('media.watermark.manualPlaceholder')}
                        className="h-8 w-full text-[11px]"
                        data-testid="watermark-candidate-correct-text"
                      />
                      <div className="flex gap-1">
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          value={correctConfidence}
                          onChange={(e) => setCorrectConfidence(e.target.value)}
                          placeholder={t('media.watermark.confidencePlaceholder')}
                          className="h-8 w-20 shrink-0 text-[11px]"
                          data-testid="watermark-candidate-correct-confidence"
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="h-8 px-2 text-[10px]"
                          onClick={() => void doSaveCorrection(c.id)}
                          data-testid="watermark-candidate-correct-save"
                        >
                          {t('media.watermark.manualSave')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-[10px]"
                          onClick={() => setCorrectingCid(null)}
                          data-testid="watermark-candidate-correct-cancel"
                        >
                          {t('media.watermark.manualCancel')}
                        </Button>
                      </div>
                      {correctionError ? (
                        <p className="text-[10.5px] text-danger" data-testid="watermark-candidate-correction-error">
                          {correctionError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-[10px]"
                      onClick={() => beginCorrection(c)}
                      data-testid="watermark-candidate-correct"
                      aria-label={t('media.watermark.correctCandidate')}
                    >
                      {t('media.watermark.correctCandidate')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-[10px]"
                      onClick={() => void doDecideCandidate(c.id, 1)}
                      data-testid="watermark-candidate-decide"
                      data-verdict="1"
                    >
                      {t('media.watermark.original')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-[10px]"
                      onClick={() => void doDecideCandidate(c.id, 2)}
                      data-testid="watermark-candidate-decide"
                      data-verdict="2"
                    >
                      {t('media.watermark.dirty')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-[10px]"
                      onClick={() => void doIgnoreCandidate(c.id)}
                      data-testid="watermark-candidate-ignore"
                    >
                      {t('media.watermark.ignoreCandidate')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            {/* BUG-1250：黑名单列表编辑与候选同屏——命中标识的规则就在这里维护。
                与 media_mark 自定义标记分开，不混在一个浮层（BL3）。 */}
            <div className="mt-2 border-t border-border-subtle pt-2" data-testid="watermark-blacklist-editor">
              <div className="text-[11px] font-medium text-fg-strong">
                {t('media.watermark.blacklistTitle')}
              </div>
              <p className="mt-0.5 text-[10px] leading-4 text-muted">
                {t('media.watermark.blacklistHint')}
              </p>
              <div className="mt-1 flex gap-1">
                <Input
                  value={blacklistInput}
                  onChange={(e) => setBlacklistInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void doAddBlacklist() } }}
                  placeholder={t('media.watermark.blacklistPlaceholder')}
                  className="min-w-0 flex-1"
                  data-testid="watermark-blacklist-input"
                />
                <Button type="button" variant="secondary" size="sm" className="h-8 shrink-0 px-2 text-[10px]"
                  onClick={() => void doAddBlacklist()} data-testid="watermark-blacklist-add">
                  {t('media.watermark.blacklistAdd')}
                </Button>
              </div>
              {blacklistErr ? (
                <p className="mt-1 text-[10.5px] text-danger" data-testid="watermark-blacklist-error">{blacklistErr}</p>
              ) : null}
              <div className="mt-1 max-h-20 space-y-0.5 overflow-y-auto">
                {blacklist.map((b) => (
                  <div key={b.id} className="flex items-center gap-2 rounded bg-surface px-2 py-0.5"
                    data-testid="watermark-blacklist-row">
                    <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-fg-mid" title={b.text}>{b.text}</span>
                    <select
                      value={b.state}
                      onChange={(e) => void doSetListState(b.id, e.target.value as WatermarkListRuleState)}
                      className="h-6 shrink-0 rounded border border-border-subtle bg-surface-2 px-1 text-[10px] text-fg-mid"
                      aria-label={t('media.watermark.listStateLabel')}
                      title={t('media.watermark.listStateLabel')}
                      data-testid="watermark-list-state"
                      data-state={b.state}
                    >
                      <option value="black">{t('media.watermark.stateBlack')}</option>
                      <option value="white">{t('media.watermark.stateWhite')}</option>
                      <option value="middle">{t('media.watermark.stateMiddle')}</option>
                    </select>
                    <button type="button" className="shrink-0 rounded px-1 text-[10px] text-muted hover:text-danger"
                      onClick={() => void doDeleteBlacklist(b.id)} data-testid="watermark-blacklist-delete"
                      title={t('media.watermark.blacklistDelete')}>✕</button>
                  </div>
                ))}
                {blacklist.length === 0 ? (
                  <p className="text-[10px] text-muted" data-testid="watermark-blacklist-empty">
                    {t('media.watermark.blacklistEmpty')}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
          <label className="block text-[11px] text-muted" htmlFor="item-edit-desc">
            {t('media.item.desc')}
            <span className="ml-1 text-[10px] text-muted/70">
              {t('media.item.descHint')}
            </span>
          </label>
          {/* 介绍天然是多行内容：单行 Input 会把长介绍截成一行（用户实测反馈） */}
          <textarea
            id="item-edit-desc"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder={t('media.item.descPlaceholder')}
            rows={4}
            className="w-full resize-none rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-xs text-fg-strong placeholder:text-muted"
            data-testid="item-edit-desc"
          />
          <label className="block text-[11px] text-muted">{t('media.tags')}</label>
          <TagPicker
            tags={tags}
            selected={selected}
            onChange={setSelected}
            onCreate={onCreateTag}
          />
        </div>

        <div className="mt-4 flex flex-col gap-2">
          {/*
           * 清缓存独立成行：与「取消 / 保存」并排会出现两个「取消」（确认条的取消
           * 与关对话框的取消），语义不同的同名按钮挨在一起就是误操作源头。
           */}
          <div className="flex min-w-0 items-center gap-2" data-testid="item-cache-zone">
            {!canClear ? (
              <span className="text-[10.5px] text-muted" data-testid="item-clear-cache-na">
                {t('media.item.cacheNone')}
              </span>
            ) : confirmClear ? (
              <>
                <span
                  className="min-w-0 flex-1 truncate text-[10.5px] text-muted"
                  data-testid="item-clear-cache-confirm"
                >
                  {t('media.item.cacheConfirm')}
                </span>
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-7 shrink-0 px-2 text-[10.5px]"
                  disabled={clearing}
                  onClick={() => void doClearCache()}
                  data-testid="item-clear-cache-yes"
                >
                  {t('media.confirm')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 px-2 text-[10.5px]"
                  onClick={() => setConfirmClear(false)}
                  data-testid="item-clear-cache-no"
                >
                  {t('media.item.cacheKeep')}
                </Button>
              </>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs"
                onClick={() => setConfirmClear(true)}
                data-testid="item-clear-cache"
              >
                {t('media.item.cacheClear')}
              </Button>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" className="h-8 px-3 text-xs" onClick={onClose}>
              {t('media.cancel')}
            </Button>
            <Button
              size="sm"
              className="h-8 px-3 text-xs"
              disabled={busy}
              onClick={() => void save()}
              data-testid="item-edit-save"
            >
              {busy ? t('media.item.saving') : t('media.save')}
            </Button>
          </div>
        </div>
      </div>
    </DialogShell>
  )
}
