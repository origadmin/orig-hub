//! 极简 MP4 采样表解析（BUG-1319）。
//!
//! 用途只有一个：入库前预检要在**不下载整片**的前提下，按时间点取出可解码的关键帧。
//! 裸字节切片做不到这件事 —— MP4 的样本偏移全在 `moov` 的 `stbl` 里，没有索引
//! 就只能拿到 `mdat` 中间的一段压缩数据，ffmpeg 必然报「无容器头」。
//!
//! 因此这里只解析视频轨的 `stts` / `stsc` / `stsz` / `stco`(`co64`) / `stss`，
//! 得到「每个样本在文件里的绝对偏移 + 时长 + 是否关键帧」。不解析 `stsd`、
//! 不解码、不改写盒子 —— 交给 ffmpeg 用索引 seek。
//!
//! 解析失败一律返回 `None`，调用方退回「未知」并写明原因，绝不猜。

/// 一个视频样本在文件中的位置与时间。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoSample {
    /// 样本首字节在文件中的绝对偏移。
    pub offset: u64,
    /// 样本字节数。
    pub size: u32,
    /// 样本展示时间（毫秒，从视频轨起点算）。
    pub time_ms: u64,
    /// 是否关键帧（`stss` 列出者；无 `stss` 时全部视为关键帧）。
    pub keyframe: bool,
}

/// 视频轨索引。
#[derive(Debug, Clone, Default)]
pub struct VideoIndex {
    pub timescale: u32,
    pub samples: Vec<VideoSample>,
}

impl VideoIndex {
    /// 时长（毫秒）。
    pub fn duration_ms(&self) -> u64 {
        self.samples.last().map(|s| s.time_ms).unwrap_or(0)
    }

    /// 取「不晚于 `target_ms` 的最后一个关键帧」；没有更早的关键帧时退回首个关键帧。
    ///
    /// 只取关键帧：单帧解码不依赖前序帧，非关键帧单独喂给解码器只会出花屏或空帧。
    pub fn keyframe_at_or_before(&self, target_ms: u64) -> Option<VideoSample> {
        let mut best: Option<VideoSample> = None;
        for s in &self.samples {
            if !s.keyframe {
                continue;
            }
            if s.time_ms <= target_ms {
                best = Some(*s);
            } else {
                break;
            }
        }
        best.or_else(|| self.samples.iter().find(|s| s.keyframe).copied())
    }
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4)
        .map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn be64(b: &[u8], at: usize) -> Option<u64> {
    b.get(at..at + 8).map(|s| {
        let mut a = [0u8; 8];
        a.copy_from_slice(s);
        u64::from_be_bytes(a)
    })
}

/// 遍历一层盒子，返回 `(类型, 内容切片)`。支持 64 位长度（size==1）。
fn boxes(buf: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while at + 8 <= buf.len() {
        let size32 = match be32(buf, at) {
            Some(v) => v as u64,
            None => break,
        };
        let mut kind = [0u8; 4];
        kind.copy_from_slice(&buf[at + 4..at + 8]);
        let (size, header) = if size32 == 1 {
            match be64(buf, at + 8) {
                Some(v) => (v, 16usize),
                None => break,
            }
        } else if size32 == 0 {
            ((buf.len() - at) as u64, 8usize)
        } else {
            (size32, 8usize)
        };
        if size < header as u64 || at as u64 + size > buf.len() as u64 {
            break;
        }
        let body_start = at + header;
        let body_end = (at as u64 + size) as usize;
        out.push((kind, &buf[body_start..body_end]));
        at = body_end;
    }
    out
}

fn child<'a>(buf: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(buf).into_iter().find(|(k, _)| k == kind).map(|(_, b)| b)
}

fn children<'a>(buf: &'a [u8], kind: &[u8; 4]) -> Vec<&'a [u8]> {
    boxes(buf)
        .into_iter()
        .filter(|(k, _)| k == kind)
        .map(|(_, b)| b)
        .collect()
}

/// 从 `moov` 内容解析视频轨索引。
pub fn parse_video_index(moov: &[u8]) -> Option<VideoIndex> {
    let moov_body = child(moov, b"moov").unwrap_or(moov);
    for trak in children(moov_body, b"trak") {
        let Some(mdia) = child(trak, b"mdia") else { continue };
        let Some(hdlr) = child(mdia, b"hdlr") else { continue };
        // hdlr: version/flags(4) pre_defined(4) handler_type(4)
        let handler = hdlr.get(8..12)?;
        if handler != b"vide" {
            continue;
        }
        let timescale = child(mdia, b"mdhd")
            .and_then(|mdhd| {
                let version = *mdhd.first()?;
                if version == 1 {
                    be32(mdhd, 20)
                } else {
                    be32(mdhd, 12)
                }
            })
            .unwrap_or(0);
        let Some(stbl) = child(child(mdia, b"minf")?, b"stbl") else { continue };
        if let Some(idx) = parse_stbl(stbl, timescale) {
            if !idx.samples.is_empty() {
                return Some(idx);
            }
        }
    }
    None
}

