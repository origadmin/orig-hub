import type { MediaEpisode } from '../../api/media'
import { deliveryStateWord } from '../../api/media'
import type { TgCacheTask } from '../../types'
import { resolveCacheStatus, cacheStatusWord } from '../../lib/cacheStatus'
import { useTranslation } from '../../i18n'
import { episodeCacheStatus, episodeRecacheCandidates } from '../../lib/mediaSources'
import { hasMediaBytes } from '../../lib/tgmedia'
import { useStabilizedEpisodeState } from '../../lib/episodeStateStabilizer'

/**
 * 分集播放状态灯 —— **唯一实现**（BUG-697 立项，BUG-721 抽公用，BUG-732 补档）。
 *
 * 立项原话（用户 2026-11-02 第 4 条）：「视频针对播放应该有状态灯(后端好像有转码?),
 * 可直接播放, 处理中, 完成, 出问题了. 这些状态都需要评估.」
 *
 * 为什么必须抽出来（BUG-721）：同一部剧的分集列表出现在**两个地方** ——
 * 剧集详情左栏（`SeriesDetail`）与播放页右栏（`EpisodeList`）。上一版只在剧集详情
 * 实现了灯，播放页列表没有，用户 2026-11-02 第 4 条复报「播放页面列表缺少之前提出的
 * 可播放状态. 严重疏漏问题.」—— 同一份事实在两处出现不同答案，根因就是**两份实现**。
 * 现在灯与判据只此一份，两处共用（与 BUG-490「播放只有一个入口」同一条纪律）。
 *
 * ★ BUG-732（用户 2026-11-03 第 3 批第 2 条）：「灯负责每个状态,当前缺少部分状态灯.
 *   出问题处理没有提醒和处理方式.」—— 五档，`data-state` 可核：
 *
 * - `playable` **已缓存**：有字节（**字节优先于任务记录**，见下）；
 *   ★ BUG-762（用户 2026-11-03）：词从「可直接播放」改「已缓存」——这颗灯只知
 *   「字节在盘」，**不等于**「流能解/浏览器能播」（播放能力只有播放器在播时才可观测，
 *   转码流卡住时由播放器的失败遮罩兜底）。让「有字节」冒充「能播」就是把芯片
 *   代表不了的状态记在它名下（用户原话「他凭什么能代表别人? 别人自己都有自己的状态?」）。
 * - `processing` **处理中**：该集有排队/在跑的缓存任务；
 * - `error` **出问题**：转码失败过，或缓存失败/中断（★ BUG-977 起不再有
 *   「完成却无字节」这一档：任务记录说完成不等于没有字节，字节事实只由
 *   `hasMediaBytes` 回答）；
 * - `cancelled` **已取消**：任务被用户取消且没有字节 —— 它**不会**自己再跑，
 *   说成「待处理」就是骗人（活库 19 条）；
 * - `missing` **待处理**：无字节、无任务、无失败 —— 还没轮到它。
 *
 * ★ 判定顺序是判据的一部分（BUG-697 第 5 次复报的根因就是顺序）：
 *   `转码失败 → **在途任务**（queued/running）→ 有字节即 playable →
 *   无字节才看失败/取消 → 待处理`。
 *   旧顺序先判 `cacheBad` 再看字节，而 `done` 又被无条件映射成 `done-no-bytes`
 *   ⇒ 活库 459 集里 198 集「有字节且缓存完成」被点亮成「出问题」（48.6% 红灯是假的）。
 *   **字节态的真源只有一个：`hasMediaBytes`**；任务记录只解释「为什么还没有字节」。
 *
 * 「完成」为什么不单独占一档：它的**可观测结果就是「能播」**，与 `playable` 是同一事实的
 * 两个说法；另起一档会出现「既能播又是完成」的双灯。这一档的原始事实改用
 * `data-cached="1|0"` 暴露（字节是否已落地），需要区分时读它。
 */
export type EpPlayState =
  | 'playable'
  /** BUG-1056：有字节但浏览器解不了底层格式（`directPlayable === false`）——
   *  点开必失败，必须走显式兼容副本出口。它不是「待处理」也不是「出问题」：
   *  字节在盘、无任务失败，缺的只是浏览器解码能力。禁播并给修复出口。 */
  | 'unplayable'
  | 'processing'
  | 'error'
  | 'cancelled'
  | 'missing'

