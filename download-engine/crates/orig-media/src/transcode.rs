//! 格式转换插件（BUG-754）：把库内源视频转成目标格式，产物注册为**新条目**。
//!
//! ## 为什么不复用播放转码泵
//!
//! `routes::transcode_pump` 产出的是**代理流**（fMP4，落在 `<下载路径>/.orighub/proxies`，
//! 不进媒体库、不保证可独立播放，S 倍速变体还改了时间轴）。格式转换要的是
//! **一个能和源并列的新文件**：完整、可独立播放、进库、有体积。
//! 两者的产物、生命周期、失败语义都不同 ⇒ 各自一条实现，只共用 ffmpeg 解析链。
//!
//! ## 不变量
//!
//! 1. **源条目与源字节不动** —— 输出永远是 `<下载路径>/transcode/` 下的新文件。
//!    下载路径是唯一权限边界（BUG-323），产物同居其下才能被库访问。
//! 2. **ffmpeg 未就绪 = 不允许入队** —— 入队前先解析可执行文件，缺失直接拒绝并直出原因；
//!    否则用户只会看到一个看不懂的失败任务（BUG-714 的教训：能列出来 ≠ 能用）。
//! 3. **参数透明** —— 任务里带 `command` 字段，就是**真执行的那一份** argv（3FUI 的招牌：
//!    用户能看见将要跑什么，不靠猜）。
//! 4. 取消 = 杀进程 + 删半成品；失败 = 删半成品 + 留错误。不留 `.part` 垃圾。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::state::AppState;

/// 输出子目录（相对下载根）。与 `.orighub/proxies` 同族但**用户可见**：
/// 代理是派生缓存，可随时删；转码产物是用户的成品，不能被缓存清理链带走。
pub const OUTPUT_DIR: &str = "transcode";

/// 允许的容器（首版只这两类：mp4 兼容性最好，mkv 容得下更多轨）。
const CONTAINERS: [&str; 2] = ["mp4", "mkv"];

/// 软件编码器（CPU）。
/// - H.264 / H.265：`libx264` / `libx265`
/// - AV1：`libaom-av1`（参考实现，质量好但慢）+ `svt-av1`（快、多线程友好）
const SOFTWARE_ENCODERS: [&str; 4] = ["libx264", "libx265", "libaom-av1", "svt-av1"];

/// 硬件编码器（NVENC）。只收 NVENC：QSV/AMF 的质量参数语义各异，
/// 首版不硬塞（宁缺勿错，见 `docs/design/product-direction-and-ffmpeg-2026-10-09.md` §2.5.5）。
/// av1_nvenc 需要 Turing+（RTX 20 起支持 H.265 NVENC，AV1 NVENC 需 RTX 40 / Ada）。
const NVENC_ENCODERS: [&str; 3] = ["h264_nvenc", "hevc_nvenc", "av1_nvenc"];

const PRESETS: [&str; 9] = [
    "ultrafast",
    "superfast",
    "veryfast",
    "faster",
    "fast",
    "medium",
    "slow",
    "slower",
    "veryslow",
];

const AUDIO_ENCODERS: [&str; 3] = ["aac", "copy", "none"];

/// 允许的缩放目标高度（`None` = 保持原分辨率）。
const SCALE_HEIGHTS: [i64; 6] = [2160, 1440, 1080, 720, 480, 360];

/// 转码参数（首版「预设 + 关键参数」，用户 2026-11-03 选定）。
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeParams {
    /// `libx264` / `libx265` / `libaom-av1` / `svt-av1` / `h264_nvenc` / `hevc_nvenc` / `av1_nvenc`
    pub video_encoder: String,
    /// 质量（CRF / CQ）：0–51，越小越清晰越大。
    pub quality: u8,
    /// 编码速度档（仅软件编码器生效）。
    pub speed_preset: String,
    /// 目标高度；`None` = 保持原分辨率。
    #[serde(default)]
    pub scale_height: Option<i64>,
    /// `mp4` / `mkv`
    pub container: String,
    /// `aac` / `copy` / `none`
    pub audio_encoder: String,
    /// AAC 码率（kbps）；`copy` / `none` 时忽略。
    pub audio_bitrate_kbps: u16,
    /// BUG-757：解码侧硬解覆写。`inherit`（默认）= 继承设置页 `ffmpeg.hwaccel`
    /// 的生效配置（播放泵同一真源）；`off` = 本作业强制纯软解。
    /// 编码侧不在此列 —— 编码器在面板显式选择，不吃设置页 `hwencode` 开关。
    #[serde(default = "default_hw_decode")]
    pub hw_decode: String,
}

/// `#[serde(default)]` 的显式默认值（String::default 是空串，不是 `inherit`）。
fn default_hw_decode() -> String {
    HW_DECODE_INHERIT.to_string()
}

/// `hw_decode` 合法值：继承设置页 hwaccel（默认）。
pub const HW_DECODE_INHERIT: &str = "inherit";
/// `hw_decode` 合法值：本作业强制纯软解。
pub const HW_DECODE_OFF: &str = "off";

impl Default for TranscodeParams {
    fn default() -> Self {
        Self {
            video_encoder: "libx264".to_string(),
            quality: 23,
            speed_preset: "medium".to_string(),
            scale_height: None,
            container: "mp4".to_string(),
            audio_encoder: "aac".to_string(),
            audio_bitrate_kbps: 128,
            hw_decode: HW_DECODE_INHERIT.to_string(),
        }
    }
}

/// 参数校验 —— 非法一律拒绝（端点层转 422），不做「尽力而为」的静默纠正。
pub fn validate(p: &TranscodeParams) -> Result<(), String> {
    if !SOFTWARE_ENCODERS.contains(&p.video_encoder.as_str())
        && !NVENC_ENCODERS.contains(&p.video_encoder.as_str())
    {
        return Err(format!(
            "unsupported video encoder: {} (allowed: {} / {})",
            p.video_encoder,
            SOFTWARE_ENCODERS.join(", "),
            NVENC_ENCODERS.join(", ")
        ));
    }
    if p.quality > 51 {
        return Err(format!("quality out of range 0-51: {}", p.quality));
    }
    if !PRESETS.contains(&p.speed_preset.as_str()) {
        return Err(format!("unsupported preset: {}", p.speed_preset));
    }
    if let Some(h) = p.scale_height {
        if !SCALE_HEIGHTS.contains(&h) {
            return Err(format!(
                "unsupported scale height: {h} (allowed: {:?} or null)",
                SCALE_HEIGHTS
            ));
        }
    }
    if !CONTAINERS.contains(&p.container.as_str()) {
        return Err(format!("unsupported container: {}", p.container));
    }
    if !AUDIO_ENCODERS.contains(&p.audio_encoder.as_str()) {
        return Err(format!("unsupported audio encoder: {}", p.audio_encoder));
    }
    if p.audio_encoder == "aac" && !(32..=512).contains(&p.audio_bitrate_kbps) {
        return Err(format!(
            "audio bitrate out of range 32-512 kbps: {}",
            p.audio_bitrate_kbps
        ));
    }
    if p.hw_decode != HW_DECODE_INHERIT && p.hw_decode != HW_DECODE_OFF {
        return Err(format!(
            "unsupported hw_decode: {} (allowed: {HW_DECODE_INHERIT} / {HW_DECODE_OFF})",
            p.hw_decode
        ));
    }
    Ok(())
}

/// 是否为硬件编码器（决定质量参数是 `-crf` 还是 `-rc vbr -cq`）。
pub fn is_hw_encoder(enc: &str) -> bool {
    NVENC_ENCODERS.contains(&enc)
}

/// AV1 软件编码器需要自己的「速度」语义（x264/x265 的 `-preset` 对它们不适用）：
/// - `libaom-av1`：`cpu-used` 0(最慢)..8(最快)
/// - `svt-av1`：`preset` 0(最慢)..13(最快)
fn av1_cpu_used(speed: &str) -> u8 {
    match speed {
        "ultrafast" => 8,
        "superfast" => 7,
        "veryfast" => 6,
        "faster" => 5,
        "fast" => 4,
        "medium" => 3,
        "slow" => 2,
        "slower" => 1,
        "veryslow" => 0,
        _ => 3,
    }
}

fn svt_preset(speed: &str) -> u8 {
    match speed {
        "ultrafast" => 13,
        "superfast" => 12,
        "veryfast" => 11,
        "faster" => 10,
        "fast" => 9,
        "medium" => 8,
        "slow" => 6,
        "slower" => 4,
        "veryslow" => 2,
        _ => 8,
    }
}

/// 软件编码器的「速度档」参数（H.264/265 用 `-preset`；AV1 各家不同）。
fn software_speed_args(enc: &str, speed: &str) -> Vec<String> {
    match enc {
        "libaom-av1" => vec![
            "-cpu-used".into(),
            av1_cpu_used(speed).to_string(),
            // libaom 默认单线程；开 row-mt 才能用满多核，否则极慢。
            "-row-mt".into(),
            "1".into(),
        ],
        "svt-av1" => vec!["-preset".into(), svt_preset(speed).to_string()],
        _ => vec!["-preset".into(), speed.to_string()],
    }
}

