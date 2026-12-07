//! Telegram 登录状态机与客户端抽象。
//!
//! `State` 类型包裹实际 MTProto 会话，骨架阶段先定义清晰的登录状态转移与
//! `Client` trait，后续接入 grammers 客户端（见 `grammers.rs`）时无需改路由层。
//!
//! 状态机（对齐 Telegram 用户账号登录流程）：
//!   Anonymous
//!     → start(phone) 发送验证码
//!   CodeRequired(phone)
//!     → submit_code(code)
//!       → 若账号开启两步验证
//!   PasswordRequired(phone) → submit_password(password)
//!     → Authorized(user_id, phone)

use std::pin::Pin;
use std::time::{SystemTime, UNIX_EPOCH};

use futures::Stream;
use serde::{Deserialize, Serialize};

/// 会话当前阶段（对前端可序列化展示）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum LoginPhase {
    /// 未登录。
    Anonymous,
    /// 已发送验证码，等待短信/App 验证码。
    CodeRequired,
    /// 账号开启两步验证，等待 2FA 密码。
    PasswordRequired,
    /// 已登录。
    Authorized,
}

/// 会话状态快照（HTTP 响应体）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionView {
    #[serde(rename = "phase")]
    pub phase: LoginPhase,
    #[serde(rename = "phone", skip_serializing_if = "Option::is_none")]
    pub phone: Option<String>,
    #[serde(rename = "user_id", skip_serializing_if = "Option::is_none")]
    pub user_id: Option<i64>,
}

/// 订阅频道/会话的轻量元数据（枚举 + 频道本地索引的公共 DTO）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Channel {
    pub id: i64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    /// 频道归属的分组标题（按 TG 自定义分组划分；未归组则为 None）。
    #[serde(rename = "folder", skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// 是否被用户在 Telegram 中置顶（BUG-192）。落库后驱动列表优先排序 + 前端角标。
    #[serde(default)]
    pub pinned: bool,
}

impl Channel {
    /// BUG-194：返回一份**展示名永不为空**的副本，供写入 `dialog_cache`。
    ///
    /// 写入路径（`upsert_dialog`）统一走这里，使「库里不存在空标题行」成为
    /// 存储层不变量 —— 无论标题来自 grammers 枚举、mock 还是将来的调用方。
    pub fn identified(mut self) -> Self {
        self.title = identified_title(&self.title, self.id);
        self
    }
}

/// BUG-194：`peer.name()` 解析不到名字时的**可辨识**兜底名。
///
/// 刻意**只陈述已知事实**：不写「已删除账户」这类断言，因为
/// `grammers` 明确说明 `name()` 为 `None` 有多种成因（peer 不可访问、
/// 账号已删除、**或者此前根本没收到过这个名字**）。断言一个未经证实的成因，
/// 与 BUG-194 要修的「把『未知』降级成『空』」是同一类错误。
///
/// 带 id 是必须的：实测 158 条无名会话里若全部标成同一个「已删除账户」，
/// 用户依旧无法分辨（doc 验收要求「每个条目都有可辨识的展示文本」）。
/// id 取正负与 Bot API 约定一致（正 = 用户，负 = 群组/频道）。
pub fn unnamed_dialog_title(id: i64) -> String {
    if id > 0 {
        format!("用户 {id}（无名称）")
    } else {
        format!("群组/频道 {id}（无名称）")
    }
}

/// BUG-194：把一个可能为空的标题收敛成**永不为空**且按 id 可辨识的展示名。
///
/// 非空白标题**原样返回**（仅用 `trim` 判定是否为空，不改写既有 363 条
/// 有名会话，避免顺带改动无关数据）。
pub fn identified_title(raw: &str, id: i64) -> String {
    if raw.trim().is_empty() {
        unnamed_dialog_title(id)
    } else {
        raw.to_string()
    }
}

/// BUG-194：枚举期入口 —— 把 `peer.name()` 的 `Option` 直接收敛成展示名，
/// 杜绝调用方再写 `unwrap_or_default()` 把「未知」降级成「空」。
pub fn dialog_display_title(peer_name: Option<&str>, id: i64) -> String {
    identified_title(peer_name.unwrap_or_default(), id)
}

/// TG 自定义分组（DialogFilter）的公共 DTO，用于前端分组筛选。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Folder {
    pub id: i32,
    pub title: String,
    #[serde(rename = "channelIds", skip_serializing_if = "Vec::is_empty")]
    pub channel_ids: Vec<i64>,
}