fn parse_stbl(stbl: &[u8], timescale: u32) -> Option<VideoIndex> {
    let stsz = child(stbl, b"stsz")?;
    let stco = child(stbl, b"stco").or_else(|| child(stbl, b"co64"))?;
    let is_co64 = child(stbl, b"co64").is_some() && child(stbl, b"stco").is_none();
    let stsc = child(stbl, b"stsc")?;
    let stts = child(stbl, b"stts")?;

    // stsz: version/flags(4) sample_size(4) sample_count(4) [entry_size...]
    let uniform = be32(stsz, 4)?;
    let count = be32(stsz, 8)? as usize;
    if count == 0 {
        return None;
    }
    let sizes: Vec<u32> = if uniform != 0 {
        vec![uniform; count]
    } else {
        (0..count)
            .map(|i| be32(stsz, 12 + i * 4))
            .collect::<Option<Vec<_>>>()?
    };

    // stco/co64: version/flags(4) entry_count(4) [offset...]
    let chunk_count = be32(stco, 4)? as usize;
    let chunk_offsets: Vec<u64> = (0..chunk_count)
        .map(|i| {
            if is_co64 {
                be64(stco, 8 + i * 8)
            } else {
                be32(stco, 8 + i * 4).map(u64::from)
            }
        })
        .collect::<Option<Vec<_>>>()?;

    // stsc: version/flags(4) entry_count(4) [first_chunk, samples_per_chunk, desc_id]...
    let stsc_count = be32(stsc, 4)? as usize;
    let mut stsc_entries: Vec<(u32, u32)> = Vec::with_capacity(stsc_count);
    for i in 0..stsc_count {
        let base = 8 + i * 12;
        stsc_entries.push((be32(stsc, base)?, be32(stsc, base + 4)?));
    }
    if stsc_entries.is_empty() {
        return None;
    }

    // stts: version/flags(4) entry_count(4) [sample_count, delta]...
    let stts_count = be32(stts, 4)? as usize;
    let mut deltas: Vec<u32> = Vec::with_capacity(count);
    for i in 0..stts_count {
        let base = 8 + i * 8;
        let n = be32(stts, base)?;
        let delta = be32(stts, base + 4)?;
        for _ in 0..n {
            deltas.push(delta);
            if deltas.len() >= count {
                break;
            }
        }
        if deltas.len() >= count {
            break;
        }
    }

    let keyframes: Option<Vec<u32>> = child(stbl, b"stss").and_then(|stss| {
        let n = be32(stss, 4)? as usize;
        (0..n)
            .map(|i| be32(stss, 8 + i * 4))
            .collect::<Option<Vec<_>>>()
    });

    // 按 stsc 把样本铺到各 chunk 上，累加得到每个样本的绝对偏移。
    let mut samples = Vec::with_capacity(count);
    let mut sample_no = 0usize;
    let mut time_units: u64 = 0;
    let mut sc_idx = 0usize;
    for (chunk_idx, chunk_off) in chunk_offsets.iter().enumerate() {
        let chunk_no = chunk_idx as u32 + 1;
        while sc_idx + 1 < stsc_entries.len() && chunk_no >= stsc_entries[sc_idx + 1].0 {
            sc_idx += 1;
        }
        let per_chunk = stsc_entries[sc_idx].1;
        let mut offset = *chunk_off;
        for _ in 0..per_chunk {
            if sample_no >= count {
                break;
            }
            let size = sizes[sample_no];
            let ms = if timescale > 0 {
                time_units.saturating_mul(1000) / timescale as u64
            } else {
                0
            };
            let keyframe = match keyframes.as_ref() {
                Some(list) => list.binary_search(&(sample_no as u32 + 1)).is_ok(),
                None => true,
            };
            samples.push(VideoSample {
                offset,
                size,
                time_ms: ms,
                keyframe,
            });
            offset = offset.saturating_add(size as u64);
            time_units = time_units.saturating_add(*deltas.get(sample_no).unwrap_or(&0) as u64);
            sample_no += 1;
        }
        if sample_no >= count {
            break;
        }
    }
    if samples.is_empty() {
        return None;
    }
    Some(VideoIndex { timescale, samples })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 用 ffmpeg 生成一个 moov 在文件尾的样本，验证索引解析与关键帧选择。
    #[test]
    fn parses_real_moov_with_tail_index() {
        let dir = std::env::temp_dir().join(format!("orig-mp4index-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sample.mp4");
        let ffmpeg = std::path::Path::new("ffmpeg");
        let ok = std::process::Command::new(ffmpeg)
            .args([
                "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                "testsrc=size=320x240:rate=25:duration=6",
                "-c:v", "libx264", "-g", "25", "-pix_fmt", "yuv420p",
            ])
            .arg(&path)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !ok {
            eprintln!("ffmpeg 不可用，跳过");
            return;
        }
        let bytes = std::fs::read(&path).unwrap();
        // 定位 moov（本夹具未加 faststart，moov 在尾部）。
        let mut moov_start = None;
        let mut i = bytes.len().saturating_sub(8);
        loop {
            if &bytes[i + 4..i + 8] == b"moov" {
                moov_start = Some(i);
                break;
            }
            if i == 0 {
                break;
            }
            i -= 1;
        }
        let moov_start = moov_start.expect("moov not found");
        let idx = parse_video_index(&bytes[moov_start..]).expect("parse index");
        assert!(idx.samples.len() >= 100, "samples={}", idx.samples.len());
        assert_eq!(idx.timescale, 12800);
        let dur = idx.duration_ms();
        assert!((5500..=6500).contains(&dur), "duration_ms={dur}");
        let kf = idx.keyframe_at_or_before(dur / 2).expect("keyframe");
        assert!(kf.keyframe);
        assert!(kf.offset < bytes.len() as u64);
        assert!(kf.size > 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