/// 构造 ffmpeg argv（**纯函数**：可单测，且与 `TranscodeJob.command` 同源）。
///
/// `input_pre` = 解码侧输入参数（`-hwaccel …`，BUG-757），必须落在 `-i` 之前；
/// 由调用方按「作业覆写 > 设置页生效配置」解析（见
/// `routes::transcode_hwaccel_input_args`），这里只管放置位置 —— 纯函数不读设置。
pub fn build_args(
    src: &Path,
    out: &Path,
    p: &TranscodeParams,
    input_pre: &[String],
) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostdin".into(),
        "-y".into(),
        // `-progress pipe:1` 把结构化进度写到 stdout（每块以 `progress=` 结束）。
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];
    a.extend(input_pre.iter().cloned());
    a.extend([
        "-i".into(),
        src.to_string_lossy().into_owned(),
        // BUG-780：单路线程上限与播放路径**同一份实现**。转码任务不设上限时
        // libx264 会按核数开到底（本机实测 116 线程 / 937MB 每路），两条路径
        // 叠加同样能把系统压垮 —— 「转码队列」不是例外。
        "-threads".into(),
        crate::routes::transcode_threads_per_job().to_string(),
        "-filter_threads".into(),
        "1".into(),
        "-c:v".into(),
        p.video_encoder.clone(),
    ]);
    if is_hw_encoder(&p.video_encoder) {
        // NVENC：CQ 恒定质量模式，必须 `-b:v 0` 才真正按质量而不是按码率。
        a.extend(["-rc".into(), "vbr".into(), "-cq".into(), p.quality.to_string(), "-b:v".into(), "0".into()]);
    } else {
        a.extend(["-crf".into(), p.quality.to_string()]);
        a.extend(software_speed_args(&p.video_encoder, &p.speed_preset));
    }
    a.extend(["-pix_fmt".into(), "yuv420p".into()]);
    if let Some(h) = p.scale_height {
        // `-2` 保证宽为偶数（H.264 要求），只给高 ⇒ 保持比例。
        a.extend(["-vf".into(), format!("scale=-2:{h}")]);
    }
    match p.audio_encoder.as_str() {
        "none" => a.push("-an".into()),
        "copy" => a.extend(["-c:a".into(), "copy".into()]),
        _ => a.extend([
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            format!("{}k", p.audio_bitrate_kbps),
        ]),
    }
    if p.container == "mp4" {
        // 网页/移动端边下边播：moov 前置。
        a.extend(["-movflags".into(), "+faststart".into()]);
    }
    a.push(out.to_string_lossy().into_owned());
    a
}

/// 切片参数（模式 B 流畅度轴，**零转码**）。用户 2026-11-08 裁定：切片参数 = ffmpeg 可配置
/// 对象/格式参数，与模式 A `TranscodeParams` 同款约定（中文说明 → 映射 FFmpeg 参数）。
///
/// 切片走 `ffmpeg -c copy -f segment`：**不重新编码**，仅按关键帧把单个文件切成多段自包含 mp4；
/// 每段独立可解、开销 ≈0（BUG-850 基线 E：+0.02%/-0.17%）。多段可进一步打包为单文件合集
/// （`.ohc`，BUG-851）。
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SliceParams {
    /// 目标段长上限（秒）。实际切点在「源关键帧」处，故段长 ≤ 此值且关键帧对齐。
    /// 映射 `-segment_time`。
    pub segment_time: f64,
    /// 每段是否重置时间戳（默认 true）。映射 `-reset_timestamps 1|0`。
    #[serde(default = "default_reset_ts")]
    pub reset_timestamps: bool,
    /// 段容器格式（默认 mp4）。映射 `-segment_format`。
    #[serde(default = "default_segment_format")]
    pub format: String,
    /// 每段 moov 前置（默认 true），段内可边下边播/随机 seek。映射 `-movflags +faststart`。
    #[serde(default = "default_true")]
    pub faststart: bool,
}

fn default_reset_ts() -> bool {
    true
}
fn default_segment_format() -> String {
    "mp4".to_string()
}
fn default_true() -> bool {
    true
}

impl Default for SliceParams {
    fn default() -> Self {
        Self {
            segment_time: 10.0,
            reset_timestamps: true,
            format: String::from("mp4"),
            faststart: true,
        }
    }
}

/// 切片预设（与模式 A `TRANSCODE_PRESETS_PARAMS` 同款约定）：用户选场景，参数由预设给出。
pub struct SlicePreset {
    pub id: &'static str,
    /// 中文说明。
    pub label: &'static str,
    pub params: SliceParams,
}

/// 切片预设（与模式 A `TRANSCODE_PRESETS_PARAMS` 同款约定）：用户选场景，参数由预设给出。
/// 返回 `Vec`（preset 含 `String` 字段，无法在 `const` 中构造）。
pub fn slice_presets() -> Vec<SlicePreset> {
    vec![
        SlicePreset {
            id: "keyframe",
            label: "关键帧对齐（默认）：零转码，段长≤10s",
            params: SliceParams {
                segment_time: 10.0,
                reset_timestamps: true,
                format: "mp4".to_string(),
                faststart: true,
            },
        },
        SlicePreset {
            id: "fine",
            label: "细切：≤5s 段，seek 更细",
            params: SliceParams {
                segment_time: 5.0,
                reset_timestamps: true,
                format: "mp4".to_string(),
                faststart: true,
            },
        },
        SlicePreset {
            id: "coarse",
            label: "粗切：≤30s 段，段数更少",
            params: SliceParams {
                segment_time: 30.0,
                reset_timestamps: true,
                format: "mp4".to_string(),
                faststart: true,
            },
        },
    ]
}

/// 参数校验 —— 非法一律拒绝（端点层转 422），不做「尽力而为」的静默纠正。
pub fn validate_slice(p: &SliceParams) -> Result<(), String> {
    if !(0.5..=600.0).contains(&p.segment_time) {
        return Err(format!(
            "segment_time out of range 0.5-600s: {}",
            p.segment_time
        ));
    }
    if !["mp4", "mkv", "mov"].contains(&p.format.as_str()) {
        return Err(format!(
            "unsupported segment format: {} (allowed: mp4 / mkv / mov)",
            p.format
        ));
    }
    Ok(())
}

/// 构造切片 ffmpeg argv（**纯函数**，可单测，与 `TranscodeJob.command` 同源）。
///
/// `out_pattern` 为段文件名模板（segment muxer 要求含 `%d`，如 `out_%03d.mp4`）。
pub fn build_slice_args(src: &Path, out_pattern: &str, p: &SliceParams) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostdin".into(),
        "-y".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
        "-i".into(),
        src.to_string_lossy().into_owned(),
        // 复制所有流、零转码。
        "-map".into(),
        "0".into(),
        "-c".into(),
        "copy".into(),
        // segment muxer：按关键帧切分为多段自包含文件。
        "-f".into(),
        "segment".into(),
        "-segment_time".into(),
        format!("{:.3}", p.segment_time),
        "-reset_timestamps".into(),
        if p.reset_timestamps { "1" } else { "0" }.into(),
        "-segment_format".into(),
        p.format.clone(),
    ];
    if p.faststart {
        // 每段 moov 前置，段内可随机 seek。
        a.extend(["-movflags".into(), "+faststart".into()]);
    }
    a.push(out_pattern.to_string());
    a
}

/// `-progress pipe:1` 的一块进度。字段名见 ffmpeg 文档（`key=value` 逐行）。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProgressBlock {
    pub out_time_us: Option<i64>,
    pub speed: Option<String>,
    pub total_size: Option<i64>,
    pub done: bool,
}

impl ProgressBlock {
    /// 读取一行；返回 `true` 表示这一块已结束（`progress=continue|end`），需要落库。
    pub fn feed(&mut self, line: &str) -> bool {
        let line = line.trim();
        let Some((k, v)) = line.split_once('=') else {
            return false;
        };
        match k.trim() {
            "out_time_us" | "out_time_ms" => {
                // 注意：ffmpeg 的 `out_time_ms` **实际是微秒**（历史命名坑），两者等价。
                if let Ok(n) = v.trim().parse::<i64>() {
                    if n >= 0 {
                        self.out_time_us = Some(n);
                    }
                }
            }
            "speed" => {
                let s = v.trim();
                if !s.is_empty() && s != "N/A" {
                    self.speed = Some(s.to_string());
                }
            }
            "total_size" => {
                if let Ok(n) = v.trim().parse::<i64>() {
                    if n >= 0 {
                        self.total_size = Some(n);
                    }
                }
            }
            "progress" => {
                self.done = v.trim() == "end";
                return true;
            }
            _ => {}
        }
        false
    }
}

