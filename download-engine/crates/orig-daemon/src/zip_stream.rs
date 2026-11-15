//! 流式 ZIP（store-only）打包 —— 局域网共享的「整部剧打包下载」。
//!
//! 为什么不是 `zip` crate：`ZipWriter<W>` 要求 `W: Write + Seek`，只能先落临时文件
//! 再投递，等于把一部剧在磁盘上复制一遍（用户库动辄几十 GB）。这里直接产
//! `Stream<Item = Result<Bytes, io::Error>>`，配合 `Body::from_stream` 零落盘、
//! 零压缩（媒体字节已压缩，deflate 只烧 CPU 不省体积）。
//!
//! 格式要点（APPNOTE 6.3.x）：
//!  - 每个条目用 data descriptor（flag bit3）先写数据、后写 crc/size，避免预读整文件算 crc；
//!  - 名字自带 UTF-8 标记（flag bit11），中文剧集名不乱码；
//!  - 单条目 ≥ 4 GiB 或中央目录偏移 ≥ 4 GiB 时整体切到 ZIP64（否则 Windows 解压报损坏）。
//!    小库保持经典 zip：老解压器（老 XP / 部分手机 App）对 zip64 支持不齐。

use std::io::ErrorKind;
use std::path::PathBuf;

use axum::body::Bytes;
use futures::stream::{self, Stream};
use tokio::io::AsyncReadExt;

const CHUNK: usize = 256 * 1024;
const U32_MAX: u64 = 0xFFFF_FFFF;

/// 打包的一个条目：磁盘文件 → zip 内路径。
#[derive(Debug, Clone)]
pub struct ZipEntry {
    /// zip 内路径（UTF-8，可用 `/` 分层）。
    pub name: String,
    pub path: PathBuf,
    /// 期望字节数（只用于判断是否需要 zip64，真实大小以实际读取为准）。
    pub size: u64,
}

/// CRC-32（IEEE 802.3，zip 用的那一条）。手写表驱动，免得为一个多项式加依赖。
fn crc32_table() -> &'static [u32; 256] {
    use std::sync::OnceLock;
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (i, slot) in t.iter_mut().enumerate() {
            let mut c = i as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            }
            *slot = c;
        }
        t
    })
}

fn crc32_update(mut crc: u32, data: &[u8]) -> u32 {
    let t = crc32_table();
    let mut c = !crc;
    for &b in data {
        c = t[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    crc = !c;
    crc
}

/// DOS 时间/日期（zip 头字段）。固定用「现在」：解压后看到的是打包时间。
fn dos_datetime() -> (u16, u16) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 无 chrono 依赖：直接用 UTC 秒数换算（时区差 8h 不影响「大致正确」的展示用途）。
    let secs = now as i64;
    let days = secs.div_euclid(86400);
    let sod = secs.rem_euclid(86400);
    let (h, mi, s) = (sod / 3600, (sod % 3600) / 60, sod % 60);
    // Howard Hinnant 的 civil_from_days
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    let date = (((year - 1980).clamp(0, 127) as u16) << 9)
        | ((m as u16) << 5)
        | (d as u16);
    let time = ((h as u16) << 11) | ((mi as u16) << 5) | ((s as u16) / 2);
    (time, date)
}

fn put_u16(buf: &mut Vec<u8>, v: u16) {
    buf.extend_from_slice(&v.to_le_bytes());
}
fn put_u32(buf: &mut Vec<u8>, v: u32) {
    buf.extend_from_slice(&v.to_le_bytes());
}
fn put_u64(buf: &mut Vec<u8>, v: u64) {
    buf.extend_from_slice(&v.to_le_bytes());
}

#[derive(Clone)]
struct Done {
    crc: u32,
    size: u64,
    offset: u64,
}

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Header(usize),
    Copy(usize),
    Descriptor(usize),
    Central,
    Tail,
    Finished,
}

