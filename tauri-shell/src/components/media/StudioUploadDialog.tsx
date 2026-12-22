import { useEffect, useState } from 'react'
import { DialogShell } from '../ui/dialog'
import { Button } from '../ui/button'
import {
  studioUpload,
  oauthStatus,
  type StudioUploadResult,
  type MediaSeries,
} from '../../api/media'
import { useTranslation } from '../../i18n'

/**
 * BUG-1401（方向 A）：上传到 OAuth 服务的**独立入口**，与导出彻底解耦。
 *
 * 按剧集勾选后直接 `POST /api/media/studio/upload`（`seriesIds`），服务端从媒体库
 * `media_item.file_path` 经 `resolve_item_path` 直取原始字节，零复制、不要求选空目录、
 * 不读导出清单。授权走「设置 → OAuth 授权」的凭据库 token，不在本弹窗收集账号密码。
 */
export function StudioUploadDialog(props: {
  /** 全库剧集候选（全选 ⇔ 全库上传） */
  series: MediaSeries[]
  onClose: () => void
  onError: (msg: string) => void
}) {
  const { series, onClose, onError } = props
  const { t } = useTranslation()
  const [checked, setChecked] = useState<Set<number>>(() => new Set(series.map((s) => s.id)))
  const [studioBase, setStudioBase] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<StudioUploadResult | null>(null)

  // 回读已授权站点地址并预填；未连接时保持空值，上传由后端返回 401 明确原因。
  useEffect(() => {
    let alive = true
    oauthStatus()
      .then((s) => {
        if (!alive || !s.connected || !s.baseUrl) return
        setStudioBase((prev) => prev || s.baseUrl || '')
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const toggle = (id: number) =>
    setChecked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const allChecked = checked.size === series.length

  const run = async () => {
    setBusy(true)
    setResult(null)
    try {
      const ids = [...checked]
      const r = await studioUpload({
        baseUrl: studioBase.trim() || undefined,
        // 全选 ⇔ 全库（与端点契约一致：缺省 seriesIds = 全库）
        seriesIds: ids.length === series.length ? undefined : ids,
      })
      setResult(r)
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      title={t('media.studioUpload.title')}
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-2xl"
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"
        data-testid="media-studio-upload"
      >
        <h2 className="text-base font-semibold text-fg-strong">{t('media.studioUpload.title')}</h2>

        <div className="mt-3 flex items-center justify-between">
          <button
            type="button"
            className="text-[11px] text-accent hover:underline"
            onClick={() => setChecked(allChecked ? new Set() : new Set(series.map((s) => s.id)))}
          >
            {allChecked ? t('media.exportUnselectAll') : t('media.exportSelectAll')}
          </button>
        </div>
        <div className="mt-1.5 max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-border-subtle bg-surface-2/30 p-1.5">
          {series.length === 0 && (
            <p className="px-2 py-2 text-[11px] text-muted">{t('media.exportNoSeries')}</p>
          )}
          {series.map((s) => (
            <label
              key={s.id}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[11px] hover:bg-surface-2/60"
            >
              <input
                type="checkbox"
                checked={checked.has(s.id)}
                onChange={() => toggle(s.id)}
                className="accent-accent"
              />
              <span className="min-w-0 flex-1 truncate text-fg-strong">{s.title}</span>
              <span className="text-muted">{t('media.episodeCount', { n: s.episodeCount })}</span>
            </label>
          ))}
        </div>

        <label className="mt-3 flex flex-col gap-1 text-[11px] text-muted">
          {t('media.studioUpload.baseUrl')}
          <input
            className="h-8 rounded border border-border-subtle bg-surface px-2 text-[12px] text-fg-strong"
            value={studioBase}
            onChange={(e) => setStudioBase(e.target.value)}
            placeholder="https://example.com"
            data-testid="studio-upload-base"
          />
        </label>

        <p className="mt-2 text-[11px] text-muted" data-testid="studio-upload-auth-hint">
          {t('media.studioUpload.authHint')}
        </p>

        <Button
          size="sm"
          className="mt-2 h-7 px-3 text-[11px]"
          disabled={busy || series.length === 0}
          onClick={run}
          data-testid="studio-upload-run"
        >
          {busy ? t('media.studioUpload.uploading') : t('media.studioUpload.start')}
        </Button>

        {result && (
          <div className="mt-2 space-y-0.5 overflow-y-auto" data-testid="studio-upload-result">
            <p className="text-[11px] text-muted">{t('media.studioUpload.result')}</p>
            {result.items.map((it) => (
              <p key={`${it.seriesId}-${it.episodeId}`} className="flex items-center gap-2 text-[11px]">
                <span className="min-w-0 flex-1 truncate text-fg-strong">{it.filename}</span>
                <span className={it.status === 'done' ? 'text-emerald-500' : 'text-destructive'}>
                  {it.status === 'done'
                    ? t('media.studioUpload.done')
                    : `${t('media.studioUpload.failed')}${it.error ? `: ${it.error}` : ''}`}
                </span>
              </p>
            ))}
            {result.failures.map((f, i) => (
              <p key={`${f.seriesId}-${f.episodeId}-${i}`} className="text-[11px] text-destructive">
                {f.reason}
              </p>
            ))}
            {result.items.length === 0 && result.failures.length === 0 && (
              <p className="text-[11px] text-muted">{t('media.studioUpload.noItems')}</p>
            )}
          </div>
        )}

        <div className="mt-3 flex justify-end">
          <Button variant="outline" size="sm" className="h-7 px-3 text-[11px]" onClick={onClose}>
            {t('media.exportClose')}
          </Button>
        </div>
      </div>
    </DialogShell>
  )
}
