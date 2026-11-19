import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button } from './ui/button'
import { useTranslation } from '../i18n'
import {
  PLAYBACK_COMPAT_EVENT,
  PLAYBACK_COMPAT_SAMPLES,
  playbackCompatCounts,
  probePlaybackCompat,
  readPlaybackCompatReport,
  writePlaybackCompatReport,
  type PlaybackCompatReport,
} from '../lib/playbackCompat'

/**
 * 按机器播放兼容性状态（BUG-1089）。
 *
 * 设置页与媒体库只许有这一份渲染/探测逻辑：两处各写一份必然漂移成
 * 「设置说能播、媒体库说需转码」。按钮与结果都带 anchor 专属 testid，
 * 便于门禁逐字面登记。
 */
export function PlaybackCompatStatus({ anchor }: { anchor: 'settings' | 'library' }) {
  const { t } = useTranslation()
  const [report, setReport] = useState<PlaybackCompatReport | null>(() => readPlaybackCompatReport())
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const sync = () => setReport(readPlaybackCompatReport())
    window.addEventListener(PLAYBACK_COMPAT_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(PLAYBACK_COMPAT_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const run = useCallback(async () => {
    setBusy(true)
    setFailed(false)
    try {
      const next = await probePlaybackCompat()
      writePlaybackCompatReport(next)
      setReport(next)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }, [])

  const counts = playbackCompatCounts(report)
  const isSettings = anchor === 'settings'

  const resultText = report
    ? t(
        'settings.playbackCompat.result',
        { direct: counts.direct, transcode: counts.transcode },
        `本机可直投 ${counts.direct} 项 · 需转码 ${counts.transcode} 项`,
      )
    : t('settings.playbackCompat.unchecked', undefined, '尚未检测本机播放兼容性')
  const probeLabel = busy
    ? t('settings.playbackCompat.running', undefined, '检测中…')
    : report
      ? t('settings.playbackCompat.reprobe', undefined, '重新检测')
      : t('settings.playbackCompat.probe', undefined, '检测播放兼容性')

  const cardClass = 'rounded-lg border border-border-subtle bg-surface-2/40 px-3 py-2.5'
  const resultClass = 'mt-2 text-[12px] text-fg-mid'
  const CardHost = ({ children }: { children: ReactNode }) =>
    isSettings ? (
      <div className={cardClass} data-testid="settings-playback-compat-card">
        {children}
      </div>
    ) : (
      <div className={cardClass} data-testid="library-playback-compat-card">
        {children}
      </div>
    )
  const ProbeButton = () =>
    isSettings ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={run}
        data-testid="settings-playback-compat-probe"
      >
        {probeLabel}
      </Button>
    ) : (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={run}
        data-testid="library-playback-compat-probe"
      >
        {probeLabel}
      </Button>
    )
  const ResultLine = () =>
    isSettings ? (
      <p
        className={resultClass}
        data-testid="settings-playback-compat-result"
        data-direct={counts.direct}
        data-transcode={counts.transcode}
        data-checked-at={report?.checkedAt ?? 0}
      >
        {resultText}
      </p>
    ) : (
      <p
        className={resultClass}
        data-testid="library-playback-compat-result"
        data-direct={counts.direct}
        data-transcode={counts.transcode}
        data-checked-at={report?.checkedAt ?? 0}
      >
        {resultText}
      </p>
    )

  return (
    <CardHost>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-fg-strong">
            {t('settings.playbackCompat.title', undefined, '播放兼容性')}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            {t(
              'settings.playbackCompat.hint',
              undefined,
              '用内置极小样本真实解码，按本机结果判断可直投或需转码；不依赖 canPlayType。',
            )}
          </p>
        </div>
        <ProbeButton />
      </div>

      <ResultLine />

      {report && counts.transcode > 0 ? (
        <p className="mt-1 text-[11px] text-muted">
          {t(
            'settings.playbackCompat.transcodeHint',
            undefined,
            '需转码项只表示此样本格式需生成兼容副本，不影响其它格式直投。',
          )}
        </p>
      ) : null}

      {failed ? (
        <p className="mt-1 text-[11px] text-danger">
          {t('settings.playbackCompat.failed', undefined, '检测未完成，请重试。')}
        </p>
      ) : null}

      {report ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {PLAYBACK_COMPAT_SAMPLES.map((s) => (
            <span
              key={s.id}
              className="rounded border border-border-subtle/60 px-1.5 py-0.5 text-[10px] text-muted"
              data-sample={s.id}
              data-verdict={report.results[s.id]}
              title={t(s.labelKey, undefined, s.id)}
            >
              {t(s.labelKey, undefined, s.id)} ·{' '}
              {report.results[s.id] === 'direct'
                ? t('settings.playbackCompat.direct', undefined, '可直投')
                : t('settings.playbackCompat.transcode', undefined, '需转码')}
            </span>
          ))}
        </div>
      ) : null}
    </CardHost>
  )
}
