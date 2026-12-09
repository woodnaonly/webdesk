use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use sqlx::{Sqlite, SqlitePool};

/// Maximum age for stale `.tmp-*` upload staging files before periodic cleanup deletes them.
pub const ORPHAN_TMP_MAX_AGE: Duration = Duration::from_secs(3600);

/// Sibling staging directory outside `upload_dir` so `ServeDir` never exposes `.tmp-*` files
/// while remaining on the same filesystem/volume for atomic `rename`.
pub fn upload_temp_dir(upload_dir: &Path) -> PathBuf {
    let dir_name = upload_dir
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or("uploads");
    let tmp_name = format!(".{dir_name}_tmp");
    match upload_dir.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    }
}

/// Remove orphaned `.tmp-*` staging files in `dir` whose last modification time is older than `max_age`.
pub async fn cleanup_stale_tmp_files(dir: &Path, max_age: Duration) -> u64 {
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(err) => {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(
                    error = %err,
                    dir = %dir.display(),
                    "Failed to scan directory for stale .tmp-* upload files"
                );
            }
            return 0;
        }
    };

    let now = SystemTime::now();
    let mut removed = 0u64;

    loop {
        let entry = match entries.next_entry().await {
            Ok(Some(e)) => e,
            Ok(None) => break,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    dir = %dir.display(),
                    "Failed to read directory entry while cleaning stale .tmp-* files"
                );
                break;
            }
        };

        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        if !name_str.starts_with(".tmp-") && !name_str.starts_with(".write-probe-") {
            continue;
        }

        let path = entry.path();
        let meta = match entry.metadata().await {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_file() {
            continue;
        }

        let is_stale = if max_age.is_zero() {
            true
        } else {
            meta.modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .is_some_and(|age| age >= max_age)
        };

        if !is_stale {
            continue;
        }

        match tokio::fs::remove_file(&path).await {
            Ok(()) => {
                removed = removed.saturating_add(1);
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    path = %path.display(),
                    "Failed to remove stale .tmp-* upload file"
                );
            }
        }
    }

    removed
}

/// Reconcile physical files inside `upload_dir` whose modification time is older than `max_age`
/// against `uploads.filename` in SQLite (using `read_pool`), removing unreferenced physical orphan files safely.
pub async fn cleanup_unreferenced_upload_files(
    read_pool: &SqlitePool,
    upload_dir: &Path,
    max_age: Duration,
) -> Result<u64, sqlx::Error> {
    let mut entries = match tokio::fs::read_dir(upload_dir).await {
        Ok(entries) => entries,
        Err(err) => {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(
                    error = %err,
                    dir = %upload_dir.display(),
                    "Failed to scan upload_dir for physical orphan reconciliation"
                );
            }
            return Ok(0);
        }
    };

    let now = SystemTime::now();
    let mut candidates: Vec<(String, PathBuf)> = Vec::new();

    loop {
        let entry = match entries.next_entry().await {
            Ok(Some(e)) => e,
            Ok(None) => break,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    dir = %upload_dir.display(),
                    "Failed to read upload_dir entry during physical orphan reconciliation"
                );
                break;
            }
        };

        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        // Dot-prefixed staging/probe files are handled by `cleanup_stale_tmp_files`
        if name_str.starts_with('.') {
            continue;
        }

        let meta = match entry.metadata().await {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_file() {
            continue;
        }

        let is_old_enough = if max_age.is_zero() {
            true
        } else {
            meta.modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .is_some_and(|age| age >= max_age)
        };
        if !is_old_enough {
            continue;
        }

        candidates.push((name_str.to_string(), entry.path()));
    }

    if candidates.is_empty() {
        return Ok(0);
    }

    let mut removed = 0u64;
    for chunk in candidates.chunks(100) {
        let mut qb: sqlx::QueryBuilder<Sqlite> =
            sqlx::QueryBuilder::new("SELECT filename FROM uploads WHERE filename IN (");
        let mut separated = qb.separated(", ");
        for (name, _) in chunk {
            separated.push_bind(name);
        }
        separated.push_unseparated(")");

        let existing_names: HashSet<String> = qb
            .build_query_scalar::<String>()
            .fetch_all(read_pool)
            .await?
            .into_iter()
            .collect();

        for (name, path) in chunk {
            if existing_names.contains(name) {
                continue;
            }
            match tokio::fs::remove_file(path).await {
                Ok(()) => {
                    removed = removed.saturating_add(1);
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    tracing::warn!(
                        error = %err,
                        path = %path.display(),
                        "Failed to remove unreferenced physical orphan upload file"
                    );
                }
            }
        }
    }

    Ok(removed)
}