/// 任务状态机：`queued → running → done | failed | canceled`（后三者终态）。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeJob {
    pub id: i64,
    /// 源条目 id（`media_item.id`）。
    pub item_id: i64,
    pub source_title: String,
    /// 源文件绝对路径。
    pub source_path: String,
    /// 产物绝对路径。
    pub output_path: String,
    pub params: TranscodeParams,
    /// queued / running / done / failed / canceled
    pub status: String,
    /// 0.0–1.0；源时长未知时为 0（前端按 `outTimeSec` 显示已处理时长）。
    pub progress: f64,
    pub out_time_sec: i64,
    pub duration_sec: Option<i64>,
    pub speed: Option<String>,
    pub out_bytes: Option<i64>,
    /// 成功后注册出的新条目 id（失败/取消为 None）。
    pub new_item_id: Option<i64>,
    pub error: Option<String>,
    pub created_at: i64,
    pub finished_at: Option<i64>,
    /// 真执行的那一份 argv（空格连接，仅用于界面透明展示）。
    pub command: String,
    /// BUG-759/P0：运行中 ffmpeg 进程 pid（孤儿治理与诊断用；非 running 为 None）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<i32>,
    /// BUG-759/P0：预计剩余秒数（`(duration-out_time)/speed` 推导，序列化时现算）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta_sec: Option<i64>,
    /// 作业种类：`transcode`（单条转码，默认） / `collection`（多源打包 .ohc，模式 B 流畅度轴）。
    pub kind: String,
    /// 合集源条目 id 列表（模式 B）；单条转码为空。
    pub item_ids: Vec<i64>,
    /// 切片参数（模式 B）；单条转码取默认。
    pub slice: SliceParams,
    /// 可选模式 A 压缩参数（合集打包前先压缩；None = 直接切片，零转码）。
    pub compress: Option<TranscodeParams>,
}

/// 运行中任务的**进程注册表**：只留 kill 句柄与内存镜像。
///
/// BUG-759/P0 起**任务真源是 store.db 的 `transcode_job` 表**（持久化，重启存活）；
/// 这里只解决「DB 记录杀不了进程」的问题——句柄只在本进程生命周期内有效，
/// 重启后的僵尸任务由 `init_scheduler` 的启动期孤儿回收统一清算。
struct Slot {
    job: TranscodeJob,
    /// 杀进程句柄（`cancel` 用）。tokio Mutex 因为 kill 在异步路径上。
    kill: Arc<tokio::sync::Mutex<Option<tokio::process::Child>>>,
    /// 收容 Job 的持有者（BUG-812 非退出回收）：`JobGuard` 随 Slot 一起 drop ⇒
    /// 任务结束（APP 仍存活）时关 Job 句柄 ⇒ `KILL_ON_JOB_CLOSE` 杀掉这一路 ffmpeg。
    /// APP 退出时 OS 关句柄同样生效，两情形同一机制。
    _guard: orig_core::proc::JobGuard,
}

fn slots() -> &'static Mutex<Vec<Slot>> {
    static JOBS: OnceLock<Mutex<Vec<Slot>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(Vec::new()))
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn patch<F: FnOnce(&mut TranscodeJob)>(id: i64, f: F) {
    let mut g = slots().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = g.iter_mut().find(|s| s.job.id == id) {
        f(&mut s.job);
    }
}

/// ETA 推导（BUG-759/P0）：`(duration − out_time) / speed`。
/// speed 形如 `"3.42x"`；缺时长 / 非运行态 / 速度解析不出或 ≤0 → `None`（不编数字）。
fn with_eta(mut j: TranscodeJob) -> TranscodeJob {
    j.eta_sec = None;
    if j.status == "running" {
        if let (Some(d), Some(s)) = (j.duration_sec, j.speed.as_deref()) {
            let v = s.trim().trim_end_matches('x').parse::<f64>().ok();
            if let Some(v) = v {
                if v > 0.0 && d > j.out_time_sec {
                    j.eta_sec = Some(((d - j.out_time_sec) as f64 / v).ceil() as i64);
                }
            }
        }
    }
    j
}

/// 列任务（新→旧）。**真源 = store.db 的 `transcode_job` 表**（BUG-759/P0 持久化）；
/// 运行中任务的进度字段以内存 slots 镜像覆盖（亚秒刷新，DB 每次 patch 都会落库兜底）。
pub async fn list(st: &AppState) -> Vec<TranscodeJob> {
    let mut v = st.store.list_transcode_jobs().await.unwrap_or_default();
    let live = slots().lock().unwrap_or_else(|e| e.into_inner());
    for j in v.iter_mut() {
        if let Some(s) = live.iter().find(|s| s.job.id == j.id) {
            j.progress = s.job.progress;
            j.out_time_sec = s.job.out_time_sec;
            j.speed = s.job.speed.clone();
            j.out_bytes = s.job.out_bytes;
        }
    }
    drop(live);
    v.sort_by(|a, b| b.id.cmp(&a.id));
    v.into_iter().map(with_eta).collect()
}

/// 单任务：内存镜像优先（运行中进度最新），否则读 DB（终态 / 重启后）。
pub async fn get(st: &AppState, id: i64) -> Option<TranscodeJob> {
    {
        let g = slots().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = g.iter().find(|s| s.job.id == id) {
            return Some(with_eta(s.job.clone()));
        }
    }
    st.store.get_transcode_job(id).await.ok().flatten().map(with_eta)
}

/// 删已结束任务（运行中拒绝：先取消）。
pub async fn delete(st: &AppState, id: i64) -> Result<(), String> {
    let j = st
        .store
        .get_transcode_job(id)
        .await
        .map_err(|e| format!("load job: {e}"))?
        .ok_or_else(|| "job not found".to_string())?;
    if j.status == "running" || j.status == "queued" {
        return Err("job still running; cancel it first".to_string());
    }
    st.store
        .delete_transcode_job(id)
        .await
        .map_err(|e| format!("delete job: {e}"))?;
    Ok(())
}

/// 取消：queued 直接终态；running 置终态 + 杀 ffmpeg（监视任务随后删半成品并落库）。
pub async fn cancel(st: &AppState, id: i64) -> Result<TranscodeJob, String> {
    let kill = {
        let g = slots().lock().unwrap_or_else(|e| e.into_inner());
        g.iter().find(|s| s.job.id == id).map(|s| s.kill.clone())
    };
    let j = st
        .store
        .get_transcode_job(id)
        .await
        .map_err(|e| format!("load job: {e}"))?
        .ok_or_else(|| "job not found".to_string())?;
    match j.status.as_str() {
        "queued" | "running" => {}
        _ => return Err("job already finished".to_string()),
    }
    // 先置终态（内存镜像 + DB 同步落库）：supervise 靠它区分「取消」与「失败」。
    let updated = {
        let mut c = {
            let g = slots().lock().unwrap_or_else(|e| e.into_inner());
            g.iter()
                .find(|s| s.job.id == id)
                .map(|s| s.job.clone())
                .unwrap_or(j)
        };
        c.status = "canceled".to_string();
        c.finished_at = Some(now_secs());
        patch(id, |p| {
            p.status = c.status.clone();
            p.finished_at = c.finished_at;
        });
        c
    };
    st.store
        .update_transcode_job(&updated)
        .await
        .map_err(|e| format!("persist cancel: {e}"))?;
    if let Some(kill) = kill {
        let mut guard = kill.lock().await;
        if let Some(child) = guard.as_mut() {
            let _ = child.start_kill();
        }
    }
    get(st, id)
        .await
        .ok_or_else(|| "job not found".to_string())
}

/// 输出目录：`<下载路径>/transcode`（派生，随下载根走）。
pub async fn output_dir(st: &AppState) -> PathBuf {
    st.store.download_root().await.join(OUTPUT_DIR)
}

/// 产物命名：`<源文件名>.<ext>`，重名追加 `-1`/`-2`…（不覆盖既有成品）。
pub fn unique_output(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut candidate = dir.join(format!("{stem}.{ext}"));
    let mut n = 1;
    while candidate.exists() {
        candidate = dir.join(format!("{stem}-{n}.{ext}"));
        n += 1;
    }
    candidate
}

/// 并发配置的 app_setting 键。`"auto"`（默认）或 `"1".."4"`。
pub const SET_CONCURRENCY: &str = "transcode_concurrency";

/// 建任务入队（**不再立即起跑**，BUG-759/P0：queued 由调度器兑现）。
///
/// 拒绝条件（都在入队前判定，返回 `Err(原因)` → 端点转 422）：
/// - 参数非法；
/// - 源条目不存在 / 不是视频 / 没有本地文件 / 越出下载根；
/// - ffmpeg 未找到或组件被停用。
pub async fn enqueue(
    st: Arc<AppState>,
    item_id: i64,
    params: TranscodeParams,
) -> Result<TranscodeJob, String> {
    validate(&params)?;

    let item = st
        .store
        .get_media_item(item_id)
        .await
        .map_err(|e| format!("load item: {e}"))?
        .ok_or_else(|| format!("media item {item_id} not found"))?;
    if item.kind != "video" {
        return Err(format!(
            "item {item_id} is not a video (kind={})",
            item.kind
        ));
    }
    let raw = item
        .file_path
        .clone()
        .ok_or_else(|| format!("item {item_id} has no local file"))?;
    let download_root = st.store.download_root().await;
    let lib_root = st.store.library_root().await;
    let src = crate::cache::resolve_managed_path(&download_root, &lib_root, &raw)
        .ok_or_else(|| "source path is outside the managed download root (BUG-323)".to_string())?;
    if !src.is_file() {
        return Err(format!("source file missing: {}", src.display()));
    }

    let ffmpeg = crate::routes::resolve_ffmpeg_executable(&st).await?;

    let dir = output_dir(&st).await;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("create output dir {}: {e}", dir.display()))?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("output")
        .to_string();
    let out = unique_output(&dir, &stem, &params.container);

    // 入队即按「覆写 > 设置」解析一次输入侧参数，预览命令与 launch 真执行同源；
    // launch 仍会重算并覆盖（设置可能在排队期间变化）。
    let input_pre = crate::routes::transcode_hwaccel_input_args(&st, &params.hw_decode).await;
    let args = build_args(&src, &out, &params, &input_pre);
    let command = format!("{} {}", ffmpeg.to_string_lossy(), args.join(" "));
    // 产物标题：源标题为空时用文件名（否则会得到只有后缀的「（转换）」—— 实测踩到）。
    let base_title = {
        let t = item.title.trim();
        if t.is_empty() {
            stem.clone()
        } else {
            t.to_string()
        }
    };
    // 产物标题在 launch 时按同一条规则从 source_title 拼（`<源标题>（转换）`）。
    let mut job = TranscodeJob {
        id: 0, // 插库后由 AUTOINCREMENT 回填
        item_id,
        // 源标题为空时用文件名（否则队列行只剩一个 `#id`，认不出是哪条）。
        source_title: base_title.clone(),
        source_path: src.to_string_lossy().into_owned(),
        output_path: out.to_string_lossy().into_owned(),
        params: params.clone(),
        status: "queued".to_string(),
        progress: 0.0,
        out_time_sec: 0,
        duration_sec: item.duration,
        speed: None,
        out_bytes: None,
        new_item_id: None,
        error: None,
        created_at: now_secs(),
        finished_at: None,
        command,
        pid: None,
        eta_sec: None,
        kind: "transcode".to_string(),
        item_ids: vec![],
        slice: SliceParams::default(),
        compress: None,
    };
    st.store
        .insert_transcode_job(&mut job)
        .await
        .map_err(|e| format!("persist job: {e}"))?;
    sched_notify();
    Ok(job)
}

