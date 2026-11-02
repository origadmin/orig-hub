import { useEffect, useState, type ReactNode } from 'react'
import { Button, TONE_VARIANT } from '../components/ui/button'
import { useTranslation } from '../i18n'
import { useStore } from '../store/useStore'
import { isTauri } from '../lib/env'
import { trace } from '../lib/appTrace'
import { daemonStatus, ensureDaemonReady } from '../api/tauri'
import { health, setDaemonPort } from '../api/daemon'

/**
 * 启动闸门（BUG-707）——**先把 daemon 弄好，再挂载界面**。
 *
 * 用户 2026-11-02：「APP启动显示 daemon 不可达（Failed to fetch）……
 * **APP启动 = daemon 必定 OK 了**。daemon 启动流程有问题。」
 *
 * 原状是两侧假设相反：
 * - 壳侧刻意把 `ensure_daemon` 丢进独立线程与 webview 加载**并行**
 *   （`lib.rs` BUG-654：daemon 本体 306ms 就绪，webview 冷启动 20s+，串行等于白等）；
 * - 前端却在同一个 effect 里先 `init()`（里面就是 `GET /api/downloads` +
 *   `GET /api/config`）、再 `ensureDaemonReady()`，**两者并发**。
 *
 * webview 只要快一步，首屏第一次 `/api/config` 就落在空端口上 —— 用户看到的
 * `Failed to fetch` 不是「daemon 报错」，是「daemon 还没起来，界面已经在敲它」。
 *
 * 所以这里把「先就绪、再加载」写成**代码顺序**：
 * `ensureDaemonReady()` → 校准端口 → `init()` → 才放行子节点。
 * 放行前任何面板都不挂载 ⇒ 结构上不存在「面板比 daemon 早」的请求。
 *
 * 三条边界：
 * 1. **不靠重试掩盖**：`ensureDaemonReady` 的 3 次有界重试不变，这里只修顺序；
 * 2. **不动壳的并行策略**：daemon 仍与 webview 并行拉起，前端改为**等**它而不是**抢**它；
 * 3. **浏览器开发模式**（无 Tauri）没有壳可调 ⇒ 退化为有界 HTTP 探活，探不到也放行：
 *    dev 栈本来就可能没起，界面要能自己报「离线」，不许卡死在闸门上。
 */
type Phase =
  | { kind: 'starting'; step: 'daemon' | 'store' }
  | { kind: 'ready' }
  | { kind: 'failed'; message: string }

/**
 * 非 Tauri 环境的探活：3 次、1s/2s 退避，全部失败也返回 `false`（**不抛**）。
 *
 * 为什么不抛：dev 下 daemon 可能真的没起，那是「离线」而不是「启动失败」，
 * 界面本来就有离线态与重连退避，闸门不该把这条路堵死。
 */
async function probeHttpBounded(): Promise<boolean> {
  const waits = [0, 1000, 2000]
  for (const w of waits) {
    if (w > 0) await new Promise((r) => setTimeout(r, w))
    try {
      await health()
      return true
    } catch {
      /* 下一次 */
    }
  }
  return false
}

/**
 * ★ BUG-736：启动期间的「后台页面」骨架。
 *
 * 尺寸/颜色**逐项对齐真实布局**，否则放行瞬间会看到一次跳动（那比黑框更像故障）：
 * - 标题栏条 = `--titlebar-h`（40px，`h-10`）+ `border-b` + `bg-titlebar-bg`；
 * - 侧栏 = `w-48`（与 `Sidebar` 展开态同一个类）+ `bg-surface` + `border-r`，
 *   顶部 logo 行 `h-12`（与真实 logo 行同高），下面五条导航位；
 * - 内容区 = `bg-background` + 一行标题占位 + 4 列卡位（媒体库墙的常见密度）。
 *
 * `aria-hidden`：它是装饰，不该被读屏念出来；真正有语义的是上面那张卡。
 */