/// 频道内一条媒体消息的摘要（历史拉取公共 DTO）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItem {
    pub id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(rename = "mimeType", skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(rename = "size", skip_serializing_if = "Option::is_none")]
    pub size: Option<i64>,
    /// 媒体类型：`photo` | `video` | `audio` | `file`；非媒体消息为 None。
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    /// 文档文件名（仅 Document 且 name 非空时给出）。
    #[serde(rename = "fileName", skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    /// 消息时间（epoch 秒）。
    #[serde(rename = "date", skip_serializing_if = "Option::is_none")]
    pub date: Option<i64>,
    /// 媒体时长（秒；视频/音频才有，取自 TG 文档属性，v0.4.1）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<i64>,
    /// TG 相册分组 id（同一相册的多条媒体共享同值，v0.4.2；单发媒体为 None）。
    /// BUG-345：group_id ~1.4e16 > JS 2^53，number 过 JSON 界会被前端丢精度
    /// （活库 62/70 个组键任务被污染）⇒ 过界走字符串，见 `store::serialize_group_id_opt`。
    #[serde(
        rename = "groupId",
        skip_serializing_if = "Option::is_none",
        serialize_with = "crate::store::serialize_group_id_opt"
    )]
    pub group_id: Option<i64>,
    /// 画面宽（像素；视频 `DocumentAttributeVideo.w` / 图片 `ImageSize.w`）。
    ///
    /// BUG-113：质量维度此前全库为空（715/715 条 `width IS NULL`）——
    /// 「哪个源更清晰」于是只能按到达先后排。TG 消息属性里本来就有分辨率，
    /// 缺的是**没同步**。这里带上它，入库那一刻就有据可依。
    #[serde(rename = "width", skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    /// 画面高（像素）。
    #[serde(rename = "height", skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
    /// 是否含可在线流式播放/预览的媒体。
    #[serde(rename = "hasMedia")]
    pub has_media: bool,
}

/// 轻量缩略图（列表海报用）。缩略图体积小（通常 < 100KB），整段字节进内存返回。
#[derive(Debug, Clone)]
pub struct Thumbnail {
    /// 缩略图 content-type（Telegram 缩略图统一为 `image/jpeg`）。
    pub content_type: String,
    /// 缩略图原始字节。
    pub bytes: Vec<u8>,
}

/// `t.me` 帖子链接的解析结果（BUG-544-B）。
///
/// 为什么需要它：消息正文里出现的 `https://t.me/<user>/<id>` 目前只当纯文本渲染，
/// 用户看不到被引用的那条内容（「这种链接内容能不能实现详情嵌入？和普通内容一样显示？」）。
/// 本结构是「把链接变成应用内卡片」所需的全部事实，**不含渲染决定**：
/// 卡片长什么样、要不要标「链接」、点击跳到哪，都由前端按标准渲染。
#[derive(Debug, Clone, Serialize)]
pub struct LinkPreview {
    /// 被引用消息所在会话（Bot API 对话 id 空间）。
    ///
    /// 前端拿它拼 `/api/tg/thumb/:chat_id/:message_id` —— 因此后端解析成功后
    /// 必须把该 peer 放进 `peer_cache`，否则缩略图会因 `resolve_peer` 未命中而 404。
    #[serde(rename = "chatId")]
    pub chat_id: i64,
    /// 被引用消息 id。
    #[serde(rename = "messageId")]
    pub message_id: i64,
    /// 会话标题（频道名 / 群名）；解不到时为空串，前端降级显示 `@username`。
    pub title: String,
    pub username: Option<String>,
    /// 被引用消息本体：媒体元数据 + 正文。纯文本消息 `hasMedia = false`。
    pub item: MediaItem,
    /// 是否可能取到缩略图（前端据此决定先请求还是直接给占位）。
    #[serde(rename = "hasThumb")]
    pub has_thumb: bool,
    /// 规范化后的原链接（`https://t.me/<user>/<id>`），供「打开原链接」使用。
    pub url: String,
    /// BUG-1003 P1-①：被引用帖子所属相册的**全体成员**（含被引用这条本身）。
    /// 仅当被引用消息带 `group_id` 且窗口内确有 ≥2 条同组时才填；否则 `None`，
    /// 前端据此只给单条入库（不假装有组）。解不出时同样是 `None`（`link_preview` 已降级）。
    #[serde(rename = "album", skip_serializing_if = "Option::is_none")]
    pub album: Option<Vec<MediaItem>>,
}

/// BUG-1269：正文里可解析的 `t.me/<username>/<id>` 深链。
///
/// 与 `TgClient::link_preview` 的形状边界逐字对齐：只认公开频道/用户的
/// `<username>/<消息号>`；`t.me/c/...`（私有频道缺 access_hash）、`t.me/s/...`
/// （预览页）、邀请链接与 `?start=` bot 链接都**不算深链**。这样自动归档
/// 只需在 `has_media=false` 的消息里对这一小类开例外，普通纯文本继续被
/// BUG-726 门禁拦住。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TmeDeepLink {
    pub username: String,
    pub message_id: i64,
    /// 规范化链接，直接喂 `TgClient::link_preview`。
    pub url: String,
}

