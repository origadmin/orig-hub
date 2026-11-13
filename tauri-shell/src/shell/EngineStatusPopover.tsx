import { memo, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '../components/ui/button'
import { TaskError } from '../components/ui/TaskError'
import { contractProbe, getConfig, health } from '../api/daemon'
import type { ContractProbe, DaemonPlugin } from '../api/daemon'
import { daemonStatus } from '../api/tauri'
import { useTranslation } from '../i18n'
import { isTauri } from '../lib/env'
import { cn } from '../lib/utils'

/**
 * 底栏连接状态点展开的**插件 / 引擎状态面板**（BUG-701 / BUG-682 C4）。
 *
 * 用户 2026-11-02 原话：「状态监控也一样, 连接状态点击应该显示**所有插件, daemon**
 * (涉及到其他进程)的状态(**3 中, 完全不可用, 部分可用, 完全正常**)」。
 *
 * 三档的判据（不是三个形容词，是可核的布尔组合）：
 *
 * | 档 | 判据 |
 * | --- | --- |
 * | 完全正常 | `enabled` 且（service：`running` 且无 `lastError` / `health.linkDown`；binary：`installed` 且无 `probeError`） |
 * | 部分可用 | `enabled` 但运行态不完整（进程在、链路断 / 装上了、跑不起来）—— **它半死不活，不是「关了」** |
 * | 完全不可用 | `!enabled`，或 binary 型 `!installed`，或 service 型从未跑起来 |
 *
 * 为什么「部分可用」必须单独一档：只有二元的「可用/不可用」时，一个正在自愈重启的
 * 插件与一个用户主动关闭的插件在界面上完全一样，用户无从判断该不该管它。
 *
 * 「重启」的归属（C5，2026-11-02 用户第二次裁定后收严）：**底栏不提供任何重启**。
 *
 * 用户原话：「一个带重新的按钮破坏了整个布局. 说过很多遍, **底栏负责整体状态显示,
 * 不应该设计任何模块问题. 按钮就是职责侵占** … 重启呢? 这根本就不是底栏可以涉及到的
 * 功能.」上一版每行挂一颗 `engine-status-restart`（调 `POST /api/plugins/:id/restart`），
 * 那是**在全局层提供模块动作**，且已有两处正主：
 *
 *   - 引擎（daemon）自己的显式出口 = 设置页 `SettingsPanel::restartEngine`；
 *   - TG 插件自己的显式出口 = TG 面板 `store.restartTg`。
 *
 * 底栏这一颗是第三个重复入口 ⇒ 已删除。本面板只剩**读**：谁正常、谁半死、谁关了。
 */

type Level = 'ok' | 'partial' | 'down'

const LEVEL_TONE: Record<Level, string> = {
  ok: 'text-emerald-500',
  partial: 'text-amber-500',
  down: 'text-muted',
}
const LEVEL_DOT: Record<Level, string> = {
  ok: 'bg-emerald-500',
  partial: 'bg-amber-500',
  down: 'bg-border',
}

/** 插件 → 三档（判据见文件头表格）。 */
function levelOf(p: DaemonPlugin): Level {
  const binary = p.kind === 'binary' || p.kind === 'library' || p.kind === 'script'
  if (!p.enabled) return 'down'
  if (binary) {
    if (!p.installed) return 'down'
    return p.probeError ? 'partial' : 'ok'
  }
  if (!p.running) return p.lastError ? 'partial' : 'down'
  return p.health?.linkDown ? 'partial' : 'ok'
}

export const EngineStatusPopover = memo(function EngineStatusPopover(props: {
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [plugins, setPlugins] = useState<DaemonPlugin[] | null>(null)
  const [daemonOk, setDaemonOk] = useState<boolean | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // BUG-802：契约对账 + 三类标识。状态监控的家仍是底栏（BUG-794 不禁底栏、只禁设置页）。
  const [contract, setContract] = useState<ContractProbe | null>(null)
  const [engineBuild, setEngineBuild] = useState<string | null>(null)
  const [shellBuild, setShellBuild] = useState<string | null>(null)

  const load = () => {
    setErr(null)
    void health()
      .then((r) => {
        setDaemonOk(r.status === 'ok')
        setEngineBuild(r.build || null)
      })
      .catch(() => setDaemonOk(false))
    void contractProbe()
      .then(setContract)
      .catch(() => setContract({ ok: false, missing: ['/api/config'], checked: [] }))
    // 壳 exe 烙印只有 Tauri 宿主拿得到；dev 栈（vite）显式显示「不适用」而不是伪装成界面提交。
    if (isTauri()) {
      void daemonStatus()
        .then((s) => setShellBuild(s.shellBuild || null))
        .catch(() => setShellBuild(null))
    }
    void getConfig()
      .then((cfg) => setPlugins(cfg.plugins ?? []))
      .catch((e) => {
        setPlugins([])
        setErr(e instanceof Error ? e.message : String(e))
      })
  }

  useEffect(() => {
    load()
    // 只在打开那一刻取一次快照：这是「此刻状态」，不是实时看板（实时看板是下载域的事）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const labelOf = (lv: Level) =>
    lv === 'ok'
      ? t('shell.engineLevelOk', undefined, '完全正常')
      : lv === 'partial'
        ? t('shell.engineLevelPartial', undefined, '部分可用')
        : t('shell.engineLevelDown', undefined, '完全不可用')

  return (
    <div
      className="fixed inset-0 z-40"
      data-testid="engine-status-overlay"
      onMouseDown={props.onClose}
    >
      <div
        id="engine-status-popover"
        className="absolute bottom-[46px] right-3 flex max-h-[min(70vh,520px)] w-[360px] flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        data-testid="engine-status-popover"
      >
        <div className="flex items-center gap-2 border-b border-border-subtle/60 px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg-strong">
            {t('shell.engineStatus', undefined, '插件与引擎')}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('tg.cacheClose')}
            title={t('tg.cacheClose')}
            onClick={props.onClose}
            data-testid="engine-status-close"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {err ? (
            <div className="px-2 py-2" data-testid="engine-status-error">
              <TaskError error={err} variant="inline" />
            </div>
          ) : null}

          {/* 引擎（daemon）自己也是「一个进程」—— 它挂了，下面所有插件都不可信。 */}
          <div
            className="flex items-center gap-2 rounded px-1 py-1.5 text-[12px]"
            data-testid="engine-status-daemon"
            data-level={daemonOk === null ? 'unknown' : daemonOk ? 'ok' : 'down'}
          >
            <span
              className={cn(
                'h-1.5 w-1.5 shrink-0 rounded-full',
                daemonOk === null ? 'bg-border' : daemonOk ? LEVEL_DOT.ok : 'bg-danger',
              )}
            />
            <span className="min-w-0 flex-1 truncate font-medium text-fg-strong">
              {t('shell.engineDaemon', undefined, '引擎（daemon）')}
            </span>
            <span className={daemonOk ? LEVEL_TONE.ok : LEVEL_TONE.down}>
              {daemonOk === null
                ? t('tg.loading', undefined, '加载中…')
                : labelOf(daemonOk ? 'ok' : 'down')}
            </span>
          </div>

          {/* BUG-802：契约一致性由**端点对账**回答，不再并列两个编译期 hash 让用户猜。
              缺哪个端点就直出哪个端点名；`unknown` 一律按「不可判定」降级，不阻断启动。 */}
          <div
            className="rounded px-1 py-1.5 text-[12px]"
            data-testid="engine-status-contract"
            data-missing={(contract?.missing ?? []).join(',')}
            data-ok={contract ? String(contract.ok) : 'unknown'}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-fg-strong">{t('shell.contractTitle')}</span>
              <span className={contract?.ok ? LEVEL_TONE.ok : LEVEL_TONE.partial}>
                {contract === null
                  ? t('tg.loading', undefined, '加载中…')
                  : contract.ok
                    ? t('shell.contractOk', { n: contract.checked.length })
                    : t('shell.contractMissing', { list: contract.missing.join('、') })}
              </span>
            </div>
            {contract && !contract.ok ? (
              <p
                className="mt-1 break-all font-mono text-[11px] text-danger"
                data-testid="engine-status-contract-missing"
              >
                {contract.missing.join(' ')}
              </p>
            ) : null}
          </div>

          {/* BUG-802：三类标识分开说。壳 exe 烙印 / 引擎 exe 烙印 / UI 源码不是同一类东西，
              dev 栈的 UI 是 vite 实时源码，把它标成「界面构建」是口径错位。 */}
          <div
            className="rounded px-1 py-1.5 text-[11px] leading-relaxed text-muted"
            data-testid="engine-status-identity"
          >
            <div>{t('shell.identityShell')}: {shellBuild || t('shell.identityNa')}</div>
            <div>{t('shell.identityEngine')}: {engineBuild || t('shell.identityUnknown')}</div>
            <div>
              {t('shell.identityUi')}: {isTauri() ? t('shell.identityUiShell') : t('shell.identityUiDev')}
            </div>
          </div>

          {plugins === null ? (
            <p className="px-2 py-2 text-[12px] text-muted">{t('tg.loading', undefined, '加载中…')}</p>
          ) : plugins.length === 0 ? (
            <p className="px-2 py-2 text-[12px] text-muted">
              {t('shell.engineNoPlugins', undefined, '没有可选插件')}
            </p>
          ) : (
            plugins.map((p) => {
              const lv = levelOf(p)
              return (
                <div
                  key={p.id}
                  className="flex items-center gap-2 rounded px-1 py-1.5 text-[12px]"
                  data-testid="engine-status-plugin"
                  data-plugin-id={p.id}
                  data-level={lv}
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', LEVEL_DOT[lv])} />
                  <span className="min-w-0 flex-1 truncate text-fg-strong" title={p.label}>
                    {p.label}
                  </span>
                  <span className={cn('shrink-0', LEVEL_TONE[lv])}>{labelOf(lv)}</span>
                  {/*
                    这里**故意没有**「重启」按钮（BUG-682 第二次复报，2026-11-02）。
                    底栏只回答「现在是什么状态」；重启是模块自己的动作，家在两处正主
                    （设置页 `restartEngine` / TG 面板 `restartTg`）。在此再加一颗就是
                    第三个重复入口，还会把一行的右侧挤成动作条 —— 用户报的「一个带
                    重新的按钮破坏了整个布局」正是这个。
                  */}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
})
