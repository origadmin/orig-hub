/** TG 媒体共用工具：判型兜底 + 尺寸/时间格式化（TgPanel / MediaLibraryPanel 共用） */

/**
 * 内容类型。
 *
 * BUG-726（用户 2026-11-03 第 4 条）：新增 `text` —— 无附件的纯文本/纯链接消息。
 * 后端 `media_item_of` 现在也放行这类消息（`hasMedia=false`、`mediaType` 缺省），
 * 前端不能把它猜成 `file`（那会渲染成 📄 并给出「用系统打开」这种点不动的入口）。
 * 「纯文字」是它自己的形态：正文 + 链接引用卡，没有媒体块。
 */
export type MediaType = 'photo' | 'video' | 'audio' | 'file' | 'text'

const PHOTO_EXT = /\.(jpe?g|png|gif|webp|bmp|heic)$/i
const VIDEO_EXT = /\.(mp4|mkv|webm|mov|avi|m4v|ts|3gp)$/i
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|flac|wav|opus)$/i

export function guessMediaType(mime?: string, filePath?: string): MediaType {
  const m = (mime || '').toLowerCase()
  if (m.startsWith('image/')) return 'photo'
  if (m.startsWith('video/')) return 'video'
  if (m.startsWith('audio/')) return 'audio'
  // 历史行 type/mime 双缺（旧版下载落库未带元数据）→ 按落盘扩展名兜底判型，
  // 否则照片被当 file 塞进 <video> 播放必然失败。
  const p = filePath || ''
  if (PHOTO_EXT.test(p)) return 'photo'
  if (VIDEO_EXT.test(p)) return 'video'
  if (AUDIO_EXT.test(p)) return 'audio'
  return 'file'
}

/**
 * 后端给的 `type` + `mime` + 落盘路径 + 体积 → 最终呈现类型（BUG-726）。
 *
 * 判据顺序不能反：**先看后端给的 `type`**（权威），再看「三样附件事实是不是全空」
 * （全空 ⇒ 无附件 ⇒ `text`），最后才回退到 mime/扩展名猜型。若把 `guessMediaType`
 * 放在前面，纯文本消息会掉进它的 `file` 兜底，渲染成 📄 + 「用系统打开」。
 */
export function resolveMediaType(
  type?: string | null,
  mime?: string | null,
  filePath?: string | null,
  size?: number | null,
): MediaType {
  if (
    type === 'photo' ||
    type === 'video' ||
    type === 'audio' ||
    type === 'file' ||
    type === 'text'
  ) {
    return type
  }
  if (!mime && !filePath && !size) return 'text'
  return guessMediaType(mime ?? undefined, filePath ?? undefined)
}

export function fmtSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`
}

/** unix 秒 → `YYYY-MM-DD`（文件列表「修改/入库日期」列用；0/缺省 = 空串，不显示 1970）。 */
export function fmtDate(sec?: number | null): string {
  if (!sec || sec <= 0) return ''
  const d = new Date(sec * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function fmtTime(sec?: number): string {
  if (!sec) return ''
  const d = new Date(sec * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 秒 → h:mm:ss / m:ss（视频时长徽标用） */
export function fmtDuration(sec?: number): string {
  if (!sec || sec <= 0) return ''
  const s = Math.round(sec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`
}

/**
 * 是否为 TG 落盘原始文件名（如 `photo--1004418016251_2000`）。
 *
 * 这类字符串来自下载器的命名规则，**不是标题** —— 直接展示会让界面充满乱码般的噪音，
 * 而且同一实体在侧栏（可读占位「图片 1」）与底部 caption（原始文件名）会变成两个名字。
 * 无真实标题时应回退到可读占位。
 */
export function isRawFileName(s?: string | null): boolean {
  return !!s && /^[a-z]+--\d+_\d+/i.test(s.trim())
}

/**
 * 图片「完整显示、不裁切」的唯一判定点（铺满 vs 完整的分界）。
 *
 * - `photo` → `object-contain`：**图片是内容本身**，裁掉边缘就是丢内容（用户报的
 *   「图片被截取」）。容器按固定几何排布，图片以留白换取完整。
 * - 其他（视频抽帧 / 音频 / 文档）→ `object-cover`：封面只是**指代**，裁切不影响
 *   信息量，且铺满更像海报墙。
 *
 * 单一函数而非各处散写三元：媒体类型判定是规则（type 是规则不是约定），
 * 分散写必然出现「某个角落还在 cover」的漏网之鱼。
 */
export function coverFit(kind?: string | null): string {
  return kind === 'photo' ? 'object-contain' : 'object-cover'
}

