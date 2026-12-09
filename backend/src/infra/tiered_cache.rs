use std::{future::Future, sync::atomic::Ordering};

use serde::{de::DeserializeOwned, Serialize};

use crate::{
    db,
    models::{AppState, MAX_MEMORY_CACHE_TTL_SECS},
};

/// Operating mode for [`TieredCache`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheTierMode {
    /// L1 bounded in-memory LRU + L2 SQLite (`cache_entries`) + per-key Singleflight.
    MemoryAndSqlite,
    /// Pure L1 bounded in-memory LRU + per-key Singleflight (no SQLite L2 reads or writes).
    MemoryOnly,
}

/// Options controlling cache lookup and fallback behavior in [`TieredCache`].
#[derive(Debug, Clone, Copy, Default)]
pub struct CacheLookupOptions {
    /// Bypass cache hits (before and after acquiring the Singleflight lock) and force invoking the loader.
    pub force_refresh: bool,
    /// When the loader returns `None`, attempt to serve an expired L2 SQLite entry via `read_db`.
    /// Has no effect in [`CacheTierMode::MemoryOnly`].
    pub stale_if_error: bool,
}

/// Unified L1 (bounded in-memory LRU) + optional L2 (SQLite `cache_entries`) + Singleflight cache helper.
/// Eliminates duplicated read-through / backfill / thundering-herd coalescing / stale-if-error boilerplate across routes.
pub struct TieredCache<'a> {
    state: &'a AppState,
    mode: CacheTierMode,
}

impl<'a> TieredCache<'a> {
    /// Construct a full L1 + L2 (SQLite) + Singleflight cache helper.
    pub fn new(state: &'a AppState) -> Self {
        Self {
            state,
            mode: CacheTierMode::MemoryAndSqlite,
        }
    }

    /// Construct a pure L1 + Singleflight cache helper without SQLite L2 persistence.
    pub fn memory_only(state: &'a AppState) -> Self {
        Self {
            state,
            mode: CacheTierMode::MemoryOnly,
        }
    }

    /// Read from L1 memory cache only (zero-copy Arc borrow into serde Deserializer).
    pub async fn get_mem<T>(&self, key: &str) -> Option<T>
    where
        T: DeserializeOwned,
    {
        if let Some(val) = self.state.mem_cache_get(key).await {
            if let Ok(parsed) = T::deserialize(val.as_ref()) {
                self.state
                    .metrics
                    .cache_l1_hits
                    .fetch_add(1, Ordering::Relaxed);
                return Some(parsed);
            }
        }
        self.state
            .metrics
            .cache_l1_misses
            .fetch_add(1, Ordering::Relaxed);
        None
    }

    /// Write a value into L1 memory cache only.
    pub async fn set_mem<T>(&self, key: &str, value: &T, mem_ttl_secs: i64)
    where
        T: Serialize,
    {
        if let Ok(val) = serde_json::to_value(value) {
            self.state
                .mem_cache_set(key.to_string(), val, mem_ttl_secs)
                .await;
        }
    }

    /// Read from L1 memory cache, falling back to L2 SQLite (`read_db`) when enabled
    /// and backfilling L1 directly from the parsed JSON value (avoiding re-serialization).
    pub async fn get<T>(&self, key: &str) -> Option<T>
    where
        T: DeserializeOwned + Serialize,
    {
        if let Some(parsed) = self.get_mem::<T>(key).await {
            return Some(parsed);
        }

        if self.mode == CacheTierMode::MemoryOnly {
            return None;
        }

        if let Some((raw, remaining_ttl)) = db::cache_get_with_ttl(&self.state.read_db, key).await {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Ok(parsed) = T::deserialize(&val) {
                    self.state
                        .metrics
                        .cache_l2_hits
                        .fetch_add(1, Ordering::Relaxed);
                    let mem_ttl =
                        (remaining_ttl.min(MAX_MEMORY_CACHE_TTL_SECS as u64) as i64).max(1);
                    self.state
                        .mem_cache_set(key.to_string(), val, mem_ttl)
                        .await;
                    return Some(parsed);
                }
            }
        }