/** 转码失败记录（`probeMediaStream` 探到的内容级事实） */
export type TranscodeFailInfo = {
  reason: string | null
  attempts: number
  retryAt: number
  /** BUG-710：自动重试用尽（终态）。此时不再显示「N 分钟后自动重试」。 */
  exhausted: boolean
}

export type TranscodeFailMap = Record<number, TranscodeFailInfo>
export type CacheTaskMap = Record<string, TgCacheTask | null>

// ★ BUG-845：缓存状态唯一消费点在 `lib/cacheStatus.ts`（纯函数、无 React 依赖，
// 可被 verify 脚本直接加载做反向证伪）。本文件只消费，绝不复制第二份实现 ——
// 「同一符号既本地定义又 re-export」是 esbuild Multiple exports 的全灭类缺陷。
export function episodePlayState(
  ep: MediaEpisode,
  transcodeFail: TranscodeFailMap,
  cacheTasks: CacheTaskMap,
): EpPlayState {
  // ① 内容级失败：转码试过了、失败了 —— 这是最硬的事实，压过一切
  if (transcodeFail[ep.itemId] !== undefined) return 'error'
  const ref = episodeRecacheCandidates(ep)[0]?.ref ?? null
  const task = ref ? (cacheTasks[ref] ?? null) : null
  const st = resolveCacheStatus(ep, task)
  /**
   * ★ BUG-977（用户 2026-11-13「逻辑完全不对. 缓存了没法播放.」）：
   * 「处理中」只由**在途任务**驱动。
   *
   * 旧实现 `if (st === 'queued' || st === 'caching') return 'processing'` 把后端
   * `caching` 直接当成进行态。但后端 `derive_cache_status()` 的 `caching` 含义是
   * 「**有字节、H.264 兼容代理未落盘**」—— 代理只在播放 / 播放窗口声明 / 显式
   * `?bake=1` 时才生成，没有后台推进者，这一档常常是**没人推进的静止态**。
   * 把它渲染成「处理中 · 缓存中」= 界面在声称一件没有人在做的事，用户永远等不到头。
   *
   * 正确判据：有 `queued` / `running` 任务 ⇒ 真在处理；否则交给下面的字节判定
   * （有字节 = `playable`，见 BUG-979）。
   */
  const taskActive = task?.status === 'queued' || task?.status === 'running'
  if (taskActive) return 'processing'
  /**
   * ★ BUG-979（用户 2026-11-13「核心是视频到底能不能放? 能放为什么要预烤?」）：
   * **有字节就是已缓存，不再有「待优化」这一档。**
   *
   * 上一版在这里写 `hasMediaBytes(ep) ? (ep.streamReady === false ? 'preparing' : 'playable')`，
   * 把「H.264 兼容代理是否落盘」这个**实现细节**升格成了用户可见状态。实测推翻了这个前提：
   *
   * | 场景 | 首帧 | 15s 内时间轴推进 |
   * |---|---|---|
   * | 有代理（`x-orig-stream: proxy`） | 1.4s | 14.96s |
   * | 无代理（`x-orig-stream: live`） | 1.7–4.7s | 14.96s |
   *
   * 也就是说「没有代理」照样出画、照样不卡 —— 用户点开就能看。既然如此，
   * 给它挂一个「待优化 · 首次播放自动转码」就是在**声称一件用户不需要做的事**
   * （用户原话：「能放为什么要预烤? 这个逻辑不对啊」）。更糟的是它把正在流畅
   * 播放的那一集也标成「待优化」，用户读到的信息与眼前画面直接矛盾。
   *
   * 代理缺席只影响**起流要等几秒**，那是播放器里的瞬时反馈（`player.preparingStream`），
   * 不是列表行的常驻状态。行只回答一个问题：**这一集有没有内容**。
   *
   * 与 BUG-783 裁定的关系：那条裁定（「只有可以直接流畅播放的才叫已缓存」）的事实前提
   * 是「源 mp4 的 moov 在尾部、浏览器要几乎整段下完才出第一帧」。现在这条路径由
   * 服务端转码解决，有字节即可播 —— 判据随事实更新，不是推翻裁定。
   */
  /**
   * ★ BUG-1056（「评估状态有没有遗漏，不能漏」）：有字节还要分两种。
   *   `directPlayable === false` = 浏览器解不了底层格式（MPEG-TS / HEVC / MPEG-4 Part2…），
   *   点开必失败 —— 真栈 592 集里 **75 集（12.7%）**属此类，此前一律误报绿灯「已缓存」，
   *   与真正能放的 291 集共用一档，正是漏掉的状态。它必须单列：禁播 + 兼容副本出口。
   *   `true` / `null`（未探测）保持 playable ——「没有信息」≠「解不动」（BUG-1047 A）。
   *   判据只读后端下发的 `ep.directPlayable`，不在前端重跑黑名单（单一真源）。
   */
  if (hasMediaBytes(ep)) return ep.directPlayable === false ? 'unplayable' : 'playable'
  // ④ 无字节：`cancelled` 不会自己再跑，与 `failed` 必须分开说
  if (task?.status === 'cancelled') return 'cancelled'
  if (st === 'failed') return 'error'
  return 'missing'
}

