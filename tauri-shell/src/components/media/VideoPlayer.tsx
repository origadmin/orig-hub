/* BUG-691 重复 testid 裁定表（机器核验见 scripts/verify_bug691_dup_testid.py）
 * 本文件原先 3 处同名 player-open-original 属真冲突：fatal / halted 是两个独立 state，
 * 两个遮罩可以同时成立 ⇒ 不能按「互斥分支」放行。已按 C1(b) 唯一化为
 * player-open-original（正常态工具条）/ -fatal（致命错误遮罩）/ -halted（停载遮罩）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CloudOff,
  FastForward,
  Info,
  Maximize,
  Minimize,
   Pause,
  PictureInPicture,
  Play,
  Repeat,
  Rewind,
  Scissors,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { cn } from '../../lib/utils'
import { fmtDuration } from '../../lib/tgmedia'
import { useTranslation } from '../../i18n'
import {
  decodeStateKey,
  useDecodeHealth,
} from '../../lib/decodeHealth'
import { usePlayerSettings } from '../../hooks/usePlayerSettings'
import { computePlayedSegments, playedAxisToContent, probeMediaStream, getMediaItem, markMediaCacheStatus } from '../../api/media'
import { displayCurrentSeconds } from '../../lib/playerTime'
import { fetchTgTools } from '../../api/tg'
import { daemonBase } from '../../api/daemon'
import { fetchActiveTranscodes, type ActiveTranscodeJob } from '../../api/transcode'
// BUG-1121 / 第6点：置顶钉子上移标题栏，播放器不再持有 pin 状态/命令。
// BUG-627：崩溃留痕 —— 播放期的换源 / 卡顿 / 提前 ended / 解码失败都要能在
// `logs/shell-client.log` 里还原，否则「APP 播放时崩了」只能靠猜。
import { trace } from '../../lib/appTrace'

/**
 * BUG-1044 A（用户 2026-11-17 拍板）：播放会话存活期 ffmpeg 恒 0。
 * 所有「为了播得下去而自动起 ffmpeg」的分支都必须读这道闸；显式手动生成副本不受它管。
 */
const PLAYBACK_ZERO_FFMPEG = true

/**
 * BUG-1075：`/stream` 无落盘副本时后端返回 410；浏览器有时只把视频元素停在
 * `readyState=0`，不派 `error`。本地投递下给一个有界兜底，避免播放窗口永久转圈。
 * 在线流仍由 BUG-951 的远程字节口径负责，不用这条本地预算误杀慢速源。
 */
const STREAM_COPY_FRAME_TIMEOUT_MS = 12000

/**
 * 自绘控件视频播放器（移植自 orig-studio-web 的 VideoPlayer，按 orig-hub 裁剪）。
 *
 * 为什么不用原生 `controls`：原生控件的样式随浏览器而定，无法统一；
 * 也无法表达「缓冲中」「解码吃力」「自动连播下一集」这些状态——
 * 用户在原生控件下只能看到"卡住了"却不知道为什么。
 *
 * 相对 EE 原版**剥离**的部分（orig-hub 没有对应数据源）：
 *   - HLS（hlsSrc）：本地文件直投，无 m3u8 分片与转码产物
 *   - 清晰度切换（qualities）：单文件，无多档
 *   - 字幕 / 音轨：TG 与媒体库都无独立字幕文件
 *   - 转码中遮罩（isProcessing）：不存在转码流程
 *   - 进度条雪碧图预览（spriteVttUrl）：本机无 ffmpeg，无法生成雪碧图与 VTT
 *
 * **保留**的部分是真正决定手感的核心：自绘进度条（含缓冲段与拖拽）、
 * 键盘快捷键、控件自动隐藏、缓冲指示、以及「播完直接接下一集」的自动连播。
 * （BUG-488：连播原先是「5 秒倒计时浮层 + 立即播放按钮」，已按用户裁定删除。）
 *
 * 快捷键（刻意避开 ←/→，那是 MediaViewer 的「上一个/下一个媒体项」）：
 *   Space / K 播放暂停   J / L 快退·快进 10s   ↑ / ↓ 音量   M 静音   F 全屏   P 画中画
 *
 * BUG-216：进度条 / 缓冲段 / 时间文案这三块随媒体时间推进的 UI 被下沉到
 * `PlayerProgressBar` 与 `PlayerTimeText` 两个叶子组件，顶层组件**不再**因
 * `timeupdate` 重渲染。详见 `usePlaybackClock` 的注释。
 */
export interface NextUpInfo {
  title: string
  poster?: string | null
  /** 集号（1 起），用于「第 N 集」标注 */
  episodeNo?: number | null
}

/**
 * BUG-491：合并连播的**全局虚拟时间轴**。
 *
 * 「多视频作为一个视频」只发生在时间轴层 —— 解码永远只有一个 `<video>`，
 * 全局轴 = Σ 各段（跳过片头/片尾裁掉后的长度），段起点累计成边界。
 * 未传（undefined / null）＝ 单段行为，进度条与现状**逐字一致**（判据 C-4）。
 */
export interface PlayerTimeline {
  /** 全局总长（秒）＝ Σ 已知段长；缺 `duration` 的段不计入、不画边界（判据 C-5）。 */
  total: number
  /** 段边界（全局秒，升序，不含 0 与 total）：`|---A---|---B---|` 的竖线位置。 */
  marks: number[]
  /**
   * 当前段在全局轴上的基准：`g = offset + 源内容秒`。
   * 即 `B_k - skipStart_k`（段起点累计 − 本段裁掉的片头）。
   */
  offset: number
  /** 当前段的段长（源内容秒）：段内 / 段外拖动的判定边界。 */
  segmentLen: number
  /** 各段起点与标签（悬停提示）；`start` 为全局秒。 */
  segments: { start: number; label: string }[]
}

export interface VideoPlayerProps {
  src: string
  /**
   * BUG-1042：下一集"播放器真正会请求"的 URL。空闲 A/B 槽用它预热，
   * 换集时直接接管已缓冲的 `<video>`，消除冷启动空窗。缺省 = 不预载。
   */
  preloadSrc?: string | null
  /** 首选失败时回退一次（如本地文件缺失 → 在线流） */
  fallbackSrc?: string
  /**
   * 字节投递形态（BUG-951，由调用方显式声明，禁靠 URL / `chatId` 猜）。
   * `online` = 远程在线流（TG `/api/tg/file/...`）：零帧只说明远程字节还没到，
   * 不等于编码不支持；不按本地 12s 预算停载。缺省 `local`。
   * 契约见 `types.ts::ViewerItem.delivery`，判据见 `specs/feature-playback.md §6`。
   */
  delivery?: 'local' | 'online'
  /** `fallbackSrc` 的投递形态（BUG-951）；降级生效后改由它决定零帧口径。 */
  fallbackDelivery?: 'local' | 'online'
  poster?: string | null
  autoPlay?: boolean
  className?: string
  /** 下一集：有值时播完弹「即将播放」倒计时浮层 */
  nextUp?: NextUpInfo | null
  /** 倒计时结束或点「立即播放」 */
  onPlayNext?: () => void
  /** 播完且没有下一集 */
  onEnded?: () => void
  /**
   * BUG-996：循环模式（由调用方持有）。`false`/缺省 ⇒ 现行 `ended` 链一字不改。
   * 粒度由 `sequenceLength` 决定，见 `specs/feature-playback-loop.md §6`。
   */
  loopMode?: boolean
  /**
   * 本次**播放队列**长度：1 = 非多选进入（循环 = 回本条开头），
   * `>1` = 多选进入（循环 = 段间推进 + 末尾回队列首）。
   *
   * **不是**调用方给的浏览范围长度（BUG-1036）：媒体库点单个剧集卡片会把序列扩容成整部
   * 可播链，拿浏览链长度当「多选」会让单条播放被判成序列播放 ⇒ 点循环播完跳下一集。
   * 调用方读「本次是否多选进入」（`viewer.continuous`）来给值，规格见
   * `specs/feature-playback-loop.md §6`。
   */
  sequenceLength?: number
  /** 控制条循环开关回调；未传则不渲染开关。 */
  onToggleLoop?: () => void
  /**
   * BUG-996 复报：`ended` 里 `play()` 被拒时的重挂载兜底。
   * 调用方据此改 `<VideoPlayer>` 的 key，让 `autoPlay` 从头重新起播，
   * 避免 WebView2 上「播完停在 0:00 不动」。
   */
  onReplaySelf?: () => void
  /**
   * 媒体库条目 id（BUG-837）。有值时播完调用 `POST /items/:id/cache-status`
   * 把播放事实写进 `media_item.cache_status`（fire-and-forget，失败不影响播放）；
   * TG 直流条目不填。
   */
  itemId?: number | null
  /** 首选与降级均失败 */
  onFatal?: () => void
  /**
   * 条目是否应有视频轨（audio = false）。`videoWidth === 0` 只有在**应有视频轨**时
   * 才是「解不出来」；音频条目本来就无视频轨，不能据此停载（BUG-207）。
   */
  hasVideoTrack?: boolean
  /**
   * 兼容流地址（BUG-208）：仅表示**已存在的可播放副本**（静态代理 / 已落盘 `.part`）。
   * ★ BUG-1044 A（2026-11-17 用户拍板）：不再因为解码失败自动切到这里起新的 ffmpeg；
   * 需要新副本时走 `onNeedPlayableCopy` 手动生成。
   */
  compatSrc?: string
  /** BUG-1044 A：播放期零 ffmpeg；无法播放时由调用方显式生成可播放副本。 */
  onNeedPlayableCopy?: () => void
  /**
   * BUG-1075：`/stream` 是否已有可投递副本（proxy / part），由 `?probe=1` 派生。
   * `undefined` = 不适用 / TG 直流（不参与门控）；`null` = 尚未探明；
   * `false` = 明确无副本 ⇒ 不发必 410 的媒体请求，直接给生成出口。
   */
  playableCopyAvailable?: boolean | null
  /**
   * 浏览器能否原生直解本文件（由调用方按 ffprobe 容器/编码判定，见 `isBrowserNativePlayable`）。
   * `true` ⇒ 优先直出 `/raw` 零转码（平滑 + 「跳过区间」完整保留），直解失败再回落兼容流；
   * `false` ⇒ 只从 `/stream` 起步；`/stream` 410 或原文件被拒时直接停载并露出
   * 「生成可播放副本」出口，**绝不把已知不可直投的 `/raw` 当回退**（BUG-1075）。
   */
  nativePlayable?: boolean | null
  /**
   * `/stream` 此刻投的是**静态代理文件**（moov 前置的完整 H.264/源编码文件，支持 Range），
   * 而不是 live 分片冷流（BUG-866）。
   *
   * 为什么必须区分：`/stream` 是**一个端点两种物** —— 代理命中时 `routes.rs` 走
   * `serve_local_file`（Range / ETag / 背压一处定义），代理未命中时才是
   * `frag_keyframe+empty_moov` 的 live 分片。静态那种有确定 `duration`、`seekable` 覆盖
   * 全段、原生倍速可靠；live 那种 `duration` 漂移、`seekable=0`、`ended` 不触发。
   *
   * `true` ⇒ 倍速交给 `<video>` 原生 `playbackRate`，**不再**构造 `?speed=N` 变体
   * （FRC 会另起一路 ffmpeg 滤镜编码，是「点 4x 反而更卡」的直接来源）。
   * `false`/缺省 ⇒ 逐字保持既有行为（锁 1 + FRC 变体 + 按 live 保守判 seekable）。
   */
  nativeTimeline?: boolean
  /**
   * 真源总时长（秒，BUG-253）：来自 `GET /api/media/items/<id>` 的 `duration` 字段，
   * 是片长的唯一可靠真值（实测对照 ffprobe 一致，本仓库一条 242s 条目已确认）。
   * `<video>` 元素在 live 转码流上的 `duration` 仍在随转码推进而增长（12s 内抖动 85
   * 次、瞬时仅 1~14s），绝不能用来当总数显示。挂载时直接用它初始化
   * `contentDurationRef`，元素 `durationchange` / `loadedmetadata` 一律不得覆盖。
   * 缺省（上游未提供）时退回元素 duration 作最后一次兜底。
   */
  duration?: number | null
  /**
   * 字节态（BUG-254）：本条目当前是否还有可播放的字节。
   * `false` ⇒ 渲染专属「无内容 / 未缓存」遮罩，与「浏览器无法解码该格式」明确区分，
   * 不显示误导性 codec 文案，并给出 `onRecache` 入口。缺省（`true` / undefined）⇒
   * 走正常播放 / 解码失败路径。
   */
  hasBytes?: boolean | null
  /** 无字节时「重新缓存」入口（BUG-254）；缺省 = 不展示重缓存按钮。 */
  onRecache?: () => void
  /**
   * 转码流不可用 / 原文件无法在本机解码时，提供「用系统播放器打开原文件」入口
   * （Q2，2026-11-03）。缺省 = 不展示该按钮。
   */
  onOpenOriginal?: () => void
  /**
   * BUG-657A 多段跳过：不播区间列表（内容绝对秒，升序、不重叠、end>start）。
   * `null`/未传 = 全集可播。播放器只**执行**：由 `skipSegments` + `duration` 逆算
   * `playedSegments`（可播区间 = 全集 − 跳过区间），钳制/跨段推进/拖拽分流全部按
   * 可播区间进行。定义权归单集（剧集编辑 UI），播放器不定义。
   */
  skipSegments?: { start: number; end: number }[] | null
  /**
   * 播放区间应用开关（feature-play-interval-toggle.md）：`true`=应用区间（只看高潮），
   * `false`=整集全播。缺省 `true` 保持零回归。真正生效的区间由调用方通过 `skipSegments`
   * 传入（关时为 null）—— 本字段只驱动控制条按钮的显示态与高亮。
   */
  playIntervalApplied?: boolean
  /** 当前条目是否配了播放区间；false ⇒ 开关按钮禁用置灰（无区间可切）。 */
  hasPlayInterval?: boolean
  /** 切换播放区间应用回调；未传则不渲染该按钮。 */
  onTogglePlayInterval?: () => void
  /**
   * BUG-491：合并连播的全局虚拟时间轴（含段边界、当前段基准与段长）。
   * 未传 = 单段行为与现状逐字一致（判据 C-4，零回归）。
   */
  timeline?: PlayerTimeline | null
  /**
   * BUG-491：拖动落到**当前段之外**时上抛（父组件定位目标段 + 段内落点）。
   * 段内的拖动不经过这里 —— 走既有 `contentSeek`（含 BUG-226 的 live 重锚）。
   */
  onTimelineSeek?: (globalSec: number) => void
  /**
   * BUG-491：跨段落点（**源内容秒**）。变化即生效（挂载后等元数据，就绪即落），
   * 与 BUG-657A 的首个可播区间起点不冲突 —— 落点恒在段内。
   */
  startAtSec?: number | null
  /**
   * BUG-657B：位置帧雪碧图清单地址（`/api/media/items/:id/sprite`）。
   * 有值时进度条悬停/拖拽显示位置帧预览；未传 = 无预览（TG 流等）。
   */
  spriteUrl?: string | null
  /**
   * BUG-490：组内「上一个 / 下一个」—— 与播放/暂停**同级**的控制条按钮。
   *
   * 裁定（用户 2026-10-28）：「下一集上一集应该和播放,暂停一样的功能按钮,
   * 不是像图片一样在播放中两边的按钮」。视频区两侧的 ‹ › 浮钮是**图片浏览**的
   * 形态（`MediaViewer` 的 browse 模式保留），播放语义下必须收进控制条。
   *
   * `canXxx` 与回调分开：不可用时按钮**仍然渲染**（只置灰），否则按钮行会随
   * 位置抖动（BUG-327「存在≠可用」的同一口径：未选中仍渲染，只禁用）。
   */
  onPrev?: () => void
  onNext?: () => void
  canPrev?: boolean
  canNext?: boolean
}

/** 可选倍速档位（与 EE 一致；3x/4x 为 BUG-209 新增——用户要求高倍速审看，
 *  转码档已加 fpsmax 30，30fps 内容在 4x 时恰达显示器刷新上限） */
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]

/** Build the server-side FRC URL for a non-1x rate.
 *
 *  ★ BUG-488：导出给 `MediaViewer` 的「预载下一集」用 —— 预载**必须**拼出与播放器
 *  实际会请求的那条 URL 完全一致的地址，否则预载的是另一条流，等于没预载。 */
export function streamUrlAtRate(src: string, rate: number): string {
  const url = new URL(src, window.location.href)
  url.searchParams.set('speed', String(rate))
  return url.toString()
}

/**
 * Ask the server whether the variant's proxy file is already on disk (BUG-226).
 * The probe endpoint (`?probe=1`) is metadata-only: it never occupies the
 * single-flight slot and never spawns ffmpeg. `duration` is the *source-content*
 * duration, used by the display layer before the element learns its own.
 */
interface StreamProbe {
  ready: boolean
  duration: number | null
}

async function probeStream(streamUrl: string): Promise<StreamProbe | null> {
  try {
    const url = new URL(streamUrl, window.location.href)
    url.searchParams.set('probe', '1')
    const res = await fetch(url.toString())
    if (!res.ok) return null
    const data = (await res.json()) as { ready?: unknown; duration?: unknown }
    if (typeof data.ready !== 'boolean') return null
    return {
      ready: data.ready,
      duration:
        typeof data.duration === 'number' && data.duration > 0 ? data.duration : null,
    }
  } catch {
    return null
  }
}

/** Attach a `t` (source-content seconds) anchor so the transcode starts there. */
function withStartParam(streamUrl: string, startSecs: number): string {
  const url = new URL(streamUrl, window.location.href)
  url.searchParams.set('t', String(Math.floor(startSecs)))
  return url.toString()
}

/**
 * Same variant? Compares origin+path and the `speed` param only — the `t` anchor
 * deliberately does NOT count, otherwise the anchored URL we just committed would
 * never match `targetSrc` and the rate-switch effect would re-probe in a loop.
 */
function sameStreamTarget(a: string, b: string): boolean {
  if (a === b) return true
  try {
    const ua = new URL(a, window.location.href)
    const ub = new URL(b, window.location.href)
    return (
      ua.origin + ua.pathname === ub.origin + ub.pathname &&
      ua.searchParams.get('speed') === ub.searchParams.get('speed')
    )
  } catch {
    return false
  }
}

/** 快退/快进步长（秒） */
const SKIP_SEC = 10
/**
 * 冷缓存锚定阈值（BUG-226，源内容秒）：换档时位置在此之下不重锚，走从 0:00
 * 起转的普通 live 流。两个原因：① 片头附近「转码追上来」的等待很小；② 正式
 * 代理缓存（BUG-223 的按速独立缓存）只在从 0:00 起转的 live 流上累积——客户端
 * 断开也继续转完落盘，太早锚定会让缓存永远建不起来。
 */
const ANCHOR_MIN_CONTENT_SEC = 10
/** 控件层淡出时长（与 Tailwind `duration-300` 对齐）：淡出结束后才把控件层移出合成（BUG-217）。 */
const CONTROLS_FADE_MS = 300
/**
 * BUG-218：4x 倍速下控件层可见期（前约 3 秒）上屏节拍劣化 —— 首绘即渲染整条
 * 控件层（渐变 + 进度条 + 按钮行）的代价全压在第一帧。首绘只挂轻量占位，
 * 延迟此刻后再按原逻辑挂载整条控件层（交互 / 显示逐字不变，不删任何控件）。
 */
const CONTROL_FIRST_PAINT_DEFER_MS = 260
/**
 * BUG-834：进入播放页「未起播」时的 probe 门控常量。两处 2500ms 无条件轮询
 * 共用：准入 + 有界退避（2s→…→10s）+ 请求总数上界。
 */
export const PROBE_IDLE_GATE = {
  /** 准入通过后的起拍间隔（ms） */
  initialMs: 2000,
  /** 每拍递增的退避步进（ms） */
  stepMs: 2000,
  /** 退避上限（ms）：2s → 4s → 6s → 8s → 10s */
  maxMs: 10_000,
  /** 未起播时仅复查准入状态（不发任何 probe 请求）的间隔（ms） */
  idleCheckMs: 1000,
  /** 单个 effect 生命周期内允许发出的请求总数上界 */
  maxRequests: 12,
} as const

/** BUG-834：probe 准入判据的最小状态。 */
export interface ProbePlaybackState {
  /** `<video>` 当前是否正在播放（!paused && !ended）。 */
  videoPlaying: boolean
  /** 用户是否已触发播放（点击播放 / autoplay 实际起播；置位后不回退）。 */
  playbackRequested: boolean
}

/**
 * BUG-834：未起播（video 未播放且用户未触发播放）时不发任何 probe 请求。
 * 导出以便验收直接断言；两处轮询在发请求前都先用它做准入。
 */
export function shouldProbePlayback(state: ProbePlaybackState): boolean {
  return state.videoPlaying || state.playbackRequested
}
/** 居中点击反馈图标停留时长 */
const CENTER_MS = 1500
/*
 * BUG-488（2026-10-28）：`COUNTDOWN_SEC = 5` 的「即将播放」倒计时浮层已**删除**。
 *
 * 用户原话：「我需要的是连续播放多个视频，但是当前仍然一个一个播放，且中间还有
 * 延迟演示，跳转弹窗，这个和合并连播需求完全不一致。」
 *
 * 连播的语义是「播完就接下一个」，中间任何**由我们造出来的**停顿都是缺陷：
 * 5 秒倒计时 + 整屏渐变遮罩 + 下一集海报卡 + 「立即播放 / ✕」两个按钮，
 * 用户看到的是「每集结束都要我处理一个弹窗」。真正的停顿（新流首帧缓冲）本来就
 * 存在，再叠 5 秒人为等待，连播就彻底不成连续。
 * 现在 `onVideoEnded` 直接推进，不再有中间态。
 */

/**
 * BUG-428：距真源总时长多少秒以内算「播完」。
 *
 * 为什么需要这个常量：视频一律走 `/stream`（stream-first，2026-10-09 用户裁定），
 * 而该端点的响应头是 `x-orig-stream: live` + `transfer-encoding: chunked`
 * （无 `content-length`、无 `accept-ranges`）。live 流的元素 `duration` 只是
 * **随下载量上涨的估算值**（实测 9.43 → 26.1 → 36.0 → … → 374.1，恒比
 * `currentTime` 大 4~8s），因此浏览器**永远不会抛 `ended`**，
 * 自动连播倒计时也就永远不出现 —— 用户报的「连续播放完全丢失」。
 *
 * 兜底判据改用**真源总时长**（`duration` prop，来自 `GET /api/media/items/<id>`；
 * 实测 item 1574 的库内时长 694.07s 与 `/raw` 元素的 694.07s 逐位相同），
 * 容差 0.75s 足以覆盖 timeupdate 的 ~4Hz 采样粒度。
 */
const END_EPSILON_SEC = 0.75

/** 判断 seekable 覆盖时的容差（秒）：fMP4 分片的 `seekable.end` 与目标差几十毫秒属正常。 */
const SEEK_REACH_SLACK = 0.4
/** 同一目标的写 `currentTime` 预算：超过即放弃原地重试（BUG-592 的自激闸门）。 */
const SEEK_WRITE_BUDGET = 2

/**
 * BUG-642：转码停滞的放弃阈值。已缓冲位置连续这么久没有任何增长 ⇒ 判「这条流追不上」，
 * 推进下一集（用户 2026-10-31：「正常播放到无缓存进入下一集」）。
 * 20s 取值理由：正常冷转码首帧最坏 3–8s 就有新字节；20s 无进展只可能是源文件坏段。
 */
const STALL_GIVE_UP_MS = 20000

/**
 * BUG-592：目标媒体时间是否落在元素**当前可 seek 的范围**内。
 *
 * 为什么必须判：live 转码流（`/stream`，`x-orig-stream: live`）的 `seekable` 末端
 * 只到「已经转码产出」的位置。向前拖到未产出处时，Chromium 会把 `currentTime`
 * **钳回** seekable 末端；任何"无条件写回目标值"的逻辑都会被这条钳制激成
 * 无限 seek 循环 —— 现象正是用户报的「从跳的那帧开始循环播放、进度不更新」。
 *
 * `seekable.length === 0`（元数据未就绪）一律判不可达：此时写入同样会被丢弃。
 */
function seekReachable(v: HTMLVideoElement, target: number): boolean {
  if (!Number.isFinite(target) || target < 0) return false
  const s = v.seekable
  if (!s || s.length === 0) return false
  for (let i = 0; i < s.length; i += 1) {
    if (target >= s.start(i) - SEEK_REACH_SLACK && target <= s.end(i) + SEEK_REACH_SLACK) {
      return true
    }
  }
  return false
}

// ---- 兼容流记忆（BUG-208）已彻底移除（BUG-224 停用 + 2026-10-09 stream-first 翻转）----
//
// BUG-224 曾把记忆机制停用（读即清空），前提是「这些源本机解得动」。2026-10-09
// 用户实测推翻：raw 直解 1x 卡 / 2x 非常卡 / 4x 无法播放，stream 转码流流畅
// —— 播放不再选择源：有 compatSrc 一律 stream-first（见组件内 streamFirst），
// 「记忆哪些源要转码」这个问题本身不再存在。BUG-1044 A 后连自动 compatSrc
// 兜底也一并停掉，残留的空壳函数已删除。