/// Reclaim orphaned `uploads` rows (`user_id IS NULL`, e.g. after user deletion)
/// along with their physical files on disk, remove stale `.tmp-*` staging files (> 1h),
/// and reconcile physical files in `upload_dir` (> 1h old) that have no matching `uploads.filename` row.
///
/// All read-only lookups run on `read_pool` to avoid contending on the single-writer `write_pool`.
pub async fn cleanup_orphan_uploads(
    write_pool: &SqlitePool,
    read_pool: &SqlitePool,
    upload_dir: &Path,
) -> Result<u64, sqlx::Error> {
    let orphans: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, filename FROM uploads WHERE user_id IS NULL ORDER BY created_at ASC LIMIT 100",
    )
    .fetch_all(read_pool)
    .await?;

    let mut unlinked_ids = Vec::with_capacity(orphans.len());
    for (id, filename) in orphans {
        let mut can_delete_row = true;
        if let Some(safe_name) = Path::new(&filename).file_name() {
            let file_path = upload_dir.join(safe_name);
            if let Err(err) = tokio::fs::remove_file(&file_path).await {
                if err.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(
                        error = %err,
                        upload_id = %id,
                        path = %file_path.display(),
                        "Failed to remove orphaned physical upload file; will retry next cycle"
                    );
                    can_delete_row = false;
                }
            }
        }
        if can_delete_row {
            unlinked_ids.push(id);
        }
    }

    let mut reclaimed = 0u64;
    if !unlinked_ids.is_empty() {
        let mut tx = write_pool.begin_with("BEGIN IMMEDIATE").await?;
        for id in &unlinked_ids {
            let res = sqlx::query("DELETE FROM uploads WHERE id = ?1 AND user_id IS NULL")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            reclaimed = reclaimed.saturating_add(res.rows_affected());
        }
        tx.commit().await?;
    }

    // Also reclaim stale `.tmp-*` staging files (> 1h) from both the sibling temp dir and legacy upload_dir
    let tmp_dir = upload_temp_dir(upload_dir);
    reclaimed =
        reclaimed.saturating_add(cleanup_stale_tmp_files(&tmp_dir, ORPHAN_TMP_MAX_AGE).await);
    reclaimed =
        reclaimed.saturating_add(cleanup_stale_tmp_files(upload_dir, ORPHAN_TMP_MAX_AGE).await);

    // Reconcile physical files older than 1h in `upload_dir` missing from `uploads.filename`
    let unreferenced =
        cleanup_unreferenced_upload_files(read_pool, upload_dir, ORPHAN_TMP_MAX_AGE).await?;
    reclaimed = reclaimed.saturating_add(unreferenced);

    Ok(reclaimed)
}

#[derive(Debug, Clone, Copy, Default)]
pub struct UploadsGcReport {
    pub scanned_files: u64,
    pub removed_orphan_files: u64,
    pub reclaimed_bytes: u64,
}

