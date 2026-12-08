use std::{
    collections::{hash_map::RandomState, HashMap, VecDeque},
    hash::BuildHasher,
    sync::Mutex as StdMutex,
    time::{Duration, Instant},
};

pub const MAX_RATE_LIMIT_KEYS: usize = 65_536;
const LOGIN_WINDOW: Duration = Duration::from_secs(300);
pub const MAX_LOGIN_FAILURES_PER_WINDOW: usize = 10;
pub const MAX_LOGIN_IP_FAILURES_PER_WINDOW: usize = 25;
pub const MAX_PASSWORD_FAILURES_PER_WINDOW: usize = 10;
const REGISTER_WINDOW: Duration = Duration::from_secs(60);
pub const MAX_REGISTERS_PER_WINDOW: usize = 15;
pub const SHARE_WINDOW: Duration = Duration::from_secs(3600);
pub const MAX_SHARES_PER_WINDOW: usize = 10;

pub const DEFAULT_RATE_LIMIT_SHARDS: usize = 32;
pub const DEFAULT_AUTH_RATE_LIMIT_SHARDS: usize = 16;
const SHARD_EVICT_SCAN_BUDGET: usize = 64;

fn check_bucket_allowed(
    map: &mut HashMap<String, Vec<Instant>>,
    key: &str,
    window: Duration,
    max_failures: usize,
    now: Instant,
) -> bool {
    if let Some(timestamps) = map.get_mut(key) {
        timestamps.retain(|&t| now.saturating_duration_since(t) < window);
        if timestamps.len() >= max_failures {
            return false;
        }
        if timestamps.is_empty() {
            map.remove(key);
        }
    }
    true
}

fn record_bucket_event(
    map: &mut HashMap<String, Vec<Instant>>,
    key: String,
    window: Duration,
    max_keys: usize,
    now: Instant,
) {
    if !map.contains_key(&key) && map.len() >= max_keys {
        prune_instant_map(map, window, now);
        if map.len() >= max_keys {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
    }
    let list = map.entry(key).or_default();
    list.retain(|&t| now.saturating_duration_since(t) < window);
    list.push(now);
}

fn prune_instant_map(map: &mut HashMap<String, Vec<Instant>>, window: Duration, now: Instant) {
    map.retain(|_, list| {
        list.retain(|&t| now.saturating_duration_since(t) < window);
        !list.is_empty()
    });
}

#[derive(Debug)]
struct ShardedInstantTable {
    shards: Vec<StdMutex<HashMap<String, Vec<Instant>>>>,
    hasher: RandomState,
    max_keys_per_shard: usize,
}

impl ShardedInstantTable {
    fn new(shard_count: usize, total_capacity: usize) -> Self {
        let count = shard_count.max(1);
        let max_keys_per_shard = total_capacity.div_ceil(count).max(1);
        let shards = (0..count).map(|_| StdMutex::new(HashMap::new())).collect();
        Self {
            shards,
            hasher: RandomState::new(),
            max_keys_per_shard,
        }
    }

    fn shard_index(&self, key: &str) -> usize {
        (self.hasher.hash_one(key) as usize) % self.shards.len()
    }

    fn check_allowed(
        &self,
        key: &str,
        window: Duration,
        max_failures: usize,
        now: Instant,
    ) -> bool {
        let idx = self.shard_index(key);
        let mut map = self.shards[idx].lock().unwrap_or_else(|e| e.into_inner());
        check_bucket_allowed(&mut map, key, window, max_failures, now)
    }

    fn record_event(&self, key: String, window: Duration, now: Instant) {
        let idx = self.shard_index(&key);
        let mut map = self.shards[idx].lock().unwrap_or_else(|e| e.into_inner());
        record_bucket_event(&mut map, key, window, self.max_keys_per_shard, now);
    }

    fn check_and_record(
        &self,
        key: String,
        window: Duration,
        max_attempts: usize,
        now: Instant,
    ) -> bool {
        let idx = self.shard_index(&key);
        let mut map = self.shards[idx].lock().unwrap_or_else(|e| e.into_inner());
        if !map.contains_key(&key) && map.len() >= self.max_keys_per_shard {
            prune_instant_map(&mut map, window, now);
            if map.len() >= self.max_keys_per_shard {
                if let Some(oldest_key) = map
                    .iter()
                    .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_key);
                }
            }
        }

        let list = map.entry(key).or_default();
        list.retain(|&t| now.saturating_duration_since(t) < window);
        if list.len() >= max_attempts {
            return false;
        }
        list.push(now);
        true
    }

    fn remove(&self, key: &str) {
        let idx = self.shard_index(key);
        let mut map = self.shards[idx].lock().unwrap_or_else(|e| e.into_inner());
        map.remove(key);
    }

    fn contains_key(&self, key: &str) -> bool {
        let idx = self.shard_index(key);
        let map = self.shards[idx].lock().unwrap_or_else(|e| e.into_inner());
        map.contains_key(key)
    }

    fn len(&self) -> usize {
        self.shards
            .iter()
            .map(|s| s.lock().unwrap_or_else(|e| e.into_inner()).len())
            .sum()
    }

    fn prune_expired(&self, window: Duration, now: Instant) {
        for shard in &self.shards {
            let mut map = shard.lock().unwrap_or_else(|e| e.into_inner());
            prune_instant_map(&mut map, window, now);
        }
    }
}