/**
 * 播放时钟（仅**时间文案**用，BUG-216）：把「随时间推进」的状态隔离在叶子组件里。
 *
 * BUG-225/226 时间契约：FRC 流的媒体时间轴被压缩为源内容/S，且**锚点流**
 * （`?t=`，冷缓存深位起转）的 0:00 对应内容位置 `contentOffset`。显示值恒为
 * `contentOffset + 媒体时间 × timeScale`；总时长优先用服务端探针给的源内容
 * 时长，否则由元素 duration 换算。
 *
 * 为什么抽成 hook 并由叶子组件持有：
 * 时间文案随媒体时间推进。若把这个 state 放在 `VideoPlayer` 顶层，每次 `timeupdate`
 * （约 3.8 次/秒，与倍速无关）都会重渲染**整棵控件树**（含 8 项倍速菜单、音量、
 * 全屏、PiP 等）。实测（同页同文件 1440×807，2x/4x）：顶层持有时间状态时上屏
 * 55.9/55.7fps、rVFC 间隔 p95=33ms、>25ms 的帧 42/38、DOM 变更 24.5/32.6 次/秒；
 * 把状态下沉到只画这一小块的叶子组件后，父组件不再因时间推进而重渲染。
 *
 * 这里只保留**文本**需要的 `currentTime` / `duration`：文案每秒才变一次，
 * React 的 characterData 写入本就与之等频（1 次/秒），无需再降到 DOM 层。
 * 进度条（更高频、需要条宽）走 `PlayerProgressBar` 的 ref + 直接写 DOM。
 */
/**
 * BUG-996 复报：**稳定**的空可播区间。
 *
 * 原来 `useMediaClock` / `PlayerTimeText` 的默认参数写作 `= []`，且 PiP 关闭时
 * `secondary?.playedSegments ?? []` 也会现造一个 —— 每次渲染都是新数组引用。
 * 该数组在 effect 依赖表里，于是 effect 每次重跑 ⇒ 立即 `onTime()` / `onDur()`
 * ⇒ `setCurrentTime` / `setDuration` ⇒ 再渲染 ⇒ 再新数组 ⇒ React
 * `Maximum update depth exceeded`，并**中止更新提交**。CDP 真栈实测多选序列末尾
 * 回绕时 `viewer.index` 已写回 0、`<video>` 却仍是旧源且 `paused=true`
 * （用户「开循环播完停住」）。共享一个模块级空数组即可让依赖稳定。
 */
const NO_PLAYED_SEGMENTS: { start: number; end: number }[] = []

function useMediaClock(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  timeScale = 1,
  contentOffset = 0,
  contentDuration: number | null = null,
  playedSegments: { start: number; end: number }[] = NO_PLAYED_SEGMENTS,
  usePlayedAxis = false,
  anchor = 0,
) {
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    // BUG-817：合并连播（timeline）模式下 `duration` 是真源总时长（可播轴，跳过已压缩），
    // 故当前时间也必须走可播轴（`displayCurrentSeconds` 内部把 `<video>.currentTime`
    // 这一源内容轴位置换算成已播可播秒数），否则带跳过区间的集末尾会算出 当前 > 总时长。
    const onTime = () =>
      setCurrentTime(
        displayCurrentSeconds({
          currentTime: v.currentTime,
          timeScale,
          base: contentOffset,
          anchor,
          played: playedSegments,
          usePlayedAxis,
        }),
      )
    const onDur = () => {
      if (contentDuration != null && contentDuration > 0) setDuration(contentDuration)
      else setDuration((Number.isFinite(v.duration) ? v.duration : 0) * timeScale + contentOffset)
    }
    v.addEventListener('timeupdate', onTime)
    // seeked：`skip()` 直接写 `v.currentTime` 后即时刷新（不必等下一个 timeupdate）
    v.addEventListener('seeked', onTime)
    v.addEventListener('loadedmetadata', onDur)
    v.addEventListener('durationchange', onDur)
    // 监听器挂载前可能已有元数据：立即同步一次
    onTime()
    onDur()
    return () => {
      v.removeEventListener('timeupdate', onTime)
      v.removeEventListener('seeked', onTime)
      v.removeEventListener('loadedmetadata', onDur)
      v.removeEventListener('durationchange', onDur)
    }
  }, [videoRef, timeScale, contentOffset, contentDuration, playedSegments, usePlayedAxis, anchor])

  return { currentTime, duration }
}

/** 时间文案叶子（BUG-216）：只订阅播放时钟，不牵动父组件重渲染。 */
function PlayerTimeText({
  videoRef,
  timeScale = 1,
  contentOffset = 0,
  contentDuration = null,
  secondary = null,
  playedSegments = NO_PLAYED_SEGMENTS,
  usePlayedAxis = false,
  anchor = 0,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>
  timeScale?: number
  /** 段基准：timeline 模式 = `uiTimeline.offset`（可播轴段基准）；否则 = contentOffset。 */
  contentOffset?: number
  contentDuration?: number | null
  /**
   * BUG-731：主文案之外的第二条轴（PiP 时 = 整剧全局轴）。
   *
   * 为什么不并排两根条：两根条同时可见时，不同分母必然被读作「有一根是错的」
   * （用户截图实证：APP `1:20 / 5:25` 对 PiP `0:40 / 0:42`）。主文案与小窗逐字一致，
   * 整剧位置退成一段次要色的**文字**，保留信息但不构成第二个进度条。
   *
   * BUG-817/后续：PiP 期间主文案走文件轴（内容轴），但「全剧」位置必须落在**可播轴**
   * （跳过压缩）—— 否则 `secondary.offset`（可播轴段基）会被加到内容轴当前时间上，
   * 带跳过区间的集整剧位置多算跳过长度（两轴混加）。故 `secondary` 自带可播轴换算
   * 所需的 `playedSegments/anchor/timeScale`，由独立时钟走 `usePlayedAxis` 算出真位置。
   */
  secondary?: {
    offset: number
    total: number
    playedSegments: { start: number; end: number }[]
    anchor: number
    timeScale: number
  } | null
  /** BUG-817：timeline 模式下供「可播轴」换算的本集可播区间。 */
  playedSegments?: { start: number; end: number }[]
  /** BUG-817：timeline 模式 = true，分子走可播轴（跳过压缩）。 */
  usePlayedAxis?: boolean
  /** BUG-817：锚点偏移（contentOffsetRef.current）。 */
  anchor?: number
}) {
  const { currentTime, duration } = useMediaClock(
    videoRef,
    timeScale,
    contentOffset,
    contentDuration,
    playedSegments,
    usePlayedAxis,
    anchor,
  )
  /**
   * BUG-817/后续：整剧（全剧）位置时钟——恒走可播轴（跳过压缩）。
   * 与主线时钟独立：主文案在 PiP 下走内容轴、整剧文案永远走可播轴，二者分母不同但
   * 各自自洽（这正是 BUG-731 要的「不并排两根条」）。`offset`=可播轴段基，
   * `playedAxisElapsed` 把当前内容位置压成可播秒，故带跳过区间也正确。
   */
  const { currentTime: secondaryCurrent } = useMediaClock(
    videoRef,
    secondary?.timeScale ?? timeScale,
    secondary?.offset ?? 0,
    secondary?.total ?? null,
    secondary?.playedSegments ?? NO_PLAYED_SEGMENTS,
    !!secondary,
    secondary?.anchor ?? 0,
  )
  /*
   * BUG-506：读数是「<已播> / <总数>」，轴模式下总数即全局虚拟轴总长
   * （＝ Σ 各段各自裁剪后的长度）。验收脚本把它读回成秒来核对「段长是否逐段
   * 按自己那一集计算」—— 这是唯一能把该事实落到可复核数字上的锚点。
   */
  return (
    <span
      className="min-w-[92px] pl-1 text-xs font-medium tabular-nums text-white/90 md:text-sm"
      data-testid="player-time-text"
    >
      {fmtDuration(Math.floor(currentTime)) || '0:00'} / {fmtDuration(Math.floor(duration)) || '--:--'}
      {secondary ? (
        <span
          className="ml-1.5 text-[10px] font-normal text-white/45 md:text-[11px]"
          data-testid="player-time-text-secondary"
          title={fmtDuration(Math.floor(secondary.total)) || ''}
        >
          · 全剧 {fmtDuration(Math.floor(secondaryCurrent)) || '0:00'} /{' '}
          {fmtDuration(Math.floor(secondary.total)) || '--:--'}
        </span>
      ) : null}
    </span>
  )
}

/** 播放段最小写入间隔（毫秒）：视觉平滑与 DOM 写入次数的折中。
 *  0.7s 一拍 ⇒ 每拍条宽移动 (0.7s × 倍速 / 时长) × 条宽；对 20 分钟条目、4x 约 3px，
 *  仍在肉眼可辨阈值附近，却把「每个 timeupdate 都写 DOM」降到 ~1.4 次/秒（BUG-216）。 */
const BAR_WRITE_MS = 700
/** aria-valuenow 更新间隔（毫秒）：与视觉节流解耦，辅助技术交互时仍能取到值。 */
const ARIA_WRITE_MS = 5000
/** 已缓冲段最小写入间隔（毫秒）与最小变化量（%）：缓冲会持续增长，不去重会持续刷 DOM。 */
const BUFFERED_WRITE_MS = 1500
const BUFFERED_DELTA_PCT = 2

interface PlayerProgressBarProps {
  videoRef: React.RefObject<HTMLVideoElement | null>
  /** 悬停态由父组件持有（`pokeControls` 依赖它决定是否自动隐藏），此处只读+回调 */
  barHover: boolean
  onBarHoverChange: (hover: boolean) => void
  /**
   * BUG-217：控件层隐藏（`showControls=false`）时进度条退化为 **sr-only** 节点——
   * 仍带 `role="slider"` / `aria-valuemin/valuemax/valuenow`（无障碍树仍可达，仍由
   * `write()` 直写更新），但被裁成 1px，不再参与可见的布局/绘制/合成。
   */
  compact?: boolean
  /** The transformed stream's media clock is compressed by the selected content speed. */
  timeScale?: number
  /** BUG-226：锚点流的 0:00 对应的内容位置（源内容秒）。 */
  contentOffset?: number
  /** BUG-226：源内容总时长（秒）——探针先于元素元数据已知时用它画全局比例。 */
  contentDuration?: number | null
  /**
   * BUG-450：真源时长的**活引用**。必须传 ref，不能只传值。
   *
   * 真源时长是**挂载之后**才学到的（换档探针 / `durationchange` 兜底），写的是父组件的
   * `contentDurationRef.current`；而本组件刻意不随 `timeupdate` 重渲染（BUG-216，时间推进
   * 走 `write()` 直写 DOM）⇒ 作为**值**传进来的 `contentDuration` 会永久停在挂载那一刻
   * （通常是 `null`），`displayDur()` 于是回退到元素 `duration`——在 live 转码流上那只是
   * 「已经转码到哪」，10:30 的视频播到 1:14 就会算出 97% 的满条。
   */
  contentDurationRef?: React.RefObject<number | null>
  /**
   * BUG-226：live 流上的拖拽落点超出已转码覆盖范围时由父组件换 src 重锚。
   * 返回 true = 父组件已处理（本地不再写 currentTime）；false = 本地 seek。
   */
  onContentSeek?: (contentSec: number) => boolean
  /** BUG-657B：位置帧雪碧图（服务端生成，悬停/拖拽时按时间取格显示）。 */
  spriteUrl?: string | null
  /** BUG-491：全局虚拟时间轴；未传 = 单段行为与现状逐字一致（C-4）。 */
  timeline?: PlayerTimeline | null
  /** BUG-491：时间轴模式下的拖拽提交（全局秒）。段内/段外的分流由父组件裁决。 */
  onTimelineSeek?: (globalSec: number) => void
  /**
   * BUG-657A：被「跳过」的不播区间（内容绝对秒，升序、不重叠、`end>start`）。
   * 条面把这些区间渲染为暗带/hatch（A.6），作为可播轨道上的负空间提示；
   * 悬停（title）显示该缺口的起止秒。仅单段模式生效——合并连播全局轴下不画
   * 单集缺口（位置映射会错位，属 A 期范围外，与 BUG-657B 帧图同口径 defer）。
   */
  skipSegments?: { start: number; end: number }[] | null
  /** BUG-817：timeline 模式下供「可播轴」换算的本集可播区间（绝对内容秒）。 */
  playedSegments?: { start: number; end: number }[] | null
}

/**
 * 进度条叶子（BUG-216）：承载缓冲段、播放段与拖拽。
 *
 * **时间推进完全不经 React state**：`timeupdate` / `progress` / `seeked` 触发的是
 * 「合并到一帧内、且按墙钟节流」的 DOM 直写（`el.style.width` / `setAttribute`）。
 * 这样既不让父组件重渲染，也不让本组件每秒重渲染几十次 —— 实测 DOM 变更从
 * 24.5/32.6 次/秒降到个位数（见 BUG-216）。
 *
 * 拖拽语义（BUG-165）**原样保留**：按下与移动只更新 `dragRatioRef`（视觉位置，条面
 * 即时跟手，**不写 `currentTime`** —— 每次写 `currentTime` 都会中止旧请求再发一个新
 * Range 请求，实测 2s 拖拽 7 发 7 取消）；只有 `pointerup` 才提交唯一一次 `seekToRatio`。
 */
function PlayerProgressBar({
  videoRef,
  barHover,
  onBarHoverChange,
  compact = false,
  timeScale = 1,
  contentOffset = 0,
  contentDuration = null,
  contentDurationRef,
  onContentSeek,
  timeline = null,
  onTimelineSeek,
  spriteUrl = null,
  skipSegments = null,
  playedSegments = null,
}: PlayerProgressBarProps) {
  const { t } = useTranslation()
  const barRef = useRef<HTMLDivElement>(null)
  const playedRef = useRef<HTMLDivElement>(null)
  const bufferedRef = useRef<HTMLDivElement>(null)
  /** 拖拽中的视觉位置（null = 未在拖拽）：只喂条面渲染，不碰 `currentTime`（BUG-165） */
  const dragRatioRef = useRef<number | null>(null)
  const lastBarMs = useRef(0)
  const lastAriaMs = useRef(0)
  const lastBufferedMs = useRef(0)
  const lastBufferedPct = useRef(-1)
  /** BUG-491：悬停段标签（只在跨段时 setState，不随像素抖动重渲染） */
  const [hoverSeg, setHoverSeg] = useState<{ label: string; pct: number } | null>(null)
  /**
   * BUG-657B：位置帧悬停预览。
   *
   * 「±10s 盲猜」的根治：进度条悬停/拖拽时显示那个位置的画面帧。
   * 服务端按集生成雪碧图（每 interval 秒一帧 160×90 拼网格），本组件在
   * **第一次悬停时**才取清单（不hover不花钱），之后从浏览器缓存走。
   * 时间 → (行, 列)：`idx = floor(内容秒 / interval)`，列 = idx % cols，
   * 行 = idx / cols | 0；`background-position` 直接指到那一格。
   */
  const [sprite, setSprite] = useState<{
    image: string
    interval: number
    cols: number
    tile_w: number
    tile_h: number
  } | null>(null)
  const spriteTriedRef = useRef(false)
  const [hoverPct, setHoverPct] = useState<number | null>(null)
  const ensureSprite = useCallback(() => {
    // BUG-1044 A：播放期零 ffmpeg。雪碧图首次请求会触发服务端抽帧，属于播放期自动 spawn，
    // 一律停掉；悬停进度条回落纯时间提示，不生成新产物。
    if (PLAYBACK_ZERO_FFMPEG) return
    if (!spriteUrl || spriteTriedRef.current) return
    spriteTriedRef.current = true
    void fetch(spriteUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (
          m &&
          typeof m.image === 'string' &&
          m.interval > 0 &&
          m.cols > 0 &&
          m.tile_w > 0
        ) {
          setSprite({
            // 清单里的 image 是相对路径（`/api/media/items/:id/sprite.jpg`）——
            // 必须**归一化成绝对地址**（`daemonBase()`，与清单同源），否则
            // `background-image` 打到 vite 被 SPA fallback 成 index.html，
            // 帧图区域渲染成黑块（B4 截图实证）。
            image: m.image.startsWith('/') ? `${daemonBase()}${m.image}` : m.image,
            interval: m.interval,
            cols: m.cols,
            tile_w: m.tile_w,
            tile_h: m.tile_h,
          })
        }
      })
      .catch(() => {})
  }, [spriteUrl])

  /** 把当前播放位置 / 缓冲 / aria 直接写进 DOM（不经 React state）。
   *  `force=true` 用于离散事件（seek / 拖拽 / 元数据）即时刷新，不受节流限制。
   *  BUG-225/226：所有比例都定义在**源内容时间轴**上（contentOffset 修正 +
   *  timeScale 换算），进度条在锚点流与完整代理上呈现同一全局比例。 */
  /**
   * BUG-450：真源时长的读取必须**ref 优先**。
   *
   * 本组件不随播放推进重渲染（BUG-216），所以 `contentDuration` 这个 **prop** 会停在
   * 挂载那一刻的值；真源时长是之后才学到的，只体现在 ref 上。读 prop 会拿到 null ⇒
   * 回退到元素 `duration` ⇒ live 转码流上分母只是「已转码到哪」⇒ 条面提前满。
   */
  const resolvedContentDuration = () => {
    const live = contentDurationRef?.current
    if (live != null && live > 0) return live
    if (contentDuration != null && contentDuration > 0) return contentDuration
    return null
  }
  const displayDur = () => {
    // BUG-491：时间轴模式下分母 = 全局总长（C-1），与时间文本同分母（BUG-450 口径不变）。
    if (timeline && timeline.total > 0) return timeline.total
    const cd = resolvedContentDuration()
    if (cd != null) return cd
    const v = videoRef.current
    if (!v) return 0
    return (Number.isFinite(v.duration) ? v.duration : 0) * timeScale + contentOffset
  }
  const write = useCallback(
    (force: boolean) => {
      const v = videoRef.current
      const slider = barRef.current
      // BUG-217：compact（sr-only）态没有可见条面，`played`/`buffered` 为 null；
      // 只要 slider 还在，aria 就必须继续更新（AT 可达是硬约束）。
      if (!v || !slider) return
      const played = playedRef.current
      const dur = displayDur()
      const now = performance.now()
      const ratio = dragRatioRef.current
      // BUG-491：全局位置 = 段基准 + 本段源内容位置。未传 timeline 时
      // `timelineOffset` 恒 0，表达式与旧实现逐字一致（C-4）。
      const timelineOffset = timeline?.offset ?? 0
      // BUG-817：timeline 模式下分母是「可播轴」（跳过压缩），分子也必须走可播轴，
      // 否则带跳过区间的集末尾分子越过分母（用户实测 `40:36 / 37:22`）。
      const shown =
        ratio !== null && dur > 0
          ? ratio * dur
          : displayCurrentSeconds({
              currentTime: v.currentTime,
              timeScale,
              base: timeline ? timelineOffset : contentOffset,
              anchor: contentOffset,
              played: playedSegments ?? [],
              usePlayedAxis: !!timeline,
            })

      // 播放段：墙钟节流 + 只在值变化时写（compact 态无可见条面，跳过）
      if (played && (force || now - lastBarMs.current >= BAR_WRITE_MS)) {
        lastBarMs.current = now
        const pct = dur > 0 ? Math.min(100, (shown / dur) * 100) : 0
        played.style.width = `${pct}%`
      }

      // aria：与视觉节流解耦，低频更新（拖拽/seek 时 force 即时）
      if (force || now - lastAriaMs.current >= ARIA_WRITE_MS) {
        lastAriaMs.current = now
        const maxSec = String(Math.floor(dur))
        const nowSec = String(Math.floor(shown))
        if (slider.getAttribute('aria-valuemax') !== maxSec) slider.setAttribute('aria-valuemax', maxSec)
        if (slider.getAttribute('aria-valuenow') !== nowSec) slider.setAttribute('aria-valuenow', nowSec)
      }

      // 已缓冲段：低频 + 显著变化才写（本地文件缓冲会持续增长，不去重会持续刷 DOM）
      const buffered = bufferedRef.current
      if (buffered && dur > 0 && (force || now - lastBufferedMs.current >= BUFFERED_WRITE_MS)) {
        const b = v.buffered
        const bp =
          b.length > 0
            ? Math.max(
                0,
                Math.min(
                  100,
                  (displayCurrentSeconds({
                    currentTime: b.end(b.length - 1),
                    timeScale,
                    base: timeline ? timelineOffset : contentOffset,
                    anchor: contentOffset,
                    played: playedSegments ?? [],
                    usePlayedAxis: !!timeline,
                  }) /
                    dur) *
                    100,
                ),
              )
            : 0
        if (force || Math.abs(bp - lastBufferedPct.current) >= BUFFERED_DELTA_PCT) {
          lastBufferedMs.current = now
          lastBufferedPct.current = bp
          buffered.style.width = `${bp}%`
        }
      }
    },
    // `displayDur` 读的是 props 与元素属性，无自身状态；依赖与旧实现一致
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [videoRef, timeScale, contentOffset, contentDuration, contentDurationRef, timeline, playedSegments],
  )

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const onTick = () => write(false)
    const onSeek = () => write(true)
    v.addEventListener('timeupdate', onTick)
    v.addEventListener('progress', onTick)
    v.addEventListener('seeked', onSeek)
    v.addEventListener('loadedmetadata', onSeek)
    v.addEventListener('durationchange', onSeek)
    // 监听器挂载前可能已有元数据 / 进度：立即同步一次
    write(true)
    return () => {
      v.removeEventListener('timeupdate', onTick)
      v.removeEventListener('progress', onTick)
      v.removeEventListener('seeked', onSeek)
      v.removeEventListener('loadedmetadata', onSeek)
      v.removeEventListener('durationchange', onSeek)
    }
  }, [videoRef, write])

  // 控件显隐切换（compact 变化）后立即重同步一次，避免条面 / aria 短暂停留旧值
  useEffect(() => {
    write(true)
  }, [compact, write])

  const seekRatioFromClientX = useCallback((clientX: number) => {
    const el = barRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return null
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  }, [])

  /** BUG-491：悬停落在哪一段（全局轴）。只在**未拖拽**时更新，且量化到整百分比 ——
   *  拖拽跟手走的是 ref 直写（BUG-165/216），悬停提示若每像素 setState 会把
   *  BUG-217 量出来的合成预算吃回去。 */
  const updateHoverSeg = useCallback(
    (clientX: number) => {
      const ratio = seekRatioFromClientX(clientX)
      if (ratio === null) return
      // BUG-657B：悬停位置无论有无时间轴都要记（帧预览在单段模式同样工作），
      // 量化到整百分比避免每像素 setState。
      const pct = Math.round(ratio * 100)
      setHoverPct((prev) => (prev === pct ? prev : pct))
      if (!timeline || timeline.total <= 0 || timeline.segments.length === 0) return
      if (dragRatioRef.current !== null) return
      const g = ratio * timeline.total
      let seg = timeline.segments[0]
      for (const s of timeline.segments) {
        if (g >= s.start) seg = s
        else break
      }
      setHoverSeg((prev) => (prev && prev.label === seg.label && prev.pct === pct ? prev : { label: seg.label, pct }))
    },
    [timeline, seekRatioFromClientX],
  )

  const seekToRatio = useCallback(
    (ratio: number) => {
      const v = videoRef.current
      if (!v) return
      // BUG-491：时间轴模式下提交的是**全局秒**，段内/段外的分流由父组件裁决
      // （段内走既有 contentSeek 通道保留 BUG-226 重锚；段外换集 + 段内落点）。
      if (timeline && timeline.total > 0 && onTimelineSeek) {
        onTimelineSeek(Math.max(0, Math.min(timeline.total, ratio * timeline.total)))
        write(true)
        return
      }
      const dur = resolvedContentDuration() ?? ((Number.isFinite(v.duration) ? v.duration : 0) * timeScale + contentOffset)
      if (!dur) return
      const contentSec = ratio * dur
      // live 流上目标超出已转码覆盖范围 → 父组件换 src 重锚（BUG-226）
      if (onContentSeek && onContentSeek(contentSec)) {
        write(true)
        return
      }
      v.currentTime = Math.max(0, (contentSec - contentOffset) / (timeScale || 1))
      write(true)
    },
    [videoRef, write, timeScale, contentOffset, contentDuration, contentDurationRef, onContentSeek, timeline, onTimelineSeek],
  )

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const ratio = seekRatioFromClientX(e.clientX)
      if (ratio === null) return
      // 拖拽期**不提交 seek**（BUG-165）：松手前是未确认态，只记录视觉位置，
      // 条面即时跟手；真正提交在 pointerup。
      dragRatioRef.current = ratio
      write(true)
      const el = e.currentTarget
      el.setPointerCapture(e.pointerId)
      onBarHoverChange(true)
    },
    [seekRatioFromClientX, write, onBarHoverChange],
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      updateHoverSeg(e.clientX)
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
      const ratio = seekRatioFromClientX(e.clientX)
      if (ratio === null) return
      dragRatioRef.current = ratio
      write(true) // 拖拽跟手：立即写，不等节流
    },
    [seekRatioFromClientX, write, updateHoverSeg],
  )

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      onBarHoverChange(false)
      const ratio = dragRatioRef.current
      dragRatioRef.current = null
      // 松手 = 确认位：此刻才提交唯一一次 seek（BUG-165）。
      if (ratio !== null) seekToRatio(ratio)
      else write(true)
      updateHoverSeg(e.clientX)
    },
    [seekToRatio, write, onBarHoverChange, updateHoverSeg],
  )

  // BUG-217：隐藏态只留一个 sr-only 节点——保住 `role="slider"` 与 aria-valuemin/
  // valuemax/valuenow（无障碍树仍可达、仍由 `write()` 直写更新），但不参与可见的
  // 布局 / 绘制 / 合成。
  if (compact) {
    return (
      <div
        ref={barRef}
        role="slider"
        tabIndex={0}
        aria-label={t('player.progress')}
        aria-valuemin={0}
        aria-valuemax={0}
        aria-valuenow={0}
        className="sr-only"
      />
    )
  }

  return (
    <div
      ref={barRef}
      role="slider"
      tabIndex={0}
      aria-label={t('player.progress')}
      aria-valuemin={0}
      /* aria-valuemax / aria-valuenow 的**实际值**由 `write()` 直接写 DOM（BUG-216）；
         这里保留常量初值只为「属性始终存在」（BUG-149 的可访问性契约），
         React 只在初值变化时写入，故不会覆盖 `write()` 的直写结果。 */
      aria-valuemax={0}
      aria-valuenow={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onMouseEnter={() => {
        onBarHoverChange(true)
        // BUG-657B：第一次悬停才取雪碧图清单（不 hover 不花钱，之后走 HTTP 缓存）
        ensureSprite()
      }}
      onMouseLeave={() => {
        onBarHoverChange(false)
        setHoverSeg(null)
        setHoverPct(null)
      }}
      className={cn(
        'relative mb-3 cursor-pointer touch-none transition-all',
        barHover ? 'h-2.5' : 'h-1.5',
      )}
    >
      {/* BUG-491：悬停段提示（只在时间轴模式渲染） */}
      {timeline && hoverSeg && (
        <div
          data-testid="player-timeline-hover"
          className="pointer-events-none absolute bottom-full mb-1.5 -translate-x-1/2 whitespace-nowrap rounded bg-black/85 px-1.5 py-0.5 text-[10px] leading-4 text-white shadow-lg"
          style={{ left: `${Math.max(3, Math.min(97, hoverSeg.pct))}%` }}
        >
          {hoverSeg.label}
        </div>
      )}
      {/*
        BUG-657B：位置帧悬停预览 —— 悬停/拖拽时显示那个位置的画面帧，
        「±10s 盲猜」的地基。刻意只做单段模式：时间轴（合并连播）模式下悬停
        位置是全局轴，帧图却是当前集的内容，位置映射会错位——那是多段截取
        （BUG-657 A 期）的范围，不在本期硬塞。
      */}
      {sprite && hoverPct !== null && !(timeline && timeline.total > 0) && (() => {
        const dur = displayDur()
        if (!(dur > 0)) return null
        const sec = (hoverPct / 100) * dur
        const idx = Math.max(0, Math.floor(sec / sprite.interval))
        const col = idx % sprite.cols
        const row = Math.floor(idx / sprite.cols)
        return (
          <div
            data-testid="player-frame-preview"
            data-sec={Math.round(sec)}
            className="pointer-events-none absolute bottom-full mb-2 flex -translate-x-1/2 flex-col items-center gap-0.5 rounded-md border border-white/15 bg-black/85 p-1 shadow-xl"
            style={{ left: `${Math.max(6, Math.min(94, hoverPct))}%` }}
          >
            <div
              className="rounded-sm bg-surface-2"
              style={{
                width: sprite.tile_w,
                height: sprite.tile_h,
                backgroundImage: `url(${sprite.image})`,
                backgroundPosition: `-${col * sprite.tile_w}px -${row * sprite.tile_h}px`,
                backgroundRepeat: 'no-repeat',
              }}
            />
            <span className="text-[10px] font-medium tabular-nums leading-3 text-white/90">
              {fmtDuration(Math.floor(sec)) || '0:00'}
            </span>
          </div>
        )
      })()}
      <div className="absolute inset-0 overflow-hidden rounded-full bg-white/25">
        {/* 条宽由 `write()` 直写（BUG-216）；JSX 初值 '0%' 只避免首帧闪满 */}
        <div ref={bufferedRef} className="h-full rounded-full bg-white/45" style={{ width: '0%' }} />
      </div>
      <div className="absolute inset-0 flex items-center">
        <div ref={playedRef} className="relative h-full rounded-full bg-accent" style={{ width: '0%' }}>
          <div
            className={cn(
              'absolute right-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 translate-x-1/2 rounded-full border-2 border-white bg-accent shadow-lg transition-opacity',
              barHover ? 'opacity-100' : 'opacity-0',
            )}
          />
        </div>
      </div>
      {/*
        BUG-657A（A.6）：被跳过的不播区间渲染为暗带/hatch —— 可播轨道上的负空间提示。
        仅在单段模式（非合并连播全局轴）绘制；缺口起止秒由 `title` 悬停展示。
        位置按内容轴百分比：`left = gap.start / dur`、`width = (gap.end - gap.start) / dur`，
        `dur = displayDur()`（与条面同一分母，BUG-450 口径一致）。
      */}
      {(() => {
        if (timeline && timeline.total > 0) return null
        const dur = displayDur()
        if (!(dur > 0) || !skipSegments || !skipSegments.length) return null
        return skipSegments
          .filter((g) => g.end > g.start)
          .map((g) => {
            const s = Math.max(0, Math.min(g.start, dur))
            const e = Math.max(0, Math.min(g.end, dur))
            if (e <= s) return null
            const left = (s / dur) * 100
            const width = ((e - s) / dur) * 100
            return (
              <div
                key={`skip-${s}-${e}`}
                data-testid="player-skip-band"
                data-start={Math.round(s)}
                data-end={Math.round(e)}
                className="pointer-events-none absolute top-0 z-10 h-full"
                style={{
                  left: `${left}%`,
                  width: `${width}%`,
                  backgroundImage:
                    'repeating-linear-gradient(45deg, rgba(0,0,0,0.6) 0px, rgba(0,0,0,0.6) 3px, rgba(0,0,0,0.25) 3px, rgba(0,0,0,0.25) 6px)',
                }}
                title={`${fmtDuration(Math.floor(s))} – ${fmtDuration(Math.floor(e))}`}
              />
            )
          })
      })()}
      {/* BUG-491：段边界竖线 `|---A---|---B---|`。画在播放段之上，压暗分界；
          marks 来自全局轴（C-1/C-5），无时间轴时不渲染（C-4 零回归）。 */}
      {timeline &&
        timeline.total > 0 &&
        timeline.marks.map((m) => (
          <div
            key={m}
            data-testid="player-timeline-mark"
            className="pointer-events-none absolute top-0 h-full w-[2px] -translate-x-1/2 bg-black/55"
            style={{ left: `${(m / timeline.total) * 100}%` }}
          />
        ))}
    </div>
  )
}