/// 取正文里第一条可解析的 t.me 深链；没有就返回 `None`。
pub fn first_tme_deep_link(text: &str) -> Option<TmeDeepLink> {
    let lower = text.to_ascii_lowercase();
    // 长的放前面，避免 `telegram.me/` 被 `t.me/` 的短匹配抢先。
    let markers = ["telegram.me/", "t.me/"];
    let mut from = 0usize;
    while from < lower.len() {
        let mut best: Option<(usize, usize)> = None;
        for marker in markers {
            if let Some(rel) = lower[from..].find(marker) {
                let pos = from + rel;
                if best.map(|(p, _)| pos < p).unwrap_or(true) {
                    best = Some((pos, marker.len()));
                }
            }
        }
        let (pos, mlen) = best?;
        let after = pos + mlen;
        // 前面若紧贴字母/数字/下划线/连字符，说明是 `xt.me/...` 之类的伪域名。
        let boundary_ok = pos == 0 || {
            let c = text.as_bytes()[pos - 1];
            !(c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        };
        if boundary_ok {
            if let Some(link) = parse_tme_deep_link_tail(&text[after..]) {
                return Some(link);
            }
        }
        from = after;
    }
    None
}

fn parse_tme_deep_link_tail(rest: &str) -> Option<TmeDeepLink> {
    let mut parts = rest.splitn(2, '/');
    let username = parts.next()?.trim();
    let tail = parts.next()?;
    if username.len() < 2 || username.len() > 32 {
        return None;
    }
    if !username
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || c == b'_')
    {
        return None;
    }
    // 私有频道 / 预览页 / 邀请与 sticker 快捷路径都不是「帖子深链」。
    if matches!(
        username.to_ascii_lowercase().as_str(),
        "c" | "s" | "joinchat" | "addstickers"
    ) {
        return None;
    }
    let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() || digits.len() > 10 {
        return None;
    }
    let id: i64 = digits.parse().ok()?;
    if id <= 0 || id > i32::MAX as i64 {
        return None;
    }
    Some(TmeDeepLink {
        username: username.to_string(),
        message_id: id,
        url: format!("https://t.me/{username}/{id}"),
    })
}

/// 一次媒体下载的落盘结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadOutcome {
    /// 消息 id。
    #[serde(rename = "messageId")]
    pub message_id: i64,
    /// 最终落盘路径（绝对路径）。
    #[serde(rename = "path")]
    pub path: String,
    /// 实际写盘字节数。
    #[serde(rename = "bytes")]
    pub bytes: u64,
    /// 内容 SHA-256（64 位小写 hex，D24-A / BUG-309）：落盘时**流式**算出，
    /// 是内容寻址与引用计数的键。`None` = 未算（mock / 旧调用点）。
    #[serde(rename = "contentHash", skip_serializing_if = "Option::is_none", default)]
    pub content_hash: Option<String>,
    /// 是否命中去重：`true` 表示同 hash 的 blob 已存在，本次未重复写字节
    /// （临时文件已删，`path` 指向**既有** blob）。
    #[serde(default)]
    pub dedup: bool,
}

/// HTTP `Range` 头的解析产物（`bytes` 单位，未解析到合法区间时传 `None` 表示整段）。
#[derive(Debug, Clone, Copy)]
pub enum MediaRange {
    /// `bytes=start-`：从 `start` 读到文件末尾。
    Open(u64),
    /// `bytes=start-end`：闭区间，`end` 为含在内的末字节。
    Closed(u64, u64),
    /// `bytes=-N`：文件末尾的 N 字节（需要先知道 total 才能换算 start）。
    Tail(u64),
}

/// 媒体流式响应（供 HTTP Body 直接透传，不整段收进内存）。
pub struct MediaStream {
    /// 媒体 content-type（如 `video/mp4`）。
    pub content_type: String,
    /// 媒体总字节数（未知时为 None）。
    pub total_size: Option<u64>,
    /// 实际响应的起始字节（含）。
    pub start: u64,
    /// 实际响应的结束字节（含）。
    pub end: u64,
    /// 按需流式产出的字节块流（每项一块，直接喂给 `Body::from_stream`）。
    pub body: Pin<Box<dyn Stream<Item = Result<Vec<u8>, std::io::Error>> + Send>>,
}