/// Sharded, low-contention authentication rate limiter with process-random hashing.
#[derive(Debug)]
pub struct AuthRateLimiter {
    login_ip_failures: ShardedInstantTable,
    login_failures: ShardedInstantTable,
    password_failures: ShardedInstantTable,
    register_attempts: ShardedInstantTable,
}

impl Default for AuthRateLimiter {
    fn default() -> Self {
        Self::new(DEFAULT_AUTH_RATE_LIMIT_SHARDS, MAX_RATE_LIMIT_KEYS)
    }
}

impl AuthRateLimiter {
    pub fn new(shard_count: usize, total_capacity: usize) -> Self {
        Self {
            login_ip_failures: ShardedInstantTable::new(shard_count, total_capacity),
            login_failures: ShardedInstantTable::new(shard_count, total_capacity),
            password_failures: ShardedInstantTable::new(shard_count, total_capacity),
            register_attempts: ShardedInstantTable::new(shard_count, total_capacity),
        }
    }

    fn login_account_key(client_ip: &str, account: &str) -> String {
        format!("login:{client_ip}:{}", account.trim().to_ascii_lowercase())
    }

    /// Dual-dimension login check: enforces both per-IP failure budget (prevents random-account
    /// cache eviction bypass) and per-(IP, account) failure budget.
    pub fn check_login_ip_and_account(&self, client_ip: &str, account: &str) -> bool {
        let now = Instant::now();
        let ip_ok = self.login_ip_failures.check_allowed(
            client_ip,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
            now,
        );
        let acct_key = Self::login_account_key(client_ip, account);
        let acct_ok = self.login_failures.check_allowed(
            &acct_key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
            now,
        );
        ip_ok && acct_ok
    }

    pub fn record_login_ip_and_account_failure(&self, client_ip: &str, account: &str) {
        let now = Instant::now();
        self.login_ip_failures
            .record_event(client_ip.to_string(), LOGIN_WINDOW, now);
        self.login_failures.record_event(
            Self::login_account_key(client_ip, account),
            LOGIN_WINDOW,
            now,
        );
    }

    /// Clear per-(IP, account) failures on successful login without resetting per-IP failure budget.
    pub fn clear_login_account_failures(&self, client_ip: &str, account: &str) {
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.remove(&acct_key);
    }

    pub fn check_password_change_allowed(&self, user_id: &str, client_ip: &str) -> bool {
        let now = Instant::now();
        let ip_key = format!("pw_ip:{client_ip}");
        let user_key = format!("pw_user:{user_id}");
        let ip_ok = self.password_failures.check_allowed(
            &ip_key,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
            now,
        );
        let user_ok = self.password_failures.check_allowed(
            &user_key,
            LOGIN_WINDOW,
            MAX_PASSWORD_FAILURES_PER_WINDOW,
            now,
        );
        ip_ok && user_ok
    }

    pub fn record_password_change_failure(&self, user_id: &str, client_ip: &str) {
        let now = Instant::now();
        self.password_failures
            .record_event(format!("pw_ip:{client_ip}"), LOGIN_WINDOW, now);
        self.password_failures
            .record_event(format!("pw_user:{user_id}"), LOGIN_WINDOW, now);
    }

    pub fn clear_password_change_failures(&self, user_id: &str) {
        self.password_failures.remove(&format!("pw_user:{user_id}"));
    }