/**
 * 播放调试叠层（BUG-580 建立，BUG-584 升级）：右键画面或按 D 切换。
 * 直读 <video> 的实时指标（fps / 帧间隔分位 / 缓冲区间 / 供给速率 / 丢帧时间线）
 * + 服务端流模式（proxy=静态代理、part=生成中、none=实时冷转码）+ 生效配置。
 */
function PlayerDebugOverlay({
  videoRef,
  activeSrc,
  contentSpeedRef,
  startedRef,
  visible,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>
  activeSrc: string
  contentSpeedRef: React.RefObject<number>
  /** BUG-834：主组件 `hasStartedRef`，用户是否已触发起播（准入判据之一）。 */
  startedRef: React.RefObject<boolean>
  /** BUG-1112/L8：面板是否可见。常驻挂载、只切可见性，禁止条件渲染导致 effect 重挂风暴。 */
  visible: boolean
}) {
  /**
   * BUG-1112/L8：可见性以 ref 读，不进任何 effect 依赖数组。
   * 这样快速连点调试开关不会重挂轮询 / setInterval / rVFC —— 只是一次 CSS 切换。
   */
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const [tick, setTick] = useState(0)
  const [mode, setMode] = useState<string>('…')
  const [server, setServer] = useState<{
    enabled: boolean
    hwaccel: string
    hwencode: boolean
    resolved: { path: string; source: string; manual_fallback: boolean } | null
    probe: { probe_ok: boolean; effective: string; active_hwaccel: string | null; active_hw_encoder: string | null }
  } | null>(null)

  /** rVFC 逐帧时间戳（仅进 ref，不触发重渲染；渲染按 1s tick 快照读取）。 */
  const frameStamps = useRef<number[]>([])
  /** 每秒丢帧增量序列（最近 40 点）与上一拍基线。 */
  const dropTrack = useRef<{ series: number[]; lastDropped: number; lastAt: number }>({
    series: [],
    lastDropped: 0,
    lastAt: 0,
  })
  /** 供给速率：buffered 末端增长（媒体秒 / 墙钟秒）。 */
  const supplyTrack = useRef<{ lastEnd: number; lastAt: number; rate: number }>({
    lastEnd: 0,
    lastAt: 0,
    rate: 0,
  })
  /** BUG-820：播放侧活动 ffmpeg 快照（与流模式探测同拍 2.5s）+ item 标题缓存。 */
  const [activeJobs, setActiveJobs] = useState<ActiveTranscodeJob[]>([])
  const [jobTitles, setJobTitles] = useState<Record<number, string>>({})
  const activeSeenItems = useRef<Set<number>>(new Set())

  /**
   * BUG-1112/1128：JS heap 采样（Edge/Chromium 的 `performance.memory`）。
   * 用户报「点调试非常卡然后 Out of Memory 崩溃」，但现有日志完全没有内存维度。
   * 每秒随 tick 采一次：超阈值（used/limit ≥ 0.85）节流写 `memory.pressure` trace，
   * 面板实时显示 used/limit，让 OOM 从「黑盒崩溃」变成「有曲线的可查事件」。
   * 非 Chromium / 未开启精确内存时不采样，绝不猜数字。
   */
  const [heap, setHeap] = useState<{ usedMB: number; limitMB: number } | null>(null)
  const memWarned = useRef(false)
  const sampleMemory = useCallback(() => {
    const perf = performance as Performance & {
      memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number }
    }
    const m = perf.memory
    if (!m || m.jsHeapSizeLimit <= 0) return
    const usedMB = Math.round(m.usedJSHeapSize / 1048576)
    const limitMB = Math.round(m.jsHeapSizeLimit / 1048576)
    setHeap({ usedMB, limitMB })
    if (usedMB / limitMB >= 0.85 && !memWarned.current) {
      memWarned.current = true
      trace('memory.pressure', { usedMB, limitMB, ratio: Number((usedMB / limitMB).toFixed(2)) })
    } else if (usedMB / limitMB < 0.7) {
      memWarned.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    /** BUG-834：两处轮询共用同一准入 —— 未起播时不发任何请求。 */
    const admitted = () =>
      shouldProbePlayback({
        videoPlaying: Boolean(
          videoRef.current && !videoRef.current.paused && !videoRef.current.ended,
        ),
        playbackRequested: Boolean(startedRef.current),
      })
    const poll = async () => {
      if (cancelled) return
      // BUG-1112/L8：隐藏时只低频复查可见性，不发请求、不推进退避次数。
      if (!visibleRef.current) {
        timer = window.setTimeout(() => void poll(), PROBE_IDLE_GATE.idleCheckMs)
        return
      }
      // 准入未通过：只按空闲间隔复查状态，不发请求、也不占请求数配额。
      if (!admitted()) {
        timer = window.setTimeout(() => void poll(), PROBE_IDLE_GATE.idleCheckMs)
        return
      }
      if (attempts >= PROBE_IDLE_GATE.maxRequests) return
      attempts += 1
      try {
        const r = await fetchActiveTranscodes()
        if (cancelled) return
        setActiveJobs(r.jobs)
        for (const j of r.jobs) {
          if (activeSeenItems.current.has(j.item_id)) continue
          activeSeenItems.current.add(j.item_id)
          void getMediaItem(j.item_id)
            .then((it) => {
              setJobTitles((prev) => ({ ...prev, [j.item_id]: it.title || `item ${j.item_id}` }))
            })
            .catch(() => {
              setJobTitles((prev) => ({ ...prev, [j.item_id]: `item ${j.item_id}` }))
            })
        }
      } catch {
        /* 服务不可达时保留上次快照，不闪空 */
      }
      if (cancelled) return
      // 有界退避 2s → … → 10s，且请求总数有上界
      timer = window.setTimeout(
        () => void poll(),
        Math.min(
          PROBE_IDLE_GATE.initialMs + PROBE_IDLE_GATE.stepMs * (attempts - 1),
          PROBE_IDLE_GATE.maxMs,
        ),
      )
    }
    void poll()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [videoRef, startedRef])

  useEffect(() => {
    let cancelled = false
    // 每秒一拍：推进丢帧序列与供给速率，再重渲染。
    const id = window.setInterval(() => {
      // BUG-1112/L8：隐藏时不读播放器指标、不采样 heap、不触发重渲染。
      if (!visibleRef.current) return
      const v = videoRef.current
      if (v) {
        const now = performance.now()
        const q = v.getVideoPlaybackQuality?.()
        const d = dropTrack.current
        if (q && d.lastAt > 0) {
          d.series.push(Math.max(0, q.droppedVideoFrames - d.lastDropped))
          if (d.series.length > 40) d.series.shift()
        }
        if (q) {
          d.lastDropped = q.droppedVideoFrames
          d.lastAt = now
        }
        const sp = supplyTrack.current
        const end = v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) : 0
        if (sp.lastAt > 0 && now > sp.lastAt && end > sp.lastEnd) {
          sp.rate = (end - sp.lastEnd) / ((now - sp.lastAt) / 1000)
        }
        sp.lastEnd = end
        sp.lastAt = now
      }
      sampleMemory()
      setTick((n) => n + 1)
    }, 1000)
    let probeTimer: ReturnType<typeof setTimeout> | undefined
    let probeController: AbortController | null = null
    let probeAttempts = 0
    const admitted = () =>
      shouldProbePlayback({
        videoPlaying: Boolean(
          videoRef.current && !videoRef.current.paused && !videoRef.current.ended,
        ),
        playbackRequested: Boolean(startedRef.current),
      })
    const probe = async () => {
      if (cancelled) return
      // BUG-1112/L8：隐藏时只低频复查，不发 probe 请求、不推进次数配额。
      if (!visibleRef.current) {
        probeTimer = window.setTimeout(() => void probe(), PROBE_IDLE_GATE.idleCheckMs)
        return
      }
      // BUG-834：未起播（video 未播放且用户未触发播放）时不发任何 probe 请求。
      if (!admitted()) {
        probeTimer = window.setTimeout(() => void probe(), PROBE_IDLE_GATE.idleCheckMs)
        return
      }
      if (probeAttempts >= PROBE_IDLE_GATE.maxRequests) return
      probeAttempts += 1
      probeController = new AbortController()
      const r = await probeMediaStream(activeSrc, probeController.signal)
      if (r && !cancelled) setMode(r.mode)
      if (cancelled) return
      // 有界退避 2s → … → 10s，且请求总数有上界
      probeTimer = window.setTimeout(
        () => void probe(),
        Math.min(
          PROBE_IDLE_GATE.initialMs + PROBE_IDLE_GATE.stepMs * (probeAttempts - 1),
          PROBE_IDLE_GATE.maxMs,
        ),
      )
    }
    void probe()
    void fetchTgTools()
      .then((tg) => {
        if (!cancelled) setServer(tg.ffmpeg)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      window.clearInterval(id)
      if (probeTimer) window.clearTimeout(probeTimer)
      probeController?.abort()
    }
  }, [activeSrc, videoRef, startedRef, sampleMemory])

  // rVFC 逐帧采样：保留最近 120 帧（≈2 s @60fps），供 fps 与帧间隔分位使用。
  useEffect(() => {
    frameStamps.current = []
    const el = videoRef.current as
      | (HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: (now: number) => void) => number
          cancelVideoFrameCallback?: (h: number) => void
        })
      | null
    if (!el || typeof el.requestVideoFrameCallback !== 'function') return
    let handle = 0
    let stopped = false
    const onFrame = (now: number) => {
      if (stopped) return
      // BUG-1112/L8：隐藏时保持回调链但不再记录帧样本（零数组分配）。
      if (visibleRef.current) {
        const s = frameStamps.current
        s.push(now)
        if (s.length > 120) s.splice(0, s.length - 120)
      }
      handle = el.requestVideoFrameCallback?.(onFrame) ?? 0
    }
    handle = el.requestVideoFrameCallback(onFrame)
    return () => {
      stopped = true
      if (handle) el.cancelVideoFrameCallback?.(handle)
    }
  }, [activeSrc, videoRef])

  void tick
  const v = videoRef.current
  const w = v?.videoWidth ?? 0
  const h = v?.videoHeight ?? 0
  const q = v?.getVideoPlaybackQuality?.() ?? { totalVideoFrames: 0, droppedVideoFrames: 0 }
  const total = q.totalVideoFrames
  const dropped = q.droppedVideoFrames
  const dropPct = total > 0 ? (dropped / total) * 100 : 0
  let ahead = 0
  if (v && v.buffered.length > 0) ahead = Math.max(0, v.buffered.end(v.buffered.length - 1) - v.currentTime)
  const rate = v?.playbackRate ?? 1
  const contentSpeed = contentSpeedRef.current ?? 1
  const ns = v?.networkState ?? 0
  const nsLabel = ['空', '忙', '已缓冲', '无源', '空闲'][ns] ?? String(ns)
  // BUG-820：当前播放条目 id（从 activeSrc 解析），用于在活动表标注「当前」。
  const currentItemId = Number((activeSrc.match(/\/items\/(\d+)/)?.[1] ?? '0')) || 0

  // 实时 fps 与帧间隔分位（窗口 = 最近 1000 ms；样本不足显示 —）。
  const stamps = frameStamps.current
  const nowMs = performance.now()
  const recent = stamps.filter((t) => nowMs - t <= 1000)
  const fps = recent.length >= 2 ? (recent.length - 1) / ((recent[recent.length - 1] - recent[0]) / 1000) : 0
  const gaps: number[] = []
  for (let i = 1; i < stamps.length; i++) gaps.push(stamps[i] - stamps[i - 1])
  gaps.sort((a, b) => a - b)
  const pct = (p: number) => (gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] : 0)
  const p50 = pct(0.5)
  const p90 = pct(0.9)
  const p99 = pct(0.99)

  // 缓冲区间（YouTube 式时间轴条）。
  const ranges: Array<[number, number]> = []
  if (v) for (let i = 0; i < v.buffered.length; i++) ranges.push([v.buffered.start(i), v.buffered.end(i)])
  const dur = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0

  const supplyRate = supplyTrack.current.rate
  const dropSeries = dropTrack.current.series
  const dropMax = Math.max(1, ...dropSeries)

  const row = (k: string, val: string) => (
    <div className="flex justify-between gap-3" key={k}>
      <span className="text-white/55">{k}</span>
      <span className="font-mono text-white">{val}</span>
    </div>
  )
  const modeLabel =
    mode === 'proxy' ? 'proxy 静态代理' : mode === 'part' ? 'part 生成中' : mode === 'none' ? 'none 实时冷转码' : '…'
  const modeColor =
    mode === 'proxy' ? 'text-emerald-400' : mode === 'part' ? 'text-amber-400' : mode === 'none' ? 'text-red-400' : 'text-white/70'

  return (
    <div
      data-testid="player-debug-overlay"
      className={cn(
        /* BUG-1277 NG 复报：视频上方的叠层在 WebView2 里逐帧做 alpha 合成 + 阴影重算，
           真栈实测开启后面 p99 从 50ms 涨到 666ms。改为**不透明**背景、去 shadow，
           只剩一层实色覆盖；信息不变，不引入 backdrop-filter 之类逐帧合成。 */
        'pointer-events-none absolute left-2 top-2 z-50 w-[300px] rounded-md border border-white/15 bg-black px-3 py-2 text-[11px] leading-5',
        // BUG-1112/L8：去掉 backdrop-blur（视频上方逐帧采样模糊=合成负担）；隐藏用 display:none。
        !visible && 'hidden',
      )}
    >
      <div className="mb-1 flex items-center justify-between border-b border-white/10 pb-1">
        <span className="font-semibold text-white/80">播放调试 (D)</span>
        <span className={cn('font-mono', modeColor)}>{modeLabel}</span>
      </div>
      {row('分辨率', w && h ? `${w}×${h}` : '—')}
      {row('实时 fps', fps > 0 ? fps.toFixed(1) : '—')}
      {row('帧间隔 p50/90/99', gaps.length ? `${p50.toFixed(0)}/${p90.toFixed(0)}/${p99.toFixed(0)} ms` : '—')}
      {row('帧 总/丢', `${total} / ${dropped}`)}
      {row('丢帧率', `${dropPct.toFixed(2)}%`)}
      {row('缓冲前移', `${ahead.toFixed(1)} s`)}
      {row('供给速率', supplyRate > 0 ? `${supplyRate.toFixed(1)}× 实时` : '—')}
      {row('播放速率', `${((rate * contentSpeed) as number).toFixed(2)}× (元素 ${rate}× 内容 ${contentSpeed}×)`)}
      {row('网络态', nsLabel)}
      {row('流模式', mode)}
      {/* BUG-1112/1128：JS heap（OOM 可查）。无 performance.memory 时不显示，不编数字。 */}
      {heap && row('内存 heap', `${heap.usedMB} / ${heap.limitMB} MB`)}
      {/* BUG-820：转码活动 —— 「正在转哪个 / 几路 / 烤制还是实时」的唯一观测面。 */}
      <div className="mt-1 border-t border-white/10 pt-1" data-testid="debug-active-jobs">
        <div className="text-white/55">转码活动（{activeJobs.length} 路）</div>
        {activeJobs.length === 0 ? (
          <div className="text-white/40">无活动 ffmpeg</div>
        ) : (
          activeJobs.map((j) => {
            const age = Math.max(0, Math.floor(Date.now() / 1000) - j.started_at)
            const label = jobTitles[j.item_id] ?? `item ${j.item_id}`
            return (
              <div className="flex justify-between gap-3" key={j.pid} data-testid={`debug-active-job-${j.pid}`}>
                <span className="truncate text-white/55" title={label}>
                  {label}
                  {currentItemId === j.item_id ? '（当前）' : ''}
                </span>
                <span className="whitespace-nowrap font-mono text-white">
                  {j.persist ? '烤制' : '实时'}
                  {j.anchor_secs != null ? ` · 锚点 ${Math.round(j.anchor_secs)}s` : ''}
                  {j.speed_hundredths != null ? ` · ${(j.speed_hundredths / 100).toFixed(2)}x` : ''} · {age}s
                </span>
              </div>
            )
          })
        )}
      </div>
      {dur > 0 && (
        <div className="mt-1">
          <div className="text-white/55">缓冲区间</div>
          <div className="relative mt-0.5 h-2 w-full overflow-hidden rounded-sm bg-white/10">
            {ranges.map(([s, e], i) => (
              <div
                key={i}
                className="absolute top-0 h-full bg-emerald-400/70"
                style={{ left: `${(s / dur) * 100}%`, width: `${Math.max(0.4, ((e - s) / dur) * 100)}%` }}
              />
            ))}
            <div
              className="absolute top-0 h-full w-[1px] bg-white/80"
              style={{ left: `${Math.min(100, (v!.currentTime / dur) * 100)}%` }}
            />
          </div>
        </div>
      )}
      {dropSeries.length > 1 && (
        <div className="mt-1">
          <div className="text-white/55">丢帧/秒（最近 {dropSeries.length} s，峰值 {dropMax}）</div>
          <svg width={276} height={26} className="mt-0.5 block" role="img" aria-label="dropped frames per second">
            <polyline
              fill="none"
              stroke="#f59e0b"
              strokeWidth={1.2}
              points={dropSeries
                .map((n, i) => {
                  const x = dropSeries.length > 1 ? (i / (dropSeries.length - 1)) * 276 : 0
                  const y = 24 - (n / dropMax) * 22
                  return `${x.toFixed(1)},${y.toFixed(1)}`
                })
                .join(' ')}
            />
          </svg>
        </div>
      )}
      {server && (
        <>
          <div className="my-1 border-t border-white/10" />
          {row('ffmpeg', server.enabled ? '启用' : '停用')}
          {row('硬解', server.hwaccel || '—')}
          {/* BUG-714：显示**实际生效**的编码器；只看开关会把 auto 下的硬编说成「关」。 */}
          {row('硬编', server.probe.active_hw_encoder || (server.hwencode ? '开(未生效)' : '关'))}
          {row('生效', server.probe.effective || '—')}
          {row('来源', server.resolved ? `${server.resolved.source}${server.resolved.manual_fallback ? ' (回退!)' : ''}` : '—')}
        </>
      )}
    </div>
  )
}

