import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { applyTheme, useStore } from "./store/useStore";
import { applyLanguage } from "./i18n";
import { initAppTrace } from "./lib/appTrace";
import "./styles.css";

// BUG-627：崩溃留痕必须在 React 之前装好 —— 启动阶段就崩（含 WebView2 环境问题）
// 也要留下「上次会话异常结束」这条记录，否则日志里永远只有正常退出的样子。
initAppTrace();

// 启动即应用持久化主题（含 system 跟随），避免闪烁
applyTheme(useStore.getState().settings.theme);
// 同步界面语言到 <html lang>
applyLanguage();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