    pub fn check_login_allowed(&self, key: &str) -> bool {
        self.login_failures.check_allowed(
            key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
            Instant::now(),
        )
    }

    pub fn record_login_failure(&self, key: String) {
        self.login_failures
            .record_event(key, LOGIN_WINDOW, Instant::now());
    }

    pub fn clear_login_failures(&self, key: &str) {
        self.login_failures.remove(key);
    }

    pub fn check_and_record_register(&self, key: String) -> bool {
        self.register_attempts.check_and_record(
            key,
            REGISTER_WINDOW,
            MAX_REGISTERS_PER_WINDOW,
            Instant::now(),
        )
    }

    pub fn prune_expired(&self) {
        let now = Instant::now();
        self.login_ip_failures.prune_expired(LOGIN_WINDOW, now);
        self.login_failures.prune_expired(LOGIN_WINDOW, now);
        self.password_failures.prune_expired(LOGIN_WINDOW, now);
        self.register_attempts.prune_expired(REGISTER_WINDOW, now);
    }

    pub fn has_login_failure_entry(&self, client_ip: &str, account: &str) -> bool {
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.contains_key(&acct_key)
    }

    pub fn login_failure_keys_len(&self) -> usize {
        self.login_failures.len()
    }
}

#[derive(Debug, Clone)]
struct RateLimitBucket {
    window: Duration,
    timestamps: Vec<Instant>,
}

impl RateLimitBucket {
    fn expires_at(&self, fallback_now: Instant) -> Instant {
        self.timestamps
            .last()
            .and_then(|&last| last.checked_add(self.window))
            .unwrap_or(fallback_now)
    }

    fn is_expired_at(&self, now: Instant) -> bool {
        self.timestamps
            .last()
            .is_none_or(|&last| now.saturating_duration_since(last) >= self.window)
    }
}

#[derive(Debug, Default)]
struct RateLimitShard {
    buckets: HashMap<String, RateLimitBucket>,
    order: VecDeque<String>,
}

impl RateLimitShard {
    fn evict_for_capacity(&mut self, max_keys: usize, now: Instant) {
        if self.buckets.len() < max_keys {
            return;
        }

        // Bounded O(1) incremental sweep: inspect up to SHARD_EVICT_SCAN_BUDGET queued keys,
        // purging expired/stale entries and tracking the earliest-expiring active candidate.
        let mut earliest_active: Option<(String, Instant)> = None;
        let scan_limit = self.order.len().min(SHARD_EVICT_SCAN_BUDGET);

        for _ in 0..scan_limit {
            let Some(candidate_key) = self.order.pop_front() else {
                break;
            };
            match self.buckets.get(&candidate_key) {
                None => {
                    // Already removed; discard stale queue entry.
                }
                Some(bucket) if bucket.is_expired_at(now) => {
                    self.buckets.remove(&candidate_key);
                }
                Some(bucket) => {
                    let exp = bucket.expires_at(now);
                    match &earliest_active {
                        Some((_, best_exp)) if exp >= *best_exp => {}
                        _ => earliest_active = Some((candidate_key.clone(), exp)),
                    }
                    self.order.push_back(candidate_key);
                }
            }
        }

        if self.buckets.len() >= max_keys {
            if let Some((evict_key, _)) = earliest_active {
                self.buckets.remove(&evict_key);
            } else if let Some(any_key) = self.buckets.keys().next().cloned() {
                self.buckets.remove(&any_key);
            }
        }
    }

    fn prune_expired_at(&mut self, now: Instant) {
        self.buckets.retain(|_, bucket| {
            let entry_window = bucket.window;
            bucket
                .timestamps
                .retain(|&t| now.saturating_duration_since(t) < entry_window);
            !bucket.timestamps.is_empty()
        });
        let buckets = &self.buckets;
        self.order.retain(|k| buckets.contains_key(k));
    }
}

/// High-concurrency sharded sliding-window rate limiter with process-random hashing (`RandomState`).
/// Partitions keys across independent shards with bounded O(1) capacity eviction per shard,
/// eliminating cross-domain lock contention, hash-flooding shard pinning, and full-map O(N) stalls.
#[derive(Debug)]
pub struct ShardedRateLimiter {
    shards: Vec<StdMutex<RateLimitShard>>,
    hasher: RandomState,
    max_keys_per_shard: usize,
}

impl Default for ShardedRateLimiter {
    fn default() -> Self {
        Self::new(DEFAULT_RATE_LIMIT_SHARDS, MAX_RATE_LIMIT_KEYS)
    }
}

