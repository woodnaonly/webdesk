use std::{sync::Weak, time::Duration};

use tokio::sync::watch;

use crate::{db, models::AppState};

pub const CACHE_CLEANUP_INTERVAL_SECS: u64 = 10 * 60; // Purge expired SQLite cache every 10 minutes

/// Spawn a background periodic task that purges expired rows from SQLite `cache_entries` & `shares`,
/// reclaims orphaned uploads, prunes expired in-memory caches & rate-limiters, and runs SQLite maintenance.
/// Exits immediately when `shutdown_rx` signals `true` or when `AppState` is dropped.
pub fn spawn_cache_cleanup_task(
    weak_state: Weak<AppState>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(CACHE_CLEANUP_INTERVAL_SECS));
        // First tick fires immediately; skip since init_app_state already ran an initial purge
        ticker.tick().await;

        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            tokio::select! {
                biased;
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                    continue;
                }
                _ = ticker.tick() => {}
            }

            if *shutdown_rx.borrow() {
                break;
            }
            let Some(state) = weak_state.upgrade() else {
                break;
            };
            if state.db.is_closed() {
                break;
            }
            state.prune_idle_singleflight_locks();
            state.prune_expired_auth_cache().await;
            state.prune_expired_memory_cache().await;
            state.prune_expired_rate_limiters().await;
            match db::purge_expired_cache(&state.db).await {
                Ok(removed) if removed > 0 => {
                    tracing::debug!(removed, "Purged expired SQLite cache_entries");
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to purge expired SQLite cache_entries");
                }
            }
            match db::purge_expired_shares(&state.db).await {
                Ok(removed) if removed > 0 => {
                    tracing::debug!(removed, "Purged expired SQLite shares");
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to purge expired SQLite shares");
                }
            }
            match db::cleanup_orphan_uploads(
                &state.db,
                std::path::Path::new(&state.config.upload_dir),
            )
            .await
            {
                Ok(reclaimed) if reclaimed > 0 => {
                    tracing::info!(reclaimed, "Reclaimed orphaned upload records and files");
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to cleanup orphaned upload files");
                }
            }
            if let Err(err) = db::wal_checkpoint_passive(&state.db).await {
                tracing::debug!(error = %err, "Periodic PRAGMA wal_checkpoint(PASSIVE) failed");
            }
            if let Err(err) = db::optimize_db(&state.db).await {
                tracing::debug!(error = %err, "Periodic PRAGMA optimize failed");
            }
        }
    })
}
