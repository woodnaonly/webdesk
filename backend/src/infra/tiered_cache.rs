use std::future::Future;

use serde::{de::DeserializeOwned, Serialize};

use crate::{
    db,
    models::{AppState, MAX_MEMORY_CACHE_TTL_SECS},
};

/// Unified L1 (bounded in-memory LRU) + L2 (SQLite `cache_entries`) + Singleflight cache helper.
/// Eliminates duplicated read-through / backfill / thundering-herd coalescing boilerplate across routes.
pub struct TieredCache<'a> {
    state: &'a AppState,
}

impl<'a> TieredCache<'a> {
    pub fn new(state: &'a AppState) -> Self {
        Self { state }
    }

    /// Read from L1 memory cache, falling back to L2 SQLite cache (and backfilling L1 with remaining TTL).
    pub async fn get<T>(&self, key: &str) -> Option<T>
    where
        T: DeserializeOwned + Serialize,
    {
        if let Some(val) = self.state.mem_cache_get(key).await {
            if let Ok(parsed) = serde_json::from_value::<T>(val) {
                return Some(parsed);
            }
        }

        if let Some((raw, remaining_ttl)) = db::cache_get_with_ttl(&self.state.read_db, key).await {
            if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
                if let Ok(val) = serde_json::to_value(&parsed) {
                    let mem_ttl =
                        (remaining_ttl.min(MAX_MEMORY_CACHE_TTL_SECS as u64) as i64).max(1);
                    self.state
                        .mem_cache_set(key.to_string(), val, mem_ttl)
                        .await;
                }
                return Some(parsed);
            }
        }

        None
    }

    /// Write a value into both L2 SQLite (with `db_ttl_secs`) and L1 memory (with `mem_ttl_secs`).
    pub async fn set<T>(&self, key: &str, value: &T, db_ttl_secs: i64, mem_ttl_secs: i64)
    where
        T: Serialize,
    {
        if let Ok(raw) = serde_json::to_string(value) {
            let _ = db::cache_set(&self.state.db, key, &raw, db_ttl_secs).await;
        }
        if let Ok(val) = serde_json::to_value(value) {
            self.state
                .mem_cache_set(key.to_string(), val, mem_ttl_secs)
                .await;
        }
    }

    /// Coalesced L1 + L2 lookup with Singleflight:
    /// checks L1/L2, acquires per-key Singleflight mutex on miss, double-checks L1/L2,
    /// then invokes `loader` which returns `Option<(T, db_ttl_secs, mem_ttl_secs)>`.
    pub async fn get_or_load<T, F, Fut>(&self, key: &str, loader: F) -> Option<T>
    where
        T: DeserializeOwned + Serialize,
        F: FnOnce() -> Fut,
        Fut: Future<Output = Option<(T, i64, i64)>>,
    {
        if let Some(hit) = self.get::<T>(key).await {
            return Some(hit);
        }

        let flight_lock = self.state.acquire_singleflight(key);
        let _flight_guard = flight_lock.lock().await;

        if let Some(hit) = self.get::<T>(key).await {
            return Some(hit);
        }

        let (value, db_ttl, mem_ttl) = loader().await?;
        self.set(key, &value, db_ttl, mem_ttl).await;
        Some(value)
    }
}
