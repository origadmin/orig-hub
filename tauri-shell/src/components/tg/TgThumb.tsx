import { useState } from 'react'
import { tgFileUrl, tgLocalFileUrl, tgThumbUrl } from '../../api/tg'
import { useStore } from '../../store/useStore'
import { Lightbox } from '../media/Lightbox'
import { TgThumbImage } from './TgCard'

/**
 * ★ BUG-735（用户 2026-11-03 第 2 批第 2 条）：
 * 「TG 插件统一筛选和查询样式. 问题点, 查询缺调整. 缺内容浏览(只有一个,无法确认详细内容).
 *  筛选图片,视频框过小,无法观看. 整体样式采用查询方案, 在这个基础上, 下面补上剩余内容(图,视频).」
 *
 * 两处**同一个需求**：行内要能看见内容，且看得清。
 * 此前两边各写一套、且尺寸都不可用：
 * - 查询命中行（`TgPanel`）**根本没有缩略图** —— 只有类型词 + 标题，确认内容必须
 *   一条一条展开，而且同一时刻只能展开一条（`expandedHit` 是单值）；
 * - 筛选面板（`TgFilterPanel`）相册成员是 **40×40** 的 `object-cover` 方片，
 *   16:9 的视频压进方格里只剩中间一条，用户原话「框过小，无法观看」。
 *
 * 所以做成**一个**组件：同一尺寸档、同一点开即放大（复用 `media/Lightbox`，
 * 不另造第二个放大浮层）。图片按 1:1、视频按 16:9 —— 视频是横向内容，
 * 塞进方格里就是「看不清」的根源。
 *
 * 尺寸档：`row`（行内，72px 高）/ `tile`（筛选成员，96px 高）/ `detail`（展开态，160px 高）。
 */
export function TgThumb(props: {
  channelId: number | string
  messageId: number | string
  /** `photo` 走方片、`video` 走 16:9；其余（文件/文本）不渲染 */
  type: string
  size?: 'row' | 'tile' | 'detail'
  /** 大图地址：默认与缩略图同一端点（TG 缩略图本身就是原图缩放，足够核对内容） */
  fullSrc?: string
  alt?: string
  className?: string
  /**
   * 点开行为（BUG-735 复报）：默认点开 = Lightbox 放大（照片 / 搜索·筛选里看内容）；
   * 注入 `onActivate` 则走此回调（**视频在 feed / 详情里进播放器**）。外观与类型无关，
   * 视频仅以 ▶ 角标区分，不再有单独的媒体组件或类型文本列。
   */
  onActivate?: () => void
  /**
   * 字节是否已落盘：决定播放器首选本地流还是在线流（与频道流 toViewerItems 同口径）。
   * 缺省按在线流，宿主能给出时由唯一模板透传。
   */
  downloaded?: boolean
}) {
  const { channelId, messageId, type, size = 'row', fullSrc, alt, className, onActivate, downloaded } = props
  const openViewer = useStore((s) => s.openViewer)
  const [open, setOpen] = useState(false)
  if (type !== 'photo' && type !== 'video') return null
  const isVideo = type === 'video'
  /*
   * ★ BUG-768（用户 2026-11-03 第 2 批第 2 条）：
   * 「小图大小不一致,视频和图片显示方式有差异. 应该需要固定框大小,内容采用居中方式.」
   *
   * ⇒ **固定方框 + 内容居中**（`object-contain`）：框形只由档位决定（row/tile/detail），
   * 与内容类型无关 —— 图与视频**同框**，16:9 的视频在方框里留边居中，类型只由 ▶ 角标表达。
   * 此前是「图 1:1 / 视频 16:9」两套框形（同一行里图 72px、视频 128px 宽），
   * 正是用户说的「大小不一致、显示方式有差异」。
   */
  const box =
    size === 'tile' ? 'h-24 w-24' : size === 'detail' ? 'h-40 w-40' : 'h-[72px] w-[72px]'
  const src = tgThumbUrl(channelId, messageId)
  /**
   * ★ 2026-11-27 用户复报：点视频缩略图看到的是**静态图**（Lightbox 里放 /thumb URL）。
   * 视频第一语义 = 播放，且只有一个入口 `store.openViewer`（BUG-715）；未注入宿主
   * 专属 onActivate（频道流整组连播）时必须在这里兜住，不能落到图片灯箱。
   */
  const openDefault = () => {
    if (!isVideo) {
      setOpen(true)
      return
    }
    const chatId = Number(channelId)
    const msgId = Number(messageId)
    const local = downloaded === true
    openViewer({
      title: alt,
      index: 0,
      items: [{
        key: `${chatId}:${msgId}`,
        chatId,
        messageId: msgId,
        kind: 'video',
        caption: alt,
        src: local ? tgLocalFileUrl(chatId, msgId) : tgFileUrl(chatId, msgId),
        fallbackSrc: local ? tgFileUrl(chatId, msgId) : undefined,
        delivery: local ? 'local' : 'online',
        fallbackDelivery: local ? 'online' : undefined,
        poster: src,
      }],
    })
  }
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          // 行本身可能是「展开这一条」的按钮 —— 点缩略图只做自己的事，不展开、不跳走。
          e.stopPropagation()
          // 宿主专属 onActivate（频道流整组连播）优先；否则视频进播放器、图片进灯箱。
          if (onActivate) {
            onActivate()
            return
          }
          openDefault()
        }}
        title={alt}
        data-testid="tg-thumb"
        data-thumb-type={type}
        data-thumb-size={size}
        className={`${box} relative shrink-0 overflow-hidden rounded border border-border-subtle/60 bg-surface-2 ${className ?? ''}`}
      >
        {/* 固定框 + 内容居中（BUG-768）：`object-contain` 让 16:9 视频在方框里留边居中，
            与方图同框 —— 图/视频外观一致，类型只由 ▶ 角标区分。 */}
        {/* BUG-1003 P0：缩略图字节并入唯一原语 TgThumbImage（与相册封面/瓦片 /
            定位卡同源）；此处只给尺寸，端点与贴合方式由原语决定。 */}
        <TgThumbImage
          channelId={channelId}
          messageId={messageId}
          alt={alt ?? ''}
          className="h-full w-full"
        />
        {isVideo ? (
          <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 text-[10px] text-white">
            ▶
          </span>
        ) : null}
      </button>
      {open ? (
        <Lightbox
          items={[{ src: fullSrc ?? src, alt: alt ?? '', itemId: Number(messageId) }]}
          index={0}
          /* 图册成员：灯箱里不提供「摘除」（那是集级挂图的动作） */
          isPhotoOnly
          onIndexChange={() => {}}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}
