//! orig-tg 路由装配（BUG-805 / D2-B）。
//!
//! TG 插件现在**只注册自己的端点**：登录、会话、频道、下载、监控、工具与文件浏览。
//! 媒体库 `/api/media/*` 的注册表已整体迁到 `orig-daemon/src/routes.rs`，
//! handler 实体在共享 crate `orig-media::routes`；TG 进程被 kill 不影响媒体库。
//! `/api/cache/*` 仍是 TG 下载任务队列，保留在 TG 侧（见 BUG-807 遗留项）。

use std::sync::Arc;

use axum::routing::get;
use axum::Router;
use orig_media::state::AppState;

pub use orig_media::routes::{
    configure_delivery_loopback_only, spawn_cache_task, spawn_dialog_scan,
    spawn_transcode_repair_loop,
};

pub fn router(state: Arc<AppState>) -> axum::Router {
    Router::new()
        .route("/", get(orig_media::routes::debug_page))
        .route("/debug", get(orig_media::routes::debug_page))
        .route("/health", get(orig_media::routes::health))
        .route("/api/tg/session", get(orig_media::routes::session))
        .route("/api/tg/start", axum::routing::post(orig_media::routes::start))
        .route("/api/tg/code", axum::routing::post(orig_media::routes::code))
        .route("/api/tg/logs", get(orig_media::routes::logs))
        .route("/api/tg/diag", get(orig_media::routes::diag))
        .route("/api/tg/dialogs", get(orig_media::routes::dialogs))
        .route("/api/tg/folders", get(orig_media::routes::folders))
        // BUG-544-B：t.me 帖子链接 → 应用内引用卡片所需的事实（解不出返回 null）。
        .route("/api/tg/link", get(orig_media::routes::link_preview))
        .route("/api/tg/thumb/:chat_id/:message_id", get(orig_media::routes::thumb))
        .route("/api/tg/file/:chat_id/:message_id", get(orig_media::routes::media_file))
        .route("/api/tg/local/:chat_id/:message_id", get(orig_media::routes::local_file))
        // 修 C1（BUG-051）：旧 clear_cache 只清 dialog 列表缓存，名不副实。
        // 现指向真正的清缓存实现（只删下载目录内的字节，条目保留）。
        // 兼容别名：旧前端仍走这里。无参请求 = `scope=all`（见 `cache::clear`）。
        .route("/api/tg/cache/clear", axum::routing::post(orig_media::cache::clear))
        // 缓存任务（服务端任务态）：入队/查询/取消。任务不绑请求生命周期，刷新即丢的根治。
        .route(
            "/api/tg/cache/tasks",
            get(orig_media::routes::list_cache_tasks).post(orig_media::routes::enqueue_cache_task),
        )
        // 全量任务列表 + 状态计数（缓存管理面板）。与上面单结果契约并存，
        // 管理面板低频拉取，不参与 1s 轮询（BUG-027 的轮询三律不受影响）。
        .route("/api/tg/cache/tasks/all", get(orig_media::routes::list_all_cache_tasks))
        // BUG-279：按条目（chat:msg）查其缓存任务态，媒体库未缓存条目展示用。
        // 必须放在 `:id` 之前（静态段优先于动态段）。
        .route(
            "/api/tg/cache/tasks/by-item",
            get(orig_media::routes::cache_task_by_item),
        )
        .route(
            "/api/tg/cache/tasks/:id",
            get(orig_media::routes::cache_task_by_id).delete(orig_media::routes::cancel_cache_task_route),
        )
        // D22-A②（BUG-296）：任务级组清单 —— 序号全集 + 每条状态（已编入/已登记未编入/无条目）
        // + 真缺口。**派生读**，不新建业务表、不写库。
        .route(
            "/api/tg/cache/tasks/:id/items",
            get(orig_media::routes::cache_task_items),
        )
        // BUG-277：队列优先级（置顶 / 取消置顶）。单条走 `:id`，**批量走同一个动词
        // 的静态段**（body `{ids:[…]}`）——多选置顶必须一个请求完成，
        // 禁止前端循环调单条（BUG-249 先例）。实现在 `cache::`。
        .route(
            "/api/tg/cache/tasks/:id/priority",
            axum::routing::post(orig_media::cache::set_task_priority),
        )
        .route(
            "/api/tg/cache/tasks/priority",
            axum::routing::post(orig_media::cache::set_tasks_priority),
        )
        .route("/api/tg/messages/:chat_id", get(orig_media::routes::messages))
        /*
         * BUG-646：定点取单条消息。
         *
         * 媒体库「在 TG 中查看」走的是**本地消息库**（监控存量的那一段历史），
         * 三个月前入库的视频不在可加载范围内 ⇒ 翻页翻到预算尽也找不到，
         * 用户看到「未能在 TG 面板定位到对应的来源消息」。数据老不是错误，
         * 真正的问题是我们**只会逐页翻**。这条端点按 id 定点取一次（1 个 RPC），
         * 与历史深度无关。
         */
        .route("/api/tg/message/:chat_id/:message_id", get(orig_media::routes::message_by_id))
        .route("/api/tg/download/:chat_id/:message_id", axum::routing::post(orig_media::routes::download))
        .route(
            "/api/tg/monitor/channels",
            get(orig_media::routes::list_monitor_channels).post(orig_media::routes::add_monitor_channel),
        )
        .route(
            "/api/tg/monitor/channels/:id",
            axum::routing::patch(orig_media::routes::set_monitor_ingest_target).delete(orig_media::routes::remove_monitor_channel),
        )
        // 历史回溯（2026-10-22 用户第 2 点）：设定目标日期 / 取消。
        // 「开始」= 写游标 + 立刻翻一页（用户点了要马上看到有东西进库，
        // 否则「按钮像没生效」——BUG-327「存在≠可用」的同一个坑）。
        .route(
            "/api/tg/monitor/backfill",
            axum::routing::post(orig_media::routes::start_monitor_backfill),
        )
        .route(
            "/api/tg/monitor/backfill/:id",
            axum::routing::delete(orig_media::routes::cancel_monitor_backfill),
        )
        // 「点开频道」= 已读游标推到最新（未读计数归零）。
        .route(
            "/api/tg/monitor/channels/:id/read",
            axum::routing::post(orig_media::routes::mark_monitor_channel_read),
        )
        // BUG-1251 ③：暂停/恢复 = 退出/回到同步集，不删订阅关系与游标。
        .route(
            "/api/tg/monitor/channels/:id/pause",
            axum::routing::post(orig_media::routes::set_monitor_paused),
        )
        // BUG-1292：全量「从此重新统计」= 各频道统计起点推到库内最新，历史欠账销账。
        .route(
            "/api/tg/monitor/stat-reset",
            axum::routing::post(orig_media::routes::reset_monitor_stat_origin),
        )
        // 文字筛选规则（每条 = 一条虚拟监控，用户 2026-10-19 裁定）。
        .route(
            "/api/tg/monitor/filters",
            get(orig_media::routes::list_monitor_filters).post(orig_media::routes::add_monitor_filter),
        )
        .route(
            "/api/tg/monitor/filters/:id",
            axum::routing::delete(orig_media::routes::remove_monitor_filter).patch(orig_media::routes::update_monitor_filter),
        )
        .route(
            "/api/tg/monitor/filters/:id/read",
            axum::routing::post(orig_media::routes::mark_monitor_filter_read),
        )
        /*
         * BUG-649：「这部片子更新完了」/「重新开始」。
         * 一个动词一个端点：`done` 是这条规则的一个状态位，不走 PATCH 全量更新
         * （全量更新会让「只改完成态」变成「必须把 label/keyword 一起回传」）。
         */
        .route(
            "/api/tg/monitor/filters/:id/done",
            axum::routing::post(orig_media::routes::mark_monitor_filter_done),
        )
        .route(
            "/api/tg/monitor/filters/:id/messages",
            get(orig_media::routes::monitor_filter_messages),
        )
        .route(
            "/api/tg/monitor/probe",
            axum::routing::post(orig_media::routes::probe_tg_media),
        )
        .route(
            "/api/tg/monitor/probe/cancel",
            axum::routing::post(orig_media::routes::probe_tg_media_cancel),
        )
        .route("/api/tg/monitor/messages", get(orig_media::routes::monitor_messages))
        .route("/api/tg/monitor/search", get(orig_media::routes::monitor_search))
        .route("/api/tg/monitor/sync", axum::routing::post(orig_media::routes::monitor_sync))
        .route("/api/tg/stored", get(orig_media::routes::stored))
        .route(
            "/api/tg/stored/:channel_id/:message_id",
            axum::routing::delete(orig_media::routes::clear_stored),
        )
        .route("/api/tg/downloaded/:chat_id", get(orig_media::routes::downloaded_map))
        .route("/api/tg/config", get(orig_media::routes::get_config).put(orig_media::routes::put_config))
        // BUG-579（ELT-T06）：组件运行时设置 + 能力探测（S-F1/S-F2）。
        .route("/api/tools", get(orig_media::routes::get_tools))
        .route("/api/tools/ffmpeg", axum::routing::put(orig_media::routes::put_ffmpeg_settings))
        .route("/api/tools/ytdlp", axum::routing::put(orig_media::routes::put_ytdlp_settings))
        // BUG-562（ELT-T08）：fetcher 调用点 —— 页面 URL → 直链（daemon 阶段 B 调用）。
        .route("/api/tools/ytdlp/resolve", axum::routing::post(orig_media::routes::post_ytdlp_resolve))
        // BUG-581：受管安装（点击安装 → 自动下载 → 落位解析链第 4 位）。
        .route(
            "/api/tools/:id/install",
            get(orig_media::routes::get_tool_install).post(orig_media::routes::start_tool_install),
        )
        // ---- 受管根（管理多根，BUG-323 续 / 用户 2026-10-16）----
        // 下载模块单根（download_dir）不变；以下端点服务于「管理」模块的受管根之并集。
        .route(
            "/api/fs/roots",
            get(orig_media::routes::list_managed_roots)
                .post(orig_media::routes::add_managed_root)
                .delete(orig_media::routes::remove_managed_root),
        )
        .route("/api/fs/roots/primary", axum::routing::post(orig_media::routes::set_primary_managed_root))
        .route("/api/fs/list", get(orig_media::routes::list_fs_dir))
        // ---- 媒体资料库（内容 / 剧集 / 标签）----
        .merge(orig_media::cache::router())
        .with_state(state)
}