/// 文件名清洗：去掉 NTFS/路径非法字符，空白折叠，过长截断。
fn sanitize_title(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let collapsed: String = cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.is_empty() {
        "collection".to_string()
    } else if collapsed.len() > 80 {
        collapsed[..80].to_string()
    } else {
        collapsed
    }
}

/// 建合集打包任务入队（模式 B 流畅度轴）：把 N 个视频源打包为单文件 `.ohc`。
///
/// 拒绝（422）：源为空 / 任一源不是视频或缺失本地文件 / ffmpeg 未就绪 / 切片参数非法。
pub async fn enqueue_collection(
    st: Arc<AppState>,
    item_ids: Vec<i64>,
    slice: SliceParams,
    compress: Option<TranscodeParams>,
) -> Result<TranscodeJob, String> {
    validate_slice(&slice)?;
    if item_ids.is_empty() {
        return Err("collection needs at least one source item".to_string());
    }
    let mut items = Vec::with_capacity(item_ids.len());
    let mut first_title = String::new();
    for id in &item_ids {
        let item = st
            .store
            .get_media_item(*id)
            .await
            .map_err(|e| format!("load item {id}: {e}"))?
            .ok_or_else(|| format!("media item {id} not found"))?;
        if item.kind != "video" {
            return Err(format!("item {id} is not a video (kind={})", item.kind));
        }
        let raw = item
            .file_path
            .clone()
            .ok_or_else(|| format!("item {id} has no local file"))?;
        let download_root = st.store.download_root().await;
        let lib_root = st.store.library_root().await;
        let src = crate::cache::resolve_managed_path(&download_root, &lib_root, &raw)
            .ok_or_else(|| format!("item {id} path outside managed root"))?;
        if !src.is_file() {
            return Err(format!("source file missing: {}", src.display()));
        }
        if first_title.is_empty() {
            let t = item.title.trim();
            first_title = if t.is_empty() {
                format!("合集{id}")
            } else {
                t.to_string()
            };
        }
        items.push(crate::och::CollectionItem {
            source_path: src,
            title: item.title.clone(),
        });
    }
    let _ffmpeg = crate::routes::resolve_ffmpeg_executable(&st).await?;

    // 输出目录：`<库根>/collections`（派生，随库根走）。
    let lib_root = st.store.library_root().await;
    let dir = lib_root.join("collections");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("create collections dir: {e}"))?;
    let stem = sanitize_title(&first_title);
    let out = unique_output(&dir, &stem, "ohc");

    let title = format!("{first_title}（合集）");
    let mut job = TranscodeJob {
        id: 0,
        item_id: *item_ids.first().unwrap(),
        source_title: title.clone(),
        source_path: items
            .first()
            .map(|i| i.source_path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        output_path: out.to_string_lossy().into_owned(),
        params: TranscodeParams::default(),
        status: "queued".to_string(),
        progress: 0.0,
        out_time_sec: 0,
        duration_sec: None,
        speed: None,
        out_bytes: None,
        new_item_id: None,
        error: None,
        created_at: now_secs(),
        finished_at: None,
        command: format!("ohc pack: {} sources -> {}", item_ids.len(), out.display()),
        pid: None,
        eta_sec: None,
        kind: "collection".to_string(),
        item_ids: item_ids.clone(),
        slice,
        compress,
    };
    st.store
        .insert_transcode_job(&mut job)
        .await
        .map_err(|e| format!("persist job: {e}"))?;
    sched_notify();
    Ok(job)
}

