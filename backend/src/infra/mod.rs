pub mod circuit_breaker;
pub mod ip_net;
pub mod maintenance;
pub mod memory_cache;
pub mod metrics;
pub mod rate_limit;
pub mod tiered_cache;

pub use circuit_breaker::{
    UpstreamCircuitBreaker, MAX_UPSTREAM_BREAKER_ENTRIES, UPSTREAM_BREAKER_COOLDOWN,
    UPSTREAM_BREAKER_FAILURE_THRESHOLD,
};
pub use ip_net::{
    default_trusted_proxies, parse_trusted_proxies, parse_trusted_proxies_strict, IpNet,
};
pub use maintenance::{
    spawn_cache_cleanup_task, spawn_session_touch_flush_task, CACHE_CLEANUP_INTERVAL_SECS,
    SESSION_TOUCH_FLUSH_INTERVAL_SECS,
};
pub use memory_cache::{
    BoundedMemoryCache, MemoryCacheEntry, MAX_MEMORY_CACHE_ENTRIES, MAX_MEMORY_CACHE_ENTRY_BYTES,
    MAX_MEMORY_CACHE_TOTAL_BYTES, MAX_MEMORY_CACHE_TTL_SECS,
};
pub use metrics::AppMetrics;
pub use rate_limit::{
    AuthRateLimiter, ShardedRateLimiter, AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN,
    AUTH_RATE_LIMIT_CAPACITY, DEFAULT_AUTH_RATE_LIMIT_SHARDS, DEFAULT_RATE_LIMIT_SHARDS,
    MAX_LOGIN_FAILURES_PER_WINDOW, MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW,
    MAX_LOGIN_IP_FAILURES_PER_WINDOW, MAX_PASSWORD_FAILURES_PER_WINDOW, MAX_RATE_LIMIT_KEYS,
    MAX_REGISTERS_PER_WINDOW, MAX_SHARES_PER_WINDOW, METRICS_RATE_LIMIT_CAPACITY,
    PROXY_RATE_LIMIT_CAPACITY, SEARCH_RATE_LIMIT_CAPACITY, SHARE_RATE_LIMIT_CAPACITY, SHARE_WINDOW,
    UPLOAD_RATE_LIMIT_CAPACITY, WIDGET_RATE_LIMIT_CAPACITY, WRITE_RATE_LIMIT_CAPACITY,
};
pub use tiered_cache::TieredCache;
