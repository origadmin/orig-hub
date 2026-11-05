//! BUG-805 / D2-B：一次性媒体库迁移入口。
//!
//! # 这是停机窗口工具，不是启动流程
//!
//! 清旧库媒体行不可逆，故本二进制**只由运维显式调用**，daemon 启动链绝不调用它。
//! 调用前置（缺一不可）：
//!   1. 停掉 orig-tg 与其宿主 daemon（否则 WAL 里可能有未 checkpoint 的写入）；
//!   2. `cp` 旧库 `tg/store.db`（含 `-wal`/`-shm`）与 A/B 二进制副本做备份；
//!   3. 对旧库执行 `PRAGMA wal_checkpoint(TRUNCATE)`；
//!   4. 确认目标库 `<data_dir>/media/media_library.db` 尚不存在（存在即拒绝覆盖）。
//!
//! 用法：
//! ```text
//! orig-media-migrate --data-dir <与 daemon tg_data_dir() 相同的绝对路径> [--clear-legacy]
//! ```
//! 不传 `--clear-legacy` 时只做「复制 + 剥 TG 表 + 全量断言」，旧库一个字节都不改，
//! 供先验证新库可用、再决定是否清零。
//!
//! # D2-C 之后的口径（BUG-807 批次 2）
//!
//! `assert_cutover` 里「新库不得含 TG 域表」是**迁移时刻的剥表判据**，不是运行期
//! 不变量：daemon 侧 `Store::open` 会 `CREATE TABLE IF NOT EXISTS` 把 7 张 TG 域表
//! 重建为空表；D2-C 又把 `ORIG_TG_DB` 默认值指向本文件，让 orig-tg 与 daemon 共用
//! 同一个库，并用 `scripts/merge_tg_into_media_store.py` 把旧库流水合入。
//! 本二进制是一次性工具，目标库已存在时直接拒绝覆盖，**D2-C 之后不要再跑它**；
//! 运行期判据改由 `scripts/check_single_media_store.py` 承担。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use orig_media::own_store::{db_file, MediaStore};
use orig_media::{schema, transfer, MediaError};

fn take_value(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
}

fn fail(msg: impl AsRef<str>) -> ExitCode {
    eprintln!("orig-media-migrate: FAIL - {}", msg.as_ref());
    ExitCode::from(1)
}

/// 读出整张 `app_setting`（key/value）。逐键值比对，而不是只抽两个键：
/// 这里还存着 ffmpeg、历史迁移标记、上次已知下载根等运行配置，漏一条都可能静默改行为。
async fn settings(store: &MediaStore) -> Result<BTreeMap<String, String>, MediaError> {
    let mut rows = store
        .conn()
        .query("SELECT key, value FROM app_setting ORDER BY key", ())
        .await?;
    let mut out = BTreeMap::new();
    while let Some(r) = rows.next().await? {
        out.insert(r.get::<String>(0)?, r.get::<String>(1)?);
    }
    Ok(out)
}