/// 下载字节进度句柄（BUG-181）：`download()` 实现方在每个非空 chunk 落盘前累加
/// `bytes`、在总量可知时设置 `total`。调用方（缓存 worker）把它接到 AppState 的
/// 原子上，任务端点序列化时注入 `itemBytes`/`itemBytesTotal` —— 条目内的下载
/// 不再是 UI 上的冻结态（一条 200MB 视频以 0.7MB/s 下载约 5 分钟，此前该窗口
/// 内 `done` 计数纹丝不动，对用户完全等价于「系统死了」）。
///
/// 字段全是 `Arc<AtomicU64>`：句柄可 Clone 进 worker 与序列化方，无锁累加。
///
/// `last_ms`（BUG-221）：**字节最后一次推进**的墙钟时刻（ms epoch，0 = 尚无推进）。
/// 它只在 `add_bytes` 里随字节一起更新（单一真源），因此「有字节、但很久没再涨」
/// 与「正在跑」在服务端就是可区分的两件事 —— 没有它，前端只能拿
/// `cache_task.updated_at`（只在消息边界写）去猜，大文件下载期间那个值天然不动，
/// 用户据此只能判定「卡住了」。
#[derive(Clone, Default)]
pub struct DownloadProgress {
    pub bytes: std::sync::Arc<std::sync::atomic::AtomicU64>,
    pub total: std::sync::Arc<std::sync::atomic::AtomicU64>,
    pub last_ms: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

/// 当前墙钟（ms epoch）；取不到（时钟早于 epoch）时为 0 —— 宁可「未知」也不假造。
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl DownloadProgress {
    pub fn set_total(&self, total: u64) {
        self.total
            .store(total, std::sync::atomic::Ordering::Relaxed);
    }
    /// 以「已落盘字节」为起点重置进度计数（BUG-943）。
    ///
    /// 断点续传/重试时 `.part` 已含 `resume_from` 字节，下载只拉取剩余区间；
    /// 若不把 `bytes` 预置为 `resume_from`，UI 进度会从 0 重新计数，
    /// 与「盘上已有数据」自相矛盾（用户观感即「续传无效、从头再来」）。
    pub fn set_bytes(&self, n: u64) {
        self.bytes.store(n, std::sync::atomic::Ordering::Relaxed);
        // 预置也算一次有效推进：避免重试瞬间被停滞判据误判为「卡住」。
        if n > 0 {
            self.last_ms
                .store(now_ms(), std::sync::atomic::Ordering::Relaxed);
        }
    }
    pub fn add_bytes(&self, n: u64) {
        self.bytes
            .fetch_add(n, std::sync::atomic::Ordering::Relaxed);
        // 只有**真的推进**才刷新心跳：空 chunk（n == 0）不构成进展，
        // 否则「零字节空转」会被当成「刚动过」，停滞判据失效。
        if n > 0 {
            self.last_ms
                .store(now_ms(), std::sync::atomic::Ordering::Relaxed);
        }
    }
    pub fn reset(&self) {
        self.bytes.store(0, std::sync::atomic::Ordering::Relaxed);
        self.total.store(0, std::sync::atomic::Ordering::Relaxed);
        // 新条目尚无推进 ⇒ 心跳未知（0）。写成 now() 会让「排队后刚开流、一个字节
        // 都还没到」被算成「刚推进过」，停滞判据就被推迟了一次假心跳。
        self.last_ms.store(0, std::sync::atomic::Ordering::Relaxed);
    }
    pub fn load(&self) -> (u64, u64) {
        (
            self.bytes.load(std::sync::atomic::Ordering::Relaxed),
            self.total.load(std::sync::atomic::Ordering::Relaxed),
        )
    }
    /// 字节 + 总量 + 最后推进时刻（`BUG-221`）。`last_ms == 0` 表示尚无推进。
    pub fn load_with_at(&self) -> (u64, u64, u64) {
        let (bytes, total) = self.load();
        (
            bytes,
            total,
            self.last_ms.load(std::sync::atomic::Ordering::Relaxed),
        )
    }
}

/// 单条目下载限额（BUG-271）。
///
/// 两个阈值治**两种病**，刻意并存、不得合并成一个判定——合并会把「慢」误判成「死」：
///
/// - [`DownloadLimits::idle`]（空闲，默认 90s）：治「**死**」。TCP 半死/代理断流时
///   range 流的 `next()` 永不返回，没有它 worker 卡死在条目内。判据是「无字节间隔」，
///   任何非空 chunk 重置计时。
/// - [`DownloadLimits::wall`]（墙钟，默认 30min）：治「**慢**」。空闲计时对
///   「每 89s 来一小块」的流**永不触发**（chunk 到达即重置）——连接活着、字节极慢，
///   队首被无限期占住。墙钟是总时长死线，与 chunk 到达无关。
///
/// 取值链（照 `resolve_cache_dir` 先例）：DB `app_setting` > config(env) > 默认。
/// 「请求」档不适用：限额在缓存 worker 内解析，那里没有 HTTP 请求上下文。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadLimits {
    /// 空闲停滞上限：连续无字节超过该时长判「死」（治 BUG-257 前的卡死形态）。
    pub idle: std::time::Duration,
    /// 单条目墙钟上限：总耗时（与 chunk 到达无关）超过该时长判「慢」（BUG-271）。
    pub wall: std::time::Duration,
}