/**
 * 五档 → 词 + 副信息。**唯一实现**：灯、顶栏芯片、`title` 全读它（不各写一份 switch）。
 *
 * `detail` 是同一状态下的**处置差异**：转码失败还在自动重试 vs 已放弃，是两种处置
 * （等 vs 手点重建）。用户报的「出问题没有提醒和处理方式」，提醒的一半就在这里。
 */
/** BUG-815：缓存进度文案 —— 从 `TgCacheTask` 的字节心跳派生，给「处理中 / 排队」一颗可见进度。 */
function cacheProgressText(
  task: TgCacheTask | null,
  t: ReturnType<typeof useTranslation>['t'],
): string | null {
  if (!task) return null
  const bytes = task.progressBytes
  const total = task.progressBytesTotal
  if (bytes != null && total && total > 0) {
    const pct = Math.min(100, Math.round((bytes / total) * 100))
    return t('media.episode.cacheProgressPct', { pct }, `${pct}%`)
  }
  if (bytes != null) {
    const mb = (bytes / 1048576).toFixed(0)
    return t('media.episode.cacheProgressBytes', { mb }, `已下载 ${mb} MB`)
  }
  if (task.status === 'queued') return t('media.episode.cacheQueued', undefined, '排队中')
  return null
}

export function playStateHint(
  ep: MediaEpisode,
  transcodeFail: TranscodeFailMap,
  cacheTasks: CacheTaskMap,
  t: ReturnType<typeof useTranslation>['t'],
): { state: EpPlayState; word: string; detail: string | null } {
  const state = episodePlayState(ep, transcodeFail, cacheTasks)
  if (state === 'playable')
    return { state, word: t('media.episode.statePlayable', undefined, '已缓存'), detail: null }
  if (state === 'unplayable')
    return {
      state,
      word: t('media.episode.stateUnplayable', undefined, '无法播放'),
      detail: t('media.episode.stateUnplayableHint', undefined, '格式需转码副本'),
    }
  if (state === 'processing') {
    const ref = episodeRecacheCandidates(ep)[0]?.ref ?? null
    const task = ref ? (cacheTasks[ref] ?? null) : null
    return {
      state,
      word: t('media.episode.stateProcessing', undefined, '处理中'),
      detail: cacheProgressText(task, t),
    }
  }
  if (state === 'cancelled')
    return { state, word: t('media.episode.stateCancelled', undefined, '已取消'), detail: null }
  if (state === 'missing')
    return { state, word: t('media.episode.stateMissing', undefined, '待处理'), detail: null }

  // ---- error：按**原因**分词，并给出「会不会自己好」 ----
  const tf = transcodeFail[ep.itemId]
  if (tf) {
    const word = t('media.episode.transcodeFailed', undefined, '转码失败')
    const detail = tf.exhausted
      ? t('media.episode.transcodeExhausted', undefined, '已停止自动重试')
      : tf.retryAt > 0
        ? t('media.episode.transcodeRetryAt', {
            time: new Date(tf.retryAt * 1000).toLocaleTimeString(undefined, {
              hour: '2-digit',
              minute: '2-digit',
            }),
          })
        : tf.attempts > 0
          ? t('media.episode.transcodeAttempts', { n: tf.attempts })
          : null
    return { state, word, detail }
  }
  const ref = episodeRecacheCandidates(ep)[0]?.ref ?? null
  const kind = episodeCacheStatus(ref ? (cacheTasks[ref] ?? null) : null).kind
  if (kind === 'interrupted')
    return { state, word: t('media.episode.cacheInterrupted', undefined, '缓存中断'), detail: null }
  // BUG-977：不再有 `done-no-bytes` —— 「任务记录说完成」不是「现在没有内容」的证据，
  // 那句自相矛盾的「缓存完成但无内容」已随判据一起删除。
  return { state, word: t('media.episode.cacheFailed', undefined, '缓存失败'), detail: null }
}