/// 把 queued 合集任务起跑：置 running（不入 Slot，合集无单一 ffmpeg 进程），派生 work_dir，
/// spawn 监视任务（逐源切片 + 拼接 + 注册条目）。进度/取消经由 store 真源驱动。
async fn launch_collection(st: Arc<AppState>, mut job: TranscodeJob) -> Result<(), String> {
    let ffmpeg = crate::routes::resolve_ffmpeg_executable(&st).await?;
    let ffprobe = ffmpeg
        .parent()
        .map(|p| p.join(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" }))
        .ok_or_else(|| "cannot resolve ffprobe path".to_string())?;
    if !ffprobe.is_file() {
        return Err("ffprobe not found next to ffmpeg".to_string());
    }
    let out = PathBuf::from(&job.output_path);
    let work_dir = out
        .parent()
        .unwrap_or_else(|| Path::new("/"))
        .join(format!(".ohc_work_{}", job.id));
    let _ = tokio::fs::remove_dir_all(&work_dir).await;
    tokio::fs::create_dir_all(&work_dir)
        .await
        .map_err(|e| format!("mk work dir: {e}"))?;

    // 解析源（复用 enqueue 的校验路径，此处仅取路径/标题）。
    let mut items = Vec::with_capacity(job.item_ids.len());
    for id in &job.item_ids {
        let item = st
            .store
            .get_media_item(*id)
            .await
            .map_err(|e| format!("load item {id}: {e}"))?
            .ok_or_else(|| format!("media item {id} not found"))?;
        let raw = item
            .file_path
            .clone()
            .ok_or_else(|| format!("item {id} has no local file"))?;
        let download_root = st.store.download_root().await;
        let lib_root = st.store.library_root().await;
        let src = crate::cache::resolve_managed_path(&download_root, &lib_root, &raw)
            .ok_or_else(|| format!("item {id} path outside managed root"))?;
        items.push(crate::och::CollectionItem {
            source_path: src,
            title: item.title.clone(),
        });
    }

    job.status = "running".to_string();
    job.pid = None;
    st.store
        .update_transcode_job(&job)
        .await
        .map_err(|e| format!("persist running: {e}"))?;

    let st2 = st.clone();
    let id = job.id;
    let slice = job.slice.clone();
    let compress = job.compress.clone();
    let out2 = out.clone();
    let work2 = work_dir.clone();
    let items2 = items.clone();
    let title = job.source_title.clone();
    tokio::spawn(async move {
        supervise_collection(id, st2, items2, slice, compress, out2, work2, title).await;
    });
    Ok(())
}

/// 监视合集打包：逐源切片（可选先压缩）→ 各段累加 → 末了拼接单文件 `.ohc` → 注册条目。
///
/// 进度按「已处理源数 / 总源数」更新（入 DB，列表轮询可见）；取消在每源前检查
/// `status == "canceled"`（取消 = 不再处理后续源 + 清 work_dir）。
async fn supervise_collection(
    id: i64,
    st: Arc<AppState>,
    items: Vec<crate::och::CollectionItem>,
    slice: SliceParams,
    compress: Option<TranscodeParams>,
    out: PathBuf,
    work_dir: PathBuf,
    title: String,
) {
    let ffmpeg = match crate::routes::resolve_ffmpeg_executable(&st).await {
        Ok(f) => f,
        Err(e) => {
            fail_collection(&st, id, &format!("resolve ffmpeg: {e}"), &work_dir).await;
            return;
        }
    };
    let ffprobe = ffmpeg
        .parent()
        .map(|p| p.join(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" }))
        .unwrap_or_else(|| PathBuf::from("ffprobe"));
    let total = items.len().max(1);
    let mut job = match st.store.get_transcode_job(id).await {
        Ok(Some(j)) => j,
        _ => return,
    };

    let mut all: Vec<(PathBuf, crate::och::OhcSegmentEntry)> = Vec::new();
    for (i, item) in items.iter().enumerate() {
        // 取消检查（cancel 已置终态）。
        if let Ok(Some(cur)) = st.store.get_transcode_job(id).await {
            if cur.status == "canceled" {
                let _ = tokio::fs::remove_dir_all(&work_dir).await;
                remove_slot(id);
                sched_notify();
                return;
            }
        }
        match crate::och::slice_source_to_segments(
            &item.source_path,
            &item.title,
            &slice,
            &compress,
            &ffmpeg,
            &ffprobe,
            &work_dir,
            i,
        )
        .await
        {
            Ok(segs) => all.extend(segs),
            Err(e) => {
                fail_collection(&st, id, &e, &work_dir).await;
                return;
            }
        }
        job.progress = (i + 1) as f64 / total as f64;
        st.store.update_transcode_job(&job).await.ok();
    }

    let mut entries: Vec<crate::och::OhcSegmentEntry> = all.iter().map(|(_, m)| m.clone()).collect();
    let files: Vec<PathBuf> = all.iter().map(|(p, _)| p.clone()).collect();
    if let Err(e) = crate::och::pack_ohc(&out, &mut entries, &files) {
        fail_collection(&st, id, &e, &work_dir).await;
        return;
    }
    let _ = tokio::fs::remove_dir_all(&work_dir).await;

    let size = tokio::fs::metadata(&out).await.ok().map(|m| m.len() as i64);
    let total_ms: u64 = entries.iter().map(|e| e.duration_ms as u64).sum();
    let dur_sec = Some((total_ms / 1000) as i64);
    let out_str = out.to_string_lossy().into_owned();
    let new_id = st
        .store
        .upsert_media_item(
            "local",
            &out_str,
            &title,
            "collection",
            Some(&out_str),
            size,
            dur_sec,
            None,
        )
        .await
        .ok();
    if let Some(i) = new_id {
        let _ = st.store.file_items_into_series(&[i]).await;
    }
    job.status = "done".to_string();
    job.progress = 1.0;
    job.finished_at = Some(now_secs());
    job.out_bytes = size;
    job.new_item_id = new_id;
    job.pid = None;
    st.store.update_transcode_job(&job).await.ok();
    remove_slot(id);
    sched_notify();
    st.push_log(&format!(
        "collection #{id}: packed {} sources -> {} (new item {:?})",
        items.len(),
        out.display(),
        new_id
    ));
}

/// 合集打包失败/取消后的统一收尾：置失败态、删半成品、清 work_dir。
async fn fail_collection(st: &AppState, id: i64, msg: &str, work_dir: &Path) {
    let mut job = match st.store.get_transcode_job(id).await {
        Ok(Some(j)) => j,
        _ => return,
    };
    if job.status == "canceled" {
        let _ = tokio::fs::remove_dir_all(work_dir).await;
        remove_slot(id);
        sched_notify();
        return;
    }
    let _ = tokio::fs::remove_file(&job.output_path).await;
    let _ = tokio::fs::remove_dir_all(work_dir).await;
    job.status = "failed".to_string();
    job.error = Some(msg.to_string());
    job.finished_at = Some(now_secs());
    job.pid = None;
    st.store.update_transcode_job(&job).await.ok();
    remove_slot(id);
    sched_notify();
    st.push_log(&format!("collection #{id} failed: {msg}"));
}

/// 调度器唤醒器：入队 / 任务结束 / 启动后踢一脚（notify_one 幂等合并唤醒）。
fn sched_notify() {
    sched_notify_impl().notify_one()
}

fn sched_notify_impl() -> &'static tokio::sync::Notify {
    static N: OnceLock<tokio::sync::Notify> = OnceLock::new();
    N.get_or_init(tokio::sync::Notify::new)
}

/// NVENC 可用性缓存（init_scheduler 时探一次；ffmpeg 路径运行期变更属罕见操作，
/// 重启后自然重探——探测本身要 spawn 两个 ffmpeg，不许每次派发都跑）。
fn nvenc_cache() -> &'static std::sync::RwLock<Option<bool>> {
    static C: OnceLock<std::sync::RwLock<Option<bool>>> = OnceLock::new();
    C.get_or_init(|| std::sync::RwLock::new(None))
}

async fn nvenc_available(st: &AppState) -> bool {
    if let Ok(hit) = nvenc_cache().read() {
        if let Some(v) = *hit {
            return v;
        }
    }
    let v = match crate::routes::resolve_ffmpeg_executable(st).await {
        Ok(ffmpeg) => {
            let probe = crate::ffmpeg_caps::probe_ffmpeg(&ffmpeg).await;
            let encoders = crate::ffmpeg_caps::parse_encoders(&probe.encoders_out);
            crate::ffmpeg_caps::hardware_encoders(&encoders)
                .iter()
                .any(|e| e.contains("nvenc"))
        }
        Err(_) => false,
    };
    if let Ok(mut w) = nvenc_cache().write() {
        *w = Some(v);
    }
    v
}

/// 并发上限（裁定③：自动推测并行）。返回 `(hw 上限, sw 上限)`。
///
/// - `auto`：NVENC 探测命中 → hw=2（消费级 GPU 会话 ≥3，**留 1 给播放泵**，播放永远优先），
///   否则 hw=0；sw=1（软编吃满 CPU，并行只会互相拖慢）。
/// - 覆写 `1..=4`：全局总量上限（不分资源类；hw 值仍不越过探测硬上限）。
async fn concurrency_limits(st: &AppState) -> (usize, usize) {
    let raw = st
        .store
        .get_setting(SET_CONCURRENCY)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "auto".to_string());
    let nvenc = nvenc_available(st).await;
    match raw.trim() {
        n if n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty() => {
            let total = n.parse::<usize>().unwrap_or(1).clamp(1, 4);
            (if nvenc { total.min(2) } else { 0 }, total)
        }
        _ => (if nvenc { 2 } else { 0 }, 1),
    }
}

fn is_hw_job(j: &TranscodeJob) -> bool {
    is_hw_encoder(&j.params.video_encoder)
}

/// `GET /api/media/transcode/queue` 的载荷（BUG-756 并发徽标真源）。
pub struct QueueConfig {
    /// `auto` 或 `1..=4`（设置原值，不做美化 —— 界面自己决定显示词）。
    pub concurrency: String,
    /// 硬件（NVENC 系）并发上限。
    pub hw_limit: usize,
    /// 软件（软编）并发上限。
    pub sw_limit: usize,
}

/// 读当前队列并发配置与生效上限（读端点只读：不触发调度、不改设置）。
pub async fn queue_config(st: &AppState) -> QueueConfig {
    let raw = st
        .store
        .get_setting(SET_CONCURRENCY)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "auto".to_string());
    let (hw_limit, sw_limit) = concurrency_limits(st).await;
    QueueConfig {
        concurrency: raw.trim().to_string(),
        hw_limit,
        sw_limit,
    }
}

/// 调度一趟：按上限从队首派发（FIFO，各自资源类独立排队），直到没有可派的。
async fn schedule_pass(st: &Arc<AppState>) {
    loop {
        let jobs = st.store.list_transcode_jobs().await.unwrap_or_default();
        let (hw_max, sw_max) = concurrency_limits(st).await;
        let mut used_hw = 0;
        let mut used_sw = 0;
        for j in jobs.iter().filter(|j| j.status == "running") {
            if is_hw_job(j) {
                used_hw += 1;
            } else {
                used_sw += 1;
            }
        }
        let next = jobs
            .iter()
            .filter(|j| j.status == "queued")
            .min_by_key(|j| j.id)
            .cloned();
        let Some(job) = next else { return };
        let fits = if is_hw_job(&job) {
            used_hw < hw_max
        } else {
            used_sw < sw_max
        };
        if !fits {
            // 队首不满足资源类就不跳位（FIFO 公平；hw 满时 sw 任务可继续派——
            // 只在队首是「资源类已满」时才停止，避免饿死队首）。
            // 更正：队首不满足时**跳过它找同类可派任务**会让 hw 任务永远饿死在
            // sw 任务后面；这里按「各自资源类独立排队」实现——跳过不满足的，继续找。
            let alt = jobs
                .iter()
                .filter(|j| j.status == "queued" && j.id != job.id)
                .filter(|j| {
                    if is_hw_job(j) {
                        used_hw < hw_max
                    } else {
                        used_sw < sw_max
                    }
                })
                .min_by_key(|j| j.id)
                .cloned();
            match alt {
                Some(j) => {
                    // 派发即落库（status=running），下一轮 loop 会从 DB 重算占用，
                    // 无需在此累计（累计值必然死代码）。
                    if launch(st.clone(), j).await.is_err() {
                        return;
                    }
                    continue;
                }
                None => return,
            }
        }
        if launch(st.clone(), job).await.is_err() {
            return;
        }
    }
}

/// 启动期孤儿回收 + 调度器常驻循环。**整个进程生命周期调一次**（state 装配处）。
pub async fn init_scheduler(st: Arc<AppState>) {
    // 孤儿回收：上一进程留下的 running 记录 —— ffmpeg 子进程已死（句柄只在旧进程），
    // 半成品是垃圾，统一置 failed 并删半成品（§D7：启动期显式恢复）。
    match st.store.fail_stale_running_transcode_jobs().await {
        Ok(stale) => {
            for (id, out_path) in &stale {
                let _ = tokio::fs::remove_file(out_path).await;
                st.push_log(&format!(
                    "transcode orphan recovery: job #{id} marked failed, removed {}",
                    out_path
                ));
            }
        }
        Err(e) => st.push_log(&format!("WARN transcode orphan recovery failed: {e}")),
    }
    tokio::spawn(async move {
        let notify = sched_notify_impl();
        loop {
            notify.notified().await;
            // 小退避：批量入队时 notify 可能连发，合并成一次派发。
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            schedule_pass(&st).await;
        }
    });
}

