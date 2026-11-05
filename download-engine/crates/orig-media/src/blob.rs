//! 内容寻址 blob 存储（D24-A / BUG-309）。
//!
//! ## 布局
//!
//! ```text
//! <download_dir>/.blobs/ab/cd/<64hex>     -- 正式 blob，无扩展名
//! <download_dir>/.blobs/_tmp/<uuid>.part  -- 落盘中，唯一临时区
//! ```
//!
//! - **两段分片**（`hash[0..2]` / `hash[2..4]`）：256×256 = 65536 个末级目录，
//!   百万文件平均 15 个/目录，是「目录扇出」与「目录总数」的均衡点（git / OCI 同款）。
//! - **无扩展名**：hash 已是完整内容标识；扩展名属显示层（`media_item.kind`），
//!   进路径只会带来「同一 blob 两种扩展名」的分裂。投递端 MIME 按 kind 判定。
//! - **`_tmp` 与 `blobs/` 同卷**（同在一个 `.blobs/` 下）⇒ `rename` 原子且近零成本。
//!
//! ## 与「清缓存」的关系（用户 2026-10-14 拍板：blob 落在下载目录内）
//!
//! blob 落在**下载目录**内，故进得了清理工作集；清理按**引用计数**回收
//! （`Store::release_blob` 归零才 unlink），共享 blob 的其余条目不会变死链。
//!
//! ## 为什么不用 `access_hash` 作内容标识
//!
//! 它是 `FileLocation` 的**权限令牌**（可轮换），且只有 TG 来源才有；同一内容在不同
//! 频道 / 不同消息里取值可能不同 ⇒ 起不到去重作用。内容 hash 与来源无关，本地导入
//! 条目同样可算。

use std::path::{Path, PathBuf};

/// blob 区目录名（相对下载目录）。
pub const BLOB_DIR: &str = ".blobs";
/// 落盘中临时区目录名（相对 blob 区）。
pub const TMP_DIR: &str = "_tmp";

/// blob 区根：`<download_dir>/.blobs`。
pub fn blob_root(download_dir: &Path) -> PathBuf {
    download_dir.join(BLOB_DIR)
}

/// 临时区：`<download_dir>/.blobs/_tmp`（落盘中的 `.part` 都放这里）。
pub fn tmp_dir(download_dir: &Path) -> PathBuf {
    blob_root(download_dir).join(TMP_DIR)
}

/// 某个 hash 的 blob 绝对路径：`<download_dir>/.blobs/ab/cd/<hash>`。
///
/// `hash` 短于 4 字符时退化为单层（防御性；调用方只会传 64 hex）。
pub fn blob_path(download_dir: &Path, hash: &str) -> PathBuf {
    let root = blob_root(download_dir);
    if hash.len() >= 4 {
        root.join(&hash[0..2]).join(&hash[2..4]).join(hash)
    } else {
        root.join(hash)
    }
}

/// 新临时文件路径：`<download_dir>/.blobs/_tmp/<uuid>.part`。
pub fn tmp_path(download_dir: &Path) -> PathBuf {
    tmp_dir(download_dir).join(format!("{}.part", uuid::Uuid::new_v4()))
}

/// 该路径是否落在 blob 临时区（`_tmp` 子树）—— 扫描/孤儿判定据此跳过落盘中文件。
///
/// 与「扩展名 `.part`」判定互补（历史残留的 `.part` 可能还在旧位置）。
pub fn is_tmp_path(p: &Path) -> bool {
    p.parent()
        .and_then(|d| d.file_name())
        .map(|n| n == TMP_DIR)
        .unwrap_or(false)
}