struct State {
    entries: Vec<ZipEntry>,
    done: Vec<Done>,
    zip64: bool,
    time: u16,
    date: u16,
    offset: u64,
    step: Step,
    file: Option<tokio::fs::File>,
    crc: u32,
    size: u64,
    cd_start: u64,
    /// 当前条目 **local header** 的起始偏移 —— 中央目录的 `offset` 字段要的就是它
    /// （写数据段偏移会让解压器从字节流中间读头，报 Invalid local file header）。
    entry_start: u64,
}

fn local_header(name: &str, st: &State) -> Vec<u8> {
    let mut b = Vec::with_capacity(30 + name.len() + 20);
    put_u32(&mut b, 0x0403_4b50);
    put_u16(&mut b, if st.zip64 { 45 } else { 20 });
    put_u16(&mut b, 0x0808); // bit3 data descriptor + bit11 UTF-8 name
    put_u16(&mut b, 0); // store
    put_u16(&mut b, st.time);
    put_u16(&mut b, st.date);
    put_u32(&mut b, 0); // crc 未知（在 descriptor 里）
    if st.zip64 {
        put_u32(&mut b, 0xFFFF_FFFF);
        put_u32(&mut b, 0xFFFF_FFFF);
    } else {
        put_u32(&mut b, 0);
        put_u32(&mut b, 0);
    }
    put_u16(&mut b, name.len() as u16);
    put_u16(&mut b, if st.zip64 { 20 } else { 0 });
    b.extend_from_slice(name.as_bytes());
    if st.zip64 {
        put_u16(&mut b, 0x0001);
        put_u16(&mut b, 16);
        put_u64(&mut b, 0); // usize 占位（local 里由 descriptor 给出真实值）
        put_u64(&mut b, 0);
    }
    b
}

fn descriptor(d: &Done, zip64: bool) -> Vec<u8> {
    let mut b = Vec::with_capacity(24);
    put_u32(&mut b, 0x0807_4b50);
    put_u32(&mut b, d.crc);
    if zip64 {
        put_u64(&mut b, d.size);
        put_u64(&mut b, d.size);
    } else {
        put_u32(&mut b, d.size as u32);
        put_u32(&mut b, d.size as u32);
    }
    b
}

fn central_dir(st: &State) -> Vec<u8> {
    let mut b = Vec::new();
    for (e, d) in st.entries.iter().zip(st.done.iter()) {
        put_u32(&mut b, 0x0201_4b50);
        put_u16(&mut b, if st.zip64 { 45 } else { 20 }); // version made by
        put_u16(&mut b, if st.zip64 { 45 } else { 20 }); // version needed
        put_u16(&mut b, 0x0808);
        put_u16(&mut b, 0);
        put_u16(&mut b, st.time);
        put_u16(&mut b, st.date);
        put_u32(&mut b, d.crc);
        if st.zip64 {
            put_u32(&mut b, 0xFFFF_FFFF);
            put_u32(&mut b, 0xFFFF_FFFF);
        } else {
            put_u32(&mut b, d.size as u32);
            put_u32(&mut b, d.size as u32);
        }
        put_u16(&mut b, e.name.len() as u16);
        put_u16(&mut b, if st.zip64 { 28 } else { 0 });
        put_u16(&mut b, 0); // comment len
        put_u16(&mut b, 0); // disk start
        put_u16(&mut b, 0); // internal attr
        put_u32(&mut b, 0); // external attr
        if st.zip64 {
            put_u32(&mut b, 0xFFFF_FFFF);
        } else {
            put_u32(&mut b, d.offset as u32);
        }
        b.extend_from_slice(e.name.as_bytes());
        if st.zip64 {
            put_u16(&mut b, 0x0001);
            put_u16(&mut b, 24);
            put_u64(&mut b, d.size);
            put_u64(&mut b, d.size);
            put_u64(&mut b, d.offset);
        }
    }
    b
}