/// 把一个 queued 任务真正起跑（spawn + 注册槽 + supervise）。
async fn launch(st: Arc<AppState>, mut job: TranscodeJob) -> Result<(), String> {
    if job.kind == "collection" {
        return launch_collection(st, job).await;
    }
    let src = PathBuf::from(&job.source_path);
    if !src.is_file() {
        let msg = format!("source file missing: {}", src.display());
        let mut j = job.clone();
        j.status = "failed".to_string();
        j.error = Some(msg.clone());
        j.finished_at = Some(now_secs());
        let _ = st.store.update_transcode_job(&j).await;
        st.push_log(&format!("WARN transcode #{} launch: {msg}", job.id));
        return Ok(()); // 任务已终态，调度继续
    }
    let ffmpeg = crate::routes::resolve_ffmpeg_executable(&st).await?;
    // BUG-757：解码侧硬解继承设置页 hwaccel（`off` 覆写时为空 ⇒ 纯软解）。
    let input_pre = crate::routes::transcode_hwaccel_input_args(&st, &job.params.hw_decode).await;
    let args = build_args(
        &src,
        Path::new(&job.output_path),
        &job.params,
        &input_pre,
    );
    let mut cmd = tokio::process::Command::new(&ffmpeg);
    cmd.args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        // 无窗口（0x0800_0000 = CREATE_NO_WINDOW），与既有 spawn 点一致。
        cmd.creation_flags(0x0800_0000);
    }
    // drop 兜底杀进程（BUG-812 非退出回收的额外保险）：supervise 任务被异常丢弃、
    // kill 句柄来不及跑时，Child 析构也会杀掉这一路 ffmpeg。
    cmd.kill_on_drop(true);

    let mut child = cmd.spawn().map_err(|e| format!("spawn ffmpeg: {e}"))?;
    let pid = child.id();
    // 孤儿治理（BUG-812）：每路 ffmpeg 纳入独立收容 Job，返回 `JobGuard` 持有句柄。
    // 任务结束（APP 仍存活）或 APP 退出都靠 Guard 析构关句柄回收，不再留孤儿。
    let guard = orig_core::proc::attach_to_containment_job(&child);
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "ffmpeg stdout unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "ffmpeg stderr unavailable".to_string())?;
    let kill = Arc::new(tokio::sync::Mutex::new(Some(child)));

    job.status = "running".to_string();
    job.pid = pid.map(|p| p as i32);
    // 入队时的 command 是无输入侧参数的预览；这里落库**真执行**的那一份
    // （含 -hwaccel 输入侧，BUG-757）—— 命令透明以 DB 里这份为准。
    job.command = format!("{} {}", ffmpeg.to_string_lossy(), args.join(" "));
    {
        let mut g = slots().lock().unwrap_or_else(|e| e.into_inner());
        g.push(Slot {
            job: job.clone(),
            kill: kill.clone(),
            _guard: guard,
        });
    }
    st.store
        .update_transcode_job(&job)
        .await
        .map_err(|e| format!("persist running: {e}"))?;

    let st2 = st.clone();
    let out2 = PathBuf::from(&job.output_path);
    let dur = job.duration_sec;
    let id = job.id;
    let item_id2 = job.item_id;
    // 产物标题：入队时已定（`<源标题>（转换）`），launch 阶段从 command 语境重算会漂移，
    // 直接用与 enqueue 同一条规则从源标题拼（enqueue 已保证非空）。
    let title = format!("{}（转换）", job.source_title);
    tokio::spawn(async move {
        supervise(id, st2, stdout, stderr, kill, out2, dur, title, item_id2).await;
    });
    Ok(())
}

/// 失败/取消任务重试（BUG-759/P0）：仅 failed/canceled；重算产物名（不覆盖既有成品），
/// 清空历史进度后重新入队。
pub async fn retry(st: Arc<AppState>, id: i64) -> Result<TranscodeJob, String> {
    let mut j = st
        .store
        .get_transcode_job(id)
        .await
        .map_err(|e| format!("load job: {e}"))?
        .ok_or_else(|| "job not found".to_string())?;
    if j.status != "failed" && j.status != "canceled" {
        return Err("only failed/canceled jobs can be retried".to_string());
    }
    let out = PathBuf::from(&j.output_path);
    let dir = out
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "bad output path".to_string())?;
    let stem = out
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("output")
        .to_string();
    j.output_path = unique_output(&dir, &stem, &j.params.container).to_string_lossy().into_owned();
    j.status = "queued".to_string();
    j.progress = 0.0;
    j.out_time_sec = 0;
    j.speed = None;
    j.out_bytes = None;
    j.new_item_id = None;
    j.error = None;
    j.finished_at = None;
    j.pid = None;
    j.eta_sec = None;
    st.store
        .update_transcode_job(&j)
        .await
        .map_err(|e| format!("persist retry: {e}"))?;
    sched_notify();
    Ok(j)
}

/// 清掉全部已结束任务（done/failed/canceled），返回删除数。
pub async fn clear_finished(st: &AppState) -> Result<u64, String> {
    st.store
        .clear_finished_transcode_jobs()
        .await
        .map_err(|e| format!("clear finished: {e}"))
}

/// 监视一个转码任务：读进度 → 等结束 → 成功注册条目 / 失败清理。
#[allow(clippy::too_many_arguments)]
async fn supervise(
    id: i64,
    st: Arc<AppState>,
    stdout: tokio::process::ChildStdout,
    stderr: tokio::process::ChildStderr,
    kill: Arc<tokio::sync::Mutex<Option<tokio::process::Child>>>,
    out: PathBuf,
    duration: Option<i64>,
    title: String,
    item_id: i64,
) {
    use tokio::io::AsyncBufReadExt;

    // stderr 单独收：失败时它是唯一的真原因（ffmpeg 的错误全在这里）。
    let err_tail = tokio::spawn(async move {
        let mut tail: Vec<String> = Vec::new();
        let mut lines = tokio::io::BufReader::new(stderr).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            if l.trim().is_empty() {
                continue;
            }
            tail.push(l);
            if tail.len() > 20 {
                tail.remove(0);
            }
        }
        tail.join(" | ")
    });

    let mut block = ProgressBlock::default();
    let mut lines = tokio::io::BufReader::new(stdout).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if !block.feed(&line) {
            continue;
        }
        let out_us = block.out_time_us.unwrap_or(0);
        let secs = out_us / 1_000_000;
        let pct = match duration.filter(|d| *d > 0) {
            Some(d) => (secs as f64 / d as f64).clamp(0.0, 1.0),
            None => 0.0,
        };
        let speed = block.speed.clone();
        let bytes = block.total_size;
        patch(id, |j| {
            j.out_time_sec = secs;
            j.progress = pct;
            j.speed = speed.clone();
            if let Some(b) = bytes {
                j.out_bytes = Some(b);
            }
        });
        // BUG-759/P0：进度落库（每次进度块 ≈1/s，量级可接受）——
        // daemon 重启后队列记录仍带最后进度，不再是「重启即蒸发」。
        if let Some(j) = get(&st, id).await {
            let _ = st.store.update_transcode_job(&j).await;
        }
        block = ProgressBlock::default();
    }

    let status = {
        let mut guard = kill.lock().await;
        match guard.as_mut() {
            Some(c) => c.wait().await.map(|s| s.success()).unwrap_or(false),
            None => false,
        }
    };
    let tail = err_tail.await.unwrap_or_default();
    let canceled = get(&st, id)
        .await
        .map(|j| j.status == "canceled")
        .unwrap_or(false);

    if status && !canceled {
        let size = tokio::fs::metadata(&out).await.ok().map(|m| m.len() as i64);
        // 注册为新条目：源条目/源字节不动。`ref` 用绝对路径（与本地导入同形，
        // 库内规范形式由 `resolve_item_path` 的绝对路径分支原样保留）。
        let out_str = out.to_string_lossy().into_owned();
        let new_id = st
            .store
            .upsert_media_item(
                "local",
                &out_str,
                &title,
                "video",
                Some(&out_str),
                size,
                duration,
                None,
            )
            .await
            .ok();
        if let Some(i) = new_id {
            // BUG-1077：产物必须挂回**源条目所在的那一集**，作为备用源出现在原视频
            // 详情的源列表里，而不是自成一剧（旧行为：产物另开一部剧 ⇒ 用户回到原视频
            // 详情看不到正确源）。身份用源 item_id→episode，不用 content_hash ——
            // 转码产物字节与源不同，hash 必然不等，BUG-810 的 hash 归并对它不可达。
            let attached = match st.store.main_episode_id_of_item(item_id).await {
                Ok(Some(ep)) => {
                    let attached = st.store.attach_episode_source(ep, i).await.unwrap_or(false);
                    if attached {
                        // BUG-1350：转码产物挂回是写路径；产物未标 verdict，既有干净主不会被它挤掉。
                        let _ = st.store.auto_pick_primary(ep).await;
                    }
                    attached
                }
                _ => false,
            };
            if !attached {
                // 源不在任何剧集（如单条未成剧的直流条目）：回退成单集剧集，
                // 至少保证产物在媒体库有归属、不被静默丢弃（D18「视频=剧集」）。
                let _ = st.store.file_items_into_series(&[i]).await;
            }
            // BUG-1077：经共通 SSE 通道广播完成事件 —— 视频详情源列表读会话缓存，
            // 不主动告知就只能等用户手动刷新才看到新源（与 BUG-985 config 同型）。
            if let Some(tx) = &st.media_events {
                let _ = tx.send(orig_core::protocol::SseEvent::MediaChanged(
                    serde_json::json!({
                        "itemId": item_id,
                        "newItemId": i,
                        "jobId": id,
                        "attached": attached,
                    }),
                ));
            }
        }
        patch(id, |j| {
            j.status = "done".to_string();
            j.progress = 1.0;
            j.finished_at = Some(now_secs());
            j.out_bytes = size;
            j.new_item_id = new_id;
            j.pid = None;
            if let Some(d) = duration {
                j.out_time_sec = d;
            }
        });
        persist_final(&st, id).await;
        remove_slot(id);
        // 任务离开 running：踢调度器派下一个（成功/失败都放出了资源位）。
        sched_notify();
        st.push_log(&format!(
            "transcode #{id}: item {item_id} -> {} (new item {:?})",
            out.display(),
            new_id
        ));
    } else {
        // 失败 / 取消：删半成品 + 留原因（不留 .part 垃圾，也不留半截 mp4）。
        let _ = tokio::fs::remove_file(&out).await;
        let msg = if canceled {
            "已取消".to_string()
        } else if tail.is_empty() {
            "ffmpeg 执行失败（无 stderr 输出）".to_string()
        } else {
            tail
        };
        patch(id, |j| {
            if j.status != "canceled" {
                j.status = "failed".to_string();
            }
            j.error = Some(msg.clone());
            j.finished_at = Some(now_secs());
            j.pid = None;
        });
        persist_final(&st, id).await;
        remove_slot(id);
        // 任务离开 running：踢调度器派下一个。
        sched_notify();
        st.push_log(&format!("transcode #{id}: item {item_id} stopped ({msg})"));
    }
}