impl Default for DownloadLimits {
    fn default() -> Self {
        Self {
            // 90s：原 `grammers.rs` 硬编码值原样收编（治「死」的既定语义不变）。
            idle: std::time::Duration::from_secs(90),
            // 30min：BUG-271.md 的示例档。1MB/s 慢链 ≈ 1.8GB/条目；更大或更慢
            // 用 `download_item_max_secs` 设置上调。超限条目可重试且不弃单
            // （BUG-257 隔离通道），故误伤大文件的代价是「重跑该条」，不是丢任务。
            wall: std::time::Duration::from_secs(30 * 60),
        }
    }
}

/// 客户端抽象：路由层只依赖此 trait，具体实现可替换。
#[async_trait::async_trait]
pub trait Client: Send + Sync {
    /// 发起登录：发送验证码到 phone。返回下一步（值守 2FA 或 CodeRequired）。
    async fn start(&self, phone: &str) -> Result<LoginPhase, ClientError>;
    /// 提交短信/App 验证码。
    async fn submit_code(&self, phone: &str, code: &str) -> Result<LoginPhase, ClientError>;
    /// 提交两步验证密码（2FA）。
    async fn submit_password(&self, phone: &str, password: &str) -> Result<LoginPhase, ClientError>;
    /// 返回当前已登录会话快照（未登录返回 Anonymous）。
    async fn view(&self) -> SessionView;
    /// 枚举用户订阅的会话（频道/群组/私聊），含频道元数据（全量，供后台缓存扫描）。
    async fn dialogs(&self) -> Result<Vec<Channel>, ClientError>;
    /// 枚举用户自定义分组（DialogFilter），含每组归属的频道 id（Bot API 对话 id 空间）。
    async fn folders(&self) -> Result<Vec<Folder>, ClientError>;
    /// MTProto 发信链路是否仍然活着（BUG-106）。
    ///
    /// `false` = 链路已断：此后所有**实时** RPC 都会返回 `RequestError::Dropped`
    /// （原文 `request error: dropped (cancelled)`）。而只读本地库/会话文件的接口
    /// （如 `session` / `dialogs` 缓存）仍会正常返回 —— 这正是「全接口报绿、实际全残」
    /// 的成因。健康接口必须先看这个方法，不能只看会话授权态。
    ///
    /// 默认 `true`：mock / 无网实现不走真实 MTProto，不存在链路死亡问题。
    fn link_alive(&self) -> bool {
        true
    }
    /// 拉取指定会话的媒体历史（从新到旧），最多 `limit` 条**媒体消息**（纯文本跳过）。
    ///
    /// `before_id` 为历史游标（exclusive）：`Some(id)` 时只返回 message_id < id 的消息；
    /// `None` 时从最新开始。内部按需自动翻页直到取够媒体条数或无更多。
    async fn messages(
        &self,
        chat_id: i64,
        limit: u32,
        before_id: Option<i64>,
    ) -> Result<Vec<MediaItem>, ClientError>;
    /// 直接按 `message_id` 取**单条**媒体消息（BUG-646）。
    ///
    /// 为什么需要它：`messages` 只能从新到旧逐页翻，媒体库里那些「几个月前入库」的
    /// 条目要翻几百页历史才追得到 —— 这正是用户报的「视频跳转经常因为数据过老
    /// 跳转失败」。此接口是 O(1) 定点查询：命中返回那一条，消息已被删除
    /// （或根本没这个 id）返回 `Ok(None)`，非媒体消息同样 `Ok(None)`
    /// （调用方据此区分「消息不存在」与「取不到」）。
    async fn message_by_id(
        &self,
        chat_id: i64,
        message_id: i64,
    ) -> Result<Option<MediaItem>, ClientError> {
        // 默认「不支持定点取回」——只有**测试桩**走这里。真实客户端（`grammers.rs`）
        // 必须覆盖；`mock.rs` 也覆盖为「没有这条」（离线态下不可能有在线消息）。
        // 保留默认值是为了不让每个只关心其他方法的测试桩都被迫写一个空实现，
        // 代价是「新增客户端忘记覆盖 ⇒ 定点跳转退化为找不到」——由
        // `verify_locate_by_id_646.cjs` 的端到端判据兜住（真客户端必须返回消息）。
        let _ = (chat_id, message_id);
        Ok(None)
    }
    /// 获取指定会话中某条媒体消息的轻量缩略图（列表海报用，不落盘）。
    /// 无可用缩略图（非媒体/无 thumb）时返回 `Ok(None)`。
    async fn thumb(&self, chat_id: i64, message_id: i64) -> Result<Option<Thumbnail>, ClientError>;
    /// 获取指定会话中某条媒体消息的在线流（不落盘）。
    ///
    /// `range` 为解析后的字节区间：`Some` 时按区间局部拉取（206 Source），
    /// `None` 表示整段返回（200）。区间不可满足时返回 `ClientError::UnsatisfiableRange`。
    async fn media(
        &self,
        chat_id: i64,
        message_id: i64,
        range: Option<MediaRange>,
    ) -> Result<MediaStream, ClientError>;
    /// 将指定会话中某条媒体消息下载到 `dir`，返回落盘结果。
    ///
    /// `progress`（BUG-181）：`Some` 时实现方须按 chunk 累加字节并设置总量；
    /// `None`（在线投递等非缓存路径）不报进度。实现方**不得**因 progress 为 None 失败。
    async fn download(
        &self,
        chat_id: i64,
        message_id: i64,
        dir: &str,
        progress: Option<&DownloadProgress>,
    ) -> Result<DownloadOutcome, ClientError>;