function BootSkeleton() {
  return (
    <div
      className="pointer-events-none absolute inset-0 flex flex-col overflow-hidden bg-background"
      aria-hidden="true"
      data-testid="boot-skeleton"
    >
      <div className="h-10 shrink-0 border-b border-border-subtle bg-titlebar-bg" />
      <div className="flex min-h-0 flex-1">
        <div className="flex w-48 shrink-0 flex-col border-r border-border-subtle bg-surface px-2.5">
          <div className="flex h-12 items-center gap-2">
            <div className="h-7 w-7 shrink-0 rounded-md bg-accent/20" />
            <div className="h-3 w-20 rounded bg-surface-2" />
          </div>
          <div className="space-y-1.5">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-8 rounded bg-surface-2/60" />
            ))}
          </div>
        </div>
        <div className="min-w-0 flex-1 p-4">
          <div className="mb-4 h-7 w-1/4 rounded bg-surface-2/70" />
          <div className="grid grid-cols-4 gap-3">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div key={i} className="aspect-[3/4] rounded-lg bg-surface-2/40" />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export function BootGate({ children }: { children: ReactNode }) {  const { t } = useTranslation()
  const [phase, setPhase] = useState<Phase>({ kind: 'starting', step: 'daemon' })
  const [attempt, setAttempt] = useState(0)
  const init = useStore((s) => s.init)
  const setDaemon = useStore((s) => s.setDaemon)
  const setDaemonAlive = useStore((s) => s.setDaemonAlive)

  useEffect(() => {
    let alive = true
    void (async () => {
      setPhase({ kind: 'starting', step: 'daemon' })
      try {
        if (isTauri()) {
          // 壳侧等 daemon 就绪（内部上限 35s、3 次有界重试）—— 这一步**返回即代表能干活**。
          const r = await ensureDaemonReady()
          // 端口以壳/daemon 为准（可能顺延，BUG-178）：先校准 base 再发任何请求。
          // `daemonStatus` 只是**补充**身份信息，它失败不该拦住启动 —— 就绪判据是上一步。
          let port = typeof r?.port === 'number' ? r.port : undefined
          try {
            const st = await daemonStatus()
            if (typeof st?.port === 'number') port = st.port
            setDaemon(st)
          } catch (e) {
            trace('boot: daemonStatus failed (non-fatal)', {
              message: e instanceof Error ? e.message : String(e),
            })
          }
          if (port != null) setDaemonPort(port)
          trace('boot: daemon ready', { port, started: r?.started })
        } else {
          const ok = await probeHttpBounded()
          setDaemonAlive(ok)
          trace('boot: no tauri host, http probe', { ok })
        }
        if (!alive) return
        setPhase({ kind: 'starting', step: 'store' })
        // 到这里 daemon 一定已在监听（或明确是 dev 无宿主）⇒ init 里的
        // `GET /api/downloads` 与 `GET /api/config` 不可能再打到空端口。
        await init()
        if (!alive) return
        setPhase({ kind: 'ready' })
      } catch (e) {
        if (!alive) return
        const message = e instanceof Error ? e.message : String(e)
        trace('boot: failed', { message })
        setPhase({ kind: 'failed', message })
      }
    })()
    return () => {
      alive = false
    }
  }, [attempt, init, setDaemon, setDaemonAlive])

  if (phase.kind === 'ready') return <>{children}</>

  return (
    <div
      className="relative flex h-screen w-screen items-center justify-center bg-background"
      data-testid="boot-gate"
      data-phase={phase.kind}
    >
      {/*
        ★ BUG-736（用户 2026-11-03 第 2 批第 3 条）：「启动进度问题. 当前启动器中间框以外
        全是黑框. 建议改成纯启动器框(小框), 或者后面的页面(初始页面)+ 启动器框.
        按性能评估方案.」

        原状：闸门根节点是 `bg-surface`（#18181b）的一块纯色，中间浮一张略亮的卡 ——
        视觉上就是「中间一个框，四周一片黑」。用户给的两条路里选了**方案 B（初始页骨架 +
        启动器框）**，因为它比方案 A（独立小窗）便宜得多：
          · 方案 A 要第二个 WebView2 实例 + `set_size` + 一个中间态（框 → 页面的切换动画），
            冷启动预算里最贵的恰恰是「再起一个 WebView」；
          · 方案 B 是**同一棵 React 树里的几个 div**，0 次额外加载、0 次 resize、0 个新进程，
            放行时只是 `phase` 变化换掉这一层 —— 骨架与真实布局同色同尺寸，切换不跳。
        骨架**不取任何数据**（不发请求、不读 store）：它只是「后台页面长这样」的占位，
        任何真实请求都属于 daemon 就绪之后的事（BUG-707 的纪律）。
      */}
      <BootSkeleton />
      <div className="relative z-10 w-full max-w-sm rounded-lg border border-border bg-surface-2/90 p-5 shadow-lg backdrop-blur-sm">
        {phase.kind === 'starting' ? (
          <div data-testid="boot-gate-starting" data-step={phase.step}>
            <p className="mb-1 text-sm font-medium text-fg-strong">{t('boot.title')}</p>
            <p className="text-[12px] text-muted">
              {phase.step === 'daemon' ? t('boot.stepDaemon') : t('boot.stepStore')}
            </p>
          </div>
        ) : (
          <div data-testid="boot-gate-error">
            <p className="mb-1 text-sm font-medium text-destructive">{t('boot.failedTitle')}</p>
            <p className="mb-2 text-[12px] text-muted">{t('boot.failedHint')}</p>
            {/* 原因必须直出：用户排障靠的就是这一行（BUG-384 / BUG-487 同一纪律）。 */}
            <p
              className="mb-3 break-all rounded border border-border-subtle bg-surface p-2 text-[11px] text-muted"
              data-testid="boot-gate-error-detail"
            >
              {phase.message}
            </p>
            <div className="flex justify-end">
              <Button
                variant={TONE_VARIANT.primary}
                size="sm"
                data-testid="boot-gate-retry"
                onClick={() => setAttempt((n) => n + 1)}
              >
                {t('boot.retry')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