/// 终态后从进程注册表摘除（kill 句柄已无意义，留着只会让 `list` 的镜像覆盖越盖越多）。
fn remove_slot(id: i64) {
    let mut g = slots().lock().unwrap_or_else(|e| e.into_inner());
    g.retain(|s| s.job.id != id);
}

/// 把内存镜像的当前态落库（终态一次性写入；失败仅记日志，不阻断状态机）。
async fn persist_final(st: &AppState, id: i64) {
    if let Some(j) = get(st, id).await {
        if let Err(e) = st.store.update_transcode_job(&j).await {
            st.push_log(&format!("WARN transcode #{id} persist failed: {e}"));
        }
    }
}

/// ffmpeg 版本（首行 `ffmpeg version X …` 的 X）。探测一次缓存，key = 可执行文件路径 ——
/// 换路径要重探（BUG-750 同一条理由：不许每次请求都 spawn）。
pub async fn ffmpeg_version(ffmpeg: &Path) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = ffmpeg.to_string_lossy().into_owned();
    if let Some(hit) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return hit.clone();
    }
    let mut cmd = tokio::process::Command::new(ffmpeg);
    cmd.arg("-version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    let version = match cmd.output().await {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            parse_version(&text)
        }
        _ => None,
    };
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, version.clone());
    version
}

