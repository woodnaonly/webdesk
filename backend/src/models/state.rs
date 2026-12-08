use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::{Duration, Instant},
};

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use sqlx::SqlitePool;
use tokio::sync::{Mutex, RwLock};

use crate::{config::AppConfig, db, net_guard, seed};

use super::presets::PresetsFile;

pub const MAX_MEMORY_CACHE_ENTRIES: usize = 2048;
pub const CACHE_CLEANUP_INTERVAL_SECS: u64 = 10 * 60; // Purge expired SQLite cache every 10 minutes

const MAX_RATE_LIMIT_KEYS: usize = 4096;
const LOGIN_WINDOW: Duration = Duration::from_secs(300);
const MAX_LOGIN_FAILURES_PER_WINDOW: usize = 10;
const REGISTER_WINDOW: Duration = Duration::from_secs(60);
const MAX_REGISTERS_PER_WINDOW: usize = 15;
pub const SHARE_WINDOW: Duration = Duration::from_secs(3600);
pub const MAX_SHARES_PER_WINDOW: usize = 10;

#[derive(Debug, Default)]
pub struct AuthRateLimiter {
    login_failures: HashMap<String, Vec<Instant>>,
    register_attempts: HashMap<String, Vec<Instant>>,
}

impl AuthRateLimiter {
    pub fn check_login_allowed(&mut self, key: &str) -> bool {
        let now = Instant::now();
        if let Some(timestamps) = self.login_failures.get_mut(key) {
            timestamps.retain(|&t| now.duration_since(t) < LOGIN_WINDOW);
            if timestamps.len() >= MAX_LOGIN_FAILURES_PER_WINDOW {
                return false;
            }
            if timestamps.is_empty() {
                self.login_failures.remove(key);
            }
        }
        true
    }

    pub fn record_login_failure(&mut self, key: String) {
        let now = Instant::now();
        if !self.login_failures.contains_key(&key)
            && self.login_failures.len() >= MAX_RATE_LIMIT_KEYS
        {
            self.login_failures.retain(|_, list| {
                list.retain(|&t| now.duration_since(t) < LOGIN_WINDOW);
                !list.is_empty()
            });
            if self.login_failures.len() >= MAX_RATE_LIMIT_KEYS {
                if let Some(oldest_key) = self
                    .login_failures
                    .iter()
                    .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                    .map(|(k, _)| k.clone())
                {
                    self.login_failures.remove(&oldest_key);
                }
            }
        }
        let list = self.login_failures.entry(key).or_default();
        list.retain(|&t| now.duration_since(t) < LOGIN_WINDOW);
        list.push(now);
    }

    pub fn clear_login_failures(&mut self, key: &str) {
        self.login_failures.remove(key);
    }

    pub fn check_and_record_register(&mut self, key: String) -> bool {
        let now = Instant::now();
        if !self.register_attempts.contains_key(&key)
            && self.register_attempts.len() >= MAX_RATE_LIMIT_KEYS
        {
            self.register_attempts.retain(|_, list| {
                list.retain(|&t| now.duration_since(t) < REGISTER_WINDOW);
                !list.is_empty()
            });
            if self.register_attempts.len() >= MAX_RATE_LIMIT_KEYS {
                if let Some(oldest_key) = self
                    .register_attempts
                    .iter()
                    .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                    .map(|(k, _)| k.clone())
                {
                    self.register_attempts.remove(&oldest_key);
                }
            }
        }

        let list = self.register_attempts.entry(key).or_default();
        list.retain(|&t| now.duration_since(t) < REGISTER_WINDOW);
        if list.len() >= MAX_REGISTERS_PER_WINDOW {
            return false;
        }
        list.push(now);
        true
    }
}

#[derive(Debug, Default)]
pub struct ShareRateLimiter {
    attempts: HashMap<String, Vec<Instant>>,
}

impl ShareRateLimiter {
    pub fn check_and_record_with_window(
        &mut self,
        key: String,
        window: Duration,
        max_attempts: usize,
    ) -> bool {
        let now = Instant::now();
        if !self.attempts.contains_key(&key) && self.attempts.len() >= MAX_RATE_LIMIT_KEYS {
            self.attempts.retain(|_, list| {
                list.retain(|&t| now.duration_since(t) < window);
                !list.is_empty()
            });
            if self.attempts.len() >= MAX_RATE_LIMIT_KEYS {
                if let Some(oldest_key) = self
                    .attempts
                    .iter()
                    .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                    .map(|(k, _)| k.clone())
                {
                    self.attempts.remove(&oldest_key);
                }
            }
        }

        let list = self.attempts.entry(key).or_default();
        list.retain(|&t| now.duration_since(t) < window);
        if list.len() >= max_attempts {
            return false;
        }
        list.push(now);
        true
    }