        self.state
            .metrics
            .cache_l2_misses
            .fetch_add(1, Ordering::Relaxed);
        None
    }

    /// Read an entry from L2 SQLite (`read_db`) even if expired (for stale-if-error disaster recovery).
    /// Always returns `None` in [`CacheTierMode::MemoryOnly`].
    pub async fn get_stale<T>(&self, key: &str) -> Option<T>
    where
        T: DeserializeOwned,
    {
        if self.mode == CacheTierMode::MemoryOnly {
            return None;
        }

        let stale_raw = db::cache_get_allow_stale(&self.state.read_db, key).await?;
        serde_json::from_str::<T>(&stale_raw).ok()
    }

    /// Write a value into L2 SQLite (when enabled, with `db_ttl_secs`) and L1 memory (with `mem_ttl_secs`),
    /// converting `T` into `serde_json::Value` once to avoid double struct serialization.
    pub async fn set<T>(&self, key: &str, value: &T, db_ttl_secs: i64, mem_ttl_secs: i64)
    where
        T: Serialize,
    {
        let Ok(val) = serde_json::to_value(value) else {
            return;
        };
        if self.mode == CacheTierMode::MemoryAndSqlite {
            if let Ok(raw) = serde_json::to_string(&val) {
                let _ = db::cache_set(&self.state.db, key, &raw, db_ttl_secs).await;
            }
        }
        self.state
            .mem_cache_set(key.to_string(), val, mem_ttl_secs)
            .await;
    }

    /// Coalesced lookup with Singleflight using default options (`force_refresh = false`, `stale_if_error = false`).
    /// `loader` returns `Option<(T, db_ttl_secs, mem_ttl_secs)>`.
    pub async fn get_or_load<T, F, Fut>(&self, key: &str, loader: F) -> Option<T>
    where
        T: DeserializeOwned + Serialize,
        F: FnOnce() -> Fut,
        Fut: Future<Output = Option<(T, i64, i64)>>,
    {
        self.get_or_load_with(key, CacheLookupOptions::default(), loader)
            .await
    }

    /// Coalesced lookup with Singleflight supporting `force_refresh` and `stale_if_error`.
    /// `loader` returns `Option<(T, db_ttl_secs, mem_ttl_secs)>`.
    pub async fn get_or_load_with<T, F, Fut>(
        &self,
        key: &str,
        options: CacheLookupOptions,
        loader: F,
    ) -> Option<T>
    where
        T: DeserializeOwned + Serialize,
        F: FnOnce() -> Fut,
        Fut: Future<Output = Option<(T, i64, i64)>>,
    {
        let Ok(res) = self
            .try_get_or_load_with(key, options, || async {
                Ok::<Option<(T, i64, i64)>, std::convert::Infallible>(loader().await)
            })
            .await;
        res
    }

    /// Coalesced lookup with Singleflight for fallible loaders (`Result<Option<(T, db_ttl_secs, mem_ttl_secs)>, E>`).
    /// Errors from `loader` propagate immediately without caching or stale fallback;
    /// `Ok(None)` triggers stale-if-error lookup when `options.stale_if_error` is enabled.
    pub async fn try_get_or_load_with<T, E, F, Fut>(
        &self,
        key: &str,
        options: CacheLookupOptions,
        loader: F,
    ) -> Result<Option<T>, E>
    where
        T: DeserializeOwned + Serialize,
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<Option<(T, i64, i64)>, E>>,
    {
        if !options.force_refresh {
            if let Some(hit) = self.get::<T>(key).await {
                return Ok(Some(hit));
            }
        }

        let flight_lock = self.state.acquire_singleflight(key);
        let _flight_guard = flight_lock.lock().await;

        if !options.force_refresh {
            if let Some(hit) = self.get::<T>(key).await {
                return Ok(Some(hit));
            }
        }

        match loader().await? {
            Some((value, db_ttl, mem_ttl)) => {
                self.set(key, &value, db_ttl, mem_ttl).await;
                Ok(Some(value))
            }
            None => {
                if options.stale_if_error {
                    Ok(self.get_stale::<T>(key).await)
                } else {
                    Ok(None)
                }
            }
        }
    }

    /// Coalesced pure-L1 + Singleflight lookup (never reads or writes SQLite L2).
    /// `loader` returns `Option<(T, mem_ttl_secs)>`.
    pub async fn get_or_load_mem<T, F, Fut>(
        &self,
        key: &str,
        force_refresh: bool,
        loader: F,
    ) -> Option<T>
    where
        T: DeserializeOwned + Serialize,
        F: FnOnce() -> Fut,
        Fut: Future<Output = Option<(T, i64)>>,
    {
        let mem_cache = Self::memory_only(self.state);
        mem_cache
            .get_or_load_with(
                key,
                CacheLookupOptions {
                    force_refresh,
                    stale_if_error: false,
                },
                || async {
                    let (value, mem_ttl) = loader().await?;
                    Some((value, 0, mem_ttl))
                },
            )
            .await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use std::time::Duration;

    use chrono::Utc;
    use serde::{Deserialize, Serialize};

    use super::*;
    use crate::{
        config::AppConfig,
        db,
        models::{AppState, PresetsFile},
    };

    #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
    struct SamplePayload {
        version: u32,
        label: String,
    }

    async fn build_test_state() -> Arc<AppState> {
        let (write_pool, read_pool) = db::init_db_pools("sqlite::memory:").await.unwrap();
        Arc::new(AppState::new_with_pools(
            write_pool,
            read_pool,
            AppConfig::default(),
            Arc::new(PresetsFile::default()),
        ))
    }

    #[tokio::test]
    async fn tiered_cache_backfills_l1_from_l2_with_clamped_remaining_ttl() {
        let state = build_test_state().await;
        let key = "test:tiered:backfill";
        let payload = SamplePayload {
            version: 1,
            label: "from-sqlite".to_string(),
        };

        db::cache_set(
            &state.db,
            key,
            &serde_json::to_string(&payload).unwrap(),
            15,
        )
        .await
        .unwrap();
        assert!(state.mem_cache_get(key).await.is_none());

        let tiered = TieredCache::new(&state);
        let hit = tiered.get::<SamplePayload>(key).await;
        assert_eq!(hit, Some(payload));

        let guard = state.memory_cache.read().await;
        let entry = guard.get(key).expect("backfilled into L1 memory cache");
        let remaining = (entry.expires_at - Utc::now()).num_seconds();
        assert!(
            (1..=16).contains(&remaining),
            "expected backfilled L1 TTL near 15s, got {remaining}s"
        );
    }

    #[tokio::test]
    async fn tiered_cache_force_refresh_bypasses_fresh_cache_and_updates_tiers() {
        let state = build_test_state().await;
        let tiered = TieredCache::new(&state);
        let key = "test:tiered:force-refresh";
        let loader_calls = Arc::new(AtomicUsize::new(0));

        let v1 = SamplePayload {
            version: 1,
            label: "initial".to_string(),
        };
        tiered.set(key, &v1, 300, 300).await;

        // Normal lookup hits fresh cache without invoking loader
        let calls_ref = Arc::clone(&loader_calls);
        let cached = tiered
            .get_or_load_with(key, CacheLookupOptions::default(), || async move {
                calls_ref.fetch_add(1, Ordering::SeqCst);
                Some((
                    SamplePayload {
                        version: 99,
                        label: "unexpected".to_string(),
                    },
                    300,
                    300,
                ))
            })
            .await;
        assert_eq!(cached, Some(v1));
        assert_eq!(loader_calls.load(Ordering::SeqCst), 0);

        // force_refresh bypasses both L1 and L2 and overwrites both tiers
        let calls_ref = Arc::clone(&loader_calls);
        let refreshed = tiered
            .get_or_load_with(
                key,
                CacheLookupOptions {
                    force_refresh: true,
                    stale_if_error: false,
                },
                || async move {
                    calls_ref.fetch_add(1, Ordering::SeqCst);
                    Some((
                        SamplePayload {
                            version: 2,
                            label: "refreshed".to_string(),
                        },
                        300,
                        300,
                    ))
                },
            )
            .await;
        let expected_v2 = SamplePayload {
            version: 2,
            label: "refreshed".to_string(),
        };
        assert_eq!(refreshed, Some(expected_v2.clone()));
        assert_eq!(loader_calls.load(Ordering::SeqCst), 1);

        // Verify both L1 and L2 hold the refreshed value
        assert_eq!(
            tiered.get_mem::<SamplePayload>(key).await,
            Some(expected_v2.clone())
        );
        let l2_raw = db::cache_get(&state.read_db, key).await.unwrap();
        let l2_val: SamplePayload = serde_json::from_str(&l2_raw).unwrap();
        assert_eq!(l2_val, expected_v2);
    }

    #[tokio::test]
    async fn tiered_cache_stale_if_error_serves_expired_l2_and_propagates_hard_errors() {
        let state = build_test_state().await;
        let tiered = TieredCache::new(&state);
        let key = "test:tiered:stale";
        let stale_payload = SamplePayload {
            version: 1,
            label: "stale-disaster-recovery".to_string(),
        };

        sqlx::query(
            "INSERT INTO cache_entries (cache_key, value_json, expires_at, updated_at) VALUES (?1, ?2, '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z')",
        )
        .bind(key)
        .bind(serde_json::to_string(&stale_payload).unwrap())
        .execute(&state.db)
        .await
        .unwrap();

        // Normal get misses expired entry
        assert!(tiered.get::<SamplePayload>(key).await.is_none());

        // stale_if_error = false returns None when loader returns None
        let no_stale = tiered
            .get_or_load_with(
                key,
                CacheLookupOptions {
                    force_refresh: false,
                    stale_if_error: false,
                },
                || async { None::<(SamplePayload, i64, i64)> },
            )
            .await;
        assert!(no_stale.is_none());

        // stale_if_error = true returns expired L2 entry when loader returns None
        let served_stale = tiered
            .get_or_load_with(
                key,
                CacheLookupOptions {
                    force_refresh: false,
                    stale_if_error: true,
                },
                || async { None::<(SamplePayload, i64, i64)> },
            )
            .await;
        assert_eq!(served_stale, Some(stale_payload));

        // Hard loader error propagates without falling back to stale cache
        let err_res = tiered
            .try_get_or_load_with::<SamplePayload, &'static str, _, _>(
                key,
                CacheLookupOptions {
                    force_refresh: false,
                    stale_if_error: true,
                },
                || async { Err("hard_validation_error") },
            )
            .await;
        assert_eq!(err_res, Err("hard_validation_error"));
    }

    #[tokio::test]
    async fn tiered_cache_memory_only_coalesces_singleflight_and_skips_sqlite() {
        let state = build_test_state().await;
        let key = "test:tiered:l1-only";
        let loader_calls = Arc::new(AtomicUsize::new(0));

        // Spawn 6 concurrent callers against cold L1-only cache -> loader must run exactly once
        let mut handles = Vec::new();
        for _ in 0..6 {
            let st = Arc::clone(&state);
            let calls = Arc::clone(&loader_calls);
            handles.push(tokio::spawn(async move {
                let cache = TieredCache::memory_only(&st);
                cache
                    .get_or_load_mem(key, false, || async move {
                        calls.fetch_add(1, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(40)).await;
                        Some((
                            SamplePayload {
                                version: 10,
                                label: "coalesced".to_string(),
                            },
                            120,
                        ))
                    })
                    .await
            }));
        }

        let expected = SamplePayload {
            version: 10,
            label: "coalesced".to_string(),
        };
        for handle in handles {
            assert_eq!(handle.await.unwrap(), Some(expected.clone()));
        }
        assert_eq!(
            loader_calls.load(Ordering::SeqCst),
            1,
            "Singleflight must coalesce concurrent misses into 1 loader call"
        );

        // Verify SQLite L2 was never written to
        let l2_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM cache_entries WHERE cache_key = ?1")
                .bind(key)
                .fetch_one(&state.read_db)
                .await
                .unwrap();
        assert_eq!(l2_count, 0, "MemoryOnly mode must not write to SQLite L2");

        // force_refresh in L1-only mode invokes loader again and updates L1
        let calls = Arc::clone(&loader_calls);
        let cache = TieredCache::memory_only(&state);
        let refreshed = cache
            .get_or_load_mem(key, true, || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Some((
                    SamplePayload {
                        version: 11,
                        label: "l1-refreshed".to_string(),
                    },
                    120,
                ))
            })
            .await;
        assert_eq!(
            refreshed,
            Some(SamplePayload {
                version: 11,
                label: "l1-refreshed".to_string(),
            })
        );
        assert_eq!(loader_calls.load(Ordering::SeqCst), 2);
    }
}