    /// 同 [`Client::download`]，但携带**单条目下载限额**（BUG-271）。
    ///
    /// 提供默认实现（忽略限额、直通 [`Client::download`]）是刻意的：全库只有一个
    /// 生产调用点（缓存条目路径）需要限额，而 mock / 测试夹具 / 不可用客户端共 6 个
    /// 实现**不该**为 trait 签名变更买单。真实实现（GrammersClient）覆写本方法，
    /// 把 `idle` 交给其流循环；`wall` 由路由层围绕本调用整体计时（见
    /// `cache_one_bytes`）——两层各治一病，互不合并。
    async fn download_limited(
        &self,
        chat_id: i64,
        message_id: i64,
        dir: &str,
        progress: Option<&DownloadProgress>,
        limits: &DownloadLimits,
    ) -> Result<DownloadOutcome, ClientError> {
        let _ = limits;
        self.download(chat_id, message_id, dir, progress).await
    }
    /// 获取单条消息的媒体元数据（下载后回填入库用）。
    ///
    /// 消息不存在、拉取失败或非媒体消息时返回 `Ok(None)`，调用方回退为仅标记 downloaded。
    async fn message_meta(
        &self,
        chat_id: i64,
        message_id: i64,
    ) -> Result<Option<MediaItem>, ClientError>;

    /// BUG-706：取一条消息的 TG 文件唯一 id（`document.id()` / `photo.id()`）。
    ///
    /// 跨转发 / 跨会话不变，是「同一份上传对象」的凭据；缓存 worker 在下载前用它判重，
    /// 避免同一文件被转发到收藏后当作两条无关消息重复下载（实测同一张图被完整下载 18 遍）。
    /// 非媒体消息 / 拉取失败返回 `Ok(None)`。
    ///
    /// 默认返回 `Ok(None)`：mock / 不可用客户端等 8 个实现不该为这条新能力买单；
    /// 真实实现（`grammers::Client`）覆写，按消息实际媒体取 id。
    async fn message_file_uid(
        &self,
        _chat_id: i64,
        _message_id: i64,
    ) -> Result<Option<String>, ClientError> {
        let _ = (_chat_id, _message_id);
        Ok(None)
    }

    /// 解析 `t.me` 帖子链接，返回被引用消息的内容（BUG-544-B）。
    ///
    /// **默认返回 `Ok(None)`**：这是刻意的 —— mock / 不可用客户端共 6 个实现不该
    /// 为「一条新能力」买单，且「解析不出」在前端的语义是「降级为纯链接」，
    /// 与「实现不存在」表现一致。真实实现（`GrammersClient`）覆写。
    ///
    /// 约定：任何解不出的情况（不是 t.me 链接 / 私有频道 / 无权限 / 消息已删）
    /// 都返回 `Ok(None)`，**不报错** —— 一条链接解不出不该让整条消息渲染失败。
    async fn link_preview(&self, _url: &str) -> Result<Option<LinkPreview>, ClientError> {
        Ok(None)
    }
}