export function VideoPlayer({
  src,
  preloadSrc = null,
  fallbackSrc,
  delivery = 'local',
  fallbackDelivery,
  poster,
  autoPlay,
  className,
  nextUp,
  onPlayNext,
  onEnded,
  loopMode = false,
  sequenceLength = 1,
  onToggleLoop,
  onReplaySelf,
  itemId,
  onFatal,
  hasVideoTrack = true,
  compatSrc,
  onNeedPlayableCopy,
  playableCopyAvailable,
  nativePlayable = false,
  nativeTimeline = false,
  duration,
  hasBytes,
  onRecache,
  /** Q2（2026-11-03）：转码流与原文件都放不了时，给「用系统播放器打开原文件」入口。 */
  onOpenOriginal,
  skipSegments: skipSegmentsProp = null,
  playIntervalApplied = true,
  hasPlayInterval = false,
  onTogglePlayInterval,
  timeline = null,
  onTimelineSeek,
  startAtSec = null,
  spriteUrl = null,
  onPrev,
  onNext,
  canPrev = false,
  canNext = false,
}: VideoPlayerProps) {
  const { t } = useTranslation()
  /**
   * BUG-254：无字节（无播放源）专属态标志。为 `false` 时渲染「无内容 / 未缓存」遮罩，
   * 并压制下方三类「解码失败」遮罩（致命 / 停载 / 解码异常）——让「没有内容」与
   * 「浏览器无法解码该格式」在视觉与文案上彻底分开，不显示误导性 codec 提示。
   */
  const noContent = hasBytes === false
  const {
    volume,
    isMuted,
    playbackRate,
    autoPlayNext,
    setVolume,
    setIsMuted,
    setPlaybackRate,
  } = usePlayerSettings()

  const containerRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const centerTimer = useRef<number | null>(null)
  /**
   * 源内容总时长（秒）：**真源优先 `item.duration`**（BUG-253），其次换档探针
   * `probe.duration`，最后才退回元素 `duration`（live 转码流上仍在抖动增长，绝不当真）。
   * 挂载即用真源初始化——元素 `durationchange` / `loadedmetadata` 只在真源缺失
   * （null）时才兜底一次，绝不覆盖已由真源确立的总数（不会再出现 0:32/0:01）。
   * 旧 `durationRef`（BUG-216）永远停在 0，是 BUG-225 位置被钳回 0:00 的帮凶。
   */
  const contentDurationRef = useRef<number | null>(duration ?? null)
  /** BUG-226：当前流 0:00 对应的内容位置（锚点流 > 0，其余为 0）。 */
  const contentOffsetRef = useRef(0)

  /**
   * 播放时间分母跨集残留：播放器按 BUG-1042 跨集存活（key 只跟 replayNonce），
   * 两个真源 ref 只在首次挂载初始化。切源后探针 / durationchange 又只在 ref 为空
   * 时才写新值 ⇒ 分母恒为上一集时长（用户截图 `6:50 / 6:18`，6:18 是上一条）。
   * 这里以 src 为切集键把真源复位，让新源重新确立；不重挂载，A/B 热槽不变。
   */
  useEffect(() => {
    contentDurationRef.current = duration ?? null
    contentOffsetRef.current = 0
  }, [src, duration])

  const [isPlaying, setIsPlaying] = useState(false)
  const [isBuffering, setIsBuffering] = useState(false)
  /**
   * BUG-1048：进度圈延迟 300ms 出现。热槽接管时 Chromium 常发一次 <100ms 的
   * `waiting` 就进 `playing`；旧实现每次都立刻闪居中圈，用户读成「切段卡顿」。
   * 真停滞超过 300ms 仍然显示，不把真问题藏掉。
   */
  const [showBuffering, setShowBuffering] = useState(false)
  /**
   * BUG-656：挂载后**从未起播**的加载态。
   *
   * 真栈实证（verify_bug656_diag）：跳到冷集后元素停在 `paused=true, rs=0` 并
   * `stalled`——元素从未起播就**永远不会发 `waiting`**，于是 `isBuffering` 恒假、
   * 转圈恒不出现；`isPlaying=false` 只渲染居中大播放按钮，观感就是用户报的
   * 「不是读缓存转圈，而是会暂停播放，暂停位置是开始」。
   * `hasStarted` 在本 src 上第一次 `play`/`playing` 时置位；换 src 复位。
   * autoPlay 意图存在且从未起播 ⇒ 渲染加载转圈（而不是暂停按钮）。
   */
  const [hasStarted, setHasStarted] = useState(false)
  const hasStartedRef = useRef(false)
  /**
   * ★ BUG-733（用户 2026-11-03 第 3 批第 3 条）：「画中画模式下, APP 的背景图大小被破坏.
   * 被拉伸改变了图片形状.」
   *
   * 根因不是 `object-fit` 写错，而是**元素盒子与画面比例不等**：盒子 `h-full w-full`
   * 跟着容器走（窗口 1200 − 右栏 300 ≈ 1.38:1），画面是 16:9（1.78:1）。
   * `object-contain` 只约束**视频帧**的绘制，管不到盒子；非 PiP 时看起来正常，
   * 是因为帧自己按 contain 画、两侧留黑边；一旦进 PiP，那块区域的绘制权交给
   * WebView2（占位层 / poster 重绘），这条路径不吃 `object-fit` ⇒ 按盒子比例拉伸。
   *
   * 修法：把**盒子**对齐画面比例（按容器与画面的 `min(缩放比)` 算出 px 尺寸），
   * 结构上消灭「盒子比例」这个变量。任何一条绘制路径（帧 / poster / 占位层 /
   * PiP 窗口）都不可能再拉伸。
   *
   * 为什么不用纯 CSS：`max-h-full max-w-full` + `aspect-ratio` 只能**缩小**不能放大
   * —— 480×270 的片子会在 1300×800 的媒体区里缩成一小块（这正是旧注释里记着的坑）；
   * 而 `width:100%` 在「画面比容器更竖」时会被 `max-height` 截断、比例又破掉。
   * `min(容器/画面)` 同时解决放大与比例，且与容器尺寸解耦（不写死分辨率）。
   * 元数据未到时为 `null`，退回 `h-full w-full`（那时还没有画面可拉伸）。
   */
  const [videoAspect, setVideoAspect] = useState<number | null>(null)
  /** BUG-733：盒子像素尺寸（= 画面比例 × 尽量填满容器的缩放比） */
  const [videoBox, setVideoBox] = useState<{ w: number; h: number } | null>(null)
  /**
   * BUG-656：autoplay 被策略拒绝时的显式降级标志——此时转圈换回播放按钮，
   * 让用户能手点（否则永远转圈无处可点）。
   */
  const [autoplayBlocked, setAutoplayBlocked] = useState(false)
  /**
   * BUG-1048：把「缓冲中」和「autoPlay 未起播」统一延迟 300ms 才显示进度圈。
   * 热槽接管 / 快速连切时两者都可能短暂为真，旧实现立刻闪圈，用户读成卡顿；
   * 真停滞超过 300ms 仍如实显示，不把问题藏掉。
   */
  const spinnerActive = isBuffering || (Boolean(autoPlay) && !hasStarted && !autoplayBlocked)
  useEffect(() => {
    if (!spinnerActive) {
      setShowBuffering(false)
      return
    }
    const t = window.setTimeout(() => setShowBuffering(true), 300)
    return () => window.clearTimeout(t)
  }, [spinnerActive])
  const [showControls, setShowControls] = useState(true)
  /**
   * BUG-218：首绘期只挂轻量占位，延迟 `CONTROL_FIRST_PAINT_DEFER_MS` 后才挂载
   * 整条控件层。控件层自身的显示 / 隐藏 / 交互逻辑（`controlsVisible`、
   * `chromeMounted` / `chromeShown`）完全不变。
   */
  const [controlsReady, setControlsReady] = useState(false)
  useEffect(() => {
    const id = window.setTimeout(
      () => setControlsReady(true),
      CONTROL_FIRST_PAINT_DEFER_MS,
    )
    return () => window.clearTimeout(id)
  }, [])
  /**
   * 控件层是否应可见。
   *
   * ★ BUG-490：`manualChrome`（auto/shown/hidden 三态 + 右上角 ⌄ 常驻开关）**已删除**。
   *
   * 用户 2026-10-28 裁定：「收起/展开的误解。播放功能应该移入出现，移除消失，
   * 收起/展开针对的是右边右栏。可以把功能放在右上角 3/5 位置。」
   *
   * 即：⌄ 这个位置与手势属于**右栏的收起/展开**，不属于播放控件。播放控件的可见性
   * 只由指针进出决定（`onMouseEnter` / `onMouseLeave`，见容器节点），不再有「钉住」
   * 这一层状态 —— 那本来就是为了替代「隐藏后无处可点」才加的补丁，而入口归位后
   * 补丁本身失去存在理由（BUG-266 的诉求由「移入即出现」直接满足）。
   *
   * 暂停时仍保持可见：那是「接下来要按播放」的唯一线索，藏起来等于让用户找按钮。
   */
  const controlsVisible = showControls || !isPlaying
  /**
   * BUG-217：控件层是否仍参与布局 / 绘制 / 合成。
   *
   * 隐藏时**不能只 `opacity-0`**：实测（同页同文件 1440×807，2x/4x，3 轮中位）
   * app@2x 上屏 55.6fps、rVFC 间隔 p95=33ms、>25ms 的帧 43；把控件层真正移出后
   * 回到 58.7/17.2/12（≈ 裸 `<video>` 对照 59.2/17.1/6）。代价来自「按钮行 / 渐变
   * 遮罩仍参与布局 + 绘制 + 合成」，与透明度无关（只 `opacity:0` 且去掉过渡仅
   * 57.0/24.3/28）。
   *
   * 保留 300ms 淡出手感：先让 `opacity` 过渡到 0，**淡出结束**（`CONTROLS_FADE_MS`）
   * 后才把装饰性 chrome 移出（`hidden`）、进度条转 sr-only；`controlsVisible` 变回
   * true 时立即恢复，保证淡入平滑（父层始终 `display:block`，故 opacity 过渡可跑）。
   */
  const [chromeMounted, setChromeMounted] = useState(true)
  const [chromeShown, setChromeShown] = useState(true)
  useEffect(() => {
    if (controlsVisible) {
      // 显示：先挂载（display 恢复、opacity=0），下一帧再置 opacity=1，让 300ms 淡入能跑
      // （若与 display 同帧置 1，浏览器不会播放过渡）。
      setChromeMounted(true)
      const show = window.setTimeout(() => setChromeShown(true), 20)
      return () => window.clearTimeout(show)
    }
    // 隐藏：先淡出（opacity=0），**淡出结束**（CONTROLS_FADE_MS）后才把整层移出 DOM。
    setChromeShown(false)
    const hide = window.setTimeout(() => setChromeMounted(false), CONTROLS_FADE_MS)
    return () => window.clearTimeout(hide)
  }, [controlsVisible])
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [barHover, setBarHover] = useState(false)
  const [volOpen, setVolOpen] = useState(false)
  const [showCenter, setShowCenter] = useState(false)
  const [centerIcon, setCenterIcon] = useState<'play' | 'pause'>('play')
  const [speedOpen, setSpeedOpen] = useState(false)
  const [fatal, setFatal] = useState(false)
  const [fellBack, setFellBack] = useState(false)
  /**
   * BUG-951：投递形态在组件内只有这一个判定点，零帧预算 / 停载分流 / 文案都读它。
   *
   * 降级生效后（`fellBack`）当前字节来自 `fallbackSrc`，改读调用方显式声明的
   * `fallbackDelivery` —— TG 已缓存条目首选用本地文件、降级却是在线流，若仍按
   * `delivery='local'` 判，12s 预算会把「等远程字节」重新误判成编码不支持。
   * 这里只按**调用方的声明**切换，不解析 URL、不猜 `chatId`（与 `streamSrc` 同一纪律）。
   */
  const onlineStream = fellBack && fallbackDelivery != null
    ? fallbackDelivery === 'online'
    : delivery === 'online'
  /** 选源裁定（2026-11-18 BUG-1047 A 收敛）：
   * - `nativePlayable` 是**后端唯一真源** `directPlayable`（从已落库 format_json 派生，
   *   经 `/format` 下发）经调用方透传，播放器不再自带黑名单、不再运行时试错切源。
   * - `true`/未知 ⇒ `/raw` 零转码直出，保留「跳过区间」；解不动走显式
   *   「生成可播放副本」出口（onNeedPlayableCopy），播放期零 ffmpeg（BUG-1044 A）。
   * - `false`（命中 BUG-978 黑名单：mpeg4/mpeg2video/…/mpegts/hevc 等）⇒ streamFirst
   *   起 `/stream`（若历史代理落盘命中则 Range 直投；否则 410，显式出口兜底）。
   * 关键前提：调用方在挂载前就拿到 `directPlayable`（详情页批量探测已落库），不闪烁。 */
  /*
   * BUG-1075：非 native 条目的 `/stream` 不能盲起。调用方传入 `playableCopyAvailable`
   * 时（媒体库，probe 真源）：false = 明确无副本 ⇒ 不发必 410 的媒体请求；
   * null = 探测未回 ⇒ 先留空源，等 probe 结论（最多 4s），不再造请求风暴。
   * undefined = 不适用（TG 直流等）⇒ 逐字保留旧行为。
   */
  /*
   * BUG-1207：在线流的字节来自插件远程 /play → /preview，**没有本地 /stream 副本**
   * 这个概念。playableCopyAvailable 探测的是本地 /api/media/items/<id>/stream 有无
   * proxy/part 副本，对在线流恒为无关事实。旧实现把它套到在线流上：probe 返回
   * false ⇒ copyUnavailable=true ⇒ haltMissingPlayableCopy() removeAttribute('src')
   * ⇒ 空源与门控反复翻转（实测 4s 内 8643 次 src=''）⇒ 渲染进程卡死 / OOM。
   * 与 delivery:'local' 误标同源：远程字节不得进入本地副本门控。
   */
  const copyGateActive = !onlineStream && playableCopyAvailable !== undefined
  const formatPending = copyGateActive && nativePlayable == null
  const copyUnavailable = copyGateActive && nativePlayable === false && playableCopyAvailable === false
  const copyPending = formatPending ||
    (copyGateActive && nativePlayable === false && playableCopyAvailable == null)
  const streamFirst = !nativePlayable && (!copyGateActive || playableCopyAvailable === true) &&
    Boolean(compatSrc && compatSrc !== src)
  const initialSource = copyUnavailable || copyPending ? '' : (streamFirst ? compatSrc! : src)
  /**
   * BUG-866：静态代理 ⇒ **原生时间轴**。
   *
   * 代理命中时 `/stream` 投的是 moov 前置的完整文件（Range 直投），`duration` 确定、
   * `seekable` 覆盖全段、`ended` 可靠 ⇒ 倍速可以交给 `<video>` 原生 `playbackRate`。
   * 代理未命中（live 冷流）时逐字保持既有裁定：锁 1 + `?speed=N` FRC 变体。
   * 判据只能用「调用方告知的投递形态」，不能用 URL 特征 —— URL 两种物一模一样。
   */
  const nativeRate = nativeTimeline && Boolean(compatSrc && compatSrc !== src)
  /**
   * BUG-710：**转码流失败必须能回到原文件播放**（用户原话「转码不是为了转码，是为了播放」）。
   *
   * 此前 `fallbackSrc` 只有 TG 面板传（本地文件），媒体库条目一个都没传 ⇒
   * stream-first 下转码失败 = 这一集直接 fatal，界面只剩「转码失败」+ 无限重试。
   * 这里补上**默认降级源**：`src` 就是原始文件（stream-first 的定义是
   * `compatSrc !== src`），既然它和兼容流不同，它就是天然的第二条路。
   *
   * 显式传入的 `fallbackSrc`（TG 本地文件）优先 —— 那条路更短、更稳。
   */
  // 回落源 = 调用方显式声明的「另一条可播的路」：native 优先 raw、失败回兼容流。
  // BUG-1075：后端 `directPlayable=false` 已经判定 `/raw` 不可直投 —— 它不是第二条路。
  // 旧公式 `nativePlayable ? compatSrc : src` 让 /stream 410 后回头再撞同一堵墙，
  // 二次 error 落到无出口的 fatal 遮罩；这里对非 native 一律不给隐式 raw 回退。
  const derivedFallback = nativePlayable && compatSrc && compatSrc !== src ? compatSrc : undefined
  const effectiveFallback = fallbackSrc ?? derivedFallback
  // BUG-1044 A：不再派生 `?speed=N` FRC 变体，倍速交给 <video> 原生 playbackRate。
  const initialFrc = false
  const activeSrcAtMountRef = useRef(initialSource)
  const [activeSrc, setActiveSrc] = useState(activeSrcAtMountRef.current)
  /**
   * BUG-1042：A/B 双槽。播放器跨集存活（MediaViewer 不再按 cur.key 重挂载），
   * 空闲槽按 preloadSrc 预热；换集命中槽位时只翻 activeSlot，缓冲原地续播。
   * 所有既有 `videoRef.current` 逻辑仍指当前活动槽，零改动。
   */
  const [slots, setSlots] = useState<{ a: string | null; b: string | null }>(() => ({
    a: activeSrcAtMountRef.current,
    /* BUG-1207：在线流是两个 video 槽同时把整片拉进内存/解码器（实测切一次 heap 41.9→83.5MB，
       再切渲染进程卡死 → Out of Memory）。在线流禁止空闲槽预热，只留一个解码槽。 */
    b: !onlineStream && !copyUnavailable && !copyPending && preloadSrc && preloadSrc !== activeSrcAtMountRef.current
      ? preloadSrc
      : null,
  }))
  /**
   * BUG-1048：槽位键必须按**本次实际选源**，不能只看 props.src。
   * 非原生条目 `streamFirst=true` 时活动源是 compatSrc；若仍以 `/raw` 找槽，
   * 换段会落到冷槽并让 readyState 掉回 0。适配 BUG-1047 A 单一判据。
   */
  const desiredSlotSrc = copyUnavailable || copyPending ? '' : (streamFirst && compatSrc ? compatSrc : src)
  const lastSrcRef = useRef(desiredSlotSrc)
  const pendingSlotSrcRef = useRef<string | null>(null)
  if (lastSrcRef.current !== desiredSlotSrc) {
    lastSrcRef.current = desiredSlotSrc
    pendingSlotSrcRef.current = desiredSlotSrc
  }
  if (pendingSlotSrcRef.current === activeSrc) pendingSlotSrcRef.current = null
  // 中间帧目标已变、activeSrc 尚未追上时仍必须用新目标，否则槽位被改回去。
  const slotTarget = pendingSlotSrcRef.current ?? activeSrc
  /*
   * BUG-SWITCH（用户 2026-12-07「点击第二集第一集仍在后台播」）：
   * 旧实现用 `slots.x === slotTarget` 字符串反查活动槽，且带 `fallback 'a'`。
   * 点击下一集的那一帧，props.src 已变成新集，但 slots 还是上一帧的
   * {a:旧集, b:旧预载}；slotTarget 不命中任何槽 ⇒ fallback 到 'a'（旧集所在槽），
   * 于是这一帧活动槽仍指向旧集并 autoPlay=true —— 实测高频采样抓到点击第 3 集后
   * 前 ~170ms 活动槽仍在播第 1 集（paused=false），WebView2 解码慢时窗口更长，
   * 用户体感就是「点了第二集，第一集还在后台播」。
   *
   * 修法：把槽位归属做成**渲染期同步派生**——目标变化时立即重算 slots 与活动槽，
   * 让活动槽在目标变化那一帧就承载新目标 src，不允许「活动槽=旧源」的中间帧存在。
   * 这是 React 官方的 render-phase state 调整模式（同组件、有条件终止），
   * 不需要等 effect 追认。空闲槽仍按 preloadSrc 预热，A/B 绝对关联不变。
   */
  const nextPreloadSrc =
    !onlineStream && !copyUnavailable && !copyPending && preloadSrc && preloadSrc !== slotTarget
      ? preloadSrc
      : null
  const slotPlanRef = useRef<{
    target: string
    preload: string | null
    active: 'a' | 'b'
    slots: { a: string | null; b: string | null }
  } | null>(null)
  if (!slotPlanRef.current || slotPlanRef.current.target !== slotTarget ||
      slotPlanRef.current.preload !== nextPreloadSrc) {
    const prev = slots
    const prevActive: 'a' | 'b' = slotPlanRef.current?.active ?? 'a'
    // 命中已有槽则翻到那一槽（热接管，保留 readyState）；否则翻到当前活动槽的**对面**槽，
    // 让它这一帧就承载 slotTarget —— 旧活动槽立刻降级为空闲并被 attachIdleVideo pause+muted，
    // 杜绝「活动槽=旧源」的中间帧。A/B 绝对关联：活动=当前集，空闲=严格下一集。
    const hit: 'a' | 'b' | null =
      prev.a === slotTarget ? 'a' : prev.b === slotTarget ? 'b' : null
    const nextActive: 'a' | 'b' = hit ?? (prevActive === 'a' ? 'b' : 'a')
    const idle = nextActive === 'a' ? 'b' : 'a'
    const next = { ...prev, [nextActive]: slotTarget, [idle]: nextPreloadSrc }
    slotPlanRef.current = { target: slotTarget, preload: nextPreloadSrc, active: nextActive, slots: next }
    // render-phase adjust：同步写回，React 用新值重跑本次渲染，不产生旧源中间帧。
    if (next.a !== prev.a || next.b !== prev.b) setSlots(next)
  }
  const activeSlot: 'a' | 'b' = slotPlanRef.current.active
  const attachActiveVideo = useCallback((el: HTMLVideoElement | null) => {
    if (el) videoRef.current = el
  }, [])
  /**
   * BUG-1278：空闲槽必须「先暂停、再静音」。
   *
   * A/B 双槽的目的是跨集接管已缓冲元素，所以非活动槽仍然留在 DOM 里，只是
   * `display:none`。**`display:none` 不会让媒体元素停止解码或出声** —— 用户报
   * 「多视频播放切换视频，后台还有前一个视频的声音」就是这条：旧槽的 `src` 还是
   * 上一集，元素一直在播，只是看不见。切源时必须显式 pause + muted，
   * 不能依赖「它反正是隐藏的」。
   */
  const attachIdleVideo = useCallback((el: HTMLVideoElement | null) => {
    if (!el) return
    el.muted = true
    if (!el.paused) el.pause()
  }, [])
  /*
   * BUG-SWITCH：旧的异步 setSlots effect 已移除 —— 它的职责（含在线流禁预热、
   * copy 门控清槽）全部上移到上面的渲染期 slotPlan 派生。保留 effect 里的
   * setSlots 异步追认会让「活动槽=旧源」的中间帧重现，正是后台留声的根因。
   */
  // BUG-656 / BUG-1048：换源只在**冷源**上回到「从未起播」。接管已缓冲的预热槽时
  // readyState>=2，canplay 早已发生；旧实现无条件 setHasStarted(false) ⇒ 每次换段
  // 都闪一次 player-buffering，正是用户看到的读取进度圈。热槽继承起播态。
  useEffect(() => {
    const v = videoRef.current
    // readyState>=1 已表示目标源元数据就绪（预热槽常见），不能再按「冷启动」
    // 显示居中圈；真正的无字节会由后续 waiting 自己把 isBuffering 置起来。
    const warm = Boolean(v && v.readyState >= 1 && !v.ended)
    hasStartedRef.current = warm
    setHasStarted(warm)
    setIsBuffering(false)
    setAutoplayBlocked(false)
    // BUG-1075：播放器跨集存活，上一集的停载/致命遮罩不得带到下一集。
    // 只在真正换源时清；停载时本 effect 不重跑（activeSrc 不变）。
    setFatal(false)
    setHalted(false)
    setHaltReason(null)
    if (v && !v.paused) setIsPlaying(true)
  }, [activeSrc])
  /**
   * BUG-656：数据一到位就主动起播。
   *
   * `autoPlay` 属性在 WebView2 上并不总能在换源后自愈（实测换集后 `canplay
   * rs=4 paused=true` 停住、或 `stalled` 回 rs=0），也不依赖 `waiting` 事件。
   * 在 canplay/loadedmetadata 时主动 `play()` 一次：数据在就播起来；被策略
   * 拒绝则置 `autoplayBlocked` 降级为可点播放按钮。
   * 有 `pendingRateSwitchRef` 时不动——那是换档/重锚的显式播放态意图，
   * 由 onLoadedMetadata 的恢复分支负责。
   */
  const tryAutoplay = useCallback(() => {
    const v = videoRef.current
    if (!v || !autoPlay || v.paused === false) return
    if (hasStartedRef.current || pendingRateSwitchRef.current) return
    void v.play().catch(() => setAutoplayBlocked(true))
  }, [autoPlay])
  /** BUG-627：`waiting` 面包屑节流（timeupdate 级别的高频事件不进日志）。 */
  const lastWaitTraceRef = useRef(0)
  const [usingCompat, setUsingCompat] = useState(streamFirst)
  const compatTriedRef = useRef(streamFirst)
  const baseCompatRef = useRef(streamFirst)
  /** BUG-850：已降级到的原文件 URL。换档 effect 不得把这条「退无可退」的源再拉回
   *  转码流或原始 src —— 降级是终态，不是一次临时换 URL。 */
  const fallbackSrcRef = useRef<string | null>(null)
  const originalSrcRef = useRef(src)
  const compatSrcRef = useRef(compatSrc)
  const hasVideoTrackRef = useRef(hasVideoTrack)
  useEffect(() => {
    originalSrcRef.current = src
    compatSrcRef.current = compatSrc
    hasVideoTrackRef.current = hasVideoTrack
  }, [compatSrc, hasVideoTrack, src])
  /**
   * BUG-627：换源留痕（含倍速/锚点参数）。
   *
   * 「崩溃前在放哪一集、走的是哪条流」是唯一能缩小排查范围的事实。只记路径与查询
   * 参数，不记签名 URL 之外的隐私内容；`t=` 锚点直接暴露「从第几秒起转」。
   */
  useEffect(() => {
    let q: Record<string, unknown> = {}
    try {
      const u = new URL(activeSrc, window.location.href)
      q = {
        path: u.pathname,
        speed: u.searchParams.get('speed'),
        t: u.searchParams.get('t'),
      }
    } catch {
      q = { path: activeSrc.slice(0, 120) }
    }
    // BUG-1128（P4/P5 可回溯）：换源时记下旧元素此刻是否仍在播放 + readyState。
    // 「跳下一段后上一段后台仍响」与「快切崩溃」都能从相邻两条 src 事件的
    // paused/readyState 判出切换时序，避免再次「只有现象、无日志」。
    const v = videoRef.current
    trace('video.src', {
      item: src,
      ...q,
      paused: v ? v.paused : null,
      ended: v ? v.ended : null,
      readyState: v ? v.readyState : null,
    })
  }, [activeSrc, src])
  /** Rate-transcoded streams use a compressed media timeline; scale back to source-content seconds. */
  const activeContentSpeedRef = useRef(initialFrc ? playbackRate : 1)
  /**
   * BUG-225/226：换 src 的位置恢复委托。`contentTime` 是**源内容秒**；
   * `offset` 是新流的锚点（`?t=`），恢复的媒体时间 = (contentTime - offset) / speed。
   */
  const pendingRateSwitchRef = useRef<{ contentTime: number; wasPlaying: boolean; offset: number } | null>(null)
  /** BUG-226：当前 src 是否支持任意位置 Range seek（原生源 / 完整代理 = true）。
   *  BUG-253 修正冷缓存语义：FRC/live 冷流在管道确认可服务 Range 之前**不可 seek**——
   *  初始值按「是否走了 /stream 转码端点」判定：原生 /raw 源 = true（浏览器自己管），
   *  转码流 = false（保守按 live，待 `commit()` 借 `probeStream` 的 `ready` 信号翻转，
   *  沿用 BUG-229 既有的 seekability 信号，不再误判冷流为「可任意 seek」把位置钳回片头）。 */
  const streamSeekableRef = useRef(!activeSrcAtMountRef.current.includes('/stream') || nativeRate)
  /**
   * BUG-1041：把"内容播完"收敛到 `onVideoEnded` 统一出口的桥接 ref。
   *
   * `onTime`（下方 BUG-657A 跳过区间推进）定义在 `onVideoEnded` 之前，直接引用会 TDZ；
   * 而带 `duration`/`skipSegments` 的真实条目在可播区间末端走的是 `onTime` 的末端分支，
   * 原本直接 `pause()+onPlayNext()`，绕过了循环判定（验收裸数据无 duration 故未暴露）。
   * 这里用 ref 在 `onVideoEnded` 定义后填入最新闭包，`onTime` 末端在循环开启时经它调用，
   * 复用单集回本条 / 连播末尾回链首 / BUG-837 写回的全部判定。
   */
  const onContentEndRef = useRef<() => void>(() => {})
  /** 已停载（退无可退）：渲染 BUG-207 的诚实失败遮罩 */
  const [halted, setHalted] = useState(false)
  /**
   * BUG-1075：停载原因必须与「生成可播放副本」出口一起呈现，不能落回文案笼统的
   * fatal。`stream-unavailable` = /stream 410（无落盘副本）；`copy-required` =
   * 后端判不可直投的原文件被浏览器拒绝；null = 沿用既有解码健康判据。
   */
  const [haltReason, setHaltReason] = useState<'stream-unavailable' | 'copy-required' | null>(null)
  /** 播放调试叠层开关：D 键 / 右键 / 按钮切换（YouTube Stats-for-Nerds 式），见 PlayerDebugOverlay */
  const [debug, setDebug] = useState(false)
  /** BUG-1112/L8：debug 的镜像 ref——快速连点（22ms 内 8 次）时读同步值，避免闭包读到旧 debug。 */
  const debugRef = useRef(false)
  /**
   * BUG-1112/1128：调试开关**所有入口统一走这里**，每次动作写 trace。
   * 旧实现三处直接 `setDebug(!d)`，日志里完全没有「用户何时点了调试」——
   * 用户报「点调试就卡死崩溃」时无从判断是「打开瞬间」还是「打开后 N 秒」。
   * source 区分入口，便于判是不是某个特定入口（右键/D键/按钮）触发。
   * L8 修正：trace 从 setDebug updater 内移到事件处理器（渲染期副作用在 StrictMode 下
   * 会被双调用，日志里出现同一毫秒两条重复 debug.toggle 即此因）。
   */
  const toggleDebug = useCallback(
    (source: 'key-d' | 'context-menu' | 'button') => {
      const next = !debugRef.current
      debugRef.current = next
      setDebug(next)
      trace('debug.toggle', {
        source,
        open: next,
        item: activeSrc,
        paused: videoRef.current ? videoRef.current.paused : null,
        readyState: videoRef.current ? videoRef.current.readyState : null,
      })
    },
    [activeSrc],
  )
  // BUG-1121 / 第6点：主窗置顶（钉子）已上移至窗口标题栏 TitleBar，播放器不再持有该状态。

  /**
   * BUG-657A 多段跳过（由不播区间逆算可播区间）。
   *
   * ★ BUG-490（用户 2026-10-28 裁定）：跳过定义权归单集（剧集编辑 UI），播放器只**执行**。
   * 旧实现是单窗口 `skipStartSec`/`skipEndSec`；A 期推广为 `skipSegments`（不播区间列表），
   * 由 `computePlayedSegments` 逆算出 `playedSegments`（全集 − 跳过区间）。
   * 当 `skipSegments` 为空 / 单窗口时，本机行为逐字等价于旧单窗口（判据：零回归）。
   *
   * `played` 仅用于钳制边界与跨段推进，不写入 rate-switch 的 ref（避开转码锚点逻辑）。
   */
  const played = useMemo(
    () => computePlayedSegments(skipSegmentsProp, duration ?? null),
    [skipSegmentsProp, duration],
  )
  /** 首个可播区间起点（= 旧 segOffset；无跳过 = 0）。 */
  const firstPlay = played.length ? played[0].start : 0

  /**
   * 给定内容时间 `t`，返回此刻「应当处于的可播区间起点」：
   * - t 在某可播区间内 → 该区间起点（无需跳）；
   * - t 在某缺口内 / 落在首个起点之前 → 下一个可播区间起点（把 t 钳出缺口）；
   * - t 越过最后一个可播区间末端 → null（交由 onPlayNext 进下一集/结束）。
   */
  const playedStartFor = useCallback(
    (t: number): number | null => {
      if (played.length === 0) return null
      if (t < played[0].start) return played[0].start
      for (let i = 0; i < played.length; i++) {
        const p = played[i]
        if (t >= p.start && t < p.end) return p.start
        if (t < p.start) return p.start
      }
      return null
    },
    [played],
  )

  /**
   * BUG-657A 钳制 + 跨段推进（真实 `<video>` 元素，按内容时间）：
   * 内容时间落在某缺口 / 首个起点之前 → 钳到「应当处于的可播区间起点」；
   * 到达当前可播区间末端 → 跳到下一可播区间起点（不是 onPlayNext）；
   * 仅当是最后一个可播区间且到达其末端 → 暂停并 onPlayNext（与 416 合并播放衔接）。
   * 全部走内容时间（媒体时间 × 速度 + 偏移），锚定与否由 offset 换算吸收（BUG-656）。
   */
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const contentTime = () =>
      v.currentTime * (activeContentSpeedRef.current || 1) + contentOffsetRef.current
    const mediaTimeOf = (content: number) =>
      Math.max(0, (content - contentOffsetRef.current) / (activeContentSpeedRef.current || 1))
    let segWrites = 0
    const clampBack = () => {
      const t = contentTime()
      const start = playedStartFor(t)
      if (start == null) return // 越过全部可播区间：onTime 负责 onPlayNext
      if (t < start - 0.15) {
        const target = mediaTimeOf(start)
        if (!seekReachable(v, target)) return
        if (segWrites >= SEEK_WRITE_BUDGET) return
        segWrites += 1
        v.currentTime = target
      }
    }
    const onTime = () => {
      const t = contentTime()
      const start = playedStartFor(t)
      if (start == null) {
        // BUG-1041：越过全部可播区间末端 = 内容播完。此前无条件 pause()+onPlayNext()
        // 绕过了 onVideoEnded 里的循环判定 —— 带 duration 的真实条目（played 为有限
        // 区间）到末尾就走这里，于是开循环也停住。循环开启时改走统一出口 onVideoEnded
        // （单集回本条 / 连播推进 / 末尾回链首 / BUG-837 写回）；关闭时行为逐字不变。
        v.pause()
        if (loopMode) onContentEndRef.current()
        else if (onPlayNext) onPlayNext()
        return
      }
      clampBack()
      const seg = played.find((p) => p.start === start)
      if (!seg) return
      const effectiveEnd =
        seg.end === Infinity ? contentDurationRef.current ?? Infinity : seg.end
      if (t >= effectiveEnd - 0.1) {
        const nextStart = playedStartFor(effectiveEnd)
        if (nextStart == null) {
          // BUG-1041：同上的末端分支（最后一个可播区间到达末端）。
          v.pause()
          if (loopMode) onContentEndRef.current()
          else if (onPlayNext) onPlayNext()
        } else {
          const target = mediaTimeOf(nextStart)
          if (seekReachable(v, target)) {
            if (segWrites >= SEEK_WRITE_BUDGET) return
            segWrites += 1
            v.currentTime = target
          }
        }
      }
    }
    v.addEventListener('timeupdate', onTime)
    // 仅用于「转码追上后补落一次」：`progress` 是 seekable 变化的正确信号，
    // `durationchange` 的语义是「时长变了」，不是「可 seek 范围变了」（BUG-592 第 3 条）。
    v.addEventListener('progress', clampBack)
    return () => {
      v.removeEventListener('timeupdate', onTime)
      v.removeEventListener('progress', clampBack)
    }
    // BUG-1041：loopMode 参与末端分支裁决（开=走 onVideoEnded 循环，关=原 onPlayNext）。
  }, [played, playedStartFor, onPlayNext, loopMode])

  /** BUG-657A：元数据就绪后若首个可播区间不是 0，直接落到起点（不播片头）。 */
  useEffect(() => {
    if (firstPlay <= 0) return
    const v = videoRef.current
    if (!v) return
    // BUG-656：换算到**媒体时间**（锚定流 0:00 = 内容 firstPlay，差值即 0）
    const seekToStart = () => {
      const target = Math.max(
        0,
        (firstPlay - contentOffsetRef.current) / (activeContentSpeedRef.current || 1),
      )
      if (Math.abs(v.currentTime - target) > 0.25) v.currentTime = target
    }
    if (v.readyState >= 1) seekToStart()
    v.addEventListener('loadedmetadata', seekToStart)
    return () => v.removeEventListener('loadedmetadata', seekToStart)
  }, [firstPlay, activeSrc])

  /**
   * BUG-491：跨段/同段拖动的落点（源内容秒）。变化即生效 —— 挂载后等元数据就绪即落。
   *
   * 与 BUG-657A 的 `seekToStart` 不冲突：落点恒在段内（`≥ firstPlay`），两者最多相差
   * 0.25s 容差内的两次写 `currentTime`，后写者赢且方向一致。
   * BUG-786（阶段 2 落地，推翻阶段 1 的「已知限制」）：live 转码流上落点超出已转码
   * 覆盖范围时，**零重建换源**——撕掉旧 `t` 锚点、从落点深位起转（引擎 `?t=`
   * live-only 能力，BUG-226）。旧行为是落点被钳回 seekable 末端 = 卡在段头，
   * 等转码覆盖才跳正确位置；现在点击即直跳落点（用户 2026-11-04 裁定语义）。
   * 向后拖同理：live 锚点流回不去（seekable 只有前进），也走深位起转。
   */
  const deepStartSigRef = useRef('')
  useEffect(() => {
    const v = videoRef.current
    if (!v || startAtSec == null) return
    let cancelled = false
    let writes = 0
    const targetMediaTime = () =>
      Math.max(0, (startAtSec - contentOffsetRef.current) / (activeContentSpeedRef.current || 1))
    /** BUG-786：落点不可达 ⇒ 换成带 `t=落点` 的锚点 URL（同一变体，不重建转码任务）。 */
    const deepStart = () => {
      // BUG-1044 A：深位 `?t=` 锚点会要求服务端另起一路 live ffmpeg，播放期禁止。
      // 落点不可达时停在当前可达位置。
      // BUG-1049：此处曾经自动调用 `onNeedPlayableCopy` 直接入队转码，是用户看到
      // 「已加入转换队列」的根因之一；生成副本只能由显式按钮触发。
      if (PLAYBACK_ZERO_FFMPEG) return
      if (!activeSrc.includes('/stream')) return
      const sig = `${Math.floor(startAtSec)}@${activeSrc}`
      if (deepStartSigRef.current === sig) return
      deepStartSigRef.current = sig
      const landed = Math.max(0, Math.floor(startAtSec))
      contentOffsetRef.current = landed
      streamSeekableRef.current = false
      pendingRateSwitchRef.current = {
        contentTime: startAtSec,
        wasPlaying: !v.paused || Boolean(autoPlay),
        offset: landed,
      }
      setActiveSrc(withStartParam(activeSrc, landed))
    }
    /**
     * BUG-592（本处是自激的第二半）：原实现在 `loadedmetadata` **与 `durationchange`**
     * 上都无条件写 `currentTime = 目标`。live 流的 `durationchange` 会随转码持续触发，
     * 而目标尚未转码时每次写入都被钳回末端 ⇒ 「写→钳回→再写」的无限循环。
     * 现在：① 先判 `seekReachable`，不可达就不写；② 触发源换成 `progress`
     * （seekable 真的变长了）与 `seeked`；③ 同一目标最多写 `SEEK_WRITE_BUDGET` 次。
     */
    const apply = () => {
      if (cancelled || v.readyState < 1) return
      const target = targetMediaTime()
      if (Math.abs(v.currentTime - target) <= 0.25) return
      if (!seekReachable(v, target)) {
        deepStart()
        return
      }
      if (writes >= SEEK_WRITE_BUDGET) return
      writes += 1
      v.currentTime = target
    }
    apply()
    v.addEventListener('loadedmetadata', apply)
    v.addEventListener('progress', apply)
    v.addEventListener('seeked', apply)
    // BUG-786（缺口补齐）：冷流被转码队列排队时 readyState 恒 0，元数据事件
    // 永远不来，上面的 listeners 一次都不会跑 —— 落点只好卡在段头干等（正是
    // 用户报的症状）。元数据迟迟不至 ⇒ 视为冷流排队，直接深位起转；src 换掉
    // 会中止排队中的旧请求（引擎侧 `client gone while queued, skip spawn`），
    // 反而把槽位让给带锚点的那一条。热流元数据 <2.5s 必到，走不到这里。
    const coldSwapTimer = setTimeout(() => {
      if (!cancelled && v.readyState < 1) deepStart()
    }, 2500)
    return () => {
      cancelled = true
      clearTimeout(coldSwapTimer)
      v.removeEventListener('loadedmetadata', apply)
      v.removeEventListener('progress', apply)
      v.removeEventListener('seeked', apply)
    }
  }, [startAtSec, activeSrc])

  /** 视频轨解不出来 / 解码吃力 —— 两类 onError 抓不到的静默失败（BUG-034）。
   *  换源或改倍速都重设基线：倍速变化会改变所需解码吞吐，旧账不能算到新状态上（BUG-053）。
   *  BUG-951：`onlineStream` 让零帧预算从远程首字节起算；`unsupportedReason` 把
   *  「浏览器明确报错」与「我们等不及了」分开，停载与文案据此分流。 */
  const decodeHealth = useDecodeHealth(videoRef, `${activeSrc}|${playbackRate}`, { onlineStream })
  const decode = decodeHealth.state
  /** `data-reason` 与文案共用同一个判据，避免遮罩说一套、属性说一套。 */
  const decodeReason = haltReason ?? (fellBack
    ? 'both'
    : onlineStream && decodeHealth.unsupportedReason === 'budget-exhausted'
      ? 'online-stalled'
      : 'codec')

  /**
   * BUG-1075：把「没有可播放副本」导到 halted 遮罩（带生成副本出口），
   * 而不是无出口的 fatal，也不是把已知不可直投的 /raw 再试一次。
   * 元素必须真的卸载：仅 setState 时浏览器仍持有失败源，会继续触发 error 风暴。
   */
  const haltMissingPlayableCopy = useCallback((reason: 'stream-unavailable' | 'copy-required') => {
    const v = videoRef.current
    if (v) {
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
    trace('video.halt', { item: src, active: activeSrc, reason })
    setIsPlaying(false)
    setIsBuffering(false)
    setFatal(false)
    setHalted(true)
    setHaltReason(reason)
  }, [activeSrc, src])

  /**
   * BUG-1075：probe 明确说没有副本 ⇒ 一次媒体请求都不发，直接停载给出口。
   * `copyPending` 期间两个槽都保持空源，等 probe 结论再决定起播或停载。
   */
  useEffect(() => {
    if (copyUnavailable) haltMissingPlayableCopy('stream-unavailable')
  }, [copyUnavailable, haltMissingPlayableCopy])

  /**
   * BUG-1075：本地 `/stream` 在 410 时偶尔只表现为 `readyState=0`，没有 error。
   * 对已判不可直投的条目做有界兜底：12s 仍无首帧即停载并露出副本出口。
   */
  useEffect(() => {
    if (!hasVideoTrack || noContent || nativePlayable !== false || onlineStream) return
    if (!activeSrc.includes('/stream')) return
    const timer = window.setTimeout(() => {
      const v = videoRef.current
      if (v && v.videoWidth > 0) return
      haltMissingPlayableCopy('stream-unavailable')
    }, STREAM_COPY_FRAME_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [activeSrc, hasVideoTrack, noContent, nativePlayable, onlineStream, haltMissingPlayableCopy])

  // Keep the selected playback rate, but let the server transcode every non-1x rate to
  // a 30fps stream. Preserve source-content position/play state across the URL switch.
  //
  // BUG-226：换档前先探针该变体的代理是否就绪。就绪 → 直接换 src（完整代理，
  // Range 可拖，位置恢复走 currentTime）；冷缓存 → 带 `t=<当前内容秒>` 从当前
  // 位置起转的 live-only 流，免去「转码从 0:00 追上来」的分钟级等待。
  useEffect(() => {
    const compat = compatSrcRef.current
    const original = originalSrcRef.current
    if (!compat || !hasVideoTrackRef.current) return
    // BUG-850：降级换源由 `setActiveSrc` 触发本 effect 重跑；此时若再按
    // 「stream-first」算出 targetSrc，会把刚成功的原文件又换掉（回落弹跳）。
    if (fallbackSrcRef.current != null && activeSrc === fallbackSrcRef.current) return
    if (decode === 'unsupported' && !compatTriedRef.current) return
    if (baseCompatRef.current && playbackRate === 1 && activeSrc === original) {
      baseCompatRef.current = false
    }
    // 2026-10-09 stream-first 翻转（用户裁定）：播放一律在转码流上，倍速换档 =
    // 在 FRC 变体之间切换（streamUrlAtRate），1x = 基础转码流。原生源（/raw）
    // 只在没有 compatSrc 时兜底出现（此时 onCompat=false，倍速走 playbackRate）。
    // 历史（BUG-229）：非 1x 无条件切 FRC 曾引发 fMP4 乱序 range 风暴（69 req/s、
    // 预读 66% 全片）——该问题现由磁盘预算 LRU（ORIG_TG_PROXY_MAX_BYTES）兜底，
    // 且 stream-first 后换档发生在同容器变体之间，不再有 raw↔stream 往返。
    const onCompat = usingCompat || baseCompatRef.current || activeSrc.includes('/stream')
    // BUG-866：静态代理（`nativeRate`）不派生 FRC 变体 —— 时间轴已经是源内容秒，
    // 倍速由 `<video>` 原生承担；请求 `?speed=N` 等于另起一路 ffmpeg 滤镜编码。
    // BUG-1044 A：播放期不派生 `?speed=N` FRC 变体，倍速一律由原生 playbackRate 承担。
    const rateSrc = PLAYBACK_ZERO_FFMPEG || playbackRate === 1 || !onCompat || nativeRate
      ? null
      : streamUrlAtRate(compat, playbackRate)
    const targetSrc = rateSrc ?? (baseCompatRef.current ? compat : original)
    const targetContentSpeed = rateSrc ? playbackRate : 1
    // 锚点 URL（...&t=N）属于同一目标变体：提前返回时不得动 offset/seekable。
    if (sameStreamTarget(targetSrc, activeSrc)) {
      activeContentSpeedRef.current = targetContentSpeed
      setUsingCompat(Boolean(baseCompatRef.current && targetSrc === compat))
      return
    }

    const v = videoRef.current
    const contentTime = v ? v.currentTime * activeContentSpeedRef.current + contentOffsetRef.current : 0
    const wasPlaying = v ? (!v.paused || (Boolean(autoPlay) && v.readyState === 0)) : Boolean(autoPlay)
    let cancelled = false

    const commit = (offset: number, seekable: boolean) => {
      if (cancelled) return
      contentOffsetRef.current = offset
      streamSeekableRef.current = seekable
      pendingRateSwitchRef.current = { contentTime, wasPlaying, offset }
      activeContentSpeedRef.current = targetContentSpeed
      if (rateSrc) compatTriedRef.current = true
      setActiveSrc(offset > 0 ? withStartParam(targetSrc, offset) : targetSrc)
      setUsingCompat(Boolean(!rateSrc && baseCompatRef.current && targetSrc === compat))
    }

    if (!targetSrc.includes('/stream')) {
      // 原生源（/raw 等）：浏览器自己管 seek 与时间轴。
      commit(0, true)
      return
    }
    void (async () => {
      const probe = await probeStream(targetSrc)
      // 真源 `duration`（挂载即确立）优先：探针只补真源缺失时的兜底，绝不回写覆盖。
      if (probe?.duration != null && contentDurationRef.current == null) {
        contentDurationRef.current = probe.duration
      }
      if (probe?.ready) {
        // 代理已在盘上：完整文件，任意位置 Range 可拖。
        commit(0, true)
        return
      }
      // 冷缓存：位置 ≥ 阈值时从当前内容位置起转（锚点取整到秒）；片头附近
      // 保持 from-0 起转以累积正式代理缓存（见 ANCHOR_MIN_CONTENT_SEC 注释）。
      // BUG-657A：设了跳过区间且首个可播起点 > 0 时，从**首个可播区间起点**起转
      // （`?t=firstPlay`）—— 否则冷流只能从 0:00 产出，首个可播落点在转码追上之前
      // 不可达，播放器只能先播片头再等钳制，正是「点了播放还在开头」的成因。
      const segAnchor = firstPlay > 0 ? firstPlay : 0
      const anchorBase = Math.max(contentTime, segAnchor)
      const offset = anchorBase >= ANCHOR_MIN_CONTENT_SEC ? Math.floor(anchorBase) : 0
      commit(offset, false)
    })()
    return () => {
      cancelled = true
    }
  }, [activeSrc, autoPlay, decode, playbackRate, usingCompat, firstPlay, nativeRate])

  /**
   * BUG-658：挂载期冷/热裁决 —— 换集 = 重挂载（`key=media-<id>`），挂载时
   * `activeSrc` 已是目标变体 ⇒ 上面换档 effect 的 `sameStreamTarget` 早退让
   * 探针/锚定分支**结构性不可达**，BUG-656 的「冷集从窗口起点起转」在换集
   * 路径上从未生效（656 的 A4 证据是热夹具假阳性，wire 实证无 `?t=` 请求）。
   * 这里在挂载（及 `firstPlay` 晚到补裁）时独立裁决一次：
   * 热代理 → 补 seekable 语义（同 `commit(0,true)`）；冷缓存 + 跳过窗口 →
   * 锚定重锚。幂等护栏避免与换档 effect / 倍速换档互相打架。
   */
  useEffect(() => {
    const compat = compatSrcRef.current
    if (!compat || !hasVideoTrackRef.current) return
    const targetSrc = activeSrcAtMountRef.current
    if (!targetSrc.includes('/stream')) return
    // 幂等：已裁决（热代理已补 seekable / 已锚定）不再重复
    if (streamSeekableRef.current || contentOffsetRef.current > 0) return
    let cancelled = false
    void (async () => {
      const probe = await probeStream(targetSrc)
      if (cancelled) return
      if (probe?.duration != null && contentDurationRef.current == null) {
        contentDurationRef.current = probe.duration
      }
      if (probe?.ready) {
        // 热代理：完整文件任意位置 Range 可拖（与换档 commit(0,true) 同语义；
        // 不动 pendingRateSwitchRef —— 起播意图由 tryAutoplay 负责）
        contentOffsetRef.current = 0
        streamSeekableRef.current = true
        return
      }
      // 冷缓存：设了跳过区间且首个可播起点 ≥ 锚定阈值 → 从首个可播起点起转（BUG-657A 意图）
      // BUG-1044 A：冷缓存 + 跳过窗口的深位锚点会另起 live ffmpeg，播放期禁止；
      // 只能停在已有产物可达的位置。
      // BUG-1049：此处不再自动入队；副本只由显式按钮生成。
      if (PLAYBACK_ZERO_FFMPEG) return
      const segAnchor = firstPlay > 0 ? firstPlay : 0
      const offset = segAnchor >= ANCHOR_MIN_CONTENT_SEC ? Math.floor(segAnchor) : 0
      if (offset <= 0) return
      contentOffsetRef.current = offset
      streamSeekableRef.current = false
      pendingRateSwitchRef.current = {
        contentTime: offset,
        wasPlaying: Boolean(autoPlay),
        offset,
      }
      setActiveSrc(withStartParam(targetSrc, offset))
    })()
    return () => {
      cancelled = true
    }
    // 挂载一次；`firstPlay`（聚焦分集的跳过区间）晚到时补裁一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstPlay])

  /**
   * 视频轨判定「解不出来」→ **先试兼容流，退无可退才停载**（BUG-208 接棒 BUG-207）。
   *
   * BUG-207 基线（媒体库重量级条目 472/357 的 0 帧 + 请求风暴 97–137 次/20s）仍由
   * 本地文件的停载兜底终止。音频条目无视频轨属正常（`hasVideoTrack=false`），绝不触发。
   *
   * ★ BUG-951：在线流零帧预算耗尽（`budget-exhausted`）**不停载**。
   * 这是**在线流的计时口径**：`/api/tg/file/...` 边拉边投 + 限速，首字节与 moov
   * 建轴都可能晚到，所以「TG 没有 compatSrc」不是缺陷（2026-11-18 BUG-1047 A 勘误：
   * 此处说的是首帧计时，不是说本机可解 HEVC —— 编码可解性另由后端 `directPlayable`
   * 判定，BUG-978 实测本机 HEVC `videoWidth=0`）。旧实现把「等远程字节」算成「解不了 HEVC」，
   * 随即 `removeAttribute('src') + load()` 停载并弹出点名 HEVC 的文案。
   * 现在保留 src 继续等，只给一条非阻断的中性提示；首帧出现后 `useDecodeHealth`
   * 自动回到 `ok`。真 `MEDIA_ERR_SRC_NOT_SUPPORTED`（`media-error`）仍照常停载。
   */
  useEffect(() => {
    if (decode !== 'unsupported' || !hasVideoTrack) return
    const v = videoRef.current
    if (!v) return
    if (onlineStream && decodeHealth.unsupportedReason === 'budget-exhausted') {
      // 计时结论不是编码结论：不 pause / 不卸载 src / 不弹阻断遮罩。
      return
    }
    // BUG-1044 A：解不动不再自动切 compatSrc 起新 ffmpeg；静态代理/已落盘 `.part`
    // 只能在调用方选源阶段命中，运行期判死后只停载 + 露出显式生成副本按钮。
    // BUG-1049：停载分支不得自动入队；只有 halt 遮罩上的按钮被用户点击才生成副本。
    v.pause()
    v.removeAttribute('src')
    v.load()
    setIsPlaying(false)
    setIsBuffering(false)
    setHalted(true)
  }, [decode, decodeHealth.unsupportedReason, onlineStream, hasVideoTrack, compatSrc, src])

  const effectiveVolume = isMuted ? 0 : volume

  // ---------- 偏好即时生效（含首次挂载与降级重载） ----------
  const applyPrefs = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    v.volume = volume
    v.muted = isMuted
    // BUG-1044 A：播放期不派生 FRC 变体，也不再因为 `/stream` 时间轴不可靠把倍速钳 1；
    // 倍速统一交给 <video> 原生 playbackRate。要更高质量/更稳的倍速，由用户手动生成副本。
    v.playbackRate = hasVideoTrack ? playbackRate : 1
  }, [volume, isMuted, playbackRate, hasVideoTrack])

  useEffect(() => {
    applyPrefs()
    /* BUG-1278：换槽时把音量/静音/倍速补到**新活动元素**上。空闲槽被
       `attachIdleVideo` 强制静音过，不补就会「切换后没声音直到下一次事件」。 */
    /* BUG-1278 NG 复报：PiP 会话绑定的是 **DOM 元素**而不是逻辑剧集。A/B 换槽后
       PiP 仍挂在旧槽上（旧槽随即被 pause+muted），于是「页面在播新集、小窗/音频
       还指向旧集」。换槽时若 PiP 不在新活动元素上，必须退出，让音频跟着活动槽走。 */
    if (
      typeof document !== 'undefined' &&
      document.pictureInPictureElement &&
      document.pictureInPictureElement !== videoRef.current
    ) {
      void document.exitPictureInPicture?.().catch(() => {})
    }
  }, [applyPrefs, activeSlot])

  // ---------- 控件可见性：只由指针进出决定（BUG-490） ----------
  /**
   * 叫出控件。**不再排自动隐藏计时器** ——
   * 用户 2026-10-28 裁定「播放功能应该移入出现，移除消失」，可见性由
   * `onMouseEnter` / `onMouseLeave` 两个事件唯一决定。3 秒计时器是「鼠标还在画面里
   * 控件却自己消失」的来源，与「移入出现」相矛盾。
   * `pokeControls` 保留为「用户做了某个动作 ⇒ 确保控件在场」的入口（播放/暂停、
   * 点进度条、开关菜单都会调它），它只置 true，不参与隐藏判定。
   */
  const pokeControls = useCallback(() => setShowControls(true), [])

  useEffect(() => {
    pokeControls()
  }, [pokeControls])

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  useEffect(() => {
    return () => {
      if (centerTimer.current) window.clearTimeout(centerTimer.current)
    }
  }, [])

  /**
   * BUG-722（用户 2026-11-03）：**卸载时必须主动结束画中画**。
   *
   * 现象（用户原话）：「播放窗口的小窗播放，切出去后正常浏览其他功能。再点击，
   * 无法切回来了。播放其他视频后台视频仍然播放（同时有 2 个视频播放，一个前台一个后台）。」
   *
   * 根因：PiP 会话的生命周期绑在 `<video>` 元素上，而 `MainLayout` 是
   * `{viewer && <MediaViewer/>}` —— 关闭播放页 = 卸载整个播放器 = 元素从文档移除。
   * **WebView2 在元素被移除后不会立刻结束 PiP 会话**（浏览器内部仍持有该元素继续
   * 解码），于是留下一个既无法「返回标签页」（元素已不在文档里，无处可放）、
   * 又还在出声的孤儿窗口；用户再播另一个视频 ⇒ 两个音轨同时响。
   *
   * 处置顺序（缺一不可）：
   *   ① 是本元素在 PiP ⇒ `exitPictureInPicture()`，让浏览器释放引用、关掉小窗；
   *   ② `pause()` + 去掉 `src` + `load()` ⇒ 停解码、释放音频设备。
   * 只做 ② 不做 ① 小窗会残留；只做 ① 不做 ② 元素仍持有解码器直到 GC。
   */
  useEffect(() => {
    const v = videoRef.current
    return () => {
      if (!v) return
      /*
       * ★ BUG-783（2026-11-04）：**元素还挂在文档里就不要释放**。
       *
       * React StrictMode（dev / 本工程所有 vite 页面）会把 effect 跑成
       * 「挂载 → 清理 → 再挂载」。清理里的 `removeAttribute('src') + load()` 是在
       * **真释放解码器**，但此刻元素并没有卸载 —— 于是 src 被真的摘掉；第二次挂载
       * 时 React 认为 `src` 这个受控属性的值没变，**不会重新写回**
       * ⇒ `<video>` 永久无源（实测 `readyState=0 / networkState=0`，currentSrc 只剩历史值），
       * 画面停在首帧、时间停在 0:00、播放键点了也没反应 —— 用户报的「已缓存却一直卡、
       * 播放卡顿异常」正是这个状态（同一条流手动赋值后 5 秒内推进到 4.9s，证明流没坏）。
       *
       * 判据用 `isConnected`：真卸载时（passive effect cleanup 在 DOM 移除之后跑）
       * 元素已不在文档里，释放照做；StrictMode 的假卸载时元素仍在文档里，直接跳过。
       *
       * PiP 同理：假卸载时不该去退出用户正在用的画中画。
       */
      // BUG-1128（P4/P5 可回溯）：真卸载才释放；isConnected=true 的 StrictMode
      // 假卸载跳过。记一条事件，下次「后台残留播放」能直接从日志判出是
      // 「没走到清理」还是「判定为假卸载而跳过」。
      trace('video.unmount-cleanup', {
        item: src,
        isConnected: v.isConnected,
        released: !v.isConnected,
        wasPlaying: !v.paused && !v.ended,
        inPiP: document.pictureInPictureElement === v,
      })
      if (v.isConnected) return
      if (document.pictureInPictureElement === v) {
        void document.exitPictureInPicture().catch(() => {})
      }
      try {
        v.pause()
        v.removeAttribute('src')
        v.load()
      } catch {
        // 元素已被销毁时 load() 可能抛；卸载路径上不打扰用户
      }
    }
  }, [])

  /**
   * BUG-722：画中画的**真实状态**只认浏览器事件。
   *
   * 旧实现没有任何状态：按钮永远是同一副样子，用户无法知道此刻是不是在小窗里；
   * 更重要的是 —— 在小窗里点「返回标签页」时（`leavepictureinpicture`），
   * 组件毫无感知，界面与事实脱节。现在进/出都同步到 `isPiP`。
   */
  const [isPiP, setIsPiP] = useState(false)
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const onEnter = () => setIsPiP(true)
    const onLeave = () => {
      setIsPiP(false)
      /*
       * BUG-722：用户在小窗里点「返回标签页」时，把主窗口提回前台。
       *
       * 用户报的「再点击，无法切回来了」有两种成因，这一条覆盖第二种：
       * 他把 app 窗口最小化后去用别的程序，小窗一直在播；点小窗的「返回」，
       * 浏览器把焦点还给一个**最小化**的窗口 —— 屏幕上什么都没变，读作「切不回来」。
       * `unminimize()` 对未最小化的窗口是 no-op，故无需先判 `isMinimized()`。
       *
       * 动态 import + 全 catch：非 Tauri 环境（纯浏览器调试）下静默跳过。
       */
      void import('@tauri-apps/api/window')
        .then(async ({ getCurrentWindow }) => {
          const win = getCurrentWindow()
          await win.unminimize().catch(() => {})
          await win.setFocus().catch(() => {})
        })
        .catch(() => {})
    }
    v.addEventListener('enterpictureinpicture', onEnter)
    v.addEventListener('leavepictureinpicture', onLeave)
    return () => {
      v.removeEventListener('enterpictureinpicture', onEnter)
      v.removeEventListener('leavepictureinpicture', onLeave)
    }
  }, [])

  /**
   * ★ BUG-731（用户 2026-11-03 第 3 批第 1 条）：「小窗进度条不对.」
   *
   * 实测截图：APP 条 `1:20 / 5:25`，PiP 原生条 `0:40 / 0:42`。两根条**同时可见**，
   * 量的却不是同一条轴：
   *   · APP 条读 `timeline`（合并连播全局虚拟轴，分母 = 整剧各集可播长度之和）；
   *   · PiP 原生条由 WebView2 自己渲染，只认 `<video>` 的 `currentTime / duration`
   *     —— 当前这一条文件自己的轴，APP 改不了它的分母。
   * 两条都对，但并排出现必然被读作「有一根是错的」。
   *
   * 处置：**两根条同时可见时必须是同一分母，以小窗那根为准。**
   * PiP 期间绘制层改用文件轴（`uiTimeline = null`），`timeline` 只留给
   * seek / 连播语义（`skip()` / `onTimelineSeek` 仍读它）。整剧位置不丢 ——
   * 时间文案后面跟一段次要色的「全剧 g / total」。
   */
  const uiTimeline = isPiP ? null : timeline

  /**
   * BUG-733：把 `<video>` 的盒子钉在「画面比例 × 尽量填满」上。
   *
   * 只在**容器尺寸变化**、**换源**或**元数据到达**时重算
   * （`ResizeObserver` + `activeSrc` + `videoAspect`），不参与播放推进
   * —— BUG-216「播放中不重渲染」的约束不破。
   *
   * ★ BUG-1396：旧实现只依赖 `videoAspect`，而它靠 `onLoadedMetadata` 更新。
   * A/B 双槽预载时，下一集（如横屏）在仍为 idle 槽阶段已 `preload=auto`
   * 加载完 metadata；切 active 后 `loadedmetadata` 不再触发 ⇒ `videoAspect`
   * 停留在上一集（竖屏）值 ⇒ `videoBox` 沿用竖屏窄盒 ⇒ 横屏被缩小化。
   * 修法：盒子比例与 `videoAspect` 同源——`compute` 每次从**当前活动**
   * `<video>` 元素直读 `videoWidth/videoHeight`，同步写回 `videoAspect`，
   * 并让 effect 依赖 `activeSrc` 保证换源那一帧就重算（覆盖热接管路径）。
   */
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const compute = () => {
      const v = videoRef.current
      const cw = el.clientWidth
      const ch = el.clientHeight
      const vw = v?.videoWidth ?? 0
      const vh = v?.videoHeight ?? 0
      if (!cw || !ch || !vw || !vh) {
        setVideoBox(null)
        return
      }
      // BUG-1396：比例与盒子同源，避免预载槽换片后 aspect 陈旧。
      setVideoAspect(vw / vh)
      const s = Math.min(cw / vw, ch / vh)
      setVideoBox({ w: Math.floor(vw * s), h: Math.floor(vh * s) })
    }
    compute()
    const ro = new ResizeObserver(compute)
    ro.observe(el)
    return () => ro.disconnect()
  }, [activeSrc, videoAspect])

  // ---------- 基础操作 ----------
  const flashCenter = useCallback((icon: 'play' | 'pause') => {
    setCenterIcon(icon)
    setShowCenter(true)
    if (centerTimer.current) window.clearTimeout(centerTimer.current)
    centerTimer.current = window.setTimeout(() => setShowCenter(false), CENTER_MS)
  }, [])

  const togglePlay = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      if (pendingRateSwitchRef.current) pendingRateSwitchRef.current.wasPlaying = true
      void v.play().catch(() => {})
    } else {
      if (pendingRateSwitchRef.current) pendingRateSwitchRef.current.wasPlaying = false
      v.pause()
    }
    pokeControls()
  }, [pokeControls])

  /**
   * live 流上的进度条拖拽（BUG-226）：目标超出已转码覆盖范围时换 src 重锚
   * （服务端 `-ss t` 从目标位置起转）；覆盖范围内与完整代理 / 原生源都交给
   * 浏览器本地 seek。返回 true 表示已由重锚处理。
   *
   * 位置约束：必须声明在 `skip` 之前（skip 对超出覆盖范围的跳转复用本重锚
   * 通道，TS 禁止块级变量先使用后声明）。
   */
  const contentSeek = useCallback(
    (contentSec: number): boolean => {
      const v = videoRef.current
      if (!v) return false
      // BUG-1044 A：part 末尾续播的 `?t=` 重锚会另起 ffmpeg，播放期禁止。
      // BUG-1049：不可达落点不再自动入队转码，返回 false 让滑块回到可达位置。
      if (PLAYBACK_ZERO_FFMPEG) return false
      if (!activeSrc.includes('/stream')) return false
      if (streamSeekableRef.current) return false
      let bEnd = 0
      try {
        if (v.buffered.length > 0) bEnd = v.buffered.end(v.buffered.length - 1)
      } catch {
        // buffered 在 detached 元素上会抛；按未覆盖处理
      }
      const speed = activeContentSpeedRef.current || 1
      const offset = contentOffsetRef.current
      const mediaTarget = (contentSec - offset) / speed
      if (mediaTarget >= 0 && mediaTarget <= bEnd + 0.5) return false
      // 重锚：新流 0:00 = 目标内容位置
      const base = compatSrcRef.current
      if (!base) return false
      const rate = playbackRate === 1 ? null : playbackRate
      const url = rate == null ? base : streamUrlAtRate(base, rate)
      const contentDur = contentDurationRef.current
      const maxOffset = contentDur != null && contentDur > 0 ? Math.max(0, contentDur - 0.5) : contentSec
      const anchor = Math.min(Math.max(0, Math.floor(contentSec)), Math.floor(maxOffset))
      const wasPlaying = !v.paused
      pendingRateSwitchRef.current = { contentTime: contentSec, wasPlaying, offset: anchor }
      contentOffsetRef.current = anchor
      streamSeekableRef.current = false
      activeContentSpeedRef.current = rate ?? 1
      setActiveSrc(anchor > 0 ? withStartParam(url, anchor) : url)
      return true
    },
    [activeSrc, playbackRate],
  )

  /**
   * BUG-980：**边转边看的末尾续播**。
   *
   * 背景：`useStreamReadiness` 不再等整集烤完（那会把 1.5 秒能看的事锁到 86 秒后），
   * 有字节就挂 `<video>` 直接拉 `/stream`。烤制进行中服务端返回
   * `x-orig-stream: part` —— 一个 `accept-ranges` + `content-length` 的 mp4，
   * 但**只覆盖已转完的那一段**（实测 item 2212：`duration=147` 而片长 187）。
   *
   * 播到那一段末尾时，part 流不会自己长（浏览器已按旧的 content-length 建好缓冲），
   * live/part 流也不触发 `ended` ⇒ 没有这个 effect 就是「看到一半黑掉」。
   *
   * 做法：接近已缓冲末尾、且内容明显还没播完时，用 `contentSeek` 按当前时间重建
   * 锚点流（`?t=<sec>`）接着播。`contentSeek` 自带「目标仍在 buffer 内就返回 false」
   * 的判断，所以这里只在真的到头时才走重锚；`RELOAD_GUARD_MS` 防抖，避免重锚瞬间
   * 新流 buffered 还没建立时被再次触发。
   */
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    /** 重锚防抖：一次重锚后给新流 8s 建缓冲，期间不再判。 */
    const RELOAD_GUARD_MS = 8000
    /** 距内容终点还有这么多秒以上，才值得重锚（否则就是正常播完）。 */
    const TAIL_SLACK_SEC = 3
    /** 离已缓冲末尾这么近就提前重锚，避免真的卡在最后一帧。 */
    const NEAR_END_SEC = 1.5
    let lastReloadAt = 0
    const maybeContinue = () => {
      if (streamSeekableRef.current) return // 完整静态代理 / 原生源：浏览器自己会续
      if (!activeSrc.includes('/stream')) return
      const contentDur = contentDurationRef.current
      if (!contentDur || contentDur <= 0) return
      let bEnd = 0
      try {
        if (v.buffered.length > 0) bEnd = v.buffered.end(v.buffered.length - 1)
      } catch {
        return // detached 元素，下一拍再说
      }
      if (bEnd <= 0) return
      // 已转码段已覆盖到片尾 ⇒ 不需要续播
      if (contentDur - bEnd <= TAIL_SLACK_SEC) return
      if (v.currentTime < bEnd - NEAR_END_SEC) return
      const now = Date.now()
      if (now - lastReloadAt < RELOAD_GUARD_MS) return
      lastReloadAt = now
      contentSeek(contentOffsetRef.current + bEnd + 0.3)
    }
    v.addEventListener('timeupdate', maybeContinue)
    v.addEventListener('progress', maybeContinue)
    return () => {
      v.removeEventListener('timeupdate', maybeContinue)
      v.removeEventListener('progress', maybeContinue)
    }
  }, [activeSrc, contentSeek])

  /**
   * BUG-491：时间轴拖动的分流裁决（进度条上抛的是**全局秒**）。
   *
   * 段内（含 ±0.25s 边界容差）→ 走既有 `contentSeek`（BUG-226：live 流超出已转码
   * 覆盖范围会重锚，完整代理 / 原生源本地 seek），**不**上抛 —— 行为与单段完全一致；
   * 段外 → 上抛给父组件定位目标段（换集 + `startAtSec` 段内落点）。
   *
   * 位置约束：必须在 `contentSeek` 之后声明（复用同一重锚通道）。
   */
  const handleTimelineSeek = useCallback(
    (globalSec: number) => {
      if (!timeline || timeline.total <= 0) return
      const s = globalSec - timeline.offset // 本集可播轴上的位置（跳过区间已被压缩）
      if (s >= -0.25 && s <= timeline.segmentLen + 0.25) {
        // 落在本集可播轴内：映射回内容绝对秒后 seek（复用 BUG-226 重锚通道）。
        // 多段跳过下可播轴 ≠ 内容轴（缺口被压缩），必须经 playedAxisToContent 换算。
        const axis = Math.max(0, Math.min(s, timeline.segmentLen))
        const contentTarget = playedAxisToContent(played, axis)
        if (!contentSeek(contentTarget)) {
          const v = videoRef.current
          if (v) {
            const speed = activeContentSpeedRef.current || 1
            v.currentTime = Math.max(0, (contentTarget - contentOffsetRef.current) / speed)
          }
        }
        return
      }
      onTimelineSeek?.(globalSec)
    },
    [timeline, played, contentSeek, onTimelineSeek],
  )

  const skip = useCallback(
    (sec: number) => {
      const v = videoRef.current
      if (!v) return
      const speed = activeContentSpeedRef.current || 1
      const offset = contentOffsetRef.current
      // BUG-226：live 流上跳转落点超出已转码覆盖范围时，本地 seek 会被
      // Chromium 钳回 seekable（= buffered）末端，实测 contentTime 纹丝不动。
      // 跳转与拖拽同为显式意图 → 走同一条重锚通道（contentSeek 对完整代理 /
      // 覆盖范围内返回 false，自然落到下面的本地 seek）。
      if (contentSeek(offset + v.currentTime * speed + sec)) return
      const mediaDelta = sec / speed
      // 上限：已知源内容时长 → 换算成媒体时间；live 流元素 duration 可能是
      // NaN（fMP4 empty moov）或只覆盖锚点之后的剩余段，都不许把位置钳回 0
      // （BUG-225 实测：±10s 在 live 流上把 currentTime 归零）。
      const contentDur = contentDurationRef.current
      const mediaMax =
        contentDur != null && contentDur > 0
          ? (contentDur - offset) / speed
          : Number.isFinite(v.duration) && v.duration > 0
            ? v.duration
            : Number.POSITIVE_INFINITY
      const next = Math.max(0, Math.min(mediaMax, v.currentTime + mediaDelta))
      // 写 `currentTime` 会触发 `seeked` / `timeupdate`，叶子组件（BUG-216）据此即时刷新条面与时间文案
      v.currentTime = next
      pokeControls()
    },
    [pokeControls, contentSeek],
  )

  const toggleMute = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    const next = !v.muted
    v.muted = next
    setIsMuted(next)
    if (!next && v.volume === 0) {
      v.volume = 1
      setVolume(1)
    }
  }, [setIsMuted, setVolume])

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current
    if (!el) return
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await el.requestFullscreen()
    } catch {
      // WebView 未授权全屏等场景：静默忽略，不影响播放
    }
  }, [])

  const togglePiP = useCallback(async () => {
    const v = videoRef.current
    if (!v) return
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await v.requestPictureInPicture()
    } catch {
      // 画中画不可用（未授权/元素不满足条件）：静默忽略
    }
  }, [])

  const changeVolume = useCallback(
    (val: number) => {
      const v = videoRef.current
      const clamped = Math.max(0, Math.min(1, val))
      if (v) {
        v.volume = clamped
        v.muted = clamped === 0
      }
      setVolume(clamped)
    },
    [setVolume],
  )

  const changeRate = useCallback(
    (rate: number) => {
      setPlaybackRate(rate)
      setSpeedOpen(false)
    },
    [setPlaybackRate],
  )

  // ---------- 媒体事件 ----------
  /** durationchange 兜底（BUG-225/BUG-253）：仅当真源 `contentDurationRef` 仍为空
   *  （上游未提供 item.duration、且换档探针也未给出）时才用元素 duration 兜底一次——
   *  真源一旦确立（挂载即由 item.duration 初始化），此处**绝不覆盖**，否则又会把
   *  总数回写成 live 转码流那个仍在抖动的瞬时时长（0:32/0:01 的根因）。 */
  const onDurationChange = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    const dur = Number.isFinite(v.duration) ? v.duration : 0
    const speed = activeContentSpeedRef.current
    if (contentDurationRef.current == null && dur > 0) {
      contentDurationRef.current = dur * speed + contentOffsetRef.current
    }
  }, [])

  const onLoadedMetadata = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    // BUG-733：记下画面自身比例（盒子必须与它同比例，见 `videoAspect` 注释）
    if (v.videoWidth > 0 && v.videoHeight > 0) setVideoAspect(v.videoWidth / v.videoHeight)
    const dur = Number.isFinite(v.duration) ? v.duration : 0
    const speed = activeContentSpeedRef.current
    if (contentDurationRef.current == null && dur > 0) {
      contentDurationRef.current = dur * speed + contentOffsetRef.current
    }
    const pending = pendingRateSwitchRef.current
    if (pending) {
      pendingRateSwitchRef.current = null
      // BUG-225：恢复 = (内容位置 - 锚点) / 速度。live 流的 duration 常为 NaN
      // （fMP4 empty moov），上限只在拿到有限 duration 时钳制——旧实现
      // `Math.min(durationRef=0, target)` 把深位恢复直接钳回 0:00。
      const mediaTarget = (pending.contentTime - pending.offset) / (speed || 1)
      const upper = dur > 0 ? dur : Number.POSITIVE_INFINITY
      v.currentTime = Math.max(0, Math.min(upper, mediaTarget))
    }
    applyPrefs()
    // BUG-1048：pending 的 wasPlaying 可能是换源瞬间从旧元素采到的 false；
    // 只要 autoPlay 开着，元数据到位就该续播，不能把新段 pause 成永久转圈。
    if (pending?.wasPlaying || autoPlay) void v.play().catch(() => {})
    else if (pending) v.pause()
    // BUG-656：元数据就绪也补一次起播意图（无 pending 时 tryAutoplay 才会动）
    else tryAutoplay()
  }, [applyPrefs, tryAutoplay])

  const onError = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    /* BUG-627：解码/网络失败是崩溃前最常见的最后一帧事件 —— 先落一条再处置。
       记 `error.code` / `MEDIA_ERR_*` / 已就绪状态，能区分「格式不支持」与「流断了」。 */
    trace('video.error', {
      item: src,
      code: v.error?.code ?? null,
      message: v.error?.message ?? null,
      readyState: v.readyState,
      networkState: v.networkState,
      fellBack,
    })
    // BUG-850：首选失败 → 回退一次；再失败才认输。降级换源**只在下方唯一分支**
    // 处理。这里曾有一份直接写 `v.src` 的旧实现，它先 return 使下方按 BUG-715
    // 写下的 `setActiveSrc` 分支成为死代码 —— 两份实现并存正是「修了一半」。
    /*
     * BUG-224：浏览器**明确**说「这个源不支持」时，先去服务端兼容流再判终态。
     *
     * 原来这条直接进终态，于是用户看到「浏览器无法解码该格式（如 .mov/QuickTime），
     * 请在 APP 内用系统播放器打开」——而 APP 里并没有这个入口，服务端那条明明能救的
     * 兼容流也压根没被试过。实测复现：媒体库条目 395（MPEG-TS 伪装成 .mp4，
     * ffprobe format_name=mpegts）在 Edge 里 1.5s 内报 `error.code=4`，
     * 直接 fatal，兼容流一次都没请求。
     *
     * 为什么之前没走到兼容流：`decodeHealth` 的 unsupported 判据要求
     * `readyState >= 2`，而浏览器直接拒绝的源 `readyState` 永远是 0 ——
     * 「最该被救的那一类」恰好是判据唯一看不见的那一类。
     * 现在改成由 `onError` 亲自接手：`MEDIA_ERR_SRC_NOT_SUPPORTED` 与零帧判定
     * 是同一个事实的两个来源（浏览器明说 vs 预算耗尽），必须汇到同一条处置。
     */
    /*
     * ★ BUG-1047 A（2026-11-18）：删除 `MEDIA_ERR_SRC_NOT_SUPPORTED ⇒ 自动切 compatSrc`。
     *
     * 这是「同编码有的转、有的不转」的最后一段运行时试错：原生解不动时偷偷切 /stream，
     * 而 /stream 在 BUG-1044 A 后无产物直接 410 —— 切过去只会多一轮错误。可播性真源
     * 现在是后端 `directPlayable`（已落库 format_json 派生），选源在挂载前一次定死：
     * 命中黑名单 ⇒ streamFirst 已起 /stream，不会再走到这里；未命中 yet 运行时报错 ⇒
     * 如实停载，交给下方 BUG-1044 A 的「生成可播放副本」显式出口，绝不自动起新流。
     *
     * 保留 `setFatal` / `effectiveFallback` 的**显式 fallbackSrc**（TG 本地/在线互救）——
     * 那是调用方声明的另一条源，不是运行时现起的 ffmpeg（BUG-1044 A 只禁后者）。
     */
    /*
     * BUG-710 C3 / BUG-715：转码流不可用 ⇒ 回退**原始文件**播放一次。
     *
     * 必须走 `setActiveSrc`（唯一真源），**不得**直接写 `v.src`：
     * `decodeHealth` 的基线以 `${activeSrc}|${playbackRate}` 为 resetKey，直接改
     * 元素 src 不换 resetKey ⇒ 上一轮「转码流零帧」的预算被原封不动带到原文件上，
     * 于是刚切过去就被判 `unsupported`，界面报「浏览器无法解码 HEVC」——
     * 而原文件其实是能播的（用户 2026-11-02 报的正是这句假话）。
     *
     * `compatTriedRef = true`：降级后不再回头试转码流，避免 A→B→A 弹跳。
     *
     * BUG-850（用户 2026-11-06 报「播到一半卡死后自动跳回片头、进度条没变」）：
     * 换源不是换个 URL，而是**换了一整条时间轴**。原文件的 0:00 = 内容 0，而刚
     * 失败的锚点流 0:00 = `contentOffsetRef.current`（冷缓存 `?t=440` 深位起转）。
     * 旧实现既不改基准、也不换 `activeSrc`：
     *   ① 画面从头播，条面/时间文案仍按旧 `contentOffset` 叠加 ⇒ 进度条不动；
     *   ② `activeSrc` 仍是 /stream ⇒ 拖动时 `contentSeek` 又重锚回转码流，落点
     *      按「开头 + 目标」算，用户拖回 0 再拖回目标位才「好像好了」；
     *   ③ `streamSeekableRef` 仍为 false ⇒ skip / 前进全按 live 流钳制。
     * 所以五个轴状态必须与换源**一次原子提交**，并由 `setActiveSrc` 触发重渲染，
     * 让 `contentOffset=0` 真正传进 BUG-216 的 DOM 直写进度条叶子（ref 改动本身
     * 不会重渲染）。`pendingRateSwitchRef` 保住内容位置，避免真的从头重看。
     */
    /*
     * ★ BUG-1075（2026-11-19）：后端已判 `directPlayable=false` 时，原文件 /raw 与
     * `/stream` 是同一条死路的两端 —— `/stream` 无副本 410，/raw 浏览器拒绝。
     * 旧实现先 410→/raw、再 error→fatal，遮罩没有「生成可播放副本」出口，用户
     * 看到的正是「播放窗口卡死/崩溃」。这里在第一次 error 就停载：
     *   - /stream 410 ⇒ `stream-unavailable`
     *   - 已回落到 /raw 仍报错 ⇒ `copy-required`
     * 只有调用方显式 `fallbackSrc`（另一条真正不同的路）才允许下方降级。
     */
    if (nativePlayable === false && hasVideoTrack) {
      haltMissingPlayableCopy(activeSrc.includes('/stream') ? 'stream-unavailable' : 'copy-required')
      return
    }
    if (effectiveFallback && !fellBack) {
      const speed = activeContentSpeedRef.current || 1
      const contentTime = v.currentTime * speed + contentOffsetRef.current
      const wasPlaying = !v.paused || hasStartedRef.current || Boolean(autoPlay)
      trace('video.fallback', {
        item: src,
        from: activeSrc,
        to: effectiveFallback,
        contentTime,
        previousOffset: contentOffsetRef.current,
      })
      setFellBack(true)
      compatTriedRef.current = true
      // 退无可退：后续换档不得再回到这条已经失败的转码流
      baseCompatRef.current = false
      setUsingCompat(false)
      fallbackSrcRef.current = effectiveFallback
      activeContentSpeedRef.current = 1
      contentOffsetRef.current = 0
      streamSeekableRef.current = true
      pendingRateSwitchRef.current = { contentTime, wasPlaying, offset: 0 }
      setActiveSrc(effectiveFallback)
      return
    }
    setFatal(true)
    onFatal?.()
  }, [activeSrc, autoPlay, effectiveFallback, fellBack, onFatal, applyPrefs, src,
    nativePlayable, hasVideoTrack, haltMissingPlayableCopy])

  // ---------- 自动连播 ----------
  /**
   * BUG-488：播完**立即**推进下一集（0 秒、无浮层、无需点击）。
   *
   * 修前这里走「`setCountdown(5)` + `setShowCountdown(true)`」：先弹整屏「即将播放」
   * 浮层，5 秒后才 `onPlayNext()`。用户裁定这与「合并连播」完全相反 —— 连播是
   * 「一集接一集」，不是「每集结束都要人处理一次弹窗」。
   *
   * `autoPlayNext` 仍是用户设置（播放设置里可关）：关掉时保持「播完停住」的老行为，
   * 那是**用户显式选择**，与本次删除的人为停顿不是一回事。
   */
  const onVideoEnded = useCallback(() => {
    setIsPlaying(false)
    // BUG-837：播放完成的唯一持久化落点 —— 此前 onVideoEnded 只做 UI 收尾，
    // 「整段放完仍显示未缓存」的状态漂移由此打通（fire-and-forget，失败静默）。
    if (itemId != null) void markMediaCacheStatus(itemId)
    // BUG-996：非多选进入（播放队列长度 1）时循环 = 本条从头重播。放在 BUG-837 落点之后、
    // nextUp 分支之前，保证「播完写回」照常发生，且不误触发下一集 / 序列回绕。
    // BUG-1036：队列长度由调用方按 `viewer.continuous` 给，不是浏览链长度 —— 否则
    // 「点单个剧集卡片开循环」会被判成序列播放，播完跳下一集。
    if (loopMode && sequenceLength <= 1) {
      const v = videoRef.current
      if (v) {
        v.currentTime = 0
        // BUG-996 复报：裸 `void v.play()` 在 WebView2 的 ended 处理器里被拒时会
        // 静默停在 0:00（用户「播完停止、没回开头继续播」）。Promise 必须接住，
        // 失败就交给调用方改 key 重挂载，由 autoPlay 从头重新起播。
        try {
          const p = v.play()
          if (p && typeof p.catch === 'function') p.catch(() => onReplaySelf?.())
        } catch {
          onReplaySelf?.()
        }
      }
      return
    }
    // BUG-1036：走到这里只可能是**多选序列**（非多选已在上面 loopMode 分支 return）。
    // `|| loopMode` = 多选开循环时段间照旧推进（循环优先于 autoPlayNext）；
    // 序列末尾（nextUp 为 null）落到 onEnded，由 MediaViewer 回到可播链首。
    if (nextUp && (autoPlayNext || loopMode)) {
      onPlayNext?.()
      return
    }
    onEnded?.()
  }, [nextUp, autoPlayNext, onPlayNext, onEnded, itemId, loopMode, sequenceLength, onReplaySelf])

  /* BUG-1041：`onTime` 末端分支经此 ref 调用最新的 onVideoEnded（TDZ-safe，见声明处）。 */
  onContentEndRef.current = onVideoEnded

  /**
   * BUG-1042：接管的预载槽可能已 readyState>=4，`canplay` 早已发生过，
   * `tryAutoplay()` 不会再被调用 ⇒ 画面切过去却停在 paused。换槽后显式补一次
   * 起播意图；被策略拒绝仍走既有 onReplaySelf 兜底。
   */
  useEffect(() => {
    const v = videoRef.current
    if (!v || !autoPlay || v.paused === false) return
    // BUG-1048：预载槽的 loadedmetadata 早于换集发生，pending 里的 wasPlaying
    // 可能来自旧元素且永远等不到下一次 metadata。自动连播意图优先：清掉 pending，
    // 由本次起播接管；手动暂停（autoPlay=false）仍保留原 pending 语义。
    pendingRateSwitchRef.current = null
    let cancelled = false
    const start = () => {
      if (cancelled || v.paused === false) return
      try {
        const p = v.play()
        if (p && typeof p.catch === 'function') p.catch(() => onReplaySelf?.())
      } catch {
        onReplaySelf?.()
      }
    }
    // BUG-1048：接管槽的 canplay 可能早于本 effect 注册，不能再等事件；
    // 直接发起一次 play()，浏览器会在数据到位时续播，避免停在 paused + 转圈。
    start()
    return () => {
      cancelled = true
    }
  }, [activeSlot, activeSrc, autoPlay, onReplaySelf])

  /**
   * BUG-428：live 转码流上 `ended` 不可靠，用真源总时长兜底判定「真的播完了」。
   *
   * 触发条件（全部满足才认）：
   *   ① 当前源**不可任意 seek**（`streamSeekableRef === false`）—— 即 live/锚点流；
   *      完整代理与 `/raw` 的 `ended` 可靠，不兜底（避免库内时长有偏差时提前切集）；
   *   ② 真源总时长已知且 > 0（`contentDurationRef`，BUG-253）；
   *   ③ 换算到**源内容时间**后距末尾 ≤ `END_EPSILON_SEC`；
   *   ④ 未在播放起点（`currentTime > 0`），且本次播放尚未触发过。
   *
   * 换算必须走 `currentTime * speed + offset`：FRC 流的媒体时间轴是压缩的
   * （`speed` 倍），锚点流的 0:00 也不是内容 0:00（`offset`）。
   */
  const endGuardRef = useRef(false)
  /**
   * BUG-1042 / BUG-1048：播放器跨集复用后，换集必须显式复位选源/首帧标志。
   * 依赖「本次选源」而不是只依赖 props.src：BUG-1047 A 后非原生条目的初始源是
   * compatSrc，格式结论晚到时也必须重裁一次。换档 / 降级改的是 activeSrc，不在这里重置。
   */
  useEffect(() => {
    const initial = streamFirst && compatSrc ? compatSrc : src
    setActiveSrc(initial)
    compatTriedRef.current = streamFirst
    baseCompatRef.current = streamFirst
    setUsingCompat(streamFirst)
    streamSeekableRef.current = !initial.includes('/stream') || nativeRate
    endGuardRef.current = false
    setHalted(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, streamFirst, compatSrc])
  const onTimeUpdateEnd = useCallback(() => {
    const v = videoRef.current
    if (!v || endGuardRef.current) return
    if (streamSeekableRef.current) return
    if (v.paused || v.currentTime <= 0) return
    const dur = contentDurationRef.current
    if (dur == null || !(dur > 0)) return
    const speed = activeContentSpeedRef.current || 1
    const contentTime = v.currentTime * speed + contentOffsetRef.current
    if (contentTime < dur - END_EPSILON_SEC) return
    endGuardRef.current = true
    onVideoEnded()
  }, [onVideoEnded])

  /**
   * BUG-642（用户 2026-10-31 第 7 条二次复核）：
   * 「第 7 条…这条有问题,当前是跳点循环播放,正常播放到无缓存进入下一集」。
   *
   * 上一版（BUG-592 后半）在 `ended` 提前到来时**从当前位置重锚**（`?t=`）继续等缓存。
   * 重锚会重新拉一条锚点流：真正的病因（源文件某段转不出来）一条流解决不了，于是
   * 「锚点 → 播几秒 → 再 ended → 再重锚」—— 用户看到的就是**跳点循环**。
   * 重试预算只是把死循环限成 2 次，观感依旧是「原地打转」。
   *
   * 现在**不再重锚**：播到没有缓存的地方就是「这一集到此为止」——
   * 推进下一集（连播），与本集正常播完走同一条路径。差异只在可观测性：
   * 提前结束时落一条 `video.ended-premature` 面包屑（含内容时间 / 真源时长），
   * 售后能据此判断「是源文件转不出来」而不是「用户手动切集」。
   */
  const onEndedSafe = useCallback(() => {
    const v = videoRef.current
    if (v && !streamSeekableRef.current) {
      const dur = contentDurationRef.current
      const speed = activeContentSpeedRef.current || 1
      const contentTime = v.currentTime * speed + contentOffsetRef.current
      if (dur != null && dur > 0 && contentTime < dur - END_EPSILON_SEC) {
        trace('video.ended-premature', {
          item: src,
          contentTime: Math.round(contentTime * 10) / 10,
          duration: Math.round(dur * 10) / 10,
          action: 'advance-next',
        })
      }
    }
    onVideoEnded()
  }, [onVideoEnded, src])

  /**
   * BUG-642 后半：**「等缓存」必须有出口**。
   *
   * 转码追不上时元素停在 `waiting`，界面上只有一圈转不完的圈 —— 用户无法判断
   * 「在等」还是「死了」。两件事一起做：
   *   ① 暂停 3 秒仍未恢复 ⇒ 转圈下面加一句「等待缓存…」（纯文案，不动几何）；
   *   ② 停滞 20 秒且已缓冲到的位置没有任何增长 ⇒ 判定这条流到不了下一帧，
   *      **推进下一集**（与 `ended` 同一条路径），不再无限转圈。
   *
   * 只在「已经播起来过」时才计时（`currentTime > 1 && readyState >= 2`）：
   * 冷启动的首次转码本来就要几十秒，那时判死会把能播的集直接跳掉。
   */
  const [stallHint, setStallHint] = useState(false)
  const stallRef = useRef<{ since: number; buffered: number } | null>(null)
  useEffect(() => {
    if (!isBuffering) {
      stallRef.current = null
      setStallHint(false)
      return
    }
    const id = window.setInterval(() => {
      const v = videoRef.current
      if (!v) return
      const buffered = v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) : 0
      const started = v.currentTime > 1 && v.readyState >= 2
      const cur = stallRef.current
      if (!cur || buffered > cur.buffered + 0.5) {
        stallRef.current = { since: Date.now(), buffered }
        setStallHint(false)
        return
      }
      const waited = Date.now() - cur.since
      if (started && waited >= 3000) setStallHint(true)
      if (started && waited >= STALL_GIVE_UP_MS) {
        stallRef.current = null
        trace('video.stall-give-up', {
          item: src,
          currentTime: Math.round(v.currentTime * 10) / 10,
          buffered: Math.round(buffered * 10) / 10,
          waitedMs: waited,
          action: 'advance-next',
        })
        onVideoEnded()
      }
    }, 500)
    return () => window.clearInterval(id)
  }, [isBuffering, onVideoEnded, src])

  // BUG-488：倒计时的 `cancelCountdown` / `playNextNow` / 秒表 effect 随浮层一并删除。

  // ---------- 快捷键 ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 输入框内不劫持
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      // 仅在播放器聚焦或全屏时响应，避免与页面其它快捷键打架
      const el = containerRef.current
      const focused = el && document.activeElement && el.contains(document.activeElement)
      if (!focused && !document.fullscreenElement) return

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault()
          flashCenter(videoRef.current?.paused ? 'play' : 'pause')
          togglePlay()
          break
        case 'j':
          e.preventDefault()
          skip(-SKIP_SEC)
          break
        case 'l':
          e.preventDefault()
          skip(SKIP_SEC)
          break
        case 'arrowup':
          e.preventDefault()
          changeVolume(effectiveVolume + 0.1)
          break
        case 'arrowdown':
          e.preventDefault()
          changeVolume(effectiveVolume - 0.1)
          break
        case 'm':
          e.preventDefault()
          toggleMute()
          break
        case 'f':
          e.preventDefault()
          void toggleFullscreen()
          break
        case 'p':
          e.preventDefault()
          void togglePiP()
          break
        case 'd':
          e.preventDefault()
          toggleDebug('key-d')
          break
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [flashCenter, togglePlay, skip, changeVolume, effectiveVolume, toggleMute, toggleFullscreen, togglePiP, toggleDebug])

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="application"
      aria-label={t('player.region')}
      /* BUG-731 / BUG-733 验收锚点：PiP 激活时 `data-pip="1"`，
         用于核对「两根条是否同分母」「盒子是否等于画面比例」两条判据。 */
      data-pip={isPiP ? '1' : '0'}
      data-video-aspect={videoAspect ? videoAspect.toFixed(4) : ''}
      /* BUG-1075：选源门控状态外显给真栈验收，避免只看 DOM 猜「是不是先发了 raw」。 */
      data-copy-gate={copyGateActive ? String(playableCopyAvailable) : 'off'}
      data-native-playable={nativePlayable == null ? 'unknown' : String(nativePlayable)}
      data-source-state={copyUnavailable ? 'unavailable' : copyPending ? 'pending' : 'active'}
      className={cn(
        'group relative flex h-full w-full items-center justify-center overflow-hidden bg-black outline-none',
        className,
      )}
      onMouseEnter={pokeControls}
      onMouseLeave={() => {
        /*
         * BUG-490：移出即消失（用户裁定「播放功能应该移入出现，移除消失」）。
         * 暂停时 `controlsVisible` 由 `!isPlaying` 兜住仍为 true —— 那不是「没消失」，
         * 而是暂停态本来就不该藏按钮（要按播放）。
         */
        setShowControls(false)
      }}
      onPointerDown={pokeControls}
    >
      {(['a', 'b'] as const).map((slotKey) => {
        const isActive = slotKey === activeSlot
        const slotSrc = slots[slotKey]
        // BUG-1075：播放器跨集存活，props 刚切到「需副本」条目时 slots 还留着上一集 URL。
        // 在 effect 清槽前的那一帧，旧 src 会先挂上 DOM 并发出 /raw 请求 —— 门控期间
        // 两个槽都必须直接不渲染，不能等 effect 追认。
        if (!slotSrc || copyUnavailable || copyPending) return null
        return (
          <video
            key={slotKey}
            ref={isActive ? attachActiveVideo : attachIdleVideo}
            src={slotSrc}
            poster={isActive ? poster ?? undefined : undefined}
            autoPlay={isActive && autoPlay && (!pendingRateSwitchRef.current || pendingRateSwitchRef.current.wasPlaying)}
            /* BUG-1042：非活动槽继承旧预载元素的 testid ⇒ 既有
               `video:not([data-testid="next-episode-preload"])` 选择器仍只命中主播放器。 */
            data-testid={isActive ? undefined : 'next-episode-preload'}
            data-slot={slotKey}
            data-slot-src={slotSrc}
            data-playback-mode={activeContentSpeedRef.current === 1 ? 'native' : 'frc'}
            data-content-speed={activeContentSpeedRef.current}
            data-content-offset={contentOffsetRef.current}
            playsInline
            /* BUG-1207：在线流只取元数据，不预拉远程整片进解码缓冲（本地/TG 仍 auto 预热）。 */
            preload={onlineStream ? 'metadata' : 'auto'}
            style={
              isActive
                ? videoBox ? { width: videoBox.w, height: videoBox.h } : undefined
                : { display: 'none' }
            }
            className={cn('bg-black object-contain', isActive && !videoBox && 'h-full w-full')}
            {...(isActive
              ? {
                  onClick: togglePlay,
                  onLoadedMetadata: onLoadedMetadata,
                  onDurationChange: onDurationChange,
                  onPlay: () => {
                    setIsPlaying(true)
                    setIsBuffering(false)
                    hasStartedRef.current = true
                    setHasStarted(true)
                    endGuardRef.current = false
                    // BUG-1105：浏览器换源/重载后可能把 playbackRate 复位；
                    // 每次真正起播都把用户档位补回元素，避免 UI 2x / 实际 1x。
                    applyPrefs()
                    pokeControls()
                  },
                  onPause: () => {
                    setIsPlaying(false)
                    setShowControls(true)
                  },
                  onPlaying: () => {
                    setIsBuffering(false)
                    hasStartedRef.current = true
                    setHasStarted(true)
                    applyPrefs()
                  },
                  onRateChange: () => {
                    const v = videoRef.current
                    if (!v) return
                    // BUG-1105：ratechange 是媒体元素自己的事实源。浏览器/换源把
                    // 速率改回 1 时立即回写用户档位；相等时不写，避免事件回环。
                    const wanted = hasVideoTrack ? playbackRate : 1
                    if (Math.abs(v.playbackRate - wanted) > 0.001) v.playbackRate = wanted
                  },
                  onCanPlay: () => {
                    setIsBuffering(false)
                    tryAutoplay()
                  },
                  onWaiting: () => {
                    setIsBuffering(true)
                    const now = Date.now()
                    if (now - lastWaitTraceRef.current > 1000) {
                      lastWaitTraceRef.current = now
                      const el = videoRef.current
                      trace('video.waiting', {
                        item: src,
                        t: el ? Math.round(el.currentTime * 10) / 10 : null,
                        readyState: el?.readyState ?? null,
                        seekableEnd: el && el.seekable.length > 0
                          ? Math.round(el.seekable.end(el.seekable.length - 1) * 10) / 10
                          : null,
                        live: !streamSeekableRef.current,
                      })
                    }
                  },
                  onEnded: onEndedSafe,
                  onTimeUpdate: onTimeUpdateEnd,
                  onError: onError,
                  onDoubleClick: () => void toggleFullscreen(),
                  onContextMenu: (e: React.MouseEvent) => {
                    e.preventDefault()
                    toggleDebug('context-menu')
                  },
                }
              : {})}
          />
        )
      })}

      {/* BUG-1112/L8：常驻挂载，只切 visible；条件渲染会让 20 次连点重挂 4 个 effect 而卡死。 */}
      <PlayerDebugOverlay
        videoRef={videoRef}
        activeSrc={activeSrc}
        contentSpeedRef={activeContentSpeedRef}
        startedRef={hasStartedRef}
        visible={debug}
      />

      {/*
        BUG-490：右上角的 ⌄ 常驻开关**已删除**（连同 `manualChrome` 三态）。

        用户 2026-10-28 裁定原话：「收起/展开的误解。播放功能应该移入出现，移除消失，
        收起/展开针对的是右边右栏。可以把功能放在右上角 3/5 位置。」

        原实现把它当「控件层常驻开关」用（BUG-266 为「隐藏后无处可点」加的补丁），
        于是同一个 ⌄ 图标在同一块画面右上角表达了两件不相干的事：用户以为在收右栏，
        实际收的是播放控件。收起/展开的入口已移到 `MediaViewer` 的顶部行（原来
        「3/5」位置），播放控件改由指针进出驱动。
      */}

      {/* 点击反馈（居中图标，1.5s 后消失） */}
      {showCenter && !isBuffering && !fatal && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center" aria-hidden="true">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-black/45 backdrop-blur-sm md:h-20 md:w-20">
            {centerIcon === 'play' ? (
              <Play className="ml-1 h-8 w-8 fill-white text-white md:h-10 md:w-10" />
            ) : (
              <Pause className="h-8 w-8 fill-white text-white md:h-10 md:w-10" />
            )}
          </div>
        </div>
      )}

      {/* BUG-656：加载指示的判据从「isBuffering」扩为「isBuffering || 从未起播的
          autoPlay 加载态」。冷集上元素从未起播就永远不发 `waiting`，旧判据下转圈
          恒不出现、只剩一个居中播放按钮——用户看到的是「暂停在开头」而不是「在加载」。
          autoplay 被策略拒绝（autoplayBlocked）时不转圈，降级回可点的播放按钮。
          BUG-674：这段原本写成裸块注释（没有花括号）。JSX 的子节点位置里，
          裸注释是**文本节点**，会被原样渲染到播放页上（`tsc` / `vite build` 都不报错，
          因为它在语法上完全合法）。JSX 里写注释必须用花括号包起来。 */}
      {showBuffering && !fatal && !halted && !noContent && (
        <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2" data-testid="player-buffering">
          <div className="h-14 w-14 animate-spin rounded-full border-4 border-white/25 border-t-white" aria-hidden="true" />
          {stallHint && (
            <span
              className="rounded bg-black/55 px-2 py-1 text-[11px] text-white/85"
              data-testid="player-buffering-hint"
            >
              {t('player.waitingCache')}
            </span>
          )}
        </div>
      )}
      {/*
        BUG-710：降级到原文件时必须**明示**。否则用户只会看到「画质变差 / 倍速变卡」
        却不知道发生了什么，下一次又报「播放有问题」。
      */}
      {fellBack && streamFirst ? (
        <div
          className="pointer-events-none absolute left-2 top-2 z-30 rounded bg-black/60 px-2 py-1 text-[11px] text-white/85"
          data-testid="player-raw-fallback"
          title={t('player.rawFallbackHint')}
        >
          {t('player.rawFallback', undefined, '原文件播放')}
        </div>
      ) : null}
      {/*
        BUG-656：居中播放按钮在「autoPlay 加载中」时不渲染——那是「暂停」的形态，
        加载中显示它就是把「还没起播」误报成「已暂停」。
      */}

      {/* 暂停时的居中播放按钮（控件可见时才显示）。
          BUG-656：autoPlay 加载中（从未起播且未被策略拒绝）时不渲染 —— 那是把
          「还没起播」误报成「已暂停」；被拒绝（autoplayBlocked）时必须渲染，
          否则用户无处可点。 */}
      {!isPlaying &&
        !fatal &&
        controlsVisible &&
        !showCenter &&
        !isBuffering &&
        (hasStarted || autoplayBlocked || !autoPlay) && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <button
            type="button"
            aria-label={t('player.play')}
            onClick={(e) => {
              e.stopPropagation()
              flashCenter('play')
              togglePlay()
            }}
            className="pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full bg-white/20 backdrop-blur-sm transition-transform hover:scale-110 md:h-20 md:w-20"
          >
            <Play className="ml-1 h-8 w-8 fill-white text-white md:h-10 md:w-10" />
          </button>
        </div>
      )}

      {/* BUG-254：无字节（无播放源）专属态 —— 与「浏览器无法解码该格式」明确区分，
          不显示误导性 codec 文案，给出「重新缓存」入口。压制所有解码失败遮罩。 */}
      {noContent && (
        <div
          role="alert"
          data-testid="player-nobytes"
          className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/90 p-8"
        >
          <CloudOff className="h-12 w-12 text-amber-500" />
          <p className="max-w-md text-center text-sm text-white/90">{t('player.noContent')}</p>
          <div className="flex items-center gap-2">
            {onRecache && (
              <button
                type="button"
                onClick={onRecache}
                className="rounded bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent/90"
                data-testid="player-recache"
              >
                {t('media.recache')}
              </button>
            )}
            {onOpenOriginal && (
              <button
                type="button"
                onClick={onOpenOriginal}
                className="rounded border border-white/25 px-3 py-1.5 text-[12px] font-medium text-white/90 transition-colors hover:bg-white/10"
                data-testid="player-open-original"
              >
                {t('player.openOriginal')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 致命错误遮罩 */}
      {fatal && !noContent && (
        <div
          role="alert"
          // BUG-691: 唯一 testid
          data-testid="player-decode-error"
          className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/85 p-8"
        >
          <AlertTriangle className="h-12 w-12 text-danger" />
          <p className="max-w-md text-center text-sm text-white/90">{t('tg.decodeFail')}</p>
          {onOpenOriginal && (
            <button
              type="button"
              onClick={onOpenOriginal}
              className="rounded border border-white/25 px-3 py-1.5 text-[12px] font-medium text-white/90 transition-colors hover:bg-white/10"
              data-testid="player-open-original-fatal"
            >
              {t('player.openOriginal')}
            </button>
          )}
        </div>
      )}

      {/* 视频轨解不出来且无兼容流可退：已停载（BUG-207/208），整屏告知而不是让用户对着黑屏听声音 */}
      {halted && !noContent && (
        <div
          role="alert"
          // BUG-691: 唯一 testid
          data-testid="player-decode-error-halted"
          data-reason={decodeReason}
          className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/85 p-8"
        >
          <AlertTriangle className="h-12 w-12 text-danger" />
          {/* BUG-715：降级过就别再说「浏览器解码不了这个编码」—— 那是**转码流**
              没起来（服务端 ffmpeg 失败），原文件也放不了。把真实链条说清楚。
              BUG-951：未降级时也禁止点名 HEVC/H.265。媒体库 HEVC 直出、本机能解，
              停载原因可能是容器、源或在线流建轴失败，文案只陈述「本机无法建立播放」。 */}
          <p className="max-w-md text-center text-sm text-white/90">
            {/* BUG-1075：410 / 已知不可直投不是「浏览器不支持这个编码」的泛化论断，
                只说当前没有可播放副本并给出唯一出口。 */}
            {haltReason === 'stream-unavailable' || haltReason === 'copy-required'
              ? t('player.playableCopyRequired')
              : fellBack
                ? t('tg.playbackFallbackFailed')
                : t(decodeStateKey(decode, decodeHealth.unsupportedReason, onlineStream) ?? 'tg.decodeFail')}
          </p>
          {onNeedPlayableCopy && (
            <button
              type="button"
              onClick={onNeedPlayableCopy}
              className="min-h-9 rounded bg-white/90 px-3 py-1.5 text-[12px] font-medium text-black transition-colors hover:bg-white"
              data-testid="player-generate-playable-copy"
            >
              {t('player.generatePlayableCopy')}
            </button>
          )}
          {onOpenOriginal && (
            <button
              type="button"
              onClick={onOpenOriginal}
              className="min-h-9 rounded border border-white/25 px-3 py-1.5 text-[12px] font-medium text-white/90 transition-colors hover:bg-white/10"
              data-testid="player-open-original-halted"
            >
              {t('player.openOriginal')}
            </button>
          )}
        </div>
      )}

      {/* 兼容流横幅已移除（BUG-245）：转码是常态实现路径而非异常，常驻横幅把「能播」
          播报成「出问题了」，且长期占位遮挡画面。`usingCompat` 仍保留并驱动换档
          effect；真正需要告知用户的只有 fatal/halted 遮罩与下方解码异常提示。 */}

      {/* 解码异常提示（onError 抓不到的两类静默失败，BUG-034）
          BUG-1050 E4：播放会话内不弹错误提示 —— 真在播（`isPlaying`）时抑制这条浮字，
          避免解码迟滞/计时结论把「正在播放」谎报成异常；仅未起播/暂停时如实提示。
          致命遮罩与 halted 遮罩是就地诊断（用户看得见的真失败），不受本条约束。 */}
      {!fatal && !halted && !isPlaying && decode !== 'ok' && !noContent && (
        <p
          // BUG-691: 唯一 testid
          data-testid="player-decode-error-hint"
          data-reason={decodeReason}
          className="absolute bottom-20 left-1/2 z-20 max-w-[80%] -translate-x-1/2 rounded-md border border-white/20 bg-black/70 px-3 py-1.5 text-center text-xs text-white/90 backdrop-blur-sm"
        >
          {t(decodeStateKey(decode, decodeHealth.unsupportedReason, onlineStream) ?? 'tg.decodeFail')}
        </p>
      )}

      {/*
        BUG-488：这里原本是「即将播放」倒计时浮层（整屏渐变遮罩 + 下一集海报卡 +
        倒计时圆环 + 「立即播放 / ✕」）。用户裁定它与「合并连播」完全相反 ——
        连播不该在每集之间要求人处理一次弹窗，也不该有 5 秒人为等待。
        推进逻辑已改为 `onVideoEnded` 里直接 `onPlayNext()`，故整块 UI 删除。
      */}

      {/* 控件层隐藏态（BUG-217）：整层移出 DOM / 合成，只留一个 sr-only 进度条——
          保住 `role="slider"` 与 aria-valuemin/valuemax/valuenow（无障碍树仍可达、
          仍由 `write()` 直写更新），但不参与可见的布局 / 绘制 / 合成。 */}
      {!chromeMounted && (
        <PlayerProgressBar
          videoRef={videoRef}
          barHover={barHover}
          onBarHoverChange={setBarHover}
          compact
          timeScale={activeContentSpeedRef.current}
          contentOffset={contentOffsetRef.current}
          contentDuration={contentDurationRef.current}
          contentDurationRef={contentDurationRef}
          onContentSeek={contentSeek}
          /* BUG-731：同上 —— 两根条同时可见时必须同分母 */
          timeline={uiTimeline}
          spriteUrl={spriteUrl}
          onTimelineSeek={handleTimelineSeek}
          skipSegments={skipSegmentsProp}
          playedSegments={played}
        />
      )}

      {/* 控件层（BUG-218：首绘期只渲染轻量占位，整条控件层延迟 CONTROL_FIRST_PAINT_DEFER_MS 再绘） */}
      {!controlsReady ? (
        <div
          id="player-controls-toolbar"
          role="toolbar"
          aria-label={t('player.controls')}
          className="pointer-events-none absolute inset-0 z-10"
        />
      ) : (
      <div
        id="player-controls-toolbar"
        role="toolbar"
        aria-label={t('player.controls')}
        className={cn(
          'pointer-events-none absolute inset-0 z-10 flex flex-col justify-end transition-opacity duration-300',
          chromeShown ? 'opacity-100' : 'opacity-0',
          !chromeMounted && 'hidden',
        )}
      >
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent" />

        <div className="pointer-events-auto relative px-3 pb-3 pt-14 md:px-4 md:pb-4">
          {/* 进度条（BUG-216：状态在叶子组件内，父组件不因 timeupdate 重渲染） */}
          {chromeMounted && (
            <PlayerProgressBar
              videoRef={videoRef}
              barHover={barHover}
              onBarHoverChange={setBarHover}
              timeScale={activeContentSpeedRef.current}
              /* BUG-450：条面必须与左侧时间文本同一分母（**内容轴**）。
                 旧实现传的是单窗口跳过区间（skipStartSec/skipEndSec），
                 而它俩默认是 `0`/`null` ⇒ `displayDur()` 回退到元素 `duration`，
                 在 live 转码流上那只是「已转码到哪」⇒ 10:30 的片子播到 1:14 条面就满了。
                 片头/片尾该画成条面上的区间标记，不该改分母。 */
              contentOffset={contentOffsetRef.current}
              contentDuration={contentDurationRef.current}
              contentDurationRef={contentDurationRef}
              onContentSeek={contentSeek}
              /* BUG-731：PiP 期间绘制层切文件轴（与原生条同分母），seek 语义仍读 timeline */
              timeline={uiTimeline}
              spriteUrl={spriteUrl}
              onTimelineSeek={handleTimelineSeek}
              skipSegments={skipSegmentsProp}
              playedSegments={played}
            />
          )}

          {/* 按钮组 */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 md:gap-2">
              {/*
                BUG-490：上一集 / 播放暂停 / 下一集 —— **同一组、同一级**的功能按钮。

                用户 2026-10-28 裁定：「下一集上一集应该和播放,暂停一样的功能按钮,
                不是像图片一样在播放中两边的按钮」。视频区两侧的 ‹ › 浮钮是**图片
                浏览**形态（browse 模式保留），播放语义下必须收进控制条 —— 那里原本
                只有「快退/快进 10s」，跨集切换却要用户去画面边缘找一个小圆钮，
                同一件事两套位置、两套手感。

                顺序刻意是 [‹][播放/暂停][›]：集间跳转与播放控制是**同类**动作
                （都在「这一集/下一集」的时间轴上），快退快进 10s 才是另一类。
                不可用时只禁用不隐藏：按钮行不随位置抖动（BUG-327 口径）。
              */}
              <button
                type="button"
                aria-label={t('player.prevItem')}
                title={t('player.prevItem')}
                disabled={!canPrev || !onPrev}
                onClick={(e) => {
                  e.stopPropagation()
                  onPrev?.()
                }}
                data-testid="player-prev"
                className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:text-white/30 disabled:hover:bg-transparent"
              >
                <SkipBack className="h-5 w-5" />
              </button>

              {/* 播放 / 暂停 */}
              <button
                type="button"
                aria-label={isPlaying ? t('player.pause') : t('player.play')}
                onClick={(e) => {
                  e.stopPropagation()
                  flashCenter(isPlaying ? 'pause' : 'play')
                  togglePlay()
                }}
                className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15"
              >
                {isPlaying ? (
                  <Pause className="h-6 w-6 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-6 w-6 fill-current" />
                )}
              </button>

              <button
                type="button"
                aria-label={t('player.nextItem')}
                title={t('player.nextItem')}
                disabled={!canNext || !onNext}
                onClick={(e) => {
                  e.stopPropagation()
                  onNext?.()
                }}
                data-testid="player-next"
                className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:text-white/30 disabled:hover:bg-transparent"
              >
                <SkipForward className="h-5 w-5" />
              </button>

              {/* 时间（BUG-216：状态在叶子组件内；BUG-225/226：内容时间契约）
                  用户 2026-11-02 第 3 条：「时间属于播放栏，左下角播放缺少时间显示」
                  —— 时长从剧集详情的标题行搬到**这里**，紧跟 [‹][播放][›]。
                  为什么紧跟播放键：时间读的是「这一集播到哪、一共多长」，与播放/暂停
                  是同一件事；原先排在音量右边，位置仍在左下角，但被两颗跳转钮和音量
                  隔开，扫读时要跨过三颗按钮才找得到。
                  总时长来自 `duration` 真源（BUG-253）⇒ 冷启动、未起播时也显示
                  `0:00 / 7:06`，不是 `--:--`。 */}
              <PlayerTimeText
                videoRef={videoRef}
                timeScale={activeContentSpeedRef.current}
                /* BUG-491/817：时间轴模式下与条面同分母（BUG-450 判据不破）——
                   分母 = `timeline.total`（可播轴，跳过已压缩），分子走同一可播轴
                   （`displayCurrentSeconds` 把 `<video>.currentTime` 换算成已播可播秒数）。
                   BUG-731：PiP 期间 `uiTimeline` = null ⇒ 非 timeline 模式，分子走源内容轴、
                   与小窗原生条同分母；整剧位置退到 `secondary`，不丢信息也不并排两个分母。 */
                contentOffset={uiTimeline ? uiTimeline.offset : contentOffsetRef.current}
                anchor={uiTimeline ? contentOffsetRef.current : 0}
                usePlayedAxis={!!uiTimeline}
                playedSegments={played}
                contentDuration={
                  uiTimeline && uiTimeline.total > 0 ? uiTimeline.total : contentDurationRef.current
                }
                secondary={
                  isPiP && timeline && timeline.total > 0
                    ? {
                        offset: timeline.offset,
                        total: timeline.total,
                        playedSegments: played,
                        anchor: contentOffsetRef.current,
                        timeScale: activeContentSpeedRef.current,
                      }
                    : null
                }
              />

              {/* 快退 10s */}
              <button
                type="button"
                aria-label={t('player.rewind', { n: SKIP_SEC })}
                onClick={(e) => {
                  e.stopPropagation()
                  skip(-SKIP_SEC)
                }}
                className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15"
              >
                <Rewind className="h-5 w-5" />
              </button>

              {/* 快进 10s */}
              <button
                type="button"
                aria-label={t('player.forward', { n: SKIP_SEC })}
                onClick={(e) => {
                  e.stopPropagation()
                  skip(SKIP_SEC)
                }}
                className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15"
              >
                <FastForward className="h-5 w-5" />
              </button>

              {/* 音量（hover 展开） */}
              <div
                className="flex items-center"
                onMouseEnter={() => setVolOpen(true)}
                onMouseLeave={() => setVolOpen(false)}
              >
                <button
                  type="button"
                  aria-label={isMuted || volume === 0 ? t('player.unmute') : t('player.mute')}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleMute()
                  }}
                  className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15"
                >
                  {isMuted || volume === 0 ? (
                    <VolumeX className="h-5 w-5" />
                  ) : (
                    <Volume2 className="h-5 w-5" />
                  )}
                </button>
                <div
                  className={cn(
                    'overflow-hidden transition-all duration-300',
                    volOpen ? 'w-24 opacity-100' : 'w-0 opacity-0',
                  )}
                >
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={effectiveVolume}
                    aria-label={t('player.volume')}
                    onChange={(e) => changeVolume(parseFloat(e.target.value))}
                    className="h-1.5 w-24 cursor-pointer appearance-none rounded-full bg-white/30 accent-white"
                  />
                </div>
              </div>

              {/* 时间文案已上移到 [‹][播放][›] 右侧（用户 2026-11-02 第 3 条），
                  此处不再重复渲染 —— 同一事实只允许一个呈现点。 */}
            </div>

            <div className="flex items-center gap-1 md:gap-2">
              {/*
                BUG-490：剪刀按钮 + 前跳/后跳弹层**已删除**。

                用户 2026-10-28 裁定：「设置前跳与后跳秒数，只播放中间的主要片段
                这是剧集页面中的设置，设置后应用到合并播放，而不是播放时设置，
                这应该在剧集的编辑中的功能。」

                即：**定义权归单集**（`EpisodeEditPanel` 的不播区间列表 → 后端
                `media_episode.skip_segments`），播放器只**执行**
                （`skipSegments` 不播区间逆算 `played` 可播区间）。
                放在这里意味着「每播一集都要重设一次」，且设置不跨集、不跨次留存 ——
                与「合并播放」的语义直接冲突。
              */}

              {/* 倍速 */}
              <div className="relative">
                <button
                  type="button"
                  aria-label={t('player.speed')}
                  aria-expanded={speedOpen}
                  aria-haspopup="menu"
                  onClick={(e) => {
                    e.stopPropagation()
                    setSpeedOpen((v) => !v)
                    pokeControls()
                  }}
                  className={cn(
                    'flex h-10 min-w-[3rem] items-center justify-center rounded-full px-3 text-sm font-medium text-white transition-colors hover:bg-white/15',
                    speedOpen && 'bg-white/15',
                  )}
                >
                  {playbackRate}x
                </button>
                {speedOpen && (
                  <div
                    role="menu"
                    aria-label={t('player.speed')}
                    className="absolute bottom-full right-0 mb-2 min-w-[132px] overflow-hidden rounded-lg border border-white/10 bg-black/90 shadow-xl backdrop-blur-md"
                  >
                    {RATES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        role="menuitemradio"
                        aria-checked={playbackRate === r}
                        onClick={(e) => {
                          e.stopPropagation()
                          changeRate(r)
                        }}
                        className={cn(
                          'flex w-full items-center justify-between px-4 py-2.5 text-left text-sm text-white transition-colors hover:bg-white/10',
                          playbackRate === r && 'bg-white/10 font-semibold',
                        )}
                      >
                        <span>
                          {r}x{r === 1 ? ` (${t('player.normal')})` : ''}
                        </span>
                        {playbackRate === r && <span className="text-accent">✓</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* BUG-996：循环模式开关。非多选 = 回本条开头；多选 = 段间推进、末尾回队列首。
                  BUG-1036：粒度由 `sequenceLength`（**播放队列**长度，非浏览链长度）决定，
                  规格见 specs/feature-playback-loop.md §6。 */}
              {onToggleLoop ? (
                <button
                  type="button"
                  aria-label={t('player.loop')}
                  aria-pressed={loopMode}
                  onClick={(e) => {
                    e.stopPropagation()
                    onToggleLoop()
                    pokeControls()
                  }}
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15',
                    loopMode && 'bg-accent/25 text-accent',
                  )}
                  data-testid="player-loop"
                  data-active={loopMode ? '1' : '0'}
                >
                  <Repeat className="h-5 w-5" />
                </button>
              ) : null}

              {/* 播放区间应用开关（feature-play-interval-toggle.md）：开=应用区间只看高潮，
                  关=整集全播。本次播放整体一个值；无区间的条目禁用置灰（始终显示）。 */}
              {onTogglePlayInterval ? (
                <button
                  type="button"
                  aria-label={t('player.playInterval')}
                  aria-pressed={playIntervalApplied}
                  disabled={!hasPlayInterval}
                  title={t('player.playInterval')}
                  onClick={(e) => {
                    e.stopPropagation()
                    onTogglePlayInterval()
                    pokeControls()
                  }}
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors',
                    hasPlayInterval ? 'hover:bg-white/15' : 'cursor-not-allowed opacity-40',
                    playIntervalApplied && hasPlayInterval && 'bg-accent/25 text-accent',
                  )}
                  data-testid="player-play-interval"
                  data-active={playIntervalApplied ? '1' : '0'}
                  data-disabled={hasPlayInterval ? '0' : '1'}
                >
                  <Scissors className="h-5 w-5" />
                </button>
              ) : null}

              {/* 画中画。BUG-722：`aria-pressed` + 高亮反映**真实** PiP 状态
                  （由 `enter/leavepictureinpicture` 事件同步），而不是「点过按钮」。 */}
              <button
                type="button"
                aria-label={t('player.pip')}
                aria-pressed={isPiP}
                onClick={(e) => {
                  e.stopPropagation()
                  void togglePiP()
                }}
                className={cn(
                  'flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15',
                  isPiP && 'bg-accent/25 text-accent',
                )}
                data-testid="player-pip"
                data-active={isPiP ? '1' : '0'}
              >
                <PictureInPicture className="h-5 w-5" />
              </button>

              {/* BUG-1121 / 第6点：置顶钉子已上移至窗口标题栏（TitleBar，全局常驻），
                  播放器控制条不再放第二颗同一状态的钉子（避免两处控制同一属性）。 */}

              {/* BUG-820：调试面板可见入口 —— 此前只有 D 键 / 右键（不可发现），
                  用户反复要求「入口开关」。同一开关状态（debug），与 D 键等效。 */}
              <button
                type="button"
                data-testid="player-btn-stats"
                aria-label={t('player.stats')}
                aria-pressed={debug}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleDebug('button')
                  pokeControls()
                }}
                className={cn(
                  'flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15',
                  debug && 'bg-accent/25 text-accent',
                )}
                data-active={debug ? '1' : '0'}
              >
                <Info className="h-5 w-5" />
              </button>

              {/* 全屏 */}
              <button
                type="button"
                aria-label={isFullscreen ? t('player.exitFullscreen') : t('player.fullscreen')}
                onClick={(e) => {
                  e.stopPropagation()
                  void toggleFullscreen()
                }}
                className="flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15"
              >
                {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
              </button>
            </div>
          </div>
        </div>
      </div>
      )}
    </div>
  )
}
