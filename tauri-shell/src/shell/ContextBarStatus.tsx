// DEPRECATED — BUG-794 (2026-11-04)
//
// 顶栏状态监控（连接态灯 / SpeedChip 聚合速度 / ActiveCount 进行中数）已全部撤除。
// 用户裁定「状态监控只在底栏，上面只允许按钮、标题、输入框」；状态监控的唯一
// 呈现位置现为 `<footer data-testid="statusbar">`（tauri-shell/src/shell/MainLayout.tsx），
// 其 statusbar-conn 与 selectActiveSpeedLabel 仍照常工作。
//
// 本文件不再导出任何组件、不再渲染任何状态读数，仅作为 BUG-083 / BUG-087 /
// BUG-164 / BUG-169 历史验收证据的可核路径锚点保留（check-bugs.py 要求证据路径
// 换台机器仍存在）。新代码禁止 import 本文件；顶栏只放标题 / 按钮 / 输入框。
export {}