/** 兼容旧调用点：只要词。内部走 `playStateHint`，不复制第二份 switch。 */
export function playStateWord(
  st: EpPlayState,
  transcodeFailed: boolean,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  if (st === 'playable') return t('media.episode.statePlayable', undefined, '已缓存')
  if (st === 'unplayable') return t('media.episode.stateUnplayable', undefined, '无法播放')
  if (st === 'processing') return t('media.episode.stateProcessing', undefined, '处理中')
  if (st === 'cancelled') return t('media.episode.stateCancelled', undefined, '已取消')
  if (st === 'error')
    return transcodeFailed
      ? t('media.episode.transcodeFailed', undefined, '转码失败')
      : t('media.episode.stateError', undefined, '出问题')
  return t('media.episode.stateMissing', undefined, '待处理')
}

/**
 * 五档 → 灯色（点与文字共用一份，避免两处各挑颜色）。
 *
 * ★ BUG-790（用户 2026-11-04「为什么有一集没有状态点? 这是什么状态?」）：
 *   `error` 用了 `bg-destructive`、`missing` 用了 `bg-border`，而这两个 token 在
 *   `styles.css @theme inline` **从未定义** ⇒ Tailwind 不产出规则 ⇒ 圆点没有背景色，
 *   视觉上整行「没有点」，用户读不出这是「出问题」还是「待处理」。
 *   现在六档一律只用**已定义**的有效 token；同时 `styles.css` 补了同名别名，
 *   让别处（提醒条、对话框）引用的 destructive/border 类一并生效。
 *   `missing` 不用 `bg-border`：那是 `--border-subtle`，在深底上几乎看不出来，
 *   改用 `--muted` 灰点，语义「中性/未开始」且可判读。
 */
function toneOf(st: EpPlayState, alive: boolean): { dot: string; text: string } {
  if (st === 'playable') return { dot: 'bg-emerald-500', text: 'text-emerald-500' }
  // BUG-1056：不可播放用橙色 —— 与 error(红/不可挽回)、cancelled(琥珀/用户主动)、
  // processing(蓝/在推进) 都不同色；橙 =「有字节但需一次转码副本才可看」，可修复。
  if (st === 'unplayable') return { dot: 'bg-orange-500', text: 'text-orange-500' }
  // BUG-983：脉冲只属于「真的在推进」的处理中。没有近期字节心跳时保持蓝色
  // （状态没变，还是处理中）但停止脉冲 —— 不然就是在替一件没人做的事作证。
  if (st === 'processing')
    return {
      dot: `bg-blue-400${alive ? ' animate-pulse' : ''}`,
      text: 'text-blue-400',
    }
  if (st === 'error') return { dot: 'bg-danger', text: 'text-danger' }
  if (st === 'cancelled') return { dot: 'bg-amber-500', text: 'text-amber-500' }
  return { dot: 'bg-muted', text: 'text-muted' }
}

/**
 * 脉冲的**前提**是「真的在推进」（BUG-983）。
 *
 * 用户原话：「只有正在处理的才是动态效果,其他没有处理的都应该是静态的吧?」
 * 反方向同样成立：**声称在处理、却已经不动了**，脉冲就是在骗人。
 * `TgCacheTask.progressAt` 是字节最后一次推进的墙钟（见 `types.ts` 注释）——
 * 它是前端区分「在下载 / 已停滞」的唯一依据；`updatedAt` 兜住「排队 / 刚起跑
 * 还没有字节」的边界。超过 `PULSE_STALE_MS` 无心跳 ⇒ 停在静态。
 */
const PULSE_STALE_MS = 120_000

function hasRecentBeat(task: TgCacheTask | null): boolean {
  if (!task) return false
  const beat = task.progressAt ?? task.updatedAt
  if (!beat) return false
  return Date.now() - beat < PULSE_STALE_MS
}

/**
 * 状态灯本体。行内放「灯 + 词」（列表要能一行扫完），完整说法（含副信息）进 `title`。
 * `data-state` / `data-cached` 是验收锚点，别改语义。
 *
 * ★ BUG-724（用户 2026-11-03 第 2 条）：「播放的视频状态提出无数遍了,仍然没有修复.」
 * 上一版只有一颗 **6px 圆点**，状态词全在 `title` 里 —— 不悬停就等于没有。
 *
 * ★ BUG-732（同日第 3 批第 2 条）：「右边视频缓存和视频状态过小.」—— 6px 圆点 + 10px 词
 * 是 300px 宽右栏里**最小**的字，却承担「这一集能不能播」这个主判据。现在 8px 圆点 +
 * 11px 词（正文下限 12px 的次级层，不再低于它）。
 */
