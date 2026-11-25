/**
 * 刷新按钮统一反馈（BUG-1175，契约见 docs/rules/refresh-button-contract.md）。
 *
 * 用户原话：「刷新按钮形同虚设……点击没有任何模块有效」。实证：8 颗刷新按钮
 * 的 onClick 全绑定了真实请求，无 noop；但成功后**没有任何可见反馈**——等值
 * 短路（数据未变不 setState）时界面零变化，用户只能判定「按钮没用」。
 *
 * 唯一真源：所有刷新按钮经本 helper 接入。先执行真实刷新任务，成功后推一条
 * 瞬时 toast「已刷新 · <作用域>」；失败原样抛出，由各域既有错误通道呈现
 * （helper 不吞错、不重复造错误内容，遵守 BUG-975）。
 */
import { t } from '../i18n'
import { useStore } from '../store/useStore'

/** 刷新成功反馈的存活时长：够看清，又不常驻干扰（BUG-1054 瞬时通知）。 */
const REFRESH_TOAST_TTL_MS = 2600

/**
 * 执行刷新动作并给出统一可见反馈。
 *
 * @param scope 作用域名（如「缓存」「转码」），只用于反馈文案，不参与逻辑。
 * @param task  真实刷新动作（请求 / 失效 / 重取），返回 Promise 或同步值均可。
 * @returns task 的返回值，便于调用方需要结果时使用。
 */
export async function refreshWithFeedback<T>(
  scope: string,
  task: () => T | Promise<T>,
): Promise<T> {
  const result = await task()
  useStore.getState().pushNotification({
    id: `refresh:${scope}`,
    kind: 'success',
    message: `${t('common.refreshed')} · ${scope}`,
    ttl: REFRESH_TOAST_TTL_MS,
  })
  return result
}