/// Detailed on-demand upload garbage collection used by `POST /api/v1/admin/maintenance/uploads-gc`.
pub async fn cleanup_orphan_uploads_detailed(
    write_pool: &SqlitePool,
    read_pool: &SqlitePool,
    upload_dir: &Path,
) -> Result<UploadsGcReport, sqlx::Error> {
    let mut report = UploadsGcReport::default();

    // 1. Reclaim detached DB rows (`user_id IS NULL`)
    let orphans: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT id, filename, size_bytes FROM uploads WHERE user_id IS NULL ORDER BY created_at ASC LIMIT 500",
    )
    .fetch_all(read_pool)
    .await?;

    let mut unlinked_ids = Vec::with_capacity(orphans.len());
    for (id, filename, size_bytes) in orphans {
        report.scanned_files = report.scanned_files.saturating_add(1);
        let mut can_delete_row = true;
        if let Some(safe_name) = Path::new(&filename).file_name() {
            let file_path = upload_dir.join(safe_name);
            let disk_len = tokio::fs::metadata(&file_path)
                .await
                .map(|m| m.len())
                .unwrap_or(size_bytes.max(0) as u64);
            match tokio::fs::remove_file(&file_path).await {
                Ok(()) => {
                    report.removed_orphan_files = report.removed_orphan_files.saturating_add(1);
                    report.reclaimed_bytes = report.reclaimed_bytes.saturating_add(disk_len);
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    tracing::warn!(
                        error = %err,
                        upload_id = %id,
                        path = %file_path.display(),
                        "Failed to remove detached physical upload file during admin GC"
                    );
                    can_delete_row = false;
                }
            }
        }
        if can_delete_row {
            unlinked_ids.push(id);
        }
    }

    if !unlinked_ids.is_empty() {
        let mut tx = write_pool.begin_with("BEGIN IMMEDIATE").await?;
        for id in &unlinked_ids {
            sqlx::query("DELETE FROM uploads WHERE id = ?1 AND user_id IS NULL")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
    }

    // 2. Scan upload_dir for unreferenced physical files (> 1h old)
    let now = SystemTime::now();
    let mut candidates: Vec<(String, PathBuf, u64)> = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(upload_dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let file_name = entry.file_name();
            let Some(name_str) = file_name.to_str() else {
                continue;
            };
            let Ok(meta) = entry.metadata().await else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            report.scanned_files = report.scanned_files.saturating_add(1);
            let is_old = meta
                .modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .is_some_and(|age| age >= ORPHAN_TMP_MAX_AGE);
            if !is_old {
                continue;
            }
            if name_str.starts_with(".tmp-") || name_str.starts_with(".write-probe-") {
                if tokio::fs::remove_file(entry.path()).await.is_ok() {
                    report.removed_orphan_files = report.removed_orphan_files.saturating_add(1);
                    report.reclaimed_bytes = report.reclaimed_bytes.saturating_add(meta.len());
                }
            } else if !name_str.starts_with('.') {
                candidates.push((name_str.to_string(), entry.path(), meta.len()));
            }
        }
    }

    for chunk in candidates.chunks(100) {
        let mut qb: sqlx::QueryBuilder<Sqlite> =
            sqlx::QueryBuilder::new("SELECT filename FROM uploads WHERE filename IN (");
        let mut separated = qb.separated(", ");
        for (name, _, _) in chunk {
            separated.push_bind(name);
        }
        separated.push_unseparated(")");

        let existing_names: HashSet<String> = qb
            .build_query_scalar::<String>()
            .fetch_all(read_pool)
            .await?
            .into_iter()
            .collect();

        for (name, path, len) in chunk {
            if existing_names.contains(name) {
                continue;
            }
            if tokio::fs::remove_file(path).await.is_ok() {
                report.removed_orphan_files = report.removed_orphan_files.saturating_add(1);
                report.reclaimed_bytes = report.reclaimed_bytes.saturating_add(*len);
            }
        }
    }

    // 3. Reclaim stale `.tmp-*` staging files in sibling temp dir
    let tmp_dir = upload_temp_dir(upload_dir);
    if let Ok(mut entries) = tokio::fs::read_dir(&tmp_dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let file_name = entry.file_name();
            let Some(name_str) = file_name.to_str() else {
                continue;
            };
            if !name_str.starts_with(".tmp-") && !name_str.starts_with(".write-probe-") {
                continue;
            }
            let Ok(meta) = entry.metadata().await else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            report.scanned_files = report.scanned_files.saturating_add(1);
            let is_old = meta
                .modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .is_some_and(|age| age >= ORPHAN_TMP_MAX_AGE);
            if is_old && tokio::fs::remove_file(entry.path()).await.is_ok() {
                report.removed_orphan_files = report.removed_orphan_files.saturating_add(1);
                report.reclaimed_bytes = report.reclaimed_bytes.saturating_add(meta.len());
            }
        }
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_upload_temp_dir_isolation_and_cleanup_stale_tmp_files() {
        let root =
            std::env::temp_dir().join(format!("webdesk-db-tmp-cleanup-{}", uuid::Uuid::new_v4()));
        let upload_dir = root.join("uploads");
        let tmp_dir = upload_temp_dir(&upload_dir);

        assert_ne!(tmp_dir, upload_dir);
        assert!(
            !tmp_dir.starts_with(&upload_dir),
            "temp upload dir must reside outside ServeDir upload_dir"
        );

        std::fs::create_dir_all(&tmp_dir).unwrap();
        let stale_tmp = tmp_dir.join(".tmp-stale.png");
        let keep_normal = tmp_dir.join("normal.png");
        std::fs::write(&stale_tmp, b"tmp").unwrap();
        std::fs::write(&keep_normal, b"keep").unwrap();

        // With 1-hour threshold, newly created `.tmp-*` is preserved
        assert_eq!(
            cleanup_stale_tmp_files(&tmp_dir, ORPHAN_TMP_MAX_AGE).await,
            0
        );
        assert!(stale_tmp.exists());

        // With zero threshold, `.tmp-*` is removed while non-`.tmp-*` file is untouched
        assert_eq!(cleanup_stale_tmp_files(&tmp_dir, Duration::ZERO).await, 1);
        assert!(!stale_tmp.exists());
        assert!(keep_normal.exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