export function EpisodePlayStateDot(props: {
  ep: MediaEpisode
  transcodeFail: TranscodeFailMap
  cacheTasks: CacheTaskMap
  /**
   * 锚点归属：`detail` = 剧集详情选集行（`episode-play-state`）；
   * `list` = 播放页右栏列表（`episode-list-play-state-<itemId>`）。
   *
   * 为什么不直接传 `testId` 字符串：门禁 `check_ui_entries.py` 只认**字面量**写法
   * （属性值直接写字符串），经 prop 传入会变成「登记了但代码里找不到」的假 warn。
   * 两个分支只有 testid 不同，其余（颜色/标题/`data-state`/`data-cached`）共用同一份。
   */
  anchor: 'detail' | 'list'
  /** `anchor='list'` 时必填 —— 逐行锚点要能唯一定位到某一条 */
  itemId?: number
  /** 圆点后面跟状态词（详情行已有自己的文字出口时可关） */
  withLabel?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const { ep, transcodeFail, cacheTasks, anchor, itemId, withLabel, className } = props
  const raw = playStateHint(ep, transcodeFail, cacheTasks, t)
  // BUG-818：已确认可播的集不被 stream_ready 瞬时 false / 在传 bake 任务这类瞬态信号降级。
  const stable = useStabilizedEpisodeState(raw.state, hasMediaBytes(ep), ep.itemId)
  const hint =
    stable === 'playable' && raw.state !== 'playable'
      ? { state: 'playable' as const, word: t('media.episode.statePlayable', undefined, '已缓存'), detail: null }
      : raw
  const cached = hasMediaBytes(ep) ? '1' : '0'
  // BUG-845：四态单一字段同时给出可核锚点与可见文案（tooltip / aria-label）。
  // 不再由本组件自己拼状态，全部经 `resolveCacheStatus()` 一处。
  const csRef = episodeRecacheCandidates(ep)[0]?.ref ?? null
  const tone = toneOf(hint.state, hasRecentBeat(csRef ? (cacheTasks[csRef] ?? null) : null))
  const cacheStatus = resolveCacheStatus(ep, csRef ? (cacheTasks[csRef] ?? null) : null)
  const cacheWord = cacheStatusWord(cacheStatus, t)
  /**
   * BUG-1043：投递形态是**次级事实**，只在 `title` 诊断串里补一句，不改灯色、不进 `data-state`。
   * 后端字段缺席的老数据不显示（绝不前端现拼 —— BUG-845 单一真源）。
   *
   * ★ BUG-1047（用户 2026-11-18 拍板 A）：投递词**不再进常驻可见位**。
   * 在 BUG-979/980「有字节即可播」下，`cached`（字节在盘）与 `raw`（可直放）是同一事实的
   * 两种说法；此前把「· 可直放」并排渲染，等于对同一件事说两遍，用户读成「可直放为什么还
   * 写已缓存 / 状态乱」（真栈 CDP 实测：详情行绿点配孤立「可直放」、播放页右栏「已缓存·
   * 可直放」）。现在投递态只留在 `title`（用户主动索取时可读）与 `data-*` 诊断锚点；
   * 常驻视图只留一颗主灯。`deliveryStateWord()` 函数保留，供明细面板按需取用。
   */
  const deliveryWord = deliveryStateWord(ep.deliveryState)
  /**
   * BUG-533：同一属性不得两处输出。BUG-979 之前 `caching` 的词是「缓存中」，与
   * 「已缓存」不撞；现在两条判定合流（有字节即已缓存），二者会拼成
   * 「已缓存 · 已缓存」—— 读起来像强调，实际是重复。按内容去重，保留首次出现。
   */
  /**
   * BUG-1056：unplayable 档的 title 只说「无法播放 · 需转码副本」。
   * 拼进 cacheWord(已缓存)/deliveryWord(可直放) 会自相矛盾 —— 有字节且源直投，
   * 但浏览器就是解不了；「已缓存 · 可直放」在「无法播放」旁只会让人以为灯坏了。
   */
  const title = hint.state === 'unplayable'
    ? [hint.word, hint.detail].filter(Boolean).join(' · ')
    : [...new Set([hint.word, cacheWord, hint.detail, deliveryWord].filter(Boolean))].join(' · ')
  const dot = `h-2 w-2 shrink-0 rounded-full ${tone.dot}`
  const common = {
    title,
    'aria-label': title,
    'data-state': hint.state,
    'data-cached': cached,
    'data-cache-status': cacheStatus,
    'data-delivery-state': ep.deliveryState ?? '',
    'data-transcode-state': ep.transcodeState ?? '',
  }
  const body = withLabel ? (
    <>
      <span className={dot} />
      <span className="whitespace-nowrap">{hint.word}</span>
      {hint.detail ? (
        <span className={`whitespace-nowrap ${tone.text} opacity-70`}>· {hint.detail}</span>
      ) : null}
    </>
  ) : (
    <span className={dot} />
  )
  /* BUG-790：状态词与圆点共用同一份 tone（上面注释的意图此前只落在 detail 副信息上，
     词本身继承父级灰色 ⇒ 六档读起来一个样）。现在「● 词」同色，任何一档都能一眼判读。 */
  const wrap = `inline-flex items-center gap-1 ${withLabel ? `text-[11px] ${tone.text}` : ''} ${className ?? ''}`
  if (anchor === 'detail')
    return (
      <span className={wrap} {...common} data-testid="episode-play-state">
        {body}
      </span>
    )
  return (
    <span
      className={wrap}
      {...common}
      data-testid={`episode-list-play-state-${itemId ?? ep.itemId}`}
    >
      {body}
    </span>
  )
}

/**
 * 播放页顶栏的「此刻这一集」状态芯片（BUG-724）。
 *
 * 与列表里的灯是**同一判据、同一份词**，区别只在受体：列表说「每一集能不能播」，
 * 这里说「你正在看的这一条是什么状态」。播放页右栏默认停在「介绍」TAB，列表根本
 * 不在视野里 —— 用户报的「播放的视频状态」正是这一刻看不到的东西。
 *
 * ★ BUG-781（用户 2026-11-04）：「红框中禁止存在项目,仍然存在!」——
 * 红框 = 返回行右端（面板开关左侧）。此前**任何已缓存剧集**一播，那里就恒挂一颗
 * `● 已缓存`，用户判定该区域禁止存在项目。
 *
 * 只留 `processing` 一档，判据不是"哪档好看"，而是**有没有第二轮出口**：
 * - `playable`（已缓存）/ `missing`（待处理）是**稳态**：字节在盘、流正在放，
 *   用户已经在看它了；「有字节」是缓存资产的旧口径（同 CacheManagerDialog 定案），
 *   挂在角上不提供任何当下可用的信息 ⇒ **不渲染**，返回行右端只剩控件。
 * - `error` / `cancelled` 已有 `viewer-play-alert` 提醒条（BUG-732）直出词 + 会不会
 *   自己好 + 处置按钮；此处再挂一颗芯片就是同一属性两处输出（BUG-533）⇒ **不渲染**。
 * - `processing`（处理中/转码中）没有第二条出口，且它正是 BUG-724 裁定过要留在
 *   右上角的「转码状态」⇒ 只有它渲染。
 */
export function EpisodePlayStateChip(props: {
  ep: MediaEpisode
  transcodeFail: TranscodeFailMap
  cacheTasks: CacheTaskMap
}) {
  const { t } = useTranslation()
  const { ep, transcodeFail, cacheTasks } = props
  const hint = playStateHint(ep, transcodeFail, cacheTasks, t)
  // ★ BUG-781：稳态不占角，异常态归提醒条，只留即时进行态（见上方判据注释）。
  if (hint.state !== 'processing') return null
  // BUG-983：角上这颗也守同一条纪律 —— 无字节心跳就不脉冲。
  const csRef = episodeRecacheCandidates(ep)[0]?.ref ?? null
  const tone = toneOf(hint.state, hasRecentBeat(csRef ? (cacheTasks[csRef] ?? null) : null))
  const title = hint.detail ? `${hint.word} · ${hint.detail}` : hint.word
  return (
    <span
      data-testid="viewer-play-state"
      data-state={hint.state}
      data-cached={hasMediaBytes(ep) ? '1' : '0'}
      title={title}
      className={`inline-flex shrink-0 items-center gap-1 rounded bg-surface-2/70 px-1.5 py-0.5 text-[11px] ${tone.text}`}
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${tone.dot}`} />
      <span className="whitespace-nowrap">{hint.word}</span>
    </span>
  )
}
