import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
// 入口相对本配置文件定位，不依赖 cwd（vite build / tauri build 的 cwd 可能不同）。
const rootDir = dirname(fileURLToPath(import.meta.url));

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],

  // BUG-1045 B：访客站由 WEB 前端同一套构建产物渲染。多入口保证 `npm run build`
  // 同时产出 index.html（本机管理端）与 guest.html（局域网访客页），二者共用
  // React 依赖与 styles.css，daemon 不再内嵌任何 HTML。
  build: {
    rollupOptions: {
      input: {
        main: resolve(rootDir, "index.html"),
        guest: resolve(rootDir, "guest.html"),
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 5180,
    strictPort: true,
    host: host || true,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 5181,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
