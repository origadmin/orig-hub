import { memo, useState, type ReactNode } from 'react'
import { useTranslation } from '../i18n'
import { useStore } from '../store/useStore'
import { useConnState, CONN_LABEL } from '../store/connState'
import { selectActiveSpeedLabel, selectHasActiveSpeed } from '../store/selectors'
import { fetchDownloads, health } from '../api/daemon'
import { refreshWithFeedback } from '../lib/refreshFeedback'

/**
 * 底部状态栏的「调试」入口（D4.1：app 态下速度/任务态/错误追踪/接口调用完全不可追踪）。
 *
 * fd 没有等价面板，但 orig-hub 状态跨 3 进程（daemon / orig-tg / shell），
 * 出错时用户在 app 里**什么痕迹都看不到**——只有 console 里一行 logTgReason。
 * 这里把「接口调用可见」做成一个常驻入口：点开抽屉即拉 /api/downloads（统一列表，
 * 已含 sources 健康）、/api/health 原始响应，外加连接态 / TG 服务态 / 聚合速度 /
 * 最近错误与提示。来源健康已并入统一端点，不再单独请求 /api/sources（BUG-520）。
 *
 * BUG-752：从「右滑满高抽屉」改为**底栏上方弹出**（`fixed bottom-*`、`max-h-[60vh]`），
 * 永不侵入顶栏；health / sources / activity 三块**默认折叠**，常显只留关键卡（连接 /
 * TG / 速度 / 末错）；activity 去掉整段任务 dump，只留**异常摘要**。
 */

type RawState = 'idle' | 'loading' | 'ok' | 'error'

type ActivityObj = { tasks?: unknown[]; [k: string]: unknown } | null

/** BUG-1112：原始响应只展示前 64 KiB；大响应不得在 UI 线程无界 stringify。 */
const RAW_LIMIT = 64 * 1024
const DEBUG_TIMEOUT_MS = 3000
const compactRaw = (value: unknown): string => {
  const raw = JSON.stringify(value, null, 2)
  return raw.length <= RAW_LIMIT
    ? raw
    : `${raw.slice(0, RAW_LIMIT)}\n…（已截断 ${raw.length - RAW_LIMIT} 字符）`
}

export const StatusBarDebug = memo(function StatusBarDebug() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [sources, setSources] = useState<string>('')
  const [activityObj, setActivityObj] = useState<ActivityObj>(null)
  const [healthRaw, setHealthRaw] = useState<string>('')
  const [stateSources, setStateSources] = useState<RawState>('idle')
  const [stateActivity, setStateActivity] = useState<RawState>('idle')
  const [stateHealth, setStateHealth] = useState<RawState>('idle')
  const [errAll, setErrAll] = useState<string | null>(null)
  const [everRefreshed, setEverRefreshed] = useState(false)

  const connState = useConnState()
  const tgService = useStore((s) => s.tgService)
  const error = useStore((s) => s.error)
  const toast = useStore((s) => s.toast)
  const hasSpeed = useStore(selectHasActiveSpeed)
  const speedLabel = useStore(selectActiveSpeedLabel)

  const refresh = async () => {
    setErrAll(null)
    setEverRefreshed(true)
    setStateSources('loading')
    setStateActivity('loading')
    setStateHealth('loading')
    // BUG-1112：所有网络动作只在用户显式点「刷新接口」时发生；打开抽屉是纯本地
    // 状态切换，绝不因播放中的大响应 / 僵尸端点把整个界面拖死。
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), DEBUG_TIMEOUT_MS)
    const init = { signal: controller.signal }
    const failures: string[] = []
    try {
      // 来源健康已从统一 /api/downloads 的 sources 携带，不再单独请求 /api/sources（BUG-520）。
      const [a, h] = await Promise.allSettled([
        fetchDownloads('all', init),
        health(init),
      ])
      if (a.status === 'fulfilled') {
        setActivityObj((a.value as unknown as ActivityObj) ?? null)
        setStateActivity('ok')
        setSources(compactRaw(a.value?.sources ?? null))
        setStateSources('ok')
      } else {
        setActivityObj(null)
        setStateActivity('error')
        setSources(String(a.reason))
        setStateSources('error')
        failures.push(String(a.reason))
      }
      if (h.status === 'fulfilled') {
        setHealthRaw(compactRaw(h.value))
        setStateHealth('ok')
      } else {
        setHealthRaw(String(h.reason))
        setStateHealth('error')
        failures.push(String(h.reason))
      }
      if (failures.length) setErrAll(`${failures.length} 个调试接口失败或超时（${DEBUG_TIMEOUT_MS}ms）`)
    } finally {
      window.clearTimeout(timer)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={t('statusbar.debugTitle')}
        className="flex h-6 items-center gap-1 rounded border border-border-subtle px-1.5 text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg-strong"
        data-testid="statusbar-debug"
        data-slot="slot.debug.entry"
        data-slot-order={5}
      >
        <span className="font-mono">{'</>'}</span>
        {t('statusbar.debug')}
      </button>

      {open && (
        <div className="fixed inset-x-3 bottom-9 z-[60] flex max-h-[60vh] flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-2xl">
          <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
            <span className="text-sm font-semibold text-fg-strong">{t('statusbar.debugTitle')}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded px-2 text-[11px] text-muted hover:bg-surface-2"
              data-testid="statusbar-debug-close"
            >
              {t('statusbar.debugClose')}
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-auto p-3 text-[11px]">
            <div className="grid grid-cols-2 gap-2">
              <Field label={t('statusbar.debugConn')} value={t(CONN_LABEL[connState])} />
              <Field
                label={t('statusbar.debugTg')}
                value={
                  tgService.running
                    ? `running:${tgService.port ?? '?'}`
                    : tgService.enabled
                      ? 'enabled/offline'
                      : 'disabled'
                }
              />
              <Field
                label={t('statusbar.debugSpeed')}
                value={hasSpeed ? speedLabel : '—'}
              />
              <Field
                label={t('statusbar.debugError')}
                value={error ?? '—'}
                danger
              />
            </div>
            <Field label={t('statusbar.debugToast')} value={toast ?? '—'} />
            {tgService.lastError && (
              <Field label="TG lastError" value={tgService.lastError} danger />
            )}

            <div className="flex items-center justify-between pt-1">
              <span className="font-medium text-fg-mid">{t('statusbar.debugRaw')}</span>
              <button
                type="button"
                onClick={() => void refreshWithFeedback(t('statusbar.debugRefresh'), () => void refresh())}
                className="rounded border border-border-subtle px-2 py-0.5 text-[10px] text-fg-muted hover:bg-surface-2"
                data-testid="statusbar-debug-refresh"
              >
                {t('statusbar.debugRefresh')}
              </button>
            </div>
            {!everRefreshed && (
              <div className="rounded border border-border-subtle bg-background/40 px-2 py-1 text-[10px] text-muted">
                {t('statusbar.debugManualHint')}
              </div>
            )}

            <Section title={t('statusbar.debugHealth')} state={stateHealth}>
              <RawBlock text={healthRaw} state={stateHealth} />
            </Section>
            <Section title={t('statusbar.debugSources')} state={stateSources}>
              <RawBlock text={sources} state={stateSources} />
            </Section>
            <Section title={t('statusbar.debugActivity')} state={stateActivity}>
              <AnomalySummary obj={activityObj} t={t} />
            </Section>
            {errAll && <div className="text-[10px] text-danger">{errAll}</div>}
          </div>
        </div>
      )}
    </>
  )
})