/// 登录流程错误。
#[derive(Debug, thiserror::Error)]
pub enum ClientError {
    #[error("client not initialized (missing api_id/api_hash)")]
    NotInitialized,
    /// TG 整体不可用（凭证缺失 / MTProto 连接失败）。
    ///
    /// 这是**显式错误态**：绝不允许用「返回合成数据的假客户端」替代（BUG-023）。
    /// 映射为 503 + 原因，使故障可见；调用方据此区分「依赖不可用」与「未登录」。
    #[error("telegram unavailable: {0}")]
    Unavailable(String),
    #[error("invalid code")]
    InvalidCode,
    #[error("wrong 2FA password")]
    InvalidPassword,
    #[error("media not found")]
    MediaNotFound,
    /// BUG-1199：peer 不在当前可枚举 dialogs（`resolve_peer` 失败）。
    /// 可行动指引 = 重登 / 换账号 / 重新订阅该频道；与「消息已删」是两种处置。
    /// Display 串内的机器 token 供前端 `classifyTgReason` 分型（原文不进界面）。
    #[error("tg_peer_unavailable: chat not in subscribed dialogs")]
    TgPeerUnavailable,
    /// BUG-1199：实时 TG 已无该消息（`get_messages_by_id` 无结果）—— 已删除或越界。
    /// 可行动指引 = 该来源已删除，勿重试；本地快照行应由 UI 标「TG 已不可取」。
    #[error("tg_message_unavailable: message deleted or out of history")]
    TgMessageUnavailable,
    /// BUG-1199：消息无媒体，或媒体类型不支持下载（`media()` 为空 / 类型未覆盖）。
    /// 可行动指引 = 非媒体，改走 `/images` 或忽略。
    #[error("tg_non_media: message has no downloadable media")]
    TgNonMedia,
    /// 请求的字节区间不可满足：`Option` 内为媒体总字节数（未知时为 None），对应 416。
    #[error("requested byte range not satisfiable")]
    UnsatisfiableRange(Option<u64>),
    #[error("phone required")]
    MissingPhone,
    #[error("network: {0}")]
    Network(String),
    #[error("{0}")]
    Other(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-1269：只认公开帖深链，普通文本与私有/邀请/预览链接一律不触发转换。
    #[test]
    fn first_tme_deep_link_scope_is_narrow_bug1269() {
        let cases = [
            ("https://t.me/mychannel/20945", Some(("mychannel", 20945i64))),
            ("http://www.t.me/mychannel/20945", Some(("mychannel", 20945))),
            ("t.me/mychannel/20945", Some(("mychannel", 20945))),
            ("看这个 https://telegram.me/mychannel/20945 谢谢", Some(("mychannel", 20945))),
            ("https://t.me/mychannel/20945?start=abc", Some(("mychannel", 20945))),
        ];
        for (text, want) in cases {
            let got = first_tme_deep_link(text);
            assert_eq!(
                got.as_ref().map(|l| (l.username.as_str(), l.message_id)),
                want,
                "深链解析漂移: {text}"
            );
            if let Some(link) = got {
                assert_eq!(link.url, format!("https://t.me/{}/{}", link.username, link.message_id));
            }
        }
        for text in [
            "普通文本没有链接",
            "https://t.me/mychannel",              // 只有用户名
            "https://t.me/c/100123/20945",         // 私有频道缺 access_hash
            "https://t.me/s/mychannel",            // 网页预览页
            "https://t.me/+abcdef",                // 邀请链接
            "https://t.me/mychannel?start=abc",    // bot 深链，不是帖子
            "https://xt.me/mychannel/20945",       // 伪域名
            "https://t.me/mychannel/0",            // 非法消息号
        ] {
            assert_eq!(first_tme_deep_link(text), None, "不该触发深链转换: {text}");
        }
    }

    /// BUG-194 策略钉子（纯函数层）：空标题永不落空，且按 id 可辨识。
    ///
    /// 这一层是 `grammers::channel_from_dialog` 的根因修复点 —— 旧代码
    /// `peer.name().unwrap_or_default()` 正是从这里把「未知」降级成「空」。
    #[test]
    fn blank_dialog_title_falls_back_to_identifiable_bug194() {
        // None（peer 解析不到名字）与空串、纯空白：三者都必须被兜底。
        for raw in [None, Some(""), Some("   "), Some("\t\n ")] {
            let t = dialog_display_title(raw, 270804017);
            assert!(
                !t.trim().is_empty(),
                "无名会话不得产出空标题（BUG-194），raw={raw:?}"
            );
            assert!(t.contains("270804017"), "兜底名须带 id 以便可辨识: {t}");
        }
        // 有名会话原样保留（不回归）。
        assert_eq!(dialog_display_title(Some("麻豆短剧"), -1004493170102), "麻豆短剧");
        assert_eq!(dialog_display_title(Some("Telegram"), 777000), "Telegram");
        // 有名字但首尾带空白：判定按 trim，但不改写内容。
        assert_eq!(dialog_display_title(Some(" Telegram "), 777000), " Telegram ");
        // 正负 id 分别对应用户 / 群组频道（Bot API 约定）。
        assert!(unnamed_dialog_title(100).starts_with("用户"));
        assert!(unnamed_dialog_title(-100).starts_with("群组/频道"));
        // 两条无名会话必须彼此可区分。
        assert_ne!(dialog_display_title(None, 1), dialog_display_title(None, 2));
    }

    /// 可用内存中的纯状态机，便于逻辑自测（不依赖真实 Telegram）。
    struct InMemoryClient(std::sync::Mutex<LoginPhase>);

    #[async_trait::async_trait]
    impl Client for InMemoryClient {
        async fn start(&self, _phone: &str) -> Result<LoginPhase, ClientError> {
            *self.0.lock().unwrap() = LoginPhase::CodeRequired;
            Ok(LoginPhase::CodeRequired)
        }
        async fn submit_code(&self, _phone: &str, code: &str) -> Result<LoginPhase, ClientError> {
            if code != "00000" {
                return Err(ClientError::InvalidCode);
            }
            *self.0.lock().unwrap() = LoginPhase::Authorized;
            Ok(LoginPhase::Authorized)
        }
        async fn submit_password(&self, _phone: &str, _password: &str) -> Result<LoginPhase, ClientError> {
            Err(ClientError::Other("no 2FA in test".into()))
        }
        async fn view(&self) -> SessionView {
            SessionView {
                phase: self.0.lock().unwrap().clone(),
                phone: None,
                user_id: None,
            }
        }
        async fn dialogs(&self) -> Result<Vec<Channel>, ClientError> {
            Ok(Vec::new())
        }
        async fn folders(&self) -> Result<Vec<Folder>, ClientError> {
            Ok(Vec::new())
        }
        async fn messages(
            &self,
            _chat_id: i64,
            _limit: u32,
            _before_id: Option<i64>,
        ) -> Result<Vec<MediaItem>, ClientError> {
            Ok(Vec::new())
        }
        async fn thumb(
            &self,
            _chat_id: i64,
            _message_id: i64,
        ) -> Result<Option<Thumbnail>, ClientError> {
            Ok(None)
        }
        async fn media(&self, _chat_id: i64, _message_id: i64, _range: Option<MediaRange>) -> Result<MediaStream, ClientError> {
            Err(ClientError::MediaNotFound)
        }
        async fn download(
            &self,
            _chat_id: i64,
            _message_id: i64,
            _dir: &str,
            _progress: Option<&DownloadProgress>,
        ) -> Result<DownloadOutcome, ClientError> {
            Err(ClientError::MediaNotFound)
        }
        async fn message_meta(
            &self,
            _chat_id: i64,
            _message_id: i64,
        ) -> Result<Option<MediaItem>, ClientError> {
            Ok(None)
        }
    }

    #[tokio::test]
    async fn login_flow_transitions() {
        let c = InMemoryClient(std::sync::Mutex::new(LoginPhase::Anonymous));
        let p = c.view().await;
        assert_eq!(p.phase, LoginPhase::Anonymous);

        let p = c.start("+861234567890").await.unwrap();
        assert_eq!(p, LoginPhase::CodeRequired);

        let err = c.submit_code("+861234567890", "12345").await;
        assert!(err.is_err(), "wrong code must fail");

        let p = c.submit_code("+861234567890", "00000").await.unwrap();
        assert_eq!(p, LoginPhase::Authorized);
    }

    /// BUG-1199 反向证伪：三类 TG 不可取必须各自可辨、且都**不等于** `media not found`。
    /// 若有人把它们重新压回 `MediaNotFound`，本测试必红（分类判据取 Display 串的机器 token）。
    #[test]
    fn tg_unavailable_errors_are_distinct_and_not_media_not_found_bug1199() {
        let peer = ClientError::TgPeerUnavailable.to_string();
        let message = ClientError::TgMessageUnavailable.to_string();
        let non_media = ClientError::TgNonMedia.to_string();
        let generic = ClientError::MediaNotFound.to_string();

        // 三型互异，且都带前端可分类的机器 token。
        assert_ne!(peer, message);
        assert_ne!(peer, non_media);
        assert_ne!(message, non_media);
        assert!(peer.contains("tg_peer_unavailable"), "{peer}");
        assert!(message.contains("tg_message_unavailable"), "{message}");
        assert!(non_media.contains("tg_non_media"), "{non_media}");

        // 关键牙：任何一型都不得再被压成旧的笼统错误（否则用户依旧看不到原因）。
        for typed in [&peer, &message, &non_media] {
            assert_ne!(typed, &generic, "typed={typed} generic={generic}");
            assert!(!typed.contains("media not found"), "typed={typed}");
        }
    }
}