import { MainLayout } from './shell/MainLayout'
import { BootGate } from './shell/BootGate'

/**
 * BUG-707：**启动闸门包住整个界面**。
 *
 * 用户 2026-11-02：「APP启动显示 daemon 不可达（Failed to fetch）……
 * **APP启动 = daemon 必定 OK 了**。」
 *
 * 闸门放行前不挂载 `MainLayout` ⇒ 任何面板都不会在 daemon 起来之前发请求。
 * 顺序与边界见 `shell/BootGate.tsx`。
 */
function App() {
  return (
    <BootGate>
      <MainLayout />
    </BootGate>
  )
}

export default App