function Section({
  title,
  state,
  children,
}: {
  title: string
  state: RawState
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const color =
    state === 'error' ? 'text-danger' : state === 'loading' ? 'text-muted' : 'text-fg-mid'
  return (
    <div className="rounded border border-border-subtle">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-2 py-1.5 text-left hover:bg-surface-2"
        data-testid={`statusbar-debug-section-${title}`}
      >
        <span className={`text-[10px] ${color}`}>{title} · {state}</span>
        <span className="text-[10px] text-muted">{open ? '收起' : '展开'}</span>
      </button>
      {open && <div className="px-2 pb-2">{children}</div>}
    </div>
  )
}

function Field({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="min-w-0 rounded border border-border-subtle bg-background/40 px-2 py-1">
      <div className="text-[9px] uppercase tracking-wide text-muted">{label}</div>
      <div className={`truncate font-mono text-[11px] ${danger ? 'text-danger' : 'text-fg-strong'}`}>
        {value}
      </div>
    </div>
  )
}

function RawBlock({ text, state }: { text: string; state: RawState }) {
  const color =
    state === 'error' ? 'text-danger' : state === 'loading' ? 'text-muted' : 'text-fg-mid'
  return (
    <pre className={`max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-border-subtle bg-background/40 p-2 font-mono text-[10px] ${color}`}>
      {text || '—'}
    </pre>
  )
}

/**
 * BUG-752：activity 不再 dump 整段任务 JSON，只汇总**异常**——非完成/取消态或带 error 的任务。
 * 正常海量任务不进入视野，调试时一眼看到卡住/失败的条目。
 */
function AnomalySummary({
  obj,
  t,
}: {
  obj: ActivityObj
  t: (k: string, p?: Record<string, string | number>) => string
}) {
  const tasks = (obj?.tasks ?? []) as Array<{ id?: number; name?: string; itemKey?: string; status?: string; error?: string }>
  const total = tasks.length
  const anomalies = tasks.filter(
    (x) => (x.status && x.status !== 'done' && x.status !== 'cancelled') || x.error,
  )
  return (
    <div>
      <div className="mb-1 text-[10px] text-muted">{t('statusbar.debugTasksTotal', { n: total })}</div>
      {anomalies.length === 0 ? (
        <div className="text-[11px] text-fg-mid">{t('statusbar.debugAnomalyNone')}</div>
      ) : (
        <ul className="space-y-1">
          {anomalies.slice(0, 50).map((x, i) => (
            <li
              key={i}
              className="rounded border border-border-subtle bg-background/40 px-2 py-1 font-mono text-[10px]"
            >
              <span className="text-danger">{x.status ?? '?'}</span>{' '}
              {x.name ?? x.itemKey ?? `#${x.id ?? i}`}
              {x.error ? <span className="text-danger"> · {x.error}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