fn tail(st: &State) -> Vec<u8> {
    let cd_size = st.offset - st.cd_start;
    let n = st.entries.len() as u64;
    let mut b = Vec::new();
    if st.zip64 {
        // ZIP64 EOCD 记录：它的起始偏移就是中央目录结束处（= st.offset）。
        put_u32(&mut b, 0x0606_4b50);
        put_u64(&mut b, 44);
        put_u16(&mut b, 45);
        put_u16(&mut b, 45);
        put_u32(&mut b, 0);
        put_u32(&mut b, 0);
        put_u64(&mut b, n);
        put_u64(&mut b, n);
        put_u64(&mut b, cd_size);
        put_u64(&mut b, st.cd_start);
        // ZIP64 EOCD locator：指向上面这条记录
        put_u32(&mut b, 0x0706_4b50);
        put_u32(&mut b, 0);
        put_u64(&mut b, st.offset);
        put_u32(&mut b, 1);
    }
    put_u32(&mut b, 0x0605_4b50);
    put_u16(&mut b, 0);
    put_u16(&mut b, 0);
    put_u16(&mut b, if st.zip64 { 0xFFFF } else { n as u16 });
    put_u16(&mut b, if st.zip64 { 0xFFFF } else { n as u16 });
    if st.zip64 {
        put_u32(&mut b, 0xFFFF_FFFF);
        put_u32(&mut b, 0xFFFF_FFFF);
    } else {
        put_u32(&mut b, cd_size as u32);
        put_u32(&mut b, st.cd_start as u32);
    }
    put_u16(&mut b, 0);
    b
}

/// 这些条目打成一条 zip 流是否需要 ZIP64：任一文件 ≥ 4 GiB，或总量 + 目录开销 ≥ 4 GiB。
fn needs_zip64(entries: &[ZipEntry]) -> bool {
    let total: u64 = entries.iter().map(|e| e.size).sum();
    entries.iter().any(|e| e.size >= U32_MAX) || total >= U32_MAX
}