impl ShardedRateLimiter {
    pub fn new(shard_count: usize, total_capacity: usize) -> Self {
        let count = shard_count.max(1);
        let max_keys_per_shard = total_capacity.div_ceil(count).max(1);
        let shards = (0..count)
            .map(|_| StdMutex::new(RateLimitShard::default()))
            .collect();
        Self {
            shards,
            hasher: RandomState::new(),
            max_keys_per_shard,
        }
    }

    fn shard_index(&self, key: &str) -> usize {
        (self.hasher.hash_one(key) as usize) % self.shards.len()
    }

    pub fn check_and_record(&self, key: &str, window: Duration, max_attempts: usize) -> bool {
        if max_attempts == 0 {
            return false;
        }
        let now = Instant::now();
        let shard_idx = self.shard_index(key);
        let mut shard = self.shards[shard_idx]
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        if !shard.buckets.contains_key(key) {
            shard.evict_for_capacity(self.max_keys_per_shard, now);
            shard.order.push_back(key.to_string());
        }

        let bucket = shard
            .buckets
            .entry(key.to_string())
            .or_insert_with(|| RateLimitBucket {
                window,
                timestamps: Vec::new(),
            });

        bucket
            .timestamps
            .retain(|&t| now.saturating_duration_since(t) < window);
        bucket.window = window;

        if bucket.timestamps.len() >= max_attempts {
            return false;
        }
        bucket.timestamps.push(now);
        true
    }

    pub fn prune_expired(&self) {
        let now = Instant::now();
        for shard_lock in &self.shards {
            let mut shard = shard_lock.lock().unwrap_or_else(|e| e.into_inner());
            shard.prune_expired_at(now);
        }
    }

    pub fn len(&self) -> usize {
        self.shards
            .iter()
            .map(|s| s.lock().unwrap_or_else(|e| e.into_inner()).buckets.len())
            .sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn shard_count(&self) -> usize {
        self.shards.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sharded_rate_limiter_enforces_limits_and_bounds_capacity() {
        let limiter = ShardedRateLimiter::new(8, 32); // 4 keys per shard
        assert_eq!(limiter.shard_count(), 8);

        for _ in 0..3 {
            assert!(limiter.check_and_record("upload:user:u1", Duration::from_secs(60), 3));
        }
        assert!(!limiter.check_and_record("upload:user:u1", Duration::from_secs(60), 3));
        assert!(limiter.check_and_record("upload:user:u2", Duration::from_secs(60), 3));

        // Fill well beyond capacity to ensure bounded per-shard eviction never panics or exceeds cap
        for i in 0..200 {
            assert!(limiter.check_and_record(
                &format!("flood:key:{i}"),
                Duration::from_secs(60),
                10
            ));
        }
        assert!(
            limiter.len() <= 32,
            "sharded limiter must enforce total capacity bound (got {})",
            limiter.len()
        );
    }

    #[tokio::test]
    async fn test_sharded_rate_limiter_prunes_expired_entries() {
        let limiter = ShardedRateLimiter::new(4, 64);
        assert!(limiter.check_and_record("k1", Duration::from_millis(10), 1));
        assert!(!limiter.check_and_record("k1", Duration::from_millis(10), 1));
        assert!(limiter.check_and_record("k2", Duration::from_secs(60), 1));
        assert_eq!(limiter.len(), 2);

        tokio::time::sleep(Duration::from_millis(25)).await;
        limiter.prune_expired();

        assert_eq!(limiter.len(), 1);
        assert!(limiter.check_and_record("k1", Duration::from_millis(10), 1));
        assert!(!limiter.check_and_record("k2", Duration::from_secs(60), 1));
    }

    #[tokio::test]
    async fn test_sharded_rate_limiter_per_entry_window_isolation() {
        let limiter = ShardedRateLimiter::new(4, 64);

        assert!(limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2));
        assert!(limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2));
        assert!(!limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2));

        for idx in 0..64 {
            assert!(limiter.check_and_record(
                &format!("short_window:{idx}"),
                Duration::from_millis(5),
                10,
            ));
        }

        tokio::time::sleep(Duration::from_millis(20)).await;
        limiter.prune_expired();

        assert!(
            !limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2),
            "active 1-hour bucket must survive pruning of expired 5ms entries"
        );
        assert_eq!(limiter.len(), 1);
    }
}