/// 从 `ffmpeg -version` 输出首行解析版本号（纯函数，可单测）。
///
/// 形态：`ffmpeg version 9.0.2-full_build-www.gyan.dev Copyright (c) ...`
/// 也可能是 `ffmpeg version n7.1 ...` / `ffmpeg version git-2024-…`。
pub fn parse_version(text: &str) -> Option<String> {
    let first = text.lines().next()?.trim();
    let rest = first.strip_prefix("ffmpeg version ")?;
    let token = rest.split_whitespace().next()?;
    if token.is_empty() {
        None
    } else {
        Some(token.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p() -> TranscodeParams {
        TranscodeParams::default()
    }

    /// ETA 推导（BUG-759/P0）：running + 有时长 + 速度可解析才给值。
    #[test]
    fn eta_derived_from_speed_and_remaining() {
        let mut j = TranscodeJob {
            id: 1,
            item_id: 1,
            source_title: "t".into(),
            source_path: "a".into(),
            output_path: "b".into(),
            params: p(),
            status: "running".into(),
            progress: 0.5,
            out_time_sec: 100,
            duration_sec: Some(400),
            speed: Some("2.0x".into()),
            out_bytes: None,
            new_item_id: None,
            error: None,
            created_at: 0,
            finished_at: None,
            command: String::new(),
            pid: None,
            eta_sec: None,
            kind: "transcode".into(),
            item_ids: vec![],
            slice: SliceParams::default(),
            compress: None,
        };
        let j2 = with_eta(j.clone());
        assert_eq!(j2.eta_sec, Some(150)); // (400-100)/2.0

        // 终态不给 ETA（done/queued 都不该编数字）。
        j.status = "done".into();
        assert_eq!(with_eta(j.clone()).eta_sec, None);
        // 速度解析不出 → None。
        j.status = "running".into();
        j.speed = Some("??".into());
        assert_eq!(with_eta(j.clone()).eta_sec, None);
        // 已超时长（负剩余）→ None。
        j.speed = Some("1.0x".into());
        j.out_time_sec = 500;
        assert_eq!(with_eta(j).eta_sec, None);
    }

    /// 软件编码 + mp4 + 缩放的完整 argv：位置与取值都钉住。
    #[test]
    fn build_args_software_mp4_with_scale() {
        let mut params = p();
        params.quality = 20;
        params.scale_height = Some(720);
        let a = build_args(
            Path::new("/in/a.mkv"),
            Path::new("/out/a.mp4"),
            &params,
            &[],
        );
        let joined = a.join(" ");
        assert!(joined.contains("-i /in/a.mkv"), "{joined}");
        assert!(joined.contains("-c:v libx264"), "{joined}");
        assert!(joined.contains("-crf 20"), "{joined}");
        assert!(joined.contains("-preset medium"), "{joined}");
        assert!(joined.contains("-vf scale=-2:720"), "{joined}");
        assert!(joined.contains("-c:a aac -b:a 128k"), "{joined}");
        assert!(joined.contains("-movflags +faststart"), "{joined}");
        assert_eq!(a.last().map(String::as_str), Some("/out/a.mp4"));
        // `-progress` 必须在输入之前（它是全局选项，放到输出侧会被当输出参数）。
        let ipos = a.iter().position(|x| x == "-i").unwrap();
        let ppos = a.iter().position(|x| x == "-progress").unwrap();
        assert!(ppos < ipos);
    }

    /// NVENC 走 CQ 而不是 CRF，且不带 `-preset`（NVENC 的 preset 是 p1..p7，语义不同）。
    #[test]
    fn build_args_nvenc_uses_cq() {
        let mut params = p();
        params.video_encoder = "h264_nvenc".to_string();
        params.quality = 26;
        let a = build_args(Path::new("a.mp4"), Path::new("b.mp4"), &params, &[]).join(" ");
        assert!(a.contains("-rc vbr -cq 26 -b:v 0"), "{a}");
        assert!(!a.contains("-crf"), "{a}");
        assert!(!a.contains("-preset"), "{a}");
    }

    /// 音频 copy / none 都必须真的改变参数（不是只改 UI 文案）。
    #[test]
    fn build_args_audio_copy_and_none() {
        let mut params = p();
        params.audio_encoder = "copy".to_string();
        let a = build_args(Path::new("a"), Path::new("b"), &params, &[]).join(" ");
        assert!(a.contains("-c:a copy"), "{a}");

        params.audio_encoder = "none".to_string();
        let a = build_args(Path::new("a"), Path::new("b"), &params, &[]).join(" ");
        assert!(a.contains("-an"), "{a}");
        assert!(!a.contains("-c:a"), "{a}");
    }

    /// mkv 不加 faststart（那是 mp4 的 moov 前置开关）。
    #[test]
    fn build_args_mkv_has_no_faststart() {
        let mut params = p();
        params.container = "mkv".to_string();
        let a = build_args(Path::new("a"), Path::new("b"), &params, &[]).join(" ");
        assert!(!a.contains("faststart"), "{a}");
    }

    /// AV1 软件编码器 `libaom-av1`：`cpu-used` 来自速度档，且必须带 `-row-mt 1`。
    #[test]
    fn build_args_av1_libaom_uses_cpu_used() {
        let mut params = p();
        params.video_encoder = "libaom-av1".to_string();
        params.speed_preset = "fast".to_string();
        let a = build_args(Path::new("a"), Path::new("b"), &params, &[]).join(" ");
        assert!(a.contains("-c:v libaom-av1"), "{a}");
        assert!(a.contains("-crf 23"), "{a}");
        assert!(a.contains("-cpu-used 4"), "{a}");
        assert!(a.contains("-row-mt 1"), "{a}");
        assert!(!a.contains("-preset fast"), "{a}");
    }

    /// AV1 软件编码器 `svt-av1`：速度档映射到 SVT 自己的 `-preset`（medium→8）。
    #[test]
    fn build_args_av1_svt_uses_svt_preset() {
        let mut params = p();
        params.video_encoder = "svt-av1".to_string();
        params.speed_preset = "slow".to_string();
        let a = build_args(Path::new("a"), Path::new("b"), &params, &[]).join(" ");
        assert!(a.contains("-c:v svt-av1"), "{a}");
        assert!(a.contains("-crf 23"), "{a}");
        assert!(a.contains("-preset 6"), "{a}");
        assert!(!a.contains("-cpu-used"), "{a}");
    }

    /// AV1 硬件编码器 `av1_nvenc`：走 CQ（同 h264_nvenc 族），不带 `-preset`。
    #[test]
    fn build_args_av1_nvenc_uses_cq() {
        let mut params = p();
        params.video_encoder = "av1_nvenc".to_string();
        params.quality = 25;
        let a = build_args(Path::new("a"), Path::new("b"), &params, &[]).join(" ");
        assert!(a.contains("-rc vbr -cq 25 -b:v 0"), "{a}");
        assert!(!a.contains("-crf"), "{a}");
        assert!(!a.contains("-preset"), "{a}");
    }

    /// 非法入参一律拒绝：不认识的编码器 / 越界质量 / 非法容器 / 非法缩放。
    #[test]
    fn validate_rejects_illegal_params() {
        assert!(validate(&p()).is_ok());

        let mut bad = p();
        bad.video_encoder = "h264_qsv".to_string();
        assert!(validate(&bad).is_err(), "非白名单编码器必须拒绝");

        let mut bad = p();
        bad.quality = 60;
        assert!(validate(&bad).is_err());

        let mut bad = p();
        bad.container = "avi".to_string();
        assert!(validate(&bad).is_err());

        let mut bad = p();
        bad.scale_height = Some(999);
        assert!(validate(&bad).is_err());

        let mut bad = p();
        bad.audio_encoder = "mp3".to_string();
        assert!(validate(&bad).is_err());

        let mut bad = p();
        bad.speed_preset = "insane".to_string();
        assert!(validate(&bad).is_err());
    }

    /// `-progress` 输出按块解析：`out_time_us` 是微秒，`progress=end` 收块。
    #[test]
    fn progress_block_parses_ffmpeg_output() {
        let mut b = ProgressBlock::default();
        assert!(!b.feed("frame=120"));
        assert!(!b.feed("out_time_us=2500000"));
        assert!(!b.feed("speed=1.75x"));
        assert!(!b.feed("total_size=1048576"));
        assert!(b.feed("progress=continue"));
        assert_eq!(b.out_time_us, Some(2_500_000));
        assert_eq!(b.speed.as_deref(), Some("1.75x"));
        assert_eq!(b.total_size, Some(1_048_576));
        assert!(!b.done);

        let mut end = ProgressBlock::default();
        assert!(end.feed("progress=end"));
        assert!(end.done);
    }

    /// `out_time_us` 为负（ffmpeg 在首帧前会吐 -1）不写入 —— 否则进度会回跳。
    #[test]
    fn progress_ignores_negative_out_time() {
        let mut b = ProgressBlock::default();
        b.feed("out_time_us=-1");
        assert_eq!(b.out_time_us, None);
    }

    #[test]
    fn parse_version_from_banner() {
        assert_eq!(
            parse_version("ffmpeg version 9.0.2-full_build-www.gyan.dev Copyright (c) 2000-2023"),
            Some("9.0.2-full_build-www.gyan.dev".to_string())
        );
        assert_eq!(
            parse_version("ffmpeg version n7.1 Copyright (c)"),
            Some("n7.1".to_string())
        );
        assert_eq!(parse_version("not ffmpeg"), None);
    }

    /// BUG-757：解码侧输入参数必须落在 `-i` 之前（ffmpeg 语法要求），且
    /// `input_pre` 为空时 argv 与旧签名逐字一致（不夹带任何 -hwaccel）。
    #[test]
    fn build_args_hwaccel_input_lands_before_input() {
        let params = p();
        let pre = vec!["-hwaccel".to_string(), "cuda".to_string()];
        let a = build_args(Path::new("a.mp4"), Path::new("b.mp4"), &params, &pre);
        let joined = a.join(" ");
        assert!(
            joined.contains("-hwaccel cuda -i a.mp4"),
            "输入侧参数必须紧贴 -i 之前: {joined}"
        );
        let i_pos = a.iter().position(|x| x == "-i").expect("-i exists");
        assert_eq!(&a[i_pos - 2], "-hwaccel");
        assert_eq!(&a[i_pos - 1], "cuda");
        // 反向证伪：空 input_pre ⇒ 命令里没有任何 -hwaccel（hw_decode=off 语义）。
        let b = build_args(Path::new("a.mp4"), Path::new("b.mp4"), &params, &[]);
        assert!(!b.join(" ").contains("-hwaccel"), "off 不得出现硬解参数");
    }

    /// BUG-757：旧参数 JSON（无 hwDecode 字段）反序列化必须落 `inherit` ——
    /// 存量任务/旧客户端不能因为缺字段而悄悄变纯软解。
    #[test]
    fn params_without_hw_decode_field_default_to_inherit() {
        let json = r#"{"videoEncoder":"libx264","quality":23,"speedPreset":"medium","scaleHeight":null,"container":"mp4","audioEncoder":"aac","audioBitrateKbps":128}"#;
        let params: TranscodeParams = serde_json::from_str(json).expect("legacy params parse");
        assert_eq!(params.hw_decode, HW_DECODE_INHERIT);
    }

    /// BUG-757：非法 hw_decode 一律拒绝（端点层转 422），不静默纠正。
    #[test]
    fn validate_rejects_illegal_hw_decode() {
        let mut bad = p();
        bad.hw_decode = "cuda".to_string();
        assert!(validate(&bad).is_err(), "hw_decode 只许 inherit/off");
        let mut ok = p();
        ok.hw_decode = HW_DECODE_OFF.to_string();
        assert!(validate(&ok).is_ok());
    }

    /// 切片 argv：零转码（`-c copy`）、`-f segment`、段参数全部就位、绝不重编码。
    #[test]
    fn build_slice_args_zero_transcode() {
        let p = SliceParams::default();
        let a = build_slice_args(Path::new("/in/a.mp4"), "out_%03d.mp4", &p).join(" ");
        assert!(a.contains("-i /in/a.mp4"), "{a}");
        assert!(a.contains("-map 0"), "{a}");
        assert!(a.contains("-c copy"), "{a}"); // 零转码铁律
        assert!(a.contains("-f segment"), "{a}");
        assert!(a.contains("-segment_time 10.000"), "{a}");
        assert!(a.contains("-reset_timestamps 1"), "{a}");
        assert!(a.contains("-segment_format mp4"), "{a}");
        assert!(a.contains("-movflags +faststart"), "{a}");
        assert!(a.ends_with("out_%03d.mp4"), "{a}");
        // 绝不能出现重编码痕迹（与模式 A 严格区分）。
        assert!(!a.contains("-crf"), "{a}");
        assert!(!a.contains("-c:v"), "{a}");
        assert!(!a.contains("-preset"), "{a}");
    }

    /// 切片自定义参数必须真改 argv（不是只改 UI 文案）。
    #[test]
    fn build_slice_args_custom_params() {
        let mut p = SliceParams::default();
        p.segment_time = 30.0;
        p.reset_timestamps = false;
        p.faststart = false;
        p.format = "mkv".to_string();
        let a = build_slice_args(Path::new("a"), "seg_%d.mkv", &p).join(" ");
        assert!(a.contains("-segment_time 30.000"), "{a}");
        assert!(a.contains("-reset_timestamps 0"), "{a}");
        assert!(a.contains("-segment_format mkv"), "{a}");
        assert!(!a.contains("faststart"), "{a}");
    }

    /// 切片非法入参一律拒绝（端点层转 422）。
    #[test]
    fn validate_slice_rejects_bad() {
        assert!(validate_slice(&SliceParams::default()).is_ok());
        let mut bad = SliceParams::default();
        bad.segment_time = 0.0;
        assert!(validate_slice(&bad).is_err(), "段长必须 >0");
        let mut bad = SliceParams::default();
        bad.format = "avi".to_string();
        assert!(validate_slice(&bad).is_err(), "仅允许 mp4/mkv/mov");
    }

    /// sanitize_title：NTFS 非法字符、控制符、空白折叠、空与超长边界。
    #[test]
    fn sanitize_title_handles_illegal_and_bounds() {
        assert_eq!(sanitize_title("a/b:c*"), "a_b_c_", "NTFS 非法字符 → _");
        assert_eq!(sanitize_title("x\u{0000}y"), "x_y", "控制符 → _");
        assert_eq!(sanitize_title("  hello   world  "), "hello world", "空白折叠");
        assert_eq!(sanitize_title("   "), "collection", "纯空白 → 默认名");
        assert_eq!(sanitize_title(""), "collection", "空串 → 默认名");
        assert_eq!(sanitize_title("剧集 第一季"), "剧集 第一季", "非 ASCII 合法字符保留");
        let long = "a".repeat(200);
        let out = sanitize_title(&long);
        assert_eq!(out.len(), 80, "超长截到 80");
        assert!(out.chars().all(|c| c == 'a'), "截断不引入非法字符");
    }
}
