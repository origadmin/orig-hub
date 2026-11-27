//! `.ohc` schema=3 自包含多视频容器的字节层（BUG-1196）。
//!
//! 唯一字节真源：`docs/standards/ohc-format.md §2–§5`。本文件只实现该规格，
//! 不发明字段、不读外部路径、不把业务元数据写进文件。schema=2 JSON 由路由层
//! 按首字节 `0x7B` 分流到兼容读，不进本模块。
//!
//! 校验算法 xxHash64(seed=0) 自实现（零新依赖），支持流式喂入，避免为算
//! `media_checksum` 把所有 payload 再复制一份到内存。

use std::fmt;

pub const MAGIC: [u8; 8] = [0x4F, 0x48, 0x43, 0x33, 0x0D, 0x0A, 0x1A, 0x0A];
pub const HEADER_SIZE: usize = 64;
pub const RECORD_SIZE: usize = 80;
pub const MAX_ITEMS: usize = 1_000_000;
pub const FLAGS_DEFAULT: u32 = 0x0000_0007; // bit0 自包含 / bit1 索引校验 / bit2 媒体校验

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OhcError {
    BadMagic,
    UnsupportedSchema,
    UnsupportedMinor,
    BadHeaderSize,
    UnknownFlags,
    BadRecordTable,
    BadPayloadLayout,
    TruncatedOrTrailingBytes,
    ChecksumMismatch,
    PayloadHashMismatch,
    MediaChecksumMismatch,
}

impl OhcError {
    /// 路由统一映射为 HTTP 422 的原因串（与规格 §5.2 表逐字一致）。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BadMagic => "bad magic",
            Self::UnsupportedSchema => "unsupported schema",
            Self::UnsupportedMinor => "unsupported minor",
            Self::BadHeaderSize => "bad header size",
            Self::UnknownFlags => "unknown flags",
            Self::BadRecordTable => "bad record table",
            Self::BadPayloadLayout => "bad payload layout",
            Self::TruncatedOrTrailingBytes => "truncated or trailing bytes",
            Self::ChecksumMismatch => "checksum mismatch",
            Self::PayloadHashMismatch => "payload hash mismatch",
            Self::MediaChecksumMismatch => "media checksum mismatch",
        }
    }
}

impl fmt::Display for OhcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::error::Error for OhcError {}

#[derive(Debug, Clone)]
pub struct OhcItem {
    pub episode_index: u32,
    pub season: i16,
    pub episode_no: i16,
    pub episode_part: u8,
    pub container_format: u8,
    pub video_codec: u8,
    pub audio_codec: u8,
    pub video_profile: u8,
    pub pixel_format: u8,
    pub bit_depth: u8,
    pub channels: u8,
    pub base: u64,
    pub total: u64,
    pub duration_ms: u64,
    pub size_bytes: u64,
    pub width: u16,
    pub height: u16,
    pub sample_rate_hz: u32,
    pub bitrate_kbps: u32,
    /// 0 未探测 / 1 可播 / 2 不可播。
    pub playable: u8,
    /// 0 不可定位/未探测 / 1 可定位。
    pub seekable: u8,
    /// 0 未探测 / 1 安全 / 2 跨内核分歧 / 3 静默失败。
    pub audio_risk: u8,
    pub payload_hash: u64,
    /// 写入时携带完整可播媒体容器字节；解析结果不带（按 base/total 从文件直投）。
    pub payload: Vec<u8>,
}

