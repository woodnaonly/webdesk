use std::{
    collections::{HashMap, VecDeque},
    hash::{Hash, Hasher},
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
    now: Instant,
) {
    if !map.contains_key(&key) && map.len() >= MAX_RATE_LIMIT_KEYS {
        prune_instant_map(map, window, now);
        if map.len() >= MAX_RATE_LIMIT_KEYS {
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

#[derive(Debug, Default)]
pub struct AuthRateLimiter {
    login_ip_failures: HashMap<String, Vec<Instant>>,
    login_failures: HashMap<String, Vec<Instant>>,
    password_failures: HashMap<String, Vec<Instant>>,
    register_attempts: HashMap<String, Vec<Instant>>,
}

impl AuthRateLimiter {
    fn login_account_key(client_ip: &str, account: &str) -> String {
        format!("login:{client_ip}:{}", account.trim().to_ascii_lowercase())
    }

    /// Dual-dimension login check: enforces both per-IP failure budget (prevents random-account
    /// cache eviction bypass) and per-(IP, account) failure budget.
    pub fn check_login_ip_and_account(&mut self, client_ip: &str, account: &str) -> bool {
        let now = Instant::now();
        let ip_ok = check_bucket_allowed(
            &mut self.login_ip_failures,
            client_ip,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
            now,
        );
        let acct_key = Self::login_account_key(client_ip, account);
        let acct_ok = check_bucket_allowed(
            &mut self.login_failures,
            &acct_key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
            now,
        );
        ip_ok && acct_ok
    }

    pub fn record_login_ip_and_account_failure(&mut self, client_ip: &str, account: &str) {
        let now = Instant::now();
        record_bucket_event(
            &mut self.login_ip_failures,
            client_ip.to_string(),
            LOGIN_WINDOW,
            now,
        );
        record_bucket_event(
            &mut self.login_failures,
            Self::login_account_key(client_ip, account),
            LOGIN_WINDOW,
            now,
        );
    }

    /// Clear per-(IP, account) failures on successful login without resetting per-IP failure budget.
    pub fn clear_login_account_failures(&mut self, client_ip: &str, account: &str) {
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.remove(&acct_key);
    }

    pub fn check_password_change_allowed(&mut self, user_id: &str, client_ip: &str) -> bool {
        let now = Instant::now();
        let ip_key = format!("pw_ip:{client_ip}");
        let user_key = format!("pw_user:{user_id}");
        let ip_ok = check_bucket_allowed(
            &mut self.password_failures,
            &ip_key,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
            now,
        );
        let user_ok = check_bucket_allowed(
            &mut self.password_failures,
            &user_key,
            LOGIN_WINDOW,
            MAX_PASSWORD_FAILURES_PER_WINDOW,
            now,
        );
        ip_ok && user_ok
    }

    pub fn record_password_change_failure(&mut self, user_id: &str, client_ip: &str) {
        let now = Instant::now();
        record_bucket_event(
            &mut self.password_failures,
            format!("pw_ip:{client_ip}"),
            LOGIN_WINDOW,
            now,
        );
        record_bucket_event(
            &mut self.password_failures,
            format!("pw_user:{user_id}"),
            LOGIN_WINDOW,
            now,
        );
    }

    pub fn clear_password_change_failures(&mut self, user_id: &str) {
        self.password_failures.remove(&format!("pw_user:{user_id}"));
    }

    pub fn check_login_allowed(&mut self, key: &str) -> bool {
        check_bucket_allowed(
            &mut self.login_failures,
            key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
            Instant::now(),
        )
    }

    pub fn record_login_failure(&mut self, key: String) {
        record_bucket_event(&mut self.login_failures, key, LOGIN_WINDOW, Instant::now());
    }

    pub fn clear_login_failures(&mut self, key: &str) {
        self.login_failures.remove(key);
    }

    pub fn check_and_record_register(&mut self, key: String) -> bool {
        let now = Instant::now();
        if !self.register_attempts.contains_key(&key)
            && self.register_attempts.len() >= MAX_RATE_LIMIT_KEYS
        {
            prune_instant_map(&mut self.register_attempts, REGISTER_WINDOW, now);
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
        list.retain(|&t| now.saturating_duration_since(t) < REGISTER_WINDOW);
        if list.len() >= MAX_REGISTERS_PER_WINDOW {
            return false;
        }
        list.push(now);
        true
    }

    pub fn prune_expired(&mut self) {
        let now = Instant::now();
        prune_instant_map(&mut self.login_ip_failures, LOGIN_WINDOW, now);
        prune_instant_map(&mut self.login_failures, LOGIN_WINDOW, now);
        prune_instant_map(&mut self.password_failures, LOGIN_WINDOW, now);
        prune_instant_map(&mut self.register_attempts, REGISTER_WINDOW, now);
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
pub struct ShareRateLimiter {
    by_prefix: HashMap<String, HashMap<String, RateLimitBucket>>,
    total_len: usize,
}

impl ShareRateLimiter {
    fn extract_prefix(key: &str) -> &str {
        key.split(':').next().unwrap_or("default")
    }

    pub fn prune_expired(&mut self) {
        self.prune_expired_at(Instant::now());
    }

    fn prune_expired_at(&mut self, now: Instant) {
        let mut remaining = 0usize;
        self.by_prefix.retain(|_, submap| {
            submap.retain(|_, bucket| {
                let entry_window = bucket.window;
                bucket
                    .timestamps
                    .retain(|&t| now.saturating_duration_since(t) < entry_window);
                !bucket.timestamps.is_empty()
            });
            remaining += submap.len();
            !submap.is_empty()
        });
        self.total_len = remaining;
    }

    pub fn len(&self) -> usize {
        self.total_len
    }

    pub fn is_empty(&self) -> bool {
        self.total_len == 0
    }

    pub fn check_and_record_with_window(
        &mut self,
        key: String,
        window: Duration,
        max_attempts: usize,
    ) -> bool {
        let now = Instant::now();
        let prefix = Self::extract_prefix(&key).to_string();
        let already_exists = self
            .by_prefix
            .get(&prefix)
            .is_some_and(|sub| sub.contains_key(&key));

        if !already_exists && self.total_len >= MAX_RATE_LIMIT_KEYS {
            // Prune each entry using its OWN recorded window so short-window callers never wipe long-window buckets!
            self.prune_expired_at(now);
            if self.total_len >= MAX_RATE_LIMIT_KEYS {
                // Prefix-isolated eviction: evict from the prefix sub-map occupying the most slots so noisy
                // endpoints (e.g. `search_suggest`) can NEVER evict active `ai_chat` or `share` buckets.
                if let Some(largest_prefix) = self
                    .by_prefix
                    .iter()
                    .max_by_key(|(_, sub)| sub.len())
                    .map(|(p, _)| p.clone())
                {
                    if let Some(sub) = self.by_prefix.get_mut(&largest_prefix) {
                        if let Some(earliest_expiring_key) = sub
                            .iter()
                            .min_by_key(|(_, bucket)| bucket.expires_at(now))
                            .map(|(k, _)| k.clone())
                        {
                            if sub.remove(&earliest_expiring_key).is_some() {
                                self.total_len = self.total_len.saturating_sub(1);
                            }
                        }
                        if sub.is_empty() {
                            self.by_prefix.remove(&largest_prefix);
                        }
                    }
                }
            }
        }

        let submap = self.by_prefix.entry(prefix).or_default();
        if !submap.contains_key(&key) {
            self.total_len += 1;
        }
        let bucket = submap.entry(key).or_insert_with(|| RateLimitBucket {
            window,
            timestamps: Vec::new(),
        });
        let retain_window = bucket.window.max(window);
        bucket.window = retain_window;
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

    pub fn check_and_record(&mut self, key: String) -> bool {
        self.check_and_record_with_window(key, SHARE_WINDOW, MAX_SHARES_PER_WINDOW)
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

/// High-concurrency sharded sliding-window rate limiter.
/// Partitions keys across independent shards with bounded O(1) capacity eviction per shard,
/// eliminating cross-domain lock contention and full-map O(N) stalls at capacity.
#[derive(Debug)]
pub struct ShardedRateLimiter {
    shards: Vec<StdMutex<RateLimitShard>>,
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
            max_keys_per_shard,
        }
    }

    fn shard_index(&self, key: &str) -> usize {
        // Deterministic FNV-1a 64-bit hash for low-overhead uniform shard distribution.
        let mut hasher = Fnv1aHasher(0xcbf29ce484222325);
        key.hash(&mut hasher);
        (hasher.finish() as usize) % self.shards.len()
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

struct Fnv1aHasher(u64);

impl Hasher for Fnv1aHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 ^= u64::from(b);
            self.0 = self.0.wrapping_mul(0x100000001b3);
        }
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
}
