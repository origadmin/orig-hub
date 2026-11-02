import { useState } from 'react'
import { Button } from '../ui/button'
import { detachEpisodeImage, mediaItemUrl, patchEpisode } from '../../api/media'
import type { MediaEpisode, MediaSeriesDetail } from '../../api/media'
import { useTranslation } from '../../i18n'
import { HintBubble } from './HintBubble'

/**
 * 单集编辑面板：**标题 + 介绍 + 槽位（季号/集号/结束集号）一次提交**。
 *
 * 契约**完全复用现状 `SeriesDetail.tsx:274-331` 的 `saveEp`**（校验 + `endHint`
 * 归一化提示），只换了承载容器，不改逻辑。
 *
 * 位置：**仅在面板内**。R11 判据明确「说明文案出现在行态即违反 P2」——
 * 「标题/介绍取自内容本身」这句话只在用户**正因此受影响**（即将编辑）时出现。
 *
 * 节点名全部沿用（`episode-season-input` / `episode-no-input` / `episode-end-input` /
 * `episode-title-input` / `episode-save`），它们被多处验收脚本断言。
 */
export function EpisodeEditPanel(props: {
  ep: MediaEpisode
  series: MediaSeriesDetail
  onClose: () => void
  onSaved: () => void
  /** 图片增删替后的刷新（只重取详情，**不**退出编辑态/不丢草稿，BUG-204） */
  onChanged: () => void
  /** 打开本集挂图选择器（增 / 替换；replace-all 语义），对话框仍归 SeriesDetail 容器 */
  onPickImages: () => void
  onError: (msg: string) => void
}) {
  const { t } = useTranslation()
  const { ep, onClose, onSaved, onChanged, onPickImages, onError } = props
  /** 本集标题草稿 —— 改的是**这条内容**的标题（分集会跟着显示同一个名字） */
  const [title, setTitle] = useState(ep.title ?? '')
  const [desc, setDesc] = useState(ep.description ?? '')
  /** 槽位草稿（季号/集号）：与标题/介绍一起在同一面板里提交 */
  const [season, setSeason] = useState(String(ep.season))
  const [no, setNo] = useState(String(ep.episodeNo))
  /**
   * 合集区间终点（BUG-153）：预填既有终点（单集为空串）。
   * 不预填等于用户一保存就把区间冲成单集。
   */
  const [end, setEnd] = useState(ep.episodeNoEnd != null ? String(ep.episodeNoEnd) : '')
  /**
   * BUG-657A：单集级多段不播区间（gaps）。定义权归单集，播放器只执行。
   * 状态为「字符串对」数组（与 BUG-496 同款文本+数字键盘输入），保存时归一化为数字 gaps。
   * 三态：未碰过 = 省键 = 不改；碰过且清空全部 = 发 `null` = 显式清空；否则发 gaps 数组。
   * 空终点 = 到片尾（保存时归一为安全大数，由后端按真实 duration 钳制）。
   */
  const [skipSegments, setSkipSegments] = useState<{ start: string; end: string }[]>(
    (ep.skipSegments && ep.skipSegments.length
      ? ep.skipSegments
      : [{ start: 0, end: Infinity }]
    ).map((g) => ({
      start: g.start > 0 ? String(g.start) : '',
      end: Number.isFinite(g.end) && g.end < 9_999_999 ? String(g.end) : '',
    })),
  )
  const [skipTouched, setSkipTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 图片摘除进行中：禁用全部 × 按钮，避免并发摘除把缩略图列表改乱（BUG-204） */
  const [imgBusy, setImgBusy] = useState(false)
  /** BUG-460：本剧槽位一览默认收起 —— 常态不占版面，要看序列时再展开 */
  const [slotsOpen, setSlotsOpen] = useState(false)

  /**
   * BUG-460：撞号预告。后端在目标槽被占用时**对调**两条（见 `save` 注释），
   * 但原 UI 完全没有表达 ⇒ 用户只能保存后才发现两集换了位置。
   * 这里只做**提示**，不拦提交（对调是后端已能正确处理的行为，拦下反而是假报错）。
   *
   * BUG-720（用户 2026-11-02 第 5 条）：「1~9 的问题仍然没有解决，显示
   * `S1E1 已被本剧另一集占用：保存后两集将对调`。之前逻辑强调过无数次了。」
   *
   * 根因是**判据缺了「改过号」这个前提**，于是面板一打开就报错：
   *   - 没改号时，「目标槽」就是**我自己现在的槽**。此时若数据里另有一条同槽
   *     （重复槽位，历史脏数据），旧判据把它读成「你要去撞别人」，
   *     可 `place_episode_in_slot` 第一行就是 `if from == to { return Ok(false) }`
   *     —— 保存根本不会对调。提示说的是**不会发生的事**。
   *   - 用户于是读作「这一集被另一集占着、怎么改都改不掉」，也就是他说的「无法修复」。
   *
   * 现在分两件事，各自只说自己：
   *   · `slotConflict`（改过号 + 目标槽被另一条占）⇒ 保存会**对调**（真事实，预告）；
   *   · `slotDuplicated`（**本集现在**的槽位在数据里重复）⇒ 数据重复（真事实，不提前提对调）。
   */
  const slotDirty = Number(season) !== ep.season || Number(no) !== ep.episodeNo
  const slotConflict =
    slotDirty &&
    props.series.episodes.some(
      (e) => e.id !== ep.id && e.season === Number(season) && e.episodeNo === Number(no),
    )
  const slotDuplicated = props.series.episodes.some(
    (e) => e.id !== ep.id && e.season === ep.season && e.episodeNo === ep.episodeNo,
  )

  /**
   * 保存本集：**标题 + 介绍 + 槽位**一次提交。
   *
   * 标题与介绍由后端写穿到所指向的条目 —— 分集不持有内容文案的第二份副本，
   * 所以在剧集里改完，媒体库卡片与播放页看到的就是同一个结果。
   * 标题**允许为空**（BUG-200）：集可以没有标题 —— 剧集已经有名称了，清空后单集层
   * 回落到「S1E3」这类槽位标签。清空时下发 `null`（= 显式清空）：此前下发空串会被引擎
   * 按「不改」处理，表现为「保存了但没变」。
   *
   * 集号允许任意值（2、3…不必从 1 连续）；若目标槽已被同剧另一条占用，后端对调两条的
   * 槽位 —— 所以这里不做「号是否重复」的客户端校验，那会把后端已经能正确处理的情形
   * 变成假报错。只挡明显非法的输入（空/非正整数）。
   *
   * 合集区间终点（`episodeNoEnd`）随本次提交一起下发 —— 两集合装在一个文件里的分集
   * 此前只能改起点，这里是它唯一的编辑入口（BUG-153）。
   */
  const save = async () => {
    const s = Number(season)
    const n = Number(no)
    if (!Number.isInteger(s) || s < 1 || !Number.isInteger(n) || n < 1) {
      onError(t('media.episode.errSlot'))
      return
    }
    /*
     * 区间终点（BUG-153）：
     *  - 留空      → `null`，显式表达「改回单集」。**必须传字段**：后端 Option<Option<i64>>，
     *                省略字段是「不改」，那样用户清空输入后区间还在，等于点了保存没反应。
     *  - 非数字    → 拦下（含小数、负数）。
     *  - `<= 起点` → 按单集处理（传 `null`）并提示。
     *
     * 「<= 起点 视为单集」而不是「直接报错」：单个视频装一段集号是本模型的常态，
     * E5-5 与 E5 是同一个东西的两种写法。用户的意图是「它不再是一段」，报错会逼他
     * 把 5 改成 4（更小的数字反而合法）—— 那才是把用户往错的方向推。故这里归一化并
     * 内联说明，让「输入被接受了，且被当成单集」这件事可见。
     */
    const endRaw = end.trim()
    let endValue: number | null = null
    let endHint = ''
    if (endRaw !== '') {
      const m = Number(endRaw)
      if (!Number.isInteger(m) || m < 1) {
        onError(t('media.episode.errEnd'))
        return
      }
      if (m <= n) {
        endValue = null
        endHint = t('media.episode.endNormalized', { end: m, start: n })
      } else {
        endValue = m
      }
    }
    /*
     * BUG-657A：多段不播区间（单集级）。空列表 / 仅空行 = 显式清空（`null`）；
     * 没碰过 = 省键 = 不改。每段 end>start 才是有效 gap（后端归一化也会丢无效段，
     * 这里先做「终点 > 起点」自检，避免「整段被裁光」的播放器假死）。
     * 空终点 = 到片尾（归一为安全大数，由后端按真实 duration 钳制）。
     */
    const TO_END = 9_999_999
    const gaps: { start: number; end: number }[] = []
    let skipInvalid = false
    for (const g of skipSegments) {
      const sRaw = g.start.trim()
      const eRaw = g.end.trim()
      if (sRaw === '' && eRaw === '') continue // 完全空行：忽略
      const s = sRaw === '' ? 0 : Number(sRaw)
      const e = eRaw === '' ? TO_END : Number(eRaw)
      if (!Number.isFinite(s) || !Number.isInteger(s) || s < 0
        || !Number.isFinite(e) || !Number.isInteger(e) || e < 0) {
        skipInvalid = true
        break
      }
      if (e <= s) {
        skipInvalid = true
        break
      }
      gaps.push({ start: s, end: e })
    }
    if (skipInvalid) {
      onError(t('media.series.errSkip'))
      return
    }
    setBusy(true)
    try {
      await patchEpisode(ep.id, {
        // 留空 → `null` = 显式清空（集可以没有标题，见 BUG-200）；非空下发 trim 后的值
        title: title.trim() || null,
        description: desc.trim() || null,
        season: s,
        episodeNo: n,
        // 恒定下发：省略字段 = 后端「不改」，清空区间就永远生效不了
        episodeNoEnd: endValue,
        // BUG-657A 多段不播区间三态：碰过就发（空列表 ⇒ null = 清空），没碰过 ⇒ 省键 = 不改。
        ...(skipTouched ? { skipSegments: gaps.length ? gaps : null } : {}),
      })
      if (endHint) onError(endHint)
      onSaved()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 摘除单张已挂接图片（BUG-204）：DELETE /api/media/episodes/:id/images/:itemId。
   * 只重取详情（`onChanged`）刷新缩略图列表，**不**退出编辑态、不丢草稿 ——
   * 否则用户刚挂好的标题/介绍一并丢失，等于「改图必须先重填本集」。
   */
  const detachImage = async (itemId: number) => {
    setImgBusy(true)
    try {
      await detachEpisodeImage(ep.id, itemId)
      onChanged()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setImgBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid="episode-edit-panel">
      {/* P5 / R11：改写范围说明**只在面板内**且**不常驻** —— BUG-461：收进带圈 ?
          按钮，点击后短时显示（文案原样保留，不再每次打开都占一行）。 */}
      <div className="flex items-center gap-1.5">
        <HintBubble text={t('media.episode.editAffectsAll')} />
      </div>

      {/* 可见标签：标题**可改可清空**这件事必须看得见（此前只有 placeholder，
          用户据此认为「标题不能修改」，见 BUG-200） */}
      <span className="text-[11px] font-medium text-fg-strong">
        {t('media.episode.editTitle')}
      </span>

      <textarea
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t('media.episode.editTitle')}
        aria-label={t('media.episode.editTitle')}
        data-testid="episode-title-input"
        rows={2}
        className="w-full resize-none rounded-md border border-border-subtle bg-surface px-1.5 py-1 text-[12.5px] text-fg-strong [overflow-wrap:anywhere]"
      />

      {/* 槽位：允许任意 ≥1 的整数（2、3…不必从 1 连续）。目标槽被占用时后端对调两条，
          故这里不拦「号重复」。「结束集」是合集区间终点：留空即单集（BUG-153）——
          这是一个视频装多集时唯一能改终点/退回单集的入口。 */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <span>{t('media.episode.editSeason')}</span>
        <input
          type="text"
          inputMode="numeric"
          value={season}
          onChange={(e) => setSeason(e.target.value)}
          aria-label={t('media.episode.editSeason')}
          data-testid="episode-season-input"
          className="h-6 w-14 rounded-md border border-border-subtle bg-surface px-1.5 text-[11px] text-fg-strong"
        />
        <span>{t('media.episode.editEpisodeNo')}</span>
        <input
          type="text"
          inputMode="numeric"
          value={no}
          onChange={(e) => setNo(e.target.value)}
          aria-label={t('media.episode.editEpisodeNo')}
          data-testid="episode-no-input"
          className="h-6 w-14 rounded-md border border-border-subtle bg-surface px-1.5 text-[11px] text-fg-strong"
        />
        <span className="text-muted/70">→</span>
        <input
          type="text"
          inputMode="numeric"
          value={end}
          onChange={(e) => setEnd(e.target.value)}
          placeholder={t('media.episode.editEpisodeNoEnd')}
          aria-label={t('media.episode.editEpisodeNoEnd')}
          data-testid="episode-end-input"
          className="h-6 w-24 rounded-md border border-border-subtle bg-surface px-1.5 text-[11px] text-fg-strong"
        />
        {/* BUG-461：结束集号说明从「与输入框同行的常驻小字」改为带圈 ? 短时气泡 */}
        <HintBubble text={t('media.episode.endHintRow')} />
      </div>

      {/* BUG-460 / BUG-720：撞号预告（只提示，不拦提交 —— 后端对调是既定行为）。
          只有「**改过号**且目标槽被另一条占」才预告对调；没改号时目标槽就是自己，
          谈「被占用」是假信息（后端 `from == to` 直接返回，不对调）。 */}
      {slotConflict ? (
        <p className="text-[10px] leading-relaxed text-amber-500" data-testid="episode-slot-conflict">
          {t('media.episode.slotTaken', { season, no })}
        </p>
      ) : slotDuplicated ? (
        <p className="text-[10px] leading-relaxed text-amber-500" data-testid="episode-slot-duplicated">
          {t('media.episode.slotDuplicated', { season: ep.season, no: ep.episodeNo })}
        </p>
      ) : null}

      {/* BUG-460：序列视角 —— 一张「本剧槽位」一览，先看占用再改号（默认收起，不占版面） */}
      <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="xs"
            className="self-start px-1.5 text-[10.5px] text-accent hover:bg-accent/10"
            onClick={() => setSlotsOpen((v) => !v)}
            aria-expanded={slotsOpen}
            data-testid="episode-slots-toggle"
          >
            {t('media.episode.slotsOwn')} · {props.series.episodes.length}
          </Button>
        {slotsOpen ? (
          <div className="flex flex-wrap gap-1" data-testid="episode-slots">
            {props.series.episodes.map((e) => {
              const on = e.id === ep.id
              // 与当前输入值撞号的那一条标红：改号前就能看见「谁会被换」
              const clash = !on && e.season === Number(season) && e.episodeNo === Number(no)
              const label = `S${e.season}E${e.episodeNo}${
                e.episodeNoEnd != null ? `-${e.episodeNoEnd}` : ''
              }`
              return (
                <span
                  key={e.id}
                  title={e.title ?? ''}
                  data-testid={`episode-slot-chip-${e.id}`}
                  data-current={on ? '1' : '0'}
                  data-clash={clash ? '1' : '0'}
                  className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                    on
                      ? 'bg-accent text-white'
                      : clash
                        ? 'bg-amber-500/15 text-amber-500'
                        : 'bg-surface-2 text-muted'
                  }`}
                >
                  {label}
                </span>
              )
            })}
          </div>
        ) : null}
      </div>

      {/* BUG-204：图片纳入统一编辑 —— 「编辑所有内容」名实相符。
          增/替换 = 挂图选择器（replace-all 语义，勾选即新全集）；删 = 每张缩略图 ×。
          BUG-412：图片区块放在介绍**之前**，与显示态（本集图组 → 本集介绍）保持
          同一顺序，消除「一进编辑态图文位置完全相反」。 */}
      <span className="text-[11px] font-medium text-fg-strong">
        {t('media.episode.sectionImages')}
      </span>
      {/* BUG-464：编辑态缩略图同样改成「列数 × 容器宽度」驱动（原 `h-20 w-28`
          是像素常量，`flex-wrap` 只决定一行放几个、剩余宽度全变死白）。
          下限 88px 略小于显示态 96px：编辑态带 × 钮，格子略紧更好按。 */}
      {(ep.images ?? []).length === 0 ? (
        <p className="text-[11px] text-muted/70" data-testid="episode-edit-images-empty">
          {t('media.episode.noImagesAttached')}
        </p>
      ) : (
        <div
          className="grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2"
          data-testid="episode-edit-images"
        >
          {(ep.images ?? []).map((img) => (
            <span key={img.itemId} className="group relative block">
              {/* BUG-429（用户 2026-10-26：「编辑中的图片展示也需要稍微放大点，
                  这是图片不是ICON」）：原 `h-14 w-20` = 56×80，接近图标尺寸，
                  认不出画面内容。放大到 80×112（+43%），比例不变。 */}
              <img
                src={img.poster ?? mediaItemUrl(img.itemId)}
                alt=""
                loading="lazy"
                className="aspect-[3/4] w-full rounded border border-border-subtle object-cover"
              />
              {/* M0-T04 / BUG-040 / BUG-112：× **常驻半透明**，禁纯 hover 显露
                  （原型 `.sd-remove` 口径：22×22 圆钮、rgba(0,0,0,.65)、opacity .65；
                  悬停卡片或按钮本身 → 1，悬停 × → danger 红（主题令牌 --color-danger））。
                  入口从「纯 hover 才显形」改为「一直可见」—— 触屏/键盘/刚拖完窗口
                  等场景下 opacity-0 等于没有入口，用户看不到就发现不了能力。
                  注：用 `bg-danger` 而非 `bg-destructive` —— 后者本仓未定义（死类，
                  编译不出任何规则），原型 hover 色 `#f43f5e` 由 danger 承担。 */}
              <button
                type="button"
                disabled={imgBusy}
                onClick={() => void detachImage(img.itemId)}
                aria-label={t('media.episode.detachImage')}
                title={t('media.episode.detachImage')}
                data-testid="episode-image-detach"
                className="absolute right-1.5 top-1.5 z-10 flex h-[22px] w-[22px] items-center justify-center rounded-full bg-black/65 text-[13px] leading-none text-white opacity-[.65] transition-opacity duration-150 hover:bg-danger hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-100"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div>
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2.5 text-[11px]"
          onClick={onPickImages}
          data-testid="episode-images-manage"
        >
          {t('media.episode.editImages')}
        </Button>
      </div>

      {/* BUG-412：介绍在图片**之后** —— 与显示态同一顺序，消除「图文相反」。
          BUG-462：介绍是长字段（几十到几百字），与短字段标题共用 `rows={2}` 只会让
          编辑者靠光标在 2 行里读整段。标题保持 2 行（短字段），介绍给 3 行，并把
          `resize-none` 换成 `resize-y` —— 内容再长时用户还有拉高的补救路径。 */}
      <span className="text-[11px] font-medium text-fg-strong">
        {t('media.episode.sectionDesc')}
      </span>
      <textarea
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        placeholder={t('media.descEmptyEp')}
        aria-label={t('media.episode.sectionDesc')}
        data-testid="episode-desc-input"
        rows={3}
        className="w-full resize-y rounded-md border border-border-subtle bg-surface px-2 py-1 text-[11px] text-fg-strong"
      />

      {/*
        ★ BUG-657A：单集级多段不播区间（gaps）—— 定义权归单集，播放器只执行。
        用户直接标记「不播区间」（哪几段跳过），播放器由 skipSegments 逆算可播区间。
        复用 BUG-496 同款文本+数字键盘输入；每段一对 start/end；可增删。
        三态（touched）：没碰过 = 省键 = 不改；碰过且清空 = 发 null = 清空；否则发数组。
      */}
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-fg-mid">{t('player.skipSegment')}</span>
        <span className="text-[10px] text-muted">{t('player.skipSegmentHint')}</span>
        <div className="flex flex-col gap-2">
          {skipSegments.map((g, idx) => (
            <div key={idx} className="flex items-end gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-muted">
                <span>{t('player.skipStart')}</span>
                <input
                  /* BUG-634：与剧集「年份」同一个病 —— `type="number"` 的原生 spinner
                     把 96px 的框挤成「数字 + 上下箭头」两截。改文本 + 数字键盘，
                     只过滤非数字/非小数点字符，提交前仍有数值校验。 */
                  type="text"
                  inputMode="decimal"
                  value={g.start}
                  placeholder="0"
                  onChange={(e) => {
                    const next = skipSegments.map((x, i) =>
                      i === idx ? { ...x, start: e.target.value.replace(/[^\d.]/g, '') } : x,
                    )
                    setSkipSegments(next)
                    setSkipTouched(true)
                  }}
                  className="h-7 w-24 text-[11.5px] rounded-md border border-border-subtle bg-surface px-1.5 text-fg-strong"
                  aria-label={t('player.skipStart')}
                  data-testid={`episode-skip-start-${idx}`}
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-muted">
                <span>{t('player.skipEnd')}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={g.end}
                  placeholder="∞"
                  onChange={(e) => {
                    const next = skipSegments.map((x, i) =>
                      i === idx ? { ...x, end: e.target.value.replace(/[^\d.]/g, '') } : x,
                    )
                    setSkipSegments(next)
                    setSkipTouched(true)
                  }}
                  className="h-7 w-32 text-[11.5px] rounded-md border border-border-subtle bg-surface px-1.5 text-fg-strong"
                  aria-label={t('player.skipEnd')}
                  data-testid={`episode-skip-end-${idx}`}
                />
              </label>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                onClick={() => {
                  setSkipSegments(skipSegments.filter((_, i) => i !== idx))
                  setSkipTouched(true)
                }}
                aria-label={t('media.skipSegmentRemove')}
                data-testid={`episode-skip-remove-${idx}`}
              >
                {t('media.skipSegmentRemove')}
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            className="h-6 w-28 px-2 text-[11px]"
            onClick={() => {
              setSkipSegments([...skipSegments, { start: '', end: '' }])
              setSkipTouched(true)
            }}
            data-testid="episode-skip-add"
          >
            {t('media.skipSegmentAdd')}
          </Button>
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Button
          size="sm"
          className="h-6 px-2.5 text-[11px]"
          disabled={busy}
          onClick={() => void save()}
          data-testid="episode-save"
        >
          {t('media.save')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2.5 text-[11px]"
          onClick={onClose}
        >
          {t('media.cancel')}
        </Button>
      </div>
    </div>
  )
}