/// 生成 zip 字节流。调用方负责给正确的 `Content-Type: application/zip` 与
/// `Content-Disposition`；本函数只产字节，不落盘、不压缩。
pub fn zip_stream(entries: Vec<ZipEntry>) -> impl Stream<Item = Result<Bytes, std::io::Error>> {
    let (time, date) = dos_datetime();
    let zip64 = needs_zip64(&entries);
    let done = Vec::with_capacity(entries.len());
    let st = State {
        entries,
        done,
        zip64,
        time,
        date,
        offset: 0,
        step: Step::Header(0),
        file: None,
        crc: 0,
        size: 0,
        cd_start: 0,
        entry_start: 0,
    };
    stream::unfold(st, |mut s| async move {
        loop {
            match s.step {
                Step::Finished => return None,
                Step::Header(i) => {
                    if i >= s.entries.len() {
                        s.cd_start = s.offset;
                        s.step = Step::Central;
                        continue;
                    }
                    let entry = s.entries[i].clone();
                    let hdr = local_header(&entry.name, &s);
                    match tokio::fs::File::open(&entry.path).await {
                        Ok(f) => {
                            s.file = Some(f);
                            s.crc = 0;
                            s.size = 0;
                            s.entry_start = s.offset;
                            s.offset += hdr.len() as u64;
                            s.step = Step::Copy(i);
                            return Some((Ok(Bytes::from(hdr)), s));
                        }
                        Err(e) => {
                            // 文件在「列出」与「打开」之间消失：整条流以错误终止，
                            // 让响应半途断掉，而不是产出一个悄悄少一集的 zip。
                            s.step = Step::Finished;
                            return Some((
                                Err(std::io::Error::new(
                                    ErrorKind::NotFound,
                                    format!("open {} failed: {e}", entry.path.display()),
                                )),
                                s,
                            ));
                        }
                    }
                }
                Step::Copy(i) => {
                    let mut buf = vec![0u8; CHUNK];
                    let read = match s.file.as_mut() {
                        Some(f) => f.read(&mut buf).await,
                        None => Ok(0),
                    };
                    match read {
                        Ok(0) => {
                            let d = Done {
                                crc: s.crc,
                                size: s.size,
                                offset: s.entry_start,
                            };
                            s.done.push(d);
                            s.file = None;
                            s.step = Step::Descriptor(i);
                            continue;
                        }
                        Ok(n) => {
                            buf.truncate(n);
                            s.crc = crc32_update(s.crc, &buf);
                            s.size += n as u64;
                            s.offset += n as u64;
                            return Some((Ok(Bytes::from(buf)), s));
                        }
                        Err(e) => {
                            s.step = Step::Finished;
                            return Some((Err(e), s));
                        }
                    }
                }
                Step::Descriptor(i) => {
                    let d = s.done[i].clone();
                    let b = descriptor(&d, s.zip64);
                    s.offset += b.len() as u64;
                    s.step = Step::Header(i + 1);
                    return Some((Ok(Bytes::from(b)), s));
                }
                Step::Central => {
                    let b = central_dir(&s);
                    s.offset += b.len() as u64;
                    s.step = Step::Tail;
                    return Some((Ok(Bytes::from(b)), s));
                }
                Step::Tail => {
                    let b = tail(&s);
                    s.offset += b.len() as u64;
                    s.step = Step::Finished;
                    return Some((Ok(Bytes::from(b)), s));
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;
    use std::io::Write;

    fn sample_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("orighub-zip-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    /// CRC 的「必中反例」：标准校验串必须是 0xCBF43926。
    #[test]
    fn crc32_matches_known_vector() {
        assert_eq!(crc32_update(0, b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32_update(0, b""), 0);
        // 增量拼接与一次算完必须一致
        let a = crc32_update(0, b"1234");
        let b = crc32_update(a, b"56789");
        assert_eq!(b, 0xCBF4_3926);
    }

    /// 产出的 zip 必须能被标准库读回：内容、大小、条目名逐字一致。
    #[tokio::test]
    async fn stream_round_trips_through_zip_crate() {
        let dir = sample_dir("round");
        let f1 = dir.join("第一集.mp4");
        let f2 = dir.join("第二集.mp4");
        std::fs::File::create(&f1).unwrap().write_all(b"hello-orighub").unwrap();
        std::fs::File::create(&f2).unwrap().write_all(&vec![7u8; 300_000]).unwrap();

        let entries = vec![
            ZipEntry { name: "第一集.mp4".into(), path: f1.clone(), size: 13 },
            ZipEntry { name: "第二集.mp4".into(), path: f2.clone(), size: 300_000 },
        ];
        let mut buf: Vec<u8> = Vec::new();
        let mut s = Box::pin(zip_stream(entries));
        while let Some(chunk) = s.next().await {
            buf.extend_from_slice(&chunk.unwrap());
        }

        let mut ar = zip::ZipArchive::new(std::io::Cursor::new(buf)).expect("valid zip");
        assert_eq!(ar.len(), 2);
        // 名字必须按 UTF-8 还原（中文不乱码）
        let mut names: Vec<String> = (0..ar.len()).map(|i| ar.by_index(i).unwrap().name().to_string()).collect();
        names.sort();
        assert_eq!(names, vec!["第一集.mp4".to_string(), "第二集.mp4".to_string()]);
        for i in 0..ar.len() {
            let mut f = ar.by_index(i).unwrap();
            let mut out = Vec::new();
            std::io::Read::read_to_end(&mut f, &mut out).unwrap();
            if f.name() == "第一集.mp4" {
                assert_eq!(out, b"hello-orighub");
            } else {
                assert_eq!(out.len(), 300_000);
                assert!(out.iter().all(|b| *b == 7));
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 反向变异：把 zip64 判据改成恒 false，超 4 GiB 的条目就该被判「不需要 zip64」——
    /// 这条断言钉住「大库必须升 zip64」，否则 Windows 解压报损坏。
    #[test]
    fn big_payload_forces_zip64() {
        let small = vec![ZipEntry { name: "a".into(), path: PathBuf::new(), size: 10 }];
        assert!(!needs_zip64(&small));
        let big = vec![ZipEntry { name: "a".into(), path: PathBuf::new(), size: U32_MAX + 1 }];
        assert!(needs_zip64(&big));
        let many = vec![
            ZipEntry { name: "a".into(), path: PathBuf::new(), size: U32_MAX / 2 + 1 },
            ZipEntry { name: "b".into(), path: PathBuf::new(), size: U32_MAX / 2 + 1 },
        ];
        assert!(needs_zip64(&many));
    }
}
