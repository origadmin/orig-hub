import { useEffect, useState } from 'react'
import { Button } from '../ui/button'
import type { MediaEpisode, MediaItem } from '../../api/media'
import { attachEpisodeImages, listMediaItems, mediaItemUrl } from '../../api/media'
import { useTranslation } from '../../i18n'
import { ImagePickerDialogShell } from './ImagePickerDialogShell'

/**
 * 集级挂图选择对话框（BUG-168）：列出媒体库里 kind=photo 的条目，多选后确认挂载。
 *
 * 后端是 **replace-all** 语义（一次请求重写该集的图片位），这里把「既有挂图 + 新勾选」
 * 一起下发，对用户的观感就是「勾选即追加」，不用理解接口语义。
 * 确认失败走 `onError`（toast），对话框保持打开、勾选不丢。
 *
 * 统一化：外壳（遮罩/标题/关闭/底部区）来自 `ImagePickerDialogShell`，
 * 与「更换主图」共用同一实现，不再自绘第二套（用户 2026-11-09 指认的违反）。
 */
export function EpisodeImagePickerDialog(props: {
  episode: MediaEpisode
  onClose: () => void
  onError: (msg: string) => void
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const { episode, onClose, onError, onChanged } = props
  const [photos, setPhotos] = useState<MediaItem[] | null>(null)
  /** 预填既有挂图：确认时一并下发（replace-all 下表现为「追加勾选」） */
  const [selected, setSelected] = useState<number[]>(
    episode.images?.map((i) => i.itemId) ?? [],
  )
  const [busy, setBusy] = useState(false)
  /** BUG-1060：元数据一次取回，渲染分批 —— 200 个 <img src=/raw> 同时挂载会发洪峰拖死 daemon。 */
  const [visibleCount, setVisibleCount] = useState(0)
  const RENDER_BATCH = 40

  useEffect(() => {
    let alive = true
    listMediaItems({ kind: 'photo', limit: 200 })
      .then((r) => {
        if (alive) {
          setPhotos(r.items)
          setVisibleCount(Math.min(RENDER_BATCH, r.items.length))
        }
      })
      .catch((e: unknown) => {
        if (alive) onError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggle = (id: number) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))

  const confirm = async () => {
    setBusy(true)
    try {
      await attachEpisodeImages(episode.id, selected)
      onChanged()
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ImagePickerDialogShell
      title={t('media.episodeImagesTitle', { no: episode.episodeNo })}
      onClose={onClose}
      overlayClosable={!busy}
      testId="episode-image-picker"
      footer={
        <>
          <span className="text-[11px] text-muted">{t('media.selectedImages', { n: selected.length })}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="h-7 px-3 text-[11px]" onClick={onClose}>
              {t('media.imagePickerCancel')}
            </Button>
            <Button
              size="sm"
              className="h-7 px-3 text-[11px]"
              disabled={busy}
              onClick={() => void confirm()}
              data-testid="episode-image-picker-confirm"
            >
              {t('media.imagePickerConfirm')}
            </Button>
          </div>
        </>
      }
    >
      {photos === null ? (
        <p className="py-8 text-center text-xs text-muted">…</p>
      ) : photos.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted">{t('media.noPhotosInLibrary')}</p>
      ) : (
        <div
          className="grid max-h-[46vh] grid-cols-4 gap-2 overflow-auto sm:grid-cols-6"
          data-testid="episode-image-picker-grid"
          data-infinite="1"
          data-visible={String(visibleCount)}
          data-total={String(photos.length)}
          onScroll={(e) => {
            const el = e.currentTarget
            // BUG-1060：滚到距底 96px 内追加下一批；visibleCount < total 由 setVisibleCount 幂等守卫。
            if (el.scrollTop + el.clientHeight >= el.scrollHeight - 96)
              setVisibleCount((c) => Math.min(c + RENDER_BATCH, photos.length))
          }}
        >
          {photos.slice(0, visibleCount).map((p) => {
            const on = selected.includes(p.id)
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => toggle(p.id)}
                title={p.title}
                aria-pressed={on}
                data-testid="episode-image-option"
                className={`relative overflow-hidden rounded border transition-colors ${
                  on ? 'border-accent ring-1 ring-accent' : 'border-border-subtle hover:border-accent/50'
                }`}
              >
                <img
                  src={mediaItemUrl(p.id)}
                  alt={p.title}
                  loading="lazy"
                  className="aspect-square h-full w-full object-cover"
                />
                {on && (
                  <span className="absolute inset-0 flex items-end justify-end bg-accent/20 p-0.5">
                    <span className="rounded-full bg-accent px-1 text-[9px] font-semibold leading-4 text-white">
                      ✓
                    </span>
                  </span>
                )}
              </button>
            )
          })}
          <div
            className="col-span-full py-2 text-center text-[11px] text-muted"
            data-testid="episode-image-picker-more"
            data-has-more={visibleCount < photos.length ? '1' : '0'}
          >
            {visibleCount < photos.length
              ? t('media.series.coverPickScrollMore', undefined, '向下滚动加载更多')
              : t('media.series.coverPickAllLoaded', undefined, '已全部加载')}
          </div>
        </div>
      )}
    </ImagePickerDialogShell>
  )
}