/// 清零后逐表复核：旧库媒体行必须全为 0，新库媒体行必须等于迁移前全量；
/// 运行配置表必须保留且逐键值一致，绝不能被剥掉或清零。
async fn assert_cutover(
    legacy: &Path,
    target: &Path,
    report: &transfer::MigrationReport,
    clear_legacy: bool,
) -> Result<(), MediaError> {
    if report.legacy_total != report.target_total {
        return Err(MediaError::Invariant(format!(
            "全量判据不成立：旧库合计={} 新库合计={}",
            report.legacy_total, report.target_total
        )));
    }
    for (t, before) in &report.legacy_counts {
        let after = report.target_counts.get(t).copied().unwrap_or(-1);
        if after != *before {
            return Err(MediaError::Invariant(format!(
                "全量判据不成立：{t} 迁移前={before} 迁移后={after}"
            )));
        }
    }

    let new_store = MediaStore::open_existing(target).await?;
    let names = new_store.table_names().await?;
    for t in schema::TG_TABLES {
        if names.iter().any(|n| n == t) {
            return Err(MediaError::Invariant(format!(
                "新库仍含 TG 域表 {t}（媒体库未脱离 TG）"
            )));
        }
    }
    // 新库媒体行再数一遍（不信任报告里自报的数）：落盘后重新打开连接复核。
    for (t, before) in &report.legacy_counts {
        let now = new_store.count(t).await?;
        if now != *before {
            return Err(MediaError::Invariant(format!(
                "落盘复核不一致：{t} 迁移前={before} 新库={now}"
            )));
        }
    }

    // 运行配置表是「字节位置」的真源：app_setting.download_dir / last_download_root
    // 决定几千行媒体数据能不能找到文件。剥掉或重建空表 = 数据全在却一条播不了
    // （BUG-420/421/772 同型），所以这里逐表 + 逐键值复核，不是只看行数。
    let old_store = MediaStore::open_existing(legacy).await?;
    for (t, before) in &report.runtime_counts {
        if !names.iter().any(|n| n == t) {
            return Err(MediaError::Invariant(format!(
                "新库丢失运行配置表 {t}（媒体字节根可能失联）"
            )));
        }
        let now = new_store.count(t).await?;
        if now != *before {
            return Err(MediaError::Invariant(format!(
                "运行配置表落盘复核不一致：{t} 迁移前={before} 新库={now}"
            )));
        }
    }
    if report.runtime_counts.contains_key("app_setting") {
        let old_settings = settings(&old_store).await?;
        let new_settings = settings(&new_store).await?;
        if old_settings != new_settings {
            return Err(MediaError::Invariant(format!(
                "app_setting 逐键值不一致：旧库 {} 条，新库 {} 条",
                old_settings.len(),
                new_settings.len()
            )));
        }
        for k in ["download_dir", "last_download_root"] {
            match old_settings.get(k) {
                Some(v) if !v.is_empty() => {}
                _ => {
                    return Err(MediaError::Invariant(format!(
                        "app_setting 缺少关键配置 {k}，新库字节根会回退默认值"
                    )))
                }
            }
        }
        println!(
            "orig-media-migrate: app_setting 逐键值一致（{} 条），download_dir={}",
            new_settings.len(),
            new_settings.get("download_dir").cloned().unwrap_or_default()
        );
    }

    if clear_legacy {
        for t in report.legacy_counts.keys() {
            let left = old_store.count(t).await?;
            if left != 0 {
                return Err(MediaError::Invariant(format!(
                    "旧库媒体行未清零：{t} 仍有 {left} 行"
                )));
            }
        }
        // 反向证伪：清零只许落在媒体表上，运行配置表必须原样留在旧库。
        for (t, before) in &report.runtime_counts {
            let left = old_store.count(t).await?;
            if left != *before {
                return Err(MediaError::Invariant(format!(
                    "旧库运行配置表被误清：{t} 迁移前={before} 现在={left}"
                )));
            }
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(data_dir) = take_value(&args, "--data-dir").map(PathBuf::from) else {
        return fail("缺 --data-dir；必须与 daemon 的 tg_data_dir() 指向同一个绝对路径");
    };
    if !data_dir.is_dir() {
        return fail(format!("数据目录不存在：{}", data_dir.display()));
    }
    let clear_legacy = args.iter().any(|a| a == "--clear-legacy");

    let legacy = transfer::legacy_db_path(&data_dir);
    let target = db_file(&data_dir);
    println!(
        "orig-media-migrate: legacy={} target={} clear_legacy={clear_legacy}",
        legacy.display(),
        target.display()
    );
    if !legacy.is_file() {
        return fail(format!("旧库不存在：{}", legacy.display()));
    }
    if target.exists() {
        return fail(format!(
            "目标库已存在，拒绝覆盖：{}（需人工确认它是空壳并备份/改名后再跑）",
            target.display()
        ));
    }

    let report = match transfer::snapshot_into(&legacy, &target, clear_legacy).await {
        Ok(r) => r,
        Err(e) => return fail(format!("snapshot_into 失败：{e}")),
    };
    if let Err(e) = assert_cutover(&legacy, &target, &report, clear_legacy).await {
        return fail(format!("切流判据不成立：{e}"));
    }

    match serde_json::to_string_pretty(&report) {
        Ok(json) => println!("{json}"),
        Err(e) => return fail(format!("报告序列化失败：{e}")),
    }
    println!(
        "orig-media-migrate: PASS - 媒体表 {} 张，迁移 {} 行，旧库清零={}，剥掉 TG 表 {} 张",
        report.legacy_counts.len(),
        report.target_total,
        report.legacy_cleared,
        report.dropped_tg_tables.len()
    );
    ExitCode::SUCCESS
}