/**
 * 相册宫格最多平铺的格子数（超出部分折进最后一格的 `+N`，与原图浏览页互补）。
 *
 * **必须 ≥ 10（BUG-160）**：Telegram 一条相册（media group）的官方上限就是 **10** 条媒体
 * —— 同一条相册的 ≤10 条消息共享一个 `grouped_id`（`grammers.rs` 如实透传）。
 * 此前写死 **9**（「九宫格」审美），低于平台上限 ⇒ **每一条满员相册的第 10 个内容都不作为
 * 独立瓦片出现，而被折进第 9 格的 `+N` 角标**，用户感知即「一条数据最多 9 个内容，
 * 第 10 个被拆出去」。
 *
 * 取 10 而非更大：10 正好覆盖全部真实相册（宫格恒显示全量成员），同时让 `+N` 折叠只对
 * 「> 10」（TG 产不出的输入）起防御作用。官方向导脚本
 * `tauri-shell/verify/verify_tg_viewer_sequence.cjs` 已断言「渲染瓦片数 == 相册成员数」
 * （`:408`），9 会让任何满员相册在该断言上恒失败。
 */
export const ALBUM_MAX_TILES = 10

/**
 * 相册宫格列数：按图片数量自适应（参照 TG 相册排版）。
 *
 * 1 → 单图（自然比例整幅）
 * 2 → 2 列（并排）
 * 3 → 3 列（一行）
 * 4 → 2 列（2×2）
 * 5/6 → 3 列（3+2 / 3+3，即 5、6 宫格）
 * 7/8/9/10 → 3 列（3+3+1 / 3+3+2 / 3×3 / 3×3+1，即 7、8、9、10 宫格，BUG-160）
 *
 * 4 特意回到 2 列：3 列排 4 张会得到「3+1」的瘸腿行，而 2×2 是 4 图的自然形态。
 * 10 保留 3 列（换 2 列会得到 5 行长条）—— 满员相册的第 10 张单独落在第 4 行，
 * 这是「显示全量」相对「折叠隐藏」的取舍（BUG-160 裁定：显示优先）。
 */
export function albumGridCols(n: number): 1 | 2 | 3 {
  if (n <= 1) return 1
  if (n === 2 || n === 4) return 2
  return 3
}

/** 相册宫格列数 → Tailwind 类（避免动态类名被 JIT 扫不到） */
export function albumGridClass(n: number): string {
  const c = albumGridCols(n)
  return c === 1 ? 'grid-cols-1' : c === 2 ? 'grid-cols-2' : 'grid-cols-3'
}

/** TG 来源标识 `chat:msg` → 频道号 + 消息号；格式不符返回 `null`（不猜、不兜底成 0）。 */
export function parseTgRef(ref?: string | null): { chatId: number; messageId: number } | null {
  if (!ref) return null
  const i = ref.indexOf(':')
  if (i <= 0 || i === ref.length - 1) return null
  const chatId = Number(ref.slice(0, i))
  const messageId = Number(ref.slice(i + 1))
  if (!Number.isFinite(chatId) || !Number.isFinite(messageId)) return null
  return { chatId, messageId }
}

/**
 * 这条内容**当前有没有字节可播**（BUG-080）。
 *
 * 清缓存只删字节、留条目：条目仍在资料库与剧集里，外观却与正常内容一模一样，
 * 点下去 `GET /api/media/items/:id/raw` 返回 404 —— 静默播不了。有没有字节是**事实态**，
 * 必须由展示层如实呈现，而不是让一个长得能点的按钮去 404。
 *
 * 判据优先级：
 *   1. 后端下发的**字节真值**：条目视图是 `bytesPresence`（三态），分集视图是 `hasBytes`
 *      （布尔）。二者**同源** —— 都由后端 `probe_cached_bytes()` 探测磁盘得出（BUG-132），
 *      不会再出现「分集说有、条目说没有」。
 *   2. 有落盘路径即有字节 —— **仅作兜底**：后端尚未下发真值时（旧 daemon / 未走探测的
 *      出口）保留旧行为，避免一次升级就让整库显示为「无字节」。
 *
 * BUG-352：原第 1 条「TG 图片恒有字节（raw 代理）」已删除。图片现在同样落盘，
 * 无条件返回 true 会让「字节已清/从未下载」的图片继续显示成可播可看，
 * 也拿不到「重新缓存」出口 —— 与视频同一把尺子。
 */
export function hasMediaBytes(item: {
  kind?: string | null
  source?: string | null
  filePath?: string | null
  hasBytes?: boolean | null
  bytesPresence?: string | null
}): boolean {
  if (item.bytesPresence != null) return item.bytesPresence === 'present'
  if (item.hasBytes != null) return item.hasBytes
  return Boolean(item.filePath)
}