    pub fn check_and_record(&mut self, key: String) -> bool {
        self.check_and_record_with_window(key, SHARE_WINDOW, MAX_SHARES_PER_WINDOW)
    }
}

#[derive(Debug, Clone)]
pub struct MemoryCacheEntry {
    pub value: serde_json::Value,
    pub expires_at: DateTime<Utc>,
}

pub struct AppState {
    pub db: SqlitePool,
    pub config: AppConfig,
    pub presets: Arc<PresetsFile>,
    pub http_client: reqwest::Client,
    pub icon_http_client: reqwest::Client,
    pub ai_http_client: reqwest::Client,
    pub daily_hot_http_client: reqwest::Client,
    pub memory_cache: RwLock<HashMap<String, MemoryCacheEntry>>,
    pub auth_rate_limiter: Mutex<AuthRateLimiter>,
    pub share_rate_limiter: Mutex<ShareRateLimiter>,
}

impl AppState {
    pub fn new(db: SqlitePool, config: AppConfig) -> Self {
        let presets = seed::load_presets_with_fallback(&config.presets_path)
            .unwrap_or_else(|_| PresetsFile::default());
        Self::new_with_presets(db, config, Arc::new(presets))
    }

    pub fn new_with_presets(
        db: SqlitePool,
        config: AppConfig,
        presets: Arc<PresetsFile>,
    ) -> Self {
        let http_client = net_guard::build_general_http_client();
        let icon_http_client = net_guard::build_icon_http_client(5);
        let ai_http_client = net_guard::build_ai_http_client(config.ai_allow_local_base_url);
        let daily_hot_http_client = net_guard::build_ai_http_client(true);

        Self {
            db,
            config,
            presets,
            http_client,
            icon_http_client,
            ai_http_client,
            daily_hot_http_client,
            memory_cache: RwLock::new(HashMap::new()),
            auth_rate_limiter: Mutex::new(AuthRateLimiter::default()),
            share_rate_limiter: Mutex::new(ShareRateLimiter::default()),
        }
    }

    pub async fn mem_cache_get(&self, key: &str) -> Option<serde_json::Value> {
        let now = Utc::now();
        let guard = self.memory_cache.read().await;
        guard
            .get(key)
            .filter(|entry| entry.expires_at > now)
            .map(|entry| entry.value.clone())
    }

    pub async fn mem_cache_set(&self, key: String, value: serde_json::Value, ttl_secs: i64) {
        let now = Utc::now();
        let expires_at = now + ChronoDuration::seconds(ttl_secs.max(1));
        let mut guard = self.memory_cache.write().await;

        if !guard.contains_key(&key) && guard.len() >= MAX_MEMORY_CACHE_ENTRIES {
            // Step 1: purge all expired entries
            guard.retain(|_, entry| entry.expires_at > now);

            // Step 2: if still at capacity, evict the entry expiring soonest
            while guard.len() >= MAX_MEMORY_CACHE_ENTRIES {
                if let Some(evict_key) = guard
                    .iter()
                    .min_by_key(|(_, entry)| entry.expires_at)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&evict_key);
                } else {
                    break;
                }
            }
        }

        guard.insert(key, MemoryCacheEntry { value, expires_at });
    }
}

/// Spawn a background periodic task that purges expired rows from SQLite `cache_entries`.
/// Holds only a `Weak<AppState>` so the task exits automatically when `AppState` is dropped.
pub fn spawn_cache_cleanup_task(weak_state: Weak<AppState>) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(CACHE_CLEANUP_INTERVAL_SECS));
        // First tick fires immediately; skip since init_app_state already ran an initial purge
        ticker.tick().await;

        loop {
            ticker.tick().await;
            let Some(state) = weak_state.upgrade() else {
                break;
            };
            if state.db.is_closed() {
                break;
            }
            match db::purge_expired_cache(&state.db).await {
                Ok(removed) if removed > 0 => {
                    tracing::debug!(removed, "Purged expired SQLite cache_entries");
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to purge expired SQLite cache_entries");
                }
            }
        }
    });
}