/// BUG-772：启动期清理**下载锁残留**（`cache-<chat>_<msg>.lock`）。
///
/// 为什么安全：下载锁的语义有效期 = **进程生命周期**（BUG-655 独占写防的是
/// 「同一进程内的手工端点与 worker 并发抓同一条」），而本进程是单实例
/// （既有单实例约束：新进程直接退出）⇒ 启动时刻不可能存在合法持有者，
/// 上一进程留下的锁全部是残留（进程被 kill / 崩溃 / 构建停栈时 `LockGuard`
/// 的 Drop 没跑到）。不清理的后果：残留锁把该消息拦 24h（`LOCK_STALE_SECS`），
/// 用户重试永远撞「download already in progress」——中断下载无法恢复。
///
/// 只删 `cache-*.lock` 形状的文件，**不碰** `.part`（断点续传数据）与其它内容；
/// 目录不存在 / 读取失败一律静默返回（清理失败不应阻止启动，下次抢锁时
/// 还有 24h 接管兜底）。返回删除数量仅用于启动日志留痕。
pub fn cleanup_download_locks(download_dir: &Path) -> usize {
    let dir = tmp_dir(download_dir);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("cache-") && name.ends_with(".lock") {
            if std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

// ---------------------------------------------------------------------------
// BUG-846：下载 `.part` 的归属 / TTL / 硬预算（可查、可控、**默认不删**）
//
// 为什么必须单独建模：`_tmp/*.part` 既不是「缓存字节」（`cache.rs` 的孤儿扫描把整棵
// 子树剪枝），也不是「已完成文件」，于是它同时躲开了统计、清理与预算三条链 ——
// 实测 59 个 / 7.61 GiB 永久驻留，界面「清空缓存」完全看不见。
//
// 判据只用磁盘事实（命名 + mtime + 字节），不引入跨进程活跃表：
// - 旧 UUID 命名 ⇒ 永远不可能被续传命中，判 `LegacyOrphan`；
// - 确定性命名 + 超过 TTL ⇒ 判 `Expired`；
// - 最近仍在写（≤ active_secs）⇒ `Active`，**任何情况都不删**；
// - 静止但仍在 TTL 内 ⇒ `Resumable`，保留给下一次重试；
// - 仅当总字节超 `max_bytes`，才按 mtime 从旧到新把 `Resumable` 标成
//   `BudgetOverflow`（Active / 已判死的两类先计入，不参与二次淘汰）。
//
// 删除必须由调用方显式 `apply=true`（或用户执行回收脚本的 `--apply`）；
// 启动期只做只读扫描与日志，绝不擅自删用户盘上的字节。
// ---------------------------------------------------------------------------

/// `_tmp` 区策略。env 覆盖只影响数值，不改变上面的判定优先级。
#[derive(Clone, Copy, Debug)]
pub struct PartPolicy {
    pub ttl_secs: u64,
    pub active_secs: u64,
    pub max_bytes: u64,
}

impl Default for PartPolicy {
    fn default() -> Self {
        Self {
            ttl_secs: 7 * 86_400,
            active_secs: 30 * 60,
            // 与代理成品预算（proxy_max_bytes 默认 20 GiB）对齐：默认只让
            // TTL / 归属判死，预算溢出是超限后的兜底，不主动扩大删除范围。
            max_bytes: 20 * 1024 * 1024 * 1024,
        }
    }
}

impl PartPolicy {
    pub fn from_env() -> Self {
        let d = Self::default();
        let read = |key: &str, fallback: u64| {
            std::env::var(key)
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|v| *v > 0)
                .unwrap_or(fallback)
        };
        Self {
            ttl_secs: read("ORIG_PART_TTL_DAYS", d.ttl_secs / 86_400) * 86_400,
            active_secs: read("ORIG_PART_ACTIVE_SECS", d.active_secs),
            max_bytes: read("ORIG_PART_MAX_BYTES", d.max_bytes),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartClass {
    /// 旧 UUID 命名，续传永远命中不了。
    LegacyOrphan,
    /// 确定性命名但超过 TTL。
    Expired,
    /// 最近仍在写，绝对保留。
    Active,
    /// 静止但在 TTL 内，保留给续传。
    Resumable,
    /// 超预算后被淘汰的 Resumable。
    BudgetOverflow,
}

impl PartClass {
    pub fn label(self) -> &'static str {
        match self {
            Self::LegacyOrphan => "legacy_orphan",
            Self::Expired => "expired",
            Self::Active => "active",
            Self::Resumable => "resumable",
            Self::BudgetOverflow => "budget_overflow",
        }
    }
    pub fn reclaimable(self) -> bool {
        matches!(self, Self::LegacyOrphan | Self::Expired | Self::BudgetOverflow)
    }
}

#[derive(Clone, Debug)]
pub struct PartEntry {
    pub path: PathBuf,
    pub name: String,
    pub bytes: u64,
    pub age_secs: u64,
    pub class: PartClass,
}

/// 可续传命名：`cache-<chat>_<msg>.part`（chat 允许前导 `-`）。
/// 生产在 `grammers.rs` 用这个确定性名字；`tmp_path()` 的 UUID 名只留作历史/测试。
pub fn is_resumable_part_name(name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix("cache-")
        .and_then(|s| s.strip_suffix(".part"))
    else {
        return false;
    };
    let Some((chat, msg)) = rest.split_once('_') else {
        return false;
    };
    let chat = chat.trim_start_matches('-');
    !chat.is_empty()
        && chat.chars().all(|c| c.is_ascii_digit())
        && !msg.is_empty()
        && msg.chars().all(|c| c.is_ascii_digit())
}

/// 单个 `.part` 的判定（纯函数，便于夹具与反向证伪）。
pub fn classify_part(name: &str, age_secs: u64, policy: &PartPolicy) -> PartClass {
    if !is_resumable_part_name(name) {
        return PartClass::LegacyOrphan;
    }
    if age_secs > policy.ttl_secs {
        return PartClass::Expired;
    }
    if age_secs <= policy.active_secs {
        return PartClass::Active;
    }
    PartClass::Resumable
}

/// 预算溢出裁决：只把最旧的 `Resumable` 降级为 `BudgetOverflow`，
/// Active 永不参与；已判死的两类本来就准备删，不再重复淘汰。
pub fn apply_part_budget(entries: &mut [PartEntry], policy: &PartPolicy) {
    let total: u64 = entries.iter().map(|e| e.bytes).sum();
    if total <= policy.max_bytes {
        return;
    }
    let mut excess = total - policy.max_bytes;
    let mut idx: Vec<usize> = (0..entries.len())
        .filter(|i| entries[*i].class == PartClass::Resumable)
        .collect();
    idx.sort_by(|a, b| {
        entries[*b]
            .age_secs
            .cmp(&entries[*a].age_secs)
            .then_with(|| entries[*a].name.cmp(&entries[*b].name))
    });
    for i in idx {
        if excess == 0 {
            break;
        }
        entries[i].class = PartClass::BudgetOverflow;
        excess = excess.saturating_sub(entries[i].bytes);
    }
}

/// 只读扫描 `_tmp` 下全部 `.part`，返回带分类的清单（按 age 降序，最旧在前）。
pub fn scan_tmp_parts(download_dir: &Path, policy: &PartPolicy) -> Vec<PartEntry> {
    use std::time::SystemTime;
    let Ok(rd) = std::fs::read_dir(tmp_dir(download_dir)) else {
        return Vec::new();
    };
    let now = SystemTime::now();
    let mut out = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        let Ok(m) = e.metadata() else { continue };
        if !m.is_file() || p.extension().and_then(|s| s.to_str()) != Some("part") {
            continue;
        }
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let age_secs = m
            .modified()
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let class = classify_part(&name, age_secs, policy);
        out.push(PartEntry {
            path: p,
            name,
            bytes: m.len(),
            age_secs,
            class,
        });
    }
    apply_part_budget(&mut out, policy);
    out.sort_by(|a, b| b.age_secs.cmp(&a.age_secs).then_with(|| a.name.cmp(&b.name)));
    out
}

/// 回收报告。`apply=false` 时 `removed*` 恒为 0，且不触碰磁盘。
#[derive(Clone, Debug, Default)]
pub struct PartReport {
    pub scanned: usize,
    pub total_bytes: u64,
    pub reclaimable: usize,
    pub reclaimable_bytes: u64,
    pub kept_active: usize,
    pub removed: usize,
    pub removed_bytes: u64,
    pub apply: bool,
}

pub fn part_report(entries: &[PartEntry]) -> PartReport {
    let mut r = PartReport {
        scanned: entries.len(),
        ..PartReport::default()
    };
    for e in entries {
        r.total_bytes += e.bytes;
        if e.class == PartClass::Active {
            r.kept_active += 1;
        }
        if e.class.reclaimable() {
            r.reclaimable += 1;
            r.reclaimable_bytes += e.bytes;
        }
    }
    r
}

/// 回收 `.part`。**必须显式 `apply=true` 才删**；默认只返回同样的清单与统计。
pub fn prune_tmp_parts(
    download_dir: &Path,
    policy: &PartPolicy,
    apply: bool,
) -> (Vec<PartEntry>, PartReport) {
    let entries = scan_tmp_parts(download_dir, policy);
    let mut report = part_report(&entries);
    report.apply = apply;
    if apply {
        for e in &entries {
            if !e.class.reclaimable() {
                continue;
            }
            if std::fs::remove_file(&e.path).is_ok() {
                report.removed += 1;
                report.removed_bytes += e.bytes;
            }
        }
    }
    (entries, report)
}

/// 该路径是否落在 blob 区（`.blobs` 子树）内 —— 用于「是否是受管 blob 字节」的判定。
pub fn is_blob_path(p: &Path) -> bool {
    p.components().any(|c| c.as_os_str() == BLOB_DIR)
}

/// 小写 hex 编码（仓库无 `hex` crate，统一手写）。
pub fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// 顺序读一个文件算 SHA-256（64 KiB 缓冲）。
///
/// 用于**存量懒纳入**（`content_hash IS NULL` 的行在触及时补 hash）与测试；
/// 落盘主路径走**流式**（`grammers::PartFile`），不经过这里、不二次读盘。
pub fn hash_file(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_encode(&hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-772：启动清理只删 `cache-*.lock`，不碰 `.part` 与其它文件；
    /// 目录不存在时静默返回 0。
    #[test]
    fn cleanup_download_locks_removes_only_lock_files_bug772() {
        let dl = crate::store::fixture_base("bug772-lock-cleanup");
        let tmp = tmp_dir(&dl);
        std::fs::create_dir_all(&tmp).unwrap();
        // 锁（应删）×2 + 续传数据（必须保留）+ 无关文件（必须保留）。
        std::fs::write(tmp.join("cache--100123_456.lock"), "1700000000").unwrap();
        std::fs::write(tmp.join("cache--100123_789.lock"), "1700000001").unwrap();
        std::fs::write(tmp.join("cache--100123_456.part"), "partial-bytes").unwrap();
        std::fs::write(tmp.join("other.bin"), "x").unwrap();

        let removed = cleanup_download_locks(&dl);
        assert_eq!(removed, 2, "两把锁都必须删掉");
        assert!(!tmp.join("cache--100123_456.lock").exists());
        assert!(!tmp.join("cache--100123_789.lock").exists());
        assert!(
            tmp.join("cache--100123_456.part").exists(),
            ".part 是断点续传数据，清理绝不可碰"
        );
        assert!(tmp.join("other.bin").exists(), "无关文件不得误删");

        // 幂等：再清一次 = 0。
        assert_eq!(cleanup_download_locks(&dl), 0);

        // 目录不存在 ⇒ 静默 0，不 panic。
        let empty = crate::store::fixture_base("bug772-lock-cleanup-empty");
        let _ = std::fs::remove_dir_all(tmp_dir(&empty));
        assert_eq!(cleanup_download_locks(&empty), 0);
    }

    #[test]
    fn blob_path_uses_two_level_sharding() {
        let dl = Path::new("/dl");
        let h = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
        let p = blob_path(dl, h);
        assert!(
            p.ends_with(Path::new("ab").join("cd").join(h)),
            "两段分片：hash[0..2]/hash[2..4]/hash，实测 {p:?}"
        );
        assert!(is_blob_path(&p));
        // 反向证伪：单段分片（只取前两位）会落在 `.blobs/ab/<hash>`，与两段式不等。
        assert!(!p.ends_with(Path::new("ab").join(h)), "必须两段，不是单段");
    }

    #[test]
    fn tmp_paths_live_under_the_tmp_subtree() {
        let dl = Path::new("/dl");
        let t = tmp_path(dl);
        assert!(is_tmp_path(&t), "临时文件必须在 _tmp 子树：{t:?}");
        assert!(is_blob_path(&t));
        assert_eq!(t.parent().unwrap(), tmp_dir(dl));
        // 正式 blob 不在 _tmp 子树。
        let h = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assert!(!is_tmp_path(&blob_path(dl, h)));
    }

    #[test]
    fn hash_file_is_content_addressed() {
        let dir = std::env::temp_dir().join(format!("orig_blob_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.bin");
        let b = dir.join("b.bin");
        std::fs::write(&a, b"same-bytes").unwrap();
        std::fs::write(&b, b"same-bytes").unwrap();
        let c = dir.join("c.bin");
        std::fs::write(&c, b"different").unwrap();
        assert_eq!(hash_file(&a).unwrap(), hash_file(&b).unwrap(), "同内容同 hash");
        assert_ne!(hash_file(&a).unwrap(), hash_file(&c).unwrap(), "异内容异 hash");
        // 锁死形态：SHA-256 = 64 位小写 hex（不是「某种 hash」，也不是 base64/大写）。
        let ha = hash_file(&a).unwrap();
        assert_eq!(ha.len(), 64, "SHA-256 hex 必须 64 字符");
        assert!(
            ha.chars().all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()),
            "必须小写 hex：{ha}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ---- BUG-846：下载 `.part` 的归属 / TTL / 预算 ----

    fn policy() -> PartPolicy {
        PartPolicy {
            ttl_secs: 7 * 86_400,
            active_secs: 30 * 60,
            max_bytes: u64::MAX,
        }
    }

    fn entry(name: &str, bytes: u64, age_secs: u64) -> PartEntry {
        PartEntry {
            path: PathBuf::from(name),
            name: name.to_string(),
            bytes,
            age_secs,
            class: classify_part(name, age_secs, &policy()),
        }
    }

    /// 反向证伪：旧 UUID 命名即使「刚刚写过」也必须判死。
    /// 若实现退化成只看 mtime（BUG-846 之前 `is_in_progress` 的行为），
    /// 这里会判成 Active ⇒ 断言必败，回收清单永远是 0。
    #[test]
    fn part_class_legacy_is_dead_even_when_fresh() {
        let p = policy();
        assert_eq!(
            classify_part("8f3c1a2e-7b4d-4c11-9a00-1234567890ab.part", 0, &p),
            PartClass::LegacyOrphan
        );
        assert!(PartClass::LegacyOrphan.reclaimable());
        assert_eq!(classify_part("cache--1001234_6896.part", 0, &p), PartClass::Active);
        assert_eq!(classify_part("cache-1_2.part", 60, &p), PartClass::Active);
        // 名字不合规（缺 msg / 非数字 / 后缀不对）一律按旧残留处理。
        assert_eq!(classify_part("cache-1.part", 0, &p), PartClass::LegacyOrphan);
        assert_eq!(classify_part("cache-1_abc.part", 0, &p), PartClass::LegacyOrphan);
    }

    /// TTL 与活跃窗口各自的边界；把 TTL 放大后 8 天文件必须不再判死（反向证伪）。
    #[test]
    fn part_class_ttl_boundary_and_reverse_falsification() {
        let p = policy();
        assert_eq!(classify_part("cache-1_2.part", 30 * 60, &p), PartClass::Active);
        assert_eq!(classify_part("cache-1_2.part", 30 * 60 + 1, &p), PartClass::Resumable);
        assert_eq!(classify_part("cache-1_2.part", 7 * 86_400, &p), PartClass::Resumable);
        assert_eq!(classify_part("cache-1_2.part", 7 * 86_400 + 1, &p), PartClass::Expired);
        let relaxed = PartPolicy { ttl_secs: 30 * 86_400, ..p };
        assert_ne!(classify_part("cache-1_2.part", 8 * 86_400, &relaxed), PartClass::Expired);
        assert!(!PartClass::Active.reclaimable());
        assert!(!PartClass::Resumable.reclaimable());
    }

    /// 预算只淘汰最旧的 Resumable，Active 与已判死的两类不受影响。
    /// 预算关闭（u64::MAX）时不得出现任何 BudgetOverflow（反向证伪）。
    #[test]
    fn part_budget_demotes_only_oldest_resumable() {
        let mut open = vec![
            entry("cache-1_2.part", 50, 10),       // Active（最近仍在写）
            entry("cache-1_3.part", 100, 3_600),  // Resumable
            entry("cache-1_4.part", 100, 7_200),  // Resumable（更旧，先被预算淘汰）
            entry("uuid-a.part", 50, 0),          // LegacyOrphan
        ];
        apply_part_budget(&mut open, &PartPolicy { max_bytes: u64::MAX, ..policy() });
        assert!(open.iter().all(|e| e.class != PartClass::BudgetOverflow));
        assert_eq!(part_report(&open).total_bytes, 300, "在途 .part 必须计入统计");

        let mut capped = open.clone();
        apply_part_budget(&mut capped, &PartPolicy { max_bytes: 200, ..policy() });
        assert_eq!(capped[0].class, PartClass::Active, "活跃下载永不被预算淘汰");
        assert_eq!(capped[3].class, PartClass::LegacyOrphan);
        assert_eq!(capped[1].class, PartClass::Resumable);
        assert_eq!(capped[2].class, PartClass::BudgetOverflow, "最旧的 Resumable 先淘汰");
        assert_eq!(part_report(&capped).reclaimable_bytes, 150);
    }

    /// dry-run 绝不碰盘；apply 只删判死的两类，活跃 `.part` / `.lock` 与其它文件全留。
    #[test]
    fn prune_tmp_parts_dry_run_is_read_only_and_apply_is_scoped() {
        let dl = std::env::temp_dir().join(format!("orig_part_prune_{}", std::process::id()));
        let tmp = tmp_dir(&dl);
        let _ = std::fs::remove_dir_all(&dl);
        std::fs::create_dir_all(&tmp).unwrap();
        let active = tmp.join("cache-1_2.part");
        let legacy = tmp.join("8f3c1a2e-0000-0000-0000-000000000000.part");
        let lock = tmp.join("cache-1_2.lock");
        let mp4 = tmp.join("a.mp4");
        std::fs::write(&active, b"active").unwrap();
        std::fs::write(&legacy, b"dead").unwrap();
        std::fs::write(&lock, b"lock").unwrap();
        std::fs::write(&mp4, b"mp4").unwrap();

        let (found, report) = prune_tmp_parts(&dl, &policy(), false);
        assert_eq!(found.len(), 2, "扫描只列 .part，不列 .lock/.mp4");
        assert_eq!(report.total_bytes, 10, "统计口径含在途 .part，不是只算 mp4(0)");
        assert_eq!(report.removed, 0);
        assert!(active.exists() && legacy.exists() && lock.exists() && mp4.exists());
        assert_eq!(report.reclaimable, 1);
        assert_eq!(report.kept_active, 1);

        let (_, applied) = prune_tmp_parts(&dl, &policy(), true);
        assert_eq!(applied.removed, 1);
        assert_eq!(applied.removed_bytes, 4);
        assert!(active.exists(), "活跃下载字节必须原样保留");
        assert!(lock.exists() && mp4.exists());
        assert!(!legacy.exists());
        let _ = std::fs::remove_dir_all(&dl);
    }
}
