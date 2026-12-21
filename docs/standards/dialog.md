---
status: active
scope: tauri-shell（所有 Dialog / Drawer / 浮层）
date: 2026-11-02
enforced-by: 共享原语 `components/ui/*` + 门禁 `scripts/verify_dialog_dismiss.py`
---

# 浮层关闭契约（对话框 / 抽屉）

> 立项原因（用户 2026-11-02）：「缓存入库 点击框外被意外关闭,这个是回退错误.
> 标准强调禁止任何弹窗点击框外关闭. 这是强制性的. 当前依然大量存在这种违反BUG」
>
> 实测：全仓 `fixed inset-0` 遮罩里 **21 处**把「点遮罩」绑成关闭（BUG-666 §2 清单），
> 其中 **19 处连 Esc 都没有** —— 也就是说这些浮层的主要关闭方式，就是「不小心点到外面」。

## D1 禁止点击框外关闭（强制）

遮罩只做**阻挡**（吃掉点击，防止误操作底下的界面），**不做关闭**。

```tsx
// ❌ 禁止
<div className="fixed inset-0 …" onClick={onClose}>
// ✅ 唯一写法
<div className="fixed inset-0 …" onMouseDown={(e) => e.stopPropagation()}>
```

理由不是审美，是**代价不对称**：关闭是 0 成本的一次误触，被丢弃的是用户刚输入的内容
（缓存入库的标题、条目的标签、剧集信息）。把 0 成本动作绑在整屏最容易误触的区域上，
等于用概率换数据丢失。

## D2 必须 Esc 可关

键盘用户与「鼠标停在屏幕中央」的常规路径都要有出口。`Esc` 处理写在浮层自身：

```tsx
useEffect(() => {
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}, [onClose])
```

`onClose` 必须是稳定引用（`useCallback` / 父层恒定），否则每次渲染重挂监听。

## D3 必须有可见的显式关闭控件

- 每个浮层**有且只有一个关闭语义控件**：`DialogShell` 内置头部右端 `✕`（`ghost` 纯图标 + `aria-label="关闭 <title>"`，为 `buttons.md` §3「必须有可见文字 + 边框」的唯一显式例外）；
- 表单/确认类浮层可在底部右侧再放「取消」（`outline`）作为显式退出；`✕` 与「取消」语义同源（都放弃并关闭），**不视为重复入口**（本条为 `context-actions.md` A2 的显式豁免）；
- **禁止**在内容区再放文字「关闭」「返回」等与 `✕` 同义的第二个关闭控件（旧实现 `item-detail-close` 属违规，已删）；纯展示/只读浮层只保留 `✕`。

## D4 有未保存修改时，关闭前必须确认

判据：浮层内存在用户可编辑且**不即时落库**的字段 ⇒ 关闭路径必须走确认（「放弃修改？」），
或在头部常驻「未保存」标记 + 主按钮「保存」。二者选一，不允许「静默丢弃」。

即时落库的字段（如开关类，改了就写）不算未保存 —— 这类浮层不需要 D4。

## D5 破坏性动作在浮层内的位置

- 删除类主按钮放**底部右侧**（与主按钮同侧），不与「取消」交换位置；
- 不允许「打开即执行」：任何删除都必须有一次显式确认（可以是同一浮层里的二次点击态）。

## D6 门禁

`python scripts/verify_dialog_dismiss.py`：

- `fixed inset-0` 容器上出现触发关闭的 `onClick` ⇒ **ERROR**（含文件:行）；
- 同文件无 `Escape` 处理 ⇒ **WARN**（提示补 D2）；
- 退出码非 0 即不合格。存量 21 处按 `BUG-666` §5.2 分批清零，
  每批 ≤ 5 文件（`ui-change-protocol.md` P2）。

## D7 三段式高度契约（2026-11-30 M6 补订）

凡弹窗内容可能超过视口高度（表单、列表、批量编排等），面板必须是三段式：

- 面板自身 `max-h` + `flex flex-col overflow-hidden`；
- header `shrink-0`，不含可变高度列表；
- body 是**唯一**滚动体：`min-h-0 flex-1 overflow-y-auto`；
- footer `shrink-0`，主按钮恒在视口内，不随 body 滚动消失。

判据：1200×780 下打开最长内容夹具，`elementFromPoint` 命中底部主按钮；滚动 body 后 footer `top` 不变。
去掉任一约束导致底栏被裁即 FAIL（BUG-900 / BUG-1201 M6-1）。

## D8 与其它标准的关系

- 几何（尺寸/居中/内边距）：`style.md` + BUG-321 的 dialog 几何门禁；
- 术语：浮层只有三个词 —— 对话框（Dialog）/ 抽屉（Drawer）/ 吐司（Toast），见 `ui-regions.md` §3；
- 标题与动作的层级：`page-structure-standard.md`（浮层内的标题行同样适用「标题优先、动作 ≤ 1」）。