impl Default for OhcItem {
    fn default() -> Self {
        Self {
            episode_index: 0,
            season: -1,
            episode_no: -1,
            episode_part: 0,
            container_format: 0,
            video_codec: 0,
            audio_codec: 0,
            video_profile: 0,
            pixel_format: 0,
            bit_depth: 0,
            channels: 0,
            base: 0,
            total: 0,
            duration_ms: 0,
            size_bytes: 0,
            width: 0,
            height: 0,
            sample_rate_hz: 0,
            bitrate_kbps: 0,
            playable: 0,
            seekable: 0,
            audio_risk: 0,
            payload_hash: 0,
            payload: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct OhcContainer {
    pub items: Vec<OhcItem>,
    pub payload_start: u64,
    pub payload_length: u64,
}

fn le_u16(b: &[u8], at: usize) -> Result<u16, OhcError> {
    let s = b.get(at..at + 2).ok_or(OhcError::TruncatedOrTrailingBytes)?;
    Ok(u16::from_le_bytes([s[0], s[1]]))
}

fn le_u32(b: &[u8], at: usize) -> Result<u32, OhcError> {
    let s = b.get(at..at + 4).ok_or(OhcError::TruncatedOrTrailingBytes)?;
    Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn le_i16(b: &[u8], at: usize) -> Result<i16, OhcError> {
    Ok(le_u16(b, at)? as i16)
}

fn le_u64(b: &[u8], at: usize) -> Result<u64, OhcError> {
    let s = b.get(at..at + 8).ok_or(OhcError::TruncatedOrTrailingBytes)?;
    let mut a = [0u8; 8];
    a.copy_from_slice(&s[..8]);
    Ok(u64::from_le_bytes(a))
}

fn put_u16(out: &mut [u8], at: usize, v: u16) {
    out[at..at + 2].copy_from_slice(&v.to_le_bytes());
}

fn put_u32(out: &mut [u8], at: usize, v: u32) {
    out[at..at + 4].copy_from_slice(&v.to_le_bytes());
}

fn put_u64(out: &mut [u8], at: usize, v: u64) {
    out[at..at + 8].copy_from_slice(&v.to_le_bytes());
}

fn align8(x: u64) -> u64 {
    (x + 7) & !7u64
}

fn in_set(v: u8, allowed: &[u8]) -> bool {
    allowed.contains(&v)
}

/// `parse_ohc_bytes`：规格 §5.2 的 11 步逐字实现。
pub fn parse_ohc_bytes(bytes: &[u8]) -> Result<OhcContainer, OhcError> {
    // 1. 长度下限
    if bytes.len() < HEADER_SIZE {
        return Err(OhcError::TruncatedOrTrailingBytes);
    }
    // 2. magic
    if bytes[0..8] != MAGIC {
        return Err(OhcError::BadMagic);
    }
    // 3. major / minor
    if bytes[8] != 3 {
        return Err(OhcError::UnsupportedSchema);
    }
    if bytes[9] != 0 {
        return Err(OhcError::UnsupportedMinor);
    }
    // 4. header_size
    if le_u16(bytes, 0x0A)? != HEADER_SIZE as u16 {
        return Err(OhcError::BadHeaderSize);
    }
    // 5. flags 与头 reserved
    let flags = le_u32(bytes, 0x0C)?;
    if flags & 1 == 0 || flags & !0x0F != 0 {
        return Err(OhcError::UnknownFlags);
    }
    if le_u64(bytes, 0x30)? != 0 {
        return Err(OhcError::BadHeaderSize);
    }
    // 6. item_count / record_size
    let n = le_u32(bytes, 0x10)? as usize;
    if n > MAX_ITEMS || le_u32(bytes, 0x14)? != RECORD_SIZE as u32 {
        return Err(OhcError::BadRecordTable);
    }
    // 7. payload_start / payload_length / 长度恒等式
    let ps = le_u64(bytes, 0x18)? as usize;
    let pl = le_u64(bytes, 0x20)? as usize;
    if ps != HEADER_SIZE + n * RECORD_SIZE {
        return Err(OhcError::BadPayloadLayout);
    }
    if bytes.len() != ps + pl {
        return Err(OhcError::TruncatedOrTrailingBytes);
    }
    // 8. 逐条记录
    let items = parse_records(bytes, n)?;
    // 9. payload 链
    validate_payload_chain(&items, bytes.len(), ps as u64)?;
    // 10. 校验（逐集 payload_hash 优先，保证 F10 不被 media checksum 抢先）
    verify_checksums(bytes, &items, flags)?;
    Ok(OhcContainer {
        items,
        payload_start: ps as u64,
        payload_length: pl as u64,
    })
}

fn parse_records(bytes: &[u8], n: usize) -> Result<Vec<OhcItem>, OhcError> {
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let at = HEADER_SIZE + i * RECORD_SIZE;
        let s = bytes
            .get(at..at + RECORD_SIZE)
            .ok_or(OhcError::TruncatedOrTrailingBytes)?;
        let it = OhcItem {
            episode_index: le_u32(s, 0)?,
            season: le_i16(s, 4)?,
            episode_no: le_i16(s, 6)?,
            episode_part: s[8],
            container_format: s[9],
            video_codec: s[10],
            audio_codec: s[11],
            video_profile: s[12],
            pixel_format: s[13],
            bit_depth: s[14],
            channels: s[15],
            base: le_u64(s, 16)?,
            total: le_u64(s, 24)?,
            duration_ms: le_u64(s, 32)?,
            size_bytes: le_u64(s, 40)?,
            width: le_u16(s, 48)?,
            height: le_u16(s, 50)?,
            sample_rate_hz: le_u32(s, 52)?,
            bitrate_kbps: le_u32(s, 56)?,
            playable: s[60],
            seekable: s[61],
            audio_risk: s[62],
            payload_hash: le_u64(s, 64)?,
            payload: Vec::new(),
        };
        if it.episode_index != i as u32
            || it.episode_part > 2
            || !in_set(
                it.container_format,
                &[0, 1, 2, 3, 4, 9],
            )
            || it.video_codec > 9
            || it.audio_codec > 9
            || it.video_profile > 9
            || !in_set(it.pixel_format, &[0, 1, 2, 3, 4, 9])
            || !in_set(it.bit_depth, &[0, 8, 10, 12])
            || it.channels > 9
            || (it.sample_rate_hz != 0 && !(8_000..=192_000).contains(&it.sample_rate_hz))
            || it.playable > 2
            || it.seekable > 1
            || it.audio_risk > 3
            || s[63] != 0
            || s[72..80].iter().any(|x| *x != 0)
            || it.payload_hash == 0
        {
            return Err(OhcError::BadRecordTable);
        }
        if it.total == 0 {
            return Err(OhcError::BadPayloadLayout);
        }
        out.push(it);
    }
    Ok(out)
}

fn validate_payload_chain(items: &[OhcItem], file_len: usize, payload_start: u64) -> Result<(), OhcError> {
    if items.is_empty() {
        if payload_start != HEADER_SIZE as u64 || file_len != HEADER_SIZE {
            return Err(OhcError::BadPayloadLayout);
        }
        return Ok(());
    }
    let mut expect = payload_start;
    let mut last_end = 0u64;
    for it in items {
        if it.base != expect || it.base % 8 != 0 {
            return Err(OhcError::BadPayloadLayout);
        }
        let end = it.base.checked_add(it.total).ok_or(OhcError::BadPayloadLayout)?;
        if end > file_len as u64 {
            return Err(OhcError::BadPayloadLayout);
        }
        last_end = end;
        expect = align8(end);
    }
    if last_end != file_len as u64 {
        return Err(OhcError::BadPayloadLayout);
    }
    Ok(())
}

fn verify_checksums(bytes: &[u8], items: &[OhcItem], flags: u32) -> Result<(), OhcError> {
    let mut media = XxHasher::new(0);
    for it in items {
        let b = it.base as usize;
        let e = b.checked_add(it.total as usize).ok_or(OhcError::BadPayloadLayout)?;
        let seg = bytes.get(b..e).ok_or(OhcError::BadPayloadLayout)?;
        if xxhash64(seg) != it.payload_hash {
            return Err(OhcError::PayloadHashMismatch);
        }
        media.update(seg);
    }
    // 先比 media 再比 index：index_checksum 覆盖 0x00..0x38（含 media_checksum 字段），
    // 若先比 index，F11 翻 media_checksum 会被误报成 checksum mismatch。
    if flags & 0x04 != 0 && le_u64(bytes, 0x28)? != media.finish() {
        return Err(OhcError::MediaChecksumMismatch);
    }
    if flags & 0x02 != 0 {
        let payload_start = HEADER_SIZE + items.len() * RECORD_SIZE;
        let mut h = XxHasher::new(0);
        h.update(&bytes[0..0x38]);
        h.update(&bytes[HEADER_SIZE..payload_start]);
        if h.finish() != le_u64(bytes, 0x38)? {
            return Err(OhcError::ChecksumMismatch);
        }
    }
    Ok(())
}

/// `build_ohc_bytes`：规格 §5.3 的 9 步逐字实现。
pub fn build_ohc_bytes(items: &[OhcItem]) -> Result<Vec<u8>, OhcError> {
    if items.is_empty() || items.len() > MAX_ITEMS {
        return Err(OhcError::BadRecordTable);
    }
    let mut sorted = items.to_vec();
    sorted.sort_by_key(|x| x.episode_index);
    for (i, it) in sorted.iter_mut().enumerate() {
        it.episode_index = i as u32;
        if it.payload.is_empty() {
            return Err(OhcError::BadRecordTable);
        }
    }

    let n = sorted.len();
    let payload_start = HEADER_SIZE + n * RECORD_SIZE;
    let mut end = payload_start as u64;
    let mut media = XxHasher::new(0);
    for (i, it) in sorted.iter_mut().enumerate() {
        if i > 0 {
            end = align8(end);
        }
        it.base = end;
        it.total = it.payload.len() as u64;
        it.size_bytes = it.total;
        it.payload_hash = xxhash64(&it.payload);
        if it.payload_hash == 0 {
            return Err(OhcError::BadRecordTable);
        }
        media.update(&it.payload);
        end = end.checked_add(it.total).ok_or(OhcError::BadPayloadLayout)?;
    }
    let payload_length = end - payload_start as u64;

    let mut out = vec![0u8; payload_start];
    out[0..8].copy_from_slice(&MAGIC);
    out[8] = 3;
    out[9] = 0;
    put_u16(&mut out, 0x0A, HEADER_SIZE as u16);
    put_u32(&mut out, 0x0C, FLAGS_DEFAULT);
    put_u32(&mut out, 0x10, n as u32);
    put_u32(&mut out, 0x14, RECORD_SIZE as u32);
    put_u64(&mut out, 0x18, payload_start as u64);
    put_u64(&mut out, 0x20, payload_length);

    for (i, it) in sorted.iter().enumerate() {
        let at = HEADER_SIZE + i * RECORD_SIZE;
        let r = &mut out[at..at + RECORD_SIZE];
        put_u32(r, 0, it.episode_index);
        put_u16(r, 4, it.season as u16);
        put_u16(r, 6, it.episode_no as u16);
        r[8] = it.episode_part;
        r[9] = it.container_format;
        r[10] = it.video_codec;
        r[11] = it.audio_codec;
        r[12] = it.video_profile;
        r[13] = it.pixel_format;
        r[14] = it.bit_depth;
        r[15] = it.channels;
        put_u64(r, 16, it.base);
        put_u64(r, 24, it.total);
        put_u64(r, 32, it.duration_ms);
        put_u64(r, 40, it.size_bytes);
        put_u16(r, 48, it.width);
        put_u16(r, 50, it.height);
        put_u32(r, 52, it.sample_rate_hz);
        put_u32(r, 56, it.bitrate_kbps);
        r[60] = it.playable;
        r[61] = it.seekable;
        r[62] = it.audio_risk;
        r[63] = 0;
        put_u64(r, 64, it.payload_hash);
        r[72..80].fill(0);
    }

    for it in &sorted {
        let b = it.base as usize;
        if out.len() < b {
            out.resize(b, 0);
        }
        out.extend_from_slice(&it.payload);
    }

    // index_checksum 覆盖 0x00..0x38（含 media_checksum 字段），必须先写 media 再算 idx。
    put_u64(&mut out, 0x28, media.finish());
    let mut idx = XxHasher::new(0);
    idx.update(&out[0..0x38]);
    idx.update(&out[HEADER_SIZE..payload_start]);
    put_u64(&mut out, 0x38, idx.finish());

    // 自检：写出的字节必须能被自己解析，防止规格与实现漂移。
    parse_ohc_bytes(&out)?;
    Ok(out)
}

// ===== xxHash64(seed=0)：零依赖、流式、与标准 XXH64 完全一致 =====

const P1: u64 = 11400714785074694791;
const P2: u64 = 14029467366897019727;
const P3: u64 = 1609587929392839161;
const P4: u64 = 9650029242287828579;
const P5: u64 = 2870177450012600261;

fn round(acc: u64, input: u64) -> u64 {
    let a = acc.wrapping_add(input.wrapping_mul(P2));
    a.rotate_left(31).wrapping_mul(P1)
}

fn merge_round(acc: u64, val: u64) -> u64 {
    (acc ^ round(0, val)).wrapping_mul(P1).wrapping_add(P4)
}

pub struct XxHasher {
    seed: u64,
    total: u64,
    v: [u64; 4],
    mem: [u8; 32],
    mem_len: usize,
}

impl XxHasher {
    pub fn new(seed: u64) -> Self {
        Self {
            seed,
            total: 0,
            v: [
                seed.wrapping_add(P1).wrapping_add(P2),
                seed.wrapping_add(P2),
                seed,
                seed.wrapping_sub(P1),
            ],
            mem: [0u8; 32],
            mem_len: 0,
        }
    }

    fn stripe(&mut self, s: &[u8]) {
        self.v[0] = round(self.v[0], u64::from_le_bytes(s[0..8].try_into().unwrap()));
        self.v[1] = round(self.v[1], u64::from_le_bytes(s[8..16].try_into().unwrap()));
        self.v[2] = round(self.v[2], u64::from_le_bytes(s[16..24].try_into().unwrap()));
        self.v[3] = round(self.v[3], u64::from_le_bytes(s[24..32].try_into().unwrap()));
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total = self.total.wrapping_add(data.len() as u64);
        if self.mem_len > 0 {
            let need = 32 - self.mem_len;
            let take = need.min(data.len());
            self.mem[self.mem_len..self.mem_len + take].copy_from_slice(&data[..take]);
            self.mem_len += take;
            data = &data[take..];
            if self.mem_len == 32 {
                let block = self.mem;
                self.stripe(&block);
                self.mem_len = 0;
            }
        }
        while data.len() >= 32 {
            self.stripe(&data[..32]);
            data = &data[32..];
        }
        if !data.is_empty() {
            self.mem[..data.len()].copy_from_slice(data);
            self.mem_len = data.len();
        }
    }

    pub fn finish(&self) -> u64 {
        let mut h = if self.total >= 32 {
            let mut x = self.v[0]
                .rotate_left(1)
                .wrapping_add(self.v[1].rotate_left(7))
                .wrapping_add(self.v[2].rotate_left(12))
                .wrapping_add(self.v[3].rotate_left(18));
            for &val in &self.v {
                x = merge_round(x, val);
            }
            x
        } else {
            self.seed.wrapping_add(P5)
        };
        h = h.wrapping_add(self.total);
        let tail = &self.mem[..self.mem_len];
        let mut p = 0usize;
        while p + 8 <= tail.len() {
            let k = round(0, u64::from_le_bytes(tail[p..p + 8].try_into().unwrap()));
            h ^= k;
            h = h.rotate_left(27).wrapping_mul(P1).wrapping_add(P4);
            p += 8;
        }
        if p + 4 <= tail.len() {
            let k = u32::from_le_bytes(tail[p..p + 4].try_into().unwrap()) as u64;
            h ^= k.wrapping_mul(P1);
            h = h.rotate_left(23).wrapping_mul(P2).wrapping_add(P3);
            p += 4;
        }
        while p < tail.len() {
            h ^= (tail[p] as u64).wrapping_mul(P5);
            h = h.rotate_left(11).wrapping_mul(P1);
            p += 1;
        }
        h ^= h >> 33;
        h = h.wrapping_mul(P2);
        h ^= h >> 29;
        h = h.wrapping_mul(P3);
        h ^= h >> 32;
        h
    }
}

pub fn xxhash64(data: &[u8]) -> u64 {
    let mut h = XxHasher::new(0);
    h.update(data);
    h.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Vec<u8> {
        let mut a = OhcItem::default();
        a.payload = b"episode-one-payload".to_vec();
        a.season = 1;
        a.episode_no = 6;
        a.container_format = 1;
        a.video_codec = 1;
        a.audio_codec = 1;
        a.playable = 1;
        a.seekable = 1;
        a.audio_risk = 1;
        let mut b = OhcItem::default();
        b.payload = b"episode-two-payload".to_vec();
        b.season = 1;
        b.episode_no = 7;
        b.container_format = 2;
        b.video_codec = 4;
        b.audio_codec = 4;
        b.playable = 1;
        b.seekable = 1;
        b.audio_risk = 1;
        build_ohc_bytes(&[a, b]).expect("fixture")
    }

    #[test]
    fn xxhash64_matches_reference_vectors() {
        assert_eq!(xxhash64(b""), 0xef46db3751d8e999);
        assert_eq!(xxhash64(b"abc"), 0x44bc2cf5ad770999);
        let mut h = XxHasher::new(0);
        h.update(b"ab");
        h.update(b"c");
        assert_eq!(h.finish(), 0x44bc2cf5ad770999);
    }

    #[test]
    fn roundtrip_and_layout() {
        let bytes = fixture();
        let c = parse_ohc_bytes(&bytes).expect("parse");
        assert_eq!(c.items.len(), 2);
        assert_eq!(c.payload_start, 64 + 2 * 80);
        assert_eq!(c.items[0].episode_no, 6);
        assert_eq!(c.items[1].episode_no, 7);
        assert_eq!(bytes.len() as u64, c.payload_start + c.payload_length);
    }

    fn expect_err(mut bytes: Vec<u8>, edit: impl FnOnce(&mut Vec<u8>), want: OhcError) {
        edit(&mut bytes);
        assert_eq!(parse_ohc_bytes(&bytes).err(), Some(want));
    }

    #[test]
    fn f01_bad_magic() {
        expect_err(fixture(), |b| b[0] = 0x41, OhcError::BadMagic);
    }

    #[test]
    fn f02_unsupported_schema() {
        expect_err(fixture(), |b| b[8] = 2, OhcError::UnsupportedSchema);
    }

    #[test]
    fn f03_unsupported_minor() {
        expect_err(fixture(), |b| b[9] = 1, OhcError::UnsupportedMinor);
    }

    #[test]
    fn f04_bad_header_size() {
        expect_err(fixture(), |b| put_u16(b, 0x0A, 63), OhcError::BadHeaderSize);
    }

    #[test]
    fn f05_unknown_flags() {
        expect_err(fixture(), |b| put_u32(b, 0x0C, 6), OhcError::UnknownFlags);
    }

    #[test]
    fn f06_bad_record_table() {
        expect_err(fixture(), |b| put_u32(b, 0x14, 79), OhcError::BadRecordTable);
    }

    #[test]
    fn f07_bad_payload_layout() {
        expect_err(fixture(), |b| put_u64(b, 0x40 + 16, 225), OhcError::BadPayloadLayout);
    }

    #[test]
    fn f08_truncated_or_trailing_bytes() {
        expect_err(fixture(), |b| { b.pop(); }, OhcError::TruncatedOrTrailingBytes);
    }

    #[test]
    fn f09_checksum_mismatch() {
        expect_err(fixture(), |b| b[0x38] ^= 1, OhcError::ChecksumMismatch);
    }

    #[test]
    fn f10_payload_hash_mismatch() {
        expect_err(fixture(), |b| {
            let ps = 64 + 2 * 80;
            b[ps] ^= 1;
        }, OhcError::PayloadHashMismatch);
    }

    #[test]
    fn f11_media_checksum_mismatch() {
        expect_err(fixture(), |b| b[0x28] ^= 1, OhcError::MediaChecksumMismatch);
    }
}
